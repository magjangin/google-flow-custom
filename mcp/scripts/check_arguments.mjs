import assert from "node:assert/strict";
import test from "node:test";
import { findArgumentError } from "../lib/arguments.mjs";

const tools = [{
  name: "make",
  inputSchema: {
    type: "object",
    properties: {
      prompt: { type: "string" },
      count: { type: "number" },
      format: { type: "string", enum: ["all", "mp3", "mp4"] },
      size: { type: "number", enum: [1, 4] },
      ratios: { type: "array", items: { type: "string", enum: ["1:1", "16:9"] } },
      prompts: { type: "array" },
      box: { type: "object" },
      wait: { type: "boolean" }
    },
    required: ["prompt"]
  }
}];

test("필수 인자가 없거나 비어 있으면 알린다", () => {
  for (const args of [{}, { prompt: "" }, { prompt: "  " }, { prompt: null }]) assert.match(findArgumentError(tools, "make", args), /prompt/);
});

test("형식이 다르면 알린다", () => {
  assert.match(findArgumentError(tools, "make", { prompt: ["a"] }), /prompt.*글자/);
  assert.match(findArgumentError(tools, "make", { prompt: Number.NaN }), /prompt.*글자/);
  assert.match(findArgumentError(tools, "make", { prompt: Number.POSITIVE_INFINITY }), /prompt.*글자/);
  assert.match(findArgumentError(tools, "make", { prompt: "a", count: "많이" }), /count.*숫자/);
  assert.match(findArgumentError(tools, "make", { prompt: "a", count: Number.NaN }), /count.*숫자/);
  assert.match(findArgumentError(tools, "make", { prompt: "a", count: "Infinity" }), /count.*숫자/);
  assert.match(findArgumentError(tools, "make", { prompt: "a", format: "ogg" }), /format.*all, mp3, mp4/);
  assert.match(findArgumentError(tools, "make", { prompt: "a", prompts: "[\"b\"]" }), /prompts.*배열/);
  assert.match(findArgumentError(tools, "make", { prompt: "a", box: [] }), /box.*객체/);
  assert.match(findArgumentError(tools, "make", { prompt: "a", wait: "yes" }), /wait/);
  assert.match(findArgumentError(tools, "make", []), /객체/);
});

test("지금까지 받던 값은 그대로 받는다", () => {
  assert.equal(findArgumentError(tools, "make", { prompt: "a", count: "4", format: "mp3", wait: "true", prompts: [], box: {} }), null);
  assert.equal(findArgumentError(tools, "make", { prompt: 7, count: 2, wait: false, box: null }), null);
  assert.equal(findArgumentError(tools, "없는 도구", {}), null);
});

test("고를 수 있는 값이 아니면 알린다", () => {
  assert.match(findArgumentError(tools, "make", { prompt: "a", size: 2 }), /size.*1, 4/);
  assert.match(findArgumentError(tools, "make", { prompt: "a", ratios: ["1:1", "9:16"] }), /ratios.*1:1, 16:9/);
  assert.equal(findArgumentError(tools, "make", { prompt: "a", size: "4", ratios: ["1:1"], format: "" }), null);
});

test("없는 인자를 조용히 무시하지 않는다", () => {
  assert.match(findArgumentError(tools, "make", { prompt: "a", ratio: "1:1" }), /ratio 인자는 없습니다.*ratios/);
  assert.match(findArgumentError(tools, "make", { prompt: "a", constructor: 1 }), /constructor/);
  assert.equal(findArgumentError(tools, "make", { prompt: "a", outputName: "b.png" }), null);
});
