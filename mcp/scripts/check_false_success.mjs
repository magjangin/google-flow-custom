// 꼭 필요한 버튼이나 입력창을 못 찾았을 때 "성공"으로 답하지 않는지 본다(가짜 브라우저, 크레딧 0).
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const cdpUrl = new URL("../lib/cdp.mjs", import.meta.url).href;
const fake = {
  missing: "",
  noInput: false,
  generateClicks: 0,
  evaluate(expression) {
    if (expression.startsWith("({ url: location.href")) return { url: "https://flow/edit/1", isEditPage: true };
    if (expression.includes("isFindingSegments")) {
      return { isEditPage: true, isFindingSegments: false, layerCount: 1, layers: [{ index: 0, label: "로고", occurrence: 1 }] };
    }
    if (expression.includes("const boxes = Array")) return { label: "로고", x: 10, y: 20, hitsTarget: true };
    if (expression.includes("let inputStr = ")) {
      return fake.noInput ? { success: false, error: "입력 필드를 찾을 수 없습니다." } : { success: true, value: "가" };
    }
    if (expression.includes("__flowClickTarget = el")) {
      if (expression.includes("생성 시작")) fake.generateClicks++;
      return expression.includes(fake.missing) ? null : { tagName: "BUTTON", text: "", x: 5, y: 6, hitsTarget: true };
    }
    if (expression.includes("cornerBRRect")) {
      const box = { left: 0, top: 0, width: 100, height: 100 };
      return { boundsRect: box, tboxRect: box, naturalSize: box, safeDragPoint: { x: 50, y: 50 }, cornerBRRect: null, rotateHandleRect: null };
    }
    return expression.startsWith("!!document") ? true : { ok: true, label: "추출 NB3" };
  }
};
globalThis.__flowFake = fake;
registerHooks({
  load(url, context, next) {
    if (url !== cdpUrl) return next(url, context);
    const source = `export * from ${JSON.stringify(cdpUrl + "?real")};
      export const getActiveWs = async () => ({});
      export const sendCdp = async (ws, method, params) => ({ result: { value: method === "Runtime.evaluate" ? globalThis.__flowFake.evaluate(params.expression) : null } });`;
    return { format: "module", source, shortCircuit: true };
  }
});

const { handleFlowEditLayer } = await import("../tools/layers_edit.mjs");
const { handleFlowMoveLayer } = await import("../tools/layers_transform.mjs");
const { handleFlowType } = await import("../tools/basic.mjs");
const { handleFlowGenerateImage, handleFlowGenerateVideo } = await import("../tools/media_gen.mjs");
const { handleFlowGenerateTypography } = await import("../tools/typography.mjs");
const edit = (action) => handleFlowEditLayer({ action, layerIndex: 0, prompt: "가", hexColor: "#112233", wait: false });
const move = () => handleFlowMoveLayer({ layerIndex: 0, dx: 50, wait: false });
const answerOf = async (run) => JSON.parse((await run()).content[0].text);
const statusOf = async (run) => (await answerOf(run)).status;

const cases = [
  [() => edit("extract"), ["추출", "flow-button-secondary"]],
  [() => edit("edit"), ["수정", "생성 시작"]],
  [() => edit("recolor"), ["색상", "done-button", "submit-label-button"]],
  [() => edit("delete"), ["삭제", "submit-label-button"]],
  [move, ["submit-label-button"]]
];
fake.missing = "없는 버튼";
await Promise.all(cases.map(async ([run]) => assert.equal(await statusOf(run), "success")));
for (const [run, buttons] of cases) {
  for (const button of buttons) {
    fake.missing = button;
    await assert.rejects(run, /버튼을 찾지 못해/, button);
  }
}

// 프롬프트 입력·생성: 입력창이 없으면 생성 버튼을 누르지 않고, 생성 버튼이 없으면 시작했다고 답하지 않는다
const generators = [
  () => handleFlowGenerateImage({ prompt: "가", taskType: "rhythm_jacket" }),
  () => handleFlowGenerateVideo({ prompt: "가" }),
  () => handleFlowGenerateTypography({ title: "가" })
];
fake.missing = "없는 버튼";
fake.generateClicks = 0;
await Promise.all(generators.map(async run => assert.equal(await statusOf(run), "success")));
assert.equal(fake.generateClicks, 4, "자켓은 두 묶음, 나머지는 한 번씩 누른다");

fake.noInput = true;
fake.generateClicks = 0;
assert.equal((await answerOf(() => handleFlowType({ text: "가", submit: true }))).success, false);
for (const run of generators) assert.equal(await statusOf(run), "error");
assert.equal(fake.generateClicks, 0, "입력에 실패하면 생성 버튼을 누르지 않는다");

fake.noInput = false;
fake.missing = "생성 시작";
assert.match((await answerOf(() => handleFlowType({ text: "가", submit: true }))).error, /생성하지 않았습니다/);
for (const run of generators) {
  const answer = await answerOf(run);
  assert.equal(answer.status, "error");
  assert.match(answer.message, /생성하지 않았습니다/);
}
assert.equal((await answerOf(generators[0])).batches.length, 1, "첫 묶음에서 막히면 다음 묶음으로 넘어가지 않는다");
console.log("check_false_success: 버튼·입력창을 못 찾으면 성공으로 답하지 않음 통과");
