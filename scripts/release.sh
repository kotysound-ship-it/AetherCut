#!/bin/bash
# 새 버전 내보내기: 버전 올리기 → 설치 파일 만들기 → 자동 업데이트용 latest.json 만들기 → GitHub 새 릴리스 페이지 열기
# 사용: scripts/release.sh 0.1.2 "바뀐 점 1" "바뀐 점 2" ...
# 올리기(공개)는 사용자가 직접: 열린 페이지에 dist/release/v<버전>/ 의 두 파일(.dmg, latest.json)을 끌어다 놓고 [Publish release].
# 설치된 앱은 https://github.com/kotysound-ship-it/AetherCut/releases/latest/download/latest.json 을 보고 업데이트한다.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${1:?버전을 적어 주세요. 예: scripts/release.sh 0.1.2 \"바뀐 점\"}"
shift || true
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "버전은 0.1.2 처럼 숫자 세 개로 적어 주세요."; exit 1; }
REPO="kotysound-ship-it/AetherCut"

node -e '
const fs=require("fs"),f=process.argv[1],v=process.argv[2];
const j=JSON.parse(fs.readFileSync(f,"utf8"));j.version=v;fs.writeFileSync(f,JSON.stringify(j,null,2)+"\n");' "$ROOT/app/package.json" "$VERSION"
"$ROOT/scripts/package-mac.sh"

NAME="AetherCut-$VERSION-arm64.dmg"
OUT="$ROOT/dist/release/v$VERSION"
rm -rf "$OUT"; mkdir -p "$OUT"
cp "$ROOT/dist/$NAME" "$OUT/$NAME"
SHA="$(shasum -a 256 "$OUT/$NAME" | cut -d' ' -f1)"
SIZE="$(stat -f%z "$OUT/$NAME")"
node -e '
const [out,v,name,sha,size,repo,...notes]=process.argv.slice(1);
const j={version:v,date:new Date().toISOString().slice(0,10),url:`https://github.com/${repo}/releases/download/v${v}/${name}`,sha256:sha,size:Number(size),notes};
require("fs").writeFileSync(out+"/latest.json",JSON.stringify(j,null,2)+"\n");' "$OUT" "$VERSION" "$NAME" "$SHA" "$SIZE" "$REPO" "$@"
echo "✅ 릴리스 파일 준비: $OUT"
ls -lh "$OUT"
echo "다음: 열리는 GitHub 페이지에 위 두 파일을 끌어다 놓고 [Publish release]를 눌러 주세요(태그 v$VERSION)."
[ -n "${RELEASE_NO_OPEN:-}" ] || open "https://github.com/$REPO/releases/new?tag=v$VERSION&title=AetherCut%20$VERSION"
[ -n "${RELEASE_NO_OPEN:-}" ] || open "$OUT"
