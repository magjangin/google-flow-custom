import { spawn } from "node:child_process";
import { constants, copyFileSync, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

export const DEFAULT_PORT = 9334;
// 저장소 위치를 하드코딩하지 않고 이 파일 위치(mcp/)에서 계산한다.
// (예전 하드코딩 경로 "...\\bin\Debug\\..."는 JS에서 "\D"가 "D"로 풀려 Debug 빌드를 영영 못 찾았다)
export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEFAULT_EXE_PATHS = [
  join(REPO_ROOT, "publish", "win-x64", "google flow custom.exe"),
  join(REPO_ROOT, "google flow custom", "bin", "Release", "net10.0", "google flow custom.exe"),
  join(REPO_ROOT, "google flow custom", "bin", "Debug", "net10.0", "google flow custom.exe")
];
export const DOWNLOADS_DIR = join(homedir(), "Downloads", "GoogleFlow_Downloads");
export const WATERMARK_SCRIPT_PATH = join(REPO_ROOT, "google flow custom", "Scripts", "remove_watermark.py");

export function isValidPort(port) {
  const n = Number(port);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

function isPrivateOrReservedIpv4(a, b, c = 0) {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isBlockedIpv6(host) {
  const raw = host.toLowerCase().split("%")[0];
  if (raw === "::" || raw === "::1") return true;
  if (/^(fc|fd)[0-9a-f]{2}:/.test(raw) || /^fe[89ab][0-9a-f]:/.test(raw) || /^ff[0-9a-f]{2}:/.test(raw)) return true;
  const v4Dotted = raw.match(/^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4Dotted) {
    return isPrivateOrReservedIpv4(Number(v4Dotted[1]), Number(v4Dotted[2]), Number(v4Dotted[3]));
  }
  const v4Hex = raw.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (v4Hex) {
    const hi = parseInt(v4Hex[1], 16);
    const lo = parseInt(v4Hex[2], 16);
    return isPrivateOrReservedIpv4((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff);
  }
  return false;
}

/**
 * Node fetch로 외부 미디어(영상 등)를 받기 전에 SSRF/자격증명/비HTTP 스킴을 차단한다.
 * DNS 끝 점(.) 우회, 사설/루프백/링크로컬/멀티캐스트 IPv4·IPv6 및 IPv4-mapped IPv6를 검사한다.
 */
export function isSafeExternalMediaUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl ?? ""));
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  if (parsed.username || parsed.password) return false;
  const rawHost = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!rawHost) return false;
  if (
    rawHost === "localhost" ||
    rawHost.endsWith(".localhost") ||
    rawHost.endsWith(".local") ||
    rawHost.endsWith(".internal") ||
    rawHost === "metadata.google.internal"
  ) return false;
  const bare = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
  if (bare.includes(":")) {
    return !isBlockedIpv6(bare);
  }
  const v4 = bare.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const octets = v4.slice(1).map(Number);
    if (octets.some(o => o < 0 || o > 255)) return false;
    return !isPrivateOrReservedIpv4(octets[0], octets[1], octets[2]);
  }
  return true;
}

/**
 * remove_watermark.py 실행. targetPath는 파일 경로, 폴더 경로, 또는 파일 경로 배열(한 번의 python 실행으로 일괄 처리).
 * python + OpenCV 기동이 1초 가까이 걸리므로 여러 장은 배열로 넘겨 프로세스를 한 번만 띄운다.
 */
export function runWatermarkRemover(targetPath, isDir = false, deleteOriginal = true, outputPath = null) {
  if (Array.isArray(targetPath) && targetPath.length === 0) {
    return Promise.resolve({ processed_count: 0, results: [] });
  }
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
      if (process.platform === "win32" && py.pid) {
        try {
          const killer = spawn("taskkill", ["/PID", String(py.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
          killer.on("error", () => { try { py.kill(); } catch {} });
          killer.unref();
        } catch {
          try { py.kill(); } catch {}
        }
      } else {
        try { py.kill(); } catch {}
      }
      py.stdout?.destroy();
      py.stderr?.destroy();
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
let connectingWsPromise = null;
let activePort = DEFAULT_PORT;
let nextReqId = 1;
export const uploadedAssetAliases = new Map();

export async function getPages(port = DEFAULT_PORT) {
  if (!isValidPort(port)) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${Number(port)}/json`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    return await res.json();
  } catch {
    return null;
  }
}

export async function ensureAppRunning(port = DEFAULT_PORT) {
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

export async function getActiveWs(port = activePort) {
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    return activeWs;
  }
  if (connectingWsPromise) {
    return connectingWsPromise;
  }

  connectingWsPromise = (async () => {
    const pages = await getPages(port);
    if (!pages || pages.length === 0) {
      throw new Error("실행 중인 Flow 페이지를 찾을 수 없습니다. flow_launch를 먼저 호출해주세요.");
    }

    // flow.google.com 페이지 우선, 없으면 첫 번째 page 타입
    let target = pages.find(p => p.url && p.url.includes("flow.google.com") && p.webSocketDebuggerUrl);
    if (!target) {
      target = pages.find(p => p.type === "page" && p.webSocketDebuggerUrl);
    }
    if (!target) target = pages.find(p => p.webSocketDebuggerUrl);
    if (!target?.webSocketDebuggerUrl) {
      throw new Error("유효한 CDP WebSocket 주소를 찾을 수 없습니다. flow_launch를 다시 호출해 주세요.");
    }

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error("CDP WebSocket 연결 시간 초과"));
      }, 5000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => {
        clearTimeout(timer);
        if (activeWs === ws) activeWs = null;
        try { ws.close(); } catch {}
        reject(new Error("CDP WebSocket 연결 실패"));
      };
    });
    // 앱을 껐다 켜면 예전 소켓이 닫힌다. 닫힌 소켓을 붙잡고 있지 않도록 비운다.
    ws.onclose = () => { if (activeWs === ws) activeWs = null; };

    activeWs = ws;
    return ws;
  })();

  try {
    return await connectingWsPromise;
  } finally {
    connectingWsPromise = null;
  }
}

/** timeoutMs: 페이지 안에서 오래 도는 스크립트(썸네일 순회, 대용량 이미지 추출)는 넉넉히 넘긴다. */
export function sendCdp(ws, method, params = {}, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      reject(new Error(`CDP 연결이 열려 있지 않습니다 (${method})`));
      return;
    }
    const id = nextReqId++;
    const cleanup = () => {
      clearTimeout(timer);
      ws.removeEventListener("message", handler);
      ws.removeEventListener("close", onClose);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`CDP 요청 시간 초과: ${method} (${Math.round(timeoutMs / 1000)}초)`));
    }, timeoutMs);
    const onClose = () => {
      cleanup();
      reject(new Error(`CDP 연결이 닫혔습니다 (${method})`));
    };

    const handler = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.id === id) {
          cleanup();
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
    ws.addEventListener("close", onClose);
    try {
      ws.send(JSON.stringify({ id, method, params }));
    } catch (err) {
      cleanup();
      reject(new Error(`CDP 전송 실패 (${method}): ${err.message}`));
    }
  });
}

/**
 * Google Flow 페이지 텍스트/스낵바에서 레이어 분리·추출·세그먼트 분석 진행 상태를 판별한다.
 */
export function detectLayerTaskState(bodyText = "", snackbarText = "") {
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

export function listFiles(dir) {
  const results = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isFile()) continue;
    const fullPath = join(dir, e.name);
    try {
      const stat = statSync(fullPath);
      results.push({ name: e.name, path: fullPath, mtime: stat.mtimeMs, size: stat.size });
    } catch {
      // 조회 직후 삭제되었거나 접근 불가한 파일은 건너뛴다
    }
  }
  return results.sort((a, b) => b.mtime - a.mtime);
}

/** 자동 연번 이름(prefix_01.ext)이 이미 있으면 다음 번호로 넘긴다. 이전에 받은 파일을 덮어쓰지 않기 위해서다. */
export function nextNumberedName(dir, prefix, start, ext) {
  let n = start;
  let name;
  do {
    name = safeFileName(`${prefix}_${String(n++).padStart(2, "0")}${ext}`);
  } while (existsSync(join(dir, name)));
  return name;
}

/** 같은 이름이 있으면 뒤에 번호를 붙인다(cover.png → cover_02.png). */
export function freeName(dir, name) {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let out = name;
  for (let n = 2; existsSync(join(dir, out)); n++) out = `${stem}_${String(n).padStart(2, "0")}${ext}`;
  return out;
}

/**
 * 받은 파일을 저장하고 실제로 쓴 이름을 돌려준다. 도구가 지은 이름은 예전 결과를 덮어쓰지 않게 빈 이름에만 쓴다.
 * 에이전트가 직접 정한 이름(chosen)은 그 이름으로 덮어쓰되, 한 번에 받는 파일끼리(saved) 겹치면 번호를 붙인다.
 */
export async function saveDownload(dir, name, data, chosen = false, saved = []) {
  if (chosen && !saved.some(s => s.toLowerCase() === name.toLowerCase())) {
    await writeFile(join(dir, name), data);
    return name;
  }
  for (;;) {
    const free = freeName(dir, name);
    try {
      await writeFile(join(dir, free), data, { flag: "wx" });
      return free;
    } catch (err) {
      if (err.code !== "EEXIST") throw err; // 다른 세션이 방금 같은 이름을 썼으면 다음 번호로
    }
  }
}

/** 폴더로 복사하되 다른 내용의 같은 이름은 덮어쓰지 않는다. 내용까지 같으면 그대로 둔다. */
export function copyNewFile(src, dir) {
  const name = basename(src);
  const same = join(dir, name);
  if (existsSync(same) && statSync(same).size === statSync(src).size && readFileSync(same).equals(readFileSync(src))) return same;
  const dest = join(dir, freeName(dir, name));
  copyFileSync(src, dest, constants.COPYFILE_EXCL);
  return dest;
}

/** 에이전트가 준 파일명에서 경로 조각·금지 문자·Windows 예약 장치명을 정리해 다운로드 폴더 밖으로 나가지 못하게 한다 */
export function safeFileName(name) {
  const raw = String(name ?? "").normalize("NFC").split(/[\\/]+/).filter(Boolean).pop() ?? "";
  let cleaned = raw.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "");
  if (!cleaned || cleaned === "." || cleaned === "..") return "file";
  const dotIdx = cleaned.indexOf(".");
  const stem = (dotIdx >= 0 ? cleaned.slice(0, dotIdx) : cleaned).replace(/[. ]+$/, "");
  if (/^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9]|LPT[1-9])$/i.test(stem)) {
    cleaned = `_${cleaned}`;
  }
  return cleaned;
}
