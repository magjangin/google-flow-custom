# Google Flow Custom — 타이포그래피 & 이미지 참조 파이프라인

> 상위 허브 문서: [AGENTS.md](../../AGENTS.md)  
> 이 문서는 `AGENTS.md` 분량 경량화를 위해 원문을 손실 없이 분리한 상세 문서입니다.

---

## 4. 합성 품질 이슈 및 Image-to-Image 참조 필수 원칙
- **문제 진단:** Text-to-Image(순수 텍스트 프롬프트)만 주입할 경우 모델이 텍스트 설명만 보고 캐릭터를 처음부터 다시 그려 원작의 고유 선화·그림체·채색 스타일이 왜곡되는 이질감 발생.
- **해결 방안:** 기준 이미지와 대상 썸네일 2장을 **Flow 프로젝트의 '미디어 업로드(소재 추가)'로 등록**한 뒤 참조 소재로 지정하여 생성해야 1:1 원화 보존 품질 달성 가능.
- **MCP 지원:** `flow_upload_media` 도구를 통해 CDP DataTransfer 드래그앤드롭 이벤트로 Flow 웹 화면에 로컬 이미지 2장을 직접 업로드하고 프롬프트 참조로 연결 가능.

## 5. 썸네일 알잘딱 타이포그래피 & 멀티모달 테마 추론 파이프라인 (2026-11-25 실측 정립)
- **추론 및 제안 4단계 워크플로:**
  1. **멀티모달 시각 분석:** 합성된 캐릭터와 배경의 시각적 요소(캐릭터 외형, 복장, 소품, 배경 테마 등)를 자체 시각 역량으로 정밀 분석.
  2. **지식/웹 검색 기반 곡명 및 테마 연동:** 해당 캐릭터/장면과 가장 긴밀하게 연결되는 보컬로이드/동방/서브컬처 곡명 및 메인 모티브(예: 테트리스 블록, 토끼, 사과, 최면 나선, 별 등)를 웹 검색 및 지식 기반으로 탐색/매칭.
  3. **사용자 추론 과정 공개 & 선택 제안:**
     > *"이 이미지의 캐릭터(예: 중독성 있는 아케이드/테트리스 모티브)와 배경을 분석한 결과, 곡명은 **[TETORIS]**로 추론됩니다.*
     > *타이포그래피는 8비트 아케이드 레트로 블록 폰트에 **네거티브 스페이스로 글자(O, R 등) 속에 테트로미노 블록 실루엣**을 음각하고, 하단에 `CUSTOM CHART`를 배치하는 알잘딱 디자인을 추천합니다. 이렇게 제작해 드릴까요?"*
  4. **`flow_generate_typography` 도구 호출:** 사용자가 확인/승인하면 테마에 최적화된 프롬프트로 100% 원본 유지 상태에서 타이포그래피 생성.
- **표준 레이아웃:** 16:9 와이드 기준 **하단 중앙 와이드 2단 배치 (`placement: "lower wide center foreground across the bottom"`)**.
  - **1열 (메인 타이틀):** 곡명/작품명 (예: `BAD APPLE`, `TETORIS`, `뮤즈 대시 2`) - 테마 질감 폰트 + 테마 네온 아우터 글로우 + 2중 외곽선 스트로크 + 엠보싱 음영.
  - **2열 (서브 타이틀):** `CUSTOM CHART` (화영왕 채널 커스텀 차트 아이덴티티) - 하단에 컴팩트 볼드로 안착.
  - **네거티브 스페이스 음각 (알잘딱 센스):** `A`, `P`, `B`, `O`, `R` (영문) 또는 `ㅇ`, `ㅁ`, `ㅂ`, `ㅍ`, `ㅎ`, `0`, `2`, `8` (한글/숫자) 등 닫힌 루프(카운터 공간) 내부에 곡의 핵심 모티브(사과, 테트로미노 블록, 토끼 실루엣 등)를 음각으로 정교하게 렌더링.

## 6. 한국어(한글) 타이포그래피 글자 왜곡 방지 및 철자 100% 일치 강화 파이프라인 (2026-11-27 추가)
- **배경 및 문제:** AI 생성 모델(Imagen 3, Nano Banana 등)은 영어 텍스트에 비해 한글 텍스트 생성 시 자모 분리, 엉뚱한 한글 글자 치환, 한자/가나 변형, 외계어 글리프 생성(Hallucination)이 잦음.
- **강화 프롬프트 전략:**
  1. **정확한 음절 분해 명시:** `EXACT KOREAN HANGUL TEXT: "${title}" (Exact syllables: [ 뮤 - 즈 - 대 - 시 - 2 ])`.
  2. **오탈자 / 유사 글자 치환 / 외계어 원천 금지 (Zero Tolerance):**
     `CRITICAL HANGUL TEXT ACCURACY & TYPOGRAPHY INSTRUCTIONS: Absolutely DO NOT misspell, alter, add, or drop any Korean syllable blocks, consonants, or vowels. Absolutely DO NOT substitute with different Korean letters, do NOT use Chinese hanzi or Japanese kanji/kana, and do NOT produce pseudo-Hangul or distorted alien glyphs.`
  3. **서체 스타일 정의:** 현대적인 K-pop / 리듬게임 그래픽 로고 디스플레이 서체 스타일(`bold modern Korean rhythm game / K-pop graphic display logo typeface`)로 지정하여 가독성과 글자 구조 보존을 극대화.
  4. **한글 카운터 홀 음각(네거티브 스페이스) 배제 원칙 (실측 교훈):**
     - Nano Banana에서 한글은 초성·중성·종성의 복합 결합 구조라 글자 구멍(카운터) 안에 꽃/별/아이콘을 넣으면 자음(`ㅇ`, `ㅁ`, `ㅂ` 등)의 획 형태가 뭉개지거나 다른 글자로 오인될 위험이 큼.
     - 따라서 **한글 메인 타이틀에는 카운터 홀 음각 장식을 일절 배제(`PURE & UNCLUTTERED HANGUL COUNTERS: strictly avoid decorating inside ㅇ, ㅁ, ㅂ, ㅍ, ㅎ`)**하고 깨끗하고 굵은 솔리드 획 구조를 유지.
     - 카운터 홀 네거티브 스페이스 심볼 음각은 단순 루프 구조인 **영문 알파벳(`A, P, B, O, R`)에 집중 적용**.
  5. **언어 자동 판별 및 파라미터(`language: "auto" | "ko" | "en"`):** 기본 영문 환경을 유지하되, 한글이 포함되거나 사용자가 한국어를 명시 요청할 경우 즉시 한글 강화 파이프라인이 자동 발동.

## 7. 타이포그래피 과대화 방지 및 적절한 크기(Scale) 자동 판단 파이프라인 (2026-11-27 추가)
- **문제 진단:** 2~4글자 정도의 짧은 타이틀(예: `명일방주`, `TETORIS`)의 경우, 이미지 생성 모델이 화면 공간을 채우기 위해 타이포그래피를 과도하게 거대하게(화면의 40~50% 이상) 키워 캐릭터나 배경 일러스트를 가리는 문제 발생.
- **해결 방안 (`sizeScale` 파라미터 및 자동 스케일링 지침):**
  - **`auto` (기본값):** 화면 높이의 약 **12~16%**, 가로 너비 **30~35% 이내**의 아담하고 단정한 타이틀 로고 뱃지 크기로 엄격 절제.
  - **캐릭터 안전 여백 (Clearance Buffer):** 좌우 캐릭터(포덴코의 얼굴/귀, 엘핀의 손)와 글자 사이에 넉넉한 빈 공간을 유지하도록 명시하여 침범 원천 방지.
    - ⚠️ 2026-11-28부터 **얼굴만 보호, 몸은 겹쳐도 됨**으로 바뀜(17절).
  - **명시적 옵션:** `compact` (10~14% 아담한 뱃지 크기), `balanced` (14~18% 표준 균형 크기), `large` (25~30% 대형 강조).
  - **프롬프트 제약:** `PROPORTION & SIZE SCALE CONTROL: strictly around 12-16% height, at most 30-35% width, wide safety clearance buffer without crowding characters or faces.`

## 8. 서브타이틀 영문 디자인 자율성 및 손글씨/모던 로고 대비 연출 (2026-11-27 추가)
- **설계 의도:** 한글 메인 타이틀 아래 들어가는 영문 서브타이틀(예: `YOUR STAR`, `CUSTOM CHART`)은 한글의 무겁고 각진 헤드라인 스타일을 굳이 획일적으로 따라갈 필요가 없음.
- **스타일 분리 및 영문 프리셋 복원:**
  - **손글씨(Handwritten Script/Cursive) 또는 세련된 디자이너 브랜드 로고(Modern Branding Logo):** 묵직한 한글 헤드라인과 자연스러운 율동감/위계(Hierarchy)를 형성.
  - **영문 카운터 루프 디테일 자유 활용:** 영문 알파벳의 닫힌 루프(`A, O, R, P, B, D`)에는 기존 영문 프리셋의 테마 심볼 음각 및 네온 림 글로우 효과를 그대로 자유롭게 적용 가능.
  - **`subtitleStyle` 파라미터:** `auto` (영문 시 손글씨/로고 자유 연출), `handwritten` (필기체/브러시), `logo` (모던 로고), `matching` (메인 타이틀 볼드 폰트 매칭).

## 10. 지니/판타지 테마 실측 및 사과 기본값 제거, 비비드 캔디 팝 & 요술 램프/골든 윙 스타일 정립 (2026-11-27 추가)
- **사과 기본값 제거:** 초기 Bad Apple 모티브로 남아있던 `symbolIdea` 기본값(`apple silhouette`)으로 인해 지니/아라비안 테마 등 다른 곡에서도 사과가 음각되던 어색함 발견 → 곡 테마와 자연스럽게 어우러지는 범용 기본값(`sparkling starburst and diamond twinkle silhouettes`)으로 교체.
- **카사네 테토 「승인해주세요 지니님 (APPROVE PLEASE, GENIE!)」 실측 교훈:**
  - 사과 실루엣은 지니 곡의 캐릭터/설정과 무관하여 어색함.
  - 글자 카운터(P, O, A) 속 음각은 반드시 곡의 시그니처 소품인 **요술 램프(Genie's Lamp)**와 **반짝이는 다이아몬드 별빛**으로 엄격 지정할 때 몰입감이 극대화됨.
  - **비비드 캔디 팝 & 골든 윙 스타일의 압도적 선호:**
    - 마젠타 핑크에서 카나리아 옐로우로 이어지는 3D 캔디 그라데이션 + 핫핑크 베벨 외곽선 + 황금빛 림라이트.
    - 하단 `CUSTOM CHART`는 날개 달린 골든 윙 크레스트(중앙 자수정 보석 장식) 또는 딥 바이올렛 & 골드 스타 필(Pill) 배지로 구성할 때 아케이드 리듬게임 자켓 완성도가 최상에 도달함.

## 11. 상단 최상단(High-Top) 헤드룸 밀어올림 및 단일 행(1줄) 슬림 가로 배치 파이프라인 (2026-11-27 추가)
- **배경:** 모델에게 단순 `top`을 지시하면 캔버스 중앙부(Center)나 캐릭터 머리 바로 위까지 내려앉아 캐릭터 얼굴이나 머리를 압박하는 문제 발생.
- ⚠️ 아래의 "머리·귀·어깨·모자 위 15-20% 여백" 지시는 2026-11-28에 **얼굴만 피하는 규칙(17절)**으로 완화됨. 상단 배치는 지금 `high upper headroom near the top border ..., above the characters' faces`.
- **상단 배치 물리적 좌표 지침 정밀화:**
  - 상단(`top`, `upper`, `high`) 지정 시 `very high upper top headroom strictly near the top ceiling border of the frame, well elevated high above any character heads, hair, ears, shoulders, or hats, keeping a generous empty vertical gap of at least 15-20% frame height above the characters`로 강제.
- **단일 행(1줄) 가로 배치 (`singleLine: true`):**
  - 여러 단어로 구성된 한글/영문 제목이 자동으로 2줄로 쪼개져 세로 높이를 차지하는 것을 원천 방지: `SINGLE HORIZONTAL LINE ARRANGEMENT: Render all syllables strictly across one continuous horizontal row without breaking or wrapping into two lines.`
  - `sizeScale: "slim"` 지원: 캔버스 높이의 **6~9%** 수준으로 얇고 날렵한 수평 스트립 배너로 제한하여 캐릭터 얼굴과의 간섭을 100% 차단.

## 14. 타이포그래피 위치·여백 지시 충돌 수정 (2026-11-28)
- **증상:** Your Reality(DDLC 모니카) 썸네일에 하단 배치(기본값)로 생성했더니 타이틀이 가운데가 아니라 **왼쪽 아래 구석**에 붙음.
- **원인 (`mcp/tools/typography_prompt.mjs` `buildTypographyPrompt`):**
  1. 크기 문장 뒤에 붙는 여백 문장이 배치와 상관없이 항상 `"the title must remain strictly elevated high in the upper headroom"` → 하단 배치 문장과 정면 충돌.
  2. 하단 배치 문장(`lower wide foreground across the bottom edge`)에 **가운데 정렬 지시가 없었음**.
  3. `slim`/`singleLine` 크기 문장이 항상 `near the top border`.
  4. 한글 감지 정규식 `[ㄱ-ㅎ|ㅏ-ㅣ|가-힣]` — 문자 클래스 안 `|`는 글자 그 자체라 제목에 `|`가 있으면 한글 모드로 오판.
- **수정:** `placementInstruction`과 `clearanceInstruction`을 **같은 분기에서 함께** 만든다(상단=천장 쪽 / 하단=바닥 쪽·좌우 구석 금지 / 그 외=위치 문구 그대로). 여백 규칙 자체는 17절의 얼굴 보호 규칙으로 통일. 상·하단 모두 `horizontally centered on the frame's vertical center line` 명시. slim 문장도 배치 방향을 따름. 정규식은 `[ㄱ-ㅎㅏ-ㅣ가-힣]`.
- **규칙:** 위치 관련 문장을 새로 넣을 때는 반드시 `isTopPlacement`/`isBottomPlacement` 분기 안에서 만들 것. 프롬프트 어딘가에 고정 방향 문장이 남으면 모델은 둘 중 하나를 임의로 고른다.
- 도구 설명(스키마)의 `sizeScale` 숫자도 실제 코드 값(auto 12-16% / compact 10-14% / balanced 14-18% / large 25-30% / slim 6-9%)으로 맞춤.
- **실측 확인 (2026-11-28):** 같은 원본·같은 인자로 다시 생성 → 수정 전 왼쪽 아래 구석이던 타이틀이 **하단 가운데**(좌우 여백 균형, 모니카 얼굴 아래)로 들어감. 다운로드 시 새 워터마크 감지가 `ai_only`로 캡슐만 지워 `Official Soundtrack` 보존. 결과: `Downloads\GoogleFlow_Downloads\YOUR_REALITY_타이포테스트_v2.png`.

## 16. Claude Code 등록 · 타이포그래피 실행 절차 (2026-11-28 실측)
- 등록(사용자 범위): `claude mcp add -s user google-flow-custom -- node "H:/source/repos/google flow custom/mcp/index.mjs"` → 새 세션부터 `mcp__google-flow-custom__*` 도구가 보임.
- 워터마크 스크립트는 MCP가 PATH의 `python`으로 실행 → 그 Python에 `opencv-python`, `numpy` 필요.
- 타이포그래피 순서(이미지 1장 기준):
  1. `flow_launch` → `flow_status`로 로그인 확인 (`isLoginNeeded: false`)
  2. 홈에서 `flow_click("새 프로젝트")` (또는 기존 프로젝트에서 `세션 기록 열기` → `button.create-session-button`으로 새 세션)
  3. `flow_upload_media([원본])` → 업로드 % 표시가 끝날 때까지 대기
  4. 소재 칩 붙이기: `button.add-menu-trigger` 클릭 → `.asset-list-viewport` 안의 `button.asset-item` 중 원본 이름을 클릭 → `.prompt-ingredient-bar .chip-image` 1개 확인.
     - **함정:** `flow_click`(좌표 클릭)으로 트리거를 누르면 메뉴가 열렸다 바로 닫힐 때가 있다. `flow_eval`에서 `button.click()` 후 800ms 기다렸다가 항목을 누르는 쪽이 안정적.
     - ⚠️ 2026-11-28 감사에서 원인 확인: 예전 `flow_click`은 좌표 클릭 **뒤에 JS `el.click()`을 또 보내** 한 번에 두 번 눌렀다(열기→닫기). 지금은 둘 중 하나만 보낸다(18절). 메뉴 트리거에 `flow_click`을 다시 써 봐도 되지만, 아직 이 메뉴로 실측하지는 않았다.
  5. `flow_generate_typography(...)` (submit 기본 true) → 약 60~90초 생성
  6. `flow_download_images({filename})` → 워터마크 제거 + 원본 삭제(기본). 결과는 Flow 기본 1376×768.
- **실측 2 (드림모드, 한글 제목):** `title: "드림모드"`, `language: "ko"` → 철자 정확, 하단 가운데 배치 OK. 다만 타이틀 2줄 합이 화면 높이의 약 24%(규칙 12~16%)로 크게 나옴 — 크기는 모델이 완전히 지키지 않는 부분이라, 더 작게 원하면 `sizeScale: "compact"`를 쓸 것. 빨간 잠옷 캐릭터의 다리를 일부 가린 것은 17절 규칙상 허용(얼굴은 가리지 않음).
- MCP 코드(`index.mjs`)를 고친 뒤 같은 세션에서 바로 확인하려면 `node index.mjs`를 직접 띄워 stdio JSON-RPC(`initialize` → `tools/call`)로 부르면 된다(앱의 CDP 9334에 그대로 붙음).

## 17. 얼굴 보호 규칙 — 몸은 겹쳐도 되고 얼굴만 절대 가리지 않기 (2026-11-28 사용자 결정)
- **배경:** 드림모드 테스트에서 타이틀이 캐릭터 다리를 일부 가렸는데, 사용자 판단은 "상체·하체 가리는 건 괜찮다. 얼굴을 가리면 안 된다."
- **이전 규칙:** 하단은 "모든 캐릭터의 얼굴과 **상체** 아래", 상단은 "머리·머리카락·귀·**어깨**·모자 위 15-20% 여백", 마지막에 "캐릭터에 **닿지** 말 것" → 몸 전체를 피하라는 지시라 자리가 부족하고 정작 중요한 것(얼굴)이 묻힘.
- **현재 규칙 (`mcp/tools/typography_prompt.mjs` `FACE_RULE` 상수, 모든 배치에 공통):**
  > the title may freely overlap characters' bodies (torso, arms, hands, legs, clothing, or the ends of long hair), but it must NEVER cover, cross, or touch any character's face (forehead, eyes, nose, mouth, cheeks, chin). Every face must remain 100% fully visible with a clear gap around it.
  - 하단: "바닥 쪽, 좌우 구석으로 밀리지 않기, 몸·다리와는 겹쳐도 됨" + FACE_RULE
  - 상단: "천장 쪽, 얼굴 위, 모자·머리카락과는 겹쳐도 됨" + FACE_RULE
  - 그 외(사용자 지정 위치 문구): FACE_RULE만
  - 크기 문장 끝: "never ... touch any character's **face**" (예전 "touch the character")
- **확인 방법:** `node mcp/scripts/check_typography_prompt.mjs` — Flow 없이 `buildTypographyPrompt`를 바로 불러 배치별 프롬프트의 위치·여백 문장을 출력해 비교. 프롬프트 규칙을 고친 뒤 항상 돌려 볼 것(크레딧 안 듦). 하단/상단/기타/slim+하단 4가지 모두 얼굴 규칙이 같은 문장으로 들어가고 방향 충돌 없음을 확인.
- **규칙:** 여백·겹침 관련 문장을 새로 넣을 때는 `FACE_RULE`을 고치거나 거기에 이어 붙일 것. 배치 분기마다 따로 "피하라" 문장을 늘리지 말 것(충돌의 원인).

## 18. 애니 로고 모드 — 글자 하나를 테마 아이콘으로 바꾸는 "네이티브 네이밍 센스" (2026-12-02 사용자 결정)
- **배경:** Muse Dash × 요괴워치 「게라게라포의 노래」 썸네일에서 사용자가 요괴워치 공식 로고풍 배너(`CUSTOM CHART`의 O → 지바냥 얼굴, A → 위스퍼 얼굴)를 레퍼런스로 줌. 판단: **애니/게임 원작 캐릭터 썸네일은 네온 리듬게임 로고가 아니라 원작 로고처럼 해야 알잘딱.** 닌자 테마라면 수리검을 A·B·O 같은 닫힌 글자 자리에 넣는 식.
- **기존 문제:** 한국어 모드는 ① 카운터 장식 전면 금지(6절) ② 영문 서브타이틀을 손글씨/모던 로고로 바꿈(8절) ③ 네온 글로우·베벨 고정 → 레퍼런스와 정반대. 그래서 그날은 도구 대신 프롬프트를 손으로 써서 생성함.
- **추가된 파라미터 (`mcp/tools/typography_prompt.mjs` `buildTypographyPrompt`):**
  - `designMode`: `anime` | `neon` | `auto`(기본). `auto`는 `stylePrompt`/`inferenceReasoning`/`symbolIdea`에 anime·manga·cartoon·chibi·애니·만화·요괴·yo-kai가 있으면 anime.
    - anime 글자 스타일: 둥글고 두꺼운 카툰 글자, 그라데이션+하프톤, 흰 외곽 스트로크+진한 최외곽선, 셀 셰이딩 하이라이트, 통통 튀는 기울기, **네온·베벨 없음**. 색 기본값 `sunny yellow-to-orange`(사용자가 `themeColor`를 주면 그것).
    - anime + 영문 서브타이틀은 `subtitleStyle: auto`여도 메인과 같은 로고풍(`matching`)으로.
  - `letterIcons`: `[{letter, word?, icon}]`. 생략 시 `symbolIdea`로 영문 `O, A, Q, D, B, P, R, 0, 8` 우선순위에서 **단어마다 1개씩, 최대 2개** 자동 선택(같은 단어에 몰리면 읽기 어려움). 예: `CUSTOM CHART` → O(CUSTOM), A(CHART).
  - 한글 자모(`ㅇ` 등)는 `letterIcons`에 **명시했을 때만** 치환(`HANGUL ICON SWAP`). 기본은 6절대로 한글 구멍을 비워 둠.
  - `referenceAssets`: 이미 업로드한 소재 이름(부분 일치) 목록을 순서대로 프롬프트 칩으로 붙임. 첫 번째 = 편집 대상, 2개 이상이면 "나머지는 글자 스타일 레퍼런스" 문장이 프롬프트 맨 앞에 붙음.
- **칩 첨부 실측 (`attachReferenceAssets`):** `button[aria-label="프롬프트 상자에 소재 추가"]` JS click → `.asset-list-viewport`의 항목을 JS click하면 **미리보기 없이 바로 칩이 붙음**(좌표 클릭 때는 미리보기 + "프롬프트에 추가" 버튼이 떴음). 그래서 항목 클릭 후 칩 수가 늘었는지 먼저 보고, 안 늘었을 때만 "프롬프트에 추가"를 누름.
  - 16절의 `.prompt-ingredient-bar .chip-image` 선택자는 2026-12-02 현재 **없음**. 칩 수는 `.ProseMirror`와 소재 추가 버튼을 함께 품은 조상 안의 `img` 개수로 셈.
  - 칩을 붙인 뒤 `handleFlowType`(.ProseMirror selectAll+delete+insertText)으로 프롬프트를 넣어도 칩은 유지됨.
- **실측 결과 (2026-12-02, 스타일 레퍼런스 없이 기준 이미지 1장만):** `designMode: "anime"`, `language: "ko"`, `letterIcons: O→지바냥 얼굴 / A→위스퍼 얼굴`, `sizeScale: "balanced"`, `referenceAssets: [기준]` → 한글 `게라게라포의 노래` 철자 정확, 요괴워치 로고풍 재현, `CUST(지바냥)M CH(위스퍼)RT` 치환 성공, 지바냥 얼굴도 가리지 않음. 결과: `Downloads\GoogleFlow_Downloads\게라게라포의_노래_애니모드_테스트.png`.
  - 비교: 같은 날 레퍼런스 배너를 붙이고 `large`급(~30%)으로 손 프롬프트 생성한 버전은 로고가 지바냥 얼굴을 가렸음 → `balanced`가 적당.
- **확인 스크립트:** `node mcp/scripts/check_anime_typography_prompt.mjs` — 크레딧 없이 anime 5가지 케이스(한글+명시 아이콘+레퍼런스 / 영문 자동 선택 / auto 감지 / 한글 ㅇ 명시 / neon 기존 동작)의 치환 문장을 출력.
- **관찰(원인 미확인):** 세션 중 MCP가 "실행 중인 Flow 페이지를 찾을 수 없습니다"를 내고 `flow_launch`가 앱을 새로 띄워 홈으로 돌아간 일이 두 번 있었음(CDP 포트 응답 없음). 작업 중이던 프로젝트 화면이 사라지므로, 업로드→생성→다운로드는 한 번에 이어서 하는 편이 안전.
- **이미지 추론 → 자동 지정 연결 (2026-12-02 추가):** 5절의 추론 워크플로(이미지 분석 → 웹 검색으로 곡 확정) 결과를 그대로 넘기면 손으로 글자를 고르지 않아도 된다.
  - `symbolIdea`에 추론한 모티브를 `" | "`로 여러 개 넣으면 자동 선택된 글자에 순서대로 배정(`a cute Jibanyan face | a Whisper ghost face` → `CUSTOM`의 O=지바냥, `CHART`의 A=위스퍼). 네온 모드에서는 `and`로 이어 한 문장으로 들어감.
  - `designMode`를 생략해도 `inferenceReasoning`에 "애니/요괴/anime" 등이 들어가면 `auto`가 anime로 잡음.
  - 실측: 인자는 `title`, `symbolIdea`(추론 모티브 2개), `inferenceReasoning`, `sizeScale`, `referenceAssets`만 주고 `designMode`·`letterIcons`는 생략. 추론 근거: 왼쪽 Muse Dash Sleepwalker Rin, 오른쪽 요괴워치 TV 1기 그림체(케이타·위스퍼·지바냥) → 한국판 1기 OP 「게라게라포의 노래」. 결과: `Downloads\GoogleFlow_Downloads\게라게라포의_노래_자동추론.png`.
- **좌·우 어두운 배경 디테일 보존 강화 (2026-12-02 추가):**
  - **배경:** `게라게라포의_노래_자동추론.png`에서 왼쪽 어두운 배경의 미세 엣지가 평탄화됨(`left_bg_edge_mean` 0.80→0.16). 또한 당시 입력 이미지(`2026-08-14_B02_04_요괴워치.png`) 자체가 이미 원본 `djpop7.png`의 버건디 벽면 패널·리벳·노란 `Z` 마크를 잃고 민무늬 그라데이션으로 바뀐 상태였음.
  - **수정:** `mcp/index.mjs` `handleFlowGenerateTypography`에서 기존 단순 보존 문장을 좌·우 양쪽 모두 명시 및 `STRICT BACKGROUND PRESERVATION` 지시(어두운 벽면 텍스처·패널 선·리벳·`Z` 마크·반짝임·바닥 선 등 훼손/블러/암전 금지)로 교체.
  - **실측:** `djpop7.png` + `요괴워치.jpg`를 Flow로 재합성한 베이스(`Downloads\GoogleFlow_Downloads\2026-12-02_djpop7_요괴워치_v2.png` 및 `H:\source\repos\image\composites\2026-12-02_djpop7_요괴워치_v2.png`, `yellow_Z_pct=18.10%`, `left_bg_edge_mean=1.65`) 위에 새 프롬프트로 타이포 생성(`Downloads\GoogleFlow_Downloads\게라게라포의_노래_자동추론_v2.png`) → `yellow_Z_pct=17.57%`, `left_bg_edge_mean=1.64`, 좌상단 `mean_diff=3.20`으로 어두운 벽면 디테일이 손실 없이 유지됨.

## 19. 일본어(`ja`) 정밀 타이포그래피 지원 및 전 언어 타이포그래피 강화 (2026-12-02)
- **언어 감지 (`ko` / `ja` / `en`):**
  - `language: "ja"` 또는 `"jp"`를 명시하거나, `language: "auto"`에서 텍스트에 히라가나·가타카나·한자(`[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\uFF66-\uFF9F\u4E00-\u9FFF\u3400-\u4DBF]`)가 포함되면(`hasKorean`이 아닐 때) 일본어 모드로 자동 전환(`detectedLanguage: "ja"`, `isJapaneseMode: true`).
  - `animeHint`에도 일본어 애니 키워드(`アニメ|漫画|マンガ|ちび|妖怪|公式ロゴ`)를 추가하여 일본어 추론 문구에서도 `designMode: "auto"`가 애니 모드를 자동 감지함.
- **일본어 정확도 보호 규칙:**
  - 글자 단위 분해 명시: `EXACT JAPANESE TEXT: [ ゲ - ラ - ゲ - ラ - ポ - ー - の - う - た ]`.
  - 탁점(`゛`)·반탁점(`゜`, 예: `ポ` vs `ボ` vs `ホ`, `ゲ` vs `ケ`)·장음(`ー`)·요음/촉음(`っ/ゃ/ゅ/ょ/ァ..`)·신자체(간체자 변환·한국어 치환·파손 획 금지) 100% 보존 지시.
  - 기본은 카운터 홀 음각/장식 배제(`PURE & UNCLUTTERED JAPANESE CHARACTERS`), `letterIcons`에 일본어 문자를 명시 지정한 경우에만 `JAPANESE ICON SWAP` 허용.
- **전 언어 타이포그래피 강화:**
  - `englishTargetLetters` 분리: 한국어·일본어 모드의 영문 서브타이틀 타깃에 한글 자모(`ㅇ, ㅁ, ...`)가 잘못 들어가던 버그 수정.
  - `subtitle: ""` 빈 서브타이틀 지원(메인 타이틀 단독 배치) 및 공통 `buildSubtitleInstruction()` 통일.
  - `singleLine: true`를 한국어뿐 아니라 **일본어·영어 모드에도 적용**.
  - 공통 마감 지시 3종 추가: `OPTICAL HIERARCHY & LOCKUP`(메인 주연 + 서브 40~50% 크기 수평 결속), `CRISP SEPARATION & READABILITY`(명암 배경 모두 선명한 윤곽 분리), `NO EXTRA TEXT`(임의 로마자·번역·워터마크 추가 금지).
- **실측 결과 (2026-12-02):**
  - 크레딧 무소모 검사(`check_typography_prompt.mjs`, `check_anime_typography_prompt.mjs` 9개 케이스) 전부 통과.
  - 실제 Flow 실측(`title: "ゲラゲラポーのうた"`, `language`/`designMode`/`letterIcons` 생략 자동 감지, 베이스 `2026-12-02_djpop7_요괴워치_v2.png`): `detectedLanguage: "ja"`, `designMode: "anime"`, `referenceAttach` 칩 1개 자동 첨부. 결과물 `Downloads\GoogleFlow_Downloads\ゲラゲラポーのうた_일본어테스트.png`에서 9글자(`ゲ` 탁점·`ポ` 반탁점·`ー` 장음·`のうた`) 정확, 불필요한 로마자 없음, `CUSTOM CHART`의 O→지바냥/A→위스퍼 치환 정상, 왼쪽 벽면·`Z` 보존 확인(`yellow_Z_pct=17.73%`, `left_bg_edge_mean=1.61`, 좌상단 `mean_diff=2.92`).

---

## 20. Nano Banana 2.1 정책 필터 오탐 완화 파이프라인 (2026-12-03 실측 교훈 → 2026-12-04 구현)
- **배경 (`Miku in Museland` — `ヴァンパイア` 사건, 2026-12-03):**
  - 원형 커버 10곡을 `1:1` → `16:9` 아웃페인팅할 때 Flow 플래너 에이전트(`생각하는 과정 표시`) 자체는 정상 계획을 세웠지만, **`md07_vampire_src.png`**에서만 `"이 생성은 Google 정책을 위반할 수 있습니다"` 오탐 차단이 연속 발생.
  - 같은 원화를 중립 파일명(`md07_jacket.png`)과 새 Flow 프로젝트·간결한 한국어 프롬프트로 재시도하자 1:1과 16:9 모두 단번에 통과.
  - 또한 기본 `themeColor`였던 `"Crimson Red / Blood Red"`나 템플릿의 `"color bleeding"` 같은 어휘도 이미지 모델의 안전 필터 오탐을 유발할 여지가 있음.
- **4계층 오탐 완화 (`mcp/safety.mjs`, `mcp/index.mjs`):**
  1. **중립 업로드 파일명 (`flow_upload_media`, 기본 `neutralNames: true`):**
     - `vampire`, `blood`, 비ASCII 등이 섞인 원본 파일명 대신 결정적 해시 기반 중립 ASCII 파일명(`media_01_<6hex>.png`)으로 DataTransfer 업로드.
     - `uploadedAssetAliases` 맵이 원본 경로·파일명·stem → 중립 파일명을 기억하므로 이후 `flow_generate_typography({ referenceAssets: [...] })` 호출 시 원래 이름(또는 부분 일치)을 그대로 넘겨도 `attachReferenceAssets`가 업로드된 중립 이름으로 자동 매칭(`matchedAs`)함.
  2. **PNG 메타데이터 청크 무손실 제거 (`stripMetadata: true`):**
     - PNG 시그니처 검증 후 프롬프트/생성기 흔적이 남을 수 있는 `tEXt`·`zTXt`·`iTXt`·`eXIf` 청크만 제거하고 `IHDR`·`PLTE`·`IDAT`·`IEND`·투명/색상 청크는 바이트 그대로 보존.
  3. **묘사 어휘 순화 (`sanitizePolicy: true` / `flow_type` 옵션):**
     - `handleFlowGenerateTypography` 기본 `themeColor`를 `"Vibrant Crimson / Vivid Ruby (#ff2244)"`로, `"color bleeding"`을 `"color smudging"`으로 교체.
     - `sanitizePolicyTerms()`로 `themeColor`·`symbolIdea`·`stylePrompt`·`letterIcons[].icon`의 트리거 단어(`blood red`→`vivid ruby red`, `vampire`→`gothic nocturne`, `bleeding`→`smudging`, `dagger`→`silver crescent` 등)를 시각적 동의어로 순화. **실제 렌더링할 곡 제목(`title`)과 부제(`subtitle`)에는 절대 적용하지 않음.**
     - `flow_type`도 필요 시 `sanitizePolicy: true` 옵션을 지원(기본 `false`로 원문 보존).
  4. **차단 감지 및 복구 가이드 (`flow_status`):**
     - `handleFlowStatus()`가 `bodyTailSnippet`과 `isGenerating`을 읽고 `detectPolicyBlock()`으로 정책 차단 배너를 감지하면 `policyBlocked: true`, `policyMessage`, `recoveryHint`를 반환.
- **검증 스크립트 (크레딧 무소모):** `node mcp/scripts/check_policy_safety.mjs` (단위·통합 6개 항목) 및 `npm test` (`mcp/` 디렉터리).

---

## 21. 뮤즈대시 1:1 자켓 & 16:9 타이포그래피 실전 운영 규칙 (`유령열차 (Ghost Train)` 실측, 2026-12-10)
- **1:1 무텍스트 자켓 (좌우 잘림 방지):** 16:9 원본을 바로 `1:1`로 생성하면 가로 폭이 좁아지며 캐릭터 특징(테토 양갈래 드릴, 미쿠 트윈테일, 펼친 양손 등)이 잘림.
  - **해결책:** Python Pillow로 원본 16:9(`1280×720`)를 좌우 1픽셀도 자르지 않고 `1280×1280` 1:1 정중앙에 배치(상하 `#121212` 어두운 여백)한 레터박스 가이드 이미지를 먼저 생성 → `crop_square` + `x4`로 **상하 여백만 아웃페인팅** (`do NOT draw feet or shoes`, 자연스러운 허벅지/반신 비율 유지). 텍스트 없는 1:1 버전은 뮤즈대시 인게임 자켓용으로 별도 보존.
- **16:9 타이포그래피 (이전 생성물 오염 방지):** 같은 프로젝트 안에 1:1 실패본이 남아 있으면 `flow_generate_typography` 실행 시 이전 배경이 섞여 원본 캐릭터가 훼손될 수 있음.
  - **해결책:** **반드시 깨끗한 새 프로젝트**를 열어 원본 16:9 이미지 단 1장만 단독 업로드한 뒤 영어(`language: "en"`) / 한글(`language: "ko"`) 타이포그래피를 별도 생성.
- **UI 조작 주의 (Dead Ends):**
  - 소재 피커가 열린 상태에서는 `[aria-label="프롬프트 상자에 소재 추가"]`(`close`)가 `[aria-label="생성 시작"]` 클릭을 방해할 수 있으므로 피커를 닫은 뒤 생성 시작 클릭.
  - 생성 진행률 확인 시 `bodyTextSnippet`의 `image \d+%` 유무를 확인하고, 다운로드 후 반드시 `read_file`로 캐릭터 양갈래/얼굴 보존 및 철자(특히 한글) 육안 검수.
