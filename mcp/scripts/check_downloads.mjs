import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  copyNewFile,
  nextNumberedName,
  saveDownload,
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

  // 1-1. 도구가 지은 이름은 예전 결과를 덮어쓰지 않는다(여러 세션이 같은 순간 써도 모두 남는다)
  assert.equal(await saveDownload(dir, "Flow_Layer_01_사람.png", "처음"), "Flow_Layer_01_사람.png");
  assert.equal(await saveDownload(dir, "Flow_Layer_01_사람.png", "다시"), "Flow_Layer_01_사람_02.png");
  assert.equal(readFileSync(join(dir, "Flow_Layer_01_사람.png"), "utf8"), "처음");
  const names = await Promise.all(Array.from({ length: 20 }, (_, i) => saveDownload(dir, "겹침.png", `내용${i}`)));
  assert.equal(new Set(names).size, 20);
  names.forEach((n, i) => assert.equal(readFileSync(join(dir, n), "utf8"), `내용${i}`));

  // 직접 정한 이름은 덮어쓰지만, 한 번에 받는 파일끼리는 겹치지 않는다
  assert.equal(await saveDownload(dir, "cover.png", "1", true), "cover.png");
  assert.equal(await saveDownload(dir, "cover.png", "2", true), "cover.png");
  assert.equal(await saveDownload(dir, "Cover.png", "3", true, ["cover.png"]), "Cover_02.png");
  assert.equal(readFileSync(join(dir, "cover.png"), "utf8"), "2");

  // 1-2. 폴더로 복사할 때도 마찬가지고, 내용까지 같으면 사본을 늘리지 않는다
  const project = join(dir, "작업 폴더");
  mkdirSync(project);
  writeFileSync(join(project, "Flow_Image_01.png"), "앞 묶음");
  assert.equal(copyNewFile(join(dir, "Flow_Image_01.png"), project), join(project, "Flow_Image_01_02.png"));
  assert.equal(copyNewFile(join(dir, "cover.png"), project), join(project, "cover.png"));
  assert.equal(copyNewFile(join(dir, "cover.png"), project), join(project, "cover.png"));
  assert.equal(readFileSync(join(project, "Flow_Image_01.png"), "utf8"), "앞 묶음");
  assert.equal(readdirSync(project).length, 3);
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
