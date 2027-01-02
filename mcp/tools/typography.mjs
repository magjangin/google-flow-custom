import { handleFlowType, replyError } from "./basic.mjs";
import { attachReferenceAssets, handleFlowConfigureSettings } from "./settings.mjs";
import { buildTypographyPrompt } from "./typography_prompt.mjs";

const FLOW = { configure: handleFlowConfigureSettings, attach: attachReferenceAssets, type: handleFlowType };

/** flow는 Flow 창을 다루는 함수들이다. 검사 스크립트는 여기에 대역을 넣어 창·크레딧 없이 돌린다. */
export async function handleFlowGenerateTypography(args, flow = FLOW) {
  const { model, resolution, aspectRatio, count = 4, submit = true } = args;
  const built = buildTypographyPrompt(args);

  // 직전 작업이 동영상 모드였더라도 타이포그래피/썸네일 생성은 항상 이미지 모드 + 기본 4개(x4)를 보장한다.
  // transparent: true면 트루 투명 배경을 지원하는 Nano Banana 3를 기본 선택한다.
  const effectiveModel = model || (built.isTransparent ? "Nano Banana 3" : undefined);
  const rawCount = Number(count ?? 4);
  const effectiveCount = Number.isFinite(rawCount) ? Math.max(1, Math.min(4, Math.round(rawCount))) : 4;
  let settingsInfo = null;
  if (submit) {
    const cfgRes = await flow.configure({ mode: "image", model: effectiveModel, resolution, aspectRatio, count: effectiveCount });
    try {
      settingsInfo = JSON.parse(cfgRes.content[0].text);
    } catch {
      settingsInfo = null;
    }
  }
  // 참조 이미지 칩 첨부 (2026-12-02 실측: 업로드만으로는 프롬프트에 안 붙어서 "소재 추가" 메뉴로 직접 붙여야 했음)
  const attachRes = built.refList.length ? await flow.attach(built.refList) : null;
  const typeRes = await flow.type({ selector: ".ProseMirror", text: built.prompt, submit });
  const failure = replyError(typeRes);
  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: failure ? "error" : "success",
        message: failure ?? (built.isTransparent ? "[트루 투명 배경 PNG 모드] " : "") + (built.isAnimeMode ? "[애니 로고 모드: 글자→테마 아이콘 치환] " : "") + (built.isKoreanMode
          ? "한국어 한글 글자 왜곡 방지 및 철자 100% 일치 강화 타이포그래피 프롬프트가 주입되었습니다."
          : built.isJapaneseMode
            ? "일본어(히라가나·가타카나·한자·탁점/반탁점) 정밀 보호 타이포그래피 프롬프트가 주입되었습니다."
            : "멀티모달 테마 추론 기반 알잘딱 타이포그래피 프롬프트가 주입되었습니다."),
        detectedLanguage: built.detectedLanguage,
        isKoreanMode: built.isKoreanMode,
        isJapaneseMode: built.isJapaneseMode,
        designMode: built.isAnimeMode ? "anime" : "neon",
        transparent: built.isTransparent,
        model: effectiveModel || null,
        resolution: resolution || null,
        aspectRatio: aspectRatio || null,
        count: effectiveCount,
        settings: settingsInfo,
        title: args.title,
        subtitle: built.cleanSubtitle,
        themeColor: built.themeColor,
        symbolIdea: built.symbolIdea,
        sanitizedTerms: built.sanitizedTerms,
        sizeScale: built.sizeScale,
        scaleInstruction: built.scaleInstruction,
        negativeSpaceTarget: built.negativeSpaceTarget,
        inferenceReasoning: built.inferenceReasoning,
        referenceAttach: attachRes,
        generatedPrompt: built.prompt,
        flowTypeResult: typeRes
      }, null, 2)
    }]
  };
}
