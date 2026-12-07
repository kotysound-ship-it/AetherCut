// 개선 #22 (2026-12-07): 소리 믹싱 미터 + 업로드 플랫폼별 최종 소리 크기 맞추기
//  - 렌더한 설계도(props)대로 소스별 소리(나레이션 · 배경음악 · 촬영본 원본 소리)를 따로 만들어 크기를 잰다(미터).
//  - 최종 소리는 고른 플랫폼 기준(통합 크기 LUFS · 최고점 dBTP)에 맞춘다(2단계 loudnorm, 강약은 그대로).
//  플랫폼 기준: 공식 수치를 공개한 곳이 거의 없어 업계 권장값을 쓴다. 유튜브는 -14 LUFS로 맞춰 재생(줄이기만 함),
//  릴스·틱톡은 더 크게(-10~-12) 올리는 경우가 많다고 알려져 -12로. 여러 곳에 함께 올리면 가장 안전한 -14.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ShortProps } from "../remotion/Short.js";
import { ffmpeg } from "./ffbin.js";

const run = promisify(execFile);

export const PLATFORMS = {
  youtube: { label: "유튜브 쇼츠", lufs: -14, tp: -1 },
  reels: { label: "인스타 릴스", lufs: -12, tp: -1 },
  tiktok: { label: "틱톡", lufs: -12, tp: -1 },
  all: { label: "여러 곳 함께", lufs: -14, tp: -1 },
} as const;
export type Platform = keyof typeof PLATFORMS;
export const platformOf = (v: unknown): Platform => (typeof v === "string" && v in PLATFORMS ? (v as Platform) : "youtube");

export type Level = { lufs: number | null; peak: number | null; levels: number[] }; // levels: 0.5초마다 순간 크기(LUFS, 조용하면 -60)
export type MixReport = {
  at: string;
  platform: Platform;
  target: { lufs: number; tp: number };
  sources: ({ key: "voice" | "bgm" | "original"; label: string } & Level)[];
  before: Level;
  after: Level;
  gainDb: number;
};

const SILENT = -60;

/** 파일(또는 그 안의 소리)의 통합 크기 · 최고점 · 0.5초마다 크기 */
export async function measure(file: string): Promise<Level> {
  const { bin, env } = ffmpeg();
  const { stderr } = await run(bin, ["-hide_banner", "-nostats", "-v", "verbose", "-i", file, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"], {
    env,
    maxBuffer: 64 * 1024 * 1024,
  });
  const levels: number[] = [];
  let bucket = -Infinity;
  let next = 0.5;
  for (const m of stderr.matchAll(/t:\s*([\d.]+)\s+TARGET:.*?M:\s*(-?[\d.]+)/g)) {
    const t = Number(m[1]);
    const v = Number(m[2]);
    if (t > next) {
      levels.push(Math.max(SILENT, Math.round(bucket * 10) / 10));
      bucket = -Infinity;
      next += 0.5;
    }
    bucket = Math.max(bucket, v);
  }
  if (bucket > -Infinity) levels.push(Math.max(SILENT, Math.round(bucket * 10) / 10));
  const sum = stderr.slice(stderr.lastIndexOf("Summary:"));
  const i = Number(sum.match(/I:\s*(-?[\d.]+) LUFS/)?.[1]);
  const p = Number(sum.match(/Peak:\s*(-?[\d.]+|-inf) dBFS/)?.[1]);
  return { lufs: Number.isFinite(i) && i > -70 ? i : null, peak: Number.isFinite(p) ? p : null, levels };
}

/** 설계도대로 소스 하나만 담은 소리 파일(wav) 만들기. 담을 게 없으면 null */
async function stem(projectDir: string, props: ShortProps, key: "voice" | "bgm" | "original", out: string): Promise<string | null> {
  const total = props.totalSeconds;
  const inputs: string[] = [];
  const chains: string[] = [];
  const ms = (s: number) => Math.max(0, Math.round(s * 1000));
  if (key === "bgm") {
    if (!props.bgm) return null;
    inputs.push("-stream_loop", "-1", "-i", path.join(projectDir, props.bgm.src));
    const fo = Math.max(0, total - 1.5);
    chains.push(`[0:a]atrim=0:${total},volume=${props.bgm.volume},afade=t=in:d=0.5,afade=t=out:st=${fo}:d=1.5[m0]`);
  }
  if (key === "voice") {
    props.lines.forEach((l) => {
      if (!l.audio) return;
      const n = inputs.length / 2;
      inputs.push("-i", path.join(projectDir, l.audio));
      chains.push(`[${n}:a]aresample=48000,adelay=${ms(l.start)}|${ms(l.start)}[m${n}]`);
    });
  }
  if (key === "original") {
    const spans = props.speech?.spans ?? [];
    const duck = spans.length ? `,volume=${props.speech!.duckTo}:enable='${spans.map(([s, e]) => `between(t,${s},${e})`).join("+")}'` : "";
    props.cuts.forEach((c) => {
      if (!c.sound || !c.src) return;
      const n = inputs.length / 2;
      inputs.push("-i", path.join(projectDir, c.src));
      // 덕킹 구간은 영상 전체 시간 기준이라 자리를 잡은 뒤(adelay) 줄인다
      chains.push(`[${n}:a]atrim=0:${Math.max(0.05, c.end - c.start)},aresample=48000,volume=${c.sound},adelay=${ms(c.start)}|${ms(c.start)}${duck}[m${n}]`);
    });
  }
  if (!chains.length) return null;
  const count = chains.length;
  const labels = Array.from({ length: count }, (_, i) => `[m${i}]`).join("");
  const graph = `${chains.join(";")};${labels}amix=inputs=${count}:normalize=0:dropout_transition=0,atrim=0:${total},apad=whole_dur=${total}[out]`;
  const { bin, env } = ffmpeg();
  await run(bin, ["-y", "-v", "error", ...inputs, "-filter_complex", graph, "-map", "[out]", "-ac", "2", "-ar", "48000", out], { env, maxBuffer: 16 * 1024 * 1024 });
  return out;
}

/** 소스별 미터용 크기 재기(실패해도 렌더는 계속) */
export async function measureSources(projectDir: string, props: ShortProps): Promise<MixReport["sources"]> {
  const dir = path.join(projectDir, "output", "stems");
  fs.mkdirSync(dir, { recursive: true });
  const list: { key: "voice" | "bgm" | "original"; label: string }[] = [
    { key: "voice", label: "AI 나레이션" },
    { key: "bgm", label: "배경음악" },
    { key: "original", label: "촬영본 원본 소리" },
  ];
  const out: MixReport["sources"] = [];
  for (const s of list) {
    try {
      const f = await stem(projectDir, props, s.key, path.join(dir, `${s.key}.wav`));
      if (f) out.push({ ...s, ...(await measure(f)) });
    } catch (e) {
      console.log(`   (소리 미터: ${s.label} 재기 실패 — ${(e as Error).message.split("\n")[0]})`);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true }); // 큰 임시 파일은 남기지 않는다
  return out;
}

/** 최종 소리를 기준 크기로: 1차로 재고 2차로 일정하게 키우기/줄이기(최고점은 넘지 않게). out = 맞춘 wav */
export async function master(wav: string, out: string, target: { lufs: number; tp: number }) {
  const { bin, env } = ffmpeg();
  const base = `I=${target.lufs}:TP=${target.tp - 0.5}:LRA=11`; // 압축(aac)하면 최고점이 살짝 올라가서 0.5dB 여유
  const { stderr } = await run(bin, ["-hide_banner", "-nostats", "-i", wav, "-af", `loudnorm=${base}:print_format=json`, "-f", "null", "-"], { env, maxBuffer: 16 * 1024 * 1024 });
  const m = stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
  if (!m) throw new Error("최종 소리 크기를 재지 못했습니다.");
  const j = JSON.parse(m[0]) as Record<string, string>;
  if (!Number.isFinite(Number(j.input_i)) || Number(j.input_i) < -70) {
    fs.copyFileSync(wav, out); // 소리가 거의 없으면 그대로
    return;
  }
  const af = `loudnorm=${base}:measured_I=${j.input_i}:measured_TP=${j.input_tp}:measured_LRA=${j.input_lra}:measured_thresh=${j.input_thresh}:offset=${j.target_offset}:linear=true,aresample=48000`;
  await run(bin, ["-y", "-v", "error", "-i", wav, "-af", af, "-ar", "48000", out], { env });
}

/** 렌더 끝의 소리(wav)를 플랫폼 기준으로 맞추고, 미터 보고서를 남긴다. 돌려주는 값: 영상에 넣을 wav */
export async function finishAudio(projectDir: string, props: ShortProps, wav: string, platform: Platform): Promise<string> {
  const target = { lufs: PLATFORMS[platform].lufs, tp: PLATFORMS[platform].tp };
  console.log(`   소리 다듬기: ${PLATFORMS[platform].label} 기준 ${target.lufs} LUFS · 최고 ${target.tp} dBTP`);
  const before = await measure(wav);
  const mastered = `${wav}.master.wav`;
  await master(wav, mastered, target);
  const after = await measure(mastered);
  const gainDb = before.lufs !== null && after.lufs !== null ? Math.round((after.lufs - before.lufs) * 10) / 10 : 0;
  // 소스별 크기는 최종 맞춤(거의 일정한 키우기/줄이기)을 더한 값으로 보여 준다 → 최종 영상에서 들리는 크기
  const shift = (l: Level): Level => ({
    lufs: l.lufs === null ? null : Math.round((l.lufs + gainDb) * 10) / 10,
    peak: l.peak === null ? null : Math.round((l.peak + gainDb) * 10) / 10,
    levels: l.levels.map((v) => (v <= SILENT ? SILENT : Math.max(SILENT, Math.round((v + gainDb) * 10) / 10))),
  });
  const sources = (await measureSources(projectDir, props)).map((s) => ({ ...s, ...shift(s) }));
  const report: MixReport = {
    at: new Date().toISOString(),
    platform,
    target,
    sources,
    before,
    after,
    gainDb,
  };
  fs.writeFileSync(path.join(projectDir, "output", "mix.json"), JSON.stringify(report) + "\n");
  const f = (l: Level) => (l.lufs === null ? "소리 없음" : `${l.lufs.toFixed(1)} LUFS · 최고 ${l.peak?.toFixed(1)} dBTP`);
  console.log(`   소리 크기: ${f(before)} → ${f(after)}`);
  for (const s of sources) console.log(`     ${s.label}: ${s.lufs === null ? "소리 없음" : `${s.lufs.toFixed(1)} LUFS`}`);
  return mastered;
}
