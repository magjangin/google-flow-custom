import { existsSync, copyFileSync, mkdirSync } from "node:fs";
import { join, basename } from "node:path";
import { sanitizePolicyTerms } from "../safety.mjs";
import { DOWNLOADS_DIR, getActiveWs, sendCdp } from "../lib/cdp.mjs";
import { handleFlowClick } from "./basic.mjs";
import { handleFlowDownloadImages } from "./downloads.mjs";
import {
  normalizeHexColor,
  selectTargetLayer,
  planLayerSeparation,
  ensureEditPage,
  waitForSegmentsReady,
  clickSegmentBoxByIndex,
  waitForLayerActionComplete
} from "./layers_core.mjs";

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

  const validActions = ["extract", "remove_background", "edit", "recolor", "delete"];
  if (!validActions.includes(action)) {
    throw new Error(`지원하지 않는 action입니다: ${action} (지원: ${validActions.join(", ")})`);
  }

  let validatedHex = null;
  if (action === "recolor") {
    validatedHex = normalizeHexColor(hexColor);
  }
  let finalPrompt = null;
  let sanitizedTerms = [];
  if (action === "edit") {
    const rawPrompt = String(prompt ?? "").trim();
    if (!rawPrompt) throw new Error("action='edit'에는 prompt 매개변수가 필요합니다.");
    if (sanitizePolicy && typeof sanitizePolicyTerms === "function") {
      const res = sanitizePolicyTerms(rawPrompt);
      finalPrompt = res.text;
      sanitizedTerms = res.replacements;
    } else {
      finalPrompt = rawPrompt;
    }
  }

  const ws = await getActiveWs();
  await ensureEditPage(ws, { tileIndex, tileQuery });
  const segState = await waitForSegmentsReady(ws, 25000);
  const target = selectTargetLayer(segState.layers, { layerIndex, label, occurrence });

  const initialHistRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(document.querySelector('flow-editor-history-step-image img')?.src || '')`,
    returnByValue: true
  });
  const initialHistSrc = initialHistRes?.result?.value || "";

  await clickSegmentBoxByIndex(ws, target.index);

  let actionDetail = {};
  let expectExtractSnackbar = false;

  if (action === "extract" || action === "remove_background") {
    expectExtractSnackbar = action === "extract";
    await handleFlowClick({ selector: '.segment-edit-popover button[aria-label="추출"]' });
    await new Promise(r => setTimeout(r, 250));

    // 0: 배경 삭제 NB3 (background_replace), 1: 추출 NB3 (library_add)
    const optionIndex = action === "remove_background" ? 0 : 1;
    const selectRes = await sendCdp(ws, "Runtime.evaluate", {
      expression: `(() => {
        const btns = Array.from(document.querySelectorAll('.extract-panel button'));
        const btn = btns[${optionIndex}];
        if (!btn) return { ok: false, error: '추출 패널 옵션 버튼을 찾지 못했습니다.', count: btns.length };
        if (btn.getAttribute('aria-pressed') !== 'true') {
          btn.click();
        }
        return { ok: true, label: (btn.innerText || '').trim().replace(/\\s+/g, ' ') };
      })()`,
      returnByValue: true
    });
    if (!selectRes?.result?.value?.ok) {
      throw new Error(selectRes?.result?.value?.error || "추출 옵션 선택 실패");
    }
    actionDetail.selectedOption = selectRes.result.value.label;
    await new Promise(r => setTimeout(r, 250));

    // 완료 버튼 클릭
    const doneClick = await handleFlowClick({ selector: ".extract-panel button.flow-button-secondary" });
    actionDetail.doneClick = doneClick;
  } else if (action === "edit") {
    await handleFlowClick({ selector: '.segment-edit-popover button[aria-label="수정"]' });
    await new Promise(r => setTimeout(r, 250));

    const typeRes = await sendCdp(ws, "Runtime.evaluate", {
      expression: `(() => {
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
      })()`,
      returnByValue: true
    });
    if (!typeRes?.result?.value?.ok) {
      throw new Error(typeRes?.result?.value?.error || "세그먼트 프롬프트 입력 실패");
    }
    await new Promise(r => setTimeout(r, 250));
    await handleFlowClick({ selector: 'flow-segment-prompt-box button[aria-label="생성 시작"]' });
    actionDetail.prompt = finalPrompt;
    if (sanitizedTerms.length > 0) actionDetail.sanitizedTerms = sanitizedTerms;
  } else if (action === "recolor") {
    await handleFlowClick({ selector: '.segment-edit-popover button[aria-label="색상"]' });
    await new Promise(r => setTimeout(r, 250));

    const colorRes = await sendCdp(ws, "Runtime.evaluate", {
      expression: `(() => {
        const picker = document.querySelector('flow-segment-color-picker');
        if (!picker) return { ok: false, error: '색상 피커를 찾지 못했습니다.' };
        const inp = picker.querySelector('input[type="text"], input');
        if (!inp) return { ok: false, error: 'HEX 색상 입력창을 찾지 못했습니다.' };
        inp.focus();
        inp.value = ${JSON.stringify(validatedHex)};
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true, value: inp.value };
      })()`,
      returnByValue: true
    });
    if (!colorRes?.result?.value?.ok) {
      throw new Error(colorRes?.result?.value?.error || "HEX 색상 입력 실패");
    }
    await new Promise(r => setTimeout(r, 200));
    await handleFlowClick({ selector: "flow-segment-color-picker button.done-button" });
    actionDetail.hexColor = validatedHex;

    if (applyChanges) {
      await new Promise(r => setTimeout(r, 350));
      actionDetail.applyClick = await handleFlowClick({ selector: "button.submit-label-button" });
    }
  } else if (action === "delete") {
    await handleFlowClick({ selector: '.segment-edit-popover button[aria-label="삭제"]' });
    if (applyChanges) {
      await new Promise(r => setTimeout(r, 350));
      actionDetail.applyClick = await handleFlowClick({ selector: "button.submit-label-button" });
    }
  }

  let waitResult = null;
  let openedResultUrl = null;
  let downloadResult = null;

  const shouldWait = wait && (action === "extract" || action === "remove_background" || action === "edit" || applyChanges);
  if (shouldWait) {
    waitResult = await waitForLayerActionComplete(ws, {
      initialHistSrc,
      timeoutMs: Math.min(Math.max(Number(timeoutMs) || 90000, 5000), 180000),
      expectExtractSnackbar
    });

    if (action === "extract" && waitResult.completed && openResult) {
      await handleFlowClick({ selector: "이미지 보기" });
      await new Promise(r => setTimeout(r, 1500));
      const urlRes = await sendCdp(ws, "Runtime.evaluate", {
        expression: `location.href`,
        returnByValue: true
      });
      openedResultUrl = urlRes?.result?.value || null;
    }

    if (download && waitResult.completed) {
      const safeLabel = String(target.label || "Layer").replace(/[^a-zA-Z0-9가-힣_-]+/g, "_");
      const dlName = filename || `${prefix || "Flow_Layer"}_${String(target.index + 1).padStart(2, "0")}_${safeLabel}.png`;
      const dlRes = await handleFlowDownloadImages({
        filename: dlName,
        limit: 1,
        deleteOriginal,
        skipWatermarkRemoval
      });
      try {
        downloadResult = JSON.parse(dlRes.content[0].text);
      } catch {
        downloadResult = dlRes;
      }
    }
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: waitResult?.policyBlocked ? "policy_blocked" : (waitResult?.timedOut ? "timeout" : "success"),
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
      const destPath = join(destinationFolder, basename(srcPath));
      copyFileSync(srcPath, destPath);
      copied.push({ source: srcPath, destination: destPath });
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
