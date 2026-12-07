# AetherCut 개인정보처리방침 (Privacy Policy)

최종 수정: 2026-12-07

AetherCut은 Mac에서 숏폼 영상을 만드는 개인용 앱과, 그 진행 상황·완성 영상을 보는 휴대폰 앱(iOS·Android)입니다. 이 문서는 AetherCut의 "구글 계정 동기화" 기능이 어떤 정보를 다루는지 설명합니다.

## 구글 로그인으로 받는 권한
- `openid`, `email`: 어떤 구글 계정으로 로그인했는지 앱 화면에 보여 주기 위해서만 씁니다.
- `drive.appdata` (구글 드라이브의 앱 전용 숨은 공간, Mac 앱만): 아래 "보관하는 정보"를 저장하고 다른 Mac에서 다시 받기 위해서만 씁니다.
- `drive.file` (AetherCut이 만든 파일만): 내 드라이브의 "AetherCut 휴대폰용" 폴더에 프로젝트 요약과 완성 영상을 두고 휴대폰 앱에서 보기 위해서만 씁니다.
- AetherCut은 이 권한들로 사용자의 다른 드라이브 파일을 보거나 바꿀 수 없습니다.

## 보관하는 정보와 위치
- 사용자가 앱에 넣은 API 키, 앱 설정, 내 프롬프트, 템플릿, 소재 조사·레퍼런스 분석 결과, AI 사용 기록
- 사용자가 직접 [올리기]를 누른 영상 프로젝트
- 휴대폰 앱용: 프로젝트 이름·진행 단계·스크립트·스토리보드·업로드 문구와 완성 영상("AetherCut 휴대폰용" 폴더)

이 정보는 **사용자 본인의 구글 드라이브에만**(앱 전용 공간과 "AetherCut 휴대폰용" 폴더) 저장됩니다. 개발자나 다른 서버로 보내지 않으며, 판매·공유·광고에 쓰지 않습니다.

## 삭제
- 앱 설정 → 구글 계정 동기화 → [로그아웃]으로 이 Mac에서 연결을 끊을 수 있습니다.
- 구글 계정 → 보안 → "타사 앱 및 서비스"에서 AetherCut 접근 권한을 없애면, 구글 드라이브의 AetherCut 전용 공간도 함께 지울 수 있습니다.

## Google API 서비스 사용자 데이터 정책
AetherCut이 구글 API로 받은 정보를 쓰고 다른 앱으로 옮기는 방식은 제한적 사용 요건을 포함한 [Google API 서비스 사용자 데이터 정책](https://developers.google.com/terms/api-services-user-data-policy)을 따릅니다.

---

**English summary:** AetherCut uses Google Sign-In (`openid`, `email`) only to show which account is connected, `drive.appdata` only to store the user's own app settings, API keys, and projects the user chooses to upload in the app's hidden folder in the user's own Google Drive, and `drive.file` only for an "AetherCut 휴대폰용" folder the app creates in the user's Drive so the user's phone app can show project summaries and finished videos. No data is sent to the developer or any third party, sold, or used for ads. AetherCut's use of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements.

문의: GitHub 저장소 Issues (https://github.com/kotysound-ship-it/AetherCut/issues)
