import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ENGINE_DIR } from "./paths.js";

const require = createRequire(import.meta.url);

/**
 * 5-1 FFmpeg 위치를 한 곳에서 정한다.
 * 1) AETHERCUT_FFMPEG_DIR(앱이 넘겨줌) 2) 직접 빌드한 LGPL 판 vendor/ffmpeg-lgpl(scripts/build-ffmpeg-lgpl.sh)
 * 3) 없으면 Remotion 내장판(GPL — 개발 중 내 Mac에서만, 배포 금지). docs/decisions.md 참고.
 */
export function ffDir(): string {
  const env = process.env.AETHERCUT_FFMPEG_DIR;
  if (env && fs.existsSync(path.join(env, "ffmpeg"))) return env;
  const lgpl = path.resolve(ENGINE_DIR, "..", "vendor", "ffmpeg-lgpl");
  if (fs.existsSync(path.join(lgpl, "ffmpeg")) && fs.existsSync(path.join(lgpl, "remotion"))) return lgpl;
  return path.dirname(require.resolve("@remotion/compositor-darwin-arm64/package.json"));
}

export const isLgpl = () => !ffDir().includes(`${path.sep}node_modules${path.sep}`);

/** FFmpeg 실행 파일과 실행 환경(옆의 라이브러리를 찾도록) */
export function ffmpeg(tool: "ffmpeg" | "ffprobe" = "ffmpeg"): { bin: string; env: NodeJS.ProcessEnv } {
  const dir = ffDir();
  return { bin: path.join(dir, tool), env: { ...process.env, DYLD_LIBRARY_PATH: dir } };
}

let aac: string | null = null;
/** AAC 소리 인코더: Apple AudioToolbox(aac_at)가 있으면 그것, 없으면 FFmpeg 기본 aac(둘 다 LGPL 빌드에서 사용 가능) */
export function aacEncoder(): string {
  if (aac) return aac;
  const { bin, env } = ffmpeg();
  let list = "";
  try {
    list = execFileSync(bin, ["-hide_banner", "-encoders"], { env, encoding: "utf8" });
  } catch {
    // 목록을 못 읽으면 기본 aac
  }
  aac = /\saac_at\s/.test(list) ? "aac_at" : "aac";
  return aac;
}
