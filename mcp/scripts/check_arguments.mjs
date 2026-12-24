import assert from "node:assert/strict";
import test from "node:test";
import { findArgumentError } from "../lib/arguments.mjs";

const tools = [{
  name: "make",
  inputSchema: {
    type: "object",
    properties: { prompt: { type: "string" }, count: { type: "number" }, prompts: { type: "array" }, box: { type: "object" }, wait: { type: "boolean" } },
    required: ["prompt"]
  }
}];

test("필수 인자가 없거나 비어 있으면 알린다", () => {
  for (const args of [{}, { prompt: "" }, { prompt: "  " }, { prompt: null }]) assert.match(findArgumentError(tools, "make", args), /prompt/);
});

test("형식이 다르면 알린다", () => {
  assert.match(findArgumentError(tools, "make", { prompt: ["a"] }), /prompt.*글자/);
  assert.match(findArgumentError(tools, "make", { prompt: "a", count: "많이" }), /count.*숫자/);
  assert.match(findArgumentError(tools, "make", { prompt: "a", prompts: "[\"b\"]" }), /prompts.*배열/);
  assert.match(findArgumentError(tools, "make", { prompt: "a", box: [] }), /box.*객체/);
  assert.match(findArgumentError(tools, "make", { prompt: "a", wait: "yes" }), /wait/);
  assert.match(findArgumentError(tools, "make", []), /객체/);
});

test("지금까지 받던 값은 그대로 받는다", () => {
  assert.equal(findArgumentError(tools, "make", { prompt: "a", count: "4", wait: "true", prompts: [], box: {} }), null);
  assert.equal(findArgumentError(tools, "make", { prompt: 7, count: 2, wait: false, box: null }), null);
  assert.equal(findArgumentError(tools, "없는 도구", {}), null);
});
