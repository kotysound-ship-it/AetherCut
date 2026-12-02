import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import type { BrollPick } from "./broll.js";
import type { Storyboard } from "./storyboard.js";

const run = promisify(execFile);
const require = createRequire(import.meta.url);

/** Remotion이 함께 설치한 FFmpeg(개발용). 배포 전 LGPL 빌드로 교체 예정 — docs/decisions.md */
function ffmpeg(): { bin: string; env: NodeJS.ProcessEnv } {
  const dir = path.dirname(require.resolve("@remotion/compositor-darwin-arm64/package.json"));
  return { bin: path.join(dir, "ffmpeg"), env: { ...process.env, DYLD_LIBRARY_PATH: dir } };
}

/**
 * 받은 스톡 영상을 편집용으로 손질한다: 1080×1920 세로로 가운데를 잘라 맞추고,
 * 컷에 필요한 길이(+여유 0.5초)만 남기고, 소리는 뺀다. 원본 4K보다 훨씬 가볍다.
 * 이미 손질한 파일은 건너뛴다. 돌려주는 값: 컷 번호 → 손질한 파일(프로젝트 기준 경로)
 */
export async function prepareBroll(projectDir: string, lengths: Map<number, number>): Promise<Map<number, string>> {
  const board = JSON.parse(fs.readFileSync(path.join(projectDir, "03_storyboard.json"), "utf8")) as Storyboard;
  const listFile = path.join(projectDir, "assets", "broll.json");
  if (!fs.existsSync(listFile)) throw new Error("아직 B-roll 영상이 없습니다. 먼저 npm run broll 을 실행해 주세요.");
  const picks = JSON.parse(fs.readFileSync(listFile, "utf8")) as BrollPick[];
  const outDir = path.join(projectDir, "assets", "broll-1080");
  fs.mkdirSync(outDir, { recursive: true });
  const { bin, env } = ffmpeg();

  const result = new Map<number, string>();
  for (const cut of board.cuts) {
    const pick = picks.find((p) => p.cut === cut.index);
    if (!pick || !lengths.has(cut.index)) continue;
    // 길이가 바뀌면(목소리 다시 만들기 등) 다시 손질하도록 길이를 파일 이름에 넣는다.
    const need = Math.min(pick.duration, (lengths.get(cut.index) ?? cut.end - cut.start) + 0.5);
    const name = `cut-${String(cut.index).padStart(2, "0")}_${pick.provider}-${pick.sourceId}_${need.toFixed(2)}s.mp4`;
    const rel = path.join("assets", "broll-1080", name);
    const out = path.join(projectDir, rel);
    if (!fs.existsSync(out)) {
      process.stdout.write(`   컷 ${cut.index}: 세로 1080×1920으로 손질 중…`);
      const tmp = `${out}.part.mp4`;
      await run(
        bin,
        [
          "-y", "-v", "error",
          "-i", path.join(projectDir, pick.file),
          "-t", need.toFixed(2),
          "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920",
          "-an",
          "-c:v", "h264_videotoolbox", "-b:v", "8M",
          tmp,
        ],
        { env },
      );
      fs.renameSync(tmp, out);
      process.stdout.write(" 완료\n");
    }
    result.set(cut.index, rel);
  }
  return result;
}
