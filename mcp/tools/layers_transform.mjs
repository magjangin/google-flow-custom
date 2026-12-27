import { getActiveWs, sendCdp } from "../lib/cdp.mjs";
import { handleFlowClick } from "./basic.mjs";
import { handleFlowDownloadImages } from "./downloads.mjs";
import {
  selectTargetLayer,
  ensureEditPage,
  readSegmentsOnce,
  waitForSegmentsReady,
  clickSegmentBoxByIndex,
  waitForLayerActionComplete
} from "./layers_core.mjs";

export function computeSegmentDragDelta({
  boundsRect,
  tboxRect,
  naturalSize,
  targetX,
  targetY,
  targetXRatio,
  targetYRatio,
  dx,
  dy,
  dxRatio,
  dyRatio,
  anchor = "center"
} = {}) {
  if (!boundsRect || !tboxRect || boundsRect.width <= 0 || boundsRect.height <= 0) {
    throw new Error("유효한 boundsRect와 tboxRect가 필요합니다.");
  }
  const natW = naturalSize?.width > 0 ? naturalSize.width : boundsRect.width;
  const natH = naturalSize?.height > 0 ? naturalSize.height : boundsRect.height;
  const scaleX = boundsRect.width / natW;
  const scaleY = boundsRect.height / natH;

  const isTopLeft = anchor === "top_left";
  const curRefX = isTopLeft ? tboxRect.left : (tboxRect.left + tboxRect.width / 2);
  const curRefY = isTopLeft ? tboxRect.top : (tboxRect.top + tboxRect.height / 2);

  const assertFinite = (val, fieldName) => {
    const n = Number(val);
    if (!Number.isFinite(n)) throw new Error(`유효하지 않은 ${fieldName} 값입니다: ${val}`);
    return n;
  };

  let destRefX = curRefX;
  if (targetXRatio !== undefined && targetXRatio !== null) {
    destRefX = boundsRect.left + assertFinite(targetXRatio, "targetXRatio") * boundsRect.width;
  } else if (targetX !== undefined && targetX !== null) {
    destRefX = boundsRect.left + assertFinite(targetX, "targetX") * scaleX;
  } else if (dxRatio !== undefined && dxRatio !== null) {
    destRefX = curRefX + assertFinite(dxRatio, "dxRatio") * boundsRect.width;
  } else if (dx !== undefined && dx !== null) {
    destRefX = curRefX + assertFinite(dx, "dx") * scaleX;
  }

  let destRefY = curRefY;
  if (targetYRatio !== undefined && targetYRatio !== null) {
    destRefY = boundsRect.top + assertFinite(targetYRatio, "targetYRatio") * boundsRect.height;
  } else if (targetY !== undefined && targetY !== null) {
    destRefY = boundsRect.top + assertFinite(targetY, "targetY") * scaleY;
  } else if (dyRatio !== undefined && dyRatio !== null) {
    destRefY = curRefY + assertFinite(dyRatio, "dyRatio") * boundsRect.height;
  } else if (dy !== undefined && dy !== null) {
    destRefY = curRefY + assertFinite(dy, "dy") * scaleY;
  }

  const screenDx = Math.round(destRefX - curRefX);
  const screenDy = Math.round(destRefY - curRefY);

  const nextCenterX = (tboxRect.left + tboxRect.width / 2) + screenDx;
  const nextCenterY = (tboxRect.top + tboxRect.height / 2) + screenDy;

  return {
    screenDx,
    screenDy,
    targetNaturalCenterX: Math.round((nextCenterX - boundsRect.left) / scaleX),
    targetNaturalCenterY: Math.round((nextCenterY - boundsRect.top) / scaleY),
    targetRatioX: +((nextCenterX - boundsRect.left) / boundsRect.width).toFixed(3),
    targetRatioY: +((nextCenterY - boundsRect.top) / boundsRect.height).toFixed(3)
  };
}

/**
 * 우하단 코너 핸들 드래그로 비율 유지 리사이즈를 수행하기 위한 델타를 계산한다.
 */
export function computeCornerScaleDrag({ tboxRect, scale } = {}) {
  const s = Number(scale);
  if (!Number.isFinite(s) || s <= 0) {
    throw new Error(`유효하지 않은 scale 값입니다: ${scale}`);
  }
  const clamped = Math.max(0.2, Math.min(3.0, s));
  return {
    scale: clamped,
    screenDx: Math.round(tboxRect.width * (clamped - 1)),
    screenDy: Math.round(tboxRect.height * (clamped - 1))
  };
}

/**
 * 회전 핸들 원호 드래그의 시작·중간·끝 좌표를 계산한다.
 */
export function computeRotateDrag({ tboxRect, handleRect, rotateDeg, steps = 12 } = {}) {
  const deg = Number(rotateDeg);
  if (!Number.isFinite(deg)) {
    throw new Error(`유효하지 않은 rotateDeg 값입니다: ${rotateDeg}`);
  }
  const cx = tboxRect.left + tboxRect.width / 2;
  const cy = tboxRect.top + tboxRect.height / 2;
  const hx = handleRect.left + handleRect.width / 2;
  const hy = handleRect.top + handleRect.height / 2;
  const radius = Math.hypot(hx - cx, hy - cy);
  const startAngle = Math.atan2(hy - cy, hx - cx);
  const deltaRad = (deg * Math.PI) / 180;
  const n = Math.max(4, Math.round(steps));
  const points = [];
  for (let i = 0; i <= n; i++) {
    const a = startAngle + (deltaRad * i) / n;
    points.push({
      x: Math.round(cx + radius * Math.cos(a)),
      y: Math.round(cy + radius * Math.sin(a))
    });
  }
  return { rotateDeg: deg, radius: Math.round(radius), points };
}

/**
 * CDP 물리 마우스 직선 드래그를 부드럽게 수행한다.
 */
export async function dispatchSmoothDrag(ws, { startX, startY, endX, endY, steps = 14, stepDelayMs = 18 }) {
  const sx = Math.round(startX);
  const sy = Math.round(startY);
  const ex = Math.round(endX);
  const ey = Math.round(endY);
  const n = Math.max(4, Math.round(steps));

  await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mouseMoved", x: sx, y: sy, button: "none", buttons: 0 });
  await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mousePressed", x: sx, y: sy, button: "left", buttons: 1, clickCount: 1 });
  for (let i = 1; i <= n; i++) {
    const nx = Math.round(sx + ((ex - sx) * i) / n);
    const ny = Math.round(sy + ((ey - sy) * i) / n);
    await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mouseMoved", x: nx, y: ny, button: "left", buttons: 1 });
    await new Promise(r => setTimeout(r, stepDelayMs));
  }
  await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mouseReleased", x: ex, y: ey, button: "left", buttons: 0, clickCount: 1 });
}

/**
 * CDP 물리 마우스 경로(원호 등) 드래그를 수행한다.
 */
export async function dispatchPathDrag(ws, points, stepDelayMs = 20) {
  if (!Array.isArray(points) || points.length < 2) return;
  const first = points[0];
  const last = points[points.length - 1];
  await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mouseMoved", x: first.x, y: first.y, button: "none", buttons: 0 });
  await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mousePressed", x: first.x, y: first.y, button: "left", buttons: 1, clickCount: 1 });
  for (let i = 1; i < points.length; i++) {
    await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mouseMoved", x: points[i].x, y: points[i].y, button: "left", buttons: 1 });
    await new Promise(r => setTimeout(r, stepDelayMs));
  }
  await sendCdp(ws, "Input.dispatchMouseEvent", { type: "mouseReleased", x: last.x, y: last.y, button: "left", buttons: 0, clickCount: 1 });
}

/**
 * 현재 열려 있는 .transform-box 및 .transformer-bounds, 핸들, 안전한 드래그 시작점을 읽는다.
 */
export async function readTransformBoxState(ws) {
  const res = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(() => {
      const bounds = document.querySelector('.transformer-bounds');
      const tbox = document.querySelector('.transform-box');
      const histImg = document.querySelector('flow-editor-history-step-image img');
      if (!bounds || !tbox) return null;
      const bRect = bounds.getBoundingClientRect().toJSON();
      const tRect = tbox.getBoundingClientRect().toJSON();
      const candidates = [
        [tRect.left + tRect.width * 0.5, tRect.top + tRect.height * 0.5],
        [tRect.left + tRect.width * 0.5, tRect.top + tRect.height * 0.75],
        [tRect.left + tRect.width * 0.5, tRect.top + tRect.height * 0.25],
        [tRect.left + tRect.width * 0.3, tRect.top + tRect.height * 0.7],
        [tRect.left + tRect.width * 0.7, tRect.top + tRect.height * 0.7],
        [tRect.left + tRect.width * 0.5, tRect.top + tRect.height * 0.85]
      ];
      let safeDragPoint = null;
      for (const [x, y] of candidates) {
        const hit = document.elementFromPoint(x, y);
        if (hit && (hit === tbox || tbox.contains(hit))) {
          safeDragPoint = { x: Math.round(x), y: Math.round(y) };
          break;
        }
      }
      const cornerBR = Array.from(tbox.querySelectorAll('.corner-handle'))
        .find(h => (h.getAttribute('style') || '').includes('--corner-x: 1') && (h.getAttribute('style') || '').includes('--corner-y: 1'));
      const rotateHandle = tbox.querySelector('.rotate-handle');
      return {
        boundsRect: bRect,
        tboxRect: tRect,
        naturalSize: histImg && histImg.naturalWidth > 0
          ? { width: histImg.naturalWidth, height: histImg.naturalHeight }
          : { width: Math.round(bRect.width), height: Math.round(bRect.height) },
        safeDragPoint,
        cornerBRRect: cornerBR ? cornerBR.getBoundingClientRect().toJSON() : null,
        rotateHandleRect: rotateHandle ? rotateHandle.getBoundingClientRect().toJSON() : null
      };
    })()`,
    returnByValue: true
  });
  return res?.result?.value || null;
}

/**
 * [세그먼트 이동·배치 전용] Nano Banana 3 세그먼트(레이어)를 지정한 좌표(원본 픽셀/0~1 비율/상대 오프셋)로
 * 드래그 이동(및 선택적 크기 조절·회전)한 뒤, 변경사항을 적용해 빈 자리는 자동 인페인팅 복원하고 새 위치에 합성한다.
 * moves 배열을 전달하면 여러 레이어를 한 번에 이동시켜 '변경사항 N개 적용'으로 일괄 반영할 수 있다.
 */
export async function handleFlowMoveLayer(args = {}) {
  const {
    moves,
    layerIndex,
    label,
    occurrence = 1,
    targetX,
    targetY,
    targetXRatio,
    targetYRatio,
    dx,
    dy,
    dxRatio,
    dyRatio,
    anchor = "center",
    scale,
    rotateDeg,
    applyChanges = true,
    wait = true,
    timeoutMs = 90000,
    download = false,
    filename,
    prefix = "Flow_Moved",
    deleteOriginal = true,
    skipWatermarkRemoval = false,
    tileIndex,
    tileQuery
  } = args;

  const moveSpecs = Array.isArray(moves) && moves.length > 0
    ? moves
    : [{
      layerIndex,
      label,
      occurrence,
      targetX,
      targetY,
      targetXRatio,
      targetYRatio,
      dx,
      dy,
      dxRatio,
      dyRatio,
      anchor,
      scale,
      rotateDeg
    }];

  const ws = await getActiveWs();
  await ensureEditPage(ws, { tileIndex, tileQuery });
  const segState = await waitForSegmentsReady(ws, 25000);

  const initialHistRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(document.querySelector('flow-editor-history-step-image img')?.src || '')`,
    returnByValue: true
  });
  const initialHistSrc = initialHistRes?.result?.value || "";

  const moveResults = [];

  for (let i = 0; i < moveSpecs.length; i++) {
    const spec = moveSpecs[i];
    const currentSegs = i === 0 ? segState.layers : (await readSegmentsOnce(ws)).layers;
    const target = selectTargetLayer(currentSegs, {
      layerIndex: spec.layerIndex,
      label: spec.label,
      occurrence: spec.occurrence ?? 1
    });

    await clickSegmentBoxByIndex(ws, target.index);
    await new Promise(r => setTimeout(r, 250));

    let tb = await readTransformBoxState(ws);
    if (!tb || !tb.safeDragPoint) {
      throw new Error(`세그먼트 [${target.index}] (${target.label})의 .transform-box 드래그 시작점을 찾지 못했습니다.`);
    }

    const beforeRect = tb.tboxRect;
    let dragCalc = null;
    let scaleCalc = null;
    let rotateCalc = null;
    let didTransform = false;

    // 1) 좌표 이동 드래그
    const hasMoveParam = [spec.targetX, spec.targetY, spec.targetXRatio, spec.targetYRatio, spec.dx, spec.dy, spec.dxRatio, spec.dyRatio]
      .some(v => v !== undefined && v !== null);
    if (hasMoveParam) {
      dragCalc = computeSegmentDragDelta({
        boundsRect: tb.boundsRect,
        tboxRect: tb.tboxRect,
        naturalSize: tb.naturalSize,
        targetX: spec.targetX,
        targetY: spec.targetY,
        targetXRatio: spec.targetXRatio,
        targetYRatio: spec.targetYRatio,
        dx: spec.dx,
        dy: spec.dy,
        dxRatio: spec.dxRatio,
        dyRatio: spec.dyRatio,
        anchor: spec.anchor || "center"
      });
      if (Math.abs(dragCalc.screenDx) >= 1 || Math.abs(dragCalc.screenDy) >= 1) {
        await dispatchSmoothDrag(ws, {
          startX: tb.safeDragPoint.x,
          startY: tb.safeDragPoint.y,
          endX: tb.safeDragPoint.x + dragCalc.screenDx,
          endY: tb.safeDragPoint.y + dragCalc.screenDy
        });
        await new Promise(r => setTimeout(r, 300));
        didTransform = true;
      }
    }

    // 2) 선택적 크기 조절 (scale)
    if (spec.scale !== undefined && spec.scale !== null && Math.abs(Number(spec.scale) - 1) > 0.01) {
      tb = await readTransformBoxState(ws) || tb;
      if (tb.cornerBRRect) {
        scaleCalc = computeCornerScaleDrag({ tboxRect: tb.tboxRect, scale: spec.scale });
        const hx = Math.round(tb.cornerBRRect.left + tb.cornerBRRect.width / 2);
        const hy = Math.round(tb.cornerBRRect.top + tb.cornerBRRect.height / 2);
        await dispatchSmoothDrag(ws, {
          startX: hx,
          startY: hy,
          endX: hx + scaleCalc.screenDx,
          endY: hy + scaleCalc.screenDy
        });
        await new Promise(r => setTimeout(r, 300));
        didTransform = true;
      }
    }

    // 3) 선택적 회전 (rotateDeg)
    if (spec.rotateDeg !== undefined && spec.rotateDeg !== null && Math.abs(Number(spec.rotateDeg)) > 0.5) {
      tb = await readTransformBoxState(ws) || tb;
      if (tb.rotateHandleRect) {
        rotateCalc = computeRotateDrag({
          tboxRect: tb.tboxRect,
          handleRect: tb.rotateHandleRect,
          rotateDeg: spec.rotateDeg
        });
        await dispatchPathDrag(ws, rotateCalc.points);
        await new Promise(r => setTimeout(r, 300));
        didTransform = true;
      }
    }

    const afterTb = await readTransformBoxState(ws);

    // 4) 드래그 완료 플로팅 바의 '완료'(.cdk-overlay-pane button.done-button) 클릭 → 변경사항 큐 등록
    let doneClick = null;
    if (didTransform) {
      doneClick = await handleFlowClick({ selector: ".cdk-overlay-pane button.done-button" });
      await new Promise(r => setTimeout(r, 350));
    }

    moveResults.push({
      targetLayer: target,
      didTransform,
      dragCalc,
      scaleCalc,
      rotateCalc: rotateCalc ? { rotateDeg: rotateCalc.rotateDeg, radius: rotateCalc.radius } : null,
      beforeRect: { x: Math.round(beforeRect.left), y: Math.round(beforeRect.top), width: Math.round(beforeRect.width), height: Math.round(beforeRect.height) },
      afterRect: afterTb?.tboxRect
        ? { x: Math.round(afterTb.tboxRect.left), y: Math.round(afterTb.tboxRect.top), width: Math.round(afterTb.tboxRect.width), height: Math.round(afterTb.tboxRect.height) }
        : null,
      doneClick
    });
  }

  let applyClick = null;
  let waitResult = null;
  let downloadResult = null;

  if (applyChanges && moveResults.some(r => r.didTransform)) {
    await new Promise(r => setTimeout(r, 300));
    applyClick = await handleFlowClick({ selector: "button.submit-label-button" });

    if (wait) {
      waitResult = await waitForLayerActionComplete(ws, {
        initialHistSrc,
        timeoutMs: Math.min(Math.max(Number(timeoutMs) || 90000, 5000), 180000),
        expectExtractSnackbar: false
      });

      if (download && waitResult.completed) {
        const dlName = filename || `${prefix}_01.png`;
        const dlRes = await handleFlowDownloadImages({
          filename: dlName,
          autoNamed: !filename,
          limit: 1,
          deleteOriginal,
          skipWatermarkRemoval
        });
        try {
          downloadResult = JSON.parse(dlRes.content[0].text);
        } catch {
          downloadResult = dlRes;
        }
      }
    }
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: waitResult?.policyBlocked ? "policy_blocked" : (waitResult?.timedOut ? "timeout" : "success"),
        message: applyChanges
          ? `${moveResults.length}개 세그먼트 이동 및 변경사항 적용을 완료했습니다.`
          : `${moveResults.length}개 세그먼트 이동을 변경사항 큐에 등록했습니다 (미적용 상태).`,
        moveResults,
        ...(applyClick ? { applyClick } : {}),
        ...(waitResult ? { waitResult } : {}),
        ...(downloadResult ? { downloadResult } : {})
      }, null, 2)
    }]
  };
}
