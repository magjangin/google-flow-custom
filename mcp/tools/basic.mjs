import { existsSync, statSync, mkdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, basename, extname } from "node:path";
import { tmpdir } from "node:os";
import {
  stripPngMetadata,
  buildNeutralUploadName,
  rememberAssetAliases,
  sanitizePolicyTerms,
  detectPolicyBlock
} from "../safety.mjs";
import {
  DEFAULT_PORT,
  DOWNLOADS_DIR,
  uploadedAssetAliases,
  isValidPort,
  ensureAppRunning,
  getActiveWs,
  sendCdp,
  detectLayerTaskState,
  copyNewFile,
  listFiles,
  safeFileName,
  runWatermarkRemover
} from "../lib/cdp.mjs";

export async function handleFlowLaunch(args) {
  const port = args?.port === undefined || args?.port === null ? DEFAULT_PORT : Number(args.port);
  if (!isValidPort(port)) {
    throw new Error(`유효하지 않은 포트 번호입니다: ${args?.port} (1~65535 정수)`);
  }
  const { pages } = await ensureAppRunning(port);
  const target = pages.find(p => p.type === "page") || pages[0];
  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: "success",
        message: "Google Flow Custom 앱이 연결되었습니다.",
        port,
        targetTitle: target?.title,
        targetUrl: target?.url
      }, null, 2)
    }]
  };
}

export async function handleFlowStatus(args) {
  const ws = await getActiveWs();
  const wait = args?.wait === true;
  const timeoutMs = Math.min(Math.max(Number(args?.timeoutMs) || 60000, 1000), 180000);
  const pollIntervalMs = Math.min(Math.max(Number(args?.pollIntervalMs) || 2000, 500), 10000);

  async function readStatusOnce() {
    const evalRes = await sendCdp(ws, "Runtime.evaluate", {
      expression: `(() => {
        const bodyText = document.body ? document.body.innerText : '';
        const tail = bodyText.slice(-800);
        const stopBtn = document.querySelector('[aria-label*="중지"], [aria-label*="Stop"]');
        const snackbarText = Array.from(document.querySelectorAll('.mat-mdc-snack-bar-container, [role="status"], [role="alert"]'))
          .map(el => (el.innerText || '').trim())
          .filter(Boolean)
          .join(' | ');
        const segmentCount = document.querySelectorAll('button.segment-box').length;
        const isEditPage = /\\/edit\\//.test(location.pathname);
        const isHomePage = location.hostname === 'flow.google.com' && (location.pathname === '/' || location.pathname === '');
        const selectedTab = isHomePage ? document.querySelector('button[role="tab"][aria-selected="true"]') : null;
        let activeHomeTab = null;
        if (selectedTab) {
          const tabId = selectedTab.id || '';
          const tabCtrl = selectedTab.getAttribute('aria-controls') || '';
          const tabText = selectedTab.innerText || '';
          if (tabId.endsWith('-tab-projects') || tabCtrl.endsWith('-panel-projects') || /프로젝트|Projects/i.test(tabText)) {
            activeHomeTab = 'projects';
          } else if (tabId.endsWith('-tab-quick-flows') || tabCtrl.endsWith('-panel-quick-flows') || /빠른 흐름|Quick Flows/i.test(tabText)) {
            activeHomeTab = 'quick_flows';
          }
        }
        return {
          url: location.href,
          title: document.title,
          isLoginNeeded: location.hostname === 'accounts.google.com',
          isFlow: location.hostname === 'flow.google.com',
          isHomePage,
          activeHomeTab,
          isEditPage,
          segmentCount,
          activeSnackbar: snackbarText || null,
          hasProgressPercent: /\\b\\d{1,2}%/.test(bodyText),
          hasStopButton: !!stopBtn,
          bodyTextSnippet: bodyText.slice(0, 300),
          bodyTailSnippet: tail
        };
      })()`,
      returnByValue: true
    });

    const val = evalRes?.result?.value;
    if (!val || typeof val !== "object") return evalRes;
    const layerState = detectLayerTaskState(val.bodyTailSnippet || val.bodyTextSnippet || "", val.activeSnackbar || "");
    const isGenerating = Boolean(val.hasProgressPercent || val.hasStopButton || layerState.isExtracting);
    const { hasProgressPercent, hasStopButton, ...rest } = val;
    return {
      ...rest,
      isGenerating,
      isFindingSegments: layerState.isFindingSegments,
      isLayerExtracting: layerState.isExtracting,
      isLayerExtractedDone: layerState.isExtractedDone,
      ...detectPolicyBlock(val.bodyTailSnippet || val.bodyTextSnippet || "")
    };
  }

  let payload = await readStatusOnce();
  if (wait && payload && typeof payload === "object") {
    const start = Date.now();
    while (payload.isGenerating && !payload.policyBlocked && (Date.now() - start < timeoutMs)) {
      await new Promise(r => setTimeout(r, pollIntervalMs));
      payload = await readStatusOnce();
    }
    payload = {
      ...payload,
      waitedMs: Date.now() - start,
      timedOut: Boolean(payload.isGenerating && !payload.policyBlocked && (Date.now() - start >= timeoutMs))
    };
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify(payload, null, 2)
    }]
  };
}

export function isFlowHomeUrl(url) {
  if (!url || typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return parsed.hostname === "flow.google.com" && (parsed.pathname === "/" || parsed.pathname === "");
  } catch {
    return false;
  }
}

export function shouldAutoSwitchProjectsTab(selector) {
  if (!selector || typeof selector !== "string") return false;
  // 빠른 흐름 탭 자체를 누르려는 경우는 제외
  if (/빠른\s*흐름|quick[-\s]*flows?/i.test(selector)) return false;
  return true;
}

export async function ensureProjectsTab(ws, { timeoutMs = 4000 } = {}) {
  const safeTimeout = Math.min(Math.max(Number(timeoutMs) || 4000, 500), 10000);
  const evalRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(async () => {
      const deadline = Date.now() + ${safeTimeout};
      const isHome = () => location.hostname === 'flow.google.com' && (location.pathname === '/' || location.pathname === '');
      const findProjectsTab = () => {
        const byAttr = document.querySelector('button[role="tab"][id$="-tab-projects"], button[role="tab"][aria-controls$="-panel-projects"]');
        if (byAttr) return byAttr;
        return Array.from(document.querySelectorAll('button[role="tab"]')).find(el => /프로젝트|Projects/i.test(el.innerText || '')) || null;
      };

      while (Date.now() < deadline) {
        if (!isHome()) return { isHome: false, switched: false, activeTab: null, hasNewProjectButton: false };
        const projTab = findProjectsTab();
        if (projTab) {
          const alreadySelected = projTab.getAttribute('aria-selected') === 'true';
          if (!alreadySelected) {
            projTab.click();
            const waitUntil = Math.min(Date.now() + 2000, deadline);
            while (Date.now() < waitUntil) {
              if (projTab.getAttribute('aria-selected') === 'true' && document.querySelector('.projects-grid-new-project-button')) break;
              await new Promise(r => setTimeout(r, 150));
            }
          }
          return {
            isHome: true,
            switched: !alreadySelected && projTab.getAttribute('aria-selected') === 'true',
            activeTab: projTab.getAttribute('aria-selected') === 'true' ? 'projects' : 'quick_flows',
            hasNewProjectButton: !!document.querySelector('.projects-grid-new-project-button')
          };
        }
        await new Promise(r => setTimeout(r, 200));
      }
      return { isHome: isHome(), switched: false, activeTab: null, hasNewProjectButton: !!document.querySelector('.projects-grid-new-project-button') };
    })()`,
    returnByValue: true,
    awaitPromise: true
  });
  return evalRes?.result?.value || { isHome: false, switched: false, activeTab: null, hasNewProjectButton: false };
}

export async function handleFlowNavigate(args) {
  const url = args?.url || "https://flow.google.com/";
  const openProjectsTab = args?.openProjectsTab !== false;
  const ws = await getActiveWs();
  await sendCdp(ws, "Page.navigate", { url });

  let tabResult = null;
  if (openProjectsTab && isFlowHomeUrl(url)) {
    await new Promise(r => setTimeout(r, 800));
    tabResult = await ensureProjectsTab(ws, { timeoutMs: 5000 });
  }

  return {
    content: [{
      type: "text",
      text: tabResult
        ? JSON.stringify({
            message: `페이지를 ${url} 로 이동했습니다.`,
            projectsTab: tabResult
          }, null, 2)
        : `페이지를 ${url} 로 이동했습니다.`
    }]
  };
}

export async function handleFlowEval(args) {
  const script = args?.script;
  if (!script) throw new Error("script 매개변수가 필요합니다.");
  const ws = await getActiveWs();
  const res = await sendCdp(ws, "Runtime.evaluate", {
    expression: script,
    returnByValue: true,
    awaitPromise: true
  });

  return {
    content: [{
      type: "text",
      text: JSON.stringify(res?.result?.value ?? res?.result ?? res, null, 2)
    }]
  };
}

export async function handleFlowClick(args) {
  const { selector } = args;
  if (!selector) throw new Error("selector 매개변수가 필요합니다.");
  const ws = await getActiveWs();
  
  // 1. 요소 위치 및 태그 정보 조회.
  // 좌표 클릭이 실제로 그 요소에 닿는지(elementFromPoint) 함께 확인한다.
  const sel = JSON.stringify(selector);
  const locateScript = `(() => {
    let el = null;
    try { el = document.querySelector(${sel}); } catch (e) { /* 텍스트를 선택자로 넘긴 경우 */ }
    if (!el) {
      const buttons = Array.from(document.querySelectorAll('button, a, [role="button"], [aria-label]'));
      el = buttons.find(b => (b.innerText || '').includes(${sel}) || b.getAttribute('aria-label') === ${sel});
    }
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const rect = el.getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    window.__flowClickTarget = el;
    return {
      tagName: el.tagName,
      text: (el.innerText || '').slice(0, 200),
      x, y,
      hitsTarget: !!hit && (hit === el || el.contains(hit) || hit.contains(el))
    };
  })()`;

  let locateRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: locateScript,
    returnByValue: true
  });

  let targetInfo = locateRes?.result?.value;
  let switchedProjectsTab = false;
  if (!targetInfo && shouldAutoSwitchProjectsTab(selector)) {
    const tabRes = await ensureProjectsTab(ws, { timeoutMs: 2500 });
    if (tabRes?.switched) {
      switchedProjectsTab = true;
      locateRes = await sendCdp(ws, "Runtime.evaluate", {
        expression: locateScript,
        returnByValue: true
      });
      targetInfo = locateRes?.result?.value;
    }
  }
  if (!targetInfo) {
    return {
      content: [{
        type: "text",
        text: JSON.stringify({ success: false, switchedProjectsTab, error: '요소를 찾을 수 없습니다: ' + selector }, null, 2)
      }]
    };
  }

  // 2. CDP 마우스 이벤트로 정확한 물리 클릭 발생 (Angular/Material/ProseMirror 대응).
  // 예전에는 물리 클릭 뒤에 JS el.click()을 "폴백"으로 또 보내서 한 번에 두 번 눌렸다
  // → 메뉴 트리거가 열렸다 바로 닫히는 증상(AGENTS.md 16절 함정)의 원인. 이제 둘 중 하나만 보낸다.
  let method = "js";
  try {
    if (targetInfo.hitsTarget && targetInfo.x > 0 && targetInfo.y > 0) {
      method = "mouse";
      await sendCdp(ws, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: Math.round(targetInfo.x),
        y: Math.round(targetInfo.y),
        button: "left",
        clickCount: 1
      });
      await sendCdp(ws, "Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: Math.round(targetInfo.x),
        y: Math.round(targetInfo.y),
        button: "left",
        clickCount: 1
      });
    } else {
      // 3. 좌표가 다른 요소(오버레이 등)에 가려졌거나 화면 밖이면 JS 클릭만 보낸다.
      await sendCdp(ws, "Runtime.evaluate", {
        expression: `(() => { const el = window.__flowClickTarget; delete window.__flowClickTarget; if (el) el.click(); })()`
      });
    }
  } finally {
    await sendCdp(ws, "Runtime.evaluate", {
      expression: `delete window.__flowClickTarget;`
    }).catch(() => {});
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify({ success: true, method, ...(switchedProjectsTab ? { switchedProjectsTab: true } : {}), ...targetInfo }, null, 2)
    }]
  };
}

/** 도구의 답이 { success: false }이면 그 이유를, 아니면 null을 돌려준다. */
export function replyError(reply) {
  try {
    const body = JSON.parse(reply.content[0].text);
    return body.success === false ? body.error || "알 수 없는 실패" : null;
  } catch {
    return null;
  }
}

export async function handleFlowType(args) {
  const { selector, text, submit = false, sanitizePolicy = false } = args;
  if (!text) throw new Error("text 매개변수가 필요합니다.");
  const ws = await getActiveWs();

  let finalText = text;
  let sanitizedTerms = [];
  if (sanitizePolicy) {
    const res = sanitizePolicyTerms(text);
    finalText = res.text;
    sanitizedTerms = res.replacements;
  }
  
  const script = `(() => {
    let inputStr = ${JSON.stringify(finalText)};
    let el = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : null};
    if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA' && !el.isContentEditable)) {
      const pm = document.querySelector('.ProseMirror');
      if (pm) {
        el = pm;
      } else {
        const inputs = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], input[type="text"]'));
        if (inputs.length > 0) el = inputs[0];
      }
    }
    if (!el) return { success: false, error: '입력 필드를 찾을 수 없습니다.' };
    el.focus();
    
    if (el.classList.contains('ProseMirror') || el.isContentEditable) {
      document.execCommand('selectAll', false, null);
      document.execCommand('delete', false, null);
      document.execCommand('insertText', false, inputStr);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      el.value = inputStr;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { success: true, value: inputStr };
  })()`;

  const res = await sendCdp(ws, "Runtime.evaluate", {
    expression: script,
    returnByValue: true
  });

  let payload = res?.result?.value ?? { success: false, error: "프롬프트 입력 스크립트가 답하지 않았습니다." };
  // 입력에 실패했는데 생성을 누르면 상자에 남아 있던 예전 프롬프트로 크레딧을 쓴다
  if (submit && payload.success) {
    await new Promise(r => setTimeout(r, 200));
    const click = await handleFlowClick({ selector: '[aria-label="생성 시작"], button[aria-label*="Generate"], button[aria-label*="Start generating"]' });
    if (replyError(click)) {
      payload = { ...payload, success: false, error: "프롬프트는 입력했지만 '생성 시작' 버튼을 찾지 못해 생성하지 않았습니다." };
    }
  }
  if (sanitizedTerms.length > 0) payload.sanitizedTerms = sanitizedTerms;

  return {
    content: [{
      type: "text",
      text: JSON.stringify(payload, null, 2)
    }]
  };
}

export async function handleFlowUploadMedia(args) {
  const {
    files,
    neutralNames = true,
    stripMetadata = true,
    uploadNames
  } = args;
  if (!files || !Array.isArray(files) || files.length === 0) {
    throw new Error("files 매개변수(파일 경로 배열)가 필요합니다.");
  }

  // 모든 파일 경로 존재 여부 검사
  for (const file of files) {
    if (!existsSync(file)) {
      throw new Error(`파일을 찾을 수 없습니다: ${file}`);
    }
  }

  const ws = await getActiveWs();

  // 파일을 Base64로 인코딩하여 DataTransfer 드래그앤드롭으로 안정적 주입
  // (정책 필터 오탐 방지를 위해 기본값으로 PNG 메타데이터 청크를 제거하고 중립 ASCII 파일명을 사용)
  const useNeutral = neutralNames !== false;
  const shouldStrip = stripMetadata !== false;
  const fileDataList = files.map((filePath, idx) => {
    const rawBuf = readFileSync(filePath);
    const { buffer: cleanBuf, strippedChunks } = shouldStrip
      ? stripPngMetadata(rawBuf)
      : { buffer: rawBuf, strippedChunks: [] };

    const originalName = basename(filePath);
    const origExt = extname(filePath).toLowerCase() || ".png";
    let name = originalName;
    if (Array.isArray(uploadNames) && uploadNames[idx]) {
      name = safeFileName(uploadNames[idx]);
      if (!extname(name)) name += origExt;
    } else if (useNeutral) {
      name = buildNeutralUploadName(filePath, idx, cleanBuf);
    }

    rememberAssetAliases(uploadedAssetAliases, filePath, name);

    const b64 = cleanBuf.toString("base64");
    const ext = extname(name).toLowerCase();
    const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    return {
      originalPath: filePath,
      originalName,
      name,
      mime,
      b64,
      strippedMetadataChunks: strippedChunks
    };
  });

  const payloadForPage = fileDataList.map(({ name, mime, b64 }) => ({ name, mime, b64 }));
  const uploadScript = `(async () => {
    const filesToDrop = ${JSON.stringify(payloadForPage)};
    const dt = new DataTransfer();
    for (const f of filesToDrop) {
      // 일반 배열을 거치지 않고 바로 바이트로 (수 MB 이미지에서 메모리·시간 절약)
      const blob = await (await fetch('data:' + f.mime + ';base64,' + f.b64)).blob();
      const file = new File([blob], f.name, { type: f.mime });
      dt.items.add(file);
    }

    const dropTarget = document.querySelector('.grid-area-wrapper') || document.querySelector('main') || document.body;
    dropTarget.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
    dropTarget.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true }));
    dropTarget.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true }));
    return { success: true, count: filesToDrop.length, target: dropTarget.className || dropTarget.tagName };
  })()`;

  const dropRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: uploadScript,
    returnByValue: true,
    awaitPromise: true
  });

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: "success",
        message: "미디어 파일이 DataTransfer 드래그앤드롭 파이프라인으로 성공적으로 업로드되었습니다.",
        neutralNames: useNeutral,
        stripMetadata: shouldStrip,
        uploadedFiles: files,
        uploadedAssets: fileDataList.map(({ originalPath, originalName, name, strippedMetadataChunks }) => ({
          originalPath,
          originalName,
          uploadedName: name,
          strippedMetadataChunks
        })),
        detail: dropRes?.result?.value
      }, null, 2)
    }]
  };
}

export async function handleFlowScreenshot(args) {
  const ws = await getActiveWs();
  const cdpRes = await sendCdp(ws, "Page.captureScreenshot", { format: "png" });
  const buffer = Buffer.from(cdpRes.data, "base64");
  const filename = `flow_screenshot_${Date.now()}.png`;
  const outPath = args?.savePath || join(tmpdir(), filename);
  await writeFile(outPath, buffer);

  return {
    content: [
      {
        type: "text",
        text: `스크린샷이 저장되었습니다: ${outPath}`
      }
    ]
  };
}

export async function handleFlowGetDownloads(args) {
  if (!existsSync(DOWNLOADS_DIR)) {
    return { content: [{ type: "text", text: `다운로드 폴더가 아직 존재하지 않습니다: ${DOWNLOADS_DIR}` }] };
  }

  // 워터마크 일괄 제거 요청 시 (오류는 삼키지 않고 결과에 담아 돌려준다)
  let watermarkResult = null;
  if (args?.removeWatermarks) {
    try {
      watermarkResult = await runWatermarkRemover(DOWNLOADS_DIR, true, true);
    } catch (err) {
      watermarkResult = { error: err.message };
    }
  }

  const files = listFiles(DOWNLOADS_DIR);

  const destFolder = args?.destinationFolder;
  const copyCount = Math.min(Math.max(Number(args?.count) || 1, 1), 50);
  let copied = [];
  if (destFolder && files.length > 0) {
    if (!existsSync(destFolder)) mkdirSync(destFolder, { recursive: true });
    for (const file of files.slice(0, copyCount)) {
      copied.push({ source: file.path, destination: copyNewFile(file.path, destFolder) });
    }
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        downloadsDir: DOWNLOADS_DIR,
        recentFiles: files.slice(0, 10),
        copied,
        ...(watermarkResult ? { watermarkResult } : {})
      }, null, 2)
    }]
  };
}


export async function handleFlowRemoveWatermarks(args) {
  const targetPath = args?.path || DOWNLOADS_DIR;
  const deleteOriginal = args?.deleteOriginal !== false; // 기본값: true (워터마크 원본 삭제)
  const outputFilename = args?.outputFilename || args?.outputName || args?.filename;
  const safeOut = outputFilename ? safeFileName(outputFilename) : null;
  const outputPath = args?.outputPath || (safeOut ? join(DOWNLOADS_DIR, safeOut.toLowerCase().endsWith(".png") ? safeOut : safeOut + ".png") : null);

  if (!existsSync(targetPath)) {
    throw new Error(`대상을 찾을 수 없습니다: ${targetPath}`);
  }

  const stat = statSync(targetPath);
  const isDir = stat.isDirectory();
  const res = await runWatermarkRemover(targetPath, isDir, deleteOriginal, outputPath);

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: "success",
        message: "워터마크 인페인팅 복원이 완료되었으며 지정된 파일명으로 저장되었습니다.",
        targetPath,
        savedPath: outputPath || targetPath,
        isDir,
        result: res
      }, null, 2)
    }]
  };
}
