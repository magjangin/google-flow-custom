# google flow custom (AGENTS.md)

Google Flow(`https://flow.google.com/`)를 독립 창으로 실행하는 Avalonia WebView2 뷰어(`Scripts/flow-custom.js` 주입)와 CDP(`9334`) 기반 MCP 서버(`mcp/index.mjs` v1.3.13) 프로젝트입니다.
기술 스택은 .NET 10, Avalonia 12.2.2, `Avalonia.Controls.WebView` 12.1.2, `Microsoft.Web.WebView2` 1.0.3124.44이며, 게임 모드가 아닌 앱/도구이므로 Build ID·Mono/Il2Cpp는 해당 없습니다.
원격 저장소는 `origin`(GitHub 공개 `main`)과 `local`(`H:\local-repos\google flow custom.git`)이며, 2026-12-15 기준 홈 `프로젝트` 탭 자동 전환, `npm test` 9종 및 실기 라이브 검증을 통과했습니다.

---

## 핵심 불변 규칙 (Always-On Invariants)
1. **호스트 제한 & 영구 프로필:** `Scripts/flow-custom.js`는 `location.hostname !== 'flow.google.com'`이면 즉시 return해 로그인 화면을 보호하고, 프로필(`%LocalAppData%\GoogleFlowCustom\WebView2`)과 다운로드(`%USERPROFILE%\Downloads\GoogleFlow_Downloads`) 경로를 유지합니다.
2. **ProseMirror & 물리 클릭 규칙:** 입력은 `editor.focus()` + `document.execCommand('insertText')`를 사용하고, 클릭은 좌표 적중 시 CDP `Input.dispatchMouseEvent`만 수행(JS `click()` 중복 금지)하며, `/edit/`에서는 오버레이가 열려 있을 때만 `Escape`를 전송합니다.
3. **얼굴 보호 & 언어별 타이포 가드레일:** `FACE_RULE`에 따라 몸·다리는 겹쳐도 얼굴만 절대 가리지 않으며, 한글·일본어는 기본 카운터 홀 음각을 금지(`letterIcons` 명시 시에만 허용)하고 `designMode: "anime"` 및 `language: "auto"`(`ko`/`ja`/`en`)를 지원합니다.
4. **정책 필터 오탐 완화 & 도구 분리:** `flow_upload_media`는 `neutralNames: true`·`stripMetadata: true`를 기본 적용하고 `sanitizePolicyTerms()`는 `title`/`subtitle`을 제외하며, 이미지 도구(`flow_generate_typography`/`flow_generate_image`)와 영상 도구(`flow_generate_video`)를 혼용하지 않습니다.
5. **자켓/타이포 실전 운영 규칙:** 1:1 무텍스트 자켓은 Pillow `1280×1280` 레터박스 가이드 후 상하 아웃페인팅(`do NOT draw feet or shoes`)을 사용하고, 16:9 타이포그래피는 반드시 깨끗한 새 프로젝트에 원본 1장만 업로드한 뒤 생성합니다.
6. **워터마크 `adb-mcp` 호환 & 중복 실행 금지:** `Scripts/remove_watermark.py`의 `detect_and_create_watermark_mask(img) -> (mask, detected_type)` 시그니처와 `Scripts/wm_templates/` 위치를 절대 변경하지 않으며, 이미 정리한 폴더에 `flow_get_downloads({removeWatermarks: true})`를 재실행하지 않습니다.
7. **수정 후 검증 의무:** 타이포·안전 필터·MCP 수정 시 `mcp/`에서 `npm test`(10종, 크레딧 0)를 실행하고, C#·스크립트 변경 시 `dotnet build`/`dotnet publish`로 확인합니다.
8. **MCP 안정성 (2026-12-31):** `mcp/index.mjs`에 `stdout` `EPIPE` 종료 가드, `safeFileName` 한글 NFC 정규화, 동영상 브라우저 `fetch` 폴백 60초 `AbortSignal.timeout`, `isSafeExternalMediaUrl` 예약/멀티캐스트·`.internal`·IPv6 존 ID 차단, `runWatermarkRemover` 타임아웃 파이프 해제를 적용했습니다. 2차 점검으로 `flow-custom.js` `MutationObserver`를 `<head>`/`documentElement` 비-subtree 감시 + 홈 전환 시에만 스로틀(`120ms`) 감시하도록 최적화했고, `MainWindow` `OnClosing`/`OnAdapterCreated` 종료 가드, `getActiveWs` 단일 비행(single-flight) 연결, `window.__flowClickTarget`/`__flowSegmentTarget` `finally` 정리, `handleFlowDownloadImages` 캔버스 버퍼 해제(`width=height=0`), `remove_watermark.py` `temp_out` 경로 기준(`output_path`) 보정을 추가했습니다. 레이어 도구에서 꼭 눌려야 하는 버튼은 `handleFlowClick`이 아니라 `clickStep`(`tools/layers_core.mjs`)으로 누른다(2027-01-02). `handleFlowClick`은 버튼을 못 찾아도 `{ success: false }`로 답할 뿐이라, 그대로 쓰면 아무것도 안 한 작업이 성공으로 나간다. 프롬프트 입력·생성도 마찬가지라 `handleFlowType`의 답은 `replyError`로 확인한다(입력에 실패하면 생성 버튼을 누르지 않는다, 예전 프롬프트로 크레딧을 쓰게 된다). 점검은 `scripts/check_false_success.mjs`.

---

## 빌드 · 테스트 · 실행
- **앱 빌드:** `dotnet build "google flow custom.slnx"`
- **단일 파일 배포(`publish/win-x64`):** `dotnet publish "google flow custom/google flow custom.csproj" -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=none -o "publish/win-x64"`
- **원격 디버깅 실행(DOM 확인):** `$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9334"; Start-Process "google flow custom\bin\Debug\net10.0\google flow custom.exe"`
- **MCP 정적/단위 테스트 (10종, 크레딧 0):** `node --check mcp/index.mjs` 후 `npm --prefix mcp test`
- **Claude Code MCP 등록:** `claude mcp add -s user google-flow-custom -- node "H:/source/repos/google flow custom/mcp/index.mjs"`

---

## 상세 문서 라우팅 (docs/handover/)

| 문서 | 다루는 내용 / 언제 읽는가 |
|---|---|
| [architecture-and-setup.md](docs/handover/architecture-and-setup.md) | 프로젝트 개요, 2026-11-25 초기 실측, 설계 의도, 핵심 파일, Dead Ends, DOM 확인·빌드 상세 ([README.md](README.md) 포함) |
| [mcp-features-and-ui.md](docs/handover/mcp-features-and-ui.md) | 2026-12-06~15 영상 생성, Nano Banana 3/2K/투명 배경, 레이어 분리(`flow_*_layer`), 홈 `프로젝트` 탭 자동 전환 상세 |
| [typography-pipeline.md](docs/handover/typography-pipeline.md) | `flow_generate_typography`(프롬프트 글은 `mcp/tools/typography_prompt.mjs`, 창 조작은 `typography.mjs`), 한글·일본어 보호, `FACE_RULE`, 애니 로고 모드, 정책 필터 순화(`safety.mjs`), 1:1/16:9 실전 규칙 |
| [watermark-removal.md](docs/handover/watermark-removal.md) | `Scripts/remove_watermark.py`, 고정 위치·고리 별 감지, 2K/RGBA 알파 복원, `adb-mcp` 호환성 상세 |
| [audit-2026-11-28.md](docs/handover/audit-2026-11-28.md) | 2026-11-28 2차 전체 감사 버그·병목 수정, 보안 점검, 회귀·MCP 실호출 검증 절차 |
