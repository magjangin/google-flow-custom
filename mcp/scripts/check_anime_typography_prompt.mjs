// 사용: node mcp/scripts/check_anime_typography_prompt.mjs
// 애니 로고 모드(designMode: anime)의 글자→아이콘 치환 문장을 Flow 없이(크레딧 없이) 출력한다.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizePolicyTerms } from "../safety.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "tools", "typography.mjs"), "utf8");
const start = src.indexOf("async function handleFlowGenerateTypography");
let depth = 0;
let i = src.indexOf("{", src.indexOf(")", start));
for (; i < src.length; i++) {
  if (src[i] === "{") depth++;
  else if (src[i] === "}" && --depth === 0) break;
}
const fnSrc = src.slice(start, i + 1);
const handleFlowType = async () => ({ stub: true });
const attachReferenceAssets = async (names) => names.map(name => ({ name, ok: true, stub: true }));
const fn = new Function("handleFlowType", "attachReferenceAssets", "sanitizePolicyTerms",
  `${fnSrc}; return handleFlowGenerateTypography;`)(handleFlowType, attachReferenceAssets, sanitizePolicyTerms);

const cases = [
  ["한글 + 요괴워치 (명시 아이콘 + 레퍼런스)", {
    title: "게라게라포의 노래", designMode: "anime", referenceAssets: ["base", "style"],
    letterIcons: [{ letter: "O", word: "CUSTOM", icon: "a cute Jibanyan face" }, { letter: "A", word: "CHART", icon: "a Whisper ghost face" }]
  }],
  ["영문 + 닌자 (자동 선택)", { title: "NINJA BOBO", symbolIdea: "a spinning ninja shuriken", designMode: "anime" }],
  ["auto 감지 (stylePrompt에 anime)", { title: "BAD APPLE", stylePrompt: "touhou anime logo", symbolIdea: "an apple silhouette" }],
  ["한글 ㅇ 명시 치환", { title: "닌자 대작전", designMode: "anime", letterIcons: [{ letter: "ㅇ", icon: "a ninja shuriken" }, { letter: "O", icon: "a ninja shuriken" }] }],
  ["neon (기존 동작 유지)", { title: "TETORIS", symbolIdea: "tetromino block" }],
  ["일본어 + 애니 자동 감지", {
    title: "ゲラゲラポーのうた",
    inferenceReasoning: "妖怪ウォッチ TVアニメ1期 OP",
    symbolIdea: "a cute Jibanyan face | a Whisper ghost face",
  }],
  ["일본어 한자 + 네온", { title: "千本桜", symbolIdea: "cherry blossom petal" }],
  ["일본어 명시 아이콘 치환", {
    title: "ゲラゲラポーのうた", designMode: "anime",
    letterIcons: [{ letter: "ポ", icon: "a cute Jibanyan face" }, { letter: "O", icon: "a Whisper ghost face" }]
  }],
  ["영문 singleLine + 빈 서브타이틀", { title: "BAD APPLE", subtitle: "", singleLine: true, symbolIdea: "apple silhouette" }],
];
for (const [label, a] of cases) {
  const r = JSON.parse((await fn({ submit: false, ...a })).content[0].text);
  const swaps = r.generatedPrompt.match(/(LETTER|HANGUL|JAPANESE) ICON SWAP[^—]*|PURE & UNCLUTTERED (HANGUL|JAPANESE)|Edit the FIRST[^.]*|Negative space detail[^.]*|Exact characters in exact order: \[[^\]]*\]|SINGLE HORIZONTAL LINE ARRANGEMENT|OPTICAL HIERARCHY & LOCKUP|NO EXTRA TEXT|SUBTITLE[^.]*/g) || [];
  console.log(`=== ${label}\nlang=${r.detectedLanguage} mode=${r.designMode} ko=${r.isKoreanMode} ja=${r.isJapaneseMode} attach=${JSON.stringify(r.referenceAttach)}`);
  swaps.forEach(s => console.log("  · " + s.trim()));
}
