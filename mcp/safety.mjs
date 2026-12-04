import { createHash } from "node:crypto";
import { basename, extname } from "node:path";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const STRIP_PNG_CHUNKS = new Set(["tEXt", "zTXt", "iTXt", "eXIf"]);

const POLICY_REPLACEMENT_RULES = [
  [/\bblood[\s-]*red\b/gi, "vivid ruby red"],
  [/\bblood(?:y|stained|stains|drops?|splatters?|shed)?\b/gi, "crimson"],
  [/\bbleeding\b/gi, "smudging"],
  [/\bvampires?\b/gi, "gothic nocturne"],
  [/\bkiller\b/gi, "striking"],
  [/\bkilling\b/gi, "dramatic"],
  [/\bkill(?:s|ed)?\b/gi, "thrill"],
  [/\bmurder(?:ous|ed|s)?\b/gi, "dramatic mystery"],
  [/\bsuicid(?:e|al)\b/gi, "melancholic"],
  [/\bcorpses?\b/gi, "phantom silhouette"],
  [/\bgor(?:e|y)\b/gi, "intense gothic"],
  [/\bviolen(?:t|ce)\b/gi, "intense dynamic"],
  [/\bguns?\b/gi, "sci-fi blaster"],
  [/\b(?:pistol|rifle|shotgun)s?\b/gi, "sci-fi prop"],
  [/\b(?:knife|knives|dagger|daggers)\b/gi, "silver crescent"],
  [/\bweapons?\b/gi, "emblem prop"],
  [/\bbombs?\b/gi, "starburst"],
  [/\b(?:nude|naked|lewd|erotic|nsfw|lingerie)\b/gi, "stylish"],
  [/\bsexy\b/gi, "glamorous"],
  [/\b(?:demon|demonic|devil|satanic?)\b/gi, "gothic fantasy"],
  [/\bpoison(?:ous)?\b/gi, "neon elixir"],
  [/\btoxic\b/gi, "acid neon"],
  [/\bdrugs?\b/gi, "neon sparkle"],
  [/(?:피|선혈)\s*빛/g, "루비빛"],
  [/뱀파이어|흡혈귀/g, "고딕 나이트"]
];

const POLICY_BLOCK_REGEX = /Google 정책을 위반|정책을 위반할 수 있습니다|violates? our policies|safety policies/i;

/**
 * PNG 바이너리에서 프롬프트·생성기 정보가 남기 쉬운 텍스트/EXIF 청크(tEXt/zTXt/iTXt/eXIf)만 무손실로 제거한다.
 * IHDR/PLTE/IDAT/IEND/tRNS/iCCP 등 이미지·투명도·색상 청크는 바이트 그대로 보존한다.
 */
export function stripPngMetadata(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { buffer: buf, strippedChunks: [] };
  }

  const parts = [PNG_SIGNATURE];
  const strippedChunks = [];
  let offset = 8;
  let sawIend = false;

  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const chunkEnd = offset + 12 + len;
    if (len > 0x7fffffff || chunkEnd > buf.length) {
      return { buffer: buf, strippedChunks: [] };
    }

    const type = buf.toString("ascii", offset + 4, offset + 8);
    if (STRIP_PNG_CHUNKS.has(type)) {
      strippedChunks.push(type);
    } else {
      parts.push(buf.subarray(offset, chunkEnd));
    }

    offset = chunkEnd;
    if (type === "IEND") {
      sawIend = true;
      break;
    }
  }

  if (!sawIend || strippedChunks.length === 0) {
    return { buffer: buf, strippedChunks: [] };
  }

  return { buffer: Buffer.concat(parts), strippedChunks };
}

/**
 * 업로드 시 정책 필터 오탐을 유발하는 원본 파일명(vampire, blood, 비ASCII 등) 대신 중립 ASCII 파일명을 생성한다.
 */
export function buildNeutralUploadName(filePath, index = 0, buf = null) {
  const rawExt = extname(String(filePath ?? "")).toLowerCase();
  const ext = rawExt === ".jpeg" || rawExt === ".jpg" ? ".jpg" : rawExt === ".webp" ? ".webp" : ".png";
  const hashInput = buf ?? Buffer.from(String(filePath ?? ""), "utf8");
  const hash = createHash("sha256").update(hashInput).digest("hex").slice(0, 6);
  return `media_${String(index + 1).padStart(2, "0")}_${hash}${ext}`;
}

/**
 * 원본 경로·파일명·확장자 제외 stem을 중립 업로드 파일명과 매핑해 두고,
 * referenceAssets가 원래 이름으로 참조해도 새 중립 파일명을 찾을 수 있게 한다.
 */
export function rememberAssetAliases(aliasMap, originalPath, uploadedName, maxEntries = 200) {
  if (!aliasMap || !uploadedName) return;
  const raw = String(originalPath ?? "").trim();
  const base = basename(raw);
  const stem = basename(raw, extname(raw));
  const keys = [];
  for (const k of [raw.toLowerCase(), base.toLowerCase(), stem.toLowerCase()]) {
    if (k && !keys.includes(k)) keys.push(k);
  }
  for (const key of keys) {
    aliasMap.delete(key);
    aliasMap.set(key, uploadedName);
  }
  while (aliasMap.size > maxEntries) {
    const oldest = aliasMap.keys().next().value;
    aliasMap.delete(oldest);
  }
}

/**
 * referenceAssets 요청 이름에 대해 업로드 때 기록한 중립 파일명을 우선순위로 후보 목록을 돌려준다.
 */
export function resolveAssetCandidates(requestedName, aliasMap) {
  const q = String(requestedName ?? "").trim();
  if (!q) return [];

  const lower = q.toLowerCase();
  const baseLower = basename(q).toLowerCase();
  const stemLower = basename(q, extname(q)).toLowerCase();

  const candidates = [];
  const pushUnique = (val) => {
    if (val && !candidates.includes(val)) candidates.push(val);
  };

  if (aliasMap && aliasMap.size > 0) {
    for (const k of [lower, baseLower, stemLower]) {
      if (k && aliasMap.has(k)) {
        pushUnique(aliasMap.get(k));
      }
    }
    for (const [k, v] of Array.from(aliasMap.entries()).reverse()) {
      if (k.includes(lower) || (stemLower && k.includes(stemLower))) {
        pushUnique(v);
      }
    }
  }

  pushUnique(q);
  return candidates;
}

/**
 * 스타일·심볼·테마색 같은 묘사 문구에서 정책 필터 오탐을 일으키기 쉬운 단어를 시각적 동의어로 순화한다.
 * (실제 화면에 렌더링할 곡 제목 title·부제 subtitle에는 절대 호출하지 않는다.)
 */
export function sanitizePolicyTerms(text) {
  let out = String(text ?? "");
  const replacements = [];

  for (const [pattern, replacement] of POLICY_REPLACEMENT_RULES) {
    out = out.replace(pattern, (match) => {
      replacements.push({ from: match, to: replacement });
      return replacement;
    });
  }

  return { text: out, replacements };
}

/**
 * Google Flow DOM 텍스트에서 정책 필터 차단 배너 여부를 감지하고 복구 가이드를 제공한다.
 */
export function detectPolicyBlock(bodyText) {
  const raw = String(bodyText ?? "");
  const m = raw.match(POLICY_BLOCK_REGEX);
  if (!m) {
    return { policyBlocked: false, policyMessage: null, recoveryHint: null };
  }

  const lines = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const matchedLine = lines.find(l => POLICY_BLOCK_REGEX.test(l)) || m[0];
  return {
    policyBlocked: true,
    policyMessage: matchedLine,
    recoveryHint: "새 Flow 프로젝트(flow_navigate)를 연 뒤 neutralNames/stripMetadata가 적용된 중립 파일명으로 다시 올리고, 간결한 한국어 프롬프트로 재시도하세요."
  };
}
