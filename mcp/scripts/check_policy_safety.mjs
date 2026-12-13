// 사용: node mcp/scripts/check_policy_safety.mjs
// Google Flow 정책 필터 오탐 완화 유틸(safety.mjs) 및 타이포그래피 프롬프트 안전화 동작을 검증한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  stripPngMetadata,
  buildNeutralUploadName,
  rememberAssetAliases,
  resolveAssetCandidates,
  sanitizePolicyTerms,
  detectPolicyBlock
} from "../safety.mjs";

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function listChunks(pngBuf) {
  const types = [];
  let off = 8;
  while (off + 12 <= pngBuf.length) {
    const len = pngBuf.readUInt32BE(off);
    const type = pngBuf.toString("ascii", off + 4, off + 8);
    types.push(type);
    off += 12 + len;
    if (type === "IEND") break;
  }
  return types;
}

// 1. buildNeutralUploadName
{
  const bytesA = Buffer.from("miku-vampire-cover-bytes");
  const bytesB = Buffer.from("miku-kamippoina-cover-bytes");
  const n1 = buildNeutralUploadName("C:\\temp\\md07_vampire_src.png", 0, bytesA);
  const n2 = buildNeutralUploadName("C:\\temp\\ヴァンパイア_cover.png", 0, bytesA);
  const n3 = buildNeutralUploadName("C:\\temp\\ヴァンパイア_cover.png", 1, bytesA);
  const n4 = buildNeutralUploadName("C:\\temp\\cover.png", 0, bytesB);

  assert.match(n1, /^media_01_[0-9a-f]{6}\.png$/);
  assert.equal(n1, n2);
  assert.notEqual(n1, n3);
  assert.notEqual(n1, n4);
  assert.equal(/vampire|[\u0080-\uffff]/i.test(n1), false);

  const jpg = buildNeutralUploadName("test.jpeg", 2, bytesA);
  assert.match(jpg, /^media_03_[0-9a-f]{6}\.jpg$/);
}

// 2. stripPngMetadata
{
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA

  const pngWithMeta = Buffer.concat([
    PNG_SIG,
    makeChunk("IHDR", ihdr),
    makeChunk("tEXt", Buffer.from("parameters\x001girl, vampire, blood", "utf8")),
    makeChunk("iTXt", Buffer.from("Comment\x00\x00\x00\x00\x00secret prompt", "utf8")),
    makeChunk("IDAT", Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01])),
    makeChunk("IEND", Buffer.alloc(0))
  ]);

  const { buffer: stripped, strippedChunks } = stripPngMetadata(pngWithMeta);
  assert.deepEqual(strippedChunks, ["tEXt", "iTXt"]);
  assert.deepEqual(listChunks(stripped), ["IHDR", "IDAT", "IEND"]);

  const nonPng = Buffer.from("not-a-png-jpeg-bytes");
  const passthrough = stripPngMetadata(nonPng);
  assert.equal(passthrough.buffer, nonPng);
  assert.deepEqual(passthrough.strippedChunks, []);
}

// 3. rememberAssetAliases & resolveAssetCandidates
{
  const aliasMap = new Map();
  rememberAssetAliases(aliasMap, "C:\\MuseDash_Downloads\\Miku in Museland\\ヴァンパイア\\ヴァンパイア_cover.png", "media_01_abcdef.png");

  assert.equal(resolveAssetCandidates("ヴァンパイア_cover", aliasMap)[0], "media_01_abcdef.png");
  assert.equal(resolveAssetCandidates("ヴァンパイア_cover.png", aliasMap)[0], "media_01_abcdef.png");
  assert.deepEqual(resolveAssetCandidates("ヴァンパイア", aliasMap), ["media_01_abcdef.png", "ヴァンパイア"]);
  assert.deepEqual(resolveAssetCandidates("unknown_asset", aliasMap), ["unknown_asset"]);
}

// 4. sanitizePolicyTerms
{
  const r1 = sanitizePolicyTerms("Blood Red metallic with vampire fangs and color bleeding");
  assert.equal(r1.text.includes("vivid ruby red"), true);
  assert.equal(r1.text.includes("gothic nocturne"), true);
  assert.equal(r1.text.includes("smudging"), true);
  assert.equal(/blood|vampire|bleeding/i.test(r1.text), false);

  const r2 = sanitizePolicyTerms("뱀파이어 분위기 피빛 네온");
  assert.equal(r2.text, "고딕 나이트 분위기 루비빛 네온");
  assert.equal(r2.replacements.length, 2);

  for (const clean of ["Jibanyan face", "tetromino block", "apple silhouette", "cherry blossom"]) {
    const r = sanitizePolicyTerms(clean);
    assert.equal(r.text, clean);
    assert.equal(r.replacements.length, 0);
  }
}

// 5. handleFlowGenerateTypography integration (default color, bleeding wording, title/subtitle preservation)
{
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

  const def = JSON.parse((await fn({ title: "TEST SONG", submit: false })).content[0].text);
  assert.equal(/blood/i.test(def.themeColor), false);
  assert.equal(/bleeding/i.test(def.generatedPrompt), false);
  assert.equal(def.generatedPrompt.includes("color smudging or muddy edges"), true);

  const vampEn = JSON.parse((await fn({
    title: "VAMPIRE",
    subtitle: "VAMPIRE",
    themeColor: "Blood Red (#ff0022)",
    symbolIdea: "vampire fangs and dagger silhouettes",
    stylePrompt: "gothic bloody crimson bezel",
    submit: false
  })).content[0].text);
  assert.equal(vampEn.title, "VAMPIRE");
  assert.equal(vampEn.generatedPrompt.includes('"VAMPIRE"'), true);
  assert.equal(vampEn.generatedPrompt.includes("vivid ruby red"), true);
  assert.equal(vampEn.generatedPrompt.includes("gothic nocturne"), true);
  assert.equal(vampEn.generatedPrompt.includes("silver crescent"), true);
  assert.ok(vampEn.sanitizedTerms.length >= 4);

  const vampJa = JSON.parse((await fn({
    title: "ヴァンパイア",
    symbolIdea: "vampire wings",
    subtitleStyle: "matching",
    submit: false
  })).content[0].text);
  assert.equal(vampJa.generatedPrompt.includes("ヴァンパイア"), true);
  assert.equal(vampJa.symbolIdea, "gothic nocturne wings");
  assert.equal(vampJa.generatedPrompt.includes("gothic nocturne wings"), true);
}

// 6. detectPolicyBlock
{
  const koBlock = detectPolicyBlock("...\nwarning\n실패\n이 생성은 Google 정책을 위반할 수 있습니다. 다른 프롬프트를 사용해 보거나 의견을 보내 주세요.\n");
  assert.equal(koBlock.policyBlocked, true);
  assert.ok(koBlock.policyMessage.includes("Google 정책을 위반"));
  assert.ok(koBlock.recoveryHint.length > 0);

  const enBlock = detectPolicyBlock("This generation might violate our policies. Please try a different prompt.");
  assert.equal(enBlock.policyBlocked, true);

  const normal = detectPolicyBlock("무엇을 만들고 싶으신가요?\nGoogle Flow");
  assert.equal(normal.policyBlocked, false);
  assert.equal(normal.policyMessage, null);
  assert.equal(normal.recoveryHint, null);
}

console.log("check_policy_safety: ALL PASSED (6/6)");
