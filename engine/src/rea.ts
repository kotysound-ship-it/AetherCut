import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { WORKSPACE_DIR } from "./paths.js";
import { cleanName } from "./project.js";

// 레퍼런스 역분석(REA, CLAUDE.md §12)
// 2-1 영상 넣기: 사용자가 가진 영상 파일을 분석용 폴더로 복사하고, 분석이 끝나면 원본 사본을 지운다.
// 2-2 컷 경계 감지: 모든 프레임을 작은 화면(48×85)으로 줄여 앞 프레임과의 차이로 하드컷을 찾는다.
const run = promisify(execFile);
const require = createRequire(import.meta.url);
export const REFERENCES_DIR = path.join(WORKSPACE_DIR, "references");
const VIDEO_EXTS = ["mp4", "mov", "m4v", "webm", "mkv"];
const W = 48;
const H = 85;

function bins() {
  const dir = path.dirname(require.resolve("@remotion/compositor-darwin-arm64/package.json"));
  return {
    ffmpeg: path.join(dir, "ffmpeg"),
    ffprobe: path.join(dir, "ffprobe"),
    env: { ...process.env, DYLD_LIBRARY_PATH: dir },
  };
}

export type SourceInfo = { file: string; duration: number; width: number; height: number; fps: number };

async function probe(file: string): Promise<SourceInfo> {
  const { ffprobe, env } = bins();
  const { stdout } = await run(
    ffprobe,
    ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,avg_frame_rate:format=duration", "-of", "json", file],
    { env },
  );
  const j = JSON.parse(stdout);
  const s = j.streams?.[0];
  if (!s) throw new Error("영상 화면이 들어 있지 않은 파일입니다.");
  const [a, b] = String(s.avg_frame_rate ?? "30/1").split("/").map(Number);
  return {
    file: path.basename(file),
    duration: Number(j.format?.duration ?? 0),
    width: s.width,
    height: s.height,
    fps: b ? Math.round((a! / b) * 100) / 100 : 30,
  };
}

/** 영상 → 작은 RGB 화면 묶음(원래 프레임 전부. 시각 = 번호 ÷ fps). */
async function sampleFrames(file: string): Promise<Buffer[]> {
  const { ffmpeg, env } = bins();
  const size = W * H * 3;
  return new Promise((resolve, reject) => {
    const p = spawn(
      ffmpeg,
      ["-v", "error", "-i", file, "-an", "-vf", `scale=${W}:${H}`, "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-c:v", "rawvideo", "-f", "image2pipe", "-"],
      { env },
    );
    const chunks: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.stderr.on("data", (d: Buffer) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error(`영상을 읽지 못했습니다: ${err.slice(0, 300)}`));
      const all = Buffer.concat(chunks);
      const frames: Buffer[] = [];
      for (let o = 0; o + size <= all.length; o += size) frames.push(all.subarray(o, o + size));
      resolve(frames);
    });
  });
}

/** 두 화면의 차이(0~1): 색 분포 차이와 같은 자리 밝기 차이를 섞는다. */
function frameDiff(a: Buffer, b: Buffer): number {
  const BINS = 8;
  const ha = new Float64Array(BINS * 3);
  const hb = new Float64Array(BINS * 3);
  let mad = 0;
  const n = a.length / 3;
  for (let i = 0; i < a.length; i += 3) {
    for (let c = 0; c < 3; c++) {
      ha[c * BINS + (a[i + c]! >> 5)]!++;
      hb[c * BINS + (b[i + c]! >> 5)]!++;
    }
    const la = (a[i]! * 299 + a[i + 1]! * 587 + a[i + 2]! * 114) / 1000;
    const lb = (b[i]! * 299 + b[i + 1]! * 587 + b[i + 2]! * 114) / 1000;
    mad += Math.abs(la - lb);
  }
  let hist = 0;
  for (let k = 0; k < ha.length; k++) hist += Math.abs(ha[k]! - hb[k]!);
  hist /= n * 3 * 2; // 0~1
  mad /= n * 255; // 0~1
  return 0.5 * hist + 0.5 * mad;
}

export type Cut = { index: number; start: number; end: number; duration: number };

/**
 * 하드컷 찾기: 바로 앞 장면과의 차이가 (a) 절대 기준 이상이고 (b) 주변 평소 움직임보다 훨씬 클 때.
 * 화면 일부만 바뀌는 자막 변화나 카메라 흔들림은 (b)에서 걸러진다.
 */
export function detectCuts(diffs: number[], fps: number, duration: number, minGap = 0.25): Cut[] {
  const times: number[] = [0];
  const WIN = Math.round(fps * 0.7);
  for (let i = 1; i < diffs.length; i++) {
    const d = diffs[i]!;
    const around: number[] = [];
    for (let k = Math.max(1, i - WIN); k <= Math.min(diffs.length - 1, i + WIN); k++) if (k !== i) around.push(diffs[k]!);
    around.sort((x, y) => x - y);
    const local = around[Math.floor(around.length / 2)] ?? 0;
    const t = i / fps;
    if (d >= 0.12 && d >= local * 3 + 0.05 && t - times[times.length - 1]! >= minGap && duration - t >= 0.2) {
      times.push(t);
    }
  }
  return times.map((s, i) => {
    const e = i + 1 < times.length ? times[i + 1]! : duration;
    return { index: i + 1, start: round(s), end: round(e), duration: round(e - s) };
  });
}

const round = (x: number) => Math.round(x * 100) / 100;

export function cutStats(cuts: Cut[]) {
  const d = cuts.map((c) => c.duration).sort((a, b) => a - b);
  const sum = d.reduce((a, b) => a + b, 0);
  return {
    count: cuts.length,
    average: round(sum / d.length),
    median: round(d[Math.floor(d.length / 2)]!),
    shortest: d[0]!,
    longest: d[d.length - 1]!,
    perMinute: round((cuts.length / sum) * 60),
    over3s: d.filter((x) => x > 3).length,
  };
}

export async function analyzeCuts(file: string) {
  const info = await probe(file);
  const frames = await sampleFrames(file);
  const diffs = frames.map((f, i) => (i === 0 ? 0 : frameDiff(frames[i - 1]!, f)));
  const cuts = detectCuts(diffs, info.fps, info.duration);
  return { info, cuts, stats: cutStats(cuts), diffs };
}

// ── 2-1 영상 넣기 + 분석 실행
export type Analysis = {
  name: string;
  createdAt: string;
  sourceKind: "file";
  source: SourceInfo;
  cuts: Cut[];
  stats: ReturnType<typeof cutStats>;
};

export async function analyzeReference(input: string, name?: string, keepSource = false) {
  const from = path.resolve(input.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
  if (!fs.existsSync(from)) throw new Error(`영상 파일을 찾지 못했습니다: ${from}`);
  const ext = path.extname(from).slice(1).toLowerCase();
  if (!VIDEO_EXTS.includes(ext)) throw new Error(`영상 파일(${VIDEO_EXTS.join(", ")})만 분석할 수 있습니다.`);

  const refName = cleanName(name || path.basename(from, path.extname(from)));
  const dir = path.join(REFERENCES_DIR, refName);
  const work = path.join(dir, "work");
  fs.mkdirSync(work, { recursive: true });
  const copy = path.join(work, `source.${ext}`);
  fs.copyFileSync(from, copy);
  try {
    const { info, cuts, stats } = await analyzeCuts(copy);
    const analysis: Analysis = {
      name: refName,
      createdAt: new Date().toISOString(),
      sourceKind: "file",
      source: { ...info, file: path.basename(from) },
      cuts,
      stats,
    };
    fs.writeFileSync(path.join(dir, "analysis.json"), JSON.stringify(analysis, null, 2) + "\n");
    fs.writeFileSync(path.join(dir, "outline.md"), renderOutline(analysis));
    return { dir, analysis };
  } finally {
    // §12: 분석이 끝나면 원본 사본은 지운다(사용자의 원래 파일은 그대로).
    if (!keepSource) fs.rmSync(work, { recursive: true, force: true });
  }
}

function bar(sec: number, scale: number) {
  return "█".repeat(Math.max(1, Math.round(sec * scale)));
}

export function renderOutline(a: Analysis): string {
  const s = a.stats;
  const scale = 4; // 1초 = 4칸
  return [
    `# 레퍼런스 역분석 — ${a.name}`,
    "",
    `원본: ${a.source.file} · ${a.source.duration.toFixed(1)}초 · ${a.source.width}×${a.source.height} · ${a.source.fps}fps`,
    "",
    "## 컷 편집",
    "",
    `- 컷 ${s.count}개 · 평균 ${s.average}초 · 가운데값 ${s.median}초 · 가장 짧은 컷 ${s.shortest}초 · 가장 긴 컷 ${s.longest}초`,
    `- 1분당 컷 ${s.perMinute}번 · 3초 넘는 컷 ${s.over3s}개`,
    "",
    "| # | 시작 | 길이 | |",
    "|---|---|---|---|",
    ...a.cuts.map((c) => `| ${c.index} | ${c.start.toFixed(1)}초 | ${c.duration.toFixed(1)}초 | ${bar(c.duration, scale)} |`),
    "",
    "> 하드컷(장면이 한 번에 바뀌는 것) 기준입니다. 천천히 겹치는 전환(디졸브)은 하나의 컷으로 잡힐 수 있습니다.",
    "",
  ].join("\n");
}
