// 4-2b 타임라인 직접 편집 — 계산만 하는 함수들(화면과 분리). 엔진 쪽 규칙은 engine/src/timeline.ts.
import type { BrollPick, RenderedProps, TimelineEdit, TlClip, TlLine } from "./types";

export type Edit = { clips: TlClip[]; lines: TlLine[] };

export const MIN_CLIP = 0.3; // 영상 조각 최소 길이(초)
const r2 = (n: number) => Math.round(n * 100) / 100;

export function baseOf(p: RenderedProps): TimelineEdit["base"] | null {
  if (p.lines.some((l) => l.voiceSec === undefined)) return null; // 4-2b 전에 렌더한 영상
  return { lines: p.lines.length, total: r2(p.totalSeconds), voice: p.lines.map((l) => r2(l.voiceSec ?? 0)) };
}

export function sameBase(a: TimelineEdit["base"], b: TimelineEdit["base"]) {
  if (a.lines !== b.lines || Math.abs(a.total - b.total) > 0.05) return false;
  return a.voice.every((v, i) => Math.abs(v - (b.voice[i] ?? 0)) <= 0.05);
}

export function fromProps(p: RenderedProps): Edit {
  return {
    clips: p.cuts.map((c) => ({ cut: c.cut ?? c.index, start: c.start, end: c.end, ...(c.from !== undefined ? { from: c.from } : {}) })),
    lines: p.lines.map((l) => ({ start: l.start, end: l.end, subtitle: [...l.subtitle] })),
  };
}

export const same = (a: Edit, b: Edit) => JSON.stringify(a) === JSON.stringify(b);

/** 엔진(prep.ts)이 시작 위치를 정하지 않은 조각에 쓰는 기본 위치와 같은 계산 */
export function autoFrom(pick: BrollPick | undefined, len: number): number {
  if (!pick) return 0;
  const need = len + 0.5;
  if (need > pick.duration) return 0;
  return r2(pick.from !== undefined ? Math.max(0, Math.min(pick.from, pick.duration - need)) : Math.max(0, (pick.duration - need) / 2));
}

/** 조각 길이는 그대로, 시작 시간을 앞에서부터 다시 이어 붙인다 */
function restack(clips: TlClip[]): TlClip[] {
  let t = 0;
  return clips.map((c) => {
    const len = c.end - c.start;
    const out = { ...c, start: r2(t), end: r2(t + len) };
    t += len;
    return out;
  });
}

/** 재생 위치 t에서 조각을 둘로 나눈다(뒤 조각은 원본에서 이어지는 장면) */
export function splitAt(e: Edit, t: number, picks: BrollPick[]): { edit: Edit; at: number } | null {
  const i = e.clips.findIndex((c) => t > c.start + MIN_CLIP && t < c.end - MIN_CLIP);
  if (i < 0) return null;
  const c = e.clips[i]!;
  const from = c.from ?? autoFrom(picks.find((p) => p.cut === c.cut), c.end - c.start);
  const a = { ...c, end: r2(t), from };
  const b = { ...c, start: r2(t), from: r2(from + (t - c.start)) };
  const clips = [...e.clips];
  clips.splice(i, 1, a, b);
  return { edit: { ...e, clips }, at: i + 1 };
}

/** 조각 지우기: 앞 조각이 그 시간까지 늘어난다(첫 조각이면 뒤 조각이 당겨짐) */
export function removeClip(e: Edit, i: number): Edit | null {
  if (e.clips.length < 2) return null;
  const clips = e.clips.map((c) => ({ ...c }));
  const gone = clips[i]!;
  if (i > 0) clips[i - 1]!.end = gone.end;
  else clips[1]!.start = gone.start;
  clips.splice(i, 1);
  return { ...e, clips };
}

/** 조각 순서 바꾸기(i번째를 to 자리로). 각 조각 길이는 그대로 */
export function moveClip(e: Edit, i: number, to: number): Edit {
  const clips = [...e.clips];
  const [c] = clips.splice(i, 1);
  clips.splice(Math.max(0, Math.min(to, clips.length)), 0, c!);
  return { ...e, clips: restack(clips) };
}

/**
 * i번째 조각과 다음 조각 사이 경계를 t로 옮긴다(전체 길이는 그대로).
 * 뒤 조각은 앞부분이 잘리거나 늘어나도록 원본 시작 위치도 같이 움직인다.
 */
export function moveBoundary(e: Edit, i: number, t: number, picks: BrollPick[]): Edit {
  const a = e.clips[i]!;
  const b = e.clips[i + 1];
  if (!b) return e;
  const at = r2(Math.max(a.start + MIN_CLIP, Math.min(b.end - MIN_CLIP, t)));
  const bFrom = b.from ?? autoFrom(picks.find((p) => p.cut === b.cut), b.end - b.start);
  const clips = [...e.clips];
  clips[i] = { ...a, end: at };
  clips[i + 1] = { ...b, start: at, from: r2(Math.max(0, bFrom + (at - b.start))) };
  return { ...e, clips };
}

export function setFrom(e: Edit, i: number, from: number): Edit {
  const clips = [...e.clips];
  clips[i] = { ...clips[i]!, from: r2(Math.max(0, from)) };
  return { ...e, clips };
}

/** 자막(+목소리)을 통째로 옮기기: 앞뒤 자막과 겹치지 않게 */
export function moveLine(e: Edit, i: number, start: number, total: number): Edit {
  const l = e.lines[i]!;
  const len = l.end - l.start;
  const lo = i > 0 ? e.lines[i - 1]!.end : 0;
  const hi = i < e.lines.length - 1 ? e.lines[i + 1]!.start : total;
  const s = r2(Math.max(lo, Math.min(hi - len, start)));
  const lines = [...e.lines];
  lines[i] = { ...l, start: s, end: r2(s + len) };
  return { ...e, lines };
}

/** 자막 끝 시각 바꾸기: 목소리보다 짧게는 못 줄이고, 다음 자막을 넘지 못한다 */
export function resizeLine(e: Edit, i: number, end: number, total: number, voiceSec: number): Edit {
  const l = e.lines[i]!;
  const hi = i < e.lines.length - 1 ? e.lines[i + 1]!.start : total;
  const en = r2(Math.max(l.start + Math.max(0.5, voiceSec), Math.min(hi, end)));
  const lines = [...e.lines];
  lines[i] = { ...l, end: en };
  return { ...e, lines };
}

export function setSubtitle(e: Edit, i: number, text: string): Edit {
  const lines = [...e.lines];
  lines[i] = { ...lines[i]!, subtitle: text.split("\n") };
  return { ...e, lines };
}

/** 렌더된 영상과 달라진 곳 수(안내용) */
export function changeCount(e: Edit, rendered: Edit): number {
  let n = Math.abs(e.clips.length - rendered.clips.length);
  e.clips.forEach((c, i) => {
    const o = rendered.clips[i];
    if (!o || o.cut !== c.cut || Math.abs(o.start - c.start) > 0.005 || Math.abs(o.end - c.end) > 0.005 || (c.from !== undefined && o.from !== undefined && Math.abs(c.from - o.from) > 0.005)) n++;
  });
  e.lines.forEach((l, i) => {
    const o = rendered.lines[i]!;
    if (Math.abs(o.start - l.start) > 0.005 || Math.abs(o.end - l.end) > 0.005 || o.subtitle.join("\n") !== l.subtitle.join("\n")) n++;
  });
  return n;
}
