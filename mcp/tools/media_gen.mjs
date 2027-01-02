import { sanitizePolicyTerms } from "../safety.mjs";
import { handleFlowType, handleFlowUploadMedia, replyError } from "./basic.mjs";
import { attachReferenceAssets, handleFlowConfigureSettings } from "./settings.mjs";

/** Flow 창을 다루는 함수들. 점검 스크립트는 여기에 대역을 넣어 창·크레딧 없이 돌린다. */
const FLOW = {
  configure: handleFlowConfigureSettings,
  attach: attachReferenceAssets,
  type: handleFlowType,
  upload: handleFlowUploadMedia
};

export const DEFAULT_KOREAN_DIALOGUE_POOL = [
  "와, 이 바람 진짜 기분 좋다!",
  "잠깐만, 나만 이렇게 두근거리는 거야?",
  "헤헤, 드디어 시작해 볼까!",
  "어라? 방금 뭐가 지나간 것 같은데…",
  "이 순간을 얼마나 기다렸는지 몰라!",
  "같이 가자, 지금 아니면 늦어!",
  "우와, 꽃잎이 진짜 예쁘게 날린다!",
  "좋아, 오늘 분위기는 완전 내 편이네!"
];

/**
 * 영상 프롬프트를 조립한다. koreanDialogueChance(기본 0.8) 확률로 한국어 대사 지시문을 포함한다.
 * motionStyle="natural"(기본)은 참조 이미지 원화/비율 유지, 부드러운 미세 움직임, 안정적인 카메라로 부자연스러운 변형을 줄인다.
 */
export function buildVideoPrompt({
  prompt,
  koreanDialogue,
  koreanDialogueChance = 0.8,
  forceDialogue,
  motionStyle = "natural",
  ambientAudio = "gentle natural breeze and soft atmospheric ambience",
  sanitizePolicy = true,
  randomFn = Math.random
}) {
  const rawBase = String(prompt ?? "").trim();
  if (!rawBase) {
    throw new Error("prompt 매개변수가 필요합니다.");
  }

  const rawChance = Number(koreanDialogueChance ?? 0.8);
  const clampedChance = Number.isFinite(rawChance) ? Math.max(0, Math.min(1, rawChance)) : 0.8;
  const roll = randomFn();
  const includeDialogue = typeof forceDialogue === "boolean" ? forceDialogue : roll < clampedChance;

  let basePrompt = rawBase;
  let sanitizedTerms = [];
  if (sanitizePolicy) {
    const res = sanitizePolicyTerms(basePrompt);
    basePrompt = res.text;
    sanitizedTerms = res.replacements;
  }

  const consistencyRule =
    "Preserve the exact character identity, facial features, outfit, proportions, and art style from the reference image cleanly without morphing or distortion.";
  const motionDirective = motionStyle === "dynamic"
    ? "Smooth fluid animation with lively movement, expressive hair and fabric motion, and cinematic camera flow."
    : "Subtle, natural, fluid motion: gentle breathing, soft natural blinking, smooth unhurried hair and fabric sway in a mild breeze, gracefully drifting petals/particles, and a steady camera with clean frame-to-frame consistency.";

  let selectedDialogue = null;
  let finalPrompt = "";

  if (includeDialogue) {
    const customLine = String(koreanDialogue ?? "").trim();
    selectedDialogue = customLine || DEFAULT_KOREAN_DIALOGUE_POOL[Math.floor(randomFn() * DEFAULT_KOREAN_DIALOGUE_POOL.length)];
    finalPrompt = `${basePrompt}. ${consistencyRule} ${motionDirective} The character maintains a natural, relaxed expression with gentle, accurate lip-sync and speaks naturally in clear Korean voice: "${selectedDialogue}". Audio: ${ambientAudio}.`;
  } else {
    finalPrompt = `${basePrompt}. ${consistencyRule} ${motionDirective} No spoken dialogue. Audio: ${ambientAudio}.`;
  }

  return {
    finalPrompt,
    includeDialogue,
    koreanDialogueChance: clampedChance,
    motionStyle,
    roll,
    selectedDialogue,
    sanitizedTerms
  };
}

export function resolveImageGenerationPlan({
  taskType = "composite",
  count = 4,
  aspectRatio,
  aspectRatios
} = {}) {
  const normalizedTaskType = taskType === "rhythm_jacket" ? "rhythm_jacket" : "composite";
  const rawCount = Number(count ?? 4);
  const countPerBatch = Number.isFinite(rawCount) ? Math.max(1, Math.min(4, Math.round(rawCount))) : 4;
  let ratios;
  if (Array.isArray(aspectRatios) && aspectRatios.length > 0) {
    ratios = aspectRatios.map(r => String(r).trim()).filter(Boolean);
  } else if (normalizedTaskType === "rhythm_jacket") {
    ratios = aspectRatio ? [String(aspectRatio).trim()] : ["16:9", "1:1"];
  } else {
    ratios = [aspectRatio ? String(aspectRatio).trim() : "16:9"];
  }
  const batches = ratios.map(r => ({ aspectRatio: r, count: countPerBatch }));
  return {
    taskType: normalizedTaskType,
    countPerBatch,
    batches,
    totalCount: batches.reduce((acc, b) => acc + b.count, 0)
  };
}

/**
 * [이미지 합성 / 리듬게임 자켓 전용]
 * 로컬 이미지 업로드(선택) + 소재 칩 첨부 + 작업 유형별 기본 비율·개수 적용 후 생성 제출.
 * - composite: 기본 16:9 x4 (4장)
 * - rhythm_jacket: 기본 16:9 x4 + 1:1 x4 (직사각형 4장 + 정사각형 4장, 총 8장)
 */
export async function handleFlowGenerateImage(args = {}, flow = FLOW) {
  const {
    prompt,
    taskType = "composite",
    files,
    referenceAssets,
    count = 4,
    aspectRatio,
    aspectRatios,
    model,
    resolution,
    neutralNames = true,
    stripMetadata = true,
    sanitizePolicy = true,
    submit = true
  } = args;

  const rawPrompt = String(prompt ?? "").trim();
  if (!rawPrompt) throw new Error("prompt 매개변수가 필요합니다.");

  let finalPrompt = rawPrompt;
  let sanitizedTerms = [];
  if (sanitizePolicy && typeof sanitizePolicyTerms === "function") {
    const res = sanitizePolicyTerms(rawPrompt);
    finalPrompt = res.text;
    sanitizedTerms = res.replacements;
  }

  const plan = resolveImageGenerationPlan({ taskType, count, aspectRatio, aspectRatios });

  let uploadedAssets = [];
  let assetsToAttach = Array.isArray(referenceAssets) ? [...referenceAssets] : [];

  if (Array.isArray(files) && files.length > 0) {
    const uploadRes = await flow.upload({ files, neutralNames, stripMetadata });
    const parsed = JSON.parse(uploadRes.content[0].text);
    uploadedAssets = parsed.uploadedAssets || [];
    if (assetsToAttach.length === 0) {
      assetsToAttach = uploadedAssets.map(a => a.uploadedName);
    }
    await new Promise(r => setTimeout(r, 1500));
  }

  let failure = null;
  const batchResults = [];
  for (let idx = 0; idx < plan.batches.length; idx++) {
    const batch = plan.batches[idx];
    const settingsRes = await flow.configure({
      mode: "image",
      model,
      resolution,
      aspectRatio: batch.aspectRatio,
      count: batch.count
    });
    let settingsInfo = null;
    try { settingsInfo = JSON.parse(settingsRes.content[0].text); } catch { settingsInfo = null; }

    let attachedAssets = [];
    if (assetsToAttach.length > 0) {
      attachedAssets = await flow.attach(assetsToAttach);
    }

    const typeRes = await flow.type({
      selector: ".ProseMirror",
      text: finalPrompt,
      submit,
      sanitizePolicy: false
    });

    batchResults.push({
      aspectRatio: batch.aspectRatio,
      count: batch.count,
      settings: settingsInfo,
      attachedAssets,
      flowTypeResult: typeRes
    });
    failure = replyError(typeRes);
    if (failure) break;

    if (submit && idx < plan.batches.length - 1) {
      await new Promise(r => setTimeout(r, 1500));
    }
  }

  const ratioSummary = plan.batches.map(b => `${b.aspectRatio} x${b.count}`).join(" + ");
  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: failure ? "error" : "success",
        message: `[${plan.taskType === "rhythm_jacket" ? "리듬게임 자켓" : "이미지 합성"}] ` + (failure
          ? `${batchResults.length}번째 묶음(${batchResults.at(-1).aspectRatio})에서 멈췄습니다: ${failure}`
          : submit
            ? `${ratioSummary} (총 ${plan.totalCount}장) 생성을 시작했습니다.`
            : `설정 및 프롬프트 입력을 완료했습니다 (${ratioSummary}).`),
        taskType: plan.taskType,
        countPerBatch: plan.countPerBatch,
        totalCount: plan.totalCount,
        batches: batchResults,
        uploadedAssets,
        sanitizedTerms,
        finalPrompt
      }, null, 2)
    }]
  };
}

/**
 * (선택) 로컬 이미지 업로드 + 소재 칩 첨부 + 동영상 4개(기본) 설정 + 한국어 대사 80% 확률 프롬프트 생성 및 제출
 */
export async function handleFlowGenerateVideo(args = {}, flow = FLOW) {
  const {
    prompt,
    files,
    referenceAssets,
    count = 4,
    aspectRatio = "16:9",
    resolution = "720p",
    videoSource = "ingredients",
    model,
    koreanDialogue,
    koreanDialogueChance = 0.8,
    forceDialogue,
    motionStyle = "natural",
    ambientAudio = "gentle natural breeze and soft atmospheric ambience",
    neutralNames = true,
    stripMetadata = true,
    sanitizePolicy = true,
    submit = true
  } = args;

  let uploadedAssets = [];
  let assetsToAttach = Array.isArray(referenceAssets) ? [...referenceAssets] : [];

  if (Array.isArray(files) && files.length > 0) {
    const uploadRes = await flow.upload({ files, neutralNames, stripMetadata });
    const parsed = JSON.parse(uploadRes.content[0].text);
    uploadedAssets = parsed.uploadedAssets || [];
    if (assetsToAttach.length === 0) {
      assetsToAttach = uploadedAssets.map(a => a.uploadedName);
    }
    await new Promise(r => setTimeout(r, 1500));
  }

  const settingsRes = await flow.configure({
    mode: "video",
    videoSource,
    aspectRatio,
    resolution,
    count,
    model
  });
  const settingsInfo = JSON.parse(settingsRes.content[0].text);

  let attachedAssets = [];
  if (assetsToAttach.length > 0) {
    attachedAssets = await flow.attach(assetsToAttach);
  }

  const promptBuild = buildVideoPrompt({
    prompt,
    koreanDialogue,
    koreanDialogueChance,
    forceDialogue,
    motionStyle,
    ambientAudio,
    sanitizePolicy
  });

  const typeRes = await flow.type({
    text: promptBuild.finalPrompt,
    submit,
    sanitizePolicy: false
  });
  const failure = replyError(typeRes);

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: failure ? "error" : "success",
        message: failure ?? (submit
          ? `동영상 ${count}개 생성을 시작했습니다. (한국어 대사 포함: ${promptBuild.includeDialogue ? "예" : "아니오"}, 확률: ${Math.round(promptBuild.koreanDialogueChance * 100)}%)`
          : "동영상 프롬프트 및 설정 입력을 완료했습니다."),
        settings: settingsInfo,
        uploadedAssets,
        attachedAssets,
        includeDialogue: promptBuild.includeDialogue,
        koreanDialogueChance: promptBuild.koreanDialogueChance,
        selectedDialogue: promptBuild.selectedDialogue,
        sanitizedTerms: promptBuild.sanitizedTerms,
        finalPrompt: promptBuild.finalPrompt
      }, null, 2)
    }]
  };
}
