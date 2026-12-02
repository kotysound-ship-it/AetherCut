# AetherCut
ai enhanced video editor, mainly adjusted for Youtube &amp; Instagram's short form

## 지금 할 수 있는 것 (엔진 0.1)

터미널(Mac의 "터미널" 앱)에서 `engine` 폴더로 이동한 뒤:

```bash
npm install                              # 처음 한 번만: 필요한 부품 설치
npm run new -- "소재 이름"                # 새 프로젝트 폴더 만들기
npm run test-render -- "소재 이름"        # 1080×1920 테스트 영상 만들기
```

결과물은 `workspace/projects/날짜_소재-이름/output/test.mp4` 에 생깁니다.

- 작업 지침: [CLAUDE.md](CLAUDE.md)
- 결정 기록(기술 선택·라이선스): [docs/decisions.md](docs/decisions.md)
