import { detectPolicyBlock } from "../safety.mjs";
import { getActiveWs, sendCdp, detectLayerTaskState } from "../lib/cdp.mjs";

// ================= Layer Separation & Segment Editing (Nano Banana 3) =================
import { handleFlowClick, replyError } from "./basic.mjs";
import { handleFlowDownloadImages } from "./downloads.mjs";

/**
 * 16진수 색상 코드를 #RRGGBB 형식으로 정규화하고 유효성을 검증한다.
 */
export function normalizeHexColor(hexColor) {
  const raw = String(hexColor ?? "").trim();
  if (!raw) throw new Error("hexColor 매개변수가 필요합니다 (예: #FF3366).");
  const stripped = raw.startsWith("#") ? raw.slice(1) : raw;
  let expanded = stripped;
  if (/^[0-9a-fA-F]{3}$/.test(stripped)) {
    expanded = stripped.split("").map(ch => ch + ch).join("");
  }
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
    throw new Error(`유효하지 않은 16진수 색상 코드입니다: ${raw} (예: #FF3366 또는 #F36)`);
  }
  return `#${expanded.toUpperCase()}`;
}

/**
 * 감지된 세그먼트(레이어) 목록에서 layerIndex 또는 label(+occurrence)으로 대상 레이어를 선택한다.
 */
export function selectTargetLayer(layers, { layerIndex, label, occurrence = 1 } = {}) {
  if (!Array.isArray(layers) || layers.length === 0) {
    throw new Error("감지된 레이어(세그먼트)가 없습니다.");
  }
  if (layerIndex !== undefined && layerIndex !== null) {
    const idx = Number(layerIndex);
    const found = layers.find(l => l.index === idx) || layers[idx];
    if (!found) {
      throw new Error(`유효하지 않은 layerIndex입니다: ${layerIndex} (감지된 레이어: 0~${layers.length - 1})`);
    }
    return found;
  }
  const q = String(label ?? "").trim().toLowerCase();
  if (!q) {
    throw new Error("대상 레이어를 지정하려면 layerIndex 또는 label을 입력해야 합니다.");
  }
  const occ = Math.max(1, Math.round(Number(occurrence) || 1));
  const exact = layers.filter(l => String(l.label || "").toLowerCase() === q);
  if (exact.length >= occ) return exact[occ - 1];
  const partial = layers.filter(l => String(l.label || "").toLowerCase().includes(q));
  if (partial.length >= occ) return partial[occ - 1];
  throw new Error(
    `일치하는 레이어를 찾지 못했습니다: label="${label}" (occurrence=${occ}). 사용 가능: ${layers.map(l => `[${l.index}] ${l.label}`).join(", ")}`
  );
}

/**
 * 일괄 레이어 분리(flow_separate_layers) 대상 목록을 필터링·계획한다.
 */
export function planLayerSeparation(layers, {
  layerIndices,
  labels,
  excludeBackground = true,
  maxLayers = 6
} = {}) {
  if (!Array.isArray(layers) || layers.length === 0) return [];
  const cap = Math.max(1, Math.min(12, Math.round(Number(maxLayers) || 6)));

  let selected = [];
  if (Array.isArray(layerIndices) && layerIndices.length > 0) {
    const seen = new Set();
    for (const rawIdx of layerIndices) {
      const idx = Number(rawIdx);
      const item = layers.find(l => l.index === idx) || layers[idx];
      if (item && !seen.has(item.index)) {
        seen.add(item.index);
        selected.push(item);
      }
    }
  } else {
    const wantLabels = Array.isArray(labels) && labels.length > 0
      ? labels.map(s => String(s).trim().toLowerCase()).filter(Boolean)
      : null;

    selected = layers.filter(l => {
      const lbl = String(l.label || "").trim().toLowerCase();
      if (wantLabels) {
        return wantLabels.some(w => lbl === w || lbl.includes(w));
      }
      if (excludeBackground && (lbl === "background" || lbl === "배경")) {
        return false;
      }
      return true;
    });
  }

  return selected.slice(0, cap);
}

/**
 * 프로젝트 그리드 화면이면 이미지 타일을 열어 상세 편집 화면(/edit/)으로 진입한다.
 */
export async function ensureEditPage(ws, { tileIndex, tileQuery } = {}) {
  const checkRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: `({ url: location.href, isEditPage: /\\/edit\\//.test(location.pathname) })`,
    returnByValue: true
  });
  const info = checkRes?.result?.value || {};
  if (info.isEditPage) {
    return { navigated: false, url: info.url };
  }

  // 프로젝트 그리드에서 대상 타일 탐색
  const tileRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(() => {
      const tiles = Array.from(document.querySelectorAll('flow-grid-tile-container'));
      if (tiles.length === 0) return { error: '프로젝트 그리드에서 이미지 타일을 찾지 못했습니다.' };
      const q = ${JSON.stringify(tileQuery ? String(tileQuery).trim().toLowerCase() : null)};
      const idx = ${tileIndex !== undefined && tileIndex !== null ? Number(tileIndex) : "null"};
      let target = null;
      if (idx !== null && Number.isFinite(idx)) {
        target = tiles[idx] || null;
      } else if (q) {
        target = tiles.find(t => (t.getAttribute('aria-label') || '').toLowerCase().includes(q)) || null;
      } else {
        // 기본: 업로드 파일명이 아닌 첫 번째 생성 이미지 타일 우선, 없으면 첫 번째 타일
        target = tiles.find(t => {
          const a = (t.getAttribute('aria-label') || '');
          return a && !/\\.(png|jpg|jpeg|webp|gif)$/i.test(a.trim());
        }) || tiles[0];
      }
      if (!target) return { error: '지정한 조건과 일치하는 이미지 타일이 없습니다.', availableCount: tiles.length };
      target.scrollIntoView({ block: 'center' });
      const r = target.getBoundingClientRect();
      return {
        found: true,
        aria: target.getAttribute('aria-label') || '',
        x: Math.round(r.x + r.width / 2),
        y: Math.round(r.y + r.height / 2)
      };
    })()`,
    returnByValue: true
  });

  const target = tileRes?.result?.value;
  if (!target?.found) {
    throw new Error(target?.error || "상세 편집 화면으로 이동할 이미지 타일을 찾지 못했습니다.");
  }

  await sendCdp(ws, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: target.x,
    y: target.y,
    button: "left",
    clickCount: 1
  });
  await sendCdp(ws, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: target.x,
    y: target.y,
    button: "left",
    clickCount: 1
  });

  // /edit/ URL 전환 대기 (최대 10초)
  const start = Date.now();
  while (Date.now() - start < 10000) {
    await new Promise(r => setTimeout(r, 300));
    const cur = await sendCdp(ws, "Runtime.evaluate", {
      expression: `({ url: location.href, isEditPage: /\\/edit\\//.test(location.pathname) })`,
      returnByValue: true
    });
    if (cur?.result?.value?.isEditPage) {
      return { navigated: true, clickedTile: target.aria, url: cur.result.value.url };
    }
  }
  throw new Error("이미지 타일을 클릭했으나 상세 편집 화면(/edit/)으로 전환되지 않았습니다.");
}

/**
 * 현재 상세 편집 화면의 감지된 세그먼트(레이어) 목록을 읽는다.
 */
export async function readSegmentsOnce(ws) {
  const evalRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(() => {
      const bodyText = document.body ? document.body.innerText : '';
      const isFindingSegments = /세그먼트 찾는 중|Finding segments|Detecting segments/i.test(bodyText);
      const overlay = document.querySelector('flow-segment-overlay, .overlay-container');
      const stageRect = overlay ? overlay.getBoundingClientRect() : null;
      const histImg = document.querySelector('flow-editor-history-step-image img');
      const imageSize = histImg && histImg.naturalWidth > 0
        ? { width: histImg.naturalWidth, height: histImg.naturalHeight }
        : (stageRect ? { width: Math.round(stageRect.width), height: Math.round(stageRect.height) } : null);
      const boxes = Array.from(document.querySelectorAll('button.segment-box'));
      const counts = new Map();
      const layers = boxes.map((b, index) => {
        const label = (b.getAttribute('aria-label') || 'Layer').trim();
        const occ = (counts.get(label) || 0) + 1;
        counts.set(label, occ);
        const r = b.getBoundingClientRect();
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        let centerXRatio = 0.5;
        let centerYRatio = 0.5;
        let naturalX = Math.round(r.x);
        let naturalY = Math.round(r.y);
        let naturalWidth = Math.round(r.width);
        let naturalHeight = Math.round(r.height);
        let naturalCenterX = Math.round(cx);
        let naturalCenterY = Math.round(cy);
        if (stageRect && stageRect.width > 0 && stageRect.height > 0) {
          centerXRatio = +((cx - stageRect.left) / stageRect.width).toFixed(3);
          centerYRatio = +((cy - stageRect.top) / stageRect.height).toFixed(3);
          if (imageSize) {
            const sx = imageSize.width / stageRect.width;
            const sy = imageSize.height / stageRect.height;
            naturalX = Math.round((r.left - stageRect.left) * sx);
            naturalY = Math.round((r.top - stageRect.top) * sy);
            naturalWidth = Math.round(r.width * sx);
            naturalHeight = Math.round(r.height * sy);
            naturalCenterX = Math.round((cx - stageRect.left) * sx);
            naturalCenterY = Math.round((cy - stageRect.top) * sy);
          }
        }
        const horiz = centerXRatio < 0.36 ? '좌' : (centerXRatio > 0.64 ? '우' : '중앙');
        const vert = centerYRatio < 0.36 ? '상' : (centerYRatio > 0.64 ? '하' : '중');
        return {
          index,
          label,
          occurrence: occ,
          x: Math.round(r.x),
          y: Math.round(r.y),
          width: Math.round(r.width),
          height: Math.round(r.height),
          centerX: Math.round(cx),
          centerY: Math.round(cy),
          centerXRatio,
          centerYRatio,
          naturalX,
          naturalY,
          naturalWidth,
          naturalHeight,
          naturalCenterX,
          naturalCenterY,
          region: horiz === '중앙' && vert === '중' ? '정중앙' : (horiz === '중앙' ? vert + '단 중앙' : horiz + vert)
        };
      });
      return {
        url: location.href,
        isEditPage: /\\/edit\\//.test(location.pathname),
        isFindingSegments,
        imageSize,
        layerCount: layers.length,
        layers
      };
    })()`,
    returnByValue: true
  });
  return evalRes?.result?.value || { isEditPage: false, isFindingSegments: false, layerCount: 0, layers: [] };
}

/**
 * 세그먼트 분석이 끝나고 button.segment-box 목록이 채워질 때까지 대기한다.
 */
export async function waitForSegmentsReady(ws, timeoutMs = 25000) {
  const start = Date.now();
  let state = await readSegmentsOnce(ws);
  while (Date.now() - start < timeoutMs) {
    if (state.layerCount > 0 && !state.isFindingSegments) {
      return state;
    }
    await new Promise(r => setTimeout(r, 500));
    state = await readSegmentsOnce(ws);
  }
  return state;
}

/**
 * [레이어 분리] 현재 이미지(또는 그리드에서 지정한 타일)의 자동 감지 세그먼트(레이어) 목록을 조회한다.
 */
export async function handleFlowListLayers(args = {}) {
  const {
    tileIndex,
    tileQuery,
    waitForSegments = true,
    timeoutMs = 25000
  } = args;

  const ws = await getActiveWs();
  const nav = await ensureEditPage(ws, { tileIndex, tileQuery });
  const state = waitForSegments
    ? await waitForSegmentsReady(ws, Math.min(Math.max(Number(timeoutMs) || 25000, 2000), 90000))
    : await readSegmentsOnce(ws);

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: state.layerCount > 0 ? "success" : "warning",
        message: state.layerCount > 0
          ? `${state.layerCount}개의 레이어(세그먼트)가 감지되었습니다.`
          : (state.isFindingSegments ? "세그먼트 분석이 아직 진행 중입니다." : "감지된 레이어(세그먼트)가 없습니다."),
        navigatedFromGrid: nav.navigated,
        ...(nav.clickedTile ? { clickedTile: nav.clickedTile } : {}),
        ...state
      }, null, 2)
    }]
  };
}

/**
 * 팝오버나 오버레이 백드롭이 실제로 열려 있을 때만 ESC로 정리한다.
 * 주의: 아무 오버레이도 없는 /edit/ 화면에서 ESC를 보내면 편집 화면 자체가 닫힐 수 있다.
 */
export async function dismissOverlays(ws) {
  const res = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(() => {
      const hasOverlay = !!document.querySelector('.cdk-overlay-pane, .cdk-overlay-backdrop, .segment-edit-popover');
      if (hasOverlay) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return true;
      }
      return false;
    })()`,
    returnByValue: true
  });
  if (res?.result?.value) {
    await new Promise(r => setTimeout(r, 200));
  }
}

/**
 * 특정 인덱스의 button.segment-box를 물리 클릭해 .segment-edit-popover를 연다.
 */
export async function clickSegmentBoxByIndex(ws, index) {
  await dismissOverlays(ws);

  const locRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(() => {
      const boxes = Array.from(document.querySelectorAll('button.segment-box'));
      const b = boxes[${Number(index)}];
      if (!b) return null;
      const r = b.getBoundingClientRect();
      const x = Math.round(r.x + r.width / 2);
      const y = Math.round(r.y + r.height / 2);
      const hit = document.elementFromPoint(x, y);
      window.__flowSegmentTarget = b;
      return {
        label: b.getAttribute('aria-label') || '',
        x, y,
        hitsTarget: !!hit && (hit === b || b.contains(hit) || hit.contains(b))
      };
    })()`,
    returnByValue: true
  });

  const info = locRes?.result?.value;
  if (!info) throw new Error(`세그먼트 버튼(index=${index})을 찾지 못했습니다.`);

  try {
    if (info.hitsTarget && info.x > 0 && info.y > 0) {
      await sendCdp(ws, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: info.x,
        y: info.y,
        button: "left",
        clickCount: 1
      });
      await sendCdp(ws, "Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: info.x,
        y: info.y,
        button: "left",
        clickCount: 1
      });
    } else {
      await sendCdp(ws, "Runtime.evaluate", {
        expression: `(() => { const el = window.__flowSegmentTarget; delete window.__flowSegmentTarget; if (el) el.click(); })()`
      });
    }
  } finally {
    await sendCdp(ws, "Runtime.evaluate", {
      expression: `delete window.__flowSegmentTarget;`
    }).catch(() => {});
  }

  // .segment-edit-popover 오픈 대기 (최대 4초)
  const start = Date.now();
  while (Date.now() - start < 4000) {
    await new Promise(r => setTimeout(r, 150));
    const pop = await sendCdp(ws, "Runtime.evaluate", {
      expression: `!!document.querySelector('.segment-edit-popover')`,
      returnByValue: true
    });
    if (pop?.result?.value) return info;
  }
  throw new Error(`세그먼트 [${index}] (${info.label}) 클릭 후 편집 팝오버(.segment-edit-popover)가 열리지 않았습니다.`);
}

/**
 * 레이어 작업(추출/배경 삭제/변경사항 적용)이 끝날 때까지 대기한다.
 */
export async function waitForLayerActionComplete(ws, { initialHistSrc = "", timeoutMs = 90000, pollIntervalMs = 1500, expectExtractSnackbar = false } = {}) {
  const start = Date.now();
  let sawBusy = false;
  let lastSnapshot = null;

  while (Date.now() - start < timeoutMs) {
    await new Promise(r => setTimeout(r, pollIntervalMs));
    const evalRes = await sendCdp(ws, "Runtime.evaluate", {
      expression: `(() => {
        const bodyText = document.body ? document.body.innerText : '';
        const snackbar = Array.from(document.querySelectorAll('.mat-mdc-snack-bar-container, [role="status"], [role="alert"]'))
          .map(el => (el.innerText || '').trim())
          .filter(Boolean)
          .join(' | ');
        const hasViewImageBtn = Array.from(document.querySelectorAll('button'))
          .some(b => /이미지 보기|View image/i.test((b.innerText || '').trim()));
        const histImg = document.querySelector('flow-editor-history-step-image img');
        const histSrc = histImg ? histImg.src : '';
        const hasPercent = /\\b\\d{1,2}%/.test(bodyText);
        const hasStop = !!document.querySelector('[aria-label*="중지"], [aria-label*="Stop"]');
        return {
          url: location.href,
          snackbar,
          hasViewImageBtn,
          histSrc,
          hasPercent,
          hasStop,
          bodyTail: bodyText.slice(-600)
        };
      })()`,
      returnByValue: true
    });

    const snap = evalRes?.result?.value || {};
    lastSnapshot = snap;
    const policy = detectPolicyBlock(snap.bodyTail || snap.snackbar || "");
    if (policy.policyBlocked) {
      return { completed: false, policyBlocked: true, ...policy, waitedMs: Date.now() - start, snapshot: snap };
    }

    const layerState = detectLayerTaskState(snap.bodyTail || "", snap.snackbar || "");
    const busy = Boolean(snap.hasPercent || snap.hasStop || layerState.isExtracting);
    if (busy) sawBusy = true;

    if (expectExtractSnackbar && (layerState.isExtractedDone || snap.hasViewImageBtn)) {
      return { completed: true, via: "snackbar_done", waitedMs: Date.now() - start, snapshot: snap };
    }
    if (initialHistSrc && snap.histSrc && snap.histSrc !== initialHistSrc && !busy) {
      return { completed: true, via: "history_updated", waitedMs: Date.now() - start, snapshot: snap };
    }
    if (sawBusy && !busy) {
      return { completed: true, via: "busy_cleared", waitedMs: Date.now() - start, snapshot: snap };
    }
  }

  return { completed: false, timedOut: true, waitedMs: Date.now() - start, snapshot: lastSnapshot };
}

export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** 편집 기록의 맨 위 이미지 주소. 작업이 끝났는지는 이 주소가 바뀌었는지로 안다. */
export async function readHistorySrc(ws) {
  const res = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(document.querySelector('flow-editor-history-step-image img')?.src || '')`,
    returnByValue: true
  });
  return res?.result?.value || "";
}

/** 화면 스크립트를 돌려 { ok: true }가 아니면 멈춘다. */
export async function evaluateStep(ws, expression, fallbackError) {
  const res = await sendCdp(ws, "Runtime.evaluate", { expression, returnByValue: true });
  const value = res?.result?.value;
  if (!value?.ok) throw new Error(value?.error || fallbackError);
  return value;
}

/**
 * 꼭 눌려야 다음으로 갈 수 있는 버튼을 누른다. handleFlowClick은 버튼을 못 찾아도 { success: false }로 답할 뿐이라,
 * 그대로 두면 아무것도 안 한 작업이 성공으로 나간다.
 */
export async function clickStep(selector, what) {
  const reply = await handleFlowClick({ selector });
  if (replyError(reply)) throw new Error(`${what} 버튼을 찾지 못해 작업을 멈췄습니다.`);
  return reply;
}

/** 작업이 끝날 때까지 기다릴 시간(5초~3분, 기본 90초). */
export function actionTimeout(timeoutMs) {
  return Math.min(Math.max(Number(timeoutMs) || 90000, 5000), 180000);
}

/** 화면의 결과 이미지 한 장을 받아 그 답을 객체로 돌려준다. */
export async function downloadResultImage(options) {
  const reply = await handleFlowDownloadImages({ ...options, limit: 1 });
  try {
    return JSON.parse(reply.content[0].text);
  } catch {
    return reply;
  }
}

export function actionStatus(waitResult) {
  if (waitResult?.policyBlocked) return "policy_blocked";
  return waitResult?.timedOut ? "timeout" : "success";
}
