# google flow custom — 인수인계 문서 (AGENTS.md)

> 갱신일: 2026-11-28 (최초 2026-11-25). `youtube studio custom`(GitHub `youtube-studio-tool`)과 같은 구조로 만든 Google Flow 전용 WebView2 뷰어.
> 2026-11-28 변경 요약: 타이포그래피 위치/여백 지시 충돌 수정(14절), 워터마크 감지 재작성(12절 → 15절), Claude Code 등록·실행 절차(16절).
> 2026-11-28 (2차) 전체 감사: 버그·병목 수정과 실행·검증 방법 정리(18절). **새 작업은 18절부터 읽을 것.**

---

## 0. 프로젝트 개요
- **무엇인가:** Google Flow(`https://flow.google.com/`)를 독립 창으로 띄우는 Avalonia WebView 앱(net10). 사용자 스크립트(`Scripts/flow-custom.js`)를 문서 생성 시점에 주입.
- **MCP 연동:** `mcp/index.mjs`에 Antigravity/Claude Code용 MCP 서버 내장(`google-flow-custom`). CDP(`--remote-debugging-port=9334`)를 통해 에이전트가 직접 Flow를 조종하여 프롬프트 입력, 16:9 와이드 비율 생성, 소재 DataTransfer 업로드, 알잘딱 타이포그래피 생성 및 다운로드 파이프라인 수행.
- **종류:** 게임 모드가 아닌 앱/도구 → 게임 버전 고정(Build ID/DepotDownloader/.acf)과 Mono/Il2Cpp 백엔드는 **해당 없음**.
- **원격 저장소:** `origin` = https://github.com/magjangin/google-flow-custom (공개, `main`), `local` = `H:\local-repos\google flow custom.git` (로컬 백업 bare 레포). 커밋 후 두 곳 모두 푸시할 것.
- **기술 스택:** .NET 10, Avalonia 12.0.5, `Avalonia.Controls.WebView` 12.0.1, `Microsoft.Web.WebView2` 1.0.3124.44.

---

## 1. 검증 상태 (2026-11-25 실측)
- **로그인 및 작업 화면:** 실제 Google 로그인 세션 유지 상태에서 Flow 프로젝트 생성 및 작업 화면 접근 정상 작동 확인.
- **16:9 와이드 이미지 생성:** Nano Banana 2.1 모델로 16:9 비율(1376×768 해상도) 이미지 2장 동시 생성 실측 완료 (Zero Two, Hatsune Miku, Kasane Teto).
- **자동 다운로드 파이프라인:** 웹 상에서 fetch -> Blob 생성 -> `%USERPROFILE%\Downloads\GoogleFlow_Downloads`로 자동 수집 및 MCP `flow_get_downloads` 연동 검증.
- **MCP 제어 검증:**
  - `handleFlowClick`: Angular Material Button 및 ProseMirror 대응 물리 마우스 이벤트(`Input.dispatchMouseEvent`) 중심 좌표 클릭 성공.
  - `handleFlowType`: ProseMirror `insertText` 주입 및 `submit: true` 연동 정상 동작. 상세 편집 모드에서 `.ProseMirror` 최우선 타깃 탐색 적용.
  - `handleFlowUploadMedia`: CDP DataTransfer(`dragenter`, `dragover`, `drop`) 기반 로컬 다중 파일 업로드 지원.
  - `handleFlowGenerateTypography`: 유튜브 썸네일 & 리듬게임 커스텀 차트 전용 알잘딱 타이포그래피(하단 와이드 2열 배치, 네온 아우터 글로우, 이중 외곽선, 네거티브 스페이스 심볼 음각) 생성 자동화. 카사네 테토 **「TETORIS」**, 제로투 **「ZERO TWO」**, 카사네 테토 **「YARARARA」**, 동방 **「BAD APPLE!!」 × `CUSTOM CHART`** 썸네일 100% 원화 보존 실측 성공.

---

## 2. 설계 의도 (Rationale)
- **`GoogleFlowWebView.cs`에 Flow 관련 동작을 모으고 `MainWindow`는 연결만:** youtube studio custom의 `YoutubeStudioWebView`와 같은 분리.
- **전용 영구 프로필** `%LocalAppData%\GoogleFlowCustom\WebView2`, `ProfileName = "GoogleFlowCustom"`: 재시작해도 로그인 유지, 평소 브라우저와 분리.
- **다운로드 폴더** `%USERPROFILE%\Downloads\GoogleFlow_Downloads`: 형제 도구(`SoundCloud_Downloads`, `YouTube_Downloads`, `SteamTrailer_Downloads`) 규칙. Avalonia WebView 공용 API에 없으므로 `TryGetPlatformHandle()` → `ICoreWebView2` → `Profile.DefaultDownloadFolderPath`로 설정.
- **문서 생성 시점 스크립트 + XAML에 Source 미지정:** `AddScriptToExecuteOnDocumentCreatedAsync`는 비동기라, 등록이 끝난 뒤 `AdapterCreated`에서 `Source`를 지정해야 첫 페이지에도 적용된다(youtube studio custom `docs/bugfixes/2026-08-06-flicker-bug.md`와 같은 이유). `NavigationCompleted`의 `InvokeScript`는 2차 안전망.
- **스크립트 호스트 제한:** 문서 생성 스크립트는 `accounts.google.com` 로그인 페이지에서도 실행되므로 `location.hostname !== 'flow.google.com'`이면 즉시 return. 로그인 화면에 손대지 않기 위함.
- **ProseMirror 입력 특성:** 일반 DOM `input.value = ...`나 `innerText = ...`만으로는 내부 state가 갱신되지 않아 빈 프롬프트로 인식됨. 반드시 `editor.focus()` 후 `document.execCommand('insertText')` 및 CDP `Input.dispatchMouseEvent`로 좌표 클릭을 쏴야 생성 버튼이 정확히 활성화/트리거됨.

---

## 3. 핵심 파일
- `google flow custom/GoogleFlowWebView.cs` — 환경(DevTools·프로필), `ConfigureCoreAsync`(다운로드 폴더 + 스크립트 등록), 2차 주입
- `google flow custom/MainWindow.axaml(.cs)` — `NativeWebView` 이벤트 연결
- `google flow custom/Scripts/flow-custom.js` — 임베디드 리소스로 들어가는 사용자 CSS/JS
- `google flow custom/Assets/icon.png|ico` — 앱 아이콘
- `mcp/index.mjs` — Antigravity/Claude Code 연동용 MCP 서버 (CDP 원격 제어: 실행, 상태, 물리 클릭, 프롬프트 입력/제출, 미디어 업로드, 다운로드 수집)

---

## 9. 시도했다가 버린 것 / 주의 (Dead Ends)
- **`labs.google/fx/tools/flow`:** 예전 Flow 주소. 지금은 `https://flow.google.com/`로 308 리다이렉트된다. 시작 URL은 새 주소를 직접 쓴다.
- **한글 카운터 홀 속 심볼 음각:** Nano Banana에서 한글 자음(ㅇ, ㅁ, ㅂ) 안쪽에 꽃이나 별 등 네거티브 스페이스 장식을 넣으려 하면 글자 획이 뭉개지거나 글자 형태가 오염됨. 한글은 내부 공간을 깨끗하게 유지해야 선명도가 극대화됨.
- **빌드 경고 MSB3277 (WindowsBase 4.0 vs 5.0):** `Microsoft.Web.WebView2` 패키지의 WPF 어셈블리 참조 때문. 동작에는 영향 없음.
- **일반 button.click() 트리거 실패:** Angular Material Button 및 ProseMirror 상호작용 시 단순 `btn.click()`이 무시될 수 있음. CDP의 `Input.dispatchMouseEvent`로 바운딩 렉트 중심 좌표를 쏴야 안정적으로 동작함.

---

## 9-2. 실제 DOM 확인 방법
```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9334"; Start-Process "google flow custom\bin\Debug\net10.0\google flow custom.exe"
```
`http://127.0.0.1:9334/json`에서 `webSocketDebuggerUrl`을 얻어 `Runtime.evaluate`로 조회. 앱 안에서 F12도 가능.

---

## 13. 빌드 · 배포
```powershell
dotnet build "google flow custom.slnx"
dotnet publish "google flow custom/google flow custom.csproj" -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=none -o "publish/win-x64"
```
- `publish/`는 `.gitignore` 처리됨.

---

## 핵심 가드레일 요약 (상세는 `docs/handover/` 참고)

- **얼굴 보호 규칙 (`FACE_RULE`):** 몸/다리 겹침은 허용하되 캐릭터 **얼굴만 절대 가리지 않음**. 위치·여백 프롬프트 수정 후 `node mcp/scripts/check_typography_prompt.mjs` 필수 실행 ([docs/handover/typography-pipeline.md](docs/handover/typography-pipeline.md)).
- **애니 로고 모드 (`designMode: "anime"`, 2026-12-02):** 애니/게임 원작 캐릭터 썸네일은 네온 로고 대신 원작 공식 로고풍 + **영문 글자 하나를 테마 아이콘으로 치환**(요괴워치: O→지바냥, A→위스퍼 / 닌자: A·B·O에 수리검). 한글 자모·일본어 문자 치환은 명시했을 때만. `referenceAssets`로 업로드 소재를 프롬프트 칩으로 자동 첨부. 수정 후 `node mcp/scripts/check_anime_typography_prompt.mjs` 실행 (typography-pipeline.md 18절).
- **일본어(`ja`) 지원 및 전 언어 타이포 강화 (2026-12-02):** `language: "auto"`에서 히라가나·가타카나·한자 자동 감지(`ja`/`jp`), 탁점·반탁점·장음·신자체 보호 및 카운터 홀 훼손 금지, 전 언어 `singleLine`/빈 서브타이틀/결속(`OPTICAL HIERARCHY & LOCKUP`)·윤곽 분리(`CRISP SEPARATION & READABILITY`)·임의 문자 차단(`NO EXTRA TEXT`) 적용. 수정 후 `check_typography_prompt.mjs` + `check_anime_typography_prompt.mjs` 필수 실행 (typography-pipeline.md 19절).
- **정책 필터 오탐 완화 (`mcp/safety.mjs`, 2026-12-04):** `flow_upload_media`는 기본으로 중립 ASCII 파일명(`neutralNames: true` + `uploadedAssetAliases` 별칭 매핑)과 PNG 텍스트/EXIF 청크 무손실 제거(`stripMetadata: true`)를 적용하며, `flow_generate_typography`는 `title`/`subtitle`을 제외한 묘사 인자에 `sanitizePolicyTerms()`를 적용하고 `flow_status`는 `policyBlocked`·`recoveryHint`를 반환한다. 수정 후 `node mcp/scripts/check_policy_safety.mjs` 필수 실행 (typography-pipeline.md 20절).
- **워터마크 제거 (`Scripts/remove_watermark.py`) & `adb-mcp` 호환:** `H:\source\repos\adb-mcp\local\ps_custom.py`가 `detect_and_create_watermark_mask(img) -> (mask, detected_type)`를 직접 import하므로 시그니처·반환형·`wm_templates/` 위치를 절대 바꾸지 말 것 ([docs/handover/watermark-removal.md](docs/handover/watermark-removal.md)).

---

## 주제별 상세 문서 (`docs/handover/`)

| 문서 | 언제 읽는가 |
|---|---|
| [typography-pipeline.md](docs/handover/typography-pipeline.md) | `flow_generate_typography`, 한글 철자 보호, 크기 스케일, 상단/하단 배치, `FACE_RULE`, Claude Code 실행 절차를 수정·실행할 때 |
| [watermark-removal.md](docs/handover/watermark-removal.md) | `Scripts/remove_watermark.py`, 템플릿 매칭 임계값, 흰 배경 고리 별, `adb-mcp` 호환성을 다룰 때 |
| [audit-2026-11-28.md](docs/handover/audit-2026-11-28.md) | 2차 감사에서 수정한 버그·병목·보안 점검·MCP 검증 절차를 확인할 때 |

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
- **`Scripts/remove_watermark.py` 2K 및 RGBA 투명 PNG 대응:** 하이패스 시그마(`9.0 * s`), 템플릿 보간(`s > 1`일 때 `INTER_LINEAR`), 마스크 팽창 커널, 인페인팅 반경을 해상도 배율 `s = w / 1376`에 비례하도록 보강. 실제 투명 픽셀이 있는 RGBA PNG는 알파 합성 기반으로 오감지를 막고, 워터마크 제거 시 알파 채널도 함께 인페인팅(주변이 투명하면 마스크 영역 알파 0 정리)해 불투명 얼룩을 남기지 않음. `detect_and_create_watermark_mask(img) -> (mask, detected_type)` 시그니처(`adb-mcp` 호환) 유지.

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

## 2026-12-10 뮤즈대시 1:1 자켓 & 16:9 타이포그래피 실전 운영 규칙 (`유령열차 (Ghost Train)` 실측)
- **1:1 무텍스트 자켓 (좌우 잘림 방지):** 16:9 원본을 바로 `1:1`로 생성하면 가로 폭이 좁아지며 캐릭터 특징(테토 양갈래 드릴, 미쿠 트윈테일, 펼친 양손 등)이 잘림.
  - **해결책:** Python Pillow로 원본 16:9(`1280×720`)를 좌우 1픽셀도 자르지 않고 `1280×1280` 1:1 정중앙에 배치(상하 `#121212` 어두운 여백)한 레터박스 가이드 이미지를 먼저 생성 → `crop_square` + `x4`로 **상하 여백만 아웃페인팅** (`do NOT draw feet or shoes`, 자연스러운 허벅지/반신 비율 유지). 텍스트 없는 1:1 버전은 뮤즈대시 인게임 자켓용으로 별도 보존.
- **16:9 타이포그래피 (이전 생성물 오염 방지):** 같은 프로젝트 안에 1:1 실패본이 남아 있으면 `flow_generate_typography` 실행 시 이전 배경이 섞여 원본 캐릭터가 훼손될 수 있음.
  - **해결책:** **반드시 깨끗한 새 프로젝트**를 열어 원본 16:9 이미지 단 1장만 단독 업로드한 뒤 영어(`language: "en"`) / 한글(`language: "ko"`) 타이포그래피를 별도 생성.
- **UI 조작 주의 (Dead Ends):**
  - 소재 피커가 열린 상태에서는 `[aria-label="프롬프트 상자에 소재 추가"]`(`close`)가 `[aria-label="생성 시작"]` 클릭을 방해할 수 있으므로 피커를 닫은 뒤 생성 시작 클릭.
  - 생성 진행률 확인 시 `bodyTextSnippet`의 `image \d+%` 유무를 확인하고, 다운로드 후 반드시 `read_file`로 캐릭터 양갈래/얼굴 보존 및 철자(특히 한글) 육안 검수.

---

## 2026-12-15 홈 화면 개편 대응 — `프로젝트` 탭 자동 전환 (`Scripts/flow-custom.js`, `mcp/tools/basic.mjs`)
- **배경:** Google Flow 홈(`https://flow.google.com/`) 개편으로 기본 진입 탭이 `빠른 흐름`(`#flow-home-page-*-tab-quick-flows`)으로 바뀌고 `+ 새 프로젝트`(`button.projects-grid-new-project-button`)가 `프로젝트` 탭(`#flow-home-page-*-tab-projects`) 안으로 이동함.
- **웹뷰 앱 자동 전환 (`Scripts/flow-custom.js`):** 홈 경로(`/`) 최초 진입 시 `button[role="tab"][id$="-tab-projects"]` / `[aria-controls$="-panel-projects"]`를 1회 자동 클릭해 `프로젝트` 탭으로 전환. 사용자가 수동(`e.isTrusted`)으로 탭을 클릭한 뒤에는 해당 홈 체류 중 재전환하지 않으며, 다른 경로에서 홈으로 복귀 시 다시 1회 적용.
- **MCP 자동 전환 (`mcp/tools/basic.mjs`, `mcp/tools/schemas.mjs`):**
  - `flow_navigate`: Flow 홈 이동 시 `openProjectsTab: true`(기본값)로 `ensureProjectsTab()` 실행.
  - `flow_click`: 대상 요소를 못 찾았고 `빠른 흐름` 탭 자체가 아니라면 `ensureProjectsTab()`로 `프로젝트` 탭 전환 후 1회 재탐색(`switchedProjectsTab: true` 반환).
  - `flow_status`: `isHomePage`, `activeHomeTab`(`"projects"` | `"quick_flows"` | `null`) 필드 추가.
- **검증:** `mcp/scripts/check_home_projects_tab.mjs` 추가 및 `npm test` 7종 전체 통과 + `dotnet build`/`dotnet publish` 후 실기 라이브 검증 통과.
