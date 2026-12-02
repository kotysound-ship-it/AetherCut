import fs from "node:fs";
import path from "node:path";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import { getBrowserExecutable } from "./browser.js";
import { ENGINE_DIR } from "./paths.js";
import { writeTestTone } from "./tone.js";
import type { TestCardProps } from "../remotion/TestCard.js";

export async function renderTestVideo(projectDir: string): Promise<string> {
  const meta = JSON.parse(fs.readFileSync(path.join(projectDir, "project.json"), "utf8"));

  fs.mkdirSync(path.join(projectDir, "audio"), { recursive: true });
  fs.mkdirSync(path.join(projectDir, "output"), { recursive: true });
  writeTestTone(path.join(projectDir, "audio", "test-tone.wav"));

  console.log("1/3 영상 설계도를 준비하는 중…");
  // 프로젝트 폴더를 그대로 "재료 폴더"로 연결해, 그 안의 audio/·assets/ 파일을 영상에서 쓸 수 있게 한다.
  const serveUrl = await bundle({
    entryPoint: path.join(ENGINE_DIR, "remotion", "index.ts"),
    publicDir: projectDir,
  });

  const inputProps: TestCardProps = {
    projectName: meta.name,
    subtitle: "이거 모르면 손해",
    highlight: "손해",
    audioFile: "audio/test-tone.wav",
  };

  const browserExecutable = await getBrowserExecutable();
  const composition = await selectComposition({
    serveUrl,
    browserExecutable,
    id: "TestCard",
    inputProps,
    logLevel: process.env.AETHERCUT_DEBUG ? "verbose" : "info",
  });

  const out = path.join(projectDir, "output", "test.mp4");
  console.log("2/3 영상을 만드는 중… (처음 한 번은 렌더용 브라우저를 내려받느라 1~2분 걸립니다)");
  let last = -1;
  await renderMedia({
    serveUrl,
    browserExecutable,
    composition,
    inputProps,
    codec: "h264",
    audioCodec: "aac",
    // Apple 하드웨어 인코더(VideoToolbox)만 쓴다. 안 되면 GPL 인코더(libx264)로 몰래 바뀌지 않고 오류를 낸다. 라이선스 방침은 docs/decisions.md 참고.
    hardwareAcceleration: "required",
    videoBitrate: "10M",
    outputLocation: out,
    // 문제를 찾을 때만 AETHERCUT_DEBUG=1 로 자세한 기록을 켠다.
    logLevel: process.env.AETHERCUT_DEBUG ? "verbose" : "info",
    onProgress: ({ progress }) => {
      const pct = Math.floor(progress * 10) * 10;
      if (pct !== last) {
        last = pct;
        process.stdout.write(`   ${pct}%\n`);
      }
    },
  });
  console.log("3/3 완료");
  return out;
}
