import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nextNumberedName, safeFileName, sendCdp } from "../lib/cdp.mjs";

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
assert.equal(safeFileName("COM1 .mp4"), "_COM1 .mp4");
assert.equal(safeFileName("foo.."), "foo");
assert.equal(safeFileName(".."), "file");

// 3. sendCdp 제한 시간은 부르는 쪽에서 늘릴 수 있다
globalThis.WebSocket ??= { OPEN: 1 };
const silent = { readyState: WebSocket.OPEN, addEventListener() {}, removeEventListener() {}, send() {} };
const started = Date.now();
await assert.rejects(sendCdp(silent, "Runtime.evaluate", {}, 150), /시간 초과: Runtime\.evaluate/);
assert.ok(Date.now() - started < 5000);

console.log("[check_downloads] ALL PASSED");
