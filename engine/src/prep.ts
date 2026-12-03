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
export async function prepareBroll(
  projectDir: string,
  lengths: Map<number, number>,
  opts: { keepAudio?: boolean } = {},
): Promise<Map<number, { file: string; sound: boolean }>> {
  const board = JSON.parse(fs.readFileSync(path.join(projectDir, "03_storyboard.json"), "utf8")) as Storyboard;
  const listFile = path.join(projectDir, "assets", "broll.json");
  if (!fs.existsSync(listFile)) throw new Error("아직 B-roll 영상이 없습니다. 먼저 npm run broll 을 실행해 주세요.");
  const picks = JSON.parse(fs.readFileSync(listFile, "utf8")) as BrollPick[];
  const outDir = path.join(projectDir, "assets", "broll-1080");
  fs.mkdirSync(outDir, { recursive: true });
  const { bin, env } = ffmpeg();

  const result = new Map<number, { file: string; sound: boolean }>();
  for (const cut of board.cuts) {
    const pick = picks.find((p) => p.cut === cut.index);
    if (!pick || !lengths.has(cut.index)) continue;
    // 길이가 바뀌면(목소리 다시 만들기 등) 다시 손질하도록 길이를 파일 이름에 넣는다.
    // 빈 옆 컷을 이어받아 원본보다 길어지면 원본을 반복 재생한다(render.ts fillEmptyCuts).
    const need = (lengths.get(cut.index) ?? cut.end - cut.start) + 0.5;
    const loop = need > pick.duration;
    // 스톡 영상 앞부분은 페이드·인트로·빈 화면인 경우가 많고(예: 조립 애니메이션은 앞 6초가 빈 화면),
    // 미리보기 그림도 대개 중간 장면이라, 여유가 있으면 원본의 가운데 구간을 쓴다.
    // 직접 촬영 영상은 AI가 고른 지점(from)부터 쓴다.
    const skip = loop ? 0 : pick.from !== undefined ? Math.max(0, Math.min(pick.from, pick.duration - need)) : Math.max(0, (pick.duration - need) / 2);
    // 직접 찍은 영상은 원하면 원본 소리를 남긴다(아기 소리·현장음)
    const sound = Boolean(opts.keepAudio && pick.provider === "mine");
    const name = `cut-${String(cut.index).padStart(2, "0")}_${pick.provider}-${pick.sourceId}_${need.toFixed(2)}s${skip ? `_from${skip.toFixed(1)}` : ""}${sound ? "_a" : ""}.mp4`;
    const rel = path.join("assets", "broll-1080", name);
    const out = path.join(projectDir, rel);
    if (!fs.existsSync(out)) {
      process.stdout.write(`   컷 ${cut.index}: 세로 1080×1920으로 손질 중…`);
      const tmp = `${out}.part.mp4`;
      await run(
        bin,
        [
          "-y", "-v", "error",
          ...(loop ? ["-stream_loop", "-1"] : []),
          ...(skip ? ["-ss", skip.toFixed(2)] : []),
          "-i", path.join(projectDir, pick.file),
          "-t", need.toFixed(2),
          "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920",
          ...(sound ? ["-c:a", "aac", "-b:a", "160k", "-ac", "2"] : ["-an"]),
          "-c:v", "h264_videotoolbox", "-b:v", "8M",
          tmp,
        ],
        { env },
      );
      fs.renameSync(tmp, out);
      process.stdout.write(" 완료\n");
    }
    result.set(cut.index, { file: rel, sound });
  }
  return result;
}

/**
 * 배경음악 크기 맞추기: 곡마다 녹음 크기가 달라(아주 작게 녹음된 곡은 영상에서 거의 안 들림)
 * 영상에 쓰이는 구간이 방송 기준 크기(-16 LUFS, 소리 크기 단위)가 되도록 맞춘 사본 audio/bgm-norm.mp3 를 만든다.
 * 두 번에 나눠(측정 → 일정하게 키우기/줄이기) 곡의 강약은 그대로 둔다. 같은 곡이면 다시 만들지 않는다.
 */
export async function normalizeBgm(projectDir: string, rel: string, seconds: number): Promise<string> {
  const src = path.join(projectDir, rel);
  const outRel = path.join("audio", "bgm-norm.mp3");
  const out = path.join(projectDir, outRel);
  const stampFile = path.join(projectDir, "audio", "bgm-norm.json");
  const st = fs.statSync(src);
  const stamp = { from: path.basename(rel), size: st.size, mtimeMs: Math.round(st.mtimeMs), seconds: Math.ceil(seconds) };
  if (fs.existsSync(out) && fs.existsSync(stampFile) && fs.readFileSync(stampFile, "utf8") === JSON.stringify(stamp)) {
    return outRel;
  }
  const { bin, env } = ffmpeg();
  const target = "I=-16:TP=-1.5:LRA=11";
  // 1) 측정: 영상에 실제로 쓰이는 앞부분만(곡 앞부분이 조용한 경우가 많다). 곡이 더 짧으면 반복 재생되므로 전체.
  const measured = await run(bin, ["-hide_banner", "-t", String(Math.ceil(seconds)), "-i", src, "-af", `loudnorm=${target}:print_format=json`, "-f", "null", "-"], {
    env,
    maxBuffer: 1 << 24,
  });
  const m = /\{[\s\S]*?"input_i"[\s\S]*?\}/.exec(measured.stderr);
  if (!m) throw new Error("배경음악 크기를 재지 못했습니다.");
  const j = JSON.parse(m[0]);
  // 2) 측정값으로 일정하게 맞추기(linear)
  const af = `loudnorm=${target}:measured_I=${j.input_i}:measured_TP=${j.input_tp}:measured_LRA=${j.input_lra}:measured_thresh=${j.input_thresh}:offset=${j.target_offset}:linear=true`;
  await run(bin, ["-y", "-v", "error", "-i", src, "-af", af, "-ar", "48000", "-c:a", "libmp3lame", "-b:a", "192k", out], { env });
  fs.writeFileSync(stampFile, JSON.stringify(stamp));
  console.log(`   배경음악 크기 맞춤: ${Number(j.input_i).toFixed(1)} → -16 LUFS`);
  return outRel;
}
