import { resolveAssetCandidates } from "../safety.mjs";
import { uploadedAssetAliases, getActiveWs, sendCdp } from "../lib/cdp.mjs";

export async function attachReferenceAssets(names) {
  const ws = await getActiveWs();
  const results = [];
  for (const name of names) {
    const candidates = resolveAssetCandidates(name, uploadedAssetAliases);
    const script = `(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const want = ${JSON.stringify(String(name))};
      const candidates = ${JSON.stringify(candidates)};
      const trigger = document.querySelector('button[aria-label="프롬프트 상자에 소재 추가"]') || document.querySelector('button.add-menu-trigger');
      if (!trigger) return { name: want, ok: false, error: '소재 추가 버튼 없음' };
      // 프롬프트 상자(= .ProseMirror와 소재 추가 버튼을 함께 품은 조상) 안의 이미지 칩 수
      const composer = () => { let e = document.querySelector('.ProseMirror'); while (e && !e.contains(trigger)) e = e.parentElement; return e; };
      const chipCount = () => { const c = composer(); return c ? c.querySelectorAll('img').length : -1; };
      const before = chipCount();
      trigger.click();
      let item = null;
      let matchedAs = null;
      for (let i = 0; i < 20 && !item; i++) {
        await sleep(250);
        const cands = Array.from(document.querySelectorAll('button.asset-item, .asset-list-viewport button, .asset-list-viewport [role="option"]'));
        for (const q of candidates) {
          item = cands.find(b => (b.innerText || '').includes(q));
          if (item) { matchedAs = q; break; }
        }
      }
      if (!item) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return { name: want, ok: false, error: '소재 목록에서 이름을 못 찾음' }; }
      item.click();
      // 2026-12-02 실측: 항목을 JS click하면 미리보기 없이 바로 칩이 붙는다. 안 붙었을 때만 "프롬프트에 추가"를 누른다.
      for (let i = 0; i < 8; i++) { await sleep(250); if (chipCount() > before) return { name: want, matchedAs, ok: true, chips: chipCount(), via: 'item' }; }
      const add = Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').trim() === '프롬프트에 추가');
      if (!add) return { name: want, matchedAs, ok: chipCount() > before, chips: chipCount(), error: '칩이 늘지 않았고 "프롬프트에 추가" 버튼도 없음' };
      add.click();
      await sleep(600);
      return { name: want, matchedAs, ok: chipCount() > before, chips: chipCount(), via: 'add-button' };
    })()`;
    const res = await sendCdp(ws, "Runtime.evaluate", { expression: script, returnByValue: true, awaitPromise: true });
    results.push(res?.result?.value ?? { name, ok: false, error: "evaluate 실패" });
  }
  return results;
}

const RESOLUTION_LABELS = { "1K": "1K", "2K": "2K", "360P": "360p", "720P": "720p" };
const THINKING_LABELS = { low: "낮음", "낮음": "낮음", medium: "보통", "보통": "보통", high: "높음", "높음": "높음" };
const MODE_LABELS = { image: "이미지", video: "동영상" };
const VIDEO_SOURCE_LABELS = { frames: "프레임", ingredients: "소재" };

const labelOf = (table, key) => (typeof key === "string" && Object.hasOwn(table, key) ? [table[key]] : []);
const trimmed = (value) => (value ? String(value).trim() : "");

/** 생성 개수(1~4)를 화면의 버튼 이름(x1~x4)으로 바꾼다. 숫자가 아니면 건드리지 않는다. */
function countLabel(count) {
  if (count === undefined || count === null || !Number.isFinite(Number(count))) return [];
  return [`x${Math.max(1, Math.min(4, Math.round(Number(count))))}`];
}

/** 모델을 고른 뒤에 눌러야 하는 버튼 이름들(모델에 따라 1K/2K 같은 버튼이 새로 나온다). */
function postModelLabels({ videoSource, resolution, thinkingLevel, count }) {
  return [
    ...labelOf(VIDEO_SOURCE_LABELS, videoSource),
    ...labelOf(RESOLUTION_LABELS, trimmed(resolution).toUpperCase()),
    ...labelOf(THINKING_LABELS, trimmed(thinkingLevel).toLowerCase()),
    ...countLabel(count)
  ];
}

/** 설정 창을 열어 모드 → 모델 → 화면 비율 → 나머지 순서로 맞추는 스크립트. */
function buildSettingsScript({ modeRadios, postModelRadios, model, normRatio }) {
  return `(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const trigger = document.querySelector('button[aria-label="설정 트리거"]') || document.querySelector('button.settings-trigger-button');
    if (!trigger) return { success: false, error: '설정 트리거 버튼을 찾을 수 없습니다.' };

    const isOpen = () => !!document.querySelector('.cdk-overlay-pane button[role="radio"]');
    if (!isOpen()) {
      trigger.click();
      for (let i = 0; i < 15 && !isOpen(); i++) await sleep(100);
    }
    if (!isOpen()) return { success: false, error: '설정 팝오버가 열리지 않았습니다.' };

    const applied = [];
    const skipped = [];

    const clickRadios = async (labels) => {
      for (const label of labels) {
        const radios = Array.from(document.querySelectorAll('.cdk-overlay-pane button[role="radio"]'));
        const norm = (b) => (b.innerText || '').trim().replace(/\\s+/g, ' ');
        const btn =
          radios.find(b => norm(b) === label) ||
          radios.find(b => norm(b).endsWith(' ' + label)) ||
          radios.find(b => norm(b).includes(label));
        if (!btn) {
          skipped.push({ label, reason: '버튼 없음' });
          continue;
        }
        if (btn.getAttribute('aria-checked') === 'true') {
          applied.push({ label, changed: false });
        } else {
          btn.click();
          await sleep(220);
          applied.push({ label, changed: true });
        }
      }
    };

    // 1) 모드(이미지/동영상) 먼저 적용
    await clickRadios(${JSON.stringify(modeRadios)});

    // 2) 모델 선택 (Nano Banana 3 선택 시 1K/2K 라디오 버튼이 동적으로 렌더링됨)
    const wantModel = ${JSON.stringify(model ? String(model) : null)};
    let modelResult = null;
    if (wantModel) {
      const modelTrigger = document.querySelector('.cdk-overlay-pane button[aria-label="모델 제품군 선택"]');
      if (modelTrigger) {
        const currentModelText = (modelTrigger.innerText || '').trim().replace(/\\s+/g, ' ');
        if (currentModelText.toLowerCase().includes(wantModel.toLowerCase())) {
          modelResult = { selected: currentModelText, changed: false };
        } else {
          modelTrigger.click();
          await sleep(300);
          const menuItems = Array.from(document.querySelectorAll('.cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="option"], .cdk-overlay-pane [role="menuitemradio"]'));
          const target = menuItems.find(el => el !== modelTrigger && (el.innerText || '').toLowerCase().includes(wantModel.toLowerCase()));
          if (target) {
            target.click();
            await sleep(350);
            modelResult = { selected: (target.innerText || '').trim().replace(/\\s+/g, ' '), changed: true };
          } else {
            modelResult = {
              error: '일치하는 모델을 찾지 못함: ' + wantModel,
              available: menuItems.map(el => (el.innerText || '').trim().replace(/\\s+/g, ' ')).filter(Boolean)
            };
          }
        }
      } else {
        modelResult = { error: '모델 선택 버튼을 찾지 못함' };
      }
    }

    // 3) 화면 비율 선택 (동영상 모드는 radio 버튼, 이미지 모드는 "가로세로 비율" 드롭다운 메뉴)
    const wantRatio = ${JSON.stringify(normRatio)};
    let aspectRatioResult = null;
    if (wantRatio) {
      const norm = (el) => (el.innerText || '').trim().replace(/\\s+/g, ' ');
      const radios = Array.from(document.querySelectorAll('.cdk-overlay-pane button[role="radio"]'));
      const ratioRadio =
        radios.find(b => norm(b) === wantRatio) ||
        radios.find(b => norm(b).endsWith(' ' + wantRatio)) ||
        radios.find(b => norm(b).includes(wantRatio));
      if (ratioRadio) {
        if (ratioRadio.getAttribute('aria-checked') === 'true') {
          applied.push({ label: wantRatio, changed: false });
          aspectRatioResult = { selected: wantRatio, via: 'radio', changed: false };
        } else {
          ratioRadio.click();
          await sleep(220);
          applied.push({ label: wantRatio, changed: true });
          aspectRatioResult = { selected: wantRatio, via: 'radio', changed: true };
        }
      } else {
        const ratioTrigger = document.querySelector('.cdk-overlay-pane button[aria-label^="가로세로 비율"]');
        if (ratioTrigger) {
          const curLabel = (ratioTrigger.getAttribute('aria-label') || '') + ' ' + norm(ratioTrigger);
          if (curLabel.includes(wantRatio)) {
            applied.push({ label: wantRatio, changed: false });
            aspectRatioResult = { selected: norm(ratioTrigger), via: 'dropdown', changed: false };
          } else {
            ratioTrigger.click();
            await sleep(300);
            const menuItems = Array.from(document.querySelectorAll('.cdk-overlay-pane [role="menuitemradio"], .cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="option"]'));
            const target =
              menuItems.find(el => norm(el) === wantRatio) ||
              menuItems.find(el => norm(el).startsWith(wantRatio + ' ')) ||
              menuItems.find(el => norm(el).includes(wantRatio));
            if (target) {
              const selectedText = norm(target);
              target.click();
              await sleep(300);
              applied.push({ label: wantRatio, changed: true });
              aspectRatioResult = { selected: selectedText, via: 'dropdown', changed: true };
            } else {
              skipped.push({ label: wantRatio, reason: '비율 메뉴 항목 없음' });
              aspectRatioResult = {
                error: '일치하는 비율을 찾지 못함: ' + wantRatio,
                available: menuItems.map(el => norm(el)).filter(Boolean)
              };
            }
          }
        } else {
          skipped.push({ label: wantRatio, reason: '비율 버튼 없음' });
          aspectRatioResult = { error: '가로세로 비율 버튼을 찾지 못함' };
        }
      }
    }

    // 4) 모델 종속 옵션 포함 나머지 라디오(1K/2K, 360p/720p, 프레임/소재, x1~x4) 적용
    await clickRadios(${JSON.stringify(postModelRadios)});

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(150);

    return {
      success: true,
      applied,
      skipped,
      modelResult,
      aspectRatioResult,
      currentSummary: (trigger.innerText || '').trim().replace(/\\s+/g, ' ')
    };
  })()`;
}

export async function handleFlowConfigureSettings(args = {}) {
  const ws = await getActiveWs();
  const res = await sendCdp(ws, "Runtime.evaluate", {
    expression: buildSettingsScript({
      modeRadios: labelOf(MODE_LABELS, args.mode),
      postModelRadios: postModelLabels(args),
      model: args.model,
      normRatio: args.aspectRatio ? String(args.aspectRatio).trim() : null
    }),
    returnByValue: true,
    awaitPromise: true
  });

  return {
    content: [{
      type: "text",
      text: JSON.stringify(res?.result?.value ?? { success: false, error: "설정 evaluate 실패" }, null, 2)
    }]
  };
}
