import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, dirname, basename, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import {
  stripPngMetadata,
  buildNeutralUploadName,
  rememberAssetAliases,
  resolveAssetCandidates,
  sanitizePolicyTerms,
  detectPolicyBlock
} from "./safety.mjs";

const DEFAULT_PORT = 9334;
// 저장소 위치를 하드코딩하지 않고 이 파일 위치(mcp/)에서 계산한다.
// (예전 하드코딩 경로 "...\\bin\Debug\\..."는 JS에서 "\D"가 "D"로 풀려 Debug 빌드를 영영 못 찾았다)
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_EXE_PATHS = [
  join(REPO_ROOT, "publish", "win-x64", "google flow custom.exe"),
  join(REPO_ROOT, "google flow custom", "bin", "Release", "net10.0", "google flow custom.exe"),
  join(REPO_ROOT, "google flow custom", "bin", "Debug", "net10.0", "google flow custom.exe")
];
const DOWNLOADS_DIR = join(homedir(), "Downloads", "GoogleFlow_Downloads");
const WATERMARK_SCRIPT_PATH = join(REPO_ROOT, "google flow custom", "Scripts", "remove_watermark.py");

/**
 * remove_watermark.py 실행. targetPath는 파일 경로, 폴더 경로, 또는 파일 경로 배열(한 번의 python 실행으로 일괄 처리).
 * python + OpenCV 기동이 1초 가까이 걸리므로 여러 장은 배열로 넘겨 프로세스를 한 번만 띄운다.
 */
function runWatermarkRemover(targetPath, isDir = false, deleteOriginal = true, outputPath = null) {
  return new Promise((resolve, reject) => {
    const pyArgs = [WATERMARK_SCRIPT_PATH];
    if (Array.isArray(targetPath)) {
      pyArgs.push("--files", ...targetPath);
    } else if (isDir) {
      pyArgs.push("--dir", targetPath);
    } else {
      pyArgs.push("--file", targetPath);
      if (outputPath) {
        pyArgs.push("--out", outputPath);
      }
    }
    if (deleteOriginal) {
      pyArgs.push("--delete-original");
    }

    // PYTHONUTF8: 파이프 출력이 cp949로 나가면 한글 파일명이 깨지거나 UnicodeEncodeError로 죽는다.
    const py = spawn("python", pyArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" }
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timeoutMs = 120000;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { py.kill(); } catch {}
      reject(new Error(`워터마크 제거 스크립트 시간 초과 (${timeoutMs / 1000}초)`));
    }, timeoutMs);

    py.stdout.setEncoding("utf8");
    py.stderr.setEncoding("utf8");
    py.stdout.on("data", chunk => stdout += chunk);
    py.stderr.on("data", chunk => stderr += chunk);
    // python이 PATH에 없으면 'error' 이벤트가 나는데, 리스너가 없으면 MCP 프로세스 전체가 죽는다.
    py.on("error", err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`python 실행 실패: ${err.message} (PATH에 python과 opencv-python, numpy 필요)`));
    });
    py.on("close", code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`워터마크 제거 스크립트 실행 실패 (코드 ${code}): ${stderr}`));
      } else {
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve({ raw: stdout });
        }
      }
    });
  });
}

let activeWs = null;
let activePort = DEFAULT_PORT;
let nextReqId = 1;
const uploadedAssetAliases = new Map();

async function getPages(port = DEFAULT_PORT) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function ensureAppRunning(port = DEFAULT_PORT) {
  activePort = port;
  let pages = await getPages(port);
  if (pages && pages.length > 0) return { port, pages };

  let exePath = DEFAULT_EXE_PATHS.find(p => existsSync(p));
  if (!exePath) {
    throw new Error("google flow custom.exe 실행 파일을 찾을 수 없습니다.");
  }

  let spawnError = null;
  const child = spawn(exePath, [], {
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`
    }
  });
  child.on("error", err => { spawnError = err; }); // 리스너가 없으면 실행 실패 시 MCP 프로세스가 죽는다
  child.unref();

  // 최대 15초 대기 (짧게 자주 확인해 준비되는 즉시 반환)
  const start = Date.now();
  while (Date.now() - start < 15000) {
    await new Promise(r => setTimeout(r, 400));
    if (spawnError) throw new Error(`앱 실행 실패: ${spawnError.message}`);
    pages = await getPages(port);
    if (pages && pages.length > 0) {
      return { port, pages };
    }
  }

  throw new Error(
    `Google Flow Custom 앱을 시작했으나 CDP 포트(${port}) 응답을 받지 못했습니다. ` +
    "이미 수동으로 실행 중인 Google Flow Custom 창이 있다면 먼저 닫고 다시 flow_launch를 호출해 주세요."
  );
}

async function getActiveWs(port = activePort) {
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    return activeWs;
  }

  const pages = await getPages(port);
  if (!pages || pages.length === 0) {
    throw new Error("실행 중인 Flow 페이지를 찾을 수 없습니다. flow_launch를 먼저 호출해주세요.");
  }

  // flow.google.com 페이지 우선, 없으면 첫 번째 page 타입
  let target = pages.find(p => p.url && p.url.includes("flow.google.com") && p.webSocketDebuggerUrl);
  if (!target) {
    target = pages.find(p => p.type === "page" && p.webSocketDebuggerUrl);
  }
  if (!target) target = pages[0];

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP WebSocket 연결 시간 초과")), 5000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(new Error("CDP WebSocket 연결 실패")); };
  });
  // 앱을 껐다 켜면 예전 소켓이 닫힌다. 닫힌 소켓을 붙잡고 있지 않도록 비운다.
  ws.onclose = () => { if (activeWs === ws) activeWs = null; };

  activeWs = ws;
  return ws;
}

function sendCdp(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = nextReqId++;
    const timer = setTimeout(() => {
      ws.removeEventListener("message", handler);
      reject(new Error(`CDP 요청 시간 초과: ${method}`));
    }, 20000);

    const handler = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.id === id) {
          clearTimeout(timer);
          ws.removeEventListener("message", handler);
          if (msg.error) {
            reject(new Error(`CDP 오류 (${method}): ${JSON.stringify(msg.error)}`));
          } else {
            resolve(msg.result);
          }
        }
      } catch (err) {
        // ignore parse error
      }
    };

    ws.addEventListener("message", handler);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

// ================= Tool Handlers =================

async function handleFlowLaunch(args) {
  const port = args?.port || DEFAULT_PORT;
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

/**
 * Google Flow 페이지 텍스트/스낵바에서 레이어 분리·추출·세그먼트 분석 진행 상태를 판별한다.
 */
function detectLayerTaskState(bodyText = "", snackbarText = "") {
  const combined = `${snackbarText || ""}\n${bodyText || ""}`;
  const isFindingSegments = /세그먼트 찾는 중|Finding segments|Detecting segments/i.test(combined);
  const isExtracting = /추출 중|배경 삭제 중|적용 중|Extracting|Removing background|Applying changes/i.test(snackbarText || "")
    || /추출 중…|배경 삭제 중…|Extracting…|Removing background…/i.test(bodyText || "");
  const isExtractedDone = /추출됨|Extracted|이미지 보기|View image/i.test(snackbarText || "");
  return {
    isFindingSegments,
    isExtracting,
    isExtractedDone
  };
}

async function handleFlowStatus(args) {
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
        return {
          url: location.href,
          title: document.title,
          isLoginNeeded: location.hostname === 'accounts.google.com',
          isFlow: location.hostname === 'flow.google.com',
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

async function handleFlowNavigate(args) {
  const url = args?.url || "https://flow.google.com/";
  const ws = await getActiveWs();
  await sendCdp(ws, "Page.navigate", { url });
  return {
    content: [{
      type: "text",
      text: `페이지를 ${url} 로 이동했습니다.`
    }]
  };
}

async function handleFlowEval(args) {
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

async function handleFlowClick(args) {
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

  const locateRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: locateScript,
    returnByValue: true
  });

  const targetInfo = locateRes?.result?.value;
  if (!targetInfo) {
    return {
      content: [{
        type: "text",
        text: JSON.stringify({ success: false, error: '요소를 찾을 수 없습니다: ' + selector }, null, 2)
      }]
    };
  }

  // 2. CDP 마우스 이벤트로 정확한 물리 클릭 발생 (Angular/Material/ProseMirror 대응).
  // 예전에는 물리 클릭 뒤에 JS el.click()을 "폴백"으로 또 보내서 한 번에 두 번 눌렸다
  // → 메뉴 트리거가 열렸다 바로 닫히는 증상(AGENTS.md 16절 함정)의 원인. 이제 둘 중 하나만 보낸다.
  let method = "js";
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
      expression: `(() => { const el = window.__flowClickTarget; if (el) el.click(); })()`
    });
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify({ success: true, method, ...targetInfo }, null, 2)
    }]
  };
}

async function handleFlowType(args) {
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

  if (submit) {
    await new Promise(r => setTimeout(r, 200));
    await handleFlowClick({ selector: '[aria-label="생성 시작"]' });
  }

  const payload = res?.result?.value || res;
  if (sanitizedTerms.length > 0 && payload && typeof payload === "object") {
    payload.sanitizedTerms = sanitizedTerms;
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify(payload, null, 2)
    }]
  };
}

async function handleFlowUploadMedia(args) {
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

/**
 * 유튜브 썸네일 & 리듬게임 커스텀 차트용 알잘딱 타이포그래피 생성 도구
 * (하단 와이드 2단 배치, 네온 아우터 글로우, 이중 외곽선, 네거티브 스페이스 심볼 음각 및 장르/곡 테마 연출)
 * 한국어 요청 시 한글 철자 왜곡/외계어/오탈자/한자 치환 원천 차단 및 카운터 홀 장식 배제로 순수 획 보존
 * 글자 수 및 구도에 따른 과대화 방지 적절 크기(Scale) 자동 판단 로직 내장
 */
async function handleFlowGenerateTypography(args) {
  const {
    title,
    subtitle = "CUSTOM CHART",
    themeColor = "Vibrant Crimson / Vivid Ruby (#ff2244)",
    symbolIdea = "sparkling starburst and diamond twinkle silhouettes",
    stylePrompt = "heavy bold textured lettering with intense neon outer glow, dark embossed bevel and double borders",
    placement = "lower wide center foreground across the bottom",
    negativeSpaceTarget,
    inferenceReasoning = "",
    language = "auto",
    sizeScale = "auto",
    subtitleStyle = "auto",
    singleLine = false,
    designMode = "auto",
    letterIcons,
    referenceAssets,
    transparent = false,
    model,
    resolution,
    aspectRatio,
    count = 4,
    sanitizePolicy = true,
    submit = true
  } = args;

  if (!title) throw new Error("title(곡 또는 작품 메인 제목) 매개변수가 필요합니다.");

  // 정책 필터 오탐 완화: 스타일·심볼·테마색 묘사에서만 트리거 어휘를 순화하며, 곡 제목(title)·부제(subtitle)는 원형 유지
  const sanitizedTerms = [];
  const applySanitize = (val) => {
    const raw = String(val ?? "");
    if (sanitizePolicy && typeof sanitizePolicyTerms === "function") {
      const res = sanitizePolicyTerms(raw);
      if (res.replacements.length > 0) sanitizedTerms.push(...res.replacements);
      return res.text;
    }
    return raw;
  };
  const safeThemeColor = applySanitize(themeColor);
  const safeSymbolIdea = applySanitize(symbolIdea);
  const safeStylePrompt = applySanitize(stylePrompt);

  // 디자인 모드 (2026-12-02 사용자 결정): 애니/게임 원작 썸네일은 네온 리듬게임 로고가 아니라
  // 원작 공식 로고처럼 "글자 하나를 테마 아이콘으로 바꾸는" 네이티브 네이밍 센스가 알잘딱.
  // (요괴워치 실측: CUSTOM의 O → 지바냥 얼굴, CHART의 A → 위스퍼 얼굴. 닌자면 수리검을 A·B·O 구멍에.)
  const animeHint = /anime|manga|cartoon|chibi|official .*logo|애니|만화|요괴|yo-?kai|アニメ|漫画|マンガ|ちび|妖怪|公式ロゴ/i;
  const isAnimeMode = designMode === "anime" ||
    (designMode === "auto" && animeHint.test(`${stylePrompt} ${safeStylePrompt} ${inferenceReasoning} ${symbolIdea} ${safeSymbolIdea}`));
  const effectiveSubtitleStyle = (isAnimeMode && subtitleStyle === "auto") ? "matching" : subtitleStyle;
  const effectiveStyle = isAnimeMode
    ? `official anime / game title logo lettering${args.stylePrompt ? ` (${safeStylePrompt})` : ""}: extra-bold chunky rounded cartoon letters, bright vertical gradient fill with halftone dot shading, a thick white outer stroke plus a dark outermost outline, small glossy cel-shaded highlights, letters slightly bouncing and tilted in a playful rhythm. Flat cel-shaded anime logo finish — no neon glow, no metallic bevel`
    : safeStylePrompt;
  const effectiveColor = (isAnimeMode && !args.themeColor) ? "sunny yellow-to-orange" : safeThemeColor;

  // 글자 → 아이콘 치환 목록. 지정이 없으면 애니 모드에서 영문 닫힌 루프 글자 중 최대 2개를 자동 선택.
  // symbolIdea에 "|" 또는 ";"로 여러 모티브를 주면(이미지 추론 결과 그대로) 고른 글자에 순서대로 하나씩 배정한다.
  //   예: "a cute Jibanyan face | a Whisper ghost face" → CUSTOM의 O=지바냥, CHART의 A=위스퍼
  const symbolList = String(safeSymbolIdea).split(/\s*[|;]\s*/).filter(Boolean);
  const symbolText = symbolList.join(" and ");
  const ICON_LETTER_PRIORITY = ["O", "A", "Q", "D", "B", "P", "R", "0", "8"];
  const pickIconLetters = (text, _icon, max = 2) => {
    const picks = [];
    const words = text.toUpperCase().split(/\s+/).filter(Boolean);
    for (const L of ICON_LETTER_PRIORITY) {
      if (picks.length >= max) break;
      // 단어마다 하나씩만 (같은 단어에 아이콘 2개 몰리면 읽기 어려움)
      const used = new Set(picks.map(p => p.word));
      const word = words.find(w => w.includes(L) && !used.has(w));
      if (word && !picks.some(p => p.letter === L)) picks.push({ letter: L, word, icon: symbolList[picks.length % symbolList.length] });
    }
    return picks;
  };
  const describeIcons = (icons) => icons.map(({ letter, word, icon }) =>
    `the letter "${letter}"${word ? ` in "${word}"` : ""} is replaced by ${icon}`).join(", and ");
  const ICON_RULE = "drawn as a cute sticker-like emblem in the same logo outline style, filling the letter's round shape / inner counter so the word still reads naturally (native anime logo naming sense, like the Yo-kai Watch logo)";
  const explicitIcons = Array.isArray(letterIcons)
    ? letterIcons.filter(x => x && x.letter && x.icon).map(x => ({ ...x, icon: applySanitize(x.icon) }))
    : [];
  const isHangulJamo = (s) => /[ㄱ-ㅎㅏ-ㅣ가-힣]/.test(s);
  const isJapaneseChar = (s) => /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\uFF66-\uFF9F\u4E00-\u9FFF\u3400-\u4DBF]/.test(s);

  // 언어 감지: ko / ja / en (jp 별칭 허용)
  // (문자 클래스 안의 "|"는 글자 '|' 자체로 매칭되므로 넣지 않는다)
  const combinedText = title + (subtitle || "");
  const hasKorean = /[ㄱ-ㅎㅏ-ㅣ가-힣]/.test(combinedText);
  const hasJapanese = /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\uFF66-\uFF9F\u4E00-\u9FFF\u3400-\u4DBF]/.test(combinedText);
  const lang = String(language || "auto").toLowerCase();
  const isKoreanMode = lang === "ko" || (lang === "auto" && hasKorean);
  const isJapaneseMode = !isKoreanMode && (lang === "ja" || lang === "jp" || (lang === "auto" && hasJapanese));
  const detectedLanguage = isKoreanMode ? "ko" : isJapaneseMode ? "ja" : "en";

  // 배치 위치(placement) 지침 정밀화.
  // 위치 문장과 "여백(clearance)" 문장은 반드시 같은 방향을 가리켜야 한다.
  // (2026-11-28 실측: 하단 배치인데 여백 문장이 항상 "upper headroom"을 지시해 지시가 충돌 →
  //  Your Reality 테스트에서 타이틀이 가운데가 아닌 왼쪽 아래 구석으로 밀려남)
  const isTopPlacement = /top|upper|high/i.test(placement);
  const isBottomPlacement = !isTopPlacement && /bottom|lower/i.test(placement);
  // 얼굴 보호 규칙 (2026-11-28 사용자 결정): 몸(상체·하체·팔·다리·옷·머리카락 끝)은 가려도 되지만 얼굴은 절대 가리지 않는다.
  // 예전에는 "상체 아래로", "머리·어깨·모자 위로"처럼 몸 전체를 피하게 해서 자리가 부족했고, 정작 중요한 얼굴만 지키면 된다.
  const FACE_RULE = "FACE PROTECTION RULE: the title may freely overlap characters' bodies (torso, arms, hands, legs, clothing, or the ends of long hair), but it must NEVER cover, cross, or touch any character's face (forehead, eyes, nose, mouth, cheeks, chin). Every face must remain 100% fully visible with a clear gap around it.";
  let placementInstruction = placement;
  let clearanceInstruction = FACE_RULE;
  if (isTopPlacement) {
    placementInstruction = "high upper headroom near the top border of the frame, horizontally centered on the frame's vertical center line, above the characters' faces";
    clearanceInstruction = `The title stays high near the top border; it may overlap hats, hair, or headwear if needed. ${FACE_RULE}`;
  } else if (isBottomPlacement) {
    placementInstruction = "lower wide foreground near the bottom edge of the frame, horizontally centered on the frame's vertical center line (equal empty space on the left and right), sitting low with a small bottom margin";
    clearanceInstruction = `The title stays low near the bottom edge and never drifts into a left or right corner; it may overlap the characters' bodies or legs. ${FACE_RULE}`;
  }

  // 적절한 크기(scale/proportion) 자동 판단 로직
  let scaleInstruction = "";
  const titleLength = title.trim().length;

  if (sizeScale === "slim" || singleLine) {
    scaleInstruction = `ultra-slim and sleek horizontal strip proportion occupying strictly around 6-9% of the canvas height and at most 32-35% canvas width, sitting very thin and flat${isBottomPlacement ? " near the bottom border" : isTopPlacement ? " near the top border" : ""}`;
  } else if (sizeScale === "compact") {
    scaleInstruction = "modest, subtle compact logo badge size occupying only roughly 10-14% of the canvas height and at most 28-30% canvas width, maintaining huge open margins";
  } else if (sizeScale === "large") {
    scaleInstruction = "prominent large scale occupying approximately 25-30% of the canvas height";
  } else if (sizeScale === "balanced") {
    scaleInstruction = "tasteful, modest medium-compact scale occupying strictly around 14-18% of the canvas height and at most 35% canvas width, never oversized";
  } else {
    // auto 모드: 과대화를 방지하는 단정하고 아담한 타이틀 로고 뱃지 크기 (12-16% 세로, 30-35% 가로)
    scaleInstruction = "tasteful, modest compact rhythm game title badge scale. The total combined typography height (both lines together) must occupy strictly around 12-16% of the overall frame height, and span at most 30-35% of the frame width. It must sit neatly and cleanly with generous empty buffer space on all sides, strictly avoiding huge billboard text";
  }

  // 네거티브 스페이스 기본 타깃 글자 (영문 카운터 음각용과 언어별 메타 정보 분리)
  const englishTargetLetters = negativeSpaceTarget || "A, P, B, O, R, D";
  let targetLetters = negativeSpaceTarget;
  if (!targetLetters) {
    targetLetters = isKoreanMode
      ? "ㅇ, ㅁ, ㅂ, ㅍ, ㅎ, 0, 2, 8, B, P, R, D"
      : isJapaneseMode
        ? "O, A, P, B, R, D"
        : "A, P, B, O, R";
  }

  const refList = Array.isArray(referenceAssets) ? referenceAssets.filter(Boolean) : [];
  const isTransparent = transparent === true;
  const promptParts = isTransparent
    ? [
        refList.length > 0
          ? `Use the attached image(s) strictly as visual theme, color palette, and logo lettering style references ONLY — do NOT include their background, scenery, or characters in the output.`
          : "",
        `TRUE TRANSPARENCY RULE: Render ONLY the isolated title typography logo centered on a 100% true transparent background (real alpha-channel PNG transparency). Absolutely NO checkerboard pattern, NO solid white or black backdrop box, NO background scenery, and NO opaque rectangle behind the text. Keep all outer contours, outlines, and subtle glow edges cleanly anti-aliased against true alpha transparency.`,
        `Create an ultra high-quality, professional ${isAnimeMode ? "anime-style" : "rhythm game /"} YouTube thumbnail title logo graphic with generous clean transparent padding around all edges.`,
        `PROPORTION & SIZE SCALE CONTROL: Keep the typography cleanly framed and centered with balanced margins so no stroke, outline, or glow is clipped by the image borders.`
      ]
    : [
        refList.length > 1
          ? `Edit the FIRST attached image only. The other attached image(s) are STYLE REFERENCES for the title lettering — copy their logo lettering style closely, but do not paste their background or contents into the scene.`
          : "",
        `Keep this exact image, character face, pose, outfit, and background composition completely 100% intact and unchanged across BOTH the left and right halves of the frame.`,
        `STRICT BACKGROUND PRESERVATION: Do not alter, redraw, smooth, blur, darken, or erase ANY background detail on either the left or right side — preserve subtle dark wall textures, architectural panel seams, rivets, decorative marks (such as "Z" or icons), sparkles/stars, floor lines, lighting, and color contrast exactly as in the original image outside the typography overlay.`,
        `Overlay an ultra high-quality, professional ${isAnimeMode ? "anime-style" : "rhythm game /"} YouTube thumbnail typography title positioned at the ${placementInstruction}.`,
        `PROPORTION & SIZE SCALE CONTROL: Render the typography title at a ${scaleInstruction}. ${clearanceInstruction} Absolutely never balloon into an oversized giant headline or touch any character's face.`
      ];

  // 한글/일본어 아이콘 치환은 명시 지정한 경우에만. 기본은 글자 획·탁점·카운터 뭉개짐 방지를 위해 금지.
  const hangulIcons = explicitIcons.filter(x => isHangulJamo(x.letter));
  const japaneseIcons = explicitIcons.filter(x => isJapaneseChar(x.letter));
  const latinIcons = explicitIcons.filter(x => !isHangulJamo(x.letter) && !isJapaneseChar(x.letter));

  const cleanSubtitle = String(subtitle ?? "").trim();
  const buildSubtitleInstruction = () => {
    if (!cleanSubtitle) return "";
    const isSubtitleEnglish = /[a-zA-Z]/.test(cleanSubtitle);
    if (isSubtitleEnglish && isAnimeMode) {
      const subIcons = latinIcons.length
        ? latinIcons.map(x => ({ ...x, word: x.word || cleanSubtitle.toUpperCase().split(/\s+/).find(w => w.includes(String(x.letter).toUpperCase())) }))
        : pickIconLetters(cleanSubtitle, safeSymbolIdea);
      return `- SUBTITLE: "${cleanSubtitle.toUpperCase()}" placed directly underneath, smaller, in the exact same anime logo lettering style as the main title.` +
        (subIcons.length ? ` LETTER ICON SWAP: ${describeIcons(subIcons)} — each ${ICON_RULE}.` : "");
    }
    if (isSubtitleEnglish) {
      if (effectiveSubtitleStyle === "handwritten") {
        return `- SUBTITLE: "${cleanSubtitle.toUpperCase()}" placed directly underneath in a stylish flowing handwritten cursive / brush script with subtle neon rim glow.`;
      }
      if (effectiveSubtitleStyle === "logo") {
        return `- SUBTITLE: "${cleanSubtitle.toUpperCase()}" placed directly underneath as a sleek modern designer branding logo badge with crisp vector contours and subtle neon rim glow.`;
      }
      if (effectiveSubtitleStyle === "matching") {
        return `- SUBTITLE: "${cleanSubtitle.toUpperCase()}" placed directly underneath in a smaller version of the same lettering style as the main title, with crisp counter-loop negative space detail of ${symbolText} inside English letters (${englishTargetLetters}).`;
      }
      return `- SUBTITLE (English Design Freedom): "${cleanSubtitle.toUpperCase()}" placed directly underneath. It does NOT need to strictly copy the heavy blocky headline—instead, render it freely as a stylish expressive handwritten script or sleek modern designer branding logo with themed neon rim glow and dark bevel. It can naturally feature crisp counter-loop negative space detail inside English letters (${englishTargetLetters}) from the original English preset, creating a dynamic, high-end rhythmic contrast with the main title.`;
    }
    return `- SUBTITLE: "${cleanSubtitle}" placed directly underneath in a compact, well-proportioned font with themed neon rim glow and dark fill.`;
  };

  const lineLayoutInstruction = singleLine
    ? `- SINGLE HORIZONTAL LINE ARRANGEMENT: Render all characters of "${title}" strictly across one continuous horizontal row (단일 행/한 줄 가로 배치: [ ${title} ]). Absolutely DO NOT break or wrap into two or more lines.`
    : "";

  if (isKoreanMode) {
    // 음절 단위 분해 명시 (예: "뮤즈 대시 2" -> "뮤 - 즈 - 대 - 시 - 2")
    const syllableTokens = Array.from(title.trim()).filter(ch => ch.trim().length > 0).join(" - ");
    const subtitleInstruction = buildSubtitleInstruction();

    promptParts.push(
      `CRITICAL HANGUL TEXT ACCURACY & TYPOGRAPHY INSTRUCTIONS:`,
      lineLayoutInstruction,
      `- EXACT KOREAN HANGUL TEXT: The main title MUST strictly read "${title}" (Exact syllables: [ ${syllableTokens} ]).`,
      `- ZERO TOLERANCE FOR SPELLING ERRORS: Absolutely DO NOT misspell, alter, add, or drop any Korean syllable blocks (음절), consonants (자음), or vowels (모음).`,
      `- NO WRONG CHARACTERS OR PSEUDO-GLYPHS: Absolutely DO NOT substitute with different Korean letters, do NOT use Chinese hanzi or Japanese kanji/kana, and do NOT generate gibberish or distorted alien Korean glyphs. Every Korean letter must be 100% genuine, grammatically correct, and structurally intact.`,
      isAnimeMode
        ? `- KOREAN LOGO TYPEFACE DESIGN: Render the Korean title "${title}" as an ${effectiveStyle}, filled with a ${effectiveColor} gradient. Thick, round, heavy strokes so every Hangul block stays clearly readable.`
        : `- KOREAN DISPLAY TYPEFACE DESIGN: Render the Korean title "${title}" in a premium, ultra-bold modern Korean rhythm game / K-pop graphic display logo typeface (현대적인 볼드 헤드라인/로고 서체) designed in ${safeStylePrompt}. Features sharp vector-grade contours, heavy solid weight, intense ${safeThemeColor} neon outer glow, dark bevel finish, bold dual outline borders, and subtle thematic texture.`,
      hangulIcons.length
        ? `- HANGUL ICON SWAP (only these, nothing else): ${describeIcons(hangulIcons)} — each ${ICON_RULE}. The consonant/vowel must keep its exact readable shape around the emblem; all other Hangul counters stay clean and hollow.`
        : `- PURE & UNCLUTTERED HANGUL COUNTERS: Absolutely DO NOT embed, carve, or place any symbols, flowers, stars, icons, or negative-space decorations inside the inner loops or counter holes of the Korean Hangul letters (strictly avoid decorating inside ㅇ, ㅁ, ㅂ, ㅍ, ㅎ). All inner letter spaces must be kept completely clean, sharp, solid, and hollow to ensure pristine typographic legibility and uncompromised Korean character recognition.`,
      subtitleInstruction
    );
  } else if (isJapaneseMode) {
    const charTokens = Array.from(title.trim()).filter(ch => ch.trim().length > 0).join(" - ");
    const subtitleInstruction = buildSubtitleInstruction();

    promptParts.push(
      `CRITICAL JAPANESE TEXT ACCURACY & TYPOGRAPHY INSTRUCTIONS:`,
      lineLayoutInstruction,
      `- EXACT JAPANESE TEXT: The main title MUST strictly read "${title}" (Exact characters in exact order: [ ${charTokens} ]).`,
      `- ZERO TOLERANCE FOR CHARACTER ERRORS: Preserve EVERY single Hiragana (ひらがな), Katakana (カタカナ), Kanji (漢字), dakuten (゛), handakuten (゜), long vowel mark (ー), and small kana (っ/ゃ/ゅ/ょ/ァ/ィ/ゥ/ェ/ォ) with 100% precision. NEVER drop or confuse dakuten vs handakuten (e.g. ポ vs ボ vs ホ, ゲ vs ケ), NEVER swap Hiragana and Katakana, NEVER convert Japanese Shinjitai Kanji into Simplified Chinese (简体字), NEVER substitute Korean Hangul, and NEVER invent broken pseudo-kanji strokes.`,
      isAnimeMode
        ? `- JAPANESE ANIME LOGO TYPEFACE DESIGN: Render the Japanese title "${title}" as an ${effectiveStyle}, filled with a ${effectiveColor} gradient — authentic Japanese TV anime opening / game title logo typography (アニメ公式タイトルロゴ風) with punchy pop-rounded strokes, balanced kana/kanji weight, and crystal-clear dakuten/handakuten marks.`
        : `- JAPANESE DISPLAY TYPEFACE DESIGN: Render the Japanese title "${title}" in a premium, ultra-bold modern Japanese arcade rhythm game / J-pop graphic display logo typeface (現代的なボールド音ゲー・アニメロゴ書体) designed in ${safeStylePrompt}. Features sharp vector-grade contours, heavy solid weight, intense ${safeThemeColor} neon outer glow, dark bevel finish, bold dual outline borders, and subtle thematic texture.`,
      japaneseIcons.length
        ? `- JAPANESE ICON SWAP (only these, nothing else): ${describeIcons(japaneseIcons)} — each ${ICON_RULE}. Keep the character's strokes, dakuten/handakuten, and readability intact around the emblem; all other Japanese characters stay clean and hollow.`
        : `- PURE & UNCLUTTERED JAPANESE CHARACTERS: Absolutely DO NOT embed, carve, or place any symbols, icons, or negative-space decorations inside Japanese Kana or Kanji strokes or inner loops (strictly keep 口, 日, 目, 田, の, ぽ, ロ, ポ, etc. completely clean and hollow, and keep dakuten ゛ and handakuten ゜ crisp and unmistakable).`,
      subtitleInstruction
    );
  } else if (isAnimeMode) {
    // 영문 애니 모드: 카운터 음각 대신 글자 자체를 테마 아이콘으로 치환 (메인 + 서브 각각)
    const T = title.toUpperCase(), S = cleanSubtitle.toUpperCase();
    const withWord = (x) => ({ ...x, letter: String(x.letter).toUpperCase(),
      word: x.word || [...T.split(/\s+/), ...S.split(/\s+/)].find(w => w.includes(String(x.letter).toUpperCase())) });
    const titleIcons = latinIcons.length
      ? latinIcons.map(withWord).filter(x => T.includes(x.letter))
      : pickIconLetters(T, safeSymbolIdea);
    const subIcons = S
      ? (latinIcons.length
          ? latinIcons.map(withWord).filter(x => !T.includes(x.letter) && S.includes(x.letter))
          : pickIconLetters(S, safeSymbolIdea))
      : [];
    promptParts.push(
      `Typography text arrangement:`,
      lineLayoutInstruction,
      `- Line 1 (Main Title): "${T}" rendered as an ${effectiveStyle}, filled with a ${effectiveColor} gradient.`,
      titleIcons.length ? `- LETTER ICON SWAP (main title): ${describeIcons(titleIcons)} — each ${ICON_RULE}.` : "",
      S ? `- Line 2 (Subtitle): "${S}" placed directly underneath, smaller, in the exact same anime logo lettering style.` +
        (subIcons.length ? ` LETTER ICON SWAP: ${describeIcons(subIcons)} — each ${ICON_RULE}.` : "") : "",
      `- Keep the swaps to these letters only; every other letter stays a clean, readable logo letter.`
    );
  } else {
    const S = cleanSubtitle.toUpperCase();
    promptParts.push(
      `Typography text arrangement:`,
      lineLayoutInstruction,
      `- Line 1 (Main Title): "${title.toUpperCase()}" designed in ${safeStylePrompt} with intense ${safeThemeColor} neon outer glow, dark bevel finish, bold dual outline borders, and subtle thematic texture.`,
      `- Negative space detail (Clever Counter Loop Art): Seamlessly carve ${symbolText} as crisp negative space silhouettes inside the closed counter loops/holes of the English letters (${englishTargetLetters}).`,
      S ? `- Line 2 (Subtitle): "${S}" placed directly underneath in stylish handwritten script, sleek modern logo lettering, or matching compact bold font with themed neon rim glow and dark fill.` : ""
    );
  }

  promptParts.push(
    `OPTICAL HIERARCHY & LOCKUP: Keep the main title as the unmistakable hero anchor${cleanSubtitle ? ", and lock the smaller subtitle cleanly underneath at roughly 40-50% of the main title height, centered horizontally as one cohesive emblem block" : ""}.`,
    `CRISP SEPARATION & READABILITY: Use clean crisp outer contours and a subtle drop shadow so every stroke pops cleanly against both bright sky and dark background areas without color smudging or muddy edges.`,
    `NO EXTRA TEXT: Do NOT add any random romaji, phonetic transcriptions, translations, extra subtitles, signatures, or watermarks anywhere outside the specified title text.`,
    isAnimeMode
      ? `The title logo sits solidly in front like an official anime episode title card / game logo, bright, bouncy and fun. Highly legible, sharp, iconic custom chart title design.`
      : `The typography is placed solidly in front, creating rich depth and cinematic rhythm game jacket / YouTube thumbnail poster appeal. Highly legible, sharp, iconic custom chart title design.`
  );

  const prompt = promptParts.filter(Boolean).join(" ");
  // 직전 작업이 동영상 모드였더라도 타이포그래피/썸네일 생성은 항상 이미지 모드 + 기본 4개(x4)를 보장한다.
  // transparent: true면 트루 투명 배경을 지원하는 Nano Banana 3를 기본 선택한다.
  const effectiveModel = model || (isTransparent ? "Nano Banana 3" : undefined);
  const effectiveCount = Math.max(1, Math.min(4, Math.round(Number(count ?? 4))));
  let settingsInfo = null;
  if (submit && typeof handleFlowConfigureSettings === "function") {
    const cfgRes = await handleFlowConfigureSettings({
      mode: "image",
      model: effectiveModel,
      resolution,
      aspectRatio,
      count: effectiveCount
    });
    try {
      settingsInfo = JSON.parse(cfgRes.content[0].text);
    } catch {
      settingsInfo = null;
    }
  }
  // 참조 이미지 칩 첨부 (2026-12-02 실측: 업로드만으로는 프롬프트에 안 붙어서 "소재 추가" 메뉴로 직접 붙여야 했음)
  const attachRes = refList.length ? await attachReferenceAssets(refList) : null;
  const typeRes = await handleFlowType({ selector: ".ProseMirror", text: prompt, submit });
  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: "success",
        message: (isTransparent ? "[트루 투명 배경 PNG 모드] " : "") + (isAnimeMode ? "[애니 로고 모드: 글자→테마 아이콘 치환] " : "") + (isKoreanMode
          ? "한국어 한글 글자 왜곡 방지 및 철자 100% 일치 강화 타이포그래피 프롬프트가 주입되었습니다."
          : isJapaneseMode
            ? "일본어(히라가나·가타카나·한자·탁점/반탁점) 정밀 보호 타이포그래피 프롬프트가 주입되었습니다."
            : "멀티모달 테마 추론 기반 알잘딱 타이포그래피 프롬프트가 주입되었습니다."),
        detectedLanguage,
        isKoreanMode,
        isJapaneseMode,
        designMode: isAnimeMode ? "anime" : "neon",
        transparent: isTransparent,
        model: effectiveModel || null,
        resolution: resolution || null,
        aspectRatio: aspectRatio || null,
        count: effectiveCount,
        settings: settingsInfo,
        title,
        subtitle: cleanSubtitle,
        themeColor: effectiveColor,
        symbolIdea: safeSymbolIdea,
        sanitizedTerms,
        sizeScale,
        scaleInstruction,
        negativeSpaceTarget: targetLetters,
        inferenceReasoning,
        referenceAttach: attachRes,
        generatedPrompt: prompt,
        flowTypeResult: typeRes
      }, null, 2)
    }]
  };
}

/**
 * Flow 프로젝트에 이미 업로드된 소재를 이름(부분 일치)으로 찾아 프롬프트 칩으로 붙인다. 순서대로 붙으므로 첫 번째가 편집 대상(기준 이미지).
 * 메뉴 트리거는 JS click 후 800ms 대기 → 항목 클릭 → "프롬프트에 추가" (16절 함정: 좌표 더블클릭 시 메뉴가 바로 닫힘)
 */
async function attachReferenceAssets(names) {
  const ws = await getActiveWs();
  const results = [];
  for (const name of names) {
    const candidates = resolveAssetCandidates(name, uploadedAssetAliases);
    const script = `(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const want = ${JSON.stringify(String(name))};
      const candidates = ${JSON.stringify(candidates)};
      const trigger = document.querySelector('button[aria-label="프롬프트 상자에 소재 추가"]') || document.querySelector('button.add-menu-trigger');
      if (!trigger) return { name: want, ok: false, error: '소재 추가 버튼 없음' };
      // 프롬프트 상자(= .ProseMirror와 소재 추가 버튼을 함께 품은 조상) 안의 이미지 칩 수
      const composer = () => { let e = document.querySelector('.ProseMirror'); while (e && !e.contains(trigger)) e = e.parentElement; return e; };
      const chipCount = () => { const c = composer(); return c ? c.querySelectorAll('img').length : -1; };
      const before = chipCount();
      trigger.click();
      let item = null;
      let matchedAs = null;
      for (let i = 0; i < 20 && !item; i++) {
        await sleep(250);
        const cands = Array.from(document.querySelectorAll('button.asset-item, .asset-list-viewport button, .asset-list-viewport [role="option"]'));
        for (const q of candidates) {
          item = cands.find(b => (b.innerText || '').includes(q));
          if (item) { matchedAs = q; break; }
        }
      }
      if (!item) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return { name: want, ok: false, error: '소재 목록에서 이름을 못 찾음' }; }
      item.click();
      // 2026-12-02 실측: 항목을 JS click하면 미리보기 없이 바로 칩이 붙는다. 안 붙었을 때만 "프롬프트에 추가"를 누른다.
      for (let i = 0; i < 8; i++) { await sleep(250); if (chipCount() > before) return { name: want, matchedAs, ok: true, chips: chipCount(), via: 'item' }; }
      const add = Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').trim() === '프롬프트에 추가');
      if (!add) return { name: want, matchedAs, ok: chipCount() > before, chips: chipCount(), error: '칩이 늘지 않았고 "프롬프트에 추가" 버튼도 없음' };
      add.click();
      await sleep(600);
      return { name: want, matchedAs, ok: chipCount() > before, chips: chipCount(), via: 'add-button' };
    })()`;
    const res = await sendCdp(ws, "Runtime.evaluate", { expression: script, returnByValue: true, awaitPromise: true });
    results.push(res?.result?.value ?? { name, ok: false, error: "evaluate 실패" });
  }
  return results;
}

const DEFAULT_KOREAN_DIALOGUE_POOL = [
  "와, 이 바람 진짜 기분 좋다!",
  "잠깐만, 나만 이렇게 두근거리는 거야?",
  "헤헤, 드디어 시작해 볼까!",
  "어라? 방금 뭐가 지나간 것 같은데…",
  "이 순간을 얼마나 기다렸는지 몰라!",
  "같이 가자, 지금 아니면 늦어!",
  "우와, 꽃잎이 진짜 예쁘게 날린다!",
  "좋아, 오늘 분위기는 완전 내 편이네!"
];

/**
 * 영상 프롬프트를 조립한다. koreanDialogueChance(기본 0.8) 확률로 한국어 대사 지시문을 포함한다.
 * motionStyle="natural"(기본)은 참조 이미지 원화/비율 유지, 부드러운 미세 움직임, 안정적인 카메라로 부자연스러운 변형을 줄인다.
 */
function buildVideoPrompt({
  prompt,
  koreanDialogue,
  koreanDialogueChance = 0.8,
  forceDialogue,
  motionStyle = "natural",
  ambientAudio = "gentle natural breeze and soft atmospheric ambience",
  sanitizePolicy = true,
  randomFn = Math.random
}) {
  const rawBase = String(prompt ?? "").trim();
  if (!rawBase) {
    throw new Error("prompt 매개변수가 필요합니다.");
  }

  const clampedChance = Math.max(0, Math.min(1, Number(koreanDialogueChance ?? 0.8)));
  const roll = randomFn();
  const includeDialogue = typeof forceDialogue === "boolean" ? forceDialogue : roll < clampedChance;

  let basePrompt = rawBase;
  let sanitizedTerms = [];
  if (sanitizePolicy) {
    const res = sanitizePolicyTerms(basePrompt);
    basePrompt = res.text;
    sanitizedTerms = res.replacements;
  }

  const consistencyRule =
    "Preserve the exact character identity, facial features, outfit, proportions, and art style from the reference image cleanly without morphing or distortion.";
  const motionDirective = motionStyle === "dynamic"
    ? "Smooth fluid animation with lively movement, expressive hair and fabric motion, and cinematic camera flow."
    : "Subtle, natural, fluid motion: gentle breathing, soft natural blinking, smooth unhurried hair and fabric sway in a mild breeze, gracefully drifting petals/particles, and a steady camera with clean frame-to-frame consistency.";

  let selectedDialogue = null;
  let finalPrompt = "";

  if (includeDialogue) {
    const customLine = String(koreanDialogue ?? "").trim();
    selectedDialogue = customLine || DEFAULT_KOREAN_DIALOGUE_POOL[Math.floor(randomFn() * DEFAULT_KOREAN_DIALOGUE_POOL.length)];
    finalPrompt = `${basePrompt}. ${consistencyRule} ${motionDirective} The character maintains a natural, relaxed expression with gentle, accurate lip-sync and speaks naturally in clear Korean voice: "${selectedDialogue}". Audio: ${ambientAudio}.`;
  } else {
    finalPrompt = `${basePrompt}. ${consistencyRule} ${motionDirective} No spoken dialogue. Audio: ${ambientAudio}.`;
  }

  return {
    finalPrompt,
    includeDialogue,
    koreanDialogueChance: clampedChance,
    motionStyle,
    roll,
    selectedDialogue,
    sanitizedTerms
  };
}

/**
 * Flow 하단 설정 트리거 팝오버를 열어 모드(이미지/동영상), 모델(Nano Banana 3 등), 동영상 소스(프레임/소재), 비율, 해상도(1K/2K/360p/720p), 개수(x1~x4)를 설정한다.
 * 주의: 모델 선택(예: Nano Banana 3) 이후에 1K/2K 해상도 라디오 버튼이 동적으로 나타나므로 mode → model → 나머지 라디오 순으로 적용한다.
 */
async function handleFlowConfigureSettings(args = {}) {
  const {
    mode,
    videoSource,
    aspectRatio,
    resolution,
    thinkingLevel,
    count,
    model
  } = args;

  const ws = await getActiveWs();

  const modeRadios = [];
  if (mode === "image") modeRadios.push("이미지");
  else if (mode === "video") modeRadios.push("동영상");

  const postModelRadios = [];
  if (videoSource === "frames") postModelRadios.push("프레임");
  else if (videoSource === "ingredients") postModelRadios.push("소재");

  const normRatio = aspectRatio ? String(aspectRatio).trim() : null;

  const normRes = resolution ? String(resolution).trim().toUpperCase() : "";
  if (normRes === "1K") postModelRadios.push("1K");
  else if (normRes === "2K") postModelRadios.push("2K");
  else if (normRes === "360P") postModelRadios.push("360p");
  else if (normRes === "720P") postModelRadios.push("720p");

  const normThink = thinkingLevel ? String(thinkingLevel).trim().toLowerCase() : "";
  if (normThink === "low" || normThink === "낮음") postModelRadios.push("낮음");
  else if (normThink === "medium" || normThink === "보통") postModelRadios.push("보통");
  else if (normThink === "high" || normThink === "높음") postModelRadios.push("높음");

  if (count !== undefined && count !== null) {
    const n = Math.max(1, Math.min(4, Math.round(Number(count))));
    postModelRadios.push(`x${n}`);
  }

  const script = `(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const trigger = document.querySelector('button[aria-label="설정 트리거"]') || document.querySelector('button.settings-trigger-button');
    if (!trigger) return { success: false, error: '설정 트리거 버튼을 찾을 수 없습니다.' };

    const isOpen = () => !!document.querySelector('.cdk-overlay-pane button[role="radio"]');
    if (!isOpen()) {
      trigger.click();
      for (let i = 0; i < 15 && !isOpen(); i++) await sleep(100);
    }
    if (!isOpen()) return { success: false, error: '설정 팝오버가 열리지 않았습니다.' };

    const applied = [];
    const skipped = [];

    const clickRadios = async (labels) => {
      for (const label of labels) {
        const radios = Array.from(document.querySelectorAll('.cdk-overlay-pane button[role="radio"]'));
        const norm = (b) => (b.innerText || '').trim().replace(/\\s+/g, ' ');
        const btn =
          radios.find(b => norm(b) === label) ||
          radios.find(b => norm(b).endsWith(' ' + label)) ||
          radios.find(b => norm(b).includes(label));
        if (!btn) {
          skipped.push({ label, reason: '버튼 없음' });
          continue;
        }
        if (btn.getAttribute('aria-checked') === 'true') {
          applied.push({ label, changed: false });
        } else {
          btn.click();
          await sleep(220);
          applied.push({ label, changed: true });
        }
      }
    };

    // 1) 모드(이미지/동영상) 먼저 적용
    await clickRadios(${JSON.stringify(modeRadios)});

    // 2) 모델 선택 (Nano Banana 3 선택 시 1K/2K 라디오 버튼이 동적으로 렌더링됨)
    const wantModel = ${JSON.stringify(model ? String(model) : null)};
    let modelResult = null;
    if (wantModel) {
      const modelTrigger = document.querySelector('.cdk-overlay-pane button[aria-label="모델 제품군 선택"]');
      if (modelTrigger) {
        const currentModelText = (modelTrigger.innerText || '').trim().replace(/\\s+/g, ' ');
        if (currentModelText.toLowerCase().includes(wantModel.toLowerCase())) {
          modelResult = { selected: currentModelText, changed: false };
        } else {
          modelTrigger.click();
          await sleep(300);
          const menuItems = Array.from(document.querySelectorAll('.cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="option"], .cdk-overlay-pane [role="menuitemradio"]'));
          const target = menuItems.find(el => el !== modelTrigger && (el.innerText || '').toLowerCase().includes(wantModel.toLowerCase()));
          if (target) {
            target.click();
            await sleep(350);
            modelResult = { selected: (target.innerText || '').trim().replace(/\\s+/g, ' '), changed: true };
          } else {
            modelResult = {
              error: '일치하는 모델을 찾지 못함: ' + wantModel,
              available: menuItems.map(el => (el.innerText || '').trim().replace(/\\s+/g, ' ')).filter(Boolean)
            };
          }
        }
      } else {
        modelResult = { error: '모델 선택 버튼을 찾지 못함' };
      }
    }

    // 3) 화면 비율 선택 (동영상 모드는 radio 버튼, 이미지 모드는 "가로세로 비율" 드롭다운 메뉴)
    const wantRatio = ${JSON.stringify(normRatio)};
    let aspectRatioResult = null;
    if (wantRatio) {
      const norm = (el) => (el.innerText || '').trim().replace(/\\s+/g, ' ');
      const radios = Array.from(document.querySelectorAll('.cdk-overlay-pane button[role="radio"]'));
      const ratioRadio =
        radios.find(b => norm(b) === wantRatio) ||
        radios.find(b => norm(b).endsWith(' ' + wantRatio)) ||
        radios.find(b => norm(b).includes(wantRatio));
      if (ratioRadio) {
        if (ratioRadio.getAttribute('aria-checked') === 'true') {
          applied.push({ label: wantRatio, changed: false });
          aspectRatioResult = { selected: wantRatio, via: 'radio', changed: false };
        } else {
          ratioRadio.click();
          await sleep(220);
          applied.push({ label: wantRatio, changed: true });
          aspectRatioResult = { selected: wantRatio, via: 'radio', changed: true };
        }
      } else {
        const ratioTrigger = document.querySelector('.cdk-overlay-pane button[aria-label^="가로세로 비율"]');
        if (ratioTrigger) {
          const curLabel = (ratioTrigger.getAttribute('aria-label') || '') + ' ' + norm(ratioTrigger);
          if (curLabel.includes(wantRatio)) {
            applied.push({ label: wantRatio, changed: false });
            aspectRatioResult = { selected: norm(ratioTrigger), via: 'dropdown', changed: false };
          } else {
            ratioTrigger.click();
            await sleep(300);
            const menuItems = Array.from(document.querySelectorAll('.cdk-overlay-pane [role="menuitemradio"], .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="option"]'));
            const target =
              menuItems.find(el => norm(el) === wantRatio) ||
              menuItems.find(el => norm(el).startsWith(wantRatio + ' ')) ||
              menuItems.find(el => norm(el).includes(wantRatio));
            if (target) {
              const selectedText = norm(target);
              target.click();
              await sleep(300);
              applied.push({ label: wantRatio, changed: true });
              aspectRatioResult = { selected: selectedText, via: 'dropdown', changed: true };
            } else {
              skipped.push({ label: wantRatio, reason: '비율 메뉴 항목 없음' });
              aspectRatioResult = {
                error: '일치하는 비율을 찾지 못함: ' + wantRatio,
                available: menuItems.map(el => norm(el)).filter(Boolean)
              };
            }
          }
        } else {
          skipped.push({ label: wantRatio, reason: '비율 버튼 없음' });
          aspectRatioResult = { error: '가로세로 비율 버튼을 찾지 못함' };
        }
      }
    }

    // 4) 모델 종속 옵션 포함 나머지 라디오(1K/2K, 360p/720p, 프레임/소재, x1~x4) 적용
    await clickRadios(${JSON.stringify(postModelRadios)});

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(150);

    return {
      success: true,
      applied,
      skipped,
      modelResult,
      aspectRatioResult,
      currentSummary: (trigger.innerText || '').trim().replace(/\\s+/g, ' ')
    };
  })()`;

  const res = await sendCdp(ws, "Runtime.evaluate", {
    expression: script,
    returnByValue: true,
    awaitPromise: true
  });

  return {
    content: [{
      type: "text",
      text: JSON.stringify(res?.result?.value ?? { success: false, error: "설정 evaluate 실패" }, null, 2)
    }]
  };
}

/**
 * 작업 유형별 기본 이미지 생성 배치 계획을 계산한다.
 * - composite (기본): 이미지 합성/유튜브 썸네일 -> 직사각형(16:9) x4 (총 4장)
 * - rhythm_jacket: 리듬게임 자켓 -> 직사각형(16:9) x4 + 정사각형(1:1) x4 (총 8장)
 */
function resolveImageGenerationPlan({
  taskType = "composite",
  count = 4,
  aspectRatio,
  aspectRatios
} = {}) {
  const normalizedTaskType = taskType === "rhythm_jacket" ? "rhythm_jacket" : "composite";
  const countPerBatch = Math.max(1, Math.min(4, Math.round(Number(count ?? 4))));
  let ratios;
  if (Array.isArray(aspectRatios) && aspectRatios.length > 0) {
    ratios = aspectRatios.map(r => String(r).trim()).filter(Boolean);
  } else if (normalizedTaskType === "rhythm_jacket") {
    ratios = aspectRatio ? [String(aspectRatio).trim()] : ["16:9", "1:1"];
  } else {
    ratios = [aspectRatio ? String(aspectRatio).trim() : "16:9"];
  }
  const batches = ratios.map(r => ({ aspectRatio: r, count: countPerBatch }));
  return {
    taskType: normalizedTaskType,
    countPerBatch,
    batches,
    totalCount: batches.reduce((acc, b) => acc + b.count, 0)
  };
}

/**
 * [이미지 합성 / 리듬게임 자켓 전용]
 * 로컬 이미지 업로드(선택) + 소재 칩 첨부 + 작업 유형별 기본 비율·개수 적용 후 생성 제출.
 * - composite: 기본 16:9 x4 (4장)
 * - rhythm_jacket: 기본 16:9 x4 + 1:1 x4 (직사각형 4장 + 정사각형 4장, 총 8장)
 */
async function handleFlowGenerateImage(args = {}) {
  const {
    prompt,
    taskType = "composite",
    files,
    referenceAssets,
    count = 4,
    aspectRatio,
    aspectRatios,
    model,
    resolution,
    neutralNames = true,
    stripMetadata = true,
    sanitizePolicy = true,
    submit = true
  } = args;

  const rawPrompt = String(prompt ?? "").trim();
  if (!rawPrompt) throw new Error("prompt 매개변수가 필요합니다.");

  let finalPrompt = rawPrompt;
  let sanitizedTerms = [];
  if (sanitizePolicy && typeof sanitizePolicyTerms === "function") {
    const res = sanitizePolicyTerms(rawPrompt);
    finalPrompt = res.text;
    sanitizedTerms = res.replacements;
  }

  const plan = resolveImageGenerationPlan({ taskType, count, aspectRatio, aspectRatios });

  let uploadedAssets = [];
  let assetsToAttach = Array.isArray(referenceAssets) ? [...referenceAssets] : [];

  if (Array.isArray(files) && files.length > 0) {
    const uploadRes = await handleFlowUploadMedia({ files, neutralNames, stripMetadata });
    const parsed = JSON.parse(uploadRes.content[0].text);
    uploadedAssets = parsed.uploadedAssets || [];
    if (assetsToAttach.length === 0) {
      assetsToAttach = uploadedAssets.map(a => a.uploadedName);
    }
    await new Promise(r => setTimeout(r, 1500));
  }

  const batchResults = [];
  for (let idx = 0; idx < plan.batches.length; idx++) {
    const batch = plan.batches[idx];
    const settingsRes = await handleFlowConfigureSettings({
      mode: "image",
      model,
      resolution,
      aspectRatio: batch.aspectRatio,
      count: batch.count
    });
    let settingsInfo = null;
    try { settingsInfo = JSON.parse(settingsRes.content[0].text); } catch { settingsInfo = null; }

    let attachedAssets = [];
    if (assetsToAttach.length > 0) {
      attachedAssets = await attachReferenceAssets(assetsToAttach);
    }

    const typeRes = await handleFlowType({
      selector: ".ProseMirror",
      text: finalPrompt,
      submit,
      sanitizePolicy: false
    });

    batchResults.push({
      aspectRatio: batch.aspectRatio,
      count: batch.count,
      settings: settingsInfo,
      attachedAssets,
      flowTypeResult: typeRes
    });

    if (submit && idx < plan.batches.length - 1) {
      await new Promise(r => setTimeout(r, 1500));
    }
  }

  const ratioSummary = plan.batches.map(b => `${b.aspectRatio} x${b.count}`).join(" + ");
  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: "success",
        message: submit
          ? `[${plan.taskType === "rhythm_jacket" ? "리듬게임 자켓" : "이미지 합성"}] ${ratioSummary} (총 ${plan.totalCount}장) 생성을 시작했습니다.`
          : `[${plan.taskType === "rhythm_jacket" ? "리듬게임 자켓" : "이미지 합성"}] 설정 및 프롬프트 입력을 완료했습니다 (${ratioSummary}).`,
        taskType: plan.taskType,
        countPerBatch: plan.countPerBatch,
        totalCount: plan.totalCount,
        batches: batchResults,
        uploadedAssets,
        sanitizedTerms,
        finalPrompt
      }, null, 2)
    }]
  };
}

/**
 * (선택) 로컬 이미지 업로드 + 소재 칩 첨부 + 동영상 4개(기본) 설정 + 한국어 대사 80% 확률 프롬프트 생성 및 제출
 */
async function handleFlowGenerateVideo(args = {}) {
  const {
    prompt,
    files,
    referenceAssets,
    count = 4,
    aspectRatio = "16:9",
    resolution = "720p",
    videoSource = "ingredients",
    model,
    koreanDialogue,
    koreanDialogueChance = 0.8,
    forceDialogue,
    motionStyle = "natural",
    ambientAudio = "gentle natural breeze and soft atmospheric ambience",
    neutralNames = true,
    stripMetadata = true,
    sanitizePolicy = true,
    submit = true
  } = args;

  let uploadedAssets = [];
  let assetsToAttach = Array.isArray(referenceAssets) ? [...referenceAssets] : [];

  if (Array.isArray(files) && files.length > 0) {
    const uploadRes = await handleFlowUploadMedia({ files, neutralNames, stripMetadata });
    const parsed = JSON.parse(uploadRes.content[0].text);
    uploadedAssets = parsed.uploadedAssets || [];
    if (assetsToAttach.length === 0) {
      assetsToAttach = uploadedAssets.map(a => a.uploadedName);
    }
    await new Promise(r => setTimeout(r, 1500));
  }

  const settingsRes = await handleFlowConfigureSettings({
    mode: "video",
    videoSource,
    aspectRatio,
    resolution,
    count,
    model
  });
  const settingsInfo = JSON.parse(settingsRes.content[0].text);

  let attachedAssets = [];
  if (assetsToAttach.length > 0) {
    attachedAssets = await attachReferenceAssets(assetsToAttach);
  }

  const promptBuild = buildVideoPrompt({
    prompt,
    koreanDialogue,
    koreanDialogueChance,
    forceDialogue,
    motionStyle,
    ambientAudio,
    sanitizePolicy
  });

  await handleFlowType({
    text: promptBuild.finalPrompt,
    submit,
    sanitizePolicy: false
  });

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: "success",
        message: submit
          ? `동영상 ${count}개 생성을 시작했습니다. (한국어 대사 포함: ${promptBuild.includeDialogue ? "예" : "아니오"}, 확률: ${Math.round(promptBuild.koreanDialogueChance * 100)}%)`
          : "동영상 프롬프트 및 설정 입력을 완료했습니다.",
        settings: settingsInfo,
        uploadedAssets,
        attachedAssets,
        includeDialogue: promptBuild.includeDialogue,
        koreanDialogueChance: promptBuild.koreanDialogueChance,
        selectedDialogue: promptBuild.selectedDialogue,
        sanitizedTerms: promptBuild.sanitizedTerms,
        finalPrompt: promptBuild.finalPrompt
      }, null, 2)
    }]
  };
}

/**
 * 현재 Flow 작업 화면의 생성된 동영상들을 다운로드 폴더(Downloads/GoogleFlow_Downloads)에 .mp4로 저장한다.
 * - 상세 화면(/edit/...)에 <video src>가 있으면 바로 수집하고,
 * - 프로젝트 그리드 화면이면 썸네일(img.thumbnail) 카드를 순회하며 상세 화면에서 <video src>를 추출한 뒤 복귀한다.
 */
async function handleFlowDownloadVideos(args = {}) {
  const ws = await getActiveWs();
  const filenames = args?.filenames || [];
  const filename = args?.filename || args?.outputName;
  const prefix = args?.prefix || "Flow_Video";
  const limit = args?.limit || 20;
  const useTimestamp = args?.useTimestamp === true;

  if (!existsSync(DOWNLOADS_DIR)) {
    mkdirSync(DOWNLOADS_DIR, { recursive: true });
  }

  const collectScript = `(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const collected = [];
    const seen = new Set();

    const grabVisibleVideos = () => {
      const vids = Array.from(document.querySelectorAll('video'));
      for (const v of vids) {
        const src = v.currentSrc || v.src || v.querySelector('source')?.src;
        if (src && !seen.has(src)) {
          seen.add(src);
          collected.push({ src, width: v.videoWidth || 0, height: v.videoHeight || 0 });
        }
      }
    };

    grabVisibleVideos();

    if (collected.length === 0) {
      const totalThumbs = Math.min(document.querySelectorAll('img.thumbnail').length, ${limit});
      for (let i = 0; i < totalThumbs; i++) {
        const thumbs = Array.from(document.querySelectorAll('img.thumbnail'));
        const thumb = thumbs[i];
        if (!thumb) break;
        thumb.click();
        let found = null;
        for (let t = 0; t < 25 && !found; t++) {
          await sleep(250);
          const v = document.querySelector('video');
          const src = v && (v.currentSrc || v.src || v.querySelector('source')?.src);
          if (src) {
            found = { src, width: v.videoWidth || 0, height: v.videoHeight || 0 };
          }
        }
        if (found && !seen.has(found.src)) {
          seen.add(found.src);
          collected.push(found);
        }
        history.back();
        for (let t = 0; t < 20 && document.querySelectorAll('img.thumbnail').length < totalThumbs; t++) {
          await sleep(200);
        }
        await sleep(300);
      }
    }

    return collected;
  })()`;

  const evalRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: collectScript,
    returnByValue: true,
    awaitPromise: true
  });

  const collected = evalRes?.result?.value || [];
  if (!Array.isArray(collected) || collected.length === 0) {
    return {
      content: [{
        type: "text",
        text: JSON.stringify({ status: "warning", message: "다운로드할 동영상을 화면에서 찾지 못했습니다." }, null, 2)
      }]
    };
  }

  const savedFiles = [];
  const errors = [];
  for (let i = 0; i < Math.min(collected.length, limit); i++) {
    const item = collected[i];
    try {
      let buf = null;
      try {
        const res = await fetch(item.src, { signal: AbortSignal.timeout(30000) });
        if (res.ok) {
          buf = Buffer.from(await res.arrayBuffer());
        }
      } catch { /* Node 직접 fetch 실패 시 브라우저 내부 fetch 폴백 */ }

      if (!buf) {
        const b64Res = await sendCdp(ws, "Runtime.evaluate", {
          expression: `(async () => {
            const res = await fetch(${JSON.stringify(item.src)});
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const blob = await res.blob();
            return await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onloadend = () => resolve(String(reader.result).split(',')[1]);
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });
          })()`,
          returnByValue: true,
          awaitPromise: true
        });
        const b64 = b64Res?.result?.value;
        if (!b64) throw new Error("브라우저 fetch 실패");
        buf = Buffer.from(b64, "base64");
      }

      const basePrefix = filename ? filename.replace(/\.[^.\\/]+$/, "") : prefix;
      let fname = "";
      if (collected.length === 1 && filename) {
        fname = filename;
      } else if (filenames && filenames[i]) {
        fname = filenames[i];
      } else if (useTimestamp) {
        fname = `${basePrefix}_${Date.now()}_${i + 1}.mp4`;
      } else {
        fname = `${basePrefix}_${String(i + 1).padStart(2, "0")}.mp4`;
      }
      fname = safeFileName(fname);
      if (!fname.toLowerCase().endsWith(".mp4")) fname += ".mp4";

      const fullPath = join(DOWNLOADS_DIR, fname);
      await writeFile(fullPath, buf);
      savedFiles.push({ name: fname, path: fullPath, width: item.width, height: item.height, sizeBytes: buf.length });
    } catch (e) {
      errors.push({ index: i, src: item.src, error: e.message });
    }
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: savedFiles.length > 0 ? "success" : "warning",
        message: `${savedFiles.length}개의 동영상을 저장했습니다.`,
        downloadsDir: DOWNLOADS_DIR,
        downloadedCount: savedFiles.length,
        savedFiles,
        errors: errors.length > 0 ? errors : undefined
      }, null, 2)
    }]
  };
}

async function handleFlowScreenshot(args) {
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

async function handleFlowGetDownloads(args) {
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
      const targetPath = join(destFolder, file.name);
      copyFileSync(file.path, targetPath);
      copied.push({ source: file.path, destination: targetPath });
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

/** 폴더 안의 파일만(하위 폴더 제외) 최신순으로 */
function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => {
      const fullPath = join(dir, e.name);
      const stat = statSync(fullPath);
      return { name: e.name, path: fullPath, mtime: stat.mtimeMs, size: stat.size };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

/** 에이전트가 준 파일명에서 경로 부분을 떼어 다운로드 폴더 밖으로 나가지 못하게 한다 */
function safeFileName(name) {
  return basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
}

/**
 * 이미지 워터마크 인페인팅 복원 및 워터마크 원본 사진 삭제 도구
 * 에이전트가 복원 후 저장할 파일명(outputFilename / outputPath)을 직접 설정 가능
 */
async function handleFlowRemoveWatermarks(args) {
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

/**
 * Google Flow 현재 작업 화면의 생성 이미지들을 일괄 다운로드하고
 * 인페인팅 복원 스크립트를 즉시 실행하여 워터마크를 제거한 뒤 원본 사진을 삭제하는 도구
 * 에이전트가 파일명(filename / filenames / prefix)을 자유롭게 직접 지정 가능
 */
async function handleFlowDownloadImages(args) {
  const ws = await getActiveWs();
  const filenames = args?.filenames || []; // 에이전트가 직접 지정하는 파일명 배열
  const filename = args?.filename || args?.outputName; // 단일 이미지 파일명 지정 시
  const prefix = args?.prefix || "Flow_Image";
  const limit = args?.limit || 50;
  const deleteOriginal = args?.deleteOriginal !== false; // 기본값 true (워터마크 원본 삭제)
  const useTimestamp = args?.useTimestamp === true; // 타임스탬프 난수는 명시 요청 시에만
  const includeAll = args?.includeAll === true; // 상세 편집 화면에서도 전체 레일 이미지 다운로드 시 true
  const skipWatermarkRemoval = args?.skipWatermarkRemoval === true;

  if (!existsSync(DOWNLOADS_DIR)) {
    mkdirSync(DOWNLOADS_DIR, { recursive: true });
  }

  // 1. 브라우저에서 이미지 base64 추출 스크립트 실행
  // 상세 편집 화면(/edit/)에서는 상단 네비게이션 레일 썸네일(20+장)이 딸려오지 않도록
  // 기본적으로 현재 편집 중인 최신 메인 이미지(flow-editor-history-step-image img)만 추출한다.
  const extractScript = `(async () => {
    const isEditPage = /\\/edit\\//.test(location.pathname);
    let imgs = [];
    if (isEditPage && !${JSON.stringify(includeAll)}) {
      const histImgs = Array.from(document.querySelectorAll('flow-editor-history-step-image img'))
        .filter(i => i.naturalWidth >= 128 && i.naturalHeight >= 128);
      if (histImgs.length > 0) {
        imgs = [histImgs[0]];
      } else {
        imgs = Array.from(document.querySelectorAll('img')).filter(i =>
          !i.closest('flow-navigation-rail-thumbnail') &&
          !i.closest('flow-ingredient-chip') &&
          ((i.naturalWidth >= 512 && i.naturalHeight >= 512) || i.src.includes('/asb/'))
        ).slice(0, 1);
      }
    } else {
      imgs = Array.from(document.querySelectorAll('img')).filter(i =>
        !i.closest('flow-navigation-rail-thumbnail') &&
        ((i.naturalWidth >= 512 && i.naturalHeight >= 512) || i.width >= 512 || i.src.includes('/asb/'))
      );
    }
    const results = [];
    for (let i = 0; i < Math.min(imgs.length, ${limit}); i++) {
      const img = imgs[i];
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 1376;
        canvas.height = img.naturalHeight || 768;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let transparentPixels = 0;
        const totalPixels = canvas.width * canvas.height;
        for (let p = 3; p < data.length; p += 4) {
          if (data[p] < 10) transparentPixels++;
        }
        const b64 = canvas.toDataURL('image/png').split(',')[1];
        results.push({
          index: i,
          width: canvas.width,
          height: canvas.height,
          transparentRatio: totalPixels > 0 ? +(transparentPixels / totalPixels).toFixed(4) : 0,
          b64
        });
      } catch (e) {
        results.push({ index: i, error: e.toString() });
      }
    }
    return results;
  })()`;

  const evalRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: extractScript,
    returnByValue: true,
    awaitPromise: true
  });

  const extracted = evalRes?.result?.value || [];
  if (!Array.isArray(extracted) || extracted.length === 0) {
    return {
      content: [{
        type: "text",
        text: JSON.stringify({ status: "warning", message: "다운로드할 고화질 이미지를 화면에서 찾지 못했습니다." }, null, 2)
      }]
    };
  }

  const downloadedFiles = [];

  // 2. 에이전트가 설정한 파일명으로 다운로드 폴더에 저장
  for (const item of extracted) {
    if (!item.b64) continue;
    
    let fname = "";
    const basePrefix = filename ? filename.replace(/\.[^.\\/]+$/, "") : prefix;
    if (extracted.length === 1 && filename) {
      fname = filename;
    } else if (filenames && filenames[item.index]) {
      fname = filenames[item.index];
    } else if (useTimestamp) {
      fname = `${basePrefix}_${Date.now()}_${item.index + 1}.png`;
    } else {
      // 난수 없이 직관적인 연번 파일명 (예: BAD_APPLE_01.png)
      fname = `${basePrefix}_${String(item.index + 1).padStart(2, '0')}.png`;
    }

    fname = safeFileName(fname);
    if (!fname.toLowerCase().endsWith(".png")) fname += ".png";

    const fullPath = join(DOWNLOADS_DIR, fname);
    const buf = Buffer.from(item.b64, "base64");
    await writeFile(fullPath, buf);
    downloadedFiles.push({
      path: fullPath,
      name: fname,
      width: item.width,
      height: item.height,
      transparentRatio: item.transparentRatio ?? 0
    });
  }

  // 3. 워터마크 인페인팅 복원 스크립트 실행 (워터마크 원본 사진 자동 삭제).
  // 예전에는 파일마다 python을 새로 띄웠다(장당 ~1초 기동). 이제 한 번에 넘긴다.
  if (downloadedFiles.length === 0) {
    const errors = extracted.filter(e => e.error).map(e => `[${e.index}] ${e.error}`);
    return {
      content: [{
        type: "text",
        text: JSON.stringify({
          status: "warning",
          message: "화면에서 이미지를 추출했으나 저장 가능한 이미지 데이터가 없습니다.",
          extractedCount: extracted.length,
          errors: errors.length > 0 ? errors : undefined
        }, null, 2)
      }]
    };
  }

  let inpaintResults = [];
  if (!skipWatermarkRemoval) {
    try {
      const res = await runWatermarkRemover(downloadedFiles.map(f => f.path), false, deleteOriginal);
      const list = Array.isArray(res?.results) ? res.results : [];
      inpaintResults = downloadedFiles.map((f, i) => ({ name: f.name, path: f.path, result: list[i] ?? res }));
    } catch (err) {
      inpaintResults = downloadedFiles.map(f => ({ name: f.name, path: f.path, error: err.message }));
    }
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: "success",
        message: skipWatermarkRemoval
          ? `${downloadedFiles.length}장의 이미지를 다운로드했습니다 (워터마크 제거 생략).`
          : `${downloadedFiles.length}장의 이미지를 에이전트가 지정한 파일명으로 다운로드하고 워터마크 인페인팅 복원을 완료했습니다.`,
        downloadsDir: DOWNLOADS_DIR,
        downloadedCount: downloadedFiles.length,
        savedFiles: downloadedFiles.map(d => d.name),
        fileDetails: downloadedFiles,
        inpaintResults
      }, null, 2)
    }]
  };
}

// ================= Layer Separation & Segment Editing (Nano Banana 3) =================

/**
 * 16진수 색상 코드를 #RRGGBB 형식으로 정규화하고 유효성을 검증한다.
 */
function normalizeHexColor(hexColor) {
  const raw = String(hexColor ?? "").trim();
  if (!raw) throw new Error("hexColor 매개변수가 필요합니다 (예: #FF3366).");
  const stripped = raw.startsWith("#") ? raw.slice(1) : raw;
  let expanded = stripped;
  if (/^[0-9a-fA-F]{3}$/.test(stripped)) {
    expanded = stripped.split("").map(ch => ch + ch).join("");
  }
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
    throw new Error(`유효하지 않은 16진수 색상 코드입니다: ${raw} (예: #FF3366 또는 #F36)`);
  }
  return `#${expanded.toUpperCase()}`;
}

/**
 * 감지된 세그먼트(레이어) 목록에서 layerIndex 또는 label(+occurrence)으로 대상 레이어를 선택한다.
 */
function selectTargetLayer(layers, { layerIndex, label, occurrence = 1 } = {}) {
  if (!Array.isArray(layers) || layers.length === 0) {
    throw new Error("감지된 레이어(세그먼트)가 없습니다.");
  }
  if (layerIndex !== undefined && layerIndex !== null) {
    const idx = Number(layerIndex);
    const found = layers.find(l => l.index === idx) || layers[idx];
    if (!found) {
      throw new Error(`유효하지 않은 layerIndex입니다: ${layerIndex} (감지된 레이어: 0~${layers.length - 1})`);
    }
    return found;
  }
  const q = String(label ?? "").trim().toLowerCase();
  if (!q) {
    throw new Error("대상 레이어를 지정하려면 layerIndex 또는 label을 입력해야 합니다.");
  }
  const occ = Math.max(1, Math.round(Number(occurrence) || 1));
  const exact = layers.filter(l => String(l.label || "").toLowerCase() === q);
  if (exact.length >= occ) return exact[occ - 1];
  const partial = layers.filter(l => String(l.label || "").toLowerCase().includes(q));
  if (partial.length >= occ) return partial[occ - 1];
  throw new Error(
    `일치하는 레이어를 찾지 못했습니다: label="${label}" (occurrence=${occ}). 사용 가능: ${layers.map(l => `[${l.index}] ${l.label}`).join(", ")}`
  );
}

/**
 * 일괄 레이어 분리(flow_separate_layers) 대상 목록을 필터링·계획한다.
 */
function planLayerSeparation(layers, {
  layerIndices,
  labels,
  excludeBackground = true,
  maxLayers = 6
} = {}) {
  if (!Array.isArray(layers) || layers.length === 0) return [];
  const cap = Math.max(1, Math.min(12, Math.round(Number(maxLayers) || 6)));

  let selected = [];
  if (Array.isArray(layerIndices) && layerIndices.length > 0) {
    const seen = new Set();
    for (const rawIdx of layerIndices) {
      const idx = Number(rawIdx);
      const item = layers.find(l => l.index === idx) || layers[idx];
      if (item && !seen.has(item.index)) {
        seen.add(item.index);
        selected.push(item);
      }
    }
  } else {
    const wantLabels = Array.isArray(labels) && labels.length > 0
      ? labels.map(s => String(s).trim().toLowerCase()).filter(Boolean)
      : null;

    selected = layers.filter(l => {
      const lbl = String(l.label || "").trim().toLowerCase();
      if (wantLabels) {
        return wantLabels.some(w => lbl === w || lbl.includes(w));
      }
      if (excludeBackground && (lbl === "background" || lbl === "배경")) {
        return false;
      }
      return true;
    });
  }

  return selected.slice(0, cap);
}

/**
 * 프로젝트 그리드 화면이면 이미지 타일을 열어 상세 편집 화면(/edit/)으로 진입한다.
 */
async function ensureEditPage(ws, { tileIndex, tileQuery } = {}) {
  const checkRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: `({ url: location.href, isEditPage: /\\/edit\\//.test(location.pathname) })`,
    returnByValue: true
  });
  const info = checkRes?.result?.value || {};
  if (info.isEditPage) {
    return { navigated: false, url: info.url };
  }

  // 프로젝트 그리드에서 대상 타일 탐색
  const tileRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(() => {
      const tiles = Array.from(document.querySelectorAll('flow-grid-tile-container'));
      if (tiles.length === 0) return { error: '프로젝트 그리드에서 이미지 타일을 찾지 못했습니다.' };
      const q = ${JSON.stringify(tileQuery ? String(tileQuery).trim().toLowerCase() : null)};
      const idx = ${tileIndex !== undefined && tileIndex !== null ? Number(tileIndex) : "null"};
      let target = null;
      if (idx !== null && !Number.isNaN(idx)) {
        target = tiles[idx] || null;
      } else if (q) {
        target = tiles.find(t => (t.getAttribute('aria-label') || '').toLowerCase().includes(q)) || null;
      } else {
        // 기본: 업로드 파일명이 아닌 첫 번째 생성 이미지 타일 우선, 없으면 첫 번째 타일
        target = tiles.find(t => {
          const a = (t.getAttribute('aria-label') || '');
          return a && !/\\.(png|jpg|jpeg|webp|gif)$/i.test(a.trim());
        }) || tiles[0];
      }
      if (!target) return { error: '지정한 조건과 일치하는 이미지 타일이 없습니다.', availableCount: tiles.length };
      target.scrollIntoView({ block: 'center' });
      const r = target.getBoundingClientRect();
      return {
        found: true,
        aria: target.getAttribute('aria-label') || '',
        x: Math.round(r.x + r.width / 2),
        y: Math.round(r.y + r.height / 2)
      };
    })()`,
    returnByValue: true
  });

  const target = tileRes?.result?.value;
  if (!target?.found) {
    throw new Error(target?.error || "상세 편집 화면으로 이동할 이미지 타일을 찾지 못했습니다.");
  }

  await sendCdp(ws, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: target.x,
    y: target.y,
    button: "left",
    clickCount: 1
  });
  await sendCdp(ws, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: target.x,
    y: target.y,
    button: "left",
    clickCount: 1
  });

  // /edit/ URL 전환 대기 (최대 10초)
  const start = Date.now();
  while (Date.now() - start < 10000) {
    await new Promise(r => setTimeout(r, 300));
    const cur = await sendCdp(ws, "Runtime.evaluate", {
      expression: `({ url: location.href, isEditPage: /\\/edit\\//.test(location.pathname) })`,
      returnByValue: true
    });
    if (cur?.result?.value?.isEditPage) {
      return { navigated: true, clickedTile: target.aria, url: cur.result.value.url };
    }
  }
  throw new Error("이미지 타일을 클릭했으나 상세 편집 화면(/edit/)으로 전환되지 않았습니다.");
}

/**
 * 현재 상세 편집 화면의 감지된 세그먼트(레이어) 목록을 읽는다.
 */
async function readSegmentsOnce(ws) {
  const evalRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(() => {
      const bodyText = document.body ? document.body.innerText : '';
      const isFindingSegments = /세그먼트 찾는 중|Finding segments|Detecting segments/i.test(bodyText);
      const overlay = document.querySelector('flow-segment-overlay, .overlay-container');
      const stageRect = overlay ? overlay.getBoundingClientRect() : null;
      const histImg = document.querySelector('flow-editor-history-step-image img');
      const imageSize = histImg && histImg.naturalWidth > 0
        ? { width: histImg.naturalWidth, height: histImg.naturalHeight }
        : (stageRect ? { width: Math.round(stageRect.width), height: Math.round(stageRect.height) } : null);
      const boxes = Array.from(document.querySelectorAll('button.segment-box'));
      const counts = new Map();
      const layers = boxes.map((b, index) => {
        const label = (b.getAttribute('aria-label') || 'Layer').trim();
        const occ = (counts.get(label) || 0) + 1;
        counts.set(label, occ);
        const r = b.getBoundingClientRect();
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        let centerXRatio = 0.5;
        let centerYRatio = 0.5;
        let naturalX = Math.round(r.x);
        let naturalY = Math.round(r.y);
        let naturalWidth = Math.round(r.width);
        let naturalHeight = Math.round(r.height);
        let naturalCenterX = Math.round(cx);
        let naturalCenterY = Math.round(cy);
        if (stageRect && stageRect.width > 0 && stageRect.height > 0) {
          centerXRatio = +((cx - stageRect.left) / stageRect.width).toFixed(3);
          centerYRatio = +((cy - stageRect.top) / stageRect.height).toFixed(3);
          if (imageSize) {
            const sx = imageSize.width / stageRect.width;
            const sy = imageSize.height / stageRect.height;
            naturalX = Math.round((r.left - stageRect.left) * sx);
            naturalY = Math.round((r.top - stageRect.top) * sy);
            naturalWidth = Math.round(r.width * sx);
            naturalHeight = Math.round(r.height * sy);
            naturalCenterX = Math.round((cx - stageRect.left) * sx);
            naturalCenterY = Math.round((cy - stageRect.top) * sy);
          }
        }
        const horiz = centerXRatio < 0.36 ? '좌' : (centerXRatio > 0.64 ? '우' : '중앙');
        const vert = centerYRatio < 0.36 ? '상' : (centerYRatio > 0.64 ? '하' : '중');
        return {
          index,
          label,
          occurrence: occ,
          x: Math.round(r.x),
          y: Math.round(r.y),
          width: Math.round(r.width),
          height: Math.round(r.height),
          centerX: Math.round(cx),
          centerY: Math.round(cy),
          centerXRatio,
          centerYRatio,
          naturalX,
          naturalY,
          naturalWidth,
          naturalHeight,
          naturalCenterX,
          naturalCenterY,
          region: horiz === '중앙' && vert === '중' ? '정중앙' : (horiz === '중앙' ? vert + '단 중앙' : horiz + vert)
        };
      });
      return {
        url: location.href,
        isEditPage: /\\/edit\\//.test(location.pathname),
        isFindingSegments,
        imageSize,
        layerCount: layers.length,
        layers
      };
    })()`,
    returnByValue: true
  });
  return evalRes?.result?.value || { isEditPage: false, isFindingSegments: false, layerCount: 0, layers: [] };
}

/**
 * 세그먼트 분석이 끝나고 button.segment-box 목록이 채워질 때까지 대기한다.
 */
async function waitForSegmentsReady(ws, timeoutMs = 25000) {
  const start = Date.now();
  let state = await readSegmentsOnce(ws);
  while (Date.now() - start < timeoutMs) {
    if (state.layerCount > 0 && !state.isFindingSegments) {
      return state;
    }
    await new Promise(r => setTimeout(r, 500));
    state = await readSegmentsOnce(ws);
  }
  return state;
}

/**
 * [레이어 분리] 현재 이미지(또는 그리드에서 지정한 타일)의 자동 감지 세그먼트(레이어) 목록을 조회한다.
 */
async function handleFlowListLayers(args = {}) {
  const {
    tileIndex,
    tileQuery,
    waitForSegments = true,
    timeoutMs = 25000
  } = args;

  const ws = await getActiveWs();
  const nav = await ensureEditPage(ws, { tileIndex, tileQuery });
  const state = waitForSegments
    ? await waitForSegmentsReady(ws, Math.min(Math.max(Number(timeoutMs) || 25000, 2000), 90000))
    : await readSegmentsOnce(ws);

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: state.layerCount > 0 ? "success" : "warning",
        message: state.layerCount > 0
          ? `${state.layerCount}개의 레이어(세그먼트)가 감지되었습니다.`
          : (state.isFindingSegments ? "세그먼트 분석이 아직 진행 중입니다." : "감지된 레이어(세그먼트)가 없습니다."),
        navigatedFromGrid: nav.navigated,
        ...(nav.clickedTile ? { clickedTile: nav.clickedTile } : {}),
        ...state
      }, null, 2)
    }]
  };
}

/**
 * 팝오버나 오버레이 백드롭이 실제로 열려 있을 때만 ESC로 정리한다.
 * 주의: 아무 오버레이도 없는 /edit/ 화면에서 ESC를 보내면 편집 화면 자체가 닫힐 수 있다.
 */
async function dismissOverlays(ws) {
  const res = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(() => {
      const hasOverlay = !!document.querySelector('.cdk-overlay-pane, .cdk-overlay-backdrop, .segment-edit-popover');
      if (hasOverlay) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return true;
      }
      return false;
    })()`,
    returnByValue: true
  });
  if (res?.result?.value) {
    await new Promise(r => setTimeout(r, 200));
  }
}

/**
 * 특정 인덱스의 button.segment-box를 물리 클릭해 .segment-edit-popover를 연다.
 */
async function clickSegmentBoxByIndex(ws, index) {
  await dismissOverlays(ws);

  const locRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(() => {
      const boxes = Array.from(document.querySelectorAll('button.segment-box'));
      const b = boxes[${Number(index)}];
      if (!b) return null;
      const r = b.getBoundingClientRect();
      const x = Math.round(r.x + r.width / 2);
      const y = Math.round(r.y + r.height / 2);
      const hit = document.elementFromPoint(x, y);
      window.__flowSegmentTarget = b;
      return {
        label: b.getAttribute('aria-label') || '',
        x, y,
        hitsTarget: !!hit && (hit === b || b.contains(hit) || hit.contains(b))
      };
    })()`,
    returnByValue: true
  });

  const info = locRes?.result?.value;
  if (!info) throw new Error(`세그먼트 버튼(index=${index})을 찾지 못했습니다.`);

  if (info.hitsTarget && info.x > 0 && info.y > 0) {
    await sendCdp(ws, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: info.x,
      y: info.y,
      button: "left",
      clickCount: 1
    });
    await sendCdp(ws, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: info.x,
      y: info.y,
      button: "left",
      clickCount: 1
    });
  } else {
    await sendCdp(ws, "Runtime.evaluate", {
      expression: `(() => { if (window.__flowSegmentTarget) window.__flowSegmentTarget.click(); })()`
    });
  }

  // .segment-edit-popover 오픈 대기 (최대 4초)
  const start = Date.now();
  while (Date.now() - start < 4000) {
    await new Promise(r => setTimeout(r, 150));
    const pop = await sendCdp(ws, "Runtime.evaluate", {
      expression: `!!document.querySelector('.segment-edit-popover')`,
      returnByValue: true
    });
    if (pop?.result?.value) return info;
  }
  throw new Error(`세그먼트 [${index}] (${info.label}) 클릭 후 편집 팝오버(.segment-edit-popover)가 열리지 않았습니다.`);
}

/**
 * 레이어 작업(추출/배경 삭제/변경사항 적용)이 끝날 때까지 대기한다.
 */
async function waitForLayerActionComplete(ws, { initialHistSrc = "", timeoutMs = 90000, pollIntervalMs = 1500, expectExtractSnackbar = false } = {}) {
  const start = Date.now();
  let sawBusy = false;
  let lastSnapshot = null;

  while (Date.now() - start < timeoutMs) {
    await new Promise(r => setTimeout(r, pollIntervalMs));
    const evalRes = await sendCdp(ws, "Runtime.evaluate", {
      expression: `(() => {
        const bodyText = document.body ? document.body.innerText : '';
        const snackbar = Array.from(document.querySelectorAll('.mat-mdc-snack-bar-container, [role="status"], [role="alert"]'))
          .map(el => (el.innerText || '').trim())
          .filter(Boolean)
          .join(' | ');
        const hasViewImageBtn = Array.from(document.querySelectorAll('button'))
          .some(b => /이미지 보기|View image/i.test((b.innerText || '').trim()));
        const histImg = document.querySelector('flow-editor-history-step-image img');
        const histSrc = histImg ? histImg.src : '';
        const hasPercent = /\\b\\d{1,2}%/.test(bodyText);
        const hasStop = !!document.querySelector('[aria-label*="중지"], [aria-label*="Stop"]');
        return {
          url: location.href,
          snackbar,
          hasViewImageBtn,
          histSrc,
          hasPercent,
          hasStop,
          bodyTail: bodyText.slice(-600)
        };
      })()`,
      returnByValue: true
    });

    const snap = evalRes?.result?.value || {};
    lastSnapshot = snap;
    const policy = detectPolicyBlock(snap.bodyTail || snap.snackbar || "");
    if (policy.policyBlocked) {
      return { completed: false, policyBlocked: true, ...policy, waitedMs: Date.now() - start, snapshot: snap };
    }

    const layerState = detectLayerTaskState(snap.bodyTail || "", snap.snackbar || "");
    const busy = Boolean(snap.hasPercent || snap.hasStop || layerState.isExtracting);
    if (busy) sawBusy = true;

    if (expectExtractSnackbar && (layerState.isExtractedDone || snap.hasViewImageBtn)) {
      return { completed: true, via: "snackbar_done", waitedMs: Date.now() - start, snapshot: snap };
    }
    if (initialHistSrc && snap.histSrc && snap.histSrc !== initialHistSrc && !busy) {
      return { completed: true, via: "history_updated", waitedMs: Date.now() - start, snapshot: snap };
    }
    if (sawBusy && !busy) {
      return { completed: true, via: "busy_cleared", waitedMs: Date.now() - start, snapshot: snap };
    }
  }

  return { completed: false, timedOut: true, waitedMs: Date.now() - start, snapshot: lastSnapshot };
}

/**
 * [레이어 분리·편집 전용] Nano Banana 3 세그먼트(레이어) 하나를 선택해
 * 추출(extract), 배경 삭제(remove_background), 부분 수정(edit), 색상 변경(recolor), 삭제(delete)를 수행한다.
 */
async function handleFlowEditLayer(args = {}) {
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
async function handleFlowSeparateLayers(args = {}) {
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

/**
 * 목표 좌표(원본 이미지 픽셀, 0~1 정규화 비율, 또는 상대 오프셋)를
 * 화면상 .transform-box 드래그 델타(screenDx, screenDy)로 변환한다.
 */
function computeSegmentDragDelta({
  boundsRect,
  tboxRect,
  naturalSize,
  targetX,
  targetY,
  targetXRatio,
  targetYRatio,
  dx,
  dy,
  dxRatio,
  dyRatio,
  anchor = "center"
} = {}) {
  if (!boundsRect || !tboxRect || boundsRect.width <= 0 || boundsRect.height <= 0) {
    throw new Error("유효한 boundsRect와 tboxRect가 필요합니다.");
  }
  const natW = naturalSize?.width > 0 ? naturalSize.width : boundsRect.width;
  const natH = naturalSize?.height > 0 ? naturalSize.height : boundsRect.height;
  const scaleX = boundsRect.width / natW;
  const scaleY = boundsRect.height / natH;

  const isTopLeft = anchor === "top_left";
  const curRefX = isTopLeft ? tboxRect.left : (tboxRect.left + tboxRect.width / 2);
  const curRefY = isTopLeft ? tboxRect.top : (tboxRect.top + tboxRect.height / 2);

  let destRefX = curRefX;
  if (targetXRatio !== undefined && targetXRatio !== null) {
    destRefX = boundsRect.left + Number(targetXRatio) * boundsRect.width;
  } else if (targetX !== undefined && targetX !== null) {
    destRefX = boundsRect.left + Number(targetX) * scaleX;
  } else if (dxRatio !== undefined && dxRatio !== null) {
    destRefX = curRefX + Number(dxRatio) * boundsRect.width;
  } else if (dx !== undefined && dx !== null) {
    destRefX = curRefX + Number(dx) * scaleX;
  }

  let destRefY = curRefY;
  if (targetYRatio !== undefined && targetYRatio !== null) {
    destRefY = boundsRect.top + Number(targetYRatio) * boundsRect.height;
  } else if (targetY !== undefined && targetY !== null) {
    destRefY = boundsRect.top + Number(targetY) * scaleY;
  } else if (dyRatio !== undefined && dyRatio !== null) {
    destRefY = curRefY + Number(dyRatio) * boundsRect.height;
  } else if (dy !== undefined && dy !== null) {
    destRefY = curRefY + Number(dy) * scaleY;
  }

  const screenDx = Math.round(destRefX - curRefX);
  const screenDy = Math.round(destRefY - curRefY);

  const nextCenterX = (tboxRect.left + tboxRect.width / 2) + screenDx;
  const nextCenterY = (tboxRect.top + tboxRect.height / 2) + screenDy;

  return {
    screenDx,
    screenDy,
    targetNaturalCenterX: Math.round((nextCenterX - boundsRect.left) / scaleX),
    targetNaturalCenterY: Math.round((nextCenterY - boundsRect.top) / scaleY),
    targetRatioX: +((nextCenterX - boundsRect.left) / boundsRect.width).toFixed(3),
    targetRatioY: +((nextCenterY - boundsRect.top) / boundsRect.height).toFixed(3)
  };
}

/**
 * 우하단 코너 핸들 드래그로 비율 유지 리사이즈를 수행하기 위한 델타를 계산한다.
 */
function computeCornerScaleDrag({ tboxRect, scale } = {}) {
  const s = Number(scale);
  if (!Number.isFinite(s) || s <= 0) {
    throw new Error(`유효하지 않은 scale 값입니다: ${scale}`);
  }
  const clamped = Math.max(0.2, Math.min(3.0, s));
  return {
    scale: clamped,
    screenDx: Math.round(tboxRect.width * (clamped - 1)),
    screenDy: Math.round(tboxRect.height * (clamped - 1))
  };
}

/**
 * 회전 핸들 원호 드래그의 시작·중간·끝 좌표를 계산한다.
 */
function computeRotateDrag({ tboxRect, handleRect, rotateDeg, steps = 12 } = {}) {
  const deg = Number(rotateDeg);
  if (!Number.isFinite(deg)) {
    throw new Error(`유효하지 않은 rotateDeg 값입니다: ${rotateDeg}`);
  }
  const cx = tboxRect.left + tboxRect.width / 2;
  const cy = tboxRect.top + tboxRect.height / 2;
  const hx = handleRect.left + handleRect.width / 2;
  const hy = handleRect.top + handleRect.height / 2;
  const radius = Math.hypot(hx - cx, hy - cy);
  const startAngle = Math.atan2(hy - cy, hx - cx);
  const deltaRad = (deg * Math.PI) / 180;
  const n = Math.max(4, Math.round(steps));
  const points = [];
  for (let i = 0; i <= n; i++) {
    const a = startAngle + (deltaRad * i) / n;
    points.push({
      x: Math.round(cx + radius * Math.cos(a)),
      y: Math.round(cy + radius * Math.sin(a))
    });
  }
  return { rotateDeg: deg, radius: Math.round(radius), points };
}

/**
 * CDP 물리 마우스 직선 드래그를 부드럽게 수행한다.
 */
async function dispatchSmoothDrag(ws, { startX, startY, endX, endY, steps = 14, stepDelayMs = 18 }) {
  const sx = Math.round(startX);
  const sy = Math.round(startY);
  const ex = Math.round(endX);
  const ey = Math.round(endY);
  const n = Math.max(4, Math.round(steps));

  await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mouseMoved", x: sx, y: sy, button: "none", buttons: 0 });
  await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mousePressed", x: sx, y: sy, button: "left", buttons: 1, clickCount: 1 });
  for (let i = 1; i <= n; i++) {
    const nx = Math.round(sx + ((ex - sx) * i) / n);
    const ny = Math.round(sy + ((ey - sy) * i) / n);
    await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mouseMoved", x: nx, y: ny, button: "left", buttons: 1 });
    await new Promise(r => setTimeout(r, stepDelayMs));
  }
  await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mouseReleased", x: ex, y: ey, button: "left", buttons: 0, clickCount: 1 });
}

/**
 * CDP 물리 마우스 경로(원호 등) 드래그를 수행한다.
 */
async function dispatchPathDrag(ws, points, stepDelayMs = 20) {
  if (!Array.isArray(points) || points.length < 2) return;
  const first = points[0];
  const last = points[points.length - 1];
  await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mouseMoved", x: first.x, y: first.y, button: "none", buttons: 0 });
  await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mousePressed", x: first.x, y: first.y, button: "left", buttons: 1, clickCount: 1 });
  for (let i = 1; i < points.length; i++) {
    await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mouseMoved", x: points[i].x, y: points[i].y, button: "left", buttons: 1 });
    await new Promise(r => setTimeout(r, stepDelayMs));
  }
  await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mouseReleased", x: last.x, y: last.y, button: "left", buttons: 0, clickCount: 1 });
}

/**
 * 현재 열려 있는 .transform-box 및 .transformer-bounds, 핸들, 안전한 드래그 시작점을 읽는다.
 */
async function readTransformBoxState(ws) {
  const res = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(() => {
      const bounds = document.querySelector('.transformer-bounds');
      const tbox = document.querySelector('.transform-box');
      const histImg = document.querySelector('flow-editor-history-step-image img');
      if (!bounds || !tbox) return null;
      const bRect = bounds.getBoundingClientRect().toJSON();
      const tRect = tbox.getBoundingClientRect().toJSON();
      const candidates = [
        [tRect.left + tRect.width * 0.5, tRect.top + tRect.height * 0.5],
        [tRect.left + tRect.width * 0.5, tRect.top + tRect.height * 0.75],
        [tRect.left + tRect.width * 0.5, tRect.top + tRect.height * 0.25],
        [tRect.left + tRect.width * 0.3, tRect.top + tRect.height * 0.7],
        [tRect.left + tRect.width * 0.7, tRect.top + tRect.height * 0.7],
        [tRect.left + tRect.width * 0.5, tRect.top + tRect.height * 0.85]
      ];
      let safeDragPoint = null;
      for (const [x, y] of candidates) {
        const hit = document.elementFromPoint(x, y);
        if (hit && (hit === tbox || tbox.contains(hit))) {
          safeDragPoint = { x: Math.round(x), y: Math.round(y) };
          break;
        }
      }
      const cornerBR = Array.from(tbox.querySelectorAll('.corner-handle'))
        .find(h => (h.getAttribute('style') || '').includes('--corner-x: 1') && (h.getAttribute('style') || '').includes('--corner-y: 1'));
      const rotateHandle = tbox.querySelector('.rotate-handle');
      return {
        boundsRect: bRect,
        tboxRect: tRect,
        naturalSize: histImg && histImg.naturalWidth > 0
          ? { width: histImg.naturalWidth, height: histImg.naturalHeight }
          : { width: Math.round(bRect.width), height: Math.round(bRect.height) },
        safeDragPoint,
        cornerBRRect: cornerBR ? cornerBR.getBoundingClientRect().toJSON() : null,
        rotateHandleRect: rotateHandle ? rotateHandle.getBoundingClientRect().toJSON() : null
      };
    })()`,
    returnByValue: true
  });
  return res?.result?.value || null;
}

/**
 * [세그먼트 이동·배치 전용] Nano Banana 3 세그먼트(레이어)를 지정한 좌표(원본 픽셀/0~1 비율/상대 오프셋)로
 * 드래그 이동(및 선택적 크기 조절·회전)한 뒤, 변경사항을 적용해 빈 자리는 자동 인페인팅 복원하고 새 위치에 합성한다.
 * moves 배열을 전달하면 여러 레이어를 한 번에 이동시켜 '변경사항 N개 적용'으로 일괄 반영할 수 있다.
 */
async function handleFlowMoveLayer(args = {}) {
  const {
    moves,
    layerIndex,
    label,
    occurrence = 1,
    targetX,
    targetY,
    targetXRatio,
    targetYRatio,
    dx,
    dy,
    dxRatio,
    dyRatio,
    anchor = "center",
    scale,
    rotateDeg,
    applyChanges = true,
    wait = true,
    timeoutMs = 90000,
    download = false,
    filename,
    prefix = "Flow_Moved",
    deleteOriginal = true,
    skipWatermarkRemoval = false,
    tileIndex,
    tileQuery
  } = args;

  const moveSpecs = Array.isArray(moves) && moves.length > 0
    ? moves
    : [{
      layerIndex,
      label,
      occurrence,
      targetX,
      targetY,
      targetXRatio,
      targetYRatio,
      dx,
      dy,
      dxRatio,
      dyRatio,
      anchor,
      scale,
      rotateDeg
    }];

  const ws = await getActiveWs();
  await ensureEditPage(ws, { tileIndex, tileQuery });
  const segState = await waitForSegmentsReady(ws, 25000);

  const initialHistRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(document.querySelector('flow-editor-history-step-image img')?.src || '')`,
    returnByValue: true
  });
  const initialHistSrc = initialHistRes?.result?.value || "";

  const moveResults = [];

  for (let i = 0; i < moveSpecs.length; i++) {
    const spec = moveSpecs[i];
    const currentSegs = i === 0 ? segState.layers : (await readSegmentsOnce(ws)).layers;
    const target = selectTargetLayer(currentSegs, {
      layerIndex: spec.layerIndex,
      label: spec.label,
      occurrence: spec.occurrence ?? 1
    });

    await clickSegmentBoxByIndex(ws, target.index);
    await new Promise(r => setTimeout(r, 250));

    let tb = await readTransformBoxState(ws);
    if (!tb || !tb.safeDragPoint) {
      throw new Error(`세그먼트 [${target.index}] (${target.label})의 .transform-box 드래그 시작점을 찾지 못했습니다.`);
    }

    const beforeRect = tb.tboxRect;
    let dragCalc = null;
    let scaleCalc = null;
    let rotateCalc = null;
    let didTransform = false;

    // 1) 좌표 이동 드래그
    const hasMoveParam = [spec.targetX, spec.targetY, spec.targetXRatio, spec.targetYRatio, spec.dx, spec.dy, spec.dxRatio, spec.dyRatio]
      .some(v => v !== undefined && v !== null);
    if (hasMoveParam) {
      dragCalc = computeSegmentDragDelta({
        boundsRect: tb.boundsRect,
        tboxRect: tb.tboxRect,
        naturalSize: tb.naturalSize,
        targetX: spec.targetX,
        targetY: spec.targetY,
        targetXRatio: spec.targetXRatio,
        targetYRatio: spec.targetYRatio,
        dx: spec.dx,
        dy: spec.dy,
        dxRatio: spec.dxRatio,
        dyRatio: spec.dyRatio,
        anchor: spec.anchor || "center"
      });
      if (Math.abs(dragCalc.screenDx) >= 1 || Math.abs(dragCalc.screenDy) >= 1) {
        await dispatchSmoothDrag(ws, {
          startX: tb.safeDragPoint.x,
          startY: tb.safeDragPoint.y,
          endX: tb.safeDragPoint.x + dragCalc.screenDx,
          endY: tb.safeDragPoint.y + dragCalc.screenDy
        });
        await new Promise(r => setTimeout(r, 300));
        didTransform = true;
      }
    }

    // 2) 선택적 크기 조절 (scale)
    if (spec.scale !== undefined && spec.scale !== null && Math.abs(Number(spec.scale) - 1) > 0.01) {
      tb = await readTransformBoxState(ws) || tb;
      if (tb.cornerBRRect) {
        scaleCalc = computeCornerScaleDrag({ tboxRect: tb.tboxRect, scale: spec.scale });
        const hx = Math.round(tb.cornerBRRect.left + tb.cornerBRRect.width / 2);
        const hy = Math.round(tb.cornerBRRect.top + tb.cornerBRRect.height / 2);
        await dispatchSmoothDrag(ws, {
          startX: hx,
          startY: hy,
          endX: hx + scaleCalc.screenDx,
          endY: hy + scaleCalc.screenDy
        });
        await new Promise(r => setTimeout(r, 300));
        didTransform = true;
      }
    }

    // 3) 선택적 회전 (rotateDeg)
    if (spec.rotateDeg !== undefined && spec.rotateDeg !== null && Math.abs(Number(spec.rotateDeg)) > 0.5) {
      tb = await readTransformBoxState(ws) || tb;
      if (tb.rotateHandleRect) {
        rotateCalc = computeRotateDrag({
          tboxRect: tb.tboxRect,
          handleRect: tb.rotateHandleRect,
          rotateDeg: spec.rotateDeg
        });
        await dispatchPathDrag(ws, rotateCalc.points);
        await new Promise(r => setTimeout(r, 300));
        didTransform = true;
      }
    }

    const afterTb = await readTransformBoxState(ws);

    // 4) 드래그 완료 플로팅 바의 '완료'(.cdk-overlay-pane button.done-button) 클릭 → 변경사항 큐 등록
    let doneClick = null;
    if (didTransform) {
      doneClick = await handleFlowClick({ selector: ".cdk-overlay-pane button.done-button" });
      await new Promise(r => setTimeout(r, 350));
    }

    moveResults.push({
      targetLayer: target,
      didTransform,
      dragCalc,
      scaleCalc,
      rotateCalc: rotateCalc ? { rotateDeg: rotateCalc.rotateDeg, radius: rotateCalc.radius } : null,
      beforeRect: { x: Math.round(beforeRect.left), y: Math.round(beforeRect.top), width: Math.round(beforeRect.width), height: Math.round(beforeRect.height) },
      afterRect: afterTb?.tboxRect
        ? { x: Math.round(afterTb.tboxRect.left), y: Math.round(afterTb.tboxRect.top), width: Math.round(afterTb.tboxRect.width), height: Math.round(afterTb.tboxRect.height) }
        : null,
      doneClick
    });
  }

  let applyClick = null;
  let waitResult = null;
  let downloadResult = null;

  if (applyChanges && moveResults.some(r => r.didTransform)) {
    await new Promise(r => setTimeout(r, 300));
    applyClick = await handleFlowClick({ selector: "button.submit-label-button" });

    if (wait) {
      waitResult = await waitForLayerActionComplete(ws, {
        initialHistSrc,
        timeoutMs: Math.min(Math.max(Number(timeoutMs) || 90000, 5000), 180000),
        expectExtractSnackbar: false
      });

      if (download && waitResult.completed) {
        const dlName = filename || `${prefix}_01.png`;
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
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: waitResult?.policyBlocked ? "policy_blocked" : (waitResult?.timedOut ? "timeout" : "success"),
        message: applyChanges
          ? `${moveResults.length}개 세그먼트 이동 및 변경사항 적용을 완료했습니다.`
          : `${moveResults.length}개 세그먼트 이동을 변경사항 큐에 등록했습니다 (미적용 상태).`,
        moveResults,
        ...(applyClick ? { applyClick } : {}),
        ...(waitResult ? { waitResult } : {}),
        ...(downloadResult ? { downloadResult } : {})
      }, null, 2)
    }]
  };
}

// ================= MCP Server JSON-RPC Protocol =================

const TOOLS = [
  {
    name: "flow_launch",
    description: "Google Flow Custom 데스크톱 앱을 CDP 디버깅 모드로 실행하고 연결을 초기화합니다.",
    inputSchema: {
      type: "object",
      properties: {
        port: { type: "number", description: "CDP 원격 디버깅 포트 (기본값: 9334)" }
      }
    }
  },
  {
    name: "flow_status",
    description: "현재 Google Flow 페이지의 URL, 제목, 로그인 상태, 생성 진행 여부, 정책 필터 차단 감지 여부(policyBlocked/recoveryHint) 및 DOM 요약 정보를 확인합니다. wait=true 시 생성이 끝날 때까지 대기합니다.",
    inputSchema: {
      type: "object",
      properties: {
        wait: { type: "boolean", description: "true면 생성이 완료되거나 정책 차단이 감지될 때까지 대기 후 반환 (기본값: false)" },
        timeoutMs: { type: "number", description: "wait=true일 때 최대 대기 시간(ms, 기본 60000, 최대 180000)" },
        pollIntervalMs: { type: "number", description: "wait=true일 때 상태 폴링 간격(ms, 기본 2000)" }
      }
    }
  },
  {
    name: "flow_navigate",
    description: "Google Flow 창 내에서 지정된 URL로 이동합니다.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "이동할 URL (기본값: https://flow.google.com/)" }
      }
    }
  },
  {
    name: "flow_eval",
    description: "Google Flow 웹페이지 콘텍스트에서 임의의 JavaScript 코드를 실행하고 반환값을 얻습니다.",
    inputSchema: {
      type: "object",
      properties: {
        script: { type: "string", description: "실행할 JavaScript 코드" }
      },
      required: ["script"]
    }
  },
  {
    name: "flow_click",
    description: "Flow 페이지의 특정 버튼이나 요소를 클릭합니다. CSS 선택자 또는 텍스트로 지정 가능합니다.",
    inputSchema: {
      type: "object",
      properties: {
        selector: { type: "string", description: "CSS 선택자 또는 버튼 텍스트" }
      },
      required: ["selector"]
    }
  },
  {
    name: "flow_type",
    description: "Flow 페이지의 입력 필드(프롬프트 창 등)에 텍스트를 입력합니다. 필요 시 sanitizePolicy로 정책 필터 오탐 유발 단어를 순화할 수 있습니다.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "입력할 텍스트(프롬프트)" },
        selector: { type: "string", description: "대상 CSS 선택자 (생략 시 첫 번째 입력 필드 또는 활성 요소)" },
        submit: { type: "boolean", description: "입력 후 생성 시작 버튼을 자동으로 클릭할지 여부 (기본값: false)" },
        sanitizePolicy: { type: "boolean", description: "Google 정책 필터 오탐 유발 영/한 단어를 시각적 동의어로 순화할지 여부 (기본값: false)" }
      },
      required: ["text"]
    }
  },
  {
    name: "flow_upload_media",
    description: "Google Flow 웹 화면에 로컬 이미지 파일들을 업로드(미디어/소재 추가)합니다. 정책 필터 오탐 방지를 위해 기본으로 PNG 텍스트/EXIF 메타데이터를 제거하고 중립 ASCII 파일명(media_01_xxxxxx.png)으로 업로드합니다.",
    inputSchema: {
      type: "object",
      properties: {
        files: {
          type: "array",
          items: { type: "string" },
          description: "업로드할 로컬 이미지 파일의 절대 경로 배열"
        },
        neutralNames: { type: "boolean", description: "오탐 유발 파일명(vampire, 비ASCII 등) 대신 중립 ASCII 파일명 사용 여부 (기본값: true)" },
        stripMetadata: { type: "boolean", description: "PNG 텍스트/EXIF 메타데이터 청크 무손실 제거 여부 (기본값: true)" },
        uploadNames: {
          type: "array",
          items: { type: "string" },
          description: "파일별 업로드 파일명 직접 지정 목록 (지정 시 neutralNames보다 우선)"
        }
      },
      required: ["files"]
    }
  },
  {
    name: "flow_generate_typography",
    description: "[이미지/썸네일/자켓 전용] 유튜브 썸네일 및 리듬게임 커스텀 차트·자켓용 멀티모달 테마 추론 기반 알잘딱 타이포그래피(2단 와이드 하단/상단 배치, 애니 원작 로고풍 글자→테마 아이콘 치환 또는 네온 글로우+네거티브 스페이스 심볼 음각, 한국어·일본어 글자 왜곡 방지, 참조 이미지 칩 자동 첨부)를 이미지 모드(mode: 'image', 기본 4개 x4)에서 생성합니다. ※ 영상 생성에는 절대 사용하지 말고 flow_generate_video를 사용하세요.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "메인 곡 또는 작품 제목 (예: BAD APPLE, TETORIS, 뮤즈 대시 2, ゲラゲラポーのうた)" },
        subtitle: { type: "string", description: "서브 타이틀 문구 (기본값: CUSTOM CHART, 빈 문자열 '' 시 메인 타이틀 단독 배치)" },
        themeColor: { type: "string", description: "테마 네온 발광 색상 (예: Crimson Red, Retro Arcade Cyan/Purple, Acid Green)" },
        symbolIdea: { type: "string", description: "글자 카운터(구멍) 안에 들어갈 테마 심볼. 이미지 추론으로 얻은 모티브를 ' | '로 여러 개 주면 애니 모드에서 자동 선택된 글자에 순서대로 하나씩 배정됨 (예: apple silhouette with stem / a cute Jibanyan face | a Whisper ghost face / spinning ninja shuriken)" },
        stylePrompt: { type: "string", description: "폰트 장르/질감 프롬프트 (예: retro 8-bit arcade brick grid tetromino style, sharp graffiti lettering, glossy holographic cyber pop)" },
        negativeSpaceTarget: { type: "string", description: "심볼이 음각될 대상 글자 (영문 기본값: A, P, B, O, R / 한글 기본값: ㅇ, ㅁ, ㅂ, ㅍ, ㅎ, 0, 2, 8, B, P, R, D / 일본어 기본값: O, A, P, B, R, D)" },
        placement: { type: "string", description: "배치 위치. 'bottom'/'lower'가 들어가면 하단 가운데(기본값: lower wide center foreground across the bottom), 'top'/'upper'/'high'가 들어가면 최상단 가운데. 둘 다 아니면 문구를 그대로 프롬프트에 넣음. 위치 문장과 여백 문장은 항상 같은 방향으로 생성됨" },
        inferenceReasoning: { type: "string", description: "시각 분석 및 웹 검색을 통해 도출한 테마/심볼 선정 추론 이유" },
        language: { type: "string", description: "타이포그래피 언어 모드 ('auto': 자동 감지(ko/ja/en), 'ko': 한국어 한글 철자 왜곡 방지 및 자모음 100% 일치 강화, 'ja': 일본어 히라가나·가타카나·한자·탁점/반탁점/장음 보호, 'en': 기본 영문 대문자 모드). 기본값: 'auto'" },
        sizeScale: { type: "string", description: "타이포그래피 크기 비율 제어 — 화면 높이 대비 ('auto': 2줄 합계 12-16%·너비 30-35% 이내, 'compact': 10-14%, 'balanced': 14-18%, 'large': 25-30%, 'slim': 6-9% 한 줄 띠). 기본값: 'auto'" },
        subtitleStyle: { type: "string", description: "서브타이틀 폰트 연출 스타일 ('auto': 영문 시 감각적 손글씨/모던 로고 자유 연출, 'handwritten': 스타일리시 필기체/브러시 손글씨, 'logo': 세련된 디자이너 브랜드 로고, 'matching': 메인 타이틀 매칭). 기본값: 'auto'" },
        singleLine: { type: "boolean", description: "메인 타이틀을 2줄로 쪼개지 않고 단일 행(1줄)으로 길게 수평 배치할지 여부 (기본값: false)" },
        designMode: { type: "string", description: "디자인 모드 ('anime': 애니/게임 원작 공식 로고풍 — 둥글고 두꺼운 글자, 그라데이션+하프톤, 흰 테두리+진한 외곽선, 네온 없음, 영문 글자 하나를 테마 아이콘으로 치환(요괴워치 로고처럼 O→지바냥 얼굴, 닌자면 A·B·O 구멍에 수리검). 'neon': 기존 리듬게임 네온 글로우+베벨+카운터 음각. 'auto': stylePrompt/inferenceReasoning/symbolIdea에 anime·manga·cartoon·애니·만화·アニメ·漫画 등이 있으면 anime, 아니면 neon). 원작이 애니/게임 캐릭터 썸네일이면 'anime' 권장. 기본값: 'auto'" },
        letterIcons: {
          type: "array",
          description: "애니 모드에서 글자→아이콘 치환 목록 (예: [{letter:'O', word:'CUSTOM', icon:'a cute Jibanyan face'}, {letter:'A', word:'CHART', icon:'a Whisper ghost face'}]). 생략하면 symbolIdea로 영문 O·A·Q·D·B·P·R 중 단어별로 최대 2개 자동 선택. 한글 자모(ㅇ 등)·일본어(ポ 등)는 명시했을 때만 치환하고, 기본은 구멍을 비워 둠",
          items: {
            type: "object",
            properties: {
              letter: { type: "string", description: "치환할 글자 (예: O, A, ㅇ, ポ)" },
              word: { type: "string", description: "그 글자가 들어 있는 단어 (선택, 예: CUSTOM)" },
              icon: { type: "string", description: "그 자리에 들어갈 테마 아이콘 (예: spinning ninja shuriken)" }
            },
            required: ["letter", "icon"]
          }
        },
        referenceAssets: {
          type: "array",
          items: { type: "string" },
          description: "이미 flow_upload_media로 올린 소재 이름(부분 일치) 목록. 순서대로 프롬프트 칩으로 붙인다. 첫 번째 = 편집할 기준 이미지, 나머지 = 글자 스타일 레퍼런스(예: 원작 로고/배너). 생략하면 칩을 붙이지 않음"
        },
        transparent: { type: "boolean", description: "Nano Banana 3 트루 투명 배경(alpha channel PNG)으로 단독 타이포그래피 로고만 추출/생성할지 여부 (기본값: false). true이면 model 미지정 시 자동으로 'Nano Banana 3'를 선택" },
        model: { type: "string", description: "사용할 이미지 모델명 부분 일치 (예: 'Nano Banana 3', 'Nano Banana 2.1'). 생략 시 현재 선택 모델 유지 (단 transparent: true면 기본 'Nano Banana 3')" },
        resolution: { type: "string", enum: ["1K", "2K"], description: "Nano Banana 3 이미지 해상도 ('1K' 또는 '2K', 생략 시 현재 설정 유지)" },
        aspectRatio: { type: "string", enum: ["16:9", "1:1", "9:16", "4:3", "3:4"], description: "화면 비율 (생략 시 현재 설정 유지)" },
        count: { type: "number", description: "한 번에 생성할 타이포그래피 개수 (1~4, 기본값: 4)" },
        sanitizePolicy: { type: "boolean", description: "테마색·심볼·스타일 묘사(제목/부제 제외)에서 정책 필터 오탐 유발 어휘를 시각적 동의어로 순화할지 여부 (기본값: true)" },
        submit: { type: "boolean", description: "입력 후 생성 시작 버튼을 자동 클릭할지 여부 (기본값: true)" }
      },
      required: ["title"]
    }
  },
  {
    name: "flow_generate_image",
    description: "[이미지 합성 / 리듬게임 자켓 전용] 로컬 이미지 업로드(선택) + 소재 칩 첨부 + 이미지 모드(mode: 'image') 설정 + 프롬프트 제출을 원스톱으로 실행합니다. 기본값: taskType='composite'(이미지 합성/썸네일)는 16:9 x4(4장), taskType='rhythm_jacket'(리듬게임 자켓)는 직사각형 16:9 x4 + 정사각형 1:1 x4(총 8장)을 연속 생성합니다.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "이미지 합성 또는 리듬게임 자켓 생성 프롬프트" },
        taskType: { type: "string", enum: ["composite", "rhythm_jacket"], description: "작업 유형 ('composite': 이미지 합성/썸네일 기본 16:9 x4, 'rhythm_jacket': 리듬게임 자켓 기본 직사각형 16:9 x4 + 정사각형 1:1 x4). 기본값: 'composite'" },
        files: { type: "array", items: { type: "string" }, description: "업로드 후 바로 첨부할 로컬 이미지 파일 절대 경로 목록" },
        referenceAssets: { type: "array", items: { type: "string" }, description: "이미 업로드된 소재 이름(부분 일치) 목록" },
        count: { type: "number", description: "비율당 생성할 이미지 개수 (1~4, 기본값: 4)" },
        aspectRatio: { type: "string", enum: ["16:9", "1:1", "9:16", "4:3", "3:4"], description: "단일 비율 지정 (composite 기본값: '16:9')" },
        aspectRatios: { type: "array", items: { type: "string", enum: ["16:9", "1:1", "9:16", "4:3", "3:4"] }, description: "복수 비율 연속 생성 목록 (rhythm_jacket 기본값: ['16:9', '1:1'])" },
        model: { type: "string", description: "사용할 이미지 모델명 부분 일치 (예: 'Nano Banana 3', 'Nano Banana 2.1')" },
        resolution: { type: "string", enum: ["1K", "2K"], description: "Nano Banana 3 이미지 해상도 ('1K' 또는 '2K')" },
        neutralNames: { type: "boolean", description: "업로드 시 중립 ASCII 파일명 사용 여부 (기본값: true)" },
        stripMetadata: { type: "boolean", description: "PNG 메타데이터 제거 여부 (기본값: true)" },
        sanitizePolicy: { type: "boolean", description: "정책 오탐 어휘 순화 여부 (기본값: true)" },
        submit: { type: "boolean", description: "생성 시작 버튼 자동 클릭 여부 (기본값: true)" }
      },
      required: ["prompt"]
    }
  },
  {
    name: "flow_screenshot",
    description: "현재 Google Flow 창의 실제 화면을 캡처하여 이미지 파일로 저장하고 경로를 반환합니다.",
    inputSchema: {
      type: "object",
      properties: {
        savePath: { type: "string", description: "저장할 파일 경로 (생략 시 임시 폴더에 png로 저장)" }
      }
    }
  },
  {
    name: "flow_get_downloads",
    description: "Google Flow 다운로드 폴더(Downloads/GoogleFlow_Downloads)의 최신 생성물 파일 목록을 조회하고 지정된 폴더(composites 등)로 복사합니다. 필요 시 워터마크 자동 제거를 함께 수행합니다.",
    inputSchema: {
      type: "object",
      properties: {
        destinationFolder: { type: "string", description: "복사할 대상 폴더 경로 (예: H:\\source\\repos\\image\\composites)" },
        count: { type: "number", description: "destinationFolder로 복사할 최신 파일 개수 (기본값: 1, 최대 50)" },
        removeWatermarks: { type: "boolean", description: "조회 전 폴더 내 이미지들의 워터마크 인페인팅 복원을 자동 실행할지 여부 (기본값: false)" }
      }
    }
  },
  {
    name: "flow_remove_watermarks",
    description: "[이미지/썸네일/자켓 전용] 이미지 또는 폴더 내 이미지들의 Google 워터마크(우하단 별/AI 캡슐)를 인페인팅 복원 스크립트로 감쪽같이 지우고, 워터마크가 있는 원본 사진을 삭제하여 깨끗한 복원 이미지로 유지합니다.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "워터마크를 제거할 단일 이미지 파일 경로 또는 폴더 경로 (생략 시 Downloads/GoogleFlow_Downloads 전체)" },
        outputFilename: { type: "string", description: "에이전트가 직접 지정할 복원 저장 파일명 (예: 원신_La_Vaguelette.png). 단일 파일 복원 시 사용." },
        outputPath: { type: "string", description: "에이전트가 직접 지정할 복원 저장 전체 경로" },
        deleteOriginal: { type: "boolean", description: "워터마크가 있는 원본 이미지를 삭제할지 여부 (기본값: true)" }
      }
    }
  },
  {
    name: "flow_download_images",
    description: "[이미지/썸네일/자켓 전용] Google Flow 현재 작업 화면의 생성 이미지(.png)들을 일괄 다운로드하고 워터마크를 제거합니다. ※ 동영상(.mp4) 다운로드는 flow_download_videos를 사용하세요.",
    inputSchema: {
      type: "object",
      properties: {
        filename: { type: "string", description: "단일 이미지 다운로드 시 에이전트가 직접 지정할 파일명 (예: 원신_La_Vaguelette.png)" },
        filenames: {
          type: "array",
          items: { type: "string" },
          description: "복수 이미지 다운로드 시 각 순서에 맞게 에이전트가 직접 지정할 파일명 목록 (예: ['드림모드_01.png', '드림모드_02.png'])"
        },
        prefix: { type: "string", description: "파일명 목록 미지정 시 사용할 파일명 접두사 (예: BAD_APPLE, YARARARA, ZERO_TWO, 드림모드). 기본값: Flow_Image" },
        limit: { type: "number", description: "다운로드할 최대 이미지 장수 (기본값: 50)" },
        deleteOriginal: { type: "boolean", description: "워터마크 인페인팅 복원 후 워터마크가 있던 원본 사진을 삭제할지 여부 (기본값: true)" },
        useTimestamp: { type: "boolean", description: "타임스탬프 난수를 파일명에 붙일지 여부 (기본값: false, 기본은 깔끔한 연번)" },
        includeAll: { type: "boolean", description: "상세 편집 화면(/edit/)에서도 현재 메인 이미지 외에 페이지의 다른 이미지까지 모두 다운로드할지 여부 (기본값: false)" },
        skipWatermarkRemoval: { type: "boolean", description: "워터마크 제거 스크립트 실행을 생략할지 여부 (기본값: false)" }
      }
    }
  },
  {
    name: "flow_configure_settings",
    description: "[공통 모드/옵션 전환] Google Flow 하단 설정 팝오버를 열어 모드(image: 이미지/썸네일/자켓, video: 동영상 클립), 모델(Nano Banana 3, Nano Banana 2.1 등), 동영상 방식(frames/ingredients), 화면 비율(16:9/1:1/9:16/4:3/3:4 — 이미지 드롭다운·동영상 라디오 모두 지원), 해상도(이미지: 1K/2K, 동영상: 360p/720p), 사고 수준(low/medium/high), 생성 개수(1~4)를 전환·설정합니다.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["image", "video"], description: "생성 모드 ('image' 또는 'video')" },
        videoSource: { type: "string", enum: ["frames", "ingredients"], description: "동영상 첨부 방식 ('frames': 프레임, 'ingredients': 소재)" },
        aspectRatio: { type: "string", enum: ["16:9", "1:1", "9:16", "4:3", "3:4"], description: "화면 비율 ('16:9': 직사각형 와이드, '1:1': 정사각형 자켓/프로필 등)" },
        resolution: { type: "string", enum: ["1K", "2K", "360p", "720p"], description: "해상도 (이미지 Nano Banana 3: '1K'/'2K', 동영상: '360p'/'720p')" },
        thinkingLevel: { type: "string", enum: ["low", "medium", "high"], description: "Nano Banana 3 사고 수준 ('low': 낮음, 'medium': 보통, 'high': 높음)" },
        count: { type: "number", description: "한 번에 생성할 개수 (1 ~ 4)" },
        model: { type: "string", description: "모델명 부분 일치 (예: 'Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana 2 Lite', 'Veo')" }
      }
    }
  },
  {
    name: "flow_list_layers",
    description: "[레이어 분리 전용] Google Flow 이미지 상세 편집 화면(/edit/)에서 Nano Banana 3가 자동 감지한 레이어(세그먼트: Background, Character, Logo text 등) 목록과 위치·영역 정보를 조회합니다. 프로젝트 그리드 화면이면 지정한 타일(또는 첫 번째 생성 이미지)을 자동으로 열어 세그먼트 분석 완료까지 대기합니다.",
    inputSchema: {
      type: "object",
      properties: {
        tileIndex: { type: "number", description: "프로젝트 그리드 화면일 때 열 이미지 타일 인덱스 (0부터 시작, 생략 시 첫 번째 생성 이미지)" },
        tileQuery: { type: "string", description: "프로젝트 그리드 화면일 때 열 이미지 타일의 aria-label 부분 일치 검색어" },
        waitForSegments: { type: "boolean", description: "세그먼트 분석('세그먼트 찾는 중')이 끝날 때까지 대기할지 여부 (기본값: true)" },
        timeoutMs: { type: "number", description: "세그먼트 감지 최대 대기 시간(ms, 기본값: 25000)" }
      }
    }
  },
  {
    name: "flow_edit_layer",
    description: "[레이어 분리·편집 전용] 상세 편집 화면에서 특정 레이어(세그먼트)를 선택해 추출(extract: 트루 투명 PNG 새 애셋 생성), 배경 삭제(remove_background), 부분 수정(edit), 정밀 HEX 색상 변경(recolor), 삭제 및 배경 인페인팅 복원(delete)을 수행합니다.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["extract", "remove_background", "edit", "recolor", "delete"], description: "수행할 레이어 작업 ('extract': 투명 PNG 레이어 추출 NB3, 'remove_background': 배경 삭제 NB3, 'edit': 프롬프트 부분 수정, 'recolor': HEX 색상 변경, 'delete': 객체 삭제 및 배경 복원). 기본값: 'extract'" },
        layerIndex: { type: "number", description: "flow_list_layers로 조회한 대상 레이어 인덱스 (0부터 시작)" },
        label: { type: "string", description: "대상 레이어 라벨명 (예: 'Character', 'Background', 'Logo text', 'Bird'). layerIndex 미지정 시 사용" },
        occurrence: { type: "number", description: "같은 라벨이 여러 개일 때 몇 번째 항목인지 (1부터 시작, 기본값: 1)" },
        prompt: { type: "string", description: "action='edit'일 때 해당 레이어에 적용할 수정 프롬프트" },
        hexColor: { type: "string", description: "action='recolor'일 때 적용할 16진수 색상 코드 (예: '#FF3366')" },
        applyChanges: { type: "boolean", description: "action='recolor'/'delete' 시 하단 '변경사항 N개 적용' 버튼을 즉시 클릭할지 여부 (기본값: true). 여러 레이어를 한 번에 묶어 적용하려면 마지막 호출만 true로 설정" },
        wait: { type: "boolean", description: "추출/적용이 완료될 때까지 대기할지 여부 (기본값: true)" },
        timeoutMs: { type: "number", description: "완료 최대 대기 시간(ms, 기본값: 90000)" },
        openResult: { type: "boolean", description: "action='extract' 완료 시 스낵바의 '이미지 보기'를 클릭해 추출된 투명 PNG 애셋으로 이동할지 여부 (기본값: true)" },
        download: { type: "boolean", description: "완료 후 추출/수정된 결과 이미지를 로컬 Downloads/GoogleFlow_Downloads에 바로 저장할지 여부 (기본값: false)" },
        filename: { type: "string", description: "download=true일 때 저장할 파일명" },
        prefix: { type: "string", description: "download=true이고 filename 미지정 시 파일명 접두사 (기본값: Flow_Layer)" },
        deleteOriginal: { type: "boolean", description: "워터마크 제거 후 원본 삭제 여부 (기본값: true)" },
        skipWatermarkRemoval: { type: "boolean", description: "워터마크 제거 생략 여부 (기본값: false)" },
        sanitizePolicy: { type: "boolean", description: "action='edit' 프롬프트 정책 오탐 어휘 순화 여부 (기본값: true)" },
        tileIndex: { type: "number", description: "그리드 화면일 때 먼저 열 타일 인덱스" },
        tileQuery: { type: "string", description: "그리드 화면일 때 먼저 열 타일 검색어" }
      }
    }
  },
  {
    name: "flow_separate_layers",
    description: "[일괄 레이어 분리 전용] 하나의 이미지에서 여러 레이어(세그먼트)를 순차적으로 Nano Banana 3 추출(트루 투명 알파 PNG)하여 로컬 폴더에 레이어별 파일 번들로 일괄 저장합니다.",
    inputSchema: {
      type: "object",
      properties: {
        tileIndex: { type: "number", description: "그리드 화면일 때 열 이미지 타일 인덱스" },
        tileQuery: { type: "string", description: "그리드 화면일 때 열 이미지 타일 검색어" },
        layerIndices: { type: "array", items: { type: "number" }, description: "추출할 레이어 인덱스 목록 (지정 시 labels/excludeBackground보다 우선)" },
        labels: { type: "array", items: { type: "string" }, description: "추출할 레이어 라벨 필터 목록 (예: ['Character', 'Logo text'])" },
        excludeBackground: { type: "boolean", description: "layerIndices/labels 미지정 시 Background 레이어를 제외할지 여부 (기본값: true)" },
        maxLayers: { type: "number", description: "한 번에 추출할 최대 레이어 수 (1~12, 기본값: 6)" },
        prefix: { type: "string", description: "저장 파일명 접두사 (기본값: Flow_Layer -> Flow_Layer_01_Character.png)" },
        destinationFolder: { type: "string", description: "지정 시 추출된 투명 PNG들을 해당 폴더로 함께 복사" },
        deleteOriginal: { type: "boolean", description: "워터마크 제거 후 원본 삭제 여부 (기본값: true)" },
        skipWatermarkRemoval: { type: "boolean", description: "워터마크 제거 생략 여부 (기본값: false)" },
        timeoutPerLayerMs: { type: "number", description: "레이어당 추출 최대 대기 시간(ms, 기본값: 90000)" }
      }
    }
  },
  {
    name: "flow_move_layer",
    description: "[세그먼트 좌표 이동·크기조절·회전 전용] Nano Banana 3가 분리한 세그먼트(레이어)를 지정한 좌표(원본 이미지 픽셀 targetX/targetY, 0~1 정규화 비율 targetXRatio/targetYRatio, 또는 상대 이동 dx/dy/dxRatio/dyRatio)로 드래그 이동하고 선택적으로 크기(scale)·회전(rotateDeg) 후 '변경사항 적용'으로 자연스럽게 합성(빈 자리 배경 자동 복원)합니다. moves 배열로 여러 레이어를 한 번에 재배치할 수 있습니다.",
    inputSchema: {
      type: "object",
      properties: {
        layerIndex: { type: "number", description: "flow_list_layers로 조회한 대상 레이어 인덱스 (0부터 시작)" },
        label: { type: "string", description: "대상 레이어 라벨명 (예: 'Character', 'Bird', 'Logo text'). layerIndex 미지정 시 사용" },
        occurrence: { type: "number", description: "같은 라벨이 여러 개일 때 몇 번째 항목인지 (1부터 시작, 기본값: 1)" },
        targetX: { type: "number", description: "이동할 목표 X 좌표 (원본 이미지 픽셀 기준, 예: 320)" },
        targetY: { type: "number", description: "이동할 목표 Y 좌표 (원본 이미지 픽셀 기준, 예: 380)" },
        targetXRatio: { type: "number", description: "이동할 목표 X 위치 비율 (0.0=왼쪽 끝 ~ 1.0=오른쪽 끝, 예: 0.25)" },
        targetYRatio: { type: "number", description: "이동할 목표 Y 위치 비율 (0.0=위쪽 끝 ~ 1.0=아래쪽 끝, 예: 0.5)" },
        dx: { type: "number", description: "현재 위치 기준 X 상대 이동량 (원본 이미지 픽셀, 음수=왼쪽/양수=오른쪽)" },
        dy: { type: "number", description: "현재 위치 기준 Y 상대 이동량 (원본 이미지 픽셀, 음수=위/양수=아래)" },
        dxRatio: { type: "number", description: "현재 위치 기준 X 상대 이동 비율 (-1.0 ~ 1.0)" },
        dyRatio: { type: "number", description: "현재 위치 기준 Y 상대 이동 비율 (-1.0 ~ 1.0)" },
        anchor: { type: "string", enum: ["center", "top_left"], description: "targetX/targetY 및 Ratio의 기준점 ('center': 세그먼트 중심(기본값), 'top_left': 좌상단 모서리)" },
        scale: { type: "number", description: "선택적 크기 배율 (0.2 ~ 3.0, 예: 0.8=축소, 1.25=확대)" },
        rotateDeg: { type: "number", description: "선택적 회전 각도 (도 단위, 양수=시계방향, 음수=반시계방향)" },
        moves: {
          type: "array",
          description: "여러 세그먼트를 한 번에 각각 지정한 좌표로 이동시킨 뒤 '변경사항 N개 적용'으로 일괄 반영할 때 사용하는 배열",
          items: {
            type: "object",
            properties: {
              layerIndex: { type: "number" },
              label: { type: "string" },
              occurrence: { type: "number" },
              targetX: { type: "number" },
              targetY: { type: "number" },
              targetXRatio: { type: "number" },
              targetYRatio: { type: "number" },
              dx: { type: "number" },
              dy: { type: "number" },
              dxRatio: { type: "number" },
              dyRatio: { type: "number" },
              anchor: { type: "string", enum: ["center", "top_left"] },
              scale: { type: "number" },
              rotateDeg: { type: "number" }
            }
          }
        },
        applyChanges: { type: "boolean", description: "이동 완료 후 하단 '변경사항 N개 적용' 버튼을 클릭해 실제 합성할지 여부 (기본값: true)" },
        wait: { type: "boolean", description: "적용(생성)이 완료될 때까지 대기할지 여부 (기본값: true)" },
        timeoutMs: { type: "number", description: "완료 최대 대기 시간(ms, 기본값: 90000)" },
        download: { type: "boolean", description: "완료 후 결과 이미지를 로컬 Downloads/GoogleFlow_Downloads에 바로 저장할지 여부 (기본값: false)" },
        filename: { type: "string", description: "download=true일 때 저장할 파일명" },
        prefix: { type: "string", description: "download=true이고 filename 미지정 시 파일명 접두사 (기본값: Flow_Moved)" },
        deleteOriginal: { type: "boolean", description: "워터마크 제거 후 원본 삭제 여부 (기본값: true)" },
        skipWatermarkRemoval: { type: "boolean", description: "워터마크 제거 생략 여부 (기본값: false)" },
        tileIndex: { type: "number", description: "그리드 화면일 때 먼저 열 타일 인덱스" },
        tileQuery: { type: "string", description: "그리드 화면일 때 먼저 열 타일 검색어" }
      }
    }
  },
  {
    name: "flow_generate_video",
    description: "[영상/모션 클립 전용] 이미지-투-비디오·애니메이션 영상 클립 생성 전용 도구입니다. 로컬 이미지 업로드(선택) + 소재 칩 첨부 + 동영상 모드(mode: 'video', 기본 x4, 16:9, 720p, 소재 방식) + 자연스러운 원화 보존 모션 + 한국어 대사 확률(기본 80%) 프롬프트 조립 및 생성을 실행합니다. ※ 유튜브 썸네일·리듬게임 자켓·타이포그래피 정지 이미지 생성에는 사용하지 말고 flow_generate_typography를 사용하세요.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "영상 움직임·연출·배경 프롬프트 (영문 권장, 한국어 가능)" },
        files: { type: "array", items: { type: "string" }, description: "업로드 후 바로 첨부할 로컬 이미지 파일 절대 경로 목록" },
        referenceAssets: { type: "array", items: { type: "string" }, description: "이미 업로드된 소재 이름(부분 일치) 목록" },
        count: { type: "number", description: "생성할 영상 개수 (1~4, 기본값: 4)" },
        aspectRatio: { type: "string", enum: ["16:9", "9:16"], description: "화면 비율 (기본값: '16:9')" },
        resolution: { type: "string", enum: ["360p", "720p"], description: "해상도 (기본값: '720p')" },
        videoSource: { type: "string", enum: ["frames", "ingredients"], description: "동영상 첨부 방식 (기본값: 'ingredients' = 소재)" },
        model: { type: "string", description: "모델명 (생략 시 현재 선택 모델 유지)" },
        koreanDialogue: { type: "string", description: "직접 지정할 한국어 대사 (생략 시 확률 당첨 시 기본 풀에서 자동 선택)" },
        koreanDialogueChance: { type: "number", description: "한국어 대사를 포함할 확률 (0.0 ~ 1.0, 기본값: 0.8 = 80%)" },
        forceDialogue: { type: "boolean", description: "확률 대신 대사 포함 여부를 강제 지정할 때 사용" },
        motionStyle: { type: "string", enum: ["natural", "dynamic"], description: "움직임 스타일 ('natural': 원화 보존·미세 자연 모션·안정 카메라(기본값), 'dynamic': 역동적 모션)" },
        ambientAudio: { type: "string", description: "배경 효과음/음향 묘사" },
        neutralNames: { type: "boolean", description: "업로드 시 중립 ASCII 파일명 사용 여부 (기본값: true)" },
        stripMetadata: { type: "boolean", description: "PNG 메타데이터 제거 여부 (기본값: true)" },
        sanitizePolicy: { type: "boolean", description: "정책 오탐 어휘 순화 여부 (기본값: true)" },
        submit: { type: "boolean", description: "생성 시작 버튼 자동 클릭 여부 (기본값: true)" }
      },
      required: ["prompt"]
    }
  },
  {
    name: "flow_download_videos",
    description: "[영상/모션 클립 전용] Google Flow 현재 작업 화면의 생성된 동영상(<video>)들을 Downloads/GoogleFlow_Downloads 폴더에 .mp4 파일로 다운로드합니다. ※ 정지 이미지(.png) 다운로드는 flow_download_images를 사용하세요.",
    inputSchema: {
      type: "object",
      properties: {
        filename: { type: "string", description: "단일 동영상 저장 파일명" },
        filenames: { type: "array", items: { type: "string" }, description: "복수 동영상 저장 파일명 목록" },
        prefix: { type: "string", description: "파일명 접두사 (기본값: Flow_Video)" },
        limit: { type: "number", description: "다운로드할 최대 동영상 수 (기본값: 20)" },
        useTimestamp: { type: "boolean", description: "타임스탬프 포함 여부 (기본값: false)" }
      }
    }
  }
];

// Stdio JSON-RPC 핸들러
let buffer = "";

process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop(); // 마지막 불완전 라인 유지

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const req = JSON.parse(trimmed);
      handleRpc(req);
    } catch (e) {
      // JSON 파싱 에러 무시
    }
  }
});

async function handleRpc(req) {
  const { id, method, params } = req;
  if (!method) return;

  if (method === "initialize") {
    sendResponse(id, {
      protocolVersion: "2024-11-05",
      capabilities: {
        tools: {}
      },
      serverInfo: {
        name: "google-flow-custom",
        version: "1.3.1"
      }
    });
    return;
  }

  if (method === "notifications/initialized") {
    return;
  }

  if (method === "tools/list") {
    sendResponse(id, { tools: TOOLS });
    return;
  }

  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    try {
      let res;
      switch (name) {
        case "flow_launch": res = await handleFlowLaunch(args); break;
        case "flow_status": res = await handleFlowStatus(args); break;
        case "flow_navigate": res = await handleFlowNavigate(args); break;
        case "flow_eval": res = await handleFlowEval(args); break;
        case "flow_click": res = await handleFlowClick(args); break;
        case "flow_type": res = await handleFlowType(args); break;
        case "flow_upload_media": res = await handleFlowUploadMedia(args); break;
        case "flow_generate_typography": res = await handleFlowGenerateTypography(args); break;
        case "flow_generate_image": res = await handleFlowGenerateImage(args); break;
        case "flow_screenshot": res = await handleFlowScreenshot(args); break;
        case "flow_get_downloads": res = await handleFlowGetDownloads(args); break;
        case "flow_remove_watermarks": res = await handleFlowRemoveWatermarks(args); break;
        case "flow_download_images": res = await handleFlowDownloadImages(args); break;
        case "flow_configure_settings": res = await handleFlowConfigureSettings(args); break;
        case "flow_list_layers": res = await handleFlowListLayers(args); break;
        case "flow_edit_layer": res = await handleFlowEditLayer(args); break;
        case "flow_separate_layers": res = await handleFlowSeparateLayers(args); break;
        case "flow_move_layer": res = await handleFlowMoveLayer(args); break;
        case "flow_generate_video": res = await handleFlowGenerateVideo(args); break;
        case "flow_download_videos": res = await handleFlowDownloadVideos(args); break;
        default:
          throw new Error(`알 수 없는 도구: ${name}`);
      }
      sendResponse(id, res);
    } catch (err) {
      sendResponse(id, {
        content: [{ type: "text", text: `오류 발생: ${err.message}` }],
        isError: true
      });
    }
    return;
  }

  // 지원하지 않는 메소드
  if (id !== undefined) {
    sendResponse(id, { error: { code: -32601, message: "Method not found" } });
  }
}

function sendResponse(id, resultOrObj) {
  if (id === undefined) return;
  const payload = resultOrObj.error
    ? { jsonrpc: "2.0", id, error: resultOrObj.error }
    : { jsonrpc: "2.0", id, result: resultOrObj };
  process.stdout.write(JSON.stringify(payload) + "\n");
}
