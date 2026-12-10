// 사용: node mcp/scripts/check_layer_separation.mjs
// Nano Banana 3 레이어 분리(세그먼트 감지·선택·HEX 정규화·일괄 분리 계획·상태 감지·MCP 스키마 등록) 검증.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "index.mjs"), "utf8");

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

// 5) TOOLS 스키마 및 handleRpc 라우팅 등록 확인
for (const toolName of ["flow_list_layers", "flow_edit_layer", "flow_separate_layers"]) {
  assert.ok(src.includes(`name: "${toolName}"`), `TOOLS에 ${toolName} 등록 누락`);
  assert.ok(src.includes(`case "${toolName}":`), `handleRpc에 ${toolName} 분기 누락`);
}
assert.ok(src.includes("thinkingLevel"), "flow_configure_settings에 thinkingLevel 누락");
assert.ok(src.includes("includeAll"), "flow_download_images에 includeAll 누락");

console.log("OK: 모든 레이어 분리·세그먼트 편집 MCP 검증 통과!");
