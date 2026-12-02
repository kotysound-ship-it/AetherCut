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
```

스크립트 기능을 쓰려면 `AetherCut/.env` 파일에 `ANTHROPIC_API_KEY=본인 키`를 적어야 합니다(`.env.example` 참고).

결과물은 `workspace/projects/날짜_소재-이름/output/test.mp4` 에 생깁니다.

- 작업 지침: [CLAUDE.md](CLAUDE.md)
- 결정 기록(기술 선택·라이선스): [docs/decisions.md](docs/decisions.md)
