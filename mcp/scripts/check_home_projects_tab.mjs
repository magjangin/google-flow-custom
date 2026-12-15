import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { isFlowHomeUrl, shouldAutoSwitchProjectsTab } from "../tools/basic.mjs";

// 1. isFlowHomeUrl 판별
assert.equal(isFlowHomeUrl("https://flow.google.com/"), true);
assert.equal(isFlowHomeUrl("https://flow.google.com"), true);
assert.equal(isFlowHomeUrl("https://flow.google.com/?pli=1"), true);
assert.equal(isFlowHomeUrl("https://flow.google.com/project/abc-123"), false);
assert.equal(isFlowHomeUrl("https://flow.google.com/project/abc-123/tools?tab=GALLERY"), false);
assert.equal(isFlowHomeUrl("https://accounts.google.com/"), false);
assert.equal(isFlowHomeUrl(""), false);
assert.equal(isFlowHomeUrl("not-a-url"), false);

// 2. shouldAutoSwitchProjectsTab 판별
assert.equal(shouldAutoSwitchProjectsTab("새 프로젝트"), true);
assert.equal(shouldAutoSwitchProjectsTab("New project"), true);
assert.equal(shouldAutoSwitchProjectsTab(".projects-grid-new-project-button"), true);
assert.equal(shouldAutoSwitchProjectsTab("빠른 흐름"), false);
assert.equal(shouldAutoSwitchProjectsTab("Quick Flows"), false);
assert.equal(shouldAutoSwitchProjectsTab("#flow-home-page-0-tab-quick-flows"), false);
assert.equal(shouldAutoSwitchProjectsTab(""), false);

// 3. flow-custom.js 임베디드 스크립트 핵심 가드 확인
const here = dirname(fileURLToPath(import.meta.url));
const customJsPath = resolve(here, "../../google flow custom/Scripts/flow-custom.js");
const customJs = readFileSync(customJsPath, "utf8");
assert.ok(customJs.includes('-tab-projects'), "flow-custom.js must match -tab-projects");
assert.ok(customJs.includes('-panel-projects'), "flow-custom.js must match -panel-projects");
assert.ok(customJs.includes('e.isTrusted'), "flow-custom.js must respect manual user tab clicks");

console.log("[check_home_projects_tab] ALL PASSED");
