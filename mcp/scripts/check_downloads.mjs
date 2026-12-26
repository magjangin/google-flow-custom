import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  nextNumberedName,
  safeFileName,
  sendCdp,
  isValidPort,
  isSafeExternalMediaUrl,
  runWatermarkRemover
} from "../lib/cdp.mjs";

// 1. 자동 연번 이름은 이전에 받은 파일을 덮어쓰지 않는다
const dir = mkdtempSync(join(tmpdir(), "flow-dl-"));
try {
  assert.equal(nextNumberedName(dir, "Flow_Image", 1, ".png"), "Flow_Image_01.png");
  writeFileSync(join(dir, "Flow_Image_01.png"), "a");
  writeFileSync(join(dir, "Flow_Image_02.png"), "b");
  assert.equal(nextNumberedName(dir, "Flow_Image", 1, ".png"), "Flow_Image_03.png");
  assert.equal(nextNumberedName(dir, "..\\밖", 1, ".png"), "밖_01.png", "경로 조각은 떼어 낸다");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// 2. safeFileName은 Windows 예약 장치명과 끝 점·공백을 방어한다
assert.equal(safeFileName("CON.png"), "_CON.png");
assert.equal(safeFileName("nul"), "_nul");
assert.equal(safeFileName("CONIN$.png"), "_CONIN$.png");
assert.equal(safeFileName("CONOUT$"), "_CONOUT$");
assert.equal(safeFileName("COM1 .mp4"), "_COM1 .mp4");
assert.equal(safeFileName("foo.."), "foo");
assert.equal(safeFileName(".."), "file");

// 3. 포트 및 외부 미디어 URL SSRF 방어 검증
assert.equal(isValidPort(9334), true);
assert.equal(isValidPort(0), false);
assert.equal(isValidPort(65536), false);
assert.equal(isValidPort(1.5), false);
assert.equal(isValidPort(NaN), false);
assert.equal(isValidPort(Infinity), false);

assert.equal(isSafeExternalMediaUrl("https://flow.google.com/video.mp4"), true);
assert.equal(isSafeExternalMediaUrl("https://storage.googleapis.com/bucket/a.mp4"), true);
assert.equal(isSafeExternalMediaUrl("file:///C:/Windows/win.ini"), false);
assert.equal(isSafeExternalMediaUrl("javascript:alert(1)"), false);
assert.equal(isSafeExternalMediaUrl("https://user:pass@example.com/a.mp4"), false);
assert.equal(isSafeExternalMediaUrl("http://localhost/a.mp4"), false);
assert.equal(isSafeExternalMediaUrl("http://localhost./a.mp4"), false);
assert.equal(isSafeExternalMediaUrl("http://127.0.0.1/a.mp4"), false);
assert.equal(isSafeExternalMediaUrl("http://169.254.169.254/latest/meta-data"), false);
assert.equal(isSafeExternalMediaUrl("http://10.0.0.1/a.mp4"), false);
assert.equal(isSafeExternalMediaUrl("http://172.16.0.1/a.mp4"), false);
assert.equal(isSafeExternalMediaUrl("http://192.168.1.1/a.mp4"), false);
assert.equal(isSafeExternalMediaUrl("http://100.64.0.1/a.mp4"), false);
assert.equal(isSafeExternalMediaUrl("http://[::1]/a.mp4"), false);
assert.equal(isSafeExternalMediaUrl("http://[::ffff:127.0.0.1]/a.mp4"), false);
assert.equal(isSafeExternalMediaUrl("http://[::ffff:7f00:1]/a.mp4"), false);
assert.equal(isSafeExternalMediaUrl("http://[fc00::1]/a.mp4"), false);
assert.equal(isSafeExternalMediaUrl("http://[fe80::1]/a.mp4"), false);

// 4. sendCdp 제한 시간 및 소켓 종료 즉시 거부
globalThis.WebSocket ??= { OPEN: 1 };
const silent = { readyState: WebSocket.OPEN, addEventListener() {}, removeEventListener() {}, send() {} };
const started = Date.now();
await assert.rejects(sendCdp(silent, "Runtime.evaluate", {}, 150), /시간 초과: Runtime\.evaluate/);
assert.ok(Date.now() - started < 5000);

const closingListeners = new Map();
const closing = {
  readyState: WebSocket.OPEN,
  addEventListener(type, fn) { closingListeners.set(type, fn); },
  removeEventListener(type) { closingListeners.delete(type); },
  send() { queueMicrotask(() => closingListeners.get("close")?.()); }
};
const closeStart = Date.now();
await assert.rejects(sendCdp(closing, "Runtime.evaluate", {}, 5000), /연결이 닫혔습니다/);
assert.ok(Date.now() - closeStart < 1000);
assert.equal(closingListeners.size, 0, "close/message 리스너가 모두 해제되어야 함");

// 5. 빈 파일 배열은 Python을 띄우지 않고 즉시 반환
const emptyRes = await runWatermarkRemover([]);
assert.deepEqual(emptyRes, { processed_count: 0, results: [] });

console.log("[check_downloads] ALL PASSED");
