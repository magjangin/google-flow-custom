// 사용: node mcp/scripts/check_layer_separation.mjs
// Nano Banana 3 레이어 분리(세그먼트 감지·선택·HEX 정규화·일괄 분리 계획·상태 감지·MCP 스키마 등록) 검증.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = [
  readFileSync(join(here, "..", "index.mjs"), "utf8"),
  readFileSync(join(here, "..", "lib", "cdp.mjs"), "utf8"),
  readFileSync(join(here, "..", "tools", "schemas.mjs"), "utf8"),
  readFileSync(join(here, "..", "tools", "layers_core.mjs"), "utf8"),
  readFileSync(join(here, "..", "tools", "layers_edit.mjs"), "utf8"),
  readFileSync(join(here, "..", "tools", "layers_transform.mjs"), "utf8"),
  readFileSync(join(here, "..", "tools", "settings.mjs"), "utf8"),
  readFileSync(join(here, "..", "tools", "downloads.mjs"), "utf8")
].join("\n");

function extractFn(name) {
  const sig = `function ${name}`;
  const start = src.indexOf(sig);
  if (start < 0) throw new Error(`${name} 함수를 찾지 못했습니다.`);
  const asyncStart = src.lastIndexOf("async ", start);
  const fnStart = (asyncStart >= 0 && start - asyncStart === 6) ? asyncStart : start;
  let depth = 0;
  let i = src.indexOf("{", src.indexOf(")", start));
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) break;
  }
  return src.slice(fnStart, i + 1);
}

// 1) detectLayerTaskState 검증
const detectLayerTaskState = new Function(`${extractFn("detectLayerTaskState")}; return detectLayerTaskState;`)();
assert.deepEqual(detectLayerTaskState("", "추출 중…\n닫기"), {
  isFindingSegments: false,
  isExtracting: true,
  isExtractedDone: false
});
assert.deepEqual(detectLayerTaskState("세그먼트 찾는 중", ""), {
  isFindingSegments: true,
  isExtracting: false,
  isExtractedDone: false
});
assert.deepEqual(detectLayerTaskState("", "check_circle\nCharacter 추출됨\n이미지 보기\n닫기"), {
  isFindingSegments: false,
  isExtracting: false,
  isExtractedDone: true
});
assert.deepEqual(detectLayerTaskState("일반 페이지 텍스트", ""), {
  isFindingSegments: false,
  isExtracting: false,
  isExtractedDone: false
});

// 2) normalizeHexColor 검증
const normalizeHexColor = new Function(`${extractFn("normalizeHexColor")}; return normalizeHexColor;`)();
assert.equal(normalizeHexColor("#10b981"), "#10B981");
assert.equal(normalizeHexColor("ff3366"), "#FF3366");
assert.equal(normalizeHexColor("#f36"), "#FF3366");
assert.equal(normalizeHexColor("0af"), "#00AAFF");
assert.throws(() => normalizeHexColor(""), /hexColor/);
assert.throws(() => normalizeHexColor("#GGGGGG"), /유효하지 않은/);
assert.throws(() => normalizeHexColor("#12345"), /유효하지 않은/);

// 3) selectTargetLayer 검증
const selectTargetLayer = new Function(`${extractFn("selectTargetLayer")}; return selectTargetLayer;`)();
const sampleLayers = [
  { index: 0, label: "Background", occurrence: 1 },
  { index: 1, label: "Background", occurrence: 2 },
  { index: 2, label: "Character", occurrence: 1 },
  { index: 3, label: "Character", occurrence: 2 },
  { index: 4, label: "Logo text", occurrence: 1 },
  { index: 5, label: "Bird", occurrence: 1 }
];

assert.equal(selectTargetLayer(sampleLayers, { layerIndex: 3 }).index, 3);
assert.equal(selectTargetLayer(sampleLayers, { label: "character" }).index, 2);
assert.equal(selectTargetLayer(sampleLayers, { label: "Character", occurrence: 2 }).index, 3);
assert.equal(selectTargetLayer(sampleLayers, { label: "logo" }).index, 4);
assert.throws(() => selectTargetLayer(sampleLayers, { layerIndex: 99 }), /유효하지 않은 layerIndex/);
assert.throws(() => selectTargetLayer(sampleLayers, { label: "Car" }), /일치하는 레이어/);
assert.throws(() => selectTargetLayer([], { label: "Character" }), /감지된 레이어/);

// 4) planLayerSeparation 검증
const planLayerSeparation = new Function(`${extractFn("planLayerSeparation")}; return planLayerSeparation;`)();
const defaultPlan = planLayerSeparation(sampleLayers);
assert.deepEqual(defaultPlan.map(l => l.index), [2, 3, 4, 5], "기본값은 Background 제외");

const includeBgPlan = planLayerSeparation(sampleLayers, { excludeBackground: false, maxLayers: 3 });
assert.deepEqual(includeBgPlan.map(l => l.index), [0, 1, 2], "maxLayers 상한 적용");

const byIndices = planLayerSeparation(sampleLayers, { layerIndices: [4, 2, 4] });
assert.deepEqual(byIndices.map(l => l.index), [4, 2], "중복 인덱스 제거 및 순서 유지");

const byLabels = planLayerSeparation(sampleLayers, { labels: ["Logo", "Bird"] });
assert.deepEqual(byLabels.map(l => l.index), [4, 5], "라벨 필터링");

// 5) computeSegmentDragDelta / computeCornerScaleDrag / computeRotateDrag 검증
const computeSegmentDragDelta = new Function(`${extractFn("computeSegmentDragDelta")}; return computeSegmentDragDelta;`)();
const computeCornerScaleDrag = new Function(`${extractFn("computeCornerScaleDrag")}; return computeCornerScaleDrag;`)();
const computeRotateDrag = new Function(`${extractFn("computeRotateDrag")}; return computeRotateDrag;`)();

const boundsRect = { left: 100, top: 200, width: 1000, height: 500 };
const tboxRect = { left: 600, top: 300, width: 200, height: 200 }; // 현재 중심: (700, 400) -> 비율 (0.6, 0.4)
const naturalSize = { width: 2000, height: 1000 }; // scaleX=0.5, scaleY=0.5

// 비율 목표 이동 (0.25, 0.5) -> 화면 목표 중심 (350, 450) -> dx=-350, dy=+50
const ratioMove = computeSegmentDragDelta({ boundsRect, tboxRect, naturalSize, targetXRatio: 0.25, targetYRatio: 0.5 });
assert.equal(ratioMove.screenDx, -350);
assert.equal(ratioMove.screenDy, 50);
assert.equal(ratioMove.targetNaturalCenterX, 500);
assert.equal(ratioMove.targetNaturalCenterY, 500);

// 원본 픽셀 목표 이동 (400, 200) -> 화면 목표 중심 (100+200=300, 200+100=300) -> dx=-400, dy=-100
const pxMove = computeSegmentDragDelta({ boundsRect, tboxRect, naturalSize, targetX: 400, targetY: 200 });
assert.equal(pxMove.screenDx, -400);
assert.equal(pxMove.screenDy, -100);
assert.equal(pxMove.targetNaturalCenterX, 400);
assert.equal(pxMove.targetNaturalCenterY, 200);

// 상대 오프셋 이동 (dx=-200px, dy=+100px 원본 기준 -> 화면 -100, +50)
const relMove = computeSegmentDragDelta({ boundsRect, tboxRect, naturalSize, dx: -200, dy: 100 });
assert.equal(relMove.screenDx, -100);
assert.equal(relMove.screenDy, 50);

// top_left 앵커 이동
const tlMove = computeSegmentDragDelta({ boundsRect, tboxRect, naturalSize, targetXRatio: 0.1, targetYRatio: 0.2, anchor: "top_left" });
assert.equal(tlMove.screenDx, -400); // 100+100=200 vs 600
assert.equal(tlMove.screenDy, 0);    // 200+100=300 vs 300

// 스케일 드래그 검증
const scaleUp = computeCornerScaleDrag({ tboxRect, scale: 1.5 });
assert.equal(scaleUp.screenDx, 100);
assert.equal(scaleUp.screenDy, 100);
const scaleClamped = computeCornerScaleDrag({ tboxRect, scale: 10 });
assert.equal(scaleClamped.scale, 3.0);

// 회전 드래그 검증 (하단 핸들 (700, 520) 기준 시계 90도 -> 좌측 (580, 400))
const rot90 = computeRotateDrag({
  tboxRect,
  handleRect: { left: 693, top: 513, width: 14, height: 14 }, // 중심 (700, 520), r=120
  rotateDeg: 90,
  steps: 8
});
assert.equal(rot90.points.length, 9);
assert.equal(rot90.points[0].x, 700);
assert.equal(rot90.points[0].y, 520);
assert.equal(rot90.points[8].x, 580);
assert.equal(rot90.points[8].y, 400);

// 6) TOOLS 스키마 및 handleRpc 라우팅 등록 확인
for (const toolName of ["flow_list_layers", "flow_edit_layer", "flow_separate_layers", "flow_move_layer"]) {
  assert.ok(src.includes(`name: "${toolName}"`), `TOOLS에 ${toolName} 등록 누락`);
  assert.ok(src.includes(`case "${toolName}":`), `handleRpc에 ${toolName} 분기 누락`);
}
assert.ok(src.includes("thinkingLevel"), "flow_configure_settings에 thinkingLevel 누락");
assert.ok(src.includes("includeAll"), "flow_download_images에 includeAll 누락");

console.log("OK: 모든 레이어 분리·세그먼트 이동·편집 MCP 검증 통과!");
