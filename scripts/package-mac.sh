#!/bin/bash
# 5-2: AetherCut.app 과 설치 파일(.dmg)을 만든다. 추가 설치 도구 없이 macOS 기본 도구(ditto·PlistBuddy·codesign·hdiutil)만 쓴다.
# - 앱 안: 화면(app/dist·electron), 엔진(engine, 렌더용 브라우저 포함), LGPL FFmpeg(vendor/ffmpeg-lgpl)
# - 빼는 것: 개발 캐시, TypeScript 도구, Remotion 내장 GPL FFmpeg(배포 금지 — docs/decisions.md)
# - 서명: 이 Mac용 임시 서명(ad-hoc). 다른 Mac 배포용 정식 서명·공증은 5-3.
# 결과: dist/AetherCut-<버전>-arm64.dmg
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(node -p "require('$ROOT/app/package.json').version")"
WORK="${PACKAGE_DIR:-$HOME/Library/Caches/AetherCut/package}" # 띄어쓰기 없는 곳에서 만든다
APP="$WORK/AetherCut.app"
RES="$APP/Contents/Resources"
FF="$ROOT/vendor/ffmpeg-lgpl"

[ -x "$FF/ffmpeg" ] && [ -x "$FF/remotion" ] || { echo "LGPL FFmpeg가 없습니다. 먼저 scripts/build-ffmpeg-lgpl.sh 를 실행해 주세요."; exit 1; }
[ -d "$ROOT/engine/node_modules/.remotion/chrome-headless-shell" ] || { echo "렌더용 브라우저가 없습니다. 개발 환경에서 한 번 렌더한 뒤 다시 실행해 주세요."; exit 1; }

echo "1/6 화면 빌드"
(cd "$ROOT/app" && npx vite build >/dev/null)

echo "2/6 앱 틀 준비(Electron)"
rm -rf "$WORK"; mkdir -p "$WORK"
ditto "$ROOT/app/node_modules/electron/dist/Electron.app" "$APP"
rm -f "$RES/default_app.asar"
mkdir -p "$RES/app"
cp "$ROOT/app/package.json" "$RES/app/"
ditto "$ROOT/app/dist" "$RES/app/dist"
ditto "$ROOT/app/electron" "$RES/app/electron"

echo "3/6 엔진·FFmpeg 넣기"
rsync -a \
  --exclude ".DS_Store" \
  --exclude "node_modules/.cache" \
  --exclude "node_modules/typescript" --exclude "node_modules/@typescript" --exclude "node_modules/@types" \
  "$ROOT/engine/" "$RES/engine/"
# Remotion 내장 FFmpeg(GPL)는 지우고 합성기(remotion)만 남긴다. 렌더는 vendor/ffmpeg-lgpl 을 쓴다.
C="$RES/engine/node_modules/@remotion/compositor-darwin-arm64"
rm -f "$C/ffmpeg" "$C/ffprobe" "$C"/lib*.dylib
mkdir -p "$RES/vendor"
ditto "$FF" "$RES/vendor/ffmpeg-lgpl"
# 6-1 구글 계정 동기화: 로그인용 앱 정보(데스크톱 앱 클라이언트)를 .env 에서 꺼내 앱 안에 넣는다(저장소에는 올리지 않음)
node -e '
const fs=require("fs"),{parseEnv}=require("util");
let e={};try{e=parseEnv(fs.readFileSync(process.argv[1],"utf8"))}catch{}
if(e.GOOGLE_OAUTH_CLIENT_ID&&e.GOOGLE_OAUTH_CLIENT_SECRET){fs.writeFileSync(process.argv[2],JSON.stringify({clientId:e.GOOGLE_OAUTH_CLIENT_ID,clientSecret:e.GOOGLE_OAUTH_CLIENT_SECRET})+"\n");console.log("   구글 로그인 설정 넣음")}
else console.log("   ⚠️ .env 에 GOOGLE_OAUTH_CLIENT_ID/SECRET 이 없어 구글 로그인은 꺼진 채로 만듭니다");' "$ROOT/.env" "$RES/google-oauth.json"
# 안전 확인: 앱 안에 GPL FFmpeg가 남아 있으면 멈춘다
LEFT="$(find "$RES" -type f \( -name ffmpeg -o -name ffprobe -o -name 'libavcodec*' \) | grep -v "/vendor/ffmpeg-lgpl/" || true)"
[ -z "$LEFT" ] || { echo "GPL FFmpeg가 남아 있습니다: $LEFT"; exit 1; }
grep -q "^#define CONFIG_GPL 0" "$RES/vendor/ffmpeg-lgpl/ffmpeg-config.h"

# 5-4 라이선스 고지(FFmpeg 원본 소스 포함)를 앱 안 Resources/licenses 에 넣는다
node "$ROOT/scripts/collect-licenses.mjs" "$RES/licenses" | sed 's/^/   /'

echo "4/6 앱 이름·정보"
PL="$APP/Contents/Info.plist"
pb() { /usr/libexec/PlistBuddy -c "$1" "$PL" >/dev/null 2>&1 || /usr/libexec/PlistBuddy -c "$2" "$PL"; }
pb "Set :CFBundleName AetherCut" "Add :CFBundleName string AetherCut"
pb "Set :CFBundleDisplayName AetherCut" "Add :CFBundleDisplayName string AetherCut"
pb "Set :CFBundleIdentifier app.aethercut.mac" "Add :CFBundleIdentifier string app.aethercut.mac"
pb "Set :CFBundleShortVersionString $VERSION" "Add :CFBundleShortVersionString string $VERSION"
pb "Set :CFBundleVersion $VERSION" "Add :CFBundleVersion string $VERSION"
pb "Set :NSSpeechRecognitionUsageDescription 레퍼런스 영상과 촬영본의 말소리를 이 Mac 안에서 받아 적습니다." \
   "Add :NSSpeechRecognitionUsageDescription string 레퍼런스 영상과 촬영본의 말소리를 이 Mac 안에서 받아 적습니다."
pb "Set :LSMinimumSystemVersion 13.0" "Add :LSMinimumSystemVersion string 13.0"
# 앱 아이콘(Electron 기본 아이콘 대신 AetherCut 아이콘, 원본 assets/icon/icon.svg)
rm -f "$RES/electron.icns"
cp "$ROOT/assets/icon/AetherCut.icns" "$RES/AetherCut.icns"
pb "Set :CFBundleIconFile AetherCut.icns" "Add :CFBundleIconFile string AetherCut.icns"
# 실행 파일 이름이 Electron 이면 Electron이 '설치 안 된 개발 실행'으로 여긴다(app.isPackaged=false) → 이름을 바꾼다.
# 도우미 앱들도 Electron 공식 패키저와 같은 규칙("<앱 이름> Helper")으로 바꾼다.
mv "$APP/Contents/MacOS/Electron" "$APP/Contents/MacOS/AetherCut"
pb "Set :CFBundleExecutable AetherCut" "Add :CFBundleExecutable string AetherCut"
for kind in "" " (GPU)" " (Plugin)" " (Renderer)"; do
  OLD="$APP/Contents/Frameworks/Electron Helper$kind.app"
  NEW="$APP/Contents/Frameworks/AetherCut Helper$kind.app"
  [ -d "$OLD" ] || continue
  mv "$OLD" "$NEW"
  mv "$NEW/Contents/MacOS/Electron Helper$kind" "$NEW/Contents/MacOS/AetherCut Helper$kind"
  HPL="$NEW/Contents/Info.plist"
  for key in CFBundleExecutable CFBundleName; do
    /usr/libexec/PlistBuddy -c "Set :$key AetherCut Helper$kind" "$HPL" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :$key string AetherCut Helper$kind" "$HPL"
  done
  ID="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$HPL")"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier ${ID/com.github.Electron/app.aethercut.mac}" "$HPL"
done

echo "5/6 서명(이 Mac용 임시 서명)"
codesign --force --deep --sign - "$APP" 2>&1 | grep -v "replacing existing signature" || true
codesign --verify --deep "$APP"

echo "6/6 설치 파일(.dmg) 만들기"
mkdir -p "$ROOT/dist"
DMG_ROOT="$WORK/dmg"; mkdir -p "$DMG_ROOT"
ditto "$APP" "$DMG_ROOT/AetherCut.app"
ln -s /Applications "$DMG_ROOT/Applications"
OUT="$ROOT/dist/AetherCut-$VERSION-arm64.dmg"
rm -f "$OUT"
hdiutil create -volname "AetherCut" -srcfolder "$DMG_ROOT" -ov -format UDZO "$OUT" >/dev/null
echo "✅ $OUT ($(du -h "$OUT" | cut -f1)) · 앱 크기 $(du -sh "$APP" | cut -f1)"
