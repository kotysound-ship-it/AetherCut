#!/bin/bash
# 5-1: 배포용 FFmpeg를 LGPL로 직접 빌드한다(GPL 부품·libfdk_aac·libx264 없음).
# 영상 인코딩은 Apple VideoToolbox(h264_videotoolbox), 소리 인코딩은 Apple AudioToolbox(aac_at)만 쓴다.
# Remotion 렌더러가 쓰는 버전(FFmpeg 7.1, libavcodec 61)과 같게 맞추고,
# Remotion 합성기(remotion 실행 파일)가 찾는 이름(libavcodec.dylib 등)으로 라이브러리 이름을 바꾼다.
# 결과: vendor/ffmpeg-lgpl/ (git에 넣지 않음). 소스·설정은 LGPL 고지(5-4)에 함께 싣는다.
set -euo pipefail
VERSION=7.1
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# FFmpeg 빌드는 경로에 띄어쓰기가 있으면 실패한다("클로드 프로젝트 폴더") → 띄어쓰기 없는 캐시 폴더에서 빌드
WORK="${FFMPEG_BUILD_DIR:-$HOME/Library/Caches/AetherCut/ffmpeg-build}"
OUT="$ROOT/vendor/ffmpeg-lgpl"
COMPOSITOR="$ROOT/engine/node_modules/@remotion/compositor-darwin-arm64"

mkdir -p "$WORK"
cd "$WORK"
if [ ! -d "ffmpeg-$VERSION" ]; then
  # 연결이 끊겨도 이어받기(최대 5번)
  curl -fL -sS --retry 5 --retry-all-errors --retry-delay 3 -C - -o "ffmpeg-$VERSION.tar.xz" "https://ffmpeg.org/releases/ffmpeg-$VERSION.tar.xz"
  tar xf "ffmpeg-$VERSION.tar.xz"
fi
cd "ffmpeg-$VERSION"
PREFIX="$WORK/prefix"
./configure \
  --prefix="$PREFIX" \
  --enable-shared --disable-static \
  --disable-programs --enable-ffmpeg --enable-ffprobe \
  --disable-doc --disable-debug \
  --disable-sdl2 --disable-xlib --disable-libxcb \
  --enable-videotoolbox --enable-audiotoolbox \
  --extra-cflags="-mmacosx-version-min=13.0" --extra-ldflags="-mmacosx-version-min=13.0"
# 안전 확인: GPL·nonfree가 켜져 있으면 멈춘다
grep -q "^#define CONFIG_GPL 0" config.h
grep -q "^#define CONFIG_NONFREE 0" config.h
make -j"$(sysctl -n hw.ncpu)"
make install

rm -rf "$OUT"; mkdir -p "$OUT"
LIBS="avcodec avdevice avfilter avformat avutil swresample swscale"
for l in $LIBS; do cp "$PREFIX/lib/lib$l.dylib" "$OUT/lib$l.dylib"; done
cp "$PREFIX/bin/ffmpeg" "$PREFIX/bin/ffprobe" "$OUT/"
# Remotion 합성기(Remotion 라이선스, FFmpeg 아님)는 그대로 옮겨 쓴다
cp "$COMPOSITOR/remotion" "$OUT/remotion"
# 라이브러리 이름을 Remotion 합성기가 찾는 짧은 이름으로 맞춘다
for f in "$OUT"/*.dylib "$OUT/ffmpeg" "$OUT/ffprobe"; do
  case "$f" in *.dylib) install_name_tool -id "$(basename "$f")" "$f" ;; esac
  for dep in $(otool -L "$f" | awk 'NR>1{print $1}' | grep "$PREFIX/lib/" || true); do
    base="$(basename "$dep" | sed -E 's/\.[0-9]+\.dylib$/.dylib/')"
    install_name_tool -change "$dep" "$base" "$f"
  done
done
for f in "$OUT"/*; do codesign --force -s - "$f" >/dev/null 2>&1 || true; done
cp config.h "$OUT/ffmpeg-config.h"
"$OUT/ffmpeg" -hide_banner -buildconf > "$OUT/BUILDCONF.txt" 2>&1 || DYLD_LIBRARY_PATH="$OUT" "$OUT/ffmpeg" -hide_banner -buildconf > "$OUT/BUILDCONF.txt"
echo "✅ LGPL FFmpeg $VERSION → $OUT"
