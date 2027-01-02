import { existsSync, mkdirSync } from "node:fs";
import { sanitizePolicyTerms } from "../safety.mjs";
import { DOWNLOADS_DIR, copyNewFile, getActiveWs, sendCdp } from "../lib/cdp.mjs";
import { handleFlowClick } from "./basic.mjs";
import {
  normalizeHexColor,
  selectTargetLayer,
  planLayerSeparation,
  ensureEditPage,
  waitForSegmentsReady,
  clickSegmentBoxByIndex,
  waitForLayerActionComplete,
  readHistorySrc,
  evaluateStep,
  clickStep,
  actionTimeout,
  actionStatus,
  downloadResultImage,
  sleep
} from "./layers_core.mjs";

const EDIT_ACTIONS = ["extract", "remove_background", "edit", "recolor", "delete"];

/** 화면을 건드리기 전에 인자부터 확인하고, 프롬프트와 색을 쓸 수 있는 모양으로 바꾼다. */
function prepareEdit({ action, prompt, hexColor, sanitizePolicy }) {
  if (!EDIT_ACTIONS.includes(action)) {
    throw new Error(`지원하지 않는 action입니다: ${action} (지원: ${EDIT_ACTIONS.join(", ")})`);
  }
  if (action === "recolor") return { hex: normalizeHexColor(hexColor) };
  if (action !== "edit") return {};

  const rawPrompt = String(prompt ?? "").trim();
  if (!rawPrompt) throw new Error("action='edit'에는 prompt 매개변수가 필요합니다.");
  if (!sanitizePolicy) return { text: rawPrompt, sanitizedTerms: [] };
  const { text, replacements } = sanitizePolicyTerms(rawPrompt);
  return { text, sanitizedTerms: replacements };
}

async function openPopoverMenu(name) {
  await clickStep(`.segment-edit-popover button[aria-label="${name}"]`, name);
  await sleep(250);
}

/** 추출 창에서 배경 삭제 NB3(0번, background_replace) 또는 추출 NB3(1번, library_add)를 골라 완료한다. */
async function runExtract(ws, action) {
  await openPopoverMenu("추출");
  const optionIndex = action === "remove_background" ? 0 : 1;
  const option = await evaluateStep(ws, `(() => {
    const btns = Array.from(document.querySelectorAll('.extract-panel button'));
    const btn = btns[${optionIndex}];
    if (!btn) return { ok: false, error: '추출 패널 옵션 버튼을 찾지 못했습니다.', count: btns.length };
    if (btn.getAttribute('aria-pressed') !== 'true') {
      btn.click();
    }
    return { ok: true, label: (btn.innerText || '').trim().replace(/\\s+/g, ' ') };
  })()`, "추출 옵션 선택 실패");
  await sleep(250);
  const doneClick = await clickStep(".extract-panel button.flow-button-secondary", "추출 완료");
  return { selectedOption: option.label, doneClick };
}

async function runPromptEdit(ws, { text: finalPrompt, sanitizedTerms }) {
  await openPopoverMenu("수정");
  await evaluateStep(ws, `(() => {
    const box = document.querySelector('flow-segment-prompt-box');
    if (!box) return { ok: false, error: '세그먼트 프롬프트 박스를 찾지 못했습니다.' };
    const ed = box.querySelector('[contenteditable="true"], .ProseMirror, textarea, input');
    if (!ed) return { ok: false, error: '세그먼트 프롬프트 입력창을 찾지 못했습니다.' };
    ed.focus();
    if (ed.isContentEditable) {
      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
      document.execCommand('insertText', false, ${JSON.stringify(finalPrompt)});
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      ed.value = ${JSON.stringify(finalPrompt)};
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return { ok: true };
  })()`, "세그먼트 프롬프트 입력 실패");
  await sleep(250);
  await clickStep('flow-segment-prompt-box button[aria-label="생성 시작"]', "생성 시작");
  return { prompt: finalPrompt, ...(sanitizedTerms.length > 0 ? { sanitizedTerms } : {}) };
}

async function applyPendingChanges() {
  await sleep(350);
  return { applyClick: await clickStep("button.submit-label-button", "변경사항 적용") };
}

async function runRecolor(ws, { hex: validatedHex }, applyChanges) {
  await openPopoverMenu("색상");
  await evaluateStep(ws, `(() => {
    const picker = document.querySelector('flow-segment-color-picker');
    if (!picker) return { ok: false, error: '색상 피커를 찾지 못했습니다.' };
    const inp = picker.querySelector('input[type="text"], input');
    if (!inp) return { ok: false, error: 'HEX 색상 입력창을 찾지 못했습니다.' };
    inp.focus();
    inp.value = ${JSON.stringify(validatedHex)};
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, value: inp.value };
  })()`, "HEX 색상 입력 실패");
  await sleep(200);
  await clickStep("flow-segment-color-picker button.done-button", "색상 완료");
  return { hexColor: validatedHex, ...(applyChanges ? await applyPendingChanges() : {}) };
}

async function runDelete(applyChanges) {
  await clickStep('.segment-edit-popover button[aria-label="삭제"]', "삭제");
  return applyChanges ? applyPendingChanges() : {};
}

function runEditAction(ws, action, prepared, applyChanges) {
  switch (action) {
    case "edit": return runPromptEdit(ws, prepared);
    case "recolor": return runRecolor(ws, prepared, applyChanges);
    case "delete": return runDelete(applyChanges);
    default: return runExtract(ws, action);
  }
}

/** 추출이 끝나면 뜨는 "이미지 보기"를 눌러 새 이미지로 옮기고 그 주소를 돌려준다. */
async function openExtractedImage(ws) {
  await handleFlowClick({ selector: "이미지 보기" });
  await sleep(1500);
  const urlRes = await sendCdp(ws, "Runtime.evaluate", { expression: `location.href`, returnByValue: true });
  return urlRes?.result?.value || null;
}

/** 직접 정한 이름이 없으면 "접두어_번호_레이어 이름.png"로 짓는다. */
function layerFileName(target, prefix) {
  const safeLabel = String(target.label || "Layer").replace(/[^a-zA-Z0-9가-힣_-]+/g, "_");
  return `${prefix || "Flow_Layer"}_${String(target.index + 1).padStart(2, "0")}_${safeLabel}.png`;
}

export async function handleFlowEditLayer(args = {}) {
  const {
    action = "extract",
    layerIndex,
    label,
    occurrence = 1,
    prompt,
    hexColor,
    applyChanges = true,
    wait = true,
    timeoutMs = 90000,
    openResult = true,
    download = false,
    filename,
    prefix,
    deleteOriginal = true,
    skipWatermarkRemoval = false,
    sanitizePolicy = true,
    tileIndex,
    tileQuery
  } = args;
  const prepared = prepareEdit({ action, prompt, hexColor, sanitizePolicy });

  const ws = await getActiveWs();
  await ensureEditPage(ws, { tileIndex, tileQuery });
  const segState = await waitForSegmentsReady(ws, 25000);
  const target = selectTargetLayer(segState.layers, { layerIndex, label, occurrence });
  const initialHistSrc = await readHistorySrc(ws);
  await clickSegmentBoxByIndex(ws, target.index);

  const actionDetail = await runEditAction(ws, action, prepared, applyChanges);

  // 색상·삭제는 "변경사항 적용"을 눌렀을 때만 작업이 시작된다
  const startsWork = applyChanges || (action !== "recolor" && action !== "delete");
  let waitResult = null;
  let openedResultUrl = null;
  let downloadResult = null;
  if (wait && startsWork) {
    waitResult = await waitForLayerActionComplete(ws, {
      initialHistSrc,
      timeoutMs: actionTimeout(timeoutMs),
      expectExtractSnackbar: action === "extract"
    });
    if (action === "extract" && waitResult.completed && openResult) {
      openedResultUrl = await openExtractedImage(ws);
    }
    if (download && waitResult.completed) {
      downloadResult = await downloadResultImage({
        filename: filename || layerFileName(target, prefix),
        autoNamed: args.autoNamed === true || !filename,
        deleteOriginal,
        skipWatermarkRemoval
      });
    }
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: actionStatus(waitResult),
        action,
        targetLayer: target,
        actionDetail,
        ...(waitResult ? { waitResult } : {}),
        ...(openedResultUrl ? { openedResultUrl } : {}),
        ...(downloadResult ? { downloadResult } : {})
      }, null, 2)
    }]
  };
}

/**
 * [일괄 레이어 분리 전용] 현재 이미지(또는 그리드에서 지정한 타일)의 여러 레이어를
 * 순차적으로 Nano Banana 3 추출(트루 투명 PNG) → 다운로드 → 원본 복귀하여 레이어 번들로 저장한다.
 */
export async function handleFlowSeparateLayers(args = {}) {
  const {
    tileIndex,
    tileQuery,
    layerIndices,
    labels,
    excludeBackground = true,
    maxLayers = 6,
    prefix = "Flow_Layer",
    destinationFolder,
    deleteOriginal = true,
    skipWatermarkRemoval = false,
    timeoutPerLayerMs = 90000
  } = args;

  const ws = await getActiveWs();
  await ensureEditPage(ws, { tileIndex, tileQuery });
  const initialState = await waitForSegmentsReady(ws, 25000);
  const originUrl = initialState.url;

  const targets = planLayerSeparation(initialState.layers, {
    layerIndices,
    labels,
    excludeBackground,
    maxLayers
  });

  if (targets.length === 0) {
    return {
      content: [{
        type: "text",
        text: JSON.stringify({
          status: "warning",
          message: "분리할 대상 레이어가 없습니다.",
          originUrl,
          detectedLayers: initialState.layers
        }, null, 2)
      }]
    };
  }

  const results = [];
  const savedPaths = [];

  for (let i = 0; i < targets.length; i++) {
    const layer = targets[i];
    // 첫 번째가 아니면 원본 /edit/ URL로 복귀 후 세그먼트 로드 대기
    if (i > 0) {
      await sendCdp(ws, "Page.navigate", { url: originUrl });
      await new Promise(r => setTimeout(r, 1200));
      await waitForSegmentsReady(ws, 25000);
    }

    const safeLabel = String(layer.label || "Layer").replace(/[^a-zA-Z0-9가-힣_-]+/g, "_");
    const fname = `${prefix}_${String(i + 1).padStart(2, "0")}_${safeLabel}.png`;

    try {
      const editRes = await handleFlowEditLayer({
        action: "extract",
        layerIndex: layer.index,
        wait: true,
        timeoutMs: timeoutPerLayerMs,
        openResult: true,
        download: true,
        filename: fname,
        autoNamed: true,
        deleteOriginal,
        skipWatermarkRemoval
      });
      const parsed = JSON.parse(editRes.content[0].text);
      const savedFile = parsed?.downloadResult?.fileDetails?.[0] || null;
      if (savedFile?.path) savedPaths.push(savedFile.path);
      results.push({
        order: i + 1,
        layerIndex: layer.index,
        label: layer.label,
        status: parsed.status,
        openedResultUrl: parsed.openedResultUrl || null,
        savedFile
      });
    } catch (err) {
      results.push({
        order: i + 1,
        layerIndex: layer.index,
        label: layer.label,
        status: "error",
        error: err.message
      });
    }
  }

  // 원본 편집 화면으로 복귀
  await sendCdp(ws, "Page.navigate", { url: originUrl });

  // destinationFolder 지정 시 추출된 투명 PNG 일괄 복사
  const copied = [];
  if (destinationFolder && savedPaths.length > 0) {
    if (!existsSync(destinationFolder)) mkdirSync(destinationFolder, { recursive: true });
    for (const srcPath of savedPaths) {
      if (!existsSync(srcPath)) continue;
      copied.push({ source: srcPath, destination: copyNewFile(srcPath, destinationFolder) });
    }
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: "success",
        message: `총 ${targets.length}개 레이어 중 ${savedPaths.length}개를 트루 투명 PNG로 분리·저장했습니다.`,
        originUrl,
        downloadsDir: DOWNLOADS_DIR,
        plannedCount: targets.length,
        savedCount: savedPaths.length,
        results,
        ...(copied.length > 0 ? { copied } : {})
      }, null, 2)
    }]
  };
}
