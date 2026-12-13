// 사용: node mcp/scripts/check_video_generation.mjs
// index.mjs에서 buildVideoPrompt만 떼어내 한국어 대사 80% 확률 분포 및 프롬프트 조립/정책 순화를 검증한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizePolicyTerms } from "../safety.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "tools", "media_gen.mjs"), "utf8");
const poolStart = src.indexOf("const DEFAULT_KOREAN_DIALOGUE_POOL");
const fnStart = src.indexOf("function buildVideoPrompt");
if (poolStart < 0 || fnStart < 0) throw new Error("buildVideoPrompt를 찾지 못했습니다.");

let depth = 0;
let i = src.indexOf("{", src.indexOf(")", fnStart));
for (; i < src.length; i++) {
  if (src[i] === "{") depth++;
  else if (src[i] === "}" && --depth === 0) break;
}
const snippet = src.slice(poolStart, i + 1).replace(/^export\s+/gm, "");
const buildVideoPrompt = new Function("sanitizePolicyTerms", `${snippet}; return buildVideoPrompt;`)(sanitizePolicyTerms);

// 1. 확률 0.8 경계 테스트 (roll < 0.8 -> 대사 포함, roll >= 0.8 -> 대사 미포함)
const included = buildVideoPrompt({
  prompt: "Pink hair flowing in the wind",
  koreanDialogueChance: 0.8,
  randomFn: () => 0.79
});
assert.equal(included.includeDialogue, true);
assert.ok(included.selectedDialogue && included.selectedDialogue.length > 0);
assert.match(included.finalPrompt, /speaks naturally in clear Korean voice/);

const excluded = buildVideoPrompt({
  prompt: "Pink hair flowing in the wind",
  koreanDialogueChance: 0.8,
  randomFn: () => 0.80
});
assert.equal(excluded.includeDialogue, false);
assert.equal(excluded.selectedDialogue, null);
assert.match(excluded.finalPrompt, /No spoken dialogue/);

// 2. 10,000회 몬테카를로 시뮬레이션 (80% ± 2% 이내 검증)
let hits = 0;
const trials = 10000;
for (let t = 0; t < trials; t++) {
  const res = buildVideoPrompt({ prompt: "Test scene", koreanDialogueChance: 0.8 });
  if (res.includeDialogue) hits++;
}
const ratio = hits / trials;
assert.ok(ratio > 0.78 && ratio < 0.82, `80% 확률 이탈: ${ratio}`);

// 3. 커스텀 대사 + 정책 오탐 순화 검증
const custom = buildVideoPrompt({
  prompt: "Zero Two with blood red horns",
  koreanDialogue: "달링, 나랑 같이 가자!",
  forceDialogue: true
});
assert.equal(custom.selectedDialogue, "달링, 나랑 같이 가자!");
assert.ok(!/blood/i.test(custom.finalPrompt), "blood 단어가 순화되어야 함");
assert.match(custom.finalPrompt, /달링, 나랑 같이 가자!/);
assert.equal(custom.motionStyle, "natural");
assert.match(custom.finalPrompt, /without morphing or distortion/);
assert.match(custom.finalPrompt, /steady camera/);

// 4. dynamic 모션 스타일 분기 검증
const dynamic = buildVideoPrompt({
  prompt: "Dynamic dance",
  motionStyle: "dynamic",
  forceDialogue: false
});
assert.equal(dynamic.motionStyle, "dynamic");
assert.match(dynamic.finalPrompt, /lively movement/);

console.log(`check_video_generation: ALL PASSED (80% simulation = ${(ratio * 100).toFixed(2)}%)`);
