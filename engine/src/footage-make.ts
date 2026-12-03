import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { BrollPick } from "./broll.js";
import { askStructured } from "./claude.js";
import { readClips, type Clip } from "./footage.js";
import { ENGINE_DIR } from "./paths.js";
import type { SavedScript } from "./script.js";
import { renderStoryboard, wrapSubtitle, type Cut, type Storyboard } from "./storyboard.js";

// 1-14 (2026-12-03 사용자 요청): 촬영본에서 거꾸로 만들기.
// 내 영상(footage 로 넣은 클립)을 AI가 보고 → 좋은 구간을 골라 순서를 짜고 → 그 장면에 맞춘 자막(=스크립트)과
// 컷(클립·시작·끝)을 한 번에 만든다. 결과는 평소 형식(02_script.json · 03_storyboard.json · assets/broll.json)으로
// 저장되므로 나레이션·렌더·타임라인·업로드는 그대로 쓴다.
// - 말소리: Google Speech-to-Text(월 60분 무료)가 켜져 있으면 받아 적어 AI에게 함께 준다. 꺼져 있으면 건너뛴다.
// - 원본 소리: 기본은 살린다(아기 소리·현장음). 나레이션을 넣으면 원본 소리는 작게 깔린다.
const run = promisify(execFile);
const require = createRequire(import.meta.url);
const ENV_FILE = path.resolve(ENGINE_DIR, "..", ".env");
const TRANSITIONS = ["하드컷", "줌인", "줌아웃", "스와이프", "페이드"] as const;

function ff(tool: "ffmpeg" | "ffprobe") {
  const dir = path.dirname(require.resolve("@remotion/compositor-darwin-arm64/package.json"));
  return { bin: path.join(dir, tool), env: { ...process.env, DYLD_LIBRARY_PATH: dir } };
}

/** 클립 소리를 16kHz 모노 WAV 로(받아 적기·소리 크기 재기용) */
async function wav16k(file: string, seconds: number): Promise<Buffer> {
  const { bin, env } = ff("ffmpeg");
  const { stdout } = await run(bin, ["-v", "error", "-i", file, "-t", String(seconds), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav", "-"], {
    env,
    encoding: "buffer",
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout as unknown as Buffer;
}

/** 소리 크기(0~1, 0.5초 단위) — 어디서 소리가 큰지(웃음·말) AI에게 알려 준다 */
function loudness(wav: Buffer): number[] {
  const at = wav.indexOf("data");
  const pcm = at >= 0 ? wav.subarray(at + 8) : wav.subarray(44);
  const per = 8000;
  const out: number[] = [];
  for (let i = 0; i + 1 < pcm.length / 2; i += per) {
    let sum = 0;
    const end = Math.min(pcm.length / 2, i + per);
    for (let j = i; j < end; j++) {
      const s = pcm.readInt16LE(j * 2) / 32768;
      sum += s * s;
    }
    out.push(Math.sqrt(sum / Math.max(1, end - i)));
  }
  return out;
}

/** Google Speech-to-Text 로 한국어 받아 적기(1분 이하). 쓸 수 없으면 null. */
async function transcribe(wav: Buffer): Promise<{ text: string; note?: string } | null> {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const key = process.env.GOOGLE_STT_API_KEY?.trim() || process.env.GOOGLE_TTS_API_KEY?.trim();
  if (!key) return { text: "", note: "Google 키 없음" };
  const res = await fetch(`https://speech.googleapis.com/v1/speech:recognize?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      config: { languageCode: "ko-KR", sampleRateHertz: 16000, encoding: "LINEAR16", enableWordTimeOffsets: true, model: "latest_long" },
      audio: { content: wav.toString("base64") },
    }),
  });
  if (!res.ok) {
    const msg = ((await res.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? "";
    if (/disabled|not been used|blocked|API_KEY_SERVICE_BLOCKED/i.test(msg) || res.status === 403) return { text: "", note: "Speech-to-Text API 꺼짐" };
    return { text: "", note: `받아 적기 오류 ${res.status}` };
  }
  type R = { results?: { alternatives?: { transcript: string; words?: { startTime: string; word: string }[] }[] }[] };
  const j = (await res.json()) as R;
  const parts: string[] = [];
  for (const r of j.results ?? []) {
    const a = r.alternatives?.[0];
    if (!a) continue;
    const t0 = a.words?.[0]?.startTime ? parseFloat(a.words[0].startTime) : null;
    parts.push(t0 !== null ? `[${t0.toFixed(1)}초] ${a.transcript.trim()}` : a.transcript.trim());
  }
  return { text: parts.join(" ") };
}

/** 분석용 장면 그림: 약 2초마다(클립당 최대 12장). 이미 뽑은 그림은 다시 뽑지 않는다. */
async function denseFrames(projectDir: string, c: Clip) {
  const { bin, env } = ff("ffmpeg");
  const n = Math.max(3, Math.min(12, Math.round(c.duration / 2)));
  const out: { t: number; file: string }[] = [];
  for (let i = 0; i < n; i++) {
    const t = Math.round(((c.duration * (i + 0.5)) / n) * 10) / 10;
    const rel = path.join("assets", "mine", "frames", `${c.id}_${t.toFixed(1)}.jpg`);
    if (!fs.existsSync(path.join(projectDir, rel))) {
      await run(bin, ["-y", "-v", "error", "-ss", t.toFixed(2), "-i", path.join(projectDir, c.file), "-frames:v", "1", "-vf", "scale=320:-2", "-q:v", "5", "-update", "1", path.join(projectDir, rel)], { env });
    }
    out.push({ t, file: rel });
  }
  return out;
}

const Plan = z.object({
  topic: z.string().describe("이 영상의 소재를 짧게(프로젝트 이름으로 씀)"),
  label: z.string().describe("이 구성의 특징 6~12자"),
  hook_type: z.enum(["질문", "반전", "숫자", "모르면 손해"]),
  title_main: z.string().describe("첫 화면 큰 제목, 공백 포함 12자 이내(이모지 1개 가능)"),
  title_sub: z.string().describe("큰 제목 위 보조 문구, 12자 이내"),
  lines: z.array(
    z.object({
      section: z.enum(["hook", "body", "cta"]),
      text: z.string().describe("자막 한 문장(나레이션을 넣으면 그대로 읽힘). 28자 이내, 구어체"),
      highlight: z.string().describe("강조할 단어(문장 안에 그대로 있는 단어) 또는 빈 문자열"),
      emoji: z.string().describe("자막 끝 이모지 1개 또는 빈 문자열"),
      cuts: z.array(
        z.object({
          clip: z.string().describe("클립 id(m1 등)"),
          from: z.number().describe("클립 안 시작(초)"),
          to: z.number().describe("클립 안 끝(초). to - from 은 1.2~4초"),
          visual: z.string().describe("이 구간에 보이는 장면 한 문장"),
          transition: z.enum(TRANSITIONS),
          text_overlay: z.string().describe("화면에 크게 띄울 짧은 글자 또는 빈 문자열"),
        }),
      ),
    }),
  ),
  why: z.string().describe("이 구성이 왜 좋은지 한두 문장"),
  skipped: z.array(z.string()).describe("버린 구간과 이유(흔들림·초점 나감 등)"),
});

export type FootageMakeOpts = { request: string; autoYes: boolean; keepAudio: boolean };

export async function makeFromFootage(projectDir: string, opts: FootageMakeOpts) {
  const clips = readClips(projectDir);
  if (!clips.length) throw new Error('먼저 내 영상을 넣어 주세요. 예: npm run footage -- "프로젝트 이름" ~/Movies/촬영');
  const total = clips.reduce((s, c) => s + c.duration, 0);

  console.log(`🔎 내 영상 ${clips.length}개(합계 ${total.toFixed(1)}초)를 살펴보는 중 (무료)`);
  const images: { label: string; file: string }[] = [];
  const info: string[] = [];
  let sttNote = "";
  for (const c of clips) {
    const frames = await denseFrames(projectDir, c);
    for (const f of frames) images.push({ label: `[${c.id} · ${f.t.toFixed(1)}초]`, file: path.join(projectDir, f.file) });
    let soundLine = "소리 없음";
    let speech = "";
    try {
      const w = await wav16k(path.join(projectDir, c.file), Math.min(59, c.duration));
      const lv = loudness(w);
      const peak = Math.max(...lv, 0);
      if (peak > 0.01) {
        const loud = lv.map((v, i) => (v > peak * 0.6 ? (i * 0.5).toFixed(1) : null)).filter(Boolean);
        soundLine = `소리 있음 · 크게 들리는 지점(초): ${loud.slice(0, 12).join(", ") || "고름"}`;
        const tr = await transcribe(w);
        if (tr?.note) sttNote = tr.note;
        if (tr?.text) speech = tr.text;
      }
    } catch {
      soundLine = "소리 확인 못 함";
    }
    info.push(`${c.id}: ${c.duration.toFixed(1)}초 · ${c.height > c.width ? "세로" : "가로"} · ${soundLine}${speech ? ` · 말소리: ${speech}` : ""}${c.description ? ` · 이전에 본 내용: ${c.description}` : ""}`);
    process.stdout.write(`   ${c.id}: 장면 그림 ${frames.length}장 · ${soundLine.split(" · ")[0]}${speech ? " · 말소리 받아 적음" : ""}\n`);
  }
  if (sttNote) console.log(`   ℹ️ 말소리 받아 적기는 건너뜀(${sttNote}). 말이 많은 영상이면 Google Cloud에서 Speech-to-Text API를 켜 주세요(월 60분 무료).`);

  const usable = Math.min(45, total);
  const r = await askStructured({
    what: `촬영본으로 영상 짜기(클립 ${clips.length}개 · 장면 그림 ${images.length}장 → 자막·컷 구성)`,
    system: `당신은 한국어 숏폼(9:16 세로, YouTube Shorts·Reels) 편집자이자 작가입니다.
사용자가 직접 촬영한 클립들의 장면 그림(클립 id·시각이 붙어 있음)과 소리 정보를 보고,
그 촬영본만으로 완성되는 숏폼 하나를 짭니다. 촬영본에 없는 장면을 지어내지 않습니다.

규칙
- 먼저 어떤 이야기인지 파악하고(예: 아기가 처음 잡고 서는 순간), 가장 좋은 구간만 골라 시간 순서나 감정 흐름대로 배열합니다.
- 구조: hook(첫 1~2초, 가장 눈길 끄는 장면) → body → cta(마지막, 댓글·저장 유도). 전체 ${Math.min(15, usable).toFixed(0)}~${usable.toFixed(0)}초.
- 한 컷은 1.2~4초. 같은 구간을 두 번 쓰지 않습니다. from/to 는 0 이상, 클립 길이 이하.
- 흔들림·초점 나감·피사체가 화면 밖인 구간은 버립니다(skipped 에 적기).
- 자막(text)은 그 장면을 보는 시청자의 마음을 짚는 짧은 구어체 한 문장, 28자 이내. 장면 설명을 그대로 읽지 않습니다.
- 한 문장(line)에 컷 1~3개. 문장 하나의 컷 길이 합은 그 자막을 읽기 충분한 시간(1초 + 글자당 0.14초 이상)으로.
- 말소리가 있으면 그 말과 어울리는 자막·구간을 고릅니다. 크게 들리는 지점(웃음·옹알이 등)은 살리기 좋은 순간입니다.
- 개인정보(이름·주소·얼굴 외 신원 단서)는 자막에 넣지 않습니다.`,
    userText: [
      "클립 정보:",
      ...info,
      "",
      opts.request ? `사용자 요청: ${opts.request}` : "사용자 요청: 없음(촬영본에 가장 어울리는 방향으로)",
      "",
      "위 촬영본으로 영상 하나를 짜 주세요.",
    ].join("\n"),
    schema: Plan,
    images,
    outputLow: 1800, // 첫 시험(2026-12-03) 실제 약 2,500 출력 토큰
    outputHigh: 3500,
    project: path.basename(projectDir),
    stage: "02_footage_make",
    autoYes: opts.autoYes,
    waitingMessage: "🎬 촬영본으로 영상을 짜는 중… (30초~1분)",
  });
  if (!r) return null;

  // ── 결과를 평소 형식으로 저장
  const byId = new Map(clips.map((c) => [c.id, c]));
  const used = new Set<string>();
  const cuts: Cut[] = [];
  const picks: BrollPick[] = [];
  let t = 0;
  let idx = 0;
  const lines = r.lines
    .map((l) => ({
      ...l,
      cuts: l.cuts
        .map((c) => {
          const clip = byId.get(c.clip);
          if (!clip) return null;
          const from = Math.max(0, Math.min(c.from, clip.duration - 0.5));
          const to = Math.min(clip.duration, Math.max(from + 0.8, c.to));
          const key = `${clip.id}:${from.toFixed(1)}`;
          if (used.has(key)) return null;
          used.add(key);
          return { ...c, clip, from, to };
        })
        .filter((c): c is NonNullable<typeof c> => Boolean(c)),
    }))
    .filter((l) => l.cuts.length);
  lines.forEach((l, li) => {
    const subtitle = wrapSubtitle(l.text);
    for (const c of l.cuts) {
      idx++;
      const len = c.to - c.from;
      cuts.push({
        index: idx,
        line: li + 1,
        section: l.section,
        start: Math.round(t * 100) / 100,
        end: Math.round((t + len) * 100) / 100,
        visual: c.visual,
        broll_en: [],
        transition: c.transition,
        sfx: "",
        text_overlay: c.text_overlay,
        subtitle,
        highlight: l.highlight,
        clipSpan: Math.round(len * 100) / 100, // 고른 구간 길이(나레이션을 넣어도 이 길이는 지킨다)
      } as Cut);
      picks.push({
        cut: idx,
        query: "직접 촬영",
        file: c.clip.file,
        provider: "mine",
        sourceId: Number(c.clip.id.slice(1)),
        sourceUrl: "",
        author: "직접 촬영",
        authorUrl: "",
        width: c.clip.width,
        height: c.clip.height,
        duration: c.clip.duration,
        fit: c.clip.height > c.clip.width ? "세로 원본" : "가로→세로 자르기",
        lowRes: Math.min(c.clip.width, c.clip.height) < 720,
        from: Math.round(c.from * 10) / 10,
        aiMatch: true,
        aiReason: "촬영본으로 짠 구성",
      });
      t += len;
    }
  });
  if (!cuts.length) throw new Error("AI가 쓸 만한 구간을 고르지 못했습니다. 영상을 더 넣거나 요청을 바꿔 다시 해 주세요.");

  const board: Storyboard & { source: string } = {
    createdAt: new Date().toISOString(),
    scriptVersion: 1,
    estimated: false,
    totalSeconds: Math.round(t * 100) / 100,
    cuts,
    source: "footage", // 컷 길이가 곧 문장 길이(render.ts)
  };
  const script: SavedScript = {
    createdAt: new Date().toISOString(),
    request: opts.request,
    selected: 1,
    versions: [
      {
        label: r.label,
        hook_type: r.hook_type,
        title_main: r.title_main,
        title_sub: r.title_sub,
        lines: lines.map((l) => ({ section: l.section, text: l.text, highlight: l.highlight, emoji: l.emoji })),
        why: r.why,
      },
    ],
    fact_check: [],
  };

  // 이전 결과가 있으면 한 번만 보관(덮어쓰기 전에)
  for (const f of ["02_script.json", "03_storyboard.json", "assets/broll.json"]) {
    const p = path.join(projectDir, f);
    if (fs.existsSync(p)) fs.copyFileSync(p, `${p}.before-footage`);
  }
  const metaFile = path.join(projectDir, "project.json");
  const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  meta.footage = { made: new Date().toISOString(), keepAudio: opts.keepAudio, topic: r.topic };
  meta.title = { main: r.title_main, sub: r.title_sub };
  // 촬영본 영상은 기본으로 원본 소리 + 자막(나레이션은 원하면 소스 단계에서 켜기)
  meta.look = { ...(meta.look ?? {}), voice: false };
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + "\n");
  fs.writeFileSync(path.join(projectDir, "02_script.json"), JSON.stringify(script, null, 2) + "\n");
  fs.writeFileSync(path.join(projectDir, "03_storyboard.json"), JSON.stringify(board, null, 2) + "\n");
  fs.writeFileSync(path.join(projectDir, "03_storyboard.md"), renderStoryboard(meta.name, board));
  fs.writeFileSync(path.join(projectDir, "assets", "broll.json"), JSON.stringify(picks, null, 2) + "\n");
  // 예전 목소리 파일은 이 대본과 맞지 않으므로 나레이션 기록을 치운다(파일은 남김)
  const nar = path.join(projectDir, "audio", "narration.json");
  if (fs.existsSync(nar)) fs.renameSync(nar, `${nar}.before-footage`);
  return { plan: r, board, script, lines };
}
