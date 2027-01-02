import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DOWNLOADS_DIR, getActiveWs, sendCdp, safeFileName, nextNumberedName, saveDownload, runWatermarkRemover, isSafeExternalMediaUrl } from "../lib/cdp.mjs";

/** 도구 답을 MCP 형식(JSON 글 한 덩이)으로 감싼다. */
function jsonReply(body) {
  return { content: [{ type: "text", text: JSON.stringify(body, null, 2) }] };
}

/** 이름 관련 인자를 한 번만 풀어 둔다. filenames는 여러 장일 때의 이름, filename은 한 장일 때의 이름이다. */
function readNaming(args, defaultPrefix) {
  return {
    filenames: args?.filenames || [],
    filename: args?.filename || args?.outputName,
    prefix: args?.prefix || defaultPrefix,
    useTimestamp: args?.useTimestamp === true // 타임스탬프 난수는 명시 요청 시에만
  };
}

/** 저장할 이름을 정한다. chosen은 사용자가 직접 정한 이름인지(같은 이름이면 덮어쓴다)를 뜻한다. */
function pickFileName(naming, index, total, ext) {
  const { filenames, filename, prefix, useTimestamp } = naming;
  const single = total === 1 && filename;
  const basePrefix = filename ? filename.replace(/\.[^.\\/]+$/, "") : prefix;
  let name;
  if (single) {
    name = filename;
  } else if (filenames[index]) {
    name = filenames[index];
  } else if (useTimestamp) {
    name = `${basePrefix}_${Date.now()}_${index + 1}${ext}`;
  } else {
    name = nextNumberedName(DOWNLOADS_DIR, basePrefix, index + 1, ext); // 예: BAD_APPLE_01.png
  }
  name = safeFileName(name);
  if (!name.toLowerCase().endsWith(ext)) name += ext;
  return { name, chosen: Boolean(single || filenames[index]) };
}

function ensureDownloadsDir() {
  if (!existsSync(DOWNLOADS_DIR)) mkdirSync(DOWNLOADS_DIR, { recursive: true });
}

/** 화면의 동영상 주소를 모으는 스크립트. 보이는 동영상이 없으면 썸네일을 하나씩 열어 본다. */
function buildVideoCollectScript(limit) {
  return `(async () => {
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
  })()`
}

const MAX_REDIRECTS = 5;

/**
 * 동영상을 직접 받는다. 넘겨주는 주소(리다이렉트)마다 허용 목록을 다시 확인한다.
 * 받지 못하면 null을 돌려 브라우저 안에서 다시 받게 한다.
 */
async function fetchVideoDirectly(src) {
  let url = src;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let res;
    try {
      res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30000) });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      await res.body?.cancel().catch(() => {});
    } catch {
      return null;
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location || hop === MAX_REDIRECTS) return null;
    let next;
    try {
      next = new URL(location, url).toString();
    } catch {
      return null;
    }
    if (!isSafeExternalMediaUrl(next)) throw new Error(`허용되지 않는 리다이렉트 대상입니다: ${next}`);
    url = next;
  }
  return null;
}

/** 브라우저 안에서 받아 base64로 넘겨받는다(blob: 주소이거나 직접 받기에 실패했을 때). */
async function fetchVideoInPage(ws, src) {
  const b64Res = await sendCdp(ws, "Runtime.evaluate", {
    expression: `(async () => {
      const res = await fetch(${JSON.stringify(src)}, { signal: AbortSignal.timeout(60000) });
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
  return Buffer.from(b64, "base64");
}

async function fetchVideo(ws, src) {
  const isBlobUrl = typeof src === "string" && src.startsWith("blob:");
  if (!isBlobUrl && !isSafeExternalMediaUrl(src)) {
    throw new Error(`허용되지 않는 동영상 URL입니다: ${src}`);
  }
  return (isBlobUrl ? null : await fetchVideoDirectly(src)) ?? fetchVideoInPage(ws, src);
}

export async function handleFlowDownloadVideos(args = {}) {
  const ws = await getActiveWs();
  const naming = readNaming(args, "Flow_Video");
  const limit = Math.max(1, Math.min(100, Math.round(Number(args?.limit) || 20)));
  ensureDownloadsDir();

  const evalRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: buildVideoCollectScript(limit),
    returnByValue: true,
    awaitPromise: true
  }, Math.min(300000, 20000 + limit * 11000)); // 썸네일 하나에 최대 약 10.6초(열기 6.25 + 돌아오기 4.3)

  const collected = evalRes?.result?.value || [];
  if (!Array.isArray(collected) || collected.length === 0) {
    return jsonReply({ status: "warning", message: "다운로드할 동영상을 화면에서 찾지 못했습니다." });
  }

  const savedFiles = [];
  const errors = [];
  for (let i = 0; i < Math.min(collected.length, limit); i++) {
    const item = collected[i];
    try {
      const buf = await fetchVideo(ws, item.src);
      const { name, chosen } = pickFileName(naming, i, collected.length, ".mp4");
      const saved = await saveDownload(DOWNLOADS_DIR, name, buf, chosen, savedFiles.map(f => f.name));
      savedFiles.push({ name: saved, path: join(DOWNLOADS_DIR, saved), width: item.width, height: item.height, sizeBytes: buf.length });
    } catch (e) {
      errors.push({ index: i, src: item.src, error: e.message });
    }
  }

  return jsonReply({
    status: savedFiles.length > 0 ? "success" : "warning",
    message: `${savedFiles.length}개의 동영상을 저장했습니다.`,
    downloadsDir: DOWNLOADS_DIR,
    downloadedCount: savedFiles.length,
    savedFiles,
    errors: errors.length > 0 ? errors : undefined
  });
}

/**
 * 화면의 이미지를 PNG(base64)로 뽑는 스크립트.
 * 상세 편집 화면(/edit/)에서는 상단 네비게이션 레일 썸네일(20+장)이 딸려오지 않도록
 * 기본적으로 현재 편집 중인 최신 메인 이미지(flow-editor-history-step-image img)만 추출한다.
 */
function buildImageExtractScript(limit, includeAll) {
  return `(async () => {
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
  })()`
}

/** 워터마크를 지운다. 파일마다 python을 새로 띄우면 장당 약 1초가 더 걸려 한 번에 넘긴다. */
async function removeWatermarks(files, deleteOriginal) {
  try {
    const res = await runWatermarkRemover(files.map(f => f.path), false, deleteOriginal);
    const list = Array.isArray(res?.results) ? res.results : [];
    return files.map((f, i) => ({ name: f.name, path: f.path, result: list[i] ?? res }));
  } catch (err) {
    return files.map(f => ({ name: f.name, path: f.path, error: err.message }));
  }
}

export async function handleFlowDownloadImages(args) {
  const ws = await getActiveWs();
  const naming = readNaming(args, "Flow_Image");
  const limit = Math.max(1, Math.min(200, Math.round(Number(args?.limit) || 50)));
  const deleteOriginal = args?.deleteOriginal !== false; // 기본값 true (워터마크 원본 삭제)
  const includeAll = args?.includeAll === true; // 상세 편집 화면에서도 전체 레일 이미지 다운로드 시 true
  const skipWatermarkRemoval = args?.skipWatermarkRemoval === true;
  ensureDownloadsDir();

  const evalRes = await sendCdp(ws, "Runtime.evaluate", {
    expression: buildImageExtractScript(limit, includeAll),
    returnByValue: true,
    awaitPromise: true
  }, Math.min(180000, 20000 + limit * 2000));

  const extracted = evalRes?.result?.value || [];
  if (!Array.isArray(extracted) || extracted.length === 0) {
    return jsonReply({ status: "warning", message: "다운로드할 고화질 이미지를 화면에서 찾지 못했습니다." });
  }

  const downloadedFiles = [];
  for (const item of extracted) {
    if (!item.b64) continue;
    const { name, chosen } = pickFileName(naming, item.index, extracted.length, ".png");
    // autoNamed: 다른 도구가 지은 이름이라 같은 이름이 있으면 덮어쓰지 않고 번호를 붙인다
    const saved = await saveDownload(DOWNLOADS_DIR, name, Buffer.from(item.b64, "base64"), !args?.autoNamed && chosen, downloadedFiles.map(f => f.name));
    downloadedFiles.push({
      path: join(DOWNLOADS_DIR, saved),
      name: saved,
      width: item.width,
      height: item.height,
      transparentRatio: item.transparentRatio ?? 0
    });
  }

  if (downloadedFiles.length === 0) {
    const errors = extracted.filter(e => e.error).map(e => `[${e.index}] ${e.error}`);
    return jsonReply({
      status: "warning",
      message: "화면에서 이미지를 추출했으나 저장 가능한 이미지 데이터가 없습니다.",
      extractedCount: extracted.length,
      errors: errors.length > 0 ? errors : undefined
    });
  }

  const inpaintResults = skipWatermarkRemoval ? [] : await removeWatermarks(downloadedFiles, deleteOriginal);

  return jsonReply({
    status: "success",
    message: skipWatermarkRemoval
      ? `${downloadedFiles.length}장의 이미지를 다운로드했습니다 (워터마크 제거 생략).`
      : `${downloadedFiles.length}장의 이미지를 에이전트가 지정한 파일명으로 다운로드하고 워터마크 인페인팅 복원을 완료했습니다.`,
    downloadsDir: DOWNLOADS_DIR,
    downloadedCount: downloadedFiles.length,
    savedFiles: downloadedFiles.map(d => d.name),
    fileDetails: downloadedFiles,
    inpaintResults
  });
}
