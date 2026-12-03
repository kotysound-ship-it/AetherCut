import fs from "node:fs";
import path from "node:path";
import type { ShortProps } from "../remotion/Short.js";

/**
 * 4-2b 타임라인 직접 편집: 앱에서 고친 컷·자막을 timeline.json 에 저장하고, 렌더할 때 덮어쓴다.
 *
 * - clips: 영상 줄. 순서대로 빈틈 없이 이어진다(start/end 초). cut = 어느 컷의 영상(broll.json)을 쓰는지,
 *   from = 원본 영상에서 몇 초부터 쓰는지(자르기·나누기로 바뀜). 없으면 엔진 기본(가운데 구간).
 * - lines: 자막 줄(문장 수는 그대로). 목소리는 자막 시작에 맞춰 함께 움직인다. subtitle = 화면 자막 줄들.
 * - base: 편집을 시작할 때의 영상 바탕(문장 수·전체 길이·문장별 목소리 길이). 나레이션이나 스토리보드를
 *   새로 만들어 바탕이 바뀌면 편집 내용을 적용하지 않고 알려 준다(엉뚱한 곳에 자막이 붙지 않게).
 */
export type TimelineClip = { cut: number; start: number; end: number; from?: number };
export type TimelineLine = { start: number; end: number; subtitle: string[] };
export type TimelineEdit = {
  version: 1;
  savedAt: string;
  base: { lines: number; total: number; voice: number[] };
  clips: TimelineClip[];
  lines: TimelineLine[];
};

export const TIMELINE_FILE = "timeline.json";

/** 렌더하기 전 설계도(문장 시간)에서 바탕 값을 뽑는다. 앱도 같은 규칙(final.props.json)으로 만든다. */
export function baseOf(props: Pick<ShortProps, "lines" | "totalSeconds">) {
  return {
    lines: props.lines.length,
    total: Math.round(props.totalSeconds * 100) / 100,
    voice: props.lines.map((l) => Math.round((l.voiceSec ?? 0) * 100) / 100),
  };
}

export function readTimeline(projectDir: string): TimelineEdit | null {
  const f = path.join(projectDir, TIMELINE_FILE);
  if (!fs.existsSync(f)) return null;
  try {
    return JSON.parse(fs.readFileSync(f, "utf8")) as TimelineEdit;
  } catch {
    console.log("   ⚠️ 직접 편집 파일(timeline.json)을 읽지 못해 적용하지 않았습니다.");
    return null;
  }
}

/** 바탕이 같은지: 문장 수·전체 길이·문장별 목소리 길이가 0.05초 안으로 같으면 같은 영상으로 본다. */
export function sameBase(a: TimelineEdit["base"], b: TimelineEdit["base"]): boolean {
  if (a.lines !== b.lines || Math.abs(a.total - b.total) > 0.05) return false;
  return a.voice.every((v, i) => Math.abs(v - (b.voice[i] ?? 0)) <= 0.05);
}

/** 형식 검사. 문제가 있으면 이유(한국어), 없으면 null */
export function checkTimeline(t: TimelineEdit, total: number, cutIds: Set<number>): string | null {
  if (t.version !== 1 || !Array.isArray(t.clips) || !Array.isArray(t.lines)) return "형식이 맞지 않습니다";
  if (!t.clips.length) return "영상 조각이 하나도 없습니다";
  let at = 0;
  for (const c of t.clips) {
    if (!cutIds.has(c.cut)) return `컷 ${c.cut}의 영상이 이제 없습니다`;
    if (Math.abs(c.start - at) > 0.02 || c.end - c.start < 0.2) return "영상 조각 시간이 어긋났습니다";
    at = c.end;
  }
  if (Math.abs(at - total) > 0.05) return "영상 조각 길이 합이 전체 길이와 다릅니다";
  for (const l of t.lines) if (!(l.end > l.start) || l.start < -0.01 || l.end > total + 0.05 || !Array.isArray(l.subtitle)) return "자막 시간이 어긋났습니다";
  return null;
}

/**
 * 설계도에 직접 편집을 덮어쓴다. 적용했으면 true.
 * 컷 번호(index)는 조각마다 새로 1부터 매기고, 원래 컷의 전환·큰 글씨는 그대로 가져간다.
 */
export function applyTimeline(projectDir: string, props: ShortProps, cutIds: Set<number>): boolean {
  const t = readTimeline(projectDir);
  if (!t) return false;
  if (!sameBase(t.base, baseOf(props))) {
    console.log("   ⚠️ 목소리나 스토리보드가 새로 만들어져, 예전에 타임라인에서 직접 고친 내용은 적용하지 않았습니다. 앱 타임라인에서 다시 고쳐 주세요.");
    return false;
  }
  const bad = checkTimeline(t, props.totalSeconds, cutIds);
  if (bad) {
    console.log(`   ⚠️ 타임라인 직접 편집을 적용하지 못했습니다: ${bad}`);
    return false;
  }
  const orig = new Map(props.cuts.map((c) => [c.index, c]));
  props.cuts = t.clips.map((c, i) => ({
    index: i + 1,
    cut: c.cut,
    start: c.start,
    end: c.end,
    ...(c.from !== undefined ? { from: c.from } : {}),
    src: null,
    transition: orig.get(c.cut)?.transition ?? "cut",
    overlay: i > 0 && t.clips[i - 1]!.cut === c.cut ? "" : (orig.get(c.cut)?.overlay ?? ""),
  }));
  t.lines.forEach((l, i) => {
    const p = props.lines[i];
    if (p) Object.assign(p, { start: l.start, end: l.end, subtitle: l.subtitle.filter((s) => s.trim()) });
  });
  console.log(`   ✂️ 타임라인 직접 편집 적용: 영상 조각 ${props.cuts.length}개, 자막 ${t.lines.length}줄`);
  return true;
}
