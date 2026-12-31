#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Google Flow / Imagen 생성 이미지 워터마크 자동 감지 & 인페인팅 복원 스크립트
우하단 구석의 Google DeepMind 4-point star(별) 및 AI 캡슐 워터마크를 정밀하게 찾아
OpenCV cv2.inpaint(TELEA)로 원본 디테일을 손상 없이 자연스럽게 복원합니다.
"""

import sys
import os
import json
import shutil
import argparse
from functools import lru_cache
from pathlib import Path
import cv2
import numpy as np

# ---------------------------------------------------------------------------
# 워터마크 감지 (2026-11-28 재작성)
#
# 실측 샘플 41장(Flow 프로젝트 7개에서 받은 원본)으로 확인한 사실 — 기준 가로 1376px:
#   - 별(4-point astroid, r≈32)은 두 고정 위치 중 하나: 단독 (w-97, h-97) / AI 캡슐과 함께일 때 (w-129, h-129)
#   - "AI" 캡슐은 (w-57, h-50), 약 48x32. 별 없이 캡슐만 붙는 이미지도 있다(Nano Banana 2.1).
#   - 워터마크가 아예 안 보이는 이미지도 많다(흰 배경, 어두운 영상 프레임 등).
#   - 다른 크기(예: 512x288 썸네일)는 가로 비율로 위치·크기가 그대로 줄어든다.
# 예전 방식(밝기 > 120이면 AI 캡슐로 판정, 별은 무조건 칠함)은 밝은 배경에서 거의 항상 오감지해
# 원본 글자(예: "Official Soundtrack")를 지웠다. 그래서 요소마다 따로, 고정 위치에서만, 하이패스
# 밝기 상관으로 판정하고 찾은 요소만 칠한다. 아무것도 못 찾으면 이미지를 건드리지 않는다.
# ---------------------------------------------------------------------------

BASE_W = 1376.0
STAR_R = 32
STAR_P = 0.55
STAR_SPOTS = {"star": (97, 97), "star_with_ai": (129, 129)}
CAPSULE_SPOT = (57, 50)
CAPSULE_HALF = (25, 17)  # 캡슐 반폭/반높이(기준 크기)
SEARCH = 6               # 고정 위치 주변 탐색 반경(기준 px)
STAR_STRONG = 0.45       # 이 이상이면 위치 오차와 상관없이 별로 판정
STAR_WEAK = 0.16         # 이 이상이면서 위치 오차 ≤ 2px면 별로 판정(네온 글자 위 등 복잡한 배경의 별). 워터마크 없는 샘플의 최대가 0.14
CAPSULE_MIN = 0.5
FLAT_STD = 1.5           # 이보다 평평한 영역(흰 배경 등)은 상관 판정을 하지 않음
# 흰색처럼 평평한 배경 위의 별은 안쪽이 배경과 같고 반지름 33~35 테두리만 2px 정도 살짝 어둡다(실측 -3~-4).
# 그래서 상관 대신 "그 고리가 한 바퀴 내내 어두운가"를 본다. 복잡한 배경에서는 쓰지 않음(점·글자에 속기 쉬움).
RING_BG_STD_MAX = 5.0    # 고리 안/밖 배경의 표준편차가 이 이하일 때만
RING_MEDIAN_MAX = -2.0   # 고리 밝기 − 배경 중앙값의 중앙값
RING_FRAC_MIN = 0.5      # 고리 픽셀 중 배경보다 1 이상 어두운 비율

_TPL_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "wm_templates")


def _lightness(img):
    return cv2.cvtColor(img, cv2.COLOR_BGR2LAB)[:, :, 0].astype(np.float32)


def _highpass(img, L=None, sigma=9.0):
    if L is None:
        L = _lightness(img)
    return L - cv2.GaussianBlur(L, (0, 0), max(2.0, float(sigma)))


@lru_cache(maxsize=8)
def _star_template(r, pad=6):
    s = 2 * (r + pad) + 1
    yy, xx = np.mgrid[0:s, 0:s] - (r + pad)
    d = (np.abs(xx) ** STAR_P + np.abs(yy) ** STAR_P) ** (1 / STAR_P)
    return (d <= r).astype(np.float32)


@lru_cache(maxsize=1)
def _capsule_template():
    t = cv2.imread(os.path.join(_TPL_DIR, "ai_capsule_hp.png"), cv2.IMREAD_GRAYSCALE)
    if t is None:
        raise FileNotFoundError("wm_templates/ai_capsule_hp.png 가 없습니다.")
    return t.astype(np.float32)


def _score_at(hp, tpl, cx, cy, search):
    """(cx, cy) 주변 ±search 안에서 템플릿 최대 상관값, 그 위치의 중심 오프셋, 창의 표준편차"""
    th, tw = tpl.shape
    x0 = int(round(cx - tw / 2 - search))
    y0 = int(round(cy - th / 2 - search))
    x1, y1 = x0 + tw + 2 * search, y0 + th + 2 * search
    H, W = hp.shape
    if x0 < 0 or y0 < 0 or x1 > W or y1 > H:
        return -1.0, (0, 0), 0.0
    win = hp[y0:y1, x0:x1]
    t = (tpl - tpl.mean()).astype(np.float32)
    res = cv2.matchTemplate(win, t, cv2.TM_CCOEFF_NORMED)
    _, mx, _, loc = cv2.minMaxLoc(res)
    return float(mx), (loc[0] - search, loc[1] - search), float(win.std())


def _ring_outline_star(L, cx, cy, s):
    """평평한 배경 위 '테두리만 보이는' 별 판정. (판정, 정보) 반환"""
    h, w = L.shape
    R = int(60 * s) + 2
    x0, y0 = int(cx) - R, int(cy) - R
    if x0 < 0 or y0 < 0 or x0 + 2 * R + 1 > w or y0 + 2 * R + 1 > h:
        return False, {}
    win = L[y0:y0 + 2 * R + 1, x0:x0 + 2 * R + 1]
    yy, xx = np.mgrid[0:win.shape[0], 0:win.shape[1]]
    d = (np.abs(xx + x0 - cx) ** STAR_P + np.abs(yy + y0 - cy) ** STAR_P) ** (1 / STAR_P) / s
    ring = (d >= 32.5) & (d < 35.5)
    around = np.concatenate([win[(d >= 22) & (d < 30)], win[(d >= 38) & (d < 46)]])
    bg_sd = float(around.std())
    diff = win[ring] - np.median(around)
    med, frac = float(np.median(diff)), float((diff < -1.0).mean())
    ok = bg_sd <= RING_BG_STD_MAX and med <= RING_MEDIAN_MAX and frac >= RING_FRAC_MIN
    return ok, {"ring_median": round(med, 2), "ring_frac": round(frac, 2), "bg_std": round(bg_sd, 2)}


def detect_watermarks(img):
    """찾은 워터마크 요소 목록. 요소: {kind, cx, cy, score, ...}"""
    h, w = img.shape[:2]
    if h < 16 or w < 16:
        return []
    s = w / BASE_W
    L = _lightness(img)  # LAB 변환은 한 번만
    hp = _highpass(img, L, sigma=9.0 * s)
    search = max(2, int(round(SEARCH * s)))
    interp = cv2.INTER_LINEAR if s > 1.0 else cv2.INTER_AREA
    found = []

    star_tpl = _star_template(STAR_R)
    if star_tpl.shape[0] * s < 3 or star_tpl.shape[1] * s < 3:
        return []
    star = cv2.resize(star_tpl, None, fx=s, fy=s, interpolation=interp)
    # 두 별 위치는 따로 판정한다(한 이미지에 둘 다 찍힌 사례 있음: p5_03)
    for kind, (dx, dy) in STAR_SPOTS.items():
        cx, cy = w - dx * s, h - dy * s
        sc, (ox, oy), sd = _score_at(hp, star, cx, cy, search)
        exact = abs(ox) <= max(2, int(round(2 * s))) and abs(oy) <= max(2, int(round(2 * s)))
        if sd >= FLAT_STD and (sc >= STAR_STRONG or (sc >= STAR_WEAK and exact)):
            found.append({"kind": kind, "cx": cx + ox, "cy": cy + oy, "r": STAR_R * s, "score": round(sc, 3)})
            continue
        ok, info = _ring_outline_star(L, cx, cy, s)
        if ok:  # 흰 배경 등: 테두리만 보이는 별 (2026-11-28 드림모드 실측)
            found.append({"kind": kind, "cx": cx, "cy": cy, "r": STAR_R * s, "score": "ring", "outline": True, **info})

    cap = _capsule_template()
    cap = cv2.resize(cap, None, fx=s, fy=s, interpolation=interp)
    cx, cy = w - CAPSULE_SPOT[0] * s, h - CAPSULE_SPOT[1] * s
    sc, (ox, oy), sd = _score_at(hp, cap, cx, cy, search)
    if sd >= FLAT_STD and sc >= CAPSULE_MIN:
        found.append({"kind": "ai_capsule", "cx": cx + ox, "cy": cy + oy,
                      "rx": CAPSULE_HALF[0] * s, "ry": CAPSULE_HALF[1] * s, "score": round(sc, 3)})
    return found


def _mask_for(img, found):
    h, w = img.shape[:2]
    s = w / BASE_W
    mask = np.zeros((h, w), dtype=np.uint8)
    for f in found:
        if f["kind"].startswith("star"):
            r = f["r"] + (4 * f["r"] / STAR_R if f.get("outline") else max(2.0, 2.0 * s))  # 테두리형은 고리(33~35)까지 덮도록
            # 전체 화면이 아니라 별 주변 사각형만 계산(같은 결과, 1376x768 기준 수십 배 적은 연산)
            x0, x1 = max(0, int(f["cx"] - r) - 1), min(w, int(f["cx"] + r) + 2)
            y0, y1 = max(0, int(f["cy"] - r) - 1), min(h, int(f["cy"] + r) + 2)
            yy, xx = np.mgrid[y0:y1, x0:x1]
            d = (np.abs(xx - f["cx"]) ** STAR_P + np.abs(yy - f["cy"]) ** STAR_P) ** (1 / STAR_P)
            mask[y0:y1, x0:x1][d <= r] = 255
        else:
            rx, ry = int(round(f["rx"])), int(round(f["ry"]))
            cx, cy = int(round(f["cx"])), int(round(f["cy"]))
            cv2.rectangle(mask, (cx - rx + ry, cy - ry), (cx + rx - ry, cy + ry), 255, -1)
            cv2.circle(mask, (cx - rx + ry, cy), ry, 255, -1)
            cv2.circle(mask, (cx + rx - ry, cy), ry, 255, -1)
    if mask.any():
        k = max(3, int(round(5 * s)) | 1)
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        mask = cv2.dilate(mask, kernel, iterations=1)
    return mask


def detect_and_create_watermark_mask(img):
    """
    (mask, detected_type) — 하위 호환용. detected_type:
      "none" | "single_star" | "star_and_ai" | "ai_only" | "two_stars" | "star_with_ai_spot"(캡슐은 안 보이고 별만 129 위치)
    """
    found = detect_watermarks(img)
    kinds = {f["kind"] for f in found}
    has_star = bool(kinds & {"star", "star_with_ai"})
    if not found:
        t = "none"
    elif has_star and "ai_capsule" in kinds:
        t = "star_and_ai"
    elif "ai_capsule" in kinds:
        t = "ai_only"
    elif kinds == {"star", "star_with_ai"}:
        t = "two_stars"
    elif "star_with_ai" in kinds:
        t = "star_with_ai_spot"
    else:
        t = "single_star"
    return _mask_for(img, found), t


def remove_watermark_from_image(input_path, output_path=None, delete_original=False):
    """
    단일 이미지 파일의 워터마크를 제거하고 결과를 저장합니다.
    delete_original=True일 경우 워터마크가 있는 원본 사진을 삭제합니다.
    """
    if not os.path.exists(input_path):
        raise FileNotFoundError(f"파일을 찾을 수 없습니다: {input_path}")

    # 한글 경로 지원을 위해 np.fromfile 사용
    img_data = np.fromfile(input_path, dtype=np.uint8)
    raw_img = cv2.imdecode(img_data, cv2.IMREAD_UNCHANGED)
    if raw_img is None:
        raise ValueError(f"이미지를 디코딩할 수 없습니다: {input_path}")

    # RGBA 투명 채널이 있는 경우 BGR과 Alpha 분리 처리 (Nano Banana 3 트루 투명 PNG 대응)
    has_alpha = raw_img.ndim == 3 and raw_img.shape[2] == 4
    has_transparency = False
    if has_alpha:
        img = raw_img[:, :, :3]
        alpha = raw_img[:, :, 3]
        has_transparency = bool(np.any(alpha < 250))
        # 투명 배경 PNG에서 투명 영역의 숨겨진 RGB 노이즈로 오감지되지 않도록 어두운 배경에 알파 합성해 감지
        if has_transparency:
            a_f = (alpha.astype(np.float32) / 255.0)[:, :, None]
            detect_img = np.clip(img.astype(np.float32) * a_f, 0, 255).astype(np.uint8)
        else:
            detect_img = img
    else:
        img = raw_img if raw_img.ndim == 3 else cv2.cvtColor(raw_img, cv2.COLOR_GRAY2BGR)
        alpha = None
        detect_img = img

    mask, detected_type = detect_and_create_watermark_mask(detect_img)

    # 저장 경로 결정
    if output_path is None:
        if delete_original:
            output_path = input_path
        else:
            p = Path(input_path)
            output_path = str(p.parent / f"{p.stem}_clean{p.suffix}")

    same_file = os.path.normcase(os.path.realpath(input_path)) == os.path.normcase(os.path.realpath(output_path))
    if not same_file and os.path.exists(output_path):
        try:
            same_file = os.path.samefile(input_path, output_path)
        except OSError:
            pass
    if detected_type == "none" and same_file:
        # 워터마크가 없고 제자리 교체면 파일을 다시 쓰지 않는다.
        # (예전에는 다시 인코딩해 덮어써서 JPG는 매번 화질이 깎이고 수정 시각도 바뀌었다)
        return {"status": "success", "input": input_path, "output": output_path,
                "detected_type": detected_type, "has_transparency": has_transparency,
                "original_deleted": False, "rewritten": False}

    # 워터마크가 없으면 픽셀을 건드리지 않는다(동일 확장자 복사 시 재인코딩 없이 원본 바이트 보존)
    ext = os.path.splitext(output_path)[1]
    in_ext = os.path.splitext(input_path)[1]
    if detected_type == "none" and not same_file and in_ext.lower() == ext.lower():
        out_dir = os.path.dirname(os.path.abspath(output_path))
        if out_dir:
            os.makedirs(out_dir, exist_ok=True)
        shutil.copy2(input_path, output_path)
        if delete_original and os.path.exists(input_path):
            try:
                os.remove(input_path)
            except Exception as e:
                print(f"원본 파일 삭제 실패: {e}", file=sys.stderr)
        return {
            "status": "success",
            "input": input_path,
            "output": output_path,
            "detected_type": detected_type,
            "has_transparency": has_transparency,
            "original_deleted": delete_original,
            "rewritten": False
        }
    if detected_type == "none":
        restored = raw_img
    else:
        s = img.shape[1] / BASE_W
        inpaint_r = max(3, int(round(3 * s)))
        inpainted_bgr = cv2.inpaint(img, mask, inpaint_r, cv2.INPAINT_TELEA)
        if has_alpha:
            if has_transparency:
                # 투명 배경 위 워터마크는 알파 채널도 함께 복원해 불투명 얼룩이 남지 않게 한다
                ring_k = max(5, int(round(9 * s)) | 1)
                ring_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ring_k, ring_k))
                ring = cv2.dilate(mask, ring_kernel, iterations=1) & (~mask)
                inpainted_alpha = cv2.inpaint(alpha, mask, inpaint_r, cv2.INPAINT_TELEA)
                if ring.any() and float(np.median(alpha[ring > 0])) <= 5.0:
                    inpainted_alpha[mask > 0] = 0
                    inpainted_bgr[mask > 0] = 0
                restored = cv2.merge([inpainted_bgr, inpainted_alpha])
            else:
                restored = cv2.merge([inpainted_bgr, alpha])
        else:
            restored = inpainted_bgr

    # 임시 파일로 저장 후 원본 교체 또는 저장
    is_success, encoded_img = cv2.imencode(ext if ext else ".png", restored)
    if not is_success:
        raise RuntimeError("이미지 인코딩에 실패했습니다.")

    if not same_file:
        out_dir = os.path.dirname(os.path.abspath(output_path))
        if out_dir:
            os.makedirs(out_dir, exist_ok=True)

    # 원본 파일 교체 모드인 경우: 임시 파일에 쓴 뒤 os.replace로 한 번에 바꾼다
    # (예전처럼 원본을 먼저 지우면 그 사이 실패할 때 원본까지 잃는다)
    if same_file:
        temp_out = f"{output_path}.{os.getpid()}.tmp{ext if ext else '.png'}"
        try:
            with open(temp_out, "wb") as f:
                encoded_img.tofile(f)
            os.replace(temp_out, output_path)
        except Exception:
            if os.path.exists(temp_out):
                try:
                    os.remove(temp_out)
                except OSError:
                    pass
            raise
    else:
        with open(output_path, "wb") as f:
            encoded_img.tofile(f)
        if delete_original and os.path.exists(input_path):
            try:
                os.remove(input_path)
            except Exception as e:
                print(f"원본 파일 삭제 실패: {e}", file=sys.stderr)

    return {
        "status": "success",
        "input": input_path,
        "output": output_path,
        "detected_type": detected_type,
        "original_deleted": delete_original
    }

VALID_EXTS = {".png", ".jpg", ".jpeg", ".webp"}


def process_files(paths, delete_original=False):
    """여러 파일을 한 프로세스에서 처리(MCP flow_download_images가 python을 한 번만 띄우도록). 결과는 입력 순서대로."""
    results = []
    for full_path in paths:
        try:
            results.append(remove_watermark_from_image(full_path, delete_original=delete_original))
        except Exception as e:
            results.append({"status": "error", "file": full_path, "error": str(e)})
    return results


def process_directory(dir_path, delete_original=False):
    """디렉토리 내 모든 이미지 일괄 워터마크 인페인팅 복원 (이미 만든 *_clean.* 결과물은 건너뜀)"""
    paths = []
    for root, _, files in os.walk(dir_path):
        for file in files:
            stem, ext = os.path.splitext(file)
            if ext.lower() in VALID_EXTS and not stem.endswith("_clean"):
                paths.append(os.path.join(root, file))
    return process_files(sorted(paths), delete_original=delete_original)

def main():
    parser = argparse.ArgumentParser(description="Google Flow 이미지 워터마크 제거 인페인팅 도구")
    parser.add_argument("--file", "-f", help="처리할 단일 이미지 파일 경로")
    parser.add_argument("--dir", "-d", help="처리할 디렉토리 경로")
    parser.add_argument("--files", nargs="+", help="처리할 이미지 파일 여러 개 (한 번에 처리)")
    parser.add_argument("--out", "-o", help="출력 파일 경로 (생략 시 원본 대체 또는 _clean 접미사)")
    parser.add_argument("--delete-original", action="store_true", default=False, help="워터마크가 있는 원본 사진 삭제")
    parser.add_argument("--replace", action="store_true", default=False, help="원본 파일을 복원된 이미지로 직접 교체")

    args = parser.parse_args()

    # 파이프로 받는 쪽(MCP, Node)은 UTF-8을 기대한다. Windows 기본(cp949)이면 한글 파일명이 깨지거나 죽는다.
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    delete_orig = args.delete_original or args.replace

    if args.file:
        res = remove_watermark_from_image(args.file, output_path=args.out, delete_original=delete_orig)
        print(json.dumps(res, ensure_ascii=False, indent=2))
    elif args.files:
        res_list = process_files(args.files, delete_original=delete_orig)
        print(json.dumps({"processed_count": len(res_list), "results": res_list}, ensure_ascii=False, indent=2))
    elif args.dir:
        res_list = process_directory(args.dir, delete_original=delete_orig)
        print(json.dumps({"processed_count": len(res_list), "results": res_list}, ensure_ascii=False, indent=2))
    else:
        parser.print_help()

if __name__ == "__main__":
    main()
