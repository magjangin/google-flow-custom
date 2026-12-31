import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DOWNLOADS_DIR, getActiveWs, sendCdp, safeFileName, nextNumberedName, saveDownload, runWatermarkRemover, isSafeExternalMediaUrl } from "../lib/cdp.mjs";

export async function handleFlowDownloadVideos(args = {}) {
  const ws = await getActiveWs();
  const filenames = args?.filenames || [];
  const filename = args?.filename || args?.outputName;
  const prefix = args?.prefix || "Flow_Video";
  const limit = Math.max(1, Math.min(100, Math.round(Number(args?.limit) || 20)));
  const useTimestamp = args?.useTimestamp === true;

  if (!existsSync(DOWNLOADS_DIR)) {
    mkdirSync(DOWNLOADS_DIR, { recursive: true });
  }

  const collectScript = `(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const collected = [];
    const seen = new Set();

    const grabVisibleVideos = () => {
      const vids = Array.from(document.querySelectorAll('video'));
      for (const v of vids) {
        const src = v.currentSrc || v.src || v.querySelector('source')?.src;
        if (src && !seen.has(src)) {
          seen.add(src);
          collected.push({ src, width: v.videoWidth || 0, height: v.videoHeight || 0 });
        }
      }
    };

    grabVisibleVideos();

    if (collected.length === 0) {
      const totalThumbs = Math.min(document.querySelectorAll('img.thumbnail').length, ${limit});
      for (let i = 0; i < totalThumbs; i++) {
        const thumbs = Array.from(document.querySelectorAll('img.thumbnail'));
        const thumb = thumbs[i];
        if (!thumb) break;
        thumb.click();
        let found = null;
        for (let t = 0; t < 25 && !found; t++) {
          await sleep(250);
          const v = document.querySelector('video');
          const src = v && (v.currentSrc || v.src || v.querySelector('source')?.src);
          if (src) {
            found = { src, width: v.videoWidth || 0, height: v.videoHeight || 0 };
          }
        }
        if (found && !seen.has(found.src)) {
          seen.add(found.src);
          collected.push(found);
        }
        history.back();
        for (let t = 0; t < 20 && document.querySelectorAll('img.thumbnail').length < totalThumbs; t++) {
          await sleep(200);
        }
        await sleep(300);
      }
    }

    return collected;
  })()`;

  const evalRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: collectScript,
    returnByValue: true,
    awaitPromise: true
  }, Math.min(300000, 20000 + limit * 11000)); // 썸네일 하나에 최대 약 10.6초(열기 6.25 + 돌아오기 4.3)

  const collected = evalRes?.result?.value || [];
  if (!Array.isArray(collected) || collected.length === 0) {
    return {
      content: [{
        type: "text",
        text: JSON.stringify({ status: "warning", message: "다운로드할 동영상을 화면에서 찾지 못했습니다." }, null, 2)
      }]
    };
  }

  const savedFiles = [];
  const errors = [];
  for (let i = 0; i < Math.min(collected.length, limit); i++) {
    const item = collected[i];
    try {
      let buf = null;
      const isBlobUrl = typeof item.src === "string" && item.src.startsWith("blob:");
      if (!isBlobUrl && !isSafeExternalMediaUrl(item.src)) {
        throw new Error(`허용되지 않는 동영상 URL입니다: ${item.src}`);
      }
      if (!isBlobUrl) {
        try {
          let curUrl = item.src;
          for (let hop = 0; hop <= 5; hop++) {
            const res = await fetch(curUrl, { redirect: "manual", signal: AbortSignal.timeout(30000) });
            if (res.status >= 300 && res.status < 400) {
              const loc = res.headers.get("location");
              await res.body?.cancel().catch(() => {});
              if (!loc || hop === 5) break;
              const nextUrl = new URL(loc, curUrl).toString();
              if (!isSafeExternalMediaUrl(nextUrl)) {
                throw new Error(`허용되지 않는 리다이렉트 대상입니다: ${nextUrl}`);
              }
              curUrl = nextUrl;
              continue;
            }
            if (res.ok) {
              buf = Buffer.from(await res.arrayBuffer());
            } else {
              await res.body?.cancel().catch(() => {});
            }
            break;
          }
        } catch (err) {
          if (err?.message?.includes("허용되지 않는 리다이렉트")) throw err;
          /* Node 직접 fetch 실패 시 브라우저 내부 fetch 폴백 */
        }
      }

      if (!buf) {
        const b64Res = await sendCdp(ws, "Runtime.evaluate", {
          expression: `(async () => {
            const res = await fetch(${JSON.stringify(item.src)}, { signal: AbortSignal.timeout(60000) });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const blob = await res.blob();
            return await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onloadend = () => resolve(String(reader.result).split(',')[1]);
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });
          })()`,
          returnByValue: true,
          awaitPromise: true
        }, 120000);
        const b64 = b64Res?.result?.value;
        if (!b64) throw new Error("브라우저 fetch 실패");
        buf = Buffer.from(b64, "base64");
      }

      const basePrefix = filename ? filename.replace(/\.[^.\\/]+$/, "") : prefix;
      let fname = "";
      if (collected.length === 1 && filename) {
        fname = filename;
      } else if (filenames && filenames[i]) {
        fname = filenames[i];
      } else if (useTimestamp) {
        fname = `${basePrefix}_${Date.now()}_${i + 1}.mp4`;
      } else {
        fname = nextNumberedName(DOWNLOADS_DIR, basePrefix, i + 1, ".mp4");
      }
      fname = safeFileName(fname);
      if (!fname.toLowerCase().endsWith(".mp4")) fname += ".mp4";

      const chosen = Boolean((collected.length === 1 && filename) || filenames[i]);
      fname = await saveDownload(DOWNLOADS_DIR, fname, buf, chosen, savedFiles.map(f => f.name));
      const fullPath = join(DOWNLOADS_DIR, fname);
      savedFiles.push({ name: fname, path: fullPath, width: item.width, height: item.height, sizeBytes: buf.length });
    } catch (e) {
      errors.push({ index: i, src: item.src, error: e.message });
    }
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: savedFiles.length > 0 ? "success" : "warning",
        message: `${savedFiles.length}개의 동영상을 저장했습니다.`,
        downloadsDir: DOWNLOADS_DIR,
        downloadedCount: savedFiles.length,
        savedFiles,
        errors: errors.length > 0 ? errors : undefined
      }, null, 2)
    }]
  };
}

export async function handleFlowDownloadImages(args) {
  const ws = await getActiveWs();
  const filenames = args?.filenames || []; // 에이전트가 직접 지정하는 파일명 배열
  const filename = args?.filename || args?.outputName; // 단일 이미지 파일명 지정 시
  const prefix = args?.prefix || "Flow_Image";
  const limit = Math.max(1, Math.min(200, Math.round(Number(args?.limit) || 50)));
  const deleteOriginal = args?.deleteOriginal !== false; // 기본값 true (워터마크 원본 삭제)
  const useTimestamp = args?.useTimestamp === true; // 타임스탬프 난수는 명시 요청 시에만
  const includeAll = args?.includeAll === true; // 상세 편집 화면에서도 전체 레일 이미지 다운로드 시 true
  const skipWatermarkRemoval = args?.skipWatermarkRemoval === true;

  if (!existsSync(DOWNLOADS_DIR)) {
    mkdirSync(DOWNLOADS_DIR, { recursive: true });
  }

  // 1. 브라우저에서 이미지 base64 추출 스크립트 실행
  // 상세 편집 화면(/edit/)에서는 상단 네비게이션 레일 썸네일(20+장)이 딸려오지 않도록
  // 기본적으로 현재 편집 중인 최신 메인 이미지(flow-editor-history-step-image img)만 추출한다.
  const extractScript = `(async () => {
    const isEditPage = /\\/edit\\//.test(location.pathname);
    let imgs = [];
    if (isEditPage && !${JSON.stringify(includeAll)}) {
      const histImgs = Array.from(document.querySelectorAll('flow-editor-history-step-image img'))
        .filter(i => i.naturalWidth >= 128 && i.naturalHeight >= 128);
      if (histImgs.length > 0) {
        imgs = [histImgs[0]];
      } else {
        imgs = Array.from(document.querySelectorAll('img')).filter(i =>
          !i.closest('flow-navigation-rail-thumbnail') &&
          !i.closest('flow-ingredient-chip') &&
          ((i.naturalWidth >= 512 && i.naturalHeight >= 512) || i.src.includes('/asb/'))
        ).slice(0, 1);
      }
    } else {
      imgs = Array.from(document.querySelectorAll('img')).filter(i =>
        !i.closest('flow-navigation-rail-thumbnail') &&
        ((i.naturalWidth >= 512 && i.naturalHeight >= 512) || i.width >= 512 || i.src.includes('/asb/'))
      );
    }
    const results = [];
    for (let i = 0; i < Math.min(imgs.length, ${limit}); i++) {
      const img = imgs[i];
      const canvas = document.createElement('canvas');
      try {
        canvas.width = img.naturalWidth || 1376;
        canvas.height = img.naturalHeight || 768;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let transparentPixels = 0;
        const totalPixels = canvas.width * canvas.height;
        for (let p = 3; p < data.length; p += 4) {
          if (data[p] < 10) transparentPixels++;
        }
        const b64 = canvas.toDataURL('image/png').split(',')[1];
        results.push({
          index: i,
          width: canvas.width,
          height: canvas.height,
          transparentRatio: totalPixels > 0 ? +(transparentPixels / totalPixels).toFixed(4) : 0,
          b64
        });
      } catch (e) {
        results.push({ index: i, error: e.toString() });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
    return results;
  })()`;

  const evalRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: extractScript,
    returnByValue: true,
    awaitPromise: true
  }, Math.min(180000, 20000 + limit * 2000));

  const extracted = evalRes?.result?.value || [];
  if (!Array.isArray(extracted) || extracted.length === 0) {
    return {
      content: [{
        type: "text",
        text: JSON.stringify({ status: "warning", message: "다운로드할 고화질 이미지를 화면에서 찾지 못했습니다." }, null, 2)
      }]
    };
  }

  const downloadedFiles = [];

  // 2. 에이전트가 설정한 파일명으로 다운로드 폴더에 저장
  for (const item of extracted) {
    if (!item.b64) continue;
    
    let fname = "";
    const basePrefix = filename ? filename.replace(/\.[^.\\/]+$/, "") : prefix;
    if (extracted.length === 1 && filename) {
      fname = filename;
    } else if (filenames && filenames[item.index]) {
      fname = filenames[item.index];
    } else if (useTimestamp) {
      fname = `${basePrefix}_${Date.now()}_${item.index + 1}.png`;
    } else {
      // 난수 없이 직관적인 연번 파일명 (예: BAD_APPLE_01.png)
      fname = nextNumberedName(DOWNLOADS_DIR, basePrefix, item.index + 1, ".png");
    }

    fname = safeFileName(fname);
    if (!fname.toLowerCase().endsWith(".png")) fname += ".png";

    const chosen = !args?.autoNamed && Boolean((extracted.length === 1 && filename) || filenames[item.index]);
    fname = await saveDownload(DOWNLOADS_DIR, fname, Buffer.from(item.b64, "base64"), chosen, downloadedFiles.map(f => f.name));
    const fullPath = join(DOWNLOADS_DIR, fname);
    downloadedFiles.push({
      path: fullPath,
      name: fname,
      width: item.width,
      height: item.height,
      transparentRatio: item.transparentRatio ?? 0
    });
  }

  // 3. 워터마크 인페인팅 복원 스크립트 실행 (워터마크 원본 사진 자동 삭제).
  // 예전에는 파일마다 python을 새로 띄웠다(장당 ~1초 기동). 이제 한 번에 넘긴다.
  if (downloadedFiles.length === 0) {
    const errors = extracted.filter(e => e.error).map(e => `[${e.index}] ${e.error}`);
    return {
      content: [{
        type: "text",
        text: JSON.stringify({
          status: "warning",
          message: "화면에서 이미지를 추출했으나 저장 가능한 이미지 데이터가 없습니다.",
          extractedCount: extracted.length,
          errors: errors.length > 0 ? errors : undefined
        }, null, 2)
      }]
    };
  }

  let inpaintResults = [];
  if (!skipWatermarkRemoval) {
    try {
      const res = await runWatermarkRemover(downloadedFiles.map(f => f.path), false, deleteOriginal);
      const list = Array.isArray(res?.results) ? res.results : [];
      inpaintResults = downloadedFiles.map((f, i) => ({ name: f.name, path: f.path, result: list[i] ?? res }));
    } catch (err) {
      inpaintResults = downloadedFiles.map(f => ({ name: f.name, path: f.path, error: err.message }));
    }
  }

  return {
    content: [{
      type: "text",
      text: JSON.stringify({
        status: "success",
        message: skipWatermarkRemoval
          ? `${downloadedFiles.length}장의 이미지를 다운로드했습니다 (워터마크 제거 생략).`
          : `${downloadedFiles.length}장의 이미지를 에이전트가 지정한 파일명으로 다운로드하고 워터마크 인페인팅 복원을 완료했습니다.`,
        downloadsDir: DOWNLOADS_DIR,
        downloadedCount: downloadedFiles.length,
        savedFiles: downloadedFiles.map(d => d.name),
        fileDetails: downloadedFiles,
        inpaintResults
      }, null, 2)
    }]
  };
}
