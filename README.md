# AetherCut
ai enhanced video editor, mainly adjusted for Youtube &amp; Instagram's short form

## 지금 할 수 있는 것 (엔진 0.1)

터미널(Mac의 "터미널" 앱)에서 `engine` 폴더로 이동한 뒤:

```bash
npm install                              # 처음 한 번만: 필요한 부품 설치
npm run new -- "소재 이름"                # 새 프로젝트 폴더 만들기
npm run test-render -- "소재 이름"        # 1080×1920 테스트 영상 만들기
npm run script -- "소재 이름"             # ② 스크립트 3개 버전 만들기 (Claude API, 유료 — 실행 전 예상 비용 확인)
npm run pick -- "소재 이름" 2             # ② 마음에 드는 버전 고르기
npm run storyboard -- "소재 이름"         # ③ 컷 단위 스토리보드 만들기 (Claude API, 유료 — 실행 전 예상 비용 확인)
npm run broll -- "소재 이름"              # ④ 컷별 무료 스톡 영상(Pixabay) 모으기 (무료)
npm run broll -- "소재 이름" 3 7          # ④ 3번·7번 컷 영상만 다른 것으로 바꾸기
npm run voices                            # ④ AI 목소리 목록 (npm run voices -- 3 → 3번 미리 듣기)
npm run voice -- "소재 이름" 3 1.1        # ④ 3번 목소리로 정하기 (끝 숫자는 말 빠르기, 생략 가능)
npm run narrate -- "소재 이름"            # ④ 문장별 나레이션 만들기 + 스토리보드 시간 맞추기 (ElevenLabs 글자 수 차감)
npm run narrate -- "소재 이름" 3          # ④ 3번 문장만 다시 만들기 ("전체" = 모든 문장)
npm run listen -- "소재 이름" [번호]      # ④ 나레이션 듣기
npm run title -- "소재 이름" "큰 제목👶" "보조 문구" "Vlog"   # ⑤ 첫 화면 제목 (장식 글자는 선택, 빈 제목 "" 이면 끄기)
npm run look -- "소재 이름" vlog          # ⑤ 영상 스타일: vlog(둥근 자막, 기본) / minimal(감성 브이로그) / punchy(정보형·큰 숫자)
npm run voice-off -- "소재 이름"          # ⑤ 목소리 없이 자막 + 배경음악 (다시 켜기: voice-on)
npm run bgm -- "소재 이름" "음악 파일" "출처·라이선스"   # ⑤ 배경음악 넣기 (상업 사용 가능한 음악만)
npm run render -- "소재 이름"             # ⑤ 완성 영상 만들기 → output/final.mp4 (무료, 내 Mac에서 처리)
npm run upload -- "소재 이름"             # ⑥ 업로드 패키지: 제목 3안·설명·해시태그·커버 → 06_upload.md (AI 비용 약 30~60원, 승인 후)
```

스크립트 기능을 쓰려면 `AetherCut/.env` 파일에 `ANTHROPIC_API_KEY=본인 키`를 적어야 합니다(`.env.example` 참고).

결과물은 `workspace/projects/날짜_소재-이름/output/test.mp4` 에 생깁니다.

- 작업 지침: [CLAUDE.md](CLAUDE.md)
- 결정 기록(기술 선택·라이선스): [docs/decisions.md](docs/decisions.md)
