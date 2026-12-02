# AetherCut
ai enhanced video editor, mainly adjusted for Youtube &amp; Instagram's short form

## 지금 할 수 있는 것 (엔진 0.1)

터미널(Mac의 "터미널" 앱)에서 `engine` 폴더로 이동한 뒤:

```bash
npm install                              # 처음 한 번만: 필요한 부품 설치
npm run rea -- "~/Downloads/레퍼런스.mp4" "이름"   # 레퍼런스 역분석: 컷 수·길이 + 받아쓰기·말 빠르기·쉰 곳 + 화면 자막(위치·크기·줄 수) → workspace/references/이름/outline.md (무료, Mac 안에서만 처리, 분석 후 복사본 자동 삭제, macOS 26 이상)
npm run rea -- "프로젝트 이름"                 # 우리가 만든 완성 영상(final.mp4)을 같은 방식으로 분석
#   무료 분석 뒤 대표 장면 AI 해석(유료, 약 100~150원)을 물어봅니다. y = 진행, n = 건너뛰기. 처음부터 빼려면 끝에 --no-ai
npm run templates                              # 템플릿 목록(기본: vlog · minimal · punchy)
npm run template -- punchy                     # 템플릿 내용 요약 + 형식 검사 (파일.json 도 가능)
npm run template-make -- "레퍼런스 분석 이름" ["템플릿 이름"]   # 분석 결과로 템플릿 만들기(글 규칙 다듬기 유료 약 34~57원, 무료로 하려면 --no-ai)
npm run use-template -- "프로젝트 이름" "템플릿 이름"   # 프로젝트에 템플릿 적용(스크립트·스토리보드·자막·음악·렌더가 따름). 해제: 템플릿 이름 자리에 해제
npm run research -- "자취 요리"           # ① 최근 30일 인기 숏츠로 후보 소재 5~10개 (YouTube 무료 + AI 비용 약 100원, 승인 후)
npm run research -- "자취 요리" 60 "직접 촬영 쉬운 것 위주"   # ① 기간·추가 요청 지정
npm run choose -- "자취 요리" 2           # ① 2번 후보로 새 프로젝트 만들기 (조사 내용이 스크립트에 반영됨)
npm run new -- "소재 이름"                # (조사 없이) 새 프로젝트 폴더 만들기
npm run test-render -- "소재 이름"        # 1080×1920 테스트 영상 만들기
npm run script -- "소재 이름"             # ② 스크립트 3개 버전 만들기 (Claude API, 유료 — 실행 전 예상 비용 확인)
npm run pick -- "소재 이름" 2             # ② 마음에 드는 버전 고르기
npm run storyboard -- "소재 이름"         # ③ 컷 단위 스토리보드 만들기 (Claude API, 유료 — 실행 전 예상 비용 확인)
npm run broll -- "소재 이름"              # ④ 컷별 무료 스톡 영상(Pixabay) 모으기 (영상 무료 · 장면 맞는지 AI 확인 약 66~88원, 건너뛰려면 --no-ai)
npm run broll -- "소재 이름" 3 7          # ④ 3번·7번 컷 영상만 다른 것으로 바꾸기
npm run voices                            # ④ AI 목소리 목록 (npm run voices -- 3 → 3번 미리 듣기)
npm run voice -- "소재 이름" 3 1.1        # ④ 3번 목소리로 정하기 (끝 숫자는 말 빠르기, 생략 가능)
npm run narrate -- "소재 이름"            # ④ 문장별 나레이션 만들기 + 스토리보드 시간 맞추기 (ElevenLabs 글자 수 차감)
npm run narrate -- "소재 이름" 3          # ④ 3번 문장만 다시 만들기 ("전체" = 모든 문장)
npm run listen -- "소재 이름" [번호]      # ④ 나레이션 듣기
npm run title -- "소재 이름" "큰 제목👶" "보조 문구" "Vlog"   # ⑤ 첫 화면 제목 (장식 글자는 선택, 빈 제목 "" 이면 끄기)
npm run look -- "소재 이름" vlog          # ⑤ 영상 스타일: vlog(둥근 자막, 기본) / minimal(감성 브이로그) / punchy(정보형·큰 숫자)
npm run voice-off -- "소재 이름"          # ⑤ 목소리 없이 자막 + 배경음악 (다시 켜기: voice-on)
npm run music -- "소재 이름" ["검색어"]     # ④ 배경음악 찾기: Freesound CC0(완전 무료) 음악 10개 (무료)
npm run music-listen -- "소재 이름" 2      # ④ 2번 음악 앞 20초 듣기
npm run music-pick -- "소재 이름" 2        # ④ 2번 음악을 배경음악으로 넣기 (출처는 credits.md에 자동 기록)
npm run music-make -- "소재 이름" "따뜻하고 귀여운"   # ④ AI 작곡(ElevenLabs Starter 이상, 30초당 약 450크레딧, 승인 후)
npm run bgm -- "소재 이름" "음악 파일" "출처·라이선스"   # ⑤ 내 음악 파일 넣기 (상업 사용 가능한 음악만)
npm run render -- "소재 이름"             # ⑤ 완성 영상 만들기 → output/final.mp4 (무료, 내 Mac에서 처리)
npm run upload -- "소재 이름"             # ⑥ 업로드 패키지: 제목 3안·설명·해시태그·커버 → 06_upload.md (AI 비용 약 30~60원, 승인 후)
```

스크립트 기능을 쓰려면 `AetherCut/.env` 파일에 `ANTHROPIC_API_KEY=본인 키`를 적어야 합니다(`.env.example` 참고).

### YouTube 키 만들기 (소재 발굴용, 무료)

1. https://console.cloud.google.com 에 Google 계정으로 들어갑니다.
2. 위쪽 프로젝트 선택 → **새 프로젝트** → 이름 `AetherCut` → 만들기.
3. 왼쪽 메뉴 **API 및 서비스 → 라이브러리** → `YouTube Data API v3` 검색 → **사용**.
4. **API 및 서비스 → 사용자 인증 정보 → 사용자 인증 정보 만들기 → API 키**.
5. 만든 키의 **키 제한** → API 제한에서 `YouTube Data API v3`만 고르고 저장(키가 새어도 다른 데 못 쓰게).
6. `AetherCut/.env` 맨 아래에 `YOUTUBE_API_KEY=키` 한 줄을 적고 저장합니다. 키는 대화창에 붙여넣지 마세요.

하루 무료 한도 10,000단위 중 조사 1번에 약 200단위를 씁니다(하루 약 50번).

### Freesound 키 만들기 (배경음악 찾기용, 무료)

1. https://freesound.org 에서 회원 가입(무료)하고 로그인합니다.
2. https://freesound.org/apiv2/apply 에 들어가 이름 `AetherCut`, 설명 `Background music search for my short videos`를 적고, 이용약관을 읽은 뒤 동의하면 체크하고 만듭니다.
3. 표에 생긴 **Client secret/Api key** 값을 복사합니다.
4. `AetherCut/.env` 맨 아래에 `FREESOUND_API_KEY=키` 한 줄을 적고 저장합니다. 키는 대화창에 붙여넣지 마세요.

결과물은 `workspace/projects/날짜_소재-이름/output/test.mp4` 에 생깁니다.

- 작업 지침: [CLAUDE.md](CLAUDE.md)
- 결정 기록(기술 선택·라이선스): [docs/decisions.md](docs/decisions.md)
