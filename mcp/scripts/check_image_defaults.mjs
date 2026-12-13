// 사용: node mcp/scripts/check_image_defaults.mjs
// 타이포그래피 기본 4개, 이미지 합성 기본 4개(16:9), 리듬게임 자켓 기본 직사각형(16:9) 4개 + 정사각형(1:1) 4개 검증.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizePolicyTerms } from "../safety.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const src = [
  readFileSync(join(here, "..", "tools", "media_gen.mjs"), "utf8"),
  readFileSync(join(here, "..", "tools", "typography.mjs"), "utf8")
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

// 1) resolveImageGenerationPlan 검증
const resolvePlan = new Function(`${extractFn("resolveImageGenerationPlan")}; return resolveImageGenerationPlan;`)();

const compositePlan = resolvePlan({ taskType: "composite" });
assert.equal(compositePlan.taskType, "composite");
assert.equal(compositePlan.countPerBatch, 4);
assert.equal(compositePlan.totalCount, 4);
assert.deepEqual(compositePlan.batches, [{ aspectRatio: "16:9", count: 4 }]);

const defaultPlan = resolvePlan();
assert.deepEqual(defaultPlan, compositePlan);

const jacketPlan = resolvePlan({ taskType: "rhythm_jacket" });
assert.equal(jacketPlan.taskType, "rhythm_jacket");
assert.equal(jacketPlan.countPerBatch, 4);
assert.equal(jacketPlan.totalCount, 8);
assert.deepEqual(jacketPlan.batches, [
  { aspectRatio: "16:9", count: 4 },
  { aspectRatio: "1:1", count: 4 }
]);

const jacketCustom = resolvePlan({ taskType: "rhythm_jacket", count: 2, aspectRatios: ["1:1"] });
assert.equal(jacketCustom.totalCount, 2);
assert.deepEqual(jacketCustom.batches, [{ aspectRatio: "1:1", count: 2 }]);

// 2) handleFlowGenerateTypography 기본 count === 4 검증 (submit: true 스텁)
const cfgCalls = [];
const stubConfigure = async (cfg) => {
  cfgCalls.push(cfg);
  return { content: [{ type: "text", text: JSON.stringify({ success: true, cfg }) }] };
};
const stubType = async (args) => ({ stub: true, ...args });
const handleTypo = new Function(
  "handleFlowConfigureSettings",
  "handleFlowType",
  "sanitizePolicyTerms",
  `${extractFn("handleFlowGenerateTypography")}; return handleFlowGenerateTypography;`
)(stubConfigure, stubType, sanitizePolicyTerms);

const typoRes = await handleTypo({ title: "아기상어", submit: true });
const typoJson = JSON.parse(typoRes.content[0].text);
assert.equal(typoJson.count, 4);
assert.equal(cfgCalls.length, 1);
assert.equal(cfgCalls[0].mode, "image");
assert.equal(cfgCalls[0].count, 4);

// 3) handleFlowGenerateImage 리듬게임 자켓 2회 배치(16:9 x4 -> 1:1 x4) 검증
const imgCfgCalls = [];
const imgTypeCalls = [];
const stubImgConfigure = async (cfg) => {
  imgCfgCalls.push(cfg);
  return { content: [{ type: "text", text: JSON.stringify({ success: true, cfg }) }] };
};
const stubImgType = async (args) => {
  imgTypeCalls.push(args);
  return { stub: true };
};
const stubAttach = async (names) => names.map(name => ({ name, ok: true }));
const handleImg = new Function(
  "resolveImageGenerationPlan",
  "handleFlowConfigureSettings",
  "attachReferenceAssets",
  "handleFlowType",
  "sanitizePolicyTerms",
  `${extractFn("handleFlowGenerateImage")}; return handleFlowGenerateImage;`
)(resolvePlan, stubImgConfigure, stubAttach, stubImgType, sanitizePolicyTerms);

const jacketRes = await handleImg({
  prompt: "rhythm game album jacket illustration",
  taskType: "rhythm_jacket",
  referenceAssets: ["ref_01"],
  submit: false
});
const jacketJson = JSON.parse(jacketRes.content[0].text);
assert.equal(jacketJson.totalCount, 8);
assert.equal(imgCfgCalls.length, 2);
assert.deepEqual(imgCfgCalls.map(c => [c.aspectRatio, c.count]), [["16:9", 4], ["1:1", 4]]);
assert.equal(imgTypeCalls.length, 2);

console.log("OK: 모든 이미지·타이포그래피·리듬게임 자켓 기본값 검증 통과!");
