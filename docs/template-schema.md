# 템플릿 형식 (schemaVersion 1)

템플릿은 "이렇게 만든다"는 **형식 정보**만 담은 JSON 파일입니다. 새 영상을 만들 때 고르면 스크립트·스토리보드·음악·자막·렌더가 이 값을 따릅니다.

- 저장 위치: `workspace/templates/<id>.json` (앱에서는 `~/Library/Application Support/AetherCut/templates/`)
- 기본 템플릿 3개(`vlog`, `minimal`, `punchy`)는 프로그램 안에 들어 있습니다. 같은 이름의 파일을 저장하면 그 파일이 우선합니다.
- 형식 정의(코드): `engine/src/template.ts`의 `Template`. 이 문서와 코드가 다르면 코드가 기준입니다.
- 확인 명령: `npm run templates`(목록), `npm run template -- 이름`(요약 + 형식 검사), `npm run template -- 파일.json`(파일 검사)

## 절대 넣지 않는 것 (CLAUDE.md §7·§12)

- 레퍼런스 영상·음성·이미지, 자막·대사 **원문**, 채널 로고·얼굴 이미지
- 레퍼런스 원본 파일 경로·링크
- API 키 등 비밀번호류

`guide`·`prompts`는 **주제와 상관없이 다른 영상에도 쓸 수 있는 일반 규칙**으로 씁니다. 예: "항목마다 번호+이름 한 문장 → 설명 한두 문장" (O). 레퍼런스에서 한 말을 그대로 옮기기 (X).

## 칸별 설명

| 칸 | 뜻 | 누가 쓰나 |
|---|---|---|
| `schemaVersion` | 형식 버전. 지금은 `1` | 불러오기 |
| `id` | 파일 이름(확장자 제외) | 저장 |
| `name`, `description` | 사람이 읽는 이름(40자)·설명(300자) | 앱 목록 |
| `createdAt` | 만든 시각(ISO) | 목록 |
| `source.kind` | `builtin` 기본 · `reference` 레퍼런스에서 만듦 · `manual` 직접 만듦 | 목록 |
| `source.reference` | 레퍼런스 분석 이름(폴더 이름만) | 기록 |
| `source.referenceSeconds` | 레퍼런스 길이(초) | 기록 |

### structure — 구성

| 칸 | 뜻 |
|---|---|
| `targetSeconds` | 목표 길이(10~180초) |
| `sections[]` | 구간 2~8개. `role`(아래 표) · `ratio`(전체 중 비율, 모두 더해 1) · `guide`(할 일, 200자) |

`role`: `hook` 훅 · `setup` 문제·상황 제시 · `body` 본문 · `twist` 반전·포인트 · `summary` 정리 · `cta` 마무리(행동 유도)

→ ② 스크립트 AI가 구간 순서·분량을, ③ 스토리보드가 구간별 컷 배분을 따릅니다.

### cuts — 컷 규칙

| 칸 | 뜻 |
|---|---|
| `averageSeconds` / `minSeconds` / `maxSeconds` | 컷 길이(초) 평균·최소·최대 |
| `perSentence` | 문장 하나에 컷 몇 개 `[최소, 최대]` |

### speech — 말(나레이션)

| 칸 | 뜻 |
|---|---|
| `mode` | `voice` AI 목소리 · `none` 자막 + 배경음악만 |
| `firstWordAt` | 첫 말 시작(초) |
| `syllablesPerSecond` | 말 빠르기(1초 글자 수). `none`이면 `null` |
| `pauseSeconds` | 문장 사이 쉼(초) |
| `tone` | 말투(예: 친근한 존댓말) |

레퍼런스의 실제 목소리는 저장·복제하지 않습니다(§14). 빠르기·쉼·말투 같은 형식만 저장합니다.

### subtitles — 자막 규칙(참고 값)

| 칸 | 뜻 |
|---|---|
| `unit` | 자막이 바뀌는 단위: `sentence` 문장 · `phrase` 구절 · `word` 단어 |
| `maxLines` | 최대 줄 수 |
| `centerY` | 자막 가운데 높이(화면 위에서 비율, 레퍼런스에서 잰 값) |
| `lineHeightRatio` | 한 줄 높이 / 화면 높이(레퍼런스에서 잰 값) |
| `offsetSeconds` | 말보다 자막이 늦게(+)/먼저(−) |
| `phrases` | 말과 별개인 제목·강조 문구를 쓰는지 |

실제로 그릴 때의 위치·크기는 `render.sub`가 정합니다. `centerY`·`lineHeightRatio`는 레퍼런스와 비교하기 위한 기록입니다.

### title — 첫 화면 제목

`use`(사용 여부), `seconds`(떠 있는 시간)

### visuals — 장면

| 칸 | 뜻 |
|---|---|
| `shotMix[]` | 장면 종류 비율: `face` 얼굴 · `person` 사람 전신 · `hands` 손·작업 · `product` 제품 · `food` 음식 · `place` 장소·풍경 · `screen` 화면 녹화 · `graphic` 글자·그래픽 · `other` 기타 |
| `color` | 색감·톤 설명 |
| `graphics` | `emoji`(이모지 사용) · `note`(그 밖의 그래픽 설명) |

### audio — 소리

| 칸 | 뜻 |
|---|---|
| `bgm.use` / `bgm.style` | 배경음악 사용 · 검색어/분위기(영어 권장) |
| `bgm.loudnessLufs` | 음악만 있을 때 목표 크기(기본 −16) |
| `bgm.volumeUnderVoice` | 목소리가 있을 때 음악 크기(0~1, 기본 0.2) |
| `voiceSpeed` | AI 목소리 속도 배율(0.8~1.25) |

### prompts — AI 지시문

`script[]`·`storyboard[]`: 스크립트·스토리보드 AI에게 덧붙일 규칙(각 12개, 200자 이내).

### render — 화면 모양 (Remotion이 그대로 읽음)

`engine/remotion/styles.ts`의 `Style`과 같은 모양입니다. 글꼴만 이름표(`round` 둥근 · `gothic` 고딕 · `hand` 손글씨 · `serif` 영문 장식)로 저장하고, 렌더 직전에 `styleOf()`가 실제 글꼴로 바꿉니다. 크기는 1080×1920 기준 px입니다.

| 칸 | 뜻 |
|---|---|
| `maxChars` | 자막 한 줄 최대 글자 수 |
| `sub.font` / `size` / `color` / `highlightColor` | 자막 글꼴·크기·색·강조색(`null` = 안 씀) |
| `sub.stroke` / `shadow` | 외곽선 두께(0 = 없음) · CSS 그림자(`none` 가능) |
| `sub.bottomRatio` | 화면 아래에서 자막 아래끝까지 비율. **0.15 미만 금지**(플랫폼 버튼 영역) |
| `sub.entrance` | 나타나는 방식 `fade` · `pop` |
| `title.*` | 제목 배치(`tilted` 가운데+비스듬한 보조 / `stack` 왼쪽 쌓기)·글꼴·크기·굵기·기울기·외곽선 |
| `bigOverlay` | "3가지" 같은 큰 숫자 글자 |
| `kenBurns` | 컷 동안 천천히 확대하는 정도(0~0.15) |
| `transitions` | 전환 효과(`false` = 하드컷) |

## 예시 (기본 템플릿 `punchy`, 줄임)

```json
{
  "schemaVersion": 1,
  "id": "punchy",
  "name": "정보형 · 빠르게",
  "source": { "kind": "builtin" },
  "structure": {
    "targetSeconds": 35,
    "sections": [
      { "role": "hook", "ratio": 0.1, "guide": "주제와 개수(예: N가지)를 숫자로 약속" },
      { "role": "body", "ratio": 0.75, "guide": "항목마다 '번호+이름' 한 문장 → 설명 한두 문장 반복" },
      { "role": "summary", "ratio": 0.05, "guide": "한 문장으로 정리" },
      { "role": "cta", "ratio": 0.1, "guide": "시청자에게 고르게 하는 질문 + 댓글 요청" }
    ]
  },
  "cuts": { "averageSeconds": 1.8, "minSeconds": 1, "maxSeconds": 3, "perSentence": [1, 2] },
  "speech": { "mode": "voice", "firstWordAt": 0, "syllablesPerSecond": 6, "pauseSeconds": 0.3, "tone": "빠르고 또렷한 존댓말" },
  "render": { "maxChars": 14, "sub": { "font": "gothic", "size": 84, "color": "#ffffff", "highlightColor": "#facc15", "...": "..." }, "...": "..." }
}
```

## 버전을 올릴 때

칸을 지우거나 뜻을 바꾸면 `schemaVersion`을 올리고, 옛 버전 파일을 새 버전으로 바꾸는 코드를 `template.ts`에 함께 넣습니다. 칸을 새로 더하는 것은(기본값이 있으면) 버전을 올리지 않아도 됩니다.
