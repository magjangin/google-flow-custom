# Google Flow Custom — MCP 확장 기능 및 Flow UI 대응 이력 (2026-12-06 ~ 2026-12-15)

> 상위 허브 문서: [AGENTS.md](../../AGENTS.md)  
> 이 문서는 `AGENTS.md` 분량 경량화를 위해 원문을 손실 없이 분리한 상세 문서입니다.

---

## 2026-12-06 영상 생성 MCP 강화 (`mcp/index.mjs`)
- **`flow_configure_settings`:** 설정 팝오버(`button[aria-label="설정 트리거"]`)를 열어 `mode`(`image`/`video`), `videoSource`(`frames`/`ingredients`), `aspectRatio`(`16:9`/`9:16`), `resolution`(`360p`/`720p`), `count`(`1`~`4`), `model`을 설정.
- **`flow_generate_video`:** 로컬 이미지 업로드(`files`) + 소재 칩 첨부(`referenceAssets`) + 동영상 `x4` 설정 + **한국어 대사 80% 확률(`koreanDialogueChance: 0.8`)** + **자연스러움 우선 프롬프트(`motionStyle: "natural"` 기본 — 원화·비율 보존, 과장/왜곡 억제, 미세 호흡·눈 깜빡임·부드러운 바람·안정 카메라, 자연스러운 립싱크)** 조립(`buildVideoPrompt`) 및 제출을 원스톱으로 실행.
- **`flow_download_videos`:** 화면의 `<video>` 요소를 `Downloads/GoogleFlow_Downloads`에 `.mp4`로 저장.
- **`flow_status` 개선:** 긴 프롬프트·4개 배치에서도 생성 진행률(`%`)이 `tail` 밖으로 밀리지 않도록 `bodyText` 전체에서 `%` 감지.
- **이미지/타이포그래피 vs 영상 도구 분리:** `TOOLS` 스키마에 `[이미지/썸네일/자켓 전용]`(`flow_generate_typography`, `flow_download_images`, `flow_remove_watermarks`)과 `[영상/모션 클립 전용]`(`flow_generate_video`, `flow_download_videos`) 역할을 명시적으로 분리하고, `flow_generate_typography` 제출 시 `mode: "image"` 자동 복귀를 보장해 모드 혼용을 차단.
- **검증:** `node mcp/scripts/check_video_generation.mjs` (10,000회 몬테카를로 시뮬레이션 80% 확률·정책 순화 검증).

---

## 2026-12-09 Nano Banana 3 · 2K · 트루 투명 배경 및 작업별 기본 생성 개수 확장 (`mcp/index.mjs`, `Scripts/remove_watermark.py`)
- **`flow_configure_settings` 순서 보강 · 1K/2K 해상도 · 이미지 화면 비율 드롭다운 지원:** `mode` → `model` → `aspectRatio`(동영상 라디오 + 이미지 `button[aria-label^="가로세로 비율"]` 드롭다운 `16:9`/`1:1`/`9:16`/`4:3`/`3:4` 모두 지원) → 나머지 라디오(`1K`/`2K`/`360p`/`720p`, `frames`/`ingredients`, `x1`~`x4`) 순서로 적용. 실기 검증 완료 (`1:1 x4` ↔ `16:9 x4` 전환).
- **`flow_generate_typography` 확장:** `count` 기본값 **`4` (`x4`)**, `aspectRatio`, `transparent: true` (트루 투명 배경 단독 로고 프롬프트 프리셋 + `model` 미지정 시 `Nano Banana 3` 자동 선택), `model`, `resolution` (`"1K"`/`"2K"`) 파라미터 추가.
- **`flow_generate_image` 신규 도구 추가 (`resolveImageGenerationPlan`):**
  - `taskType: "composite"` (기본값, 이미지 합성/썸네일): **`16:9` x4 (총 4장)** 기본.
  - `taskType: "rhythm_jacket"` (리듬게임 자켓): **직사각형 `16:9` x4 + 정사각형 `1:1` x4 (총 8장)** 연속 제출 기본.
  - 검증: `node mcp/scripts/check_image_defaults.mjs` 추가 및 기존 4종 테스트 전부 통과.
- **`Scripts/remove_watermark.py` 2K 및 RGBA 투명 PNG 대응:** 하이패스 시그마(`9.0 * s`), 템플릿 보간(`s > 1`일 때 `INTER_LINEAR`), 마스크 팽창 커널, 인페인팅 반경을 해상도 배율 `s = w / 1376`에 비례하도록 보강. 실제 투명 픽셀이 있는 RGBA PNG는 알파 합성 기반으로 오감지를 막고, 워터마크 제거 시 알파 채널도 함께 인페인팅(주변이 투명하면 마스크 영역 알파 0 정리)해 불투명 얼룩을 남기지 않음. `detect_and_create_watermark_mask(img) -> (mask, detected_type)` 시그니처(`adb-mcp` 호환) 유지. (상세는 [watermark-removal.md](watermark-removal.md) 참고.)

---

## 2026-12-10 Nano Banana 3 레이어 분리 · 세그먼트 편집 MCP 확장 (`mcp/index.mjs` v1.3.0)
- **실측 UI 구조 (`/project/{id}/edit/{assetId}`):**
  - 상세 편집 화면 진입 시 자동 세그먼트 감지(`세그먼트 찾는 중` → `flow-segment-overlay` 내 `button.segment-box` 생성, 각 `aria-label`이 `Background`, `Character`, `Logo text`, `Person`, `Dress` 등).
  - `button.segment-box` 클릭 시 `.segment-edit-popover` 팝오버가 열리며 `.mode-pill-row`에 4개 모드(`수정`/`추출`/`색상`/`삭제`) 제공:
    - `추출`(`.extract-panel`): `배경 삭제 NB3`(`background_replace`) 또는 `추출 NB3`(`library_add`) 토글 후 `완료`(`button.flow-button-secondary`) 클릭 시 즉시 실행. 완료 스낵바(`{Label} 추출됨` + `이미지 보기`) 클릭 시 트루 투명 알파 PNG 새 애셋으로 이동(`transparentRatio` 실측 91.85%).
    - `색상`(`flow-segment-color-picker`): HEX 입력(`input`) + `완료`(`button.done-button`) → 변경사항 큐에 추가 → 하단 `button.submit-label-button`(`변경사항 N개 적용`) 클릭으로 적용.
    - `삭제`: 변경사항 큐에 추가 → `button.submit-label-button` 클릭으로 삭제 + 배경 자동 인페인팅 복원.
    - `수정`(`flow-segment-prompt-box`): `[contenteditable]` 프롬프트 입력 + `생성 시작` 클릭.
- **신규 MCP 도구 4종 추가 (v1.3.1):**
  - `flow_list_layers`: 현재 `/edit/`(또는 그리드에서 지정한 타일 자동 진입)의 자동 감지 세그먼트 목록(`index`, `label`, `occurrence`, 화면/원본 이미지 픽셀 좌표 `naturalX`/`naturalY`/`naturalCenterX`/`naturalCenterY`, `imageSize`, `region` 힌트) 조회.
  - `flow_edit_layer`: 단일 레이어에 대해 `extract` / `remove_background` / `edit` / `recolor` / `delete` 원스톱 실행 (`wait`, `openResult`, `download`, `applyChanges` 지원).
  - `flow_separate_layers`: 여러 레이어(`layerIndices` / `labels` / 기본 `excludeBackground: true`)를 순차 추출 → 트루 투명 PNG 저장 → 원본 `/edit/` 복귀 → 선택적 `destinationFolder` 복사.
  - `flow_move_layer`: 세그먼트(`.transform-box`)를 원본 이미지 픽셀(`targetX`/`targetY`), 0~1 비율(`targetXRatio`/`targetYRatio`), 또는 상대 오프셋(`dx`/`dy`/`dxRatio`/`dyRatio`)으로 CDP 부드러운 드래그 이동하고 선택적 크기 조절(`scale`)·회전(`rotateDeg`) 후 `.cdk-overlay-pane button.done-button`(`완료`) → `button.submit-label-button`(`변경사항 N개 적용`)으로 자연 합성. `moves` 배열로 다중 레이어 일괄 재배치 지원.
- **실측 주의사항 (Dead End 방지):** 아무 오버레이도 열려 있지 않은 `/edit/` 화면에서 `Escape` 키를 보내면 편집 화면 자체가 닫히므로 `dismissOverlays()`는 `.cdk-overlay-pane, .cdk-overlay-backdrop, .segment-edit-popover`가 실제로 존재할 때만 `Escape`를 전송.
- **기존 도구 보강:**
  - `flow_status`: `추출 중…`/`배경 삭제 중…`/`세그먼트 찾는 중` 스낵바·텍스트 감지(`detectLayerTaskState`), `isEditPage`, `segmentCount`, `isFindingSegments`, `isLayerExtracting`, `activeSnackbar` 추가.
  - `flow_download_images`: `/edit/` 화면에서 상단 네비게이션 레일 썸네일(`flow-navigation-rail-thumbnail`) 20+장이 딸려오지 않도록 기본으로 현재 메인 이미지(`flow-editor-history-step-image img` 최신 1장)만 다운로드(`includeAll: true`로 전체 지정 가능)하고 `transparentRatio`와 `skipWatermarkRemoval` 옵션 추가.
  - `flow_configure_settings`: Nano Banana 3 `사고 수준` (`thinkingLevel`: `low`/`medium`/`high`) 라디오 지원 추가.
- **검증:** `mcp/scripts/check_layer_separation.mjs` 추가 및 `npm test` 6종 전체 통과 + 실행 중인 앱 대상 라이브 검증(`flow_status`, `flow_list_layers`, `flow_download_images` 1장 투명 PNG 91.85% 알파, `flow_move_layer` `625 -> 424` 오차 0px 드래그 이동 및 `변경사항 1개 적용` 활성화) 통과.

---

## 2026-12-15 홈 화면 개편 대응 — `프로젝트` 탭 자동 전환 (`Scripts/flow-custom.js`, `mcp/tools/basic.mjs`)
- **배경:** Google Flow 홈(`https://flow.google.com/`) 개편으로 기본 진입 탭이 `빠른 흐름`(`#flow-home-page-*-tab-quick-flows`)으로 바뀌고 `+ 새 프로젝트`(`button.projects-grid-new-project-button`)가 `프로젝트` 탭(`#flow-home-page-*-tab-projects`) 안으로 이동함.
- **웹뷰 앱 자동 전환 (`Scripts/flow-custom.js`):** 홈 경로(`/`) 최초 진입 시 `button[role="tab"][id$="-tab-projects"]` / `[aria-controls$="-panel-projects"]`를 1회 자동 클릭해 `프로젝트` 탭으로 전환. 사용자가 수동(`e.isTrusted`)으로 탭을 클릭한 뒤에는 해당 홈 체류 중 재전환하지 않으며, 다른 경로에서 홈으로 복귀 시 다시 1회 적용.
- **MCP 자동 전환 (`mcp/tools/basic.mjs`, `mcp/tools/schemas.mjs`):**
  - `flow_navigate`: Flow 홈 이동 시 `openProjectsTab: true`(기본값)로 `ensureProjectsTab()` 실행.
  - `flow_click`: 대상 요소를 못 찾았고 `빠른 흐름` 탭 자체가 아니라면 `ensureProjectsTab()`로 `프로젝트` 탭 전환 후 1회 재탐색(`switchedProjectsTab: true` 반환).
  - `flow_status`: `isHomePage`, `activeHomeTab`(`"projects"` | `"quick_flows"` | `null`) 필드 추가.
- **검증:** `mcp/scripts/check_home_projects_tab.mjs` 추가 및 `npm test` 7종 전체 통과 + `dotnet build`/`dotnet publish` 후 실기 라이브 검증 통과.

---

## 2026-12-24 인자 확인 (v1.3.5, `mcp/lib/arguments.mjs`)
- **필수 인자와 형식을 부르기 전에 한곳에서 확인한다.** 예전에는 도구 정의(`inputSchema`)에 적어만 두고 도구마다 따로 확인해, 빠진 곳에서는 틀린 인자가 조용히 무시되고 기본값으로 실행될 수 있었다.
- 숫자로 읽히는 글자(`"4"`)와 `"true"`·`"false"`는 지금까지처럼 받는다. 고를 수 있는 값(`enum`)은 확인하지 않는다(도구가 비슷한 표기를 받아 주는 곳이 있다).
- 새 도구를 더할 때는 `schemas.mjs`의 `required`와 `type`을 실제 동작에 맞게 적어야 한다. 같은 파일이 `pixai custom`과 `music-chart-mcp`에도 있다.
- **검증:** `mcp/scripts/check_arguments.mjs` 추가, `npm test` 9종 통과. 실제 Flow 화면에서는 확인하지 않았다.

---

## 2026-12-24 다운로드 도구 두 가지 수정 (v1.3.4, `mcp/lib/cdp.mjs`, `mcp/tools/downloads.mjs`)
- **여러 영상 받기가 20초에서 끊기던 문제:** 그리드 화면에서는 썸네일을 하나씩 열어 영상 주소를 모은다(하나에 최대 약 10.6초). 그런데 `sendCdp`의 제한이 20초로 고정이라 몇 편만 넘어도 `CDP 요청 시간 초과`로 끝났다. `sendCdp(ws, method, params, timeoutMs)`로 부르는 쪽에서 늘릴 수 있게 하고, 영상 수집은 `limit`에 비례해 최대 5분, 이미지 추출은 최대 3분, 브라우저 안 영상 받기는 2분으로 뒀다. 기본값은 그대로 20초다.
- **자동 연번 이름이 이전 파일을 덮어쓰던 문제:** 파일명을 주지 않으면 언제나 `Flow_Image_01.png`부터 저장해, 두 번째 다운로드가 첫 번째 결과를 말없이 지웠다. `nextNumberedName()`이 비어 있는 다음 번호를 쓴다. **파일명을 직접 지정한 경우(`filename`/`filenames`)는 예전처럼 그 이름으로 덮어쓴다.**
- **검증:** `mcp/scripts/check_downloads.mjs` 추가, `npm test` 8종 통과. 실제 Flow 화면에서 여러 편을 받아 보는 확인은 하지 않았다(생성물이 있는 로그인 화면 필요).

## 2026-12-27 고를 수 있는 값·없는 인자 확인 (v1.3.8, `mcp/lib/arguments.mjs`)

- **문제:** 도구 정의의 `enum`을 확인하지 않아, `flow_generate_video`에 `aspectRatio: "1:1"`을 주면 비율을 바꾸지 못한 채 생성까지 진행할 수 있었다. `ratio`처럼 없는 이름은 조용히 무시했다.
- **수정:** `enum`에 없는 값(배열 안의 값 포함)과 정의에 없는 인자 이름을 화면을 건드리기 전에 거절한다. 옛 이름 `outputName`·`filename`은 계속 받는다.
- **함께 고칠 곳:** pixai custom·music-chart-mcp와 같은 파일이다.
- **검증:** `npm test` 통과, 서버를 띄워 틀린 값 4종이 거절되는 것 확인. 실제 Flow 화면에서는 확인하지 않았다.

## 2026-12-27 예전 결과를 덮어쓰던 두 자리 (v1.3.9, `mcp/lib/cdp.mjs`)

- **레이어 이름:** 레이어 분리·이동은 `Flow_Layer_01_사람.png` 같은 이름을 스스로 짓는데, 이를 "직접 정한 이름"으로 넘겨 다른 프로젝트에서 만든 결과를 덮어썼다. 이제 `autoNamed`로 구분해 빈 이름(`…_02.png`)에 저장한다. 에이전트가 직접 준 이름은 v1.3.4에서 정한 대로 덮어쓴다. `filenames`에 같은 이름이 두 번 들어 있으면 둘째부터 번호를 붙인다.
- **작업 폴더로 복사:** `destinationFolder`에 내용이 다른 같은 이름이 있으면 번호를 붙인다. 다운로드 폴더를 비우면 자동 번호가 01부터 다시 시작해, 앞서 복사해 둔 묶음이 사라질 수 있었다. 내용까지 같으면 사본을 만들지 않는다.
- **검증:** `npm test` 통과(같은 이름 20개를 동시에 저장하는 시험 포함). 실제 Flow 화면에서는 확인하지 않았다.

## 2026-12-30 도구 표시 (v1.3.10, `mcp/tools/schemas.mjs`)

- **도구 표시(`annotations`, v1.3.10):** 조회 도구는 `readOnlyHint: true`, 나머지는 `destructiveHint`·`idempotentHint`를 사실대로 적는다. 앱이 조회와 변경을 구분해 묻고, 조회는 함께 부를 수 있다. 새 도구를 넣을 때도 빼먹지 않는다.
- **검증:** `npm test` 9종과 `tools/list` 응답(도구 20개 모두 표시 있음) 확인. 실제 Flow 화면에서는 확인하지 않았다.
