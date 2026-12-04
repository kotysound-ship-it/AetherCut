#!/usr/bin/env node
// 5-4: 앱에 들어가는 부품들의 라이선스 고지를 한 폴더로 모은다.
// 사용: node scripts/collect-licenses.mjs <출력 폴더>   (package-mac.sh 가 앱의 Resources/licenses 로 부른다)
// - NOTICE.md            : 한눈에 보는 안내(한국어) + 필수 문구
// - THIRD_PARTY_NOTICES.txt : 함께 넣은 npm 부품 전부(이름·판·라이선스·원문)
// - ffmpeg/              : LGPL 원문, 빌드 설정, 빌드 스크립트, 원본 소스(ffmpeg-7.1.tar.xz)
// - remotion/, electron/, fonts/ : 각 라이선스 원문
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.resolve(process.argv[2] ?? path.join(ROOT, "build", "licenses"));
const FF_BUILD = process.env.FFMPEG_BUILD_DIR ?? path.join(os.homedir(), "Library", "Caches", "AetherCut", "ffmpeg-build");
const FF_VERSION = "7.1";
// 앱에 넣지 않는 개발 도구(package-mac.sh 의 rsync 제외 목록과 같게)
const NOT_SHIPPED = new Set(["typescript"]);
const NOT_SHIPPED_SCOPES = new Set(["@typescript", "@types"]);

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const copy = (src, dest) => {
  if (!fs.existsSync(src)) throw new Error(`라이선스 파일이 없습니다: ${src}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
};

// ── npm 부품
const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.|-|$)/i;
function packagesIn(nodeModules) {
  const list = [];
  const visit = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(".")) continue;
      const full = path.join(dir, name);
      if (name.startsWith("@")) {
        if (!NOT_SHIPPED_SCOPES.has(name)) visit(full);
        continue;
      }
      if (NOT_SHIPPED.has(name)) continue;
      const pj = path.join(full, "package.json");
      if (!fs.existsSync(pj)) continue;
      const j = JSON.parse(fs.readFileSync(pj, "utf8"));
      const license =
        typeof j.license === "string" ? j.license : j.license?.type ?? (Array.isArray(j.licenses) ? j.licenses.map((l) => l.type).join(" OR ") : "UNKNOWN");
      const texts = [];
      for (const f of fs.readdirSync(full)) if (LICENSE_FILE.test(f) && fs.statSync(path.join(full, f)).isFile()) texts.push(fs.readFileSync(path.join(full, f), "utf8").trim());
      // 부품이 안에 품은 다른 라이브러리의 라이선스(예: @mediabunny/*/licenses/ffmpeg)
      const sub = path.join(full, "licenses");
      if (fs.existsSync(sub) && fs.statSync(sub).isDirectory()) {
        const walk = (d) => {
          for (const f of fs.readdirSync(d)) {
            const p = path.join(d, f);
            if (fs.statSync(p).isDirectory()) walk(p);
            else texts.push(`[포함된 라이브러리: ${path.relative(sub, p)}]\n${fs.readFileSync(p, "utf8").trim()}`);
          }
        };
        walk(sub);
      }
      list.push({ name: j.name ?? name, version: j.version ?? "", license, texts, homepage: j.homepage ?? j.repository?.url ?? j.repository ?? "" });
      visit(path.join(full, "node_modules")); // 안쪽에 따로 깔린 부품
    }
  };
  visit(nodeModules);
  return list;
}

const engineDeps = packagesIn(path.join(ROOT, "engine", "node_modules"));
// 화면(app)은 vite 로 묶여 들어가는 부품만: react, react-dom, scheduler, pretendard
const appDeps = packagesIn(path.join(ROOT, "app", "node_modules")).filter((p) => ["react", "react-dom", "scheduler", "pretendard"].includes(p.name));
const all = [...appDeps, ...engineDeps].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
const seen = new Set();
const deps = all.filter((p) => !seen.has(`${p.name}@${p.version}`) && seen.add(`${p.name}@${p.version}`));

const missing = deps.filter((p) => !p.texts.length).map((p) => `${p.name}@${p.version}`);
const blocks = deps.map((p) =>
  [
    "=".repeat(78),
    `${p.name} ${p.version}`,
    `License: ${p.license}`,
    p.homepage ? `Source: ${typeof p.homepage === "string" ? p.homepage : ""}` : "",
    "-".repeat(78),
    p.texts.length ? p.texts.join("\n\n") : `(이 부품은 라이선스 원문 파일을 함께 배포하지 않아 이름만 적습니다: ${p.license})`,
  ]
    .filter(Boolean)
    .join("\n"),
);
fs.writeFileSync(
  path.join(OUT, "THIRD_PARTY_NOTICES.txt"),
  `AetherCut — 함께 넣은 오픈소스 부품 (${deps.length}개)\nThird-party software notices\n\n${blocks.join("\n\n")}\n`,
);

// ── FFmpeg (LGPL v2.1+): 원문 · 빌드 설정 · 빌드 스크립트 · 원본 소스
const ffSrc = path.join(FF_BUILD, `ffmpeg-${FF_VERSION}`);
copy(path.join(ffSrc, "COPYING.LGPLv2.1"), path.join(OUT, "ffmpeg", "COPYING.LGPLv2.1"));
copy(path.join(ffSrc, "LICENSE.md"), path.join(OUT, "ffmpeg", "LICENSE.md"));
copy(path.join(ROOT, "vendor", "ffmpeg-lgpl", "BUILDCONF.txt"), path.join(OUT, "ffmpeg", "BUILDCONF.txt"));
copy(path.join(ROOT, "scripts", "build-ffmpeg-lgpl.sh"), path.join(OUT, "ffmpeg", "build-ffmpeg-lgpl.sh"));
copy(path.join(FF_BUILD, `ffmpeg-${FF_VERSION}.tar.xz`), path.join(OUT, "ffmpeg", `ffmpeg-${FF_VERSION}-source.tar.xz`));

// ── Remotion · Electron/Chromium · 글꼴
copy(path.join(ROOT, "engine", "node_modules", "remotion", "LICENSE.md"), path.join(OUT, "remotion", "LICENSE.md"));
copy(path.join(ROOT, "app", "node_modules", "electron", "dist", "LICENSE"), path.join(OUT, "electron", "LICENSE"));
copy(path.join(ROOT, "app", "node_modules", "electron", "dist", "LICENSES.chromium.html"), path.join(OUT, "electron", "LICENSES.chromium.html"));
copy(path.join(ROOT, "engine", "assets", "fonts", "OFL-Gaegu.txt"), path.join(OUT, "fonts", "OFL-Gaegu.txt"));
copy(path.join(ROOT, "engine", "assets", "fonts", "OFL-Jua.txt"), path.join(OUT, "fonts", "OFL-Jua.txt"));
// Pretendard 패키지에는 원문 파일이 없어 OFL 1.1 본문(같은 판)에 저작권 줄을 붙여 넣는다
const oflBody = fs.readFileSync(path.join(ROOT, "engine", "assets", "fonts", "OFL-Gaegu.txt"), "utf8").replace(/^[\s\S]*?(?=This Font Software is licensed)/, "");
fs.writeFileSync(
  path.join(OUT, "fonts", "OFL-Pretendard.txt"),
  `Copyright (c) 2021, Kil Hyung-jin (https://github.com/orioncactus/pretendard), with Reserved Font Name Pretendard.\n\n${oflBody}`,
);

const version = JSON.parse(fs.readFileSync(path.join(ROOT, "app", "package.json"), "utf8")).version;
const count = (re) => deps.filter((p) => re.test(p.license)).length;
fs.writeFileSync(
  path.join(OUT, "NOTICE.md"),
  `# AetherCut ${version} — 라이선스·고지

AetherCut은 아래 오픈소스·무료 부품을 함께 넣어 만든 무료 앱입니다. 각 부품의 저작권은 원래 만든 사람에게 있습니다.

## FFmpeg — LGPL v2.1 이상
**This software uses libraries from the FFmpeg project under the LGPLv2.1.**
FFmpeg는 FFmpeg 개발자들의 저작물이며 AetherCut의 것이 아닙니다(https://ffmpeg.org).
- 판: FFmpeg ${FF_VERSION}, 원본 소스를 고치지 않고 그대로 빌드(GPL·nonfree 부품 없음, Apple VideoToolbox·AudioToolbox 사용)
- 원본 소스: \`ffmpeg/ffmpeg-${FF_VERSION}-source.tar.xz\` (https://ffmpeg.org/releases/ffmpeg-${FF_VERSION}.tar.xz 와 같은 파일)
- 빌드 설정: \`ffmpeg/BUILDCONF.txt\`, 빌드 방법: \`ffmpeg/build-ffmpeg-lgpl.sh\`
- 라이브러리는 따로 떨어진 파일(앱 안 \`Contents/Resources/vendor/ffmpeg-lgpl/*.dylib\`)이라 다른 판으로 바꿔 끼울 수 있습니다.
- 라이선스 원문: \`ffmpeg/COPYING.LGPLv2.1\`

## Remotion — Remotion License
영상 조립·렌더에 Remotion(https://www.remotion.dev)을 씁니다. 개인·소규모 개발자 무료 라이선스로 사용합니다. 원문: \`remotion/LICENSE.md\`

## Electron · Chromium
앱 틀은 Electron(MIT), 렌더용 브라우저는 Chromium(Chrome Headless Shell, BSD 계열)입니다. 원문: \`electron/LICENSE\`, \`electron/LICENSES.chromium.html\`

## 글꼴 — SIL Open Font License 1.1
Pretendard(화면), Gaegu·Jua(영상 자막·제목). 원문: \`fonts/\`

## 그 밖의 오픈소스 부품 ${deps.length}개
MIT ${count(/MIT/)} · ISC ${count(/ISC/)} · Apache-2.0 ${count(/Apache/)} · BSD ${count(/BSD/)} · MPL-2.0 ${count(/MPL/)} 등. 이름·판·라이선스 원문: \`THIRD_PARTY_NOTICES.txt\`
MPL-2.0 부품(mediabunny 등)은 고치지 않고 그대로 넣었으며, 소스는 각 부품의 공개 저장소에 있습니다.

## 영상·음악·목소리 소재
- 배경 영상: Pixabay(Pixabay Content License) 또는 Pexels(Pexels License) — 영상마다 출처가 프로젝트의 \`credits.md\`에 기록됩니다.
- 배경음악: Freesound(CC0) 또는 ElevenLabs(유료 요금제) — 출처는 \`credits.md\`.
- AI 목소리: Google Cloud Text-to-Speech · 타입캐스트 · ElevenLabs — 각 서비스 약관과 요금제(상업 사용 가능 여부)를 따릅니다. 업로드 전 검사가 요금제를 확인합니다.

## 개인정보
- 영상 렌더·음성 인식·글자 인식은 이 Mac 안에서 합니다.
- 바깥으로 보내는 것은 사용자가 승인한 서비스 호출뿐입니다(Claude API, Pixabay/Pexels 검색, Freesound, YouTube 검색, 목소리 서비스). API 키는 Mac 키체인으로 잠가 이 Mac에만 보관합니다.
`,
);

console.log(`라이선스 고지 → ${OUT}`);
console.log(`   npm 부품 ${deps.length}개${missing.length ? ` (원문 파일 없는 부품 ${missing.length}개: ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? " …" : ""})` : ""}`);
