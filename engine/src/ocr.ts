import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { nativeTool } from "./native.js";
import type { SttWord } from "./stt.js";

// 2-4 화면 자막 글자 인식: Mac 내장 Vision으로 0.25초마다 화면 글자를 읽고,
// 같은 자리·같은 글이 이어지는 것을 "자막 하나"로 묶는다. Mac 안에서만 처리(인터넷 전송·요금 없음).
const run = promisify(execFile);
const PER_SECOND = 4;

type RawLine = { text: string; conf: number; x: number; y: number; w: number; h: number };
type RawOut = { interval: number; width: number; height: number; frames: { t: number; lines: RawLine[] }[] };

export type Caption = {
  start: number;
  end: number;
  text: string; // 줄바꿈은 \n
  lines: number;
  x: number; // 글자 덩어리의 왼쪽·위·너비·높이(화면 대비 0~1)
  y: number;
  w: number;
  h: number;
  lineHeight: number; // 한 줄 높이(화면 높이 대비)
  position: "위" | "가운데" | "아래";
  kind: "말 자막" | "문구" | null; // 말 자막 = 그때 말하는 내용, 문구 = 제목·강조 문구 등(말이 없으면 null)
};

export type CaptionStats = {
  count: number;
  perMinute: number;
  averageSeconds: number;
  medianSeconds: number;
  averageLines: number;
  averageCharsPerLine: number;
  maxCharsPerLine: number;
  coverage: number; // 영상 중 글자가 떠 있는 비율
  mainPosition: "위" | "가운데" | "아래";
  mainCenterY: number; // 말 자막(없으면 전체)의 가운데 높이: 화면 위에서부터 비율
  lineHeight: number; // 말 자막 한 줄 높이 가운데값(화면 높이 대비)
  speechCaptions: number;
  phrases: number;
  offset: number | null; // 말 자막이 말보다 몇 초 먼저(-)/늦게(+) 뜨는지 가운데값
};

export type Captions = { interval: number; items: Caption[]; stats: CaptionStats | null } | { unsupported: string };

const round = (x: number, d = 100) => Math.round(x * d) / d;
const norm = (s: string) => s.toLowerCase().replace(/[^가-힣a-z0-9]/g, "");

/** 두 글의 비슷한 정도(0~1): 두 글자씩 묶어 겹치는 비율. */
export function similarity(a: string, b: string): number {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return x.includes(y) || y.includes(x) ? 0.8 : 0;
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const gx = grams(x);
  const gy = grams(y);
  let both = 0;
  for (const [g, n] of gx) both += Math.min(n, gy.get(g) ?? 0);
  return (2 * both) / (x.length - 1 + (y.length - 1));
}

/** 잡티(작은 글씨·배경 간판·확신 낮은 것)를 거른다. */
function keep(l: RawLine) {
  const letters = l.text.replace(/[^가-힣A-Za-z]/g, "").length;
  return l.h >= 0.018 && l.conf >= 0.4 && norm(l.text).length >= 2 && letters >= 1;
}

type Block = { text: string; lines: number; x: number; y: number; w: number; h: number; lineHeight: number; conf: number };

/** 한 화면의 줄들을 위아래로 붙어 있는 것끼리 한 덩어리로. */
function blocks(lines: RawLine[]): Block[] {
  const ls = lines.filter(keep).sort((a, b) => a.y - b.y);
  const groups: RawLine[][] = [];
  for (const l of ls) {
    const g = groups[groups.length - 1];
    const p = g?.[g.length - 1];
    const overlapX = p && Math.min(p.x + p.w, l.x + l.w) - Math.max(p.x, l.x) > 0;
    // 글자 크기가 비슷하고(1.5배 안) 바로 아래에 붙어 있을 때만 같은 덩어리(배경 간판 글씨가 자막에 붙지 않게)
    const sameSize = p && Math.max(p.h, l.h) / Math.min(p.h, l.h) <= 1.5;
    if (g && p && overlapX && sameSize && l.y - (p.y + p.h) < Math.max(p.h, l.h) * 0.8) g.push(l);
    else groups.push([l]);
  }
  return groups.map((g) => {
    const x = Math.min(...g.map((l) => l.x));
    const y = Math.min(...g.map((l) => l.y));
    return {
      text: g.map((l) => l.text.trim()).join("\n"),
      lines: g.length,
      x,
      y,
      w: Math.max(...g.map((l) => l.x + l.w)) - x,
      h: Math.max(...g.map((l) => l.y + l.h)) - y,
      lineHeight: g.reduce((a, l) => a + l.h, 0) / g.length,
      conf: g.reduce((a, l) => a + l.conf, 0) / g.length,
    };
  });
}

type Open = { start: number; last: number; variants: Map<string, { n: number; conf: number; b: Block }>; cy: number };

/** 0.25초마다 읽은 글을 자막 단위로 묶는다: 같은 자리(가운데 높이 8% 안) + 비슷한 글(60% 이상)이면 같은 자막. */
export function groupCaptions(raw: RawOut): Omit<Caption, "kind">[] {
  const step = raw.interval;
  const open: Open[] = [];
  const done: Open[] = [];
  for (const f of raw.frames) {
    const used = new Set<Open>();
    for (const b of blocks(f.lines)) {
      const cy = b.y + b.h / 2;
      let best: Open | null = null;
      let bestSim = 0.6;
      for (const o of open) {
        if (used.has(o) || Math.abs(o.cy - cy) > 0.08) continue;
        const top = [...o.variants.values()].sort((a, c) => c.n - a.n)[0]!;
        const s = similarity(top.b.text, b.text);
        if (s >= bestSim) {
          best = o;
          bestSim = s;
        }
      }
      if (!best) {
        best = { start: f.t, last: f.t, variants: new Map(), cy };
        open.push(best);
      }
      used.add(best);
      best.last = f.t;
      const key = norm(b.text);
      const v = best.variants.get(key);
      if (v) {
        v.n++;
        if (b.conf > v.conf) v.b = b;
      } else best.variants.set(key, { n: 1, conf: b.conf, b });
    }
    // 한 번(0.25초) 못 읽은 것은 깜빡임으로 보고 봐준다. 두 번 연속 없으면 끝난 자막.
    for (let i = open.length - 1; i >= 0; i--) {
      if (f.t - open[i]!.last > step * 1.5) done.push(...open.splice(i, 1));
    }
  }
  done.push(...open);
  return done
    .map((o) => {
      const top = [...o.variants.values()].sort((a, c) => c.n - a.n || c.conf - a.conf)[0]!;
      const seen = [...o.variants.values()].reduce((a, v) => a + v.n, 0);
      return { o, b: top.b, seen, conf: top.conf };
    })
    .filter(({ seen, conf }) => seen >= 2 || conf >= 0.8)
    .map(({ o, b }) => {
      const cy = b.y + b.h / 2;
      return {
        start: round(o.start),
        end: round(o.last + step),
        text: b.text,
        lines: b.lines,
        x: round(b.x, 1000),
        y: round(b.y, 1000),
        w: round(b.w, 1000),
        h: round(b.h, 1000),
        lineHeight: round(b.lineHeight, 1000),
        position: (cy < 1 / 3 ? "위" : cy < 2 / 3 ? "가운데" : "아래") as Caption["position"],
      };
    })
    .sort((a, b) => a.start - b.start || a.y - b.y)
    // 0.5초 이하로 잠깐 잡힌 조각이 가까운 시간의 다른 자막 안에 이미 들어 있으면 버린다(깜빡임으로 쪼개진 것).
    .filter((c, _, all) => {
      if (c.end - c.start > 0.5) return true;
      return !all.some(
        (o) => o !== c && o.end - o.start > c.end - c.start && o.start <= c.end + 0.5 && o.end >= c.start - 0.5 && norm(o.text).includes(norm(c.text)),
      );
    });
}

/** 자막마다 그 시간에 말한 내용과 비교해 "말 자막"인지 "문구"인지 나눈다. */
export function classify(items: Omit<Caption, "kind">[], words: SttWord[] | null): Caption[] {
  return items.map((c) => {
    if (!words || words.length < 3) return { ...c, kind: null };
    const near = words.filter((w) => w.end > c.start - 0.6 && w.start < c.end + 0.6);
    const spoken = near.map((w) => w.text).join("");
    const cap = norm(c.text);
    // 자막 글자 중 말한 내용에 들어 있는 두 글자 묶음 비율
    let hit = 0;
    for (let i = 0; i < cap.length - 1; i++) if (norm(spoken).includes(cap.slice(i, i + 2))) hit++;
    const ratio = cap.length > 1 ? hit / (cap.length - 1) : 0;
    return { ...c, kind: ratio >= 0.5 ? "말 자막" : "문구" };
  });
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
}

export function captionStats(items: Caption[], duration: number, words: SttWord[] | null): CaptionStats | null {
  if (!items.length) return null;
  const lens = items.map((c) => c.end - c.start);
  const rows = items.flatMap((c) => c.text.split("\n").map((l) => l.replace(/\s/g, "").length));
  // 글자가 떠 있는 시간(겹치는 자막은 한 번만)
  const spans = items.map((c) => [c.start, Math.min(c.end, duration)] as const).sort((a, b) => a[0] - b[0]);
  let covered = 0;
  let cs = -1;
  let ce = -1;
  for (const [s, e] of spans) {
    if (s > ce) {
      covered += ce - cs;
      cs = s;
      ce = e;
    } else ce = Math.max(ce, e);
  }
  covered += ce - cs;
  const speech = items.filter((c) => c.kind === "말 자막");
  const main = speech.length ? speech : items;
  const weight = (p: Caption["position"]) => main.filter((c) => c.position === p).reduce((a, c) => a + c.end - c.start, 0);
  const mainPosition = (["아래", "가운데", "위"] as const).reduce((best, p) => (weight(p) > weight(best) ? p : best), "아래" as Caption["position"]);
  // 말 자막이 뜨는 시각 - 그 자막의 첫 단어를 말한 시각
  const offsets: number[] = [];
  if (words) {
    for (const c of speech) {
      const first = norm(c.text.split(/\s+/)[0] ?? "").slice(0, 2);
      if (first.length < 2) continue;
      const cands = words.filter((x) => x.end > c.start - 1.5 && x.start < c.end && norm(x.text).startsWith(first));
      const w = cands.sort((a, b) => Math.abs(a.start - c.start) - Math.abs(b.start - c.start))[0];
      if (w) offsets.push(c.start - w.start);
    }
  }
  return {
    count: items.length,
    perMinute: round((items.length / duration) * 60, 10),
    averageSeconds: round(lens.reduce((a, b) => a + b, 0) / lens.length),
    medianSeconds: round(median(lens)),
    averageLines: round(items.reduce((a, c) => a + c.lines, 0) / items.length, 10),
    averageCharsPerLine: round(rows.reduce((a, b) => a + b, 0) / rows.length, 10),
    maxCharsPerLine: Math.max(...rows),
    coverage: round(Math.min(1, covered / duration)),
    mainPosition,
    mainCenterY: round(median(main.map((c) => c.y + c.h / 2))),
    lineHeight: round(median(main.map((c) => c.lineHeight)), 1000),
    speechCaptions: speech.length,
    phrases: items.filter((c) => c.kind === "문구").length,
    offset: offsets.length >= 3 ? round(median(offsets)) : null,
  };
}

export async function readCaptions(video: string, duration: number, words: SttWord[] | null): Promise<Captions> {
  const bin = await nativeTool("ocr", "화면 글자 인식");
  let raw: RawOut;
  try {
    const { stdout } = await run(bin, [video, String(PER_SECOND)], { maxBuffer: 256 * 1024 * 1024 });
    raw = JSON.parse(stdout) as RawOut;
  } catch (e) {
    const err = e as { code?: number; stderr?: string };
    if (err.code === 6) return { unsupported: "이 영상 형식은 화면 글자 읽기를 지원하지 않습니다(mp4·mov는 됩니다)." };
    throw new Error(`화면 글자 인식에 실패했습니다: ${String(err.stderr ?? e).slice(0, 400)}`);
  }
  const items = classify(groupCaptions(raw), words);
  return { interval: raw.interval, items, stats: captionStats(items, duration, words) };
}
