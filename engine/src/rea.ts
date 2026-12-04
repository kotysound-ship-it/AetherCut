import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ffDir } from "./ffbin.js";
import { promisify } from "node:util";
import { WORKSPACE_DIR } from "./paths.js";
import { cleanName } from "./project.js";
import { readCaptions, type Captions } from "./ocr.js";
import { interpretReference, renderAi, type ReaAiT } from "./rea-ai.js";
import { transcribe, type SttWord } from "./stt.js";

// 레퍼런스 역분석(REA, CLAUDE.md §12)
// 2-1 영상 넣기: 사용자가 가진 영상 파일을 분석용 폴더로 복사하고, 분석이 끝나면 원본 사본을 지운다.
// 2-2 컷 경계 감지: 모든 프레임을 작은 화면(48×85)으로 줄여 앞 프레임과의 차이로 하드컷을 찾는다.
// 2-3 음성 인식: Mac 내장 음성 인식으로 말한 내용과 단어별 시각을 뽑아 말 빠르기·쉬는 간격을 잰다.
// 2-4 화면 자막 글자 인식: Mac 내장 글자 인식으로 0.25초마다 화면 글자를 읽어 자막 단위로 묶는다.
const run = promisify(execFile);
const require = createRequire(import.meta.url);
export const REFERENCES_DIR = path.join(WORKSPACE_DIR, "references");
const VIDEO_EXTS = ["mp4", "mov", "m4v", "webm", "mkv"];
const W = 48;
const H = 85;

function bins() {
  const dir = ffDir();
  return {
    ffmpeg: path.join(dir, "ffmpeg"),
    ffprobe: path.join(dir, "ffprobe"),
    env: { ...process.env, DYLD_LIBRARY_PATH: dir },
  };
}

export type SourceInfo = { file: string; duration: number; width: number; height: number; fps: number; hasAudio: boolean };

async function probe(file: string): Promise<SourceInfo> {
  const { ffprobe, env } = bins();
  const { stdout } = await run(
    ffprobe,
    ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,avg_frame_rate:format=duration", "-of", "json", file],
    { env },
  );
  const j = JSON.parse(stdout);
  const audio = await run(ffprobe, ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", file], { env });
  const s = j.streams?.[0];
  if (!s) throw new Error("영상 화면이 들어 있지 않은 파일입니다.");
  const [a, b] = String(s.avg_frame_rate ?? "30/1").split("/").map(Number);
  return {
    file: path.basename(file),
    duration: Number(j.format?.duration ?? 0),
    width: s.width,
    height: s.height,
    fps: b ? Math.round((a! / b) * 100) / 100 : 30,
    hasAudio: audio.stdout.trim().length > 0,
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

// ── 2-3 음성 인식 + 말 빠르기
async function extractWav(file: string, out: string) {
  const { ffmpeg, env } = bins();
  await run(ffmpeg, ["-y", "-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", out], { env });
}

export type Speech = {
  locale: string;
  words: SttWord[];
  pauses: { start: number; duration: number }[]; // 말하는 도중 쉰 곳
  text: string;
  stats: {
    words: number;
    firstWordAt: number; // 첫 말이 나오는 시각(초)
    speakingSeconds: number; // 실제로 말하는 시간(쉰 곳 제외)
    coverage: number; // 영상 중 말하는 비율(0~1)
    syllablesPerSecond: number; // 말 빠르기: 1초에 몇 글자(음절)
    pauses: number; // 0.2초 이상 쉰 횟수
    averagePause: number;
    longestPause: number;
    pausesMeasured: boolean; // false = 배경음이 커서 쉼을 재지 못함(말 빠르기는 쉼 포함이라 실제보다 조금 느리게 나옴)
    confidence: number | null; // 인식 확신도 평균(0~1)
  } | null;
};

const PAUSE = 0.2; // 이보다 길게 조용하면 "쉼"
const HOP = 0.02; // 20ms마다 소리 크기를 잰다
const syllables = (t: string) => (t.match(/[가-힣]/g)?.length ?? 0) + (t.match(/[A-Za-z]+|\d+/g)?.length ?? 0);

/** 16bit 모노 wav → 20ms마다의 소리 크기(dB). */
export function loudnessTrack(wavFile: string): { db: number[]; hop: number } {
  const buf = fs.readFileSync(wavFile);
  let o = 12;
  let pcm: Buffer | null = null;
  let rate = 16000;
  while (o + 8 <= buf.length) {
    const id = buf.toString("ascii", o, o + 4);
    const size = buf.readUInt32LE(o + 4);
    if (id === "fmt ") rate = buf.readUInt32LE(o + 12);
    if (id === "data") {
      pcm = buf.subarray(o + 8, Math.min(buf.length, o + 8 + size));
      break;
    }
    o += 8 + size + (size & 1);
  }
  if (!pcm) return { db: [], hop: HOP };
  const hop = Math.round(rate * HOP);
  const n = Math.floor(pcm.length / 2);
  const db: number[] = [];
  for (let k = 0; k + hop <= n; k += hop) {
    let e = 0;
    for (let i = k; i < k + hop; i++) {
      const x = pcm.readInt16LE(i * 2);
      e += x * x;
    }
    db.push(10 * Math.log10(e / hop + 1));
  }
  return { db, hop: HOP };
}

/**
 * 쉬는 곳 찾기: 영상에서 소리가 큰 쪽(상위 10%)보다 15dB 넘게 조용한 구간이 0.2초 이상 이어지면 쉼.
 * (Mac 음성 인식은 단어 사이를 빈틈없이 이어 붙여 시각을 주므로, 쉼은 소리 크기로 잰다.)
 * 첫 말 전·마지막 말 뒤는 빼고 말하는 도중의 쉼만 센다.
 */
export function findPauses(db: number[], hop: number, from: number, to: number): { pauses: { start: number; duration: number }[]; reliable: boolean } {
  if (!db.length) return { pauses: [], reliable: false };
  const sorted = [...db].sort((x, y) => x - y);
  const p10 = sorted[Math.floor(sorted.length * 0.1)]!;
  const p90 = sorted[Math.floor(sorted.length * 0.9)]!;
  // 배경음악이 크게 깔려 조용한 곳과 말하는 곳의 차이가 작으면(25dB 미만) 쉼을 믿을 수 없다.
  if (p90 - p10 < 25) return { pauses: [], reliable: false };
  const th = p90 - 15;
  const out: { start: number; duration: number }[] = [];
  let st = -1;
  for (let j = 0; j <= db.length; j++) {
    const quiet = j < db.length && db[j]! < th;
    if (quiet && st < 0) st = j;
    if (!quiet && st >= 0) {
      const s = st * hop;
      const e = j * hop;
      if (e - s >= PAUSE && s > from && e < to) out.push({ start: round(s), duration: round(e - s) });
      st = -1;
    }
  }
  return { pauses: out, reliable: true };
}

export function speechStats(words: SttWord[], duration: number, pauses: { start: number; duration: number }[], reliable: boolean): Speech["stats"] {
  if (words.length < 3) return null;
  const first = words[0]!.start;
  const last = words[words.length - 1]!.end;
  const paused = pauses.reduce((a, p) => a + p.duration, 0);
  const speaking = Math.max(0.1, last - first - paused);
  const confs = words.map((w) => w.conf).filter((c): c is number => c != null);
  const syl = words.reduce((n, w) => n + syllables(w.text), 0);
  const gaps = pauses.map((p) => p.duration);
  return {
    words: words.length,
    firstWordAt: round(first),
    speakingSeconds: round(speaking),
    coverage: round(Math.min(1, speaking / duration)),
    syllablesPerSecond: round(syl / speaking),
    pauses: gaps.length,
    averagePause: gaps.length ? round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : 0,
    longestPause: gaps.length ? round(Math.max(...gaps)) : 0,
    pausesMeasured: reliable,
    confidence: confs.length ? round(confs.reduce((a, b) => a + b, 0) / confs.length) : null,
  };
}

/**
 * Mac 음성 인식은 쉰 시간을 다음 단어에 붙여서 준다(쉼 뒤 첫 단어가 실제보다 일찍 시작하는 것처럼 나옴).
 * 소리 크기로 찾은 쉼이 단어 안에 들어 있으면, 앞 단어는 쉼 시작에서 끝내고 그 단어는 쉼이 끝난 뒤 시작하게 고친다.
 */
export function fixWordTimes(words: SttWord[], pauses: { start: number; duration: number }[]) {
  for (const p of pauses) {
    const pe = round(p.start + p.duration);
    const i = words.findIndex((w) => p.start >= w.start - 0.1 && p.start < w.end && pe < w.end);
    if (i < 0) continue;
    const w = words[i]!;
    if (p.start <= w.start + 0.1) {
      w.start = pe; // 쉼이 단어 앞쪽에 있음 → 쉼 뒤에 시작
      const prev = words[i - 1];
      if (prev && prev.end > p.start) prev.end = round(p.start);
    } else {
      w.end = round(p.start); // 쉼이 단어 뒤쪽에 있음 → 쉼 앞에서 끝
      const next = words[i + 1];
      if (next && next.start < pe) next.start = pe;
    }
  }
}

export async function analyzeSpeech(file: string, info: SourceInfo, workDir: string): Promise<Speech | null> {
  if (!info.hasAudio) return null;
  const wav = path.join(workDir, "audio.wav");
  await extractWav(file, wav);
  const r = await transcribe(wav);
  const words = r.segments.flatMap((s) => s.words).map((w) => ({ ...w, start: round(w.start), end: round(w.end), conf: w.conf == null ? null : round(w.conf) }));
  const { db, hop } = loudnessTrack(wav);
  const { pauses, reliable } = words.length ? findPauses(db, hop, words[0]!.start, words[words.length - 1]!.end) : { pauses: [], reliable: false };
  fixWordTimes(words, pauses);
  return {
    locale: r.locale,
    words,
    pauses,
    text: r.segments.map((s) => s.text).join(" ").trim(),
    stats: speechStats(words, info.duration, pauses, reliable),
  };
}

/** 컷마다 그 안에서 말한 내용(단어 가운데 시각 기준). */
function wordsInCut(c: Cut, words: SttWord[]) {
  return words
    .filter((w) => (w.start + w.end) / 2 >= c.start && (w.start + w.end) / 2 < c.end)
    .map((w) => w.text)
    .join(" ");
}

// ── 2-1 영상 넣기 + 분석 실행
export type Analysis = {
  name: string;
  createdAt: string;
  sourceKind: "file" | "link";
  /** 링크로 넣은 레퍼런스(내려받지 않음): 공식 정보 + AI 추정. 숫자는 측정값이 아니라 추정값 */
  link?: { url: string; platform: "youtube" | "tiktok" | "instagram"; title: string; channel: string; description: string; views: number | null; memo: string };
  source: SourceInfo;
  cuts: Cut[];
  stats: ReturnType<typeof cutStats>;
  speech: Speech | null; // null = 소리가 없는 영상
  captions: Captions;
  ai?: ReaAiT; // 2-5 AI 해석(승인했을 때만)
};

export async function analyzeReference(
  input: string,
  name?: string,
  opts: { keepSource?: boolean; ai?: boolean; autoYes?: boolean; onBasic?: (a: Analysis, dir: string) => void } = {},
) {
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
  const save = (a: Analysis) => {
    fs.writeFileSync(path.join(dir, "analysis.json"), JSON.stringify(a, null, 2) + "\n");
    fs.writeFileSync(path.join(dir, "outline.md"), renderOutline(a));
  };
  try {
    // 1) 무료 분석(Mac 안에서만): 컷 · 말 · 화면 자막
    const { info, cuts, stats } = await analyzeCuts(copy);
    const speech = await analyzeSpeech(copy, info, work);
    const captions = await readCaptions(copy, info.duration, speech?.stats ? speech.words : null);
    const analysis: Analysis = {
      name: refName,
      createdAt: new Date().toISOString(),
      sourceKind: "file",
      source: { ...info, file: path.basename(from) },
      cuts,
      stats,
      speech,
      captions,
    };
    save(analysis);
    opts.onBasic?.(analysis, dir);
    // 2) 유료 AI 해석(비용을 보여 주고 승인받았을 때만)
    if (opts.ai !== false) {
      const ai = await interpretReference(analysis, copy, work, opts.autoYes ?? false);
      if (ai) {
        analysis.ai = ai;
        save(analysis);
      }
    }
    return { dir, analysis };
  } finally {
    // §12: 분석이 끝나면 원본 사본·장면 그림은 지운다(사용자의 원래 파일은 그대로).
    if (!opts.keepSource) fs.rmSync(work, { recursive: true, force: true });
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
    "| # | 시작 | 길이 | | 장면 | 말 |",
    "|---|---|---|---|---|---|",
    ...a.cuts.map((c) => {
      const shot = a.ai?.shots.find((x) => x.cut === c.index);
      const scene = shot ? `${shot.kind} · ${shot.note}` : "";
      return `| ${c.index} | ${c.start.toFixed(1)}초 | ${c.duration.toFixed(1)}초 | ${bar(c.duration, scale)} | ${scene.replace(/\|/g, "/")} | ${a.speech ? wordsInCut(c, a.speech.words).replace(/\|/g, "/") : ""} |`;
    }),
    "",
    "> 하드컷(장면이 한 번에 바뀌는 것) 기준입니다. 천천히 겹치는 전환(디졸브)은 하나의 컷으로 잡힐 수 있습니다.",
    "",
    ...speechSection(a),
    ...captionSection(a),
    ...(a.ai ? renderAi(a.ai, a) : ["## AI 해석", "", "- 아직 하지 않았습니다(유료). 같은 명령을 다시 실행하고 y 를 입력하면 합니다.", ""]),
  ].join("\n");
}

function speechSection(a: Analysis): string[] {
  const head = ["## 말(음성)", ""];
  if (!a.speech) return [...head, "- 소리가 없는 영상입니다.", ""];
  const t = a.speech.stats;
  if (!t) return [...head, "- 말소리를 찾지 못했습니다. 음악·효과음만 있는 영상(자막+배경음악 스타일)일 가능성이 큽니다.", ""];
  const pace = t.syllablesPerSecond >= 7 ? "빠른 편" : t.syllablesPerSecond >= 5 ? "보통" : "느린 편";
  const lines = [
    ...head,
    `- 첫 말: ${t.firstWordAt.toFixed(1)}초에 시작`,
    `- 말하는 시간: ${t.speakingSeconds.toFixed(1)}초 (영상의 ${Math.round(t.coverage * 100)}%)`,
    `- 말 빠르기: 1초에 ${t.pausesMeasured ? "" : "약 "}${t.syllablesPerSecond}글자 (${pace} · 참고: 한국어 보통 대화 약 5~6글자)`,
    t.pausesMeasured
      ? `- 0.2초 넘게 쉰 곳: ${t.pauses}번 · 평균 ${t.averagePause}초 · 가장 길게 ${t.longestPause}초`
      : "- 쉰 곳: 배경음이 커서 정확히 재지 못했습니다(그래서 말 빠르기도 실제보다 조금 느리게 나왔을 수 있습니다)",
  ];
  if (t.confidence != null) {
    lines.push(`- 인식 확신도: ${Math.round(t.confidence * 100)}%${t.confidence < 0.6 ? " (낮음: 배경음이 크거나 말이 겹쳐 받아쓰기가 부정확할 수 있습니다)" : ""}`);
  }
  lines.push("", "### 받아쓰기", "", a.speech.text, "", "> Mac에 들어 있는 음성 인식으로 받아썼습니다(인터넷으로 보내지 않음). 고유명사·숫자는 틀릴 수 있습니다.", "");
  return lines;
}

function captionSection(a: Analysis): string[] {
  const head = ["## 화면 자막(영상에 박힌 글자)", ""];
  const c = a.captions;
  if ("unsupported" in c) return [...head, `- ${c.unsupported}`, ""];
  const t = c.stats;
  if (!t) return [...head, "- 화면에 박힌 글자를 찾지 못했습니다.", ""];
  const px = Math.round(t.lineHeight * a.source.height);
  const lines = [
    ...head,
    a.speech?.stats
      ? `- 자막 ${t.count}개 (말 자막 ${t.speechCaptions}개 · 제목·강조 문구 ${t.phrases}개) · 1분당 ${t.perMinute}개`
      : `- 자막 ${t.count}개 · 1분당 ${t.perMinute}개 (말소리가 없어 말 자막/문구는 나누지 않았습니다)`,
    `- 한 자막이 떠 있는 시간: 평균 ${t.averageSeconds}초 · 가운데값 ${t.medianSeconds}초`,
    `- 영상 중 글자가 떠 있는 비율: ${Math.round(t.coverage * 100)}%`,
    `- 줄 수: 평균 ${t.averageLines}줄 · 한 줄 글자 수: 평균 ${t.averageCharsPerLine}자, 가장 많게 ${t.maxCharsPerLine}자 (띄어쓰기 제외)`,
    `- 위치: 주로 화면 **${t.mainPosition}** (자막 가운데가 화면 위에서 ${Math.round(t.mainCenterY * 100)}% 지점)`,
    `- 글자 크기: 한 줄 높이가 화면 높이의 약 ${(t.lineHeight * 100).toFixed(1)}% (${a.source.height}px 화면에서 약 ${px}px)`,
  ];
  if (t.offset != null) {
    const o = t.offset;
    lines.push(`- 말과 자막 타이밍: 자막이 말보다 ${Math.abs(o) < 0.15 ? "거의 동시에" : `${Math.abs(o).toFixed(2)}초 ${o < 0 ? "먼저" : "늦게"}`} 뜹니다 (0.25초 단위로 재서 ±0.25초 오차)`);
  }
  lines.push(
    "",
    "| 시작 | 길이 | 위치 | 종류 | 글 |",
    "|---|---|---|---|---|",
    ...c.items.map(
      (x) => `| ${x.start.toFixed(2)}초 | ${(x.end - x.start).toFixed(2)}초 | ${x.position} | ${x.kind ?? "-"} | ${x.text.replace(/\|/g, "/").replace(/\n/g, " ⏎ ")} |`,
    ),
    "",
    "> Mac에 들어 있는 글자 인식으로 읽었습니다(인터넷으로 보내지 않음). 꾸민 글꼴·작은 글씨는 틀리거나 빠질 수 있습니다. ⏎ 는 줄바꿈입니다.",
    "",
  );
  return lines;
}
