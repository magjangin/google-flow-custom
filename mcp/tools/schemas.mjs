// ================= MCP Server JSON-RPC Protocol =================

export const TOOLS = [
  {
    name: "flow_launch",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: "Google Flow Custom 데스크톱 앱을 CDP 디버깅 모드로 실행하고 연결을 초기화합니다.",
    inputSchema: {
      type: "object",
      properties: {
        port: { type: "number", description: "CDP 원격 디버깅 포트 (기본값: 9334)" }
      }
    }
  },
  {
    name: "flow_status",
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: "현재 Google Flow 페이지의 URL, 제목, 로그인 상태, 생성 진행 여부, 정책 필터 차단 감지 여부(policyBlocked/recoveryHint) 및 DOM 요약 정보를 확인합니다. wait=true 시 생성이 끝날 때까지 대기합니다.",
    inputSchema: {
      type: "object",
      properties: {
        wait: { type: "boolean", description: "true면 생성이 완료되거나 정책 차단이 감지될 때까지 대기 후 반환 (기본값: false)" },
        timeoutMs: { type: "number", description: "wait=true일 때 최대 대기 시간(ms, 기본 60000, 최대 180000)" },
        pollIntervalMs: { type: "number", description: "wait=true일 때 상태 폴링 간격(ms, 기본 2000)" }
      }
    }
  },
  {
    name: "flow_navigate",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: "Google Flow 창 내에서 지정된 URL로 이동합니다. Flow 홈(https://flow.google.com/)으로 이동 시 기본으로 '프로젝트' 탭으로 자동 전환합니다.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "이동할 URL (기본값: https://flow.google.com/)" },
        openProjectsTab: { type: "boolean", description: "Flow 홈 이동 시 '프로젝트' 탭으로 자동 전환할지 여부 (기본값: true)" }
      }
    }
  },
  {
    name: "flow_eval",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description: "Google Flow 웹페이지 콘텍스트에서 임의의 JavaScript 코드를 실행하고 반환값을 얻습니다.",
    inputSchema: {
      type: "object",
      properties: {
        script: { type: "string", description: "실행할 JavaScript 코드" }
      },
      required: ["script"]
    }
  },
  {
    name: "flow_click",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description: "Flow 페이지의 특정 버튼이나 요소를 클릭합니다. CSS 선택자 또는 텍스트로 지정 가능합니다. 홈 화면에서 '새 프로젝트' 등 프로젝트 탭 요소를 찾을 때 현재 '빠른 흐름' 탭이라면 자동으로 '프로젝트' 탭으로 전환 후 클릭합니다.",
    inputSchema: {
      type: "object",
      properties: {
        selector: { type: "string", description: "CSS 선택자 또는 버튼 텍스트" }
      },
      required: ["selector"]
    }
  },
  {
    name: "flow_type",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description: "Flow 페이지의 입력 필드(프롬프트 창 등)에 텍스트를 입력합니다. 필요 시 sanitizePolicy로 정책 필터 오탐 유발 단어를 순화할 수 있습니다.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "입력할 텍스트(프롬프트)" },
        selector: { type: "string", description: "대상 CSS 선택자 (생략 시 첫 번째 입력 필드 또는 활성 요소)" },
        submit: { type: "boolean", description: "입력 후 생성 시작 버튼을 자동으로 클릭할지 여부 (기본값: false)" },
        sanitizePolicy: { type: "boolean", description: "Google 정책 필터 오탐 유발 영/한 단어를 시각적 동의어로 순화할지 여부 (기본값: false)" }
      },
      required: ["text"]
    }
  },
  {
    name: "flow_upload_media",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: "Google Flow 웹 화면에 로컬 이미지 파일들을 업로드(미디어/소재 추가)합니다. 정책 필터 오탐 방지를 위해 기본으로 PNG 텍스트/EXIF 메타데이터를 제거하고 중립 ASCII 파일명(media_01_xxxxxx.png)으로 업로드합니다.",
    inputSchema: {
      type: "object",
      properties: {
        files: {
          type: "array",
          items: { type: "string" },
          description: "업로드할 로컬 이미지 파일의 절대 경로 배열"
        },
        neutralNames: { type: "boolean", description: "오탐 유발 파일명(vampire, 비ASCII 등) 대신 중립 ASCII 파일명 사용 여부 (기본값: true)" },
        stripMetadata: { type: "boolean", description: "PNG 텍스트/EXIF 메타데이터 청크 무손실 제거 여부 (기본값: true)" },
        uploadNames: {
          type: "array",
          items: { type: "string" },
          description: "파일별 업로드 파일명 직접 지정 목록 (지정 시 neutralNames보다 우선)"
        }
      },
      required: ["files"]
    }
  },
  {
    name: "flow_generate_typography",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: "[이미지/썸네일/자켓 전용] 유튜브 썸네일 및 리듬게임 커스텀 차트·자켓용 멀티모달 테마 추론 기반 알잘딱 타이포그래피(2단 와이드 하단/상단 배치, 애니 원작 로고풍 글자→테마 아이콘 치환 또는 네온 글로우+네거티브 스페이스 심볼 음각, 한국어·일본어 글자 왜곡 방지, 참조 이미지 칩 자동 첨부)를 이미지 모드(mode: 'image', 기본 4개 x4)에서 생성합니다. ※ 영상 생성에는 절대 사용하지 말고 flow_generate_video를 사용하세요.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "메인 곡 또는 작품 제목 (예: BAD APPLE, TETORIS, 뮤즈 대시 2, ゲラゲラポーのうた)" },
        subtitle: { type: "string", description: "서브 타이틀 문구 (기본값: CUSTOM CHART, 빈 문자열 '' 시 메인 타이틀 단독 배치)" },
        themeColor: { type: "string", description: "테마 네온 발광 색상 (예: Crimson Red, Retro Arcade Cyan/Purple, Acid Green)" },
        symbolIdea: { type: "string", description: "글자 카운터(구멍) 안에 들어갈 테마 심볼. 이미지 추론으로 얻은 모티브를 ' | '로 여러 개 주면 애니 모드에서 자동 선택된 글자에 순서대로 하나씩 배정됨 (예: apple silhouette with stem / a cute Jibanyan face | a Whisper ghost face / spinning ninja shuriken)" },
        stylePrompt: { type: "string", description: "폰트 장르/질감 프롬프트 (예: retro 8-bit arcade brick grid tetromino style, sharp graffiti lettering, glossy holographic cyber pop)" },
        negativeSpaceTarget: { type: "string", description: "심볼이 음각될 대상 글자 (영문 기본값: A, P, B, O, R / 한글 기본값: ㅇ, ㅁ, ㅂ, ㅍ, ㅎ, 0, 2, 8, B, P, R, D / 일본어 기본값: O, A, P, B, R, D)" },
        placement: { type: "string", description: "배치 위치. 'bottom'/'lower'가 들어가면 하단 가운데(기본값: lower wide center foreground across the bottom), 'top'/'upper'/'high'가 들어가면 최상단 가운데. 둘 다 아니면 문구를 그대로 프롬프트에 넣음. 위치 문장과 여백 문장은 항상 같은 방향으로 생성됨" },
        inferenceReasoning: { type: "string", description: "시각 분석 및 웹 검색을 통해 도출한 테마/심볼 선정 추론 이유" },
        language: { type: "string", description: "타이포그래피 언어 모드 ('auto': 자동 감지(ko/ja/en), 'ko': 한국어 한글 철자 왜곡 방지 및 자모음 100% 일치 강화, 'ja': 일본어 히라가나·가타카나·한자·탁점/반탁점/장음 보호, 'en': 기본 영문 대문자 모드). 기본값: 'auto'" },
        sizeScale: { type: "string", description: "타이포그래피 크기 비율 제어 — 화면 높이 대비 ('auto': 2줄 합계 12-16%·너비 30-35% 이내, 'compact': 10-14%, 'balanced': 14-18%, 'large': 25-30%, 'slim': 6-9% 한 줄 띠). 기본값: 'auto'" },
        subtitleStyle: { type: "string", description: "서브타이틀 폰트 연출 스타일 ('auto': 영문 시 감각적 손글씨/모던 로고 자유 연출, 'handwritten': 스타일리시 필기체/브러시 손글씨, 'logo': 세련된 디자이너 브랜드 로고, 'matching': 메인 타이틀 매칭). 기본값: 'auto'" },
        singleLine: { type: "boolean", description: "메인 타이틀을 2줄로 쪼개지 않고 단일 행(1줄)으로 길게 수평 배치할지 여부 (기본값: false)" },
        designMode: { type: "string", description: "디자인 모드 ('anime': 애니/게임 원작 공식 로고풍 — 둥글고 두꺼운 글자, 그라데이션+하프톤, 흰 테두리+진한 외곽선, 네온 없음, 영문 글자 하나를 테마 아이콘으로 치환(요괴워치 로고처럼 O→지바냥 얼굴, 닌자면 A·B·O 구멍에 수리검). 'neon': 기존 리듬게임 네온 글로우+베벨+카운터 음각. 'auto': stylePrompt/inferenceReasoning/symbolIdea에 anime·manga·cartoon·애니·만화·アニメ·漫画 등이 있으면 anime, 아니면 neon). 원작이 애니/게임 캐릭터 썸네일이면 'anime' 권장. 기본값: 'auto'" },
        letterIcons: {
          type: "array",
          description: "애니 모드에서 글자→아이콘 치환 목록 (예: [{letter:'O', word:'CUSTOM', icon:'a cute Jibanyan face'}, {letter:'A', word:'CHART', icon:'a Whisper ghost face'}]). 생략하면 symbolIdea로 영문 O·A·Q·D·B·P·R 중 단어별로 최대 2개 자동 선택. 한글 자모(ㅇ 등)·일본어(ポ 등)는 명시했을 때만 치환하고, 기본은 구멍을 비워 둠",
          items: {
            type: "object",
            properties: {
              letter: { type: "string", description: "치환할 글자 (예: O, A, ㅇ, ポ)" },
              word: { type: "string", description: "그 글자가 들어 있는 단어 (선택, 예: CUSTOM)" },
              icon: { type: "string", description: "그 자리에 들어갈 테마 아이콘 (예: spinning ninja shuriken)" }
            },
            required: ["letter", "icon"]
          }
        },
        referenceAssets: {
          type: "array",
          items: { type: "string" },
          description: "이미 flow_upload_media로 올린 소재 이름(부분 일치) 목록. 순서대로 프롬프트 칩으로 붙인다. 첫 번째 = 편집할 기준 이미지, 나머지 = 글자 스타일 레퍼런스(예: 원작 로고/배너). 생략하면 칩을 붙이지 않음"
        },
        transparent: { type: "boolean", description: "Nano Banana 3 트루 투명 배경(alpha channel PNG)으로 단독 타이포그래피 로고만 추출/생성할지 여부 (기본값: false). true이면 model 미지정 시 자동으로 'Nano Banana 3'를 선택" },
        model: { type: "string", description: "사용할 이미지 모델명 부분 일치 (예: 'Nano Banana 3', 'Nano Banana 2.1'). 생략 시 현재 선택 모델 유지 (단 transparent: true면 기본 'Nano Banana 3')" },
        resolution: { type: "string", enum: ["1K", "2K"], description: "Nano Banana 3 이미지 해상도 ('1K' 또는 '2K', 생략 시 현재 설정 유지)" },
        aspectRatio: { type: "string", enum: ["16:9", "1:1", "9:16", "4:3", "3:4"], description: "화면 비율 (생략 시 현재 설정 유지)" },
        count: { type: "number", description: "한 번에 생성할 타이포그래피 개수 (1~4, 기본값: 4)" },
        sanitizePolicy: { type: "boolean", description: "테마색·심볼·스타일 묘사(제목/부제 제외)에서 정책 필터 오탐 유발 어휘를 시각적 동의어로 순화할지 여부 (기본값: true)" },
        submit: { type: "boolean", description: "입력 후 생성 시작 버튼을 자동 클릭할지 여부 (기본값: true)" }
      },
      required: ["title"]
    }
  },
  {
    name: "flow_generate_image",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: "[이미지 합성 / 리듬게임 자켓 전용] 로컬 이미지 업로드(선택) + 소재 칩 첨부 + 이미지 모드(mode: 'image') 설정 + 프롬프트 제출을 원스톱으로 실행합니다. 기본값: taskType='composite'(이미지 합성/썸네일)는 16:9 x4(4장), taskType='rhythm_jacket'(리듬게임 자켓)는 직사각형 16:9 x4 + 정사각형 1:1 x4(총 8장)을 연속 생성합니다.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "이미지 합성 또는 리듬게임 자켓 생성 프롬프트" },
        taskType: { type: "string", enum: ["composite", "rhythm_jacket"], description: "작업 유형 ('composite': 이미지 합성/썸네일 기본 16:9 x4, 'rhythm_jacket': 리듬게임 자켓 기본 직사각형 16:9 x4 + 정사각형 1:1 x4). 기본값: 'composite'" },
        files: { type: "array", items: { type: "string" }, description: "업로드 후 바로 첨부할 로컬 이미지 파일 절대 경로 목록" },
        referenceAssets: { type: "array", items: { type: "string" }, description: "이미 업로드된 소재 이름(부분 일치) 목록" },
        count: { type: "number", description: "비율당 생성할 이미지 개수 (1~4, 기본값: 4)" },
        aspectRatio: { type: "string", enum: ["16:9", "1:1", "9:16", "4:3", "3:4"], description: "단일 비율 지정 (composite 기본값: '16:9')" },
        aspectRatios: { type: "array", items: { type: "string", enum: ["16:9", "1:1", "9:16", "4:3", "3:4"] }, description: "복수 비율 연속 생성 목록 (rhythm_jacket 기본값: ['16:9', '1:1'])" },
        model: { type: "string", description: "사용할 이미지 모델명 부분 일치 (예: 'Nano Banana 3', 'Nano Banana 2.1')" },
        resolution: { type: "string", enum: ["1K", "2K"], description: "Nano Banana 3 이미지 해상도 ('1K' 또는 '2K')" },
        neutralNames: { type: "boolean", description: "업로드 시 중립 ASCII 파일명 사용 여부 (기본값: true)" },
        stripMetadata: { type: "boolean", description: "PNG 메타데이터 제거 여부 (기본값: true)" },
        sanitizePolicy: { type: "boolean", description: "정책 오탐 어휘 순화 여부 (기본값: true)" },
        submit: { type: "boolean", description: "생성 시작 버튼 자동 클릭 여부 (기본값: true)" }
      },
      required: ["prompt"]
    }
  },
  {
    name: "flow_screenshot",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: "현재 Google Flow 창의 실제 화면을 캡처하여 이미지 파일로 저장하고 경로를 반환합니다.",
    inputSchema: {
      type: "object",
      properties: {
        savePath: { type: "string", description: "저장할 파일 경로 (생략 시 임시 폴더에 png로 저장)" }
      }
    }
  },
  {
    name: "flow_get_downloads",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "Google Flow 다운로드 폴더(Downloads/GoogleFlow_Downloads)의 최신 생성물 파일 목록을 조회하고 지정된 폴더(composites 등)로 복사합니다. 필요 시 워터마크 자동 제거를 함께 수행합니다.",
    inputSchema: {
      type: "object",
      properties: {
        destinationFolder: { type: "string", description: "복사할 대상 폴더 경로 (예: H:\\source\\repos\\image\\composites)" },
        count: { type: "number", description: "destinationFolder로 복사할 최신 파일 개수 (기본값: 1, 최대 50)" },
        removeWatermarks: { type: "boolean", description: "조회 전 폴더 내 이미지들의 워터마크 인페인팅 복원을 자동 실행할지 여부 (기본값: false)" }
      }
    }
  },
  {
    name: "flow_remove_watermarks",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    description: "[이미지/썸네일/자켓 전용] 이미지 또는 폴더 내 이미지들의 Google 워터마크(우하단 별/AI 캡슐)를 인페인팅 복원 스크립트로 감쪽같이 지우고, 워터마크가 있는 원본 사진을 삭제하여 깨끗한 복원 이미지로 유지합니다.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "워터마크를 제거할 단일 이미지 파일 경로 또는 폴더 경로 (생략 시 Downloads/GoogleFlow_Downloads 전체)" },
        outputFilename: { type: "string", description: "에이전트가 직접 지정할 복원 저장 파일명 (예: 원신_La_Vaguelette.png). 단일 파일 복원 시 사용." },
        outputPath: { type: "string", description: "에이전트가 직접 지정할 복원 저장 전체 경로" },
        deleteOriginal: { type: "boolean", description: "워터마크가 있는 원본 이미지를 삭제할지 여부 (기본값: true)" }
      }
    }
  },
  {
    name: "flow_download_images",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: "[이미지/썸네일/자켓 전용] Google Flow 현재 작업 화면의 생성 이미지(.png)들을 일괄 다운로드하고 워터마크를 제거합니다. ※ 동영상(.mp4) 다운로드는 flow_download_videos를 사용하세요.",
    inputSchema: {
      type: "object",
      properties: {
        filename: { type: "string", description: "단일 이미지 다운로드 시 에이전트가 직접 지정할 파일명 (예: 원신_La_Vaguelette.png). 같은 이름이 있으면 덮어씀" },
        filenames: {
          type: "array",
          items: { type: "string" },
          description: "복수 이미지 다운로드 시 각 순서에 맞게 에이전트가 직접 지정할 파일명 목록 (예: ['드림모드_01.png', '드림모드_02.png'])"
        },
        prefix: { type: "string", description: "파일명 목록 미지정 시 사용할 파일명 접두사 (예: BAD_APPLE, YARARARA, ZERO_TWO, 드림모드). 기본값: Flow_Image" },
        limit: { type: "number", description: "다운로드할 최대 이미지 장수 (기본값: 50)" },
        deleteOriginal: { type: "boolean", description: "워터마크 인페인팅 복원 후 워터마크가 있던 원본 사진을 삭제할지 여부 (기본값: true)" },
        useTimestamp: { type: "boolean", description: "타임스탬프 난수를 파일명에 붙일지 여부 (기본값: false, 기본은 깔끔한 연번)" },
        includeAll: { type: "boolean", description: "상세 편집 화면(/edit/)에서도 현재 메인 이미지 외에 페이지의 다른 이미지까지 모두 다운로드할지 여부 (기본값: false)" },
        skipWatermarkRemoval: { type: "boolean", description: "워터마크 제거 스크립트 실행을 생략할지 여부 (기본값: false)" }
      }
    }
  },
  {
    name: "flow_configure_settings",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: "[공통 모드/옵션 전환] Google Flow 하단 설정 팝오버를 열어 모드(image: 이미지/썸네일/자켓, video: 동영상 클립), 모델(Nano Banana 3, Nano Banana 2.1 등), 동영상 방식(frames/ingredients), 화면 비율(16:9/1:1/9:16/4:3/3:4 — 이미지 드롭다운·동영상 라디오 모두 지원), 해상도(이미지: 1K/2K, 동영상: 360p/720p), 사고 수준(low/medium/high), 생성 개수(1~4)를 전환·설정합니다.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["image", "video"], description: "생성 모드 ('image' 또는 'video')" },
        videoSource: { type: "string", enum: ["frames", "ingredients"], description: "동영상 첨부 방식 ('frames': 프레임, 'ingredients': 소재)" },
        aspectRatio: { type: "string", enum: ["16:9", "1:1", "9:16", "4:3", "3:4"], description: "화면 비율 ('16:9': 직사각형 와이드, '1:1': 정사각형 자켓/프로필 등)" },
        resolution: { type: "string", enum: ["1K", "2K", "360p", "720p"], description: "해상도 (이미지 Nano Banana 3: '1K'/'2K', 동영상: '360p'/'720p')" },
        thinkingLevel: { type: "string", enum: ["low", "medium", "high"], description: "Nano Banana 3 사고 수준 ('low': 낮음, 'medium': 보통, 'high': 높음)" },
        count: { type: "number", description: "한 번에 생성할 개수 (1 ~ 4)" },
        model: { type: "string", description: "모델명 부분 일치 (예: 'Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana 2 Lite', 'Veo')" }
      }
    }
  },
  {
    name: "flow_list_layers",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: "[레이어 분리 전용] Google Flow 이미지 상세 편집 화면(/edit/)에서 Nano Banana 3가 자동 감지한 레이어(세그먼트: Background, Character, Logo text 등) 목록과 위치·영역 정보를 조회합니다. 프로젝트 그리드 화면이면 지정한 타일(또는 첫 번째 생성 이미지)을 자동으로 열어 세그먼트 분석 완료까지 대기합니다.",
    inputSchema: {
      type: "object",
      properties: {
        tileIndex: { type: "number", description: "프로젝트 그리드 화면일 때 열 이미지 타일 인덱스 (0부터 시작, 생략 시 첫 번째 생성 이미지)" },
        tileQuery: { type: "string", description: "프로젝트 그리드 화면일 때 열 이미지 타일의 aria-label 부분 일치 검색어" },
        waitForSegments: { type: "boolean", description: "세그먼트 분석('세그먼트 찾는 중')이 끝날 때까지 대기할지 여부 (기본값: true)" },
        timeoutMs: { type: "number", description: "세그먼트 감지 최대 대기 시간(ms, 기본값: 25000)" }
      }
    }
  },
  {
    name: "flow_edit_layer",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description: "[레이어 분리·편집 전용] 상세 편집 화면에서 특정 레이어(세그먼트)를 선택해 추출(extract: 트루 투명 PNG 새 애셋 생성), 배경 삭제(remove_background), 부분 수정(edit), 정밀 HEX 색상 변경(recolor), 삭제 및 배경 인페인팅 복원(delete)을 수행합니다.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["extract", "remove_background", "edit", "recolor", "delete"], description: "수행할 레이어 작업 ('extract': 투명 PNG 레이어 추출 NB3, 'remove_background': 배경 삭제 NB3, 'edit': 프롬프트 부분 수정, 'recolor': HEX 색상 변경, 'delete': 객체 삭제 및 배경 복원). 기본값: 'extract'" },
        layerIndex: { type: "number", description: "flow_list_layers로 조회한 대상 레이어 인덱스 (0부터 시작)" },
        label: { type: "string", description: "대상 레이어 라벨명 (예: 'Character', 'Background', 'Logo text', 'Bird'). layerIndex 미지정 시 사용" },
        occurrence: { type: "number", description: "같은 라벨이 여러 개일 때 몇 번째 항목인지 (1부터 시작, 기본값: 1)" },
        prompt: { type: "string", description: "action='edit'일 때 해당 레이어에 적용할 수정 프롬프트" },
        hexColor: { type: "string", description: "action='recolor'일 때 적용할 16진수 색상 코드 (예: '#FF3366')" },
        applyChanges: { type: "boolean", description: "action='recolor'/'delete' 시 하단 '변경사항 N개 적용' 버튼을 즉시 클릭할지 여부 (기본값: true). 여러 레이어를 한 번에 묶어 적용하려면 마지막 호출만 true로 설정" },
        wait: { type: "boolean", description: "추출/적용이 완료될 때까지 대기할지 여부 (기본값: true)" },
        timeoutMs: { type: "number", description: "완료 최대 대기 시간(ms, 기본값: 90000)" },
        openResult: { type: "boolean", description: "action='extract' 완료 시 스낵바의 '이미지 보기'를 클릭해 추출된 투명 PNG 애셋으로 이동할지 여부 (기본값: true)" },
        download: { type: "boolean", description: "완료 후 추출/수정된 결과 이미지를 로컬 Downloads/GoogleFlow_Downloads에 바로 저장할지 여부 (기본값: false)" },
        filename: { type: "string", description: "download=true일 때 저장할 파일명" },
        prefix: { type: "string", description: "download=true이고 filename 미지정 시 파일명 접두사 (기본값: Flow_Layer)" },
        deleteOriginal: { type: "boolean", description: "워터마크 제거 후 원본 삭제 여부 (기본값: true)" },
        skipWatermarkRemoval: { type: "boolean", description: "워터마크 제거 생략 여부 (기본값: false)" },
        sanitizePolicy: { type: "boolean", description: "action='edit' 프롬프트 정책 오탐 어휘 순화 여부 (기본값: true)" },
        tileIndex: { type: "number", description: "그리드 화면일 때 먼저 열 타일 인덱스" },
        tileQuery: { type: "string", description: "그리드 화면일 때 먼저 열 타일 검색어" }
      }
    }
  },
  {
    name: "flow_separate_layers",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: "[일괄 레이어 분리 전용] 하나의 이미지에서 여러 레이어(세그먼트)를 순차적으로 Nano Banana 3 추출(트루 투명 알파 PNG)하여 로컬 폴더에 레이어별 파일 번들로 일괄 저장합니다.",
    inputSchema: {
      type: "object",
      properties: {
        tileIndex: { type: "number", description: "그리드 화면일 때 열 이미지 타일 인덱스" },
        tileQuery: { type: "string", description: "그리드 화면일 때 열 이미지 타일 검색어" },
        layerIndices: { type: "array", items: { type: "number" }, description: "추출할 레이어 인덱스 목록 (지정 시 labels/excludeBackground보다 우선)" },
        labels: { type: "array", items: { type: "string" }, description: "추출할 레이어 라벨 필터 목록 (예: ['Character', 'Logo text'])" },
        excludeBackground: { type: "boolean", description: "layerIndices/labels 미지정 시 Background 레이어를 제외할지 여부 (기본값: true)" },
        maxLayers: { type: "number", description: "한 번에 추출할 최대 레이어 수 (1~12, 기본값: 6)" },
        prefix: { type: "string", description: "저장 파일명 접두사 (기본값: Flow_Layer -> Flow_Layer_01_Character.png)" },
        destinationFolder: { type: "string", description: "지정 시 추출된 투명 PNG들을 해당 폴더로 함께 복사" },
        deleteOriginal: { type: "boolean", description: "워터마크 제거 후 원본 삭제 여부 (기본값: true)" },
        skipWatermarkRemoval: { type: "boolean", description: "워터마크 제거 생략 여부 (기본값: false)" },
        timeoutPerLayerMs: { type: "number", description: "레이어당 추출 최대 대기 시간(ms, 기본값: 90000)" }
      }
    }
  },
  {
    name: "flow_move_layer",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description: "[세그먼트 좌표 이동·크기조절·회전 전용] Nano Banana 3가 분리한 세그먼트(레이어)를 지정한 좌표(원본 이미지 픽셀 targetX/targetY, 0~1 정규화 비율 targetXRatio/targetYRatio, 또는 상대 이동 dx/dy/dxRatio/dyRatio)로 드래그 이동하고 선택적으로 크기(scale)·회전(rotateDeg) 후 '변경사항 적용'으로 자연스럽게 합성(빈 자리 배경 자동 복원)합니다. moves 배열로 여러 레이어를 한 번에 재배치할 수 있습니다.",
    inputSchema: {
      type: "object",
      properties: {
        layerIndex: { type: "number", description: "flow_list_layers로 조회한 대상 레이어 인덱스 (0부터 시작)" },
        label: { type: "string", description: "대상 레이어 라벨명 (예: 'Character', 'Bird', 'Logo text'). layerIndex 미지정 시 사용" },
        occurrence: { type: "number", description: "같은 라벨이 여러 개일 때 몇 번째 항목인지 (1부터 시작, 기본값: 1)" },
        targetX: { type: "number", description: "이동할 목표 X 좌표 (원본 이미지 픽셀 기준, 예: 320)" },
        targetY: { type: "number", description: "이동할 목표 Y 좌표 (원본 이미지 픽셀 기준, 예: 380)" },
        targetXRatio: { type: "number", description: "이동할 목표 X 위치 비율 (0.0=왼쪽 끝 ~ 1.0=오른쪽 끝, 예: 0.25)" },
        targetYRatio: { type: "number", description: "이동할 목표 Y 위치 비율 (0.0=위쪽 끝 ~ 1.0=아래쪽 끝, 예: 0.5)" },
        dx: { type: "number", description: "현재 위치 기준 X 상대 이동량 (원본 이미지 픽셀, 음수=왼쪽/양수=오른쪽)" },
        dy: { type: "number", description: "현재 위치 기준 Y 상대 이동량 (원본 이미지 픽셀, 음수=위/양수=아래)" },
        dxRatio: { type: "number", description: "현재 위치 기준 X 상대 이동 비율 (-1.0 ~ 1.0)" },
        dyRatio: { type: "number", description: "현재 위치 기준 Y 상대 이동 비율 (-1.0 ~ 1.0)" },
        anchor: { type: "string", enum: ["center", "top_left"], description: "targetX/targetY 및 Ratio의 기준점 ('center': 세그먼트 중심(기본값), 'top_left': 좌상단 모서리)" },
        scale: { type: "number", description: "선택적 크기 배율 (0.2 ~ 3.0, 예: 0.8=축소, 1.25=확대)" },
        rotateDeg: { type: "number", description: "선택적 회전 각도 (도 단위, 양수=시계방향, 음수=반시계방향)" },
        moves: {
          type: "array",
          description: "여러 세그먼트를 한 번에 각각 지정한 좌표로 이동시킨 뒤 '변경사항 N개 적용'으로 일괄 반영할 때 사용하는 배열",
          items: {
            type: "object",
            properties: {
              layerIndex: { type: "number" },
              label: { type: "string" },
              occurrence: { type: "number" },
              targetX: { type: "number" },
              targetY: { type: "number" },
              targetXRatio: { type: "number" },
              targetYRatio: { type: "number" },
              dx: { type: "number" },
              dy: { type: "number" },
              dxRatio: { type: "number" },
              dyRatio: { type: "number" },
              anchor: { type: "string", enum: ["center", "top_left"] },
              scale: { type: "number" },
              rotateDeg: { type: "number" }
            }
          }
        },
        applyChanges: { type: "boolean", description: "이동 완료 후 하단 '변경사항 N개 적용' 버튼을 클릭해 실제 합성할지 여부 (기본값: true)" },
        wait: { type: "boolean", description: "적용(생성)이 완료될 때까지 대기할지 여부 (기본값: true)" },
        timeoutMs: { type: "number", description: "완료 최대 대기 시간(ms, 기본값: 90000)" },
        download: { type: "boolean", description: "완료 후 결과 이미지를 로컬 Downloads/GoogleFlow_Downloads에 바로 저장할지 여부 (기본값: false)" },
        filename: { type: "string", description: "download=true일 때 저장할 파일명" },
        prefix: { type: "string", description: "download=true이고 filename 미지정 시 파일명 접두사 (기본값: Flow_Moved)" },
        deleteOriginal: { type: "boolean", description: "워터마크 제거 후 원본 삭제 여부 (기본값: true)" },
        skipWatermarkRemoval: { type: "boolean", description: "워터마크 제거 생략 여부 (기본값: false)" },
        tileIndex: { type: "number", description: "그리드 화면일 때 먼저 열 타일 인덱스" },
        tileQuery: { type: "string", description: "그리드 화면일 때 먼저 열 타일 검색어" }
      }
    }
  },
  {
    name: "flow_generate_video",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: "[영상/모션 클립 전용] 이미지-투-비디오·애니메이션 영상 클립 생성 전용 도구입니다. 로컬 이미지 업로드(선택) + 소재 칩 첨부 + 동영상 모드(mode: 'video', 기본 x4, 16:9, 720p, 소재 방식) + 자연스러운 원화 보존 모션 + 한국어 대사 확률(기본 80%) 프롬프트 조립 및 생성을 실행합니다. ※ 유튜브 썸네일·리듬게임 자켓·타이포그래피 정지 이미지 생성에는 사용하지 말고 flow_generate_typography를 사용하세요.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "영상 움직임·연출·배경 프롬프트 (영문 권장, 한국어 가능)" },
        files: { type: "array", items: { type: "string" }, description: "업로드 후 바로 첨부할 로컬 이미지 파일 절대 경로 목록" },
        referenceAssets: { type: "array", items: { type: "string" }, description: "이미 업로드된 소재 이름(부분 일치) 목록" },
        count: { type: "number", description: "생성할 영상 개수 (1~4, 기본값: 4)" },
        aspectRatio: { type: "string", enum: ["16:9", "9:16"], description: "화면 비율 (기본값: '16:9')" },
        resolution: { type: "string", enum: ["360p", "720p"], description: "해상도 (기본값: '720p')" },
        videoSource: { type: "string", enum: ["frames", "ingredients"], description: "동영상 첨부 방식 (기본값: 'ingredients' = 소재)" },
        model: { type: "string", description: "모델명 (생략 시 현재 선택 모델 유지)" },
        koreanDialogue: { type: "string", description: "직접 지정할 한국어 대사 (생략 시 확률 당첨 시 기본 풀에서 자동 선택)" },
        koreanDialogueChance: { type: "number", description: "한국어 대사를 포함할 확률 (0.0 ~ 1.0, 기본값: 0.8 = 80%)" },
        forceDialogue: { type: "boolean", description: "확률 대신 대사 포함 여부를 강제 지정할 때 사용" },
        motionStyle: { type: "string", enum: ["natural", "dynamic"], description: "움직임 스타일 ('natural': 원화 보존·미세 자연 모션·안정 카메라(기본값), 'dynamic': 역동적 모션)" },
        ambientAudio: { type: "string", description: "배경 효과음/음향 묘사" },
        neutralNames: { type: "boolean", description: "업로드 시 중립 ASCII 파일명 사용 여부 (기본값: true)" },
        stripMetadata: { type: "boolean", description: "PNG 메타데이터 제거 여부 (기본값: true)" },
        sanitizePolicy: { type: "boolean", description: "정책 오탐 어휘 순화 여부 (기본값: true)" },
        submit: { type: "boolean", description: "생성 시작 버튼 자동 클릭 여부 (기본값: true)" }
      },
      required: ["prompt"]
    }
  },
  {
    name: "flow_download_videos",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: "[영상/모션 클립 전용] Google Flow 현재 작업 화면의 생성된 동영상(<video>)들을 Downloads/GoogleFlow_Downloads 폴더에 .mp4 파일로 다운로드합니다. ※ 정지 이미지(.png) 다운로드는 flow_download_images를 사용하세요.",
    inputSchema: {
      type: "object",
      properties: {
        filename: { type: "string", description: "단일 동영상 저장 파일명" },
        filenames: { type: "array", items: { type: "string" }, description: "복수 동영상 저장 파일명 목록" },
        prefix: { type: "string", description: "파일명 접두사 (기본값: Flow_Video)" },
        limit: { type: "number", description: "다운로드할 최대 동영상 수 (기본값: 20)" },
        useTimestamp: { type: "boolean", description: "타임스탬프 포함 여부 (기본값: false)" }
      }
    }
  }
];
