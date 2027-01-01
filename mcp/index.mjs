import {
  handleFlowLaunch,
  handleFlowStatus,
  handleFlowNavigate,
  handleFlowEval,
  handleFlowClick,
  handleFlowType,
  handleFlowUploadMedia,
  handleFlowScreenshot,
  handleFlowGetDownloads,
  handleFlowRemoveWatermarks
} from "./tools/basic.mjs";
import { handleFlowGenerateTypography } from "./tools/typography.mjs";
import { handleFlowConfigureSettings } from "./tools/settings.mjs";
import { handleFlowGenerateImage, handleFlowGenerateVideo } from "./tools/media_gen.mjs";
import { handleFlowDownloadVideos, handleFlowDownloadImages } from "./tools/downloads.mjs";
import { handleFlowListLayers } from "./tools/layers_core.mjs";
import { handleFlowEditLayer, handleFlowSeparateLayers } from "./tools/layers_edit.mjs";
import { handleFlowMoveLayer } from "./tools/layers_transform.mjs";
import { findArgumentError } from "./lib/arguments.mjs";
import { TOOLS } from "./tools/schemas.mjs";

let buffer = "";

process.stdout.on("error", err => {
  if (err?.code === "EPIPE") process.exit(0);
});
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  buffer += chunk;
  const lines = buffer.split("\n");
  buffer = lines.pop(); // 마지막 불완전 라인 유지

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const req = JSON.parse(trimmed);
      handleRpc(req).catch(err => {
        sendResponse(req?.id, { error: { code: -32603, message: err?.message || String(err) } });
      });
    } catch (e) {
      // JSON 파싱 에러 무시
    }
  }
});

process.stdin.on("end", () => {
  const trimmed = buffer.trim();
  buffer = "";
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed);
    handleRpc(req).catch(err => {
      sendResponse(req?.id, { error: { code: -32603, message: err?.message || String(err) } });
    });
  } catch (e) {
    // JSON 파싱 에러 무시
  }
});

async function handleRpc(req) {
  const { id, method, params } = req;
  if (!method) return;

  if (method === "initialize") {
    sendResponse(id, {
      protocolVersion: "2024-11-05",
      capabilities: {
        tools: {}
      },
      serverInfo: {
        name: "google-flow-custom",
        version: "1.3.11"
      }
    });
    return;
  }

  if (method === "notifications/initialized" || method === "initialized") {
    return;
  }

  if (method === "ping") {
    sendResponse(id, {});
    return;
  }

  if (method === "resources/list") {
    sendResponse(id, { resources: [] });
    return;
  }

  if (method === "prompts/list") {
    sendResponse(id, { prompts: [] });
    return;
  }

  if (method === "tools/list") {
    sendResponse(id, { tools: TOOLS });
    return;
  }

  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    try {
      const problem = findArgumentError(TOOLS, name, args);
      if (problem) throw new Error(problem);
      let res;
      switch (name) {
        case "flow_launch": res = await handleFlowLaunch(args); break;
        case "flow_status": res = await handleFlowStatus(args); break;
        case "flow_navigate": res = await handleFlowNavigate(args); break;
        case "flow_eval": res = await handleFlowEval(args); break;
        case "flow_click": res = await handleFlowClick(args); break;
        case "flow_type": res = await handleFlowType(args); break;
        case "flow_upload_media": res = await handleFlowUploadMedia(args); break;
        case "flow_generate_typography": res = await handleFlowGenerateTypography(args); break;
        case "flow_generate_image": res = await handleFlowGenerateImage(args); break;
        case "flow_screenshot": res = await handleFlowScreenshot(args); break;
        case "flow_get_downloads": res = await handleFlowGetDownloads(args); break;
        case "flow_remove_watermarks": res = await handleFlowRemoveWatermarks(args); break;
        case "flow_download_images": res = await handleFlowDownloadImages(args); break;
        case "flow_configure_settings": res = await handleFlowConfigureSettings(args); break;
        case "flow_list_layers": res = await handleFlowListLayers(args); break;
        case "flow_edit_layer": res = await handleFlowEditLayer(args); break;
        case "flow_separate_layers": res = await handleFlowSeparateLayers(args); break;
        case "flow_move_layer": res = await handleFlowMoveLayer(args); break;
        case "flow_generate_video": res = await handleFlowGenerateVideo(args); break;
        case "flow_download_videos": res = await handleFlowDownloadVideos(args); break;
        default:
          throw new Error(`알 수 없는 도구: ${name}`);
      }
      sendResponse(id, res);
    } catch (err) {
      sendResponse(id, {
        content: [{ type: "text", text: `오류 발생: ${err.message}` }],
        isError: true
      });
    }
    return;
  }

  // 지원하지 않는 메소드
  if (id !== undefined) {
    sendResponse(id, { error: { code: -32601, message: "Method not found" } });
  }
}

function sendResponse(id, resultOrObj) {
  if (id === undefined) return;
  const payload = resultOrObj && resultOrObj.error
    ? { jsonrpc: "2.0", id, error: resultOrObj.error }
    : { jsonrpc: "2.0", id, result: resultOrObj };
  process.stdout.write(JSON.stringify(payload) + "\n");
}
