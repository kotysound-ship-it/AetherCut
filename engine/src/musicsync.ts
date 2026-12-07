// 개선 #23 (2026-12-07): 배경음악을 영상에 맞추기
//  - 곡 앞부분이 조용하면(인트로) 건너뛰고, 소리가 꽉 찬 구간이 영상을 덮도록 시작 위치를 고른다.
//  - 컷이 바뀌는 순간에 곡의 박자(소리가 확 커지는 순간)가 오도록 시작 위치를 0.05초 단위로 맞춘다.
//  사용자가 타임라인에서 직접 정한 시작 위치(project.json sound.bgmStart)가 있으면 그것을 쓴다.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ffmpeg } from "./ffbin.js";

const run = promisify(execFile);
const HOP = 0.05; // 50ms 마다 크기

/** 곡의 크기 흐름(dB, 50ms 마다) */
export async function envelope(file: string): Promise<number[]> {
  const { bin, env } = ffmpeg();
  const rate = 8000;
  // 앱의 파형(main.mjs audioPeaks)과 같은 방식: 줄인 FFmpeg 빌드라 WAV로 받고 data 부분만 읽는다
  const { stdout } = await run(bin, ["-v", "error", "-i", file, "-ac", "1", "-ar", String(rate), "-c:a", "pcm_s16le", "-f", "wav", "-"], {
    env,
    encoding: "buffer",
    maxBuffer: 256 * 1024 * 1024,
  });
  const all = stdout as unknown as Buffer;
  const at = all.indexOf("data");
  const buf = at >= 0 ? all.subarray(at + 8) : all.subarray(44);
  const per = Math.round(rate * HOP);
  const n = Math.floor(buf.length / 2 / per);
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    let s = 0;
    for (let i = 0; i < per; i++) {
      const v = buf.readInt16LE((k * per + i) * 2) / 32768;
      s += v * v;
    }
    out.push(10 * Math.log10(s / per + 1e-10));
  }
  return out;
}

const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)] ?? -60;
};

export type MusicFit = { start: number; songSeconds: number; skippedIntro: number; beatHits: number; cutCount: number; section: boolean };

/**
 * 영상 길이(total)와 컷이 바뀌는 시각들(cutTimes, 0 제외)에 가장 잘 맞는 곡 시작 위치(초).
 * 점수 = 컷 순간에 박자가 오는 정도 + 영상 구간 내내 소리가 차 있는 정도 + 시작 1초가 충분히 큰지. 앞쪽을 조금 더 선호.
 */
export async function fitMusic(file: string, total: number, cutTimes: number[]): Promise<MusicFit> {
  const e = await envelope(file);
  const songSeconds = e.length * HOP;
  const med = median(e);
  // 박자 세기: 바로 앞보다 커진 만큼(작은 떨림은 무시)
  const onset = e.map((v, i) => Math.max(0, v - Math.max(e[i - 1] ?? v, e[i - 2] ?? v) - 1));
  const meanOn = onset.reduce((a, b) => a + b, 0) / Math.max(1, onset.length) || 1;
  const introEnd = Math.max(0, e.findIndex((v) => v > med - 10));
  const win = Math.round(total / HOP);
  const last = Math.max(0, e.length - win); // 곡이 영상보다 짧으면 0(반복 재생)
  const cuts = cutTimes.filter((t) => t > 0.3 && t < total - 0.3).map((t) => Math.round(t / HOP));
  let best = { k: Math.min(introEnd, last), score: -Infinity, hits: 0, section: false };
  for (let k = 0; k <= last; k++) {
    const head = e.slice(k, k + Math.round(1 / HOP));
    const headLoud = head.reduce((a, b) => a + b, 0) / Math.max(1, head.length);
    if (headLoud < med - 8) continue; // 조용한 인트로에서 시작하지 않기
    let filled = 0;
    for (let i = k; i < Math.min(e.length, k + win); i++) if (e[i]! > med - 12) filled++;
    const coverage = filled / Math.max(1, Math.min(win, e.length - k));
    let align = 0;
    let hits = 0;
    for (const c of cuts) {
      const at = k + c;
      const o = Math.max(onset[at - 1] ?? 0, onset[at] ?? 0, onset[at + 1] ?? 0);
      align += Math.min(3, o / meanOn);
      if (o > meanOn * 2) hits++;
    }
    // 곡의 큰 부분이 막 시작되는 곳(앞 2초보다 뒤 2초가 확 큼 = 후렴·드롭 시작)에서 시작하면 자연스럽다
    // (앞뒤 8초 평균을 비교: 잠깐 줄었다 커지는 곳이 아니라 곡의 흐름이 바뀌는 곳)
    const pre = e.slice(Math.max(0, k - 160), k);
    const preLoud = pre.length ? pre.reduce((a, b) => a + b, 0) / pre.length : -60;
    const post = e.slice(k, k + 160);
    const postLoud = post.reduce((a, b) => a + b, 0) / Math.max(1, post.length);
    const rise = k > 0 ? postLoud - preLoud : 0;
    const section = rise > 6 ? Math.min(2.5, 1 + (rise - 6) / 4) : 0;
    const score = (cuts.length ? align / cuts.length : 0) + coverage * 2 + (headLoud > med - 4 ? 0.4 : 0) + section - (k / Math.max(1, e.length)) * 0.8;
    if (score > best.score) best = { k, score, hits, section: section > 0 };
  }
  const start = Math.round(best.k * HOP * 100) / 100;
  return { start, songSeconds, skippedIntro: Math.round(introEnd * HOP * 10) / 10, beatHits: best.hits, cutCount: cuts.length, section: best.section };
}
