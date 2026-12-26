import { sanitizePolicyTerms } from "../safety.mjs";
import { handleFlowType } from "./basic.mjs";
import { attachReferenceAssets, handleFlowConfigureSettings } from "./settings.mjs";

export async function handleFlowGenerateTypography(args) {
  const {
    title,
    subtitle = "CUSTOM CHART",
    themeColor = "Vibrant Crimson / Vivid Ruby (#ff2244)",
    symbolIdea = "sparkling starburst and diamond twinkle silhouettes",
    stylePrompt = "heavy bold textured lettering with intense neon outer glow, dark embossed bevel and double borders",
    placement = "lower wide center foreground across the bottom",
    negativeSpaceTarget,
    inferenceReasoning = "",
    language = "auto",
    sizeScale = "auto",
    subtitleStyle = "auto",
    singleLine = false,
    designMode = "auto",
    letterIcons,
    referenceAssets,
    transparent = false,
    model,
    resolution,
    aspectRatio,
    count = 4,
    sanitizePolicy = true,
    submit = true
  } = args;

  if (!title) throw new Error("title(곡 또는 작품 메인 제목) 매개변수가 필요합니다.");

  // 정책 필터 오탐 완화: 스타일·심볼·테마색 묘사에서만 트리거 어휘를 순화하며, 곡 제목(title)·부제(subtitle)는 원형 유지
  const sanitizedTerms = [];
  const applySanitize = (val) => {
    const raw = String(val ?? "");
    if (sanitizePolicy && typeof sanitizePolicyTerms === "function") {
      const res = sanitizePolicyTerms(raw);
      if (res.replacements.length > 0) sanitizedTerms.push(...res.replacements);
      return res.text;
    }
    return raw;
  };
  const safeThemeColor = applySanitize(themeColor);
  const safeSymbolIdea = applySanitize(symbolIdea);
  const safeStylePrompt = applySanitize(stylePrompt);

  // 디자인 모드 (2026-12-02 사용자 결정): 애니/게임 원작 썸네일은 네온 리듬게임 로고가 아니라
  // 원작 공식 로고처럼 "글자 하나를 테마 아이콘으로 바꾸는" 네이티브 네이밍 센스가 알잘딱.
  // (요괴워치 실측: CUSTOM의 O → 지바냥 얼굴, CHART의 A → 위스퍼 얼굴. 닌자면 수리검을 A·B·O 구멍에.)
  const animeHint = /anime|manga|cartoon|chibi|official .*logo|애니|만화|요괴|yo-?kai|アニメ|漫画|マンガ|ちび|妖怪|公式ロゴ/i;
  const isAnimeMode = designMode === "anime" ||
    (designMode === "auto" && animeHint.test(`${stylePrompt} ${safeStylePrompt} ${inferenceReasoning} ${symbolIdea} ${safeSymbolIdea}`));
  const effectiveSubtitleStyle = (isAnimeMode && subtitleStyle === "auto") ? "matching" : subtitleStyle;
  const effectiveStyle = isAnimeMode
    ? `official anime / game title logo lettering${args.stylePrompt ? ` (${safeStylePrompt})` : ""}: extra-bold chunky rounded cartoon letters, bright vertical gradient fill with halftone dot shading, a thick white outer stroke plus a dark outermost outline, small glossy cel-shaded highlights, letters slightly bouncing and tilted in a playful rhythm. Flat cel-shaded anime logo finish — no neon glow, no metallic bevel`
    : safeStylePrompt;
  const effectiveColor = (isAnimeMode && !args.themeColor) ? "sunny yellow-to-orange" : safeThemeColor;

  // 글자 → 아이콘 치환 목록. 지정이 없으면 애니 모드에서 영문 닫힌 루프 글자 중 최대 2개를 자동 선택.
  // symbolIdea에 "|" 또는 ";"로 여러 모티브를 주면(이미지 추론 결과 그대로) 고른 글자에 순서대로 하나씩 배정한다.
  //   예: "a cute Jibanyan face | a Whisper ghost face" → CUSTOM의 O=지바냥, CHART의 A=위스퍼
  const symbolList = String(safeSymbolIdea).split(/\s*[|;]\s*/).filter(Boolean);
  const symbolText = symbolList.join(" and ");
  const ICON_LETTER_PRIORITY = ["O", "A", "Q", "D", "B", "P", "R", "0", "8"];
  const pickIconLetters = (text, _icon, max = 2) => {
    const picks = [];
    const words = text.toUpperCase().split(/\s+/).filter(Boolean);
    for (const L of ICON_LETTER_PRIORITY) {
      if (picks.length >= max) break;
      // 단어마다 하나씩만 (같은 단어에 아이콘 2개 몰리면 읽기 어려움)
      const used = new Set(picks.map(p => p.word));
      const word = words.find(w => w.includes(L) && !used.has(w));
      if (word && !picks.some(p => p.letter === L)) picks.push({ letter: L, word, icon: symbolList[picks.length % symbolList.length] });
    }
    return picks;
  };
  const describeIcons = (icons) => icons.map(({ letter, word, icon }) =>
    `the letter "${letter}"${word ? ` in "${word}"` : ""} is replaced by ${icon}`).join(", and ");
  const ICON_RULE = "drawn as a cute sticker-like emblem in the same logo outline style, filling the letter's round shape / inner counter so the word still reads naturally (native anime logo naming sense, like the Yo-kai Watch logo)";
  const explicitIcons = Array.isArray(letterIcons)
    ? letterIcons.filter(x => x && x.letter && x.icon).map(x => ({ ...x, icon: applySanitize(x.icon) }))
    : [];
  const isHangulJamo = (s) => /[ㄱ-ㅎㅏ-ㅣ가-힣]/.test(s);
  const isJapaneseChar = (s) => /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\uFF66-\uFF9F\u4E00-\u9FFF\u3400-\u4DBF]/.test(s);

  // 언어 감지: ko / ja / en (jp 별칭 허용)
  // (문자 클래스 안의 "|"는 글자 '|' 자체로 매칭되므로 넣지 않는다)
  const combinedText = title + (subtitle || "");
  const hasKorean = /[ㄱ-ㅎㅏ-ㅣ가-힣]/.test(combinedText);
  const hasJapanese = /[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\uFF66-\uFF9F\u4E00-\u9FFF\u3400-\u4DBF]/.test(combinedText);
  const lang = String(language || "auto").toLowerCase();
  const isKoreanMode = lang === "ko" || (lang === "auto" && hasKorean);
  const isJapaneseMode = !isKoreanMode && (lang === "ja" || lang === "jp" || (lang === "auto" && hasJapanese));
  const detectedLanguage = isKoreanMode ? "ko" : isJapaneseMode ? "ja" : "en";

  // 배치 위치(placement) 지침 정밀화.
  // 위치 문장과 "여백(clearance)" 문장은 반드시 같은 방향을 가리켜야 한다.
  // (2026-11-28 실측: 하단 배치인데 여백 문장이 항상 "upper headroom"을 지시해 지시가 충돌 →
  //  Your Reality 테스트에서 타이틀이 가운데가 아닌 왼쪽 아래 구석으로 밀려남)
  const isTopPlacement = /top|upper|high/i.test(placement);
  const isBottomPlacement = !isTopPlacement && /bottom|lower/i.test(placement);
  // 얼굴 보호 규칙 (2026-11-28 사용자 결정): 몸(상체·하체·팔·다리·옷·머리카락 끝)은 가려도 되지만 얼굴은 절대 가리지 않는다.
  // 예전에는 "상체 아래로", "머리·어깨·모자 위로"처럼 몸 전체를 피하게 해서 자리가 부족했고, 정작 중요한 얼굴만 지키면 된다.
  const FACE_RULE = "FACE PROTECTION RULE: the title may freely overlap characters' bodies (torso, arms, hands, legs, clothing, or the ends of long hair), but it must NEVER cover, cross, or touch any character's face (forehead, eyes, nose, mouth, cheeks, chin). Every face must remain 100% fully visible with a clear gap around it.";
  let placementInstruction = placement;
  let clearanceInstruction = FACE_RULE;
  if (isTopPlacement) {
    placementInstruction = "high upper headroom near the top border of the frame, horizontally centered on the frame's vertical center line, above the characters' faces";
    clearanceInstruction = `The title stays high near the top border; it may overlap hats, hair, or headwear if needed. ${FACE_RULE}`;
  } else if (isBottomPlacement) {
    placementInstruction = "lower wide foreground near the bottom edge of the frame, horizontally centered on the frame's vertical center line (equal empty space on the left and right), sitting low with a small bottom margin";
    clearanceInstruction = `The title stays low near the bottom edge and never drifts into a left or right corner; it may overlap the characters' bodies or legs. ${FACE_RULE}`;
  }

  // 적절한 크기(scale/proportion) 자동 판단 로직
  let scaleInstruction = "";
  const titleLength = title.trim().length;

  if (sizeScale === "slim" || singleLine) {
    scaleInstruction = `ultra-slim and sleek horizontal strip proportion occupying strictly around 6-9% of the canvas height and at most 32-35% canvas width, sitting very thin and flat${isBottomPlacement ? " near the bottom border" : isTopPlacement ? " near the top border" : ""}`;
  } else if (sizeScale === "compact") {
    scaleInstruction = "modest, subtle compact logo badge size occupying only roughly 10-14% of the canvas height and at most 28-30% canvas width, maintaining huge open margins";
  } else if (sizeScale === "large") {
    scaleInstruction = "prominent large scale occupying approximately 25-30% of the canvas height";
  } else if (sizeScale === "balanced") {
    scaleInstruction = "tasteful, modest medium-compact scale occupying strictly around 14-18% of the canvas height and at most 35% canvas width, never oversized";
  } else {
    // auto 모드: 과대화를 방지하는 단정하고 아담한 타이틀 로고 뱃지 크기 (12-16% 세로, 30-35% 가로)
    scaleInstruction = "tasteful, modest compact rhythm game title badge scale. The total combined typography height (both lines together) must occupy strictly around 12-16% of the overall frame height, and span at most 30-35% of the frame width. It must sit neatly and cleanly with generous empty buffer space on all sides, strictly avoiding huge billboard text";
  }

  // 네거티브 스페이스 기본 타깃 글자 (영문 카운터 음각용과 언어별 메타 정보 분리)
  const englishTargetLetters = negativeSpaceTarget || "A, P, B, O, R, D";
  let targetLetters = negativeSpaceTarget;
  if (!targetLetters) {
    targetLetters = isKoreanMode
      ? "ㅇ, ㅁ, ㅂ, ㅍ, ㅎ, 0, 2, 8, B, P, R, D"
      : isJapaneseMode
        ? "O, A, P, B, R, D"
        : "A, P, B, O, R";
  }

  const refList = Array.isArray(referenceAssets) ? referenceAssets.filter(Boolean) : [];
  const isTransparent = transparent === true;
  const promptParts = isTransparent
    ? [
        refList.length > 0
          ? `Use the attached image(s) strictly as visual theme, color palette, and logo lettering style references ONLY — do NOT include their background, scenery, or characters in the output.`
          : "",
        `TRUE TRANSPARENCY RULE: Render ONLY the isolated title typography logo centered on a 100% true transparent background (real alpha-channel PNG transparency). Absolutely NO checkerboard pattern, NO solid white or black backdrop box, NO background scenery, and NO opaque rectangle behind the text. Keep all outer contours, outlines, and subtle glow edges cleanly anti-aliased against true alpha transparency.`,
        `Create an ultra high-quality, professional ${isAnimeMode ? "anime-style" : "rhythm game /"} YouTube thumbnail title logo graphic with generous clean transparent padding around all edges.`,
        `PROPORTION & SIZE SCALE CONTROL: Keep the typography cleanly framed and centered with balanced margins so no stroke, outline, or glow is clipped by the image borders.`
      ]
    : [
        refList.length > 1
          ? `Edit the FIRST attached image only. The other attached image(s) are STYLE REFERENCES for the title lettering — copy their logo lettering style closely, but do not paste their background or contents into the scene.`
          : "",
        `Keep this exact image, character face, pose, outfit, and background composition completely 100% intact and unchanged across BOTH the left and right halves of the frame.`,
        `STRICT BACKGROUND PRESERVATION: Do not alter, redraw, smooth, blur, darken, or erase ANY background detail on either the left or right side — preserve subtle dark wall textures, architectural panel seams, rivets, decorative marks (such as "Z" or icons), sparkles/stars, floor lines, lighting, and color contrast exactly as in the original image outside the typography overlay.`,
        `Overlay an ultra high-quality, professional ${isAnimeMode ? "anime-style" : "rhythm game /"} YouTube thumbnail typography title positioned at the ${placementInstruction}.`,
        `PROPORTION & SIZE SCALE CONTROL: Render the typography title at a ${scaleInstruction}. ${clearanceInstruction} Absolutely never balloon into an oversized giant headline or touch any character's face.`
      ];

  // 한글/일본어 아이콘 치환은 명시 지정한 경우에만. 기본은 글자 획·탁점·카운터 뭉개짐 방지를 위해 금지.
  const hangulIcons = explicitIcons.filter(x => isHangulJamo(x.letter));
  const japaneseIcons = explicitIcons.filter(x => isJapaneseChar(x.letter));
  const latinIcons = explicitIcons.filter(x => !isHangulJamo(x.letter) && !isJapaneseChar(x.letter));

  const cleanSubtitle = String(subtitle ?? "").trim();
  const buildSubtitleInstruction = () => {
    if (!cleanSubtitle) return "";
    const isSubtitleEnglish = /[a-zA-Z]/.test(cleanSubtitle);
    if (isSubtitleEnglish && isAnimeMode) {
      const subIcons = latinIcons.length
        ? latinIcons.map(x => ({ ...x, word: x.word || cleanSubtitle.toUpperCase().split(/\s+/).find(w => w.includes(String(x.letter).toUpperCase())) }))
        : pickIconLetters(cleanSubtitle, safeSymbolIdea);
      return `- SUBTITLE: "${cleanSubtitle.toUpperCase()}" placed directly underneath, smaller, in the exact same anime logo lettering style as the main title.` +
        (subIcons.length ? ` LETTER ICON SWAP: ${describeIcons(subIcons)} — each ${ICON_RULE}.` : "");
    }
    if (isSubtitleEnglish) {
      if (effectiveSubtitleStyle === "handwritten") {
        return `- SUBTITLE: "${cleanSubtitle.toUpperCase()}" placed directly underneath in a stylish flowing handwritten cursive / brush script with subtle neon rim glow.`;
      }
      if (effectiveSubtitleStyle === "logo") {
        return `- SUBTITLE: "${cleanSubtitle.toUpperCase()}" placed directly underneath as a sleek modern designer branding logo badge with crisp vector contours and subtle neon rim glow.`;
      }
      if (effectiveSubtitleStyle === "matching") {
        return `- SUBTITLE: "${cleanSubtitle.toUpperCase()}" placed directly underneath in a smaller version of the same lettering style as the main title, with crisp counter-loop negative space detail of ${symbolText} inside English letters (${englishTargetLetters}).`;
      }
      return `- SUBTITLE (English Design Freedom): "${cleanSubtitle.toUpperCase()}" placed directly underneath. It does NOT need to strictly copy the heavy blocky headline—instead, render it freely as a stylish expressive handwritten script or sleek modern designer branding logo with themed neon rim glow and dark bevel. It can naturally feature crisp counter-loop negative space detail inside English letters (${englishTargetLetters}) from the original English preset, creating a dynamic, high-end rhythmic contrast with the main title.`;
    }
    return `- SUBTITLE: "${cleanSubtitle}" placed directly underneath in a compact, well-proportioned font with themed neon rim glow and dark fill.`;
  };

  const lineLayoutInstruction = singleLine
    ? `- SINGLE HORIZONTAL LINE ARRANGEMENT: Render all characters of "${title}" strictly across one continuous horizontal row (단일 행/한 줄 가로 배치: [ ${title} ]). Absolutely DO NOT break or wrap into two or more lines.`
    : "";

  if (isKoreanMode) {
    // 음절 단위 분해 명시 (예: "뮤즈 대시 2" -> "뮤 - 즈 - 대 - 시 - 2")
    const syllableTokens = Array.from(title.trim()).filter(ch => ch.trim().length > 0).join(" - ");
    const subtitleInstruction = buildSubtitleInstruction();

    promptParts.push(
      `CRITICAL HANGUL TEXT ACCURACY & TYPOGRAPHY INSTRUCTIONS:`,
      lineLayoutInstruction,
      `- EXACT KOREAN HANGUL TEXT: The main title MUST strictly read "${title}" (Exact syllables: [ ${syllableTokens} ]).`,
      `- ZERO TOLERANCE FOR SPELLING ERRORS: Absolutely DO NOT misspell, alter, add, or drop any Korean syllable blocks (음절), consonants (자음), or vowels (모음).`,
      `- NO WRONG CHARACTERS OR PSEUDO-GLYPHS: Absolutely DO NOT substitute with different Korean letters, do NOT use Chinese hanzi or Japanese kanji/kana, and do NOT generate gibberish or distorted alien Korean glyphs. Every Korean letter must be 100% genuine, grammatically correct, and structurally intact.`,
      isAnimeMode
        ? `- KOREAN LOGO TYPEFACE DESIGN: Render the Korean title "${title}" as an ${effectiveStyle}, filled with a ${effectiveColor} gradient. Thick, round, heavy strokes so every Hangul block stays clearly readable.`
        : `- KOREAN DISPLAY TYPEFACE DESIGN: Render the Korean title "${title}" in a premium, ultra-bold modern Korean rhythm game / K-pop graphic display logo typeface (현대적인 볼드 헤드라인/로고 서체) designed in ${safeStylePrompt}. Features sharp vector-grade contours, heavy solid weight, intense ${safeThemeColor} neon outer glow, dark bevel finish, bold dual outline borders, and subtle thematic texture.`,
      hangulIcons.length
        ? `- HANGUL ICON SWAP (only these, nothing else): ${describeIcons(hangulIcons)} — each ${ICON_RULE}. The consonant/vowel must keep its exact readable shape around the emblem; all other Hangul counters stay clean and hollow.`
        : `- PURE & UNCLUTTERED HANGUL COUNTERS: Absolutely DO NOT embed, carve, or place any symbols, flowers, stars, icons, or negative-space decorations inside the inner loops or counter holes of the Korean Hangul letters (strictly avoid decorating inside ㅇ, ㅁ, ㅂ, ㅍ, ㅎ). All inner letter spaces must be kept completely clean, sharp, solid, and hollow to ensure pristine typographic legibility and uncompromised Korean character recognition.`,
      subtitleInstruction
    );
  } else if (isJapaneseMode) {
    const charTokens = Array.from(title.trim()).filter(ch => ch.trim().length > 0).join(" - ");
    const subtitleInstruction = buildSubtitleInstruction();

    promptParts.push(
      `CRITICAL JAPANESE TEXT ACCURACY & TYPOGRAPHY INSTRUCTIONS:`,
      lineLayoutInstruction,
      `- EXACT JAPANESE TEXT: The main title MUST strictly read "${title}" (Exact characters in exact order: [ ${charTokens} ]).`,
      `- ZERO TOLERANCE FOR CHARACTER ERRORS: Preserve EVERY single Hiragana (ひらがな), Katakana (カタカナ), Kanji (漢字), dakuten (゛), handakuten (゜), long vowel mark (ー), and small kana (っ/ゃ/ゅ/ょ/ァ/ィ/ゥ/ェ/ォ) with 100% precision. NEVER drop or confuse dakuten vs handakuten (e.g. ポ vs ボ vs ホ, ゲ vs ケ), NEVER swap Hiragana and Katakana, NEVER convert Japanese Shinjitai Kanji into Simplified Chinese (简体字), NEVER substitute Korean Hangul, and NEVER invent broken pseudo-kanji strokes.`,
      isAnimeMode
        ? `- JAPANESE ANIME LOGO TYPEFACE DESIGN: Render the Japanese title "${title}" as an ${effectiveStyle}, filled with a ${effectiveColor} gradient — authentic Japanese TV anime opening / game title logo typography (アニメ公式タイトルロゴ風) with punchy pop-rounded strokes, balanced kana/kanji weight, and crystal-clear dakuten/handakuten marks.`
        : `- JAPANESE DISPLAY TYPEFACE DESIGN: Render the Japanese title "${title}" in a premium, ultra-bold modern Japanese arcade rhythm game / J-pop graphic display logo typeface (現代的なボールド音ゲー・アニメロゴ書体) designed in ${safeStylePrompt}. Features sharp vector-grade contours, heavy solid weight, intense ${safeThemeColor} neon outer glow, dark bevel finish, bold dual outline borders, and subtle thematic texture.`,
      japaneseIcons.length
        ? `- JAPANESE ICON SWAP (only these, nothing else): ${describeIcons(japaneseIcons)} — each ${ICON_RULE}. Keep the character's strokes, dakuten/handakuten, and readability intact around the emblem; all other Japanese characters stay clean and hollow.`
        : `- PURE & UNCLUTTERED JAPANESE CHARACTERS: Absolutely DO NOT embed, carve, or place any symbols, icons, or negative-space decorations inside Japanese Kana or Kanji strokes or inner loops (strictly keep 口, 日, 目, 田, の, ぽ, ロ, ポ, etc. completely clean and hollow, and keep dakuten ゛ and handakuten ゜ crisp and unmistakable).`,
      subtitleInstruction
    );
  } else if (isAnimeMode) {
    // 영문 애니 모드: 카운터 음각 대신 글자 자체를 테마 아이콘으로 치환 (메인 + 서브 각각)
    const T = title.toUpperCase(), S = cleanSubtitle.toUpperCase();
    const withWord = (x) => ({ ...x, letter: String(x.letter).toUpperCase(),
      word: x.word || [...T.split(/\s+/), ...S.split(/\s+/)].find(w => w.includes(String(x.letter).toUpperCase())) });
    const titleIcons = latinIcons.length
      ? latinIcons.map(withWord).filter(x => T.includes(x.letter))
      : pickIconLetters(T, safeSymbolIdea);
    const subIcons = S
      ? (latinIcons.length
          ? latinIcons.map(withWord).filter(x => !T.includes(x.letter) && S.includes(x.letter))
          : pickIconLetters(S, safeSymbolIdea))
      : [];
    promptParts.push(
      `Typography text arrangement:`,
      lineLayoutInstruction,
      `- Line 1 (Main Title): "${T}" rendered as an ${effectiveStyle}, filled with a ${effectiveColor} gradient.`,
      titleIcons.length ? `- LETTER ICON SWAP (main title): ${describeIcons(titleIcons)} — each ${ICON_RULE}.` : "",
      S ? `- Line 2 (Subtitle): "${S}" placed directly underneath, smaller, in the exact same anime logo lettering style.` +
        (subIcons.length ? ` LETTER ICON SWAP: ${describeIcons(subIcons)} — each ${ICON_RULE}.` : "") : "",
      `- Keep the swaps to these letters only; every other letter stays a clean, readable logo letter.`
    );
  } else {
    const S = cleanSubtitle.toUpperCase();
    promptParts.push(
      `Typography text arrangement:`,
      lineLayoutInstruction,
      `- Line 1 (Main Title): "${title.toUpperCase()}" designed in ${safeStylePrompt} with intense ${safeThemeColor} neon outer glow, dark bevel finish, bold dual outline borders, and subtle thematic texture.`,
      `- Negative space detail (Clever Counter Loop Art): Seamlessly carve ${symbolText} as crisp negative space silhouettes inside the closed counter loops/holes of the English letters (${englishTargetLetters}).`,
      S ? `- Line 2 (Subtitle): "${S}" placed directly underneath in stylish handwritten script, sleek modern logo lettering, or matching compact bold font with themed neon rim glow and dark fill.` : ""
    );
  }

  promptParts.push(
    `OPTICAL HIERARCHY & LOCKUP: Keep the main title as the unmistakable hero anchor${cleanSubtitle ? ", and lock the smaller subtitle cleanly underneath at roughly 40-50% of the main title height, centered horizontally as one cohesive emblem block" : ""}.`,
    `CRISP SEPARATION & READABILITY: Use clean crisp outer contours and a subtle drop shadow so every stroke pops cleanly against both bright sky and dark background areas without color smudging or muddy edges.`,
    `NO EXTRA TEXT: Do NOT add any random romaji, phonetic transcriptions, translations, extra subtitles, signatures, or watermarks anywhere outside the specified title text.`,
    isAnimeMode
      ? `The title logo sits solidly in front like an official anime episode title card / game logo, bright, bouncy and fun. Highly legible, sharp, iconic custom chart title design.`
      : `The typography is placed solidly in front, creating rich depth and cinematic rhythm game jacket / YouTube thumbnail poster appeal. Highly legible, sharp, iconic custom chart title design.`
  );

  const prompt = promptParts.filter(Boolean).join(" ");
  // 직전 작업이 동영상 모드였더라도 타이포그래피/썸네일 생성은 항상 이미지 모드 + 기본 4개(x4)를 보장한다.
  // transparent: true면 트루 투명 배경을 지원하는 Nano Banana 3를 기본 선택한다.
  const effectiveModel = model || (isTransparent ? "Nano Banana 3" : undefined);
  const rawCount = Number(count ?? 4);
  const effectiveCount = Number.isFinite(rawCount) ? Math.max(1, Math.min(4, Math.round(rawCount))) : 4;
  let settingsInfo = null;
  if (submit && typeof handleFlowConfigureSettings === "function") {
    const cfgRes = await handleFlowConfigureSettings({
      mode: "image",
      model: effectiveModel,
      resolution,
      aspectRatio,
      count: effectiveCount
    });
    try {
      settingsInfo = JSON.parse(cfgRes.content[0].text);
    } catch {
      settingsInfo = null;
    }
  }
  // 참조 이미지 칩 첨부 (2026-12-02 실측: 업로드만으로는 프롬프트에 안 붙어서 "소재 추가" 메뉴로 직접 붙여야 했음)
  const attachRes = refList.length ? await attachReferenceAssets(refList) : null;
  const typeRes = await handleFlowType({ selector: ".ProseMirror", text: prompt, submit });
  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: "success",
        message: (isTransparent ? "[트루 투명 배경 PNG 모드] " : "") + (isAnimeMode ? "[애니 로고 모드: 글자→테마 아이콘 치환] " : "") + (isKoreanMode
          ? "한국어 한글 글자 왜곡 방지 및 철자 100% 일치 강화 타이포그래피 프롬프트가 주입되었습니다."
          : isJapaneseMode
            ? "일본어(히라가나·가타카나·한자·탁점/반탁점) 정밀 보호 타이포그래피 프롬프트가 주입되었습니다."
            : "멀티모달 테마 추론 기반 알잘딱 타이포그래피 프롬프트가 주입되었습니다."),
        detectedLanguage,
        isKoreanMode,
        isJapaneseMode,
        designMode: isAnimeMode ? "anime" : "neon",
        transparent: isTransparent,
        model: effectiveModel || null,
        resolution: resolution || null,
        aspectRatio: aspectRatio || null,
        count: effectiveCount,
        settings: settingsInfo,
        title,
        subtitle: cleanSubtitle,
        themeColor: effectiveColor,
        symbolIdea: safeSymbolIdea,
        sanitizedTerms,
        sizeScale,
        scaleInstruction,
        negativeSpaceTarget: targetLetters,
        inferenceReasoning,
        referenceAttach: attachRes,
        generatedPrompt: prompt,
        flowTypeResult: typeRes
      }, null, 2)
    }]
  };
}
