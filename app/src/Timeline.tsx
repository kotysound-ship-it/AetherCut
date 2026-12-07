import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { media, sec, type BrollPick, type Project, type RenderedProps } from "./types";
import { useEngine } from "./engine";
import {
  autoFrom,
  baseOf,
  changeCount,
  fromProps,
  moveBoundary,
  moveClip,
  moveLine,
  removeClip,
  resizeLine,
  same,
  sameBase,
  setFrom,
  setSubtitle,
  splitAt,
  type Edit,
} from "./timelineEdit";

type Props = {
  project: Project & { props: RenderedProps };
  time: number;
  onSeek: (t: number) => void;
  onSelectCut: (index: number) => void;
};

const LABEL_W = 84; // 트랙 이름 칸 폭(px)

/** 파형 데이터는 한 번 받으면 기억해 둔다(줌을 바꿔도 다시 계산하지 않음). */
const peakCache = new Map<string, Promise<number[]>>();
function loadPeaks(dir: string, rel: string) {
  const key = `${dir}/${rel}`;
  if (!peakCache.has(key)) peakCache.set(key, window.aether.audioPeaks(dir, rel).then((r) => r.peaks));
  return peakCache.get(key)!;
}

/**
 * 소리 파형: 0.01초 단위 크기 값을 블록 폭에 맞춰 위아래 대칭 막대로 그린다.
 * 화면 1px 마다 그 구간의 가장 큰 값을 써서 말소리 시작·끝(편집점)이 잘 보이게 한다.
 */
function Wave({ dir, src, width, seconds, color, offset = 0, onPeaks }: { dir: string; src: string; width: number; seconds: number; color: string; offset?: number; onPeaks?: (seconds: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  useEffect(() => {
    let live = true;
    loadPeaks(dir, src)
      .then((p) => {
        if (!live) return;
        setPeaks(p);
        onPeaks?.(p.length / 100);
      })
      .catch(() => live && setPeaks([]));
    return () => {
      live = false;
    };
  }, [dir, src]);
  useEffect(() => {
    const c = ref.current;
    if (!c || !peaks) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.min(16000, Math.max(1, Math.round(width)));
    const h = c.clientHeight || 24;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const g = c.getContext("2d")!;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);
    g.fillStyle = color;
    const mid = h / 2;
    const perPx = (seconds * 100) / w; // 화면 1px 에 들어가는 파형 값 개수
    for (let x = 0; x < w; x++) {
      const a = Math.floor(offset * 100 + x * perPx); // offset: 곡의 몇 초부터 보여 줄지(배경음악)
      const b = Math.max(a + 1, Math.floor((x + 1) * perPx));
      let m = 0;
      for (let i = a; i < b && i < peaks.length; i++) m = Math.max(m, peaks[i]!);
      // 작은 소리도 보이도록 살짝 키워서(0.7제곱) 그린다
      const bar = Math.max(0.6, Math.pow(m, 0.7) * (h - 4) * 0.5);
      g.fillRect(x, mid - bar, 1, bar * 2);
    }
  }, [peaks, width, seconds, color, offset]);
  return <canvas ref={ref} className="wave" style={{ width }} />;
}

type Sel = { kind: "clip" | "line" | "music"; i: number } | null;
type Drag = { kind: "clip" | "edge" | "line" | "lineEnd"; i: number; x0: number; t0: number; base: Edit; moved: boolean };

/**
 * 4-2b 타임라인: 렌더된 컷·자막 시간을 보여 주고, 직접 고칠 수 있다.
 * 고친 내용은 바로 timeline.json 에 저장되고, "렌더해서 반영"을 누르면 완성 영상에 들어간다(engine/src/timeline.ts).
 */
export function Timeline({ project, time, onSeek, onSelectCut }: Props) {
  const engine = useEngine();
  const { dir, props, meta } = project;
  const picks = useMemo(() => project.broll ?? [], [project.broll]);
  const pickOf = useCallback((cut: number) => picks.find((p) => p.cut === cut), [picks]);
  const total = props.totalSeconds;
  const base = useMemo(() => baseOf(props), [props]);
  const rendered = useMemo(() => fromProps(props), [props]);
  const auto = useMemo(() => {
    const a = project.autoProps ? baseOf(project.autoProps) : null;
    return a && base && sameBase(a, base) ? fromProps(project.autoProps!) : null;
  }, [project.autoProps, base]);

  // 처음 상태: 저장해 둔(아직 렌더 안 한) 편집이 같은 바탕이면 그것, 아니면 렌더된 그대로
  const initial = useMemo<Edit>(() => {
    const t = project.timeline;
    return t && base && sameBase(t.base, base) ? { clips: t.clips, lines: t.lines } : rendered;
  }, [project.timeline, base, rendered]);

  // 개선 #23: 배경음악 시작 위치(곡의 몇 초부터). 끌어서 바꾸고 [렌더해서 반영]
  const bgmSong = props.bgm?.song ?? null;
  const bgmStart0 = props.bgm?.start ?? 0;
  const [musicStart, setMusicStart] = useState(bgmStart0);
  const [songLen, setSongLen] = useState(0);
  useEffect(() => setMusicStart(bgmStart0), [bgmStart0]);
  const musicDrag = useRef<{ x0: number; s0: number } | null>(null);
  const musicChanged = Math.abs(musicStart - bgmStart0) > 0.02;
  const clampMusic = useCallback((v: number) => Math.max(0, Math.min(Math.max(0, songLen - 1), Math.round(v * 100) / 100)), [songLen]);

  const [edit, setEdit] = useState<Edit>(initial);
  const [past, setPast] = useState<Edit[]>([]);
  const [future, setFuture] = useState<Edit[]>([]);
  const [sel, setSel] = useState<Sel>(null);
  const [saved, setSaved] = useState<"saved" | "saving" | "error">("saved");
  const editRef = useRef(edit);
  editRef.current = edit;
  const savedJson = useRef(JSON.stringify(initial));

  useEffect(() => {
    setEdit(initial);
    setPast([]);
    setFuture([]);
    setSel(null);
    savedJson.current = JSON.stringify(initial);
    // 나레이션·스토리보드를 새로 만들어 바탕이 바뀐 예전 편집은 지운다(엔진도 적용하지 않음)
    if (project.timeline && base && !sameBase(project.timeline.base, base)) void window.aether.saveTimeline(dir, null);
  }, [initial, dir, project.timeline, base]);

  // 고칠 때마다 잠시 뒤 자동 저장
  const save = useCallback(async () => {
    if (!base) return;
    const e = editRef.current;
    const json = JSON.stringify(e);
    if (json === savedJson.current) return;
    setSaved("saving");
    try {
      await window.aether.saveTimeline(dir, { version: 1, base, clips: e.clips, lines: e.lines });
      savedJson.current = json;
      setSaved("saved");
    } catch {
      setSaved("error");
    }
  }, [dir, base]);
  useEffect(() => {
    if (JSON.stringify(edit) === savedJson.current) return;
    setSaved("saving");
    const t = setTimeout(() => void save(), 400);
    return () => clearTimeout(t);
  }, [edit, save]);

  /** 고치기 전 상태(prev)를 되돌리기 목록에 넣고 next로 바꾼다 */
  const apply = useCallback((next: Edit | null, prev: Edit = editRef.current) => {
    if (!next || same(prev, next)) {
      if (next) setEdit(next);
      return;
    }
    setPast((p) => [...p.slice(-99), prev]);
    setFuture([]);
    setEdit(next);
  }, []);
  const undo = useCallback(() => {
    if (!past.length) return;
    setFuture((f) => [editRef.current, ...f]);
    setEdit(past[past.length - 1]!);
    setPast(past.slice(0, -1));
    setSel(null);
  }, [past]);
  const redo = useCallback(() => {
    if (!future.length) return;
    setPast((p) => [...p, editRef.current]);
    setEdit(future[0]!);
    setFuture(future.slice(1));
    setSel(null);
  }, [future]);

  const split = useCallback(() => {
    const r = splitAt(editRef.current, time, picks);
    if (!r) return;
    apply(r.edit);
    setSel({ kind: "clip", i: r.at });
  }, [time, picks, apply]);
  const remove = useCallback(() => {
    if (sel?.kind !== "clip") return;
    apply(removeClip(editRef.current, sel.i));
    setSel(null);
  }, [sel, apply]);
  const nudge = useCallback(
    (d: -1 | 1) => {
      if (sel?.kind !== "clip") return;
      const to = sel.i + d;
      if (to < 0 || to >= editRef.current.clips.length) return;
      apply(moveClip(editRef.current, sel.i, to));
      setSel({ kind: "clip", i: to });
    },
    [sel, apply],
  );

  const locked = !base || engine.busy;

  // 단축키: S 자르기 · ⌫ 지우기 · ⌘Z 되돌리기 · ⌘⇧Z 다시
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, select, textarea") || locked) return;
      if (e.metaKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (!e.metaKey && e.key.toLowerCase() === "s") split();
      else if (e.key === "Backspace" || e.key === "Delete") remove();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, split, remove, locked]);

  // ── 확대/축소, 스크롤
  const [pps, setPps] = useState(40); // 1초당 픽셀
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const width = Math.ceil(total * pps) + 48;
  useEffect(() => {
    const el = scroller.current;
    if (!el || drag.current) return;
    const x = time * pps;
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 48) el.scrollLeft = Math.max(0, x - 160);
  }, [time, pps]);
  const timeAt = useCallback(
    (clientX: number) => {
      const r = canvas.current!.getBoundingClientRect();
      return Math.min(total, Math.max(0, (clientX - r.left) / pps));
    },
    [total, pps],
  );

  // ── 끌기(조각 순서·경계, 자막 위치·끝)
  const startDrag = (kind: Drag["kind"], i: number) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (locked) return;
    drag.current = { kind, i, x0: e.clientX, t0: timeAt(e.clientX), base: editRef.current, moved: false };
    setSel({ kind: kind === "clip" || kind === "edge" ? "clip" : "line", i });
  };
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      if (!d.moved && Math.abs(e.clientX - d.x0) < 4) return;
      d.moved = true;
      const t = timeAt(e.clientX);
      const cur = editRef.current;
      if (d.kind === "edge") setEdit(moveBoundary(cur, d.i, t, picks));
      else if (d.kind === "clip") {
        // 다른 조각들의 가운데를 지나면 그 자리로 옮긴다
        const to = cur.clips.filter((c, k) => k !== d.i && (c.start + c.end) / 2 < t).length;
        if (to !== d.i) {
          setEdit(moveClip(cur, d.i, to));
          d.i = to;
          setSel({ kind: "clip", i: to });
        }
      } else if (d.kind === "line") setEdit(moveLine(cur, d.i, d.base.lines[d.i]!.start + (t - d.t0), total));
      else setEdit(resizeLine(cur, d.i, t, total, props.lines[d.i]?.voiceSec ?? 0));
    };
    const up = () => {
      const d = drag.current;
      drag.current = null;
      if (!d) return;
      if (d.moved) apply(editRef.current, d.base); // 끌기 한 번 = 되돌리기 한 번
      else if (d.kind === "clip" || d.kind === "edge") {
        const c = editRef.current.clips[d.i]!;
        onSelectCut(c.cut);
        onSeek(c.start + 0.05);
      } else onSeek(editRef.current.lines[d.i]!.start + 0.05);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [timeAt, total, picks, props, apply, onSeek, onSelectCut]);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = musicDrag.current;
      if (!d) return;
      setMusicStart(clampMusic(d.s0 - (e.clientX - d.x0) / pps)); // 오른쪽으로 끌면 곡의 앞부분이 나온다
    };
    const up = () => {
      musicDrag.current = null;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [pps, clampMusic]);
  const renderMusic = async (value: number | "auto") => {
    if (!(await engine.start(["sound", dir, "bgm-start", value === "auto" ? "auto" : value.toFixed(2)], value === "auto" ? "배경음악 자동 맞춤" : `배경음악 ${value.toFixed(2)}초부터`))) return;
    await save();
    void engine.start(["render", dir], "영상 렌더 · 배경음악 위치 반영");
  };

  // 원본에서 쓸 부분(슬라이더): 끄는 동안은 바로 바꾸고, 놓을 때 되돌리기 한 번으로 남긴다
  const sliderBase = useRef<Edit | null>(null);

  const step = pps >= 24 ? 1 : 5;
  const ticks: number[] = [];
  for (let s = 0; s <= total; s += step) ticks.push(s);
  const w = (a: number, b: number, pad = 2) => Math.max(2, (b - a) * pps - pad);
  const pending = changeCount(edit, rendered);
  const selClip = sel?.kind === "clip" ? edit.clips[sel.i] : undefined;
  const selLine = sel?.kind === "line" ? edit.lines[sel.i] : undefined;

  return (
    <div className="tl edit">
      <div className="tl-bar">
        <span className="panel-title">타임라인</span>
        <span className="tl-time">
          <b>{sec(time)}</b> / {sec(total)}
        </span>
        <div className="tl-tools" role="toolbar" aria-label="타임라인 편집">
          <button className="btn sm" disabled={locked} onClick={split} title="재생 위치에서 영상 조각 나누기 (S)">
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d="M8 2v12M5 5L2 8l3 3M11 5l3 3-3 3" />
            </svg>
            자르기
          </button>
          <button className="btn sm" disabled={locked || sel?.kind !== "clip" || edit.clips.length < 2} onClick={remove} title="고른 조각 지우기 — 앞 조각이 이어서 나옵니다 (⌫)">
            지우기
          </button>
          <button className="btn sm icon" disabled={locked || sel?.kind !== "clip" || sel.i === 0} onClick={() => nudge(-1)} title="고른 조각을 앞으로" aria-label="앞으로">
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d="M10 3L5 8l5 5" />
            </svg>
          </button>
          <button className="btn sm icon" disabled={locked || sel?.kind !== "clip" || sel.i >= edit.clips.length - 1} onClick={() => nudge(1)} title="고른 조각을 뒤로" aria-label="뒤로">
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d="M6 3l5 5-5 5" />
            </svg>
          </button>
          <span className="tl-sep" />
          <button className="btn sm icon" disabled={locked || !past.length} onClick={undo} title="되돌리기 (⌘Z)" aria-label="되돌리기">
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d="M5 4L2 7l3 3M2.5 7H10a3.5 3.5 0 010 7H7" />
            </svg>
          </button>
          <button className="btn sm icon" disabled={locked || !future.length} onClick={redo} title="다시 (⌘⇧Z)" aria-label="다시">
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d="M11 4l3 3-3 3M13.5 7H6a3.5 3.5 0 000 7h3" />
            </svg>
          </button>
          <button
            className="btn sm"
            disabled={locked || !auto || same(edit, auto)}
            onClick={() => auto && apply(auto)}
            title={auto ? "직접 고친 것을 모두 빼고 자동 배치로 (되돌리기 가능)" : "한 번 다시 렌더하면 쓸 수 있어요"}
          >
            원래대로
          </button>
        </div>
        <span className="tl-note">
          {!base
            ? "직접 편집하려면 편집 단계에서 한 번 다시 렌더해 주세요"
            : saved === "error"
              ? "저장하지 못했습니다"
              : pending
                ? `고친 곳 ${pending}개 · ${saved === "saving" ? "저장 중…" : "저장됨"} · 미리보기는 렌더 후 바뀝니다`
                : "렌더된 영상과 같습니다"}
        </span>
        {pending && base ? (
          <button
            className="btn sm primary"
            disabled={engine.busy}
            onClick={async () => {
              await save();
              void engine.start(["render", dir], "영상 렌더 · 타임라인 편집 반영");
            }}
          >
            렌더해서 반영
          </button>
        ) : null}
        <label className="zoom">
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M3 8h10" />
          </svg>
          <input type="range" min={14} max={200} value={pps} onChange={(e) => setPps(Number(e.target.value))} aria-label="타임라인 확대" />
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M3 8h10M8 3v10" />
          </svg>
        </label>
      </div>

      <div className="tl-insp">
        {selClip && sel ? (
          <ClipInspector
            n={sel.i + 1}
            clip={selClip}
            pick={pickOf(selClip.cut)}
            locked={locked}
            onBegin={() => (sliderBase.current = editRef.current)}
            onChange={(from) => {
              if (sliderBase.current) setEdit((e) => setFrom(e, sel.i, from));
              else apply(setFrom(editRef.current, sel.i, from));
            }}
            onEnd={() => {
              if (sliderBase.current) apply(editRef.current, sliderBase.current);
              sliderBase.current = null;
            }}
          />
        ) : sel?.kind === "music" && props.bgm ? (
          <div className="insp music-insp">
            <b>배경음악</b>
            <span>
              곡의 <b>{musicStart.toFixed(2)}초</b>부터{songLen ? ` / 전체 ${sec(songLen)}` : ""}
              {!musicChanged ? (props.bgm.auto === false ? " · 직접 정함" : " · 자동(곡이 커지는 부분 · 컷에 박자 맞춤)") : " · 바꿈(렌더 전)"}
            </span>
            <button className="btn sm" disabled={locked} onClick={() => setMusicStart(clampMusic(musicStart - 1))} title="곡을 1초 앞에서 시작">
              −1초
            </button>
            <button className="btn sm" disabled={locked} onClick={() => setMusicStart(clampMusic(musicStart - 0.1))}>
              −0.1
            </button>
            <button className="btn sm" disabled={locked} onClick={() => setMusicStart(clampMusic(musicStart + 0.1))}>
              +0.1
            </button>
            <button className="btn sm" disabled={locked} onClick={() => setMusicStart(clampMusic(musicStart + 1))} title="곡을 1초 뒤에서 시작">
              +1초
            </button>
            <button className="btn sm" disabled={engine.busy} onClick={() => void renderMusic("auto")} title="조용한 인트로를 건너뛰고 컷이 바뀌는 순간에 박자가 오도록 자동으로 맞춰 다시 렌더">
              자동 맞춤
            </button>
            <button className="btn sm primary" disabled={engine.busy || !musicChanged} onClick={() => void renderMusic(musicStart)}>
              이 위치로 렌더
            </button>
          </div>
        ) : selLine && sel ? (
          <LineInspector
            key={`${sel.i}-${selLine.subtitle.join("/")}`}
            n={sel.i + 1}
            line={selLine}
            voiceSec={props.lines[sel.i]?.voiceSec ?? 0}
            locked={locked}
            onChange={(text) => apply(setSubtitle(editRef.current, sel.i, text))}
          />
        ) : (
          <span className="tl-hint">
            영상 조각을 <b>끌어서 순서 바꾸기</b> · 조각 사이 <b>경계를 끌어 길이 조절</b> · <b>S</b> 재생 위치에서 자르기 · 자막을 <b>끌어 옮기기</b>(목소리도 함께) · 자막을 눌러 글 고치기
          </span>
        )}
      </div>

      <div className="tl-grid">
        <div className="tl-labels" style={{ width: LABEL_W }}>
          <div className="tl-ruler-pad" />
          <div className="tl-lb v">영상</div>
          <div className="tl-lb s">자막</div>
          <div className="tl-lb a">목소리</div>
          <div className="tl-lb m">음악</div>
        </div>
        <div className="tl-scroll" ref={scroller}>
          <div
            className="tl-canvas"
            ref={canvas}
            style={{ width }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              setSel(null);
              onSeek(timeAt(e.clientX));
            }}
          >
            <div className="tl-ruler">
              {ticks.map((s) => (
                <span key={s} className={s % 5 === 0 ? "major" : ""} style={{ left: s * pps }}>
                  {s % 5 === 0 ? sec(s).replace(/\.0$/, "") : ""}
                </span>
              ))}
            </div>
            <div className="trk video">
              {edit.clips.map((c, i) => {
                const pick = pickOf(c.cut);
                const from = c.from ?? autoFrom(pick, c.end - c.start);
                return (
                  <div
                    key={`${i}-${c.cut}`}
                    className={`clip ${sel?.kind === "clip" && sel.i === i ? "sel" : ""} ${locked ? "" : "grab"}`}
                    style={{ left: c.start * pps, width: w(c.start, c.end) }}
                    onPointerDown={startDrag("clip", i)}
                    title={`조각 ${i + 1} · 컷 ${c.cut} 영상 · ${(c.end - c.start).toFixed(1)}초`}
                  >
                    {pick ? <video src={`${media(dir, pick.file)}#t=${(from + 0.3).toFixed(2)}`} preload="metadata" muted /> : null}
                    <span className="clip-label">{c.cut}</span>
                  </div>
                );
              })}
              {locked
                ? null
                : edit.clips.slice(0, -1).map((c, i) => (
                    <div key={`e${i}`} className="edge" style={{ left: c.end * pps }} onPointerDown={startDrag("edge", i)} title="끌어서 앞뒤 조각 길이 조절" />
                  ))}
            </div>
            <div className="trk sub">
              {edit.lines.map((l, i) => (
                <div
                  key={i}
                  className={`clip ${sel?.kind === "line" && sel.i === i ? "sel" : ""} ${locked ? "" : "grab"}`}
                  style={{ left: l.start * pps, width: w(l.start, l.end) }}
                  onPointerDown={startDrag("line", i)}
                  title={l.subtitle.join(" ")}
                >
                  <span className="clip-text">{l.subtitle.join(" ")}</span>
                  {locked ? null : <i className="end-grip" onPointerDown={startDrag("lineEnd", i)} title="끌어서 자막이 보이는 시간 조절" />}
                </div>
              ))}
            </div>
            <div className="trk voice">
              {props.lines.some((l) => l.audio) ? (
                props.lines.map((pl, i) => {
                  if (!pl.audio) return null;
                  const l = edit.lines[i]!;
                  const len = pl.voiceSec ?? pl.end - pl.start;
                  return (
                    <div key={i} className="clip" style={{ left: l.start * pps, width: w(0, len) }}>
                      <Wave dir={dir} src={pl.audio} width={w(0, len)} seconds={len} color="#7fe3f0" />
                    </div>
                  );
                })
              ) : (
                <div className="trk-empty">목소리 없음 · 자막 + 배경음악</div>
              )}
            </div>
            <div className="trk music">
              {props.bgm ? (
                <div
                  className={`clip ${sel?.kind === "music" ? "sel" : ""} ${locked || !bgmSong ? "" : "grab"}`}
                  style={{ left: 0, width: total * pps }}
                  title={bgmSong ? "끌어서 곡의 어느 부분을 쓸지 고르기 · 눌러서 자세히" : "한 번 다시 렌더하면 음악 위치를 고칠 수 있어요"}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    setSel({ kind: "music", i: 0 });
                    if (!locked && bgmSong) musicDrag.current = { x0: e.clientX, s0: musicStart };
                  }}
                >
                  {bgmSong ? (
                    <Wave dir={dir} src={bgmSong} width={total * pps} seconds={total} offset={musicStart} color="#e9c77b" onPeaks={setSongLen} />
                  ) : (
                    <Wave dir={dir} src={props.bgm.src} width={total * pps} seconds={total} color="#e9c77b" />
                  )}
                  <span className="clip-tag">
                    {meta.bgm?.title ?? "배경음악"} · {musicStart.toFixed(1)}초부터
                  </span>
                </div>
              ) : (
                <div className="trk-empty">배경음악 없음</div>
              )}
            </div>
            <div className="playhead" style={{ left: time * pps }} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** 고른 영상 조각: 원본에서 어느 부분을 쓸지(시작 위치) 조절 */
function ClipInspector(p: {
  n: number;
  clip: Edit["clips"][number];
  pick: BrollPick | undefined;
  locked: boolean;
  onBegin: () => void;
  onChange: (from: number) => void;
  onEnd: () => void;
}) {
  const len = p.clip.end - p.clip.start;
  const from = p.clip.from ?? autoFrom(p.pick, len);
  const max = p.pick ? Math.max(0, p.pick.duration - len - 0.5) : 0;
  return (
    <div className="insp">
      <b>조각 {p.n}</b>
      <span>
        컷 {p.clip.cut} 영상{p.pick?.provider === "mine" ? " (내 촬영본)" : ""} · {len.toFixed(1)}초
      </span>
      {p.pick && max > 0.05 ? (
        <label className="insp-range">
          원본에서 쓸 부분
          <input
            type="range"
            min={0}
            max={max}
            step={0.05}
            value={Math.min(from, max)}
            disabled={p.locked}
            onPointerDown={p.onBegin}
            onPointerUp={p.onEnd}
            onChange={(e) => p.onChange(Number(e.target.value))}
          />
          <em>
            {from.toFixed(1)}초부터 · 원본 {p.pick.duration.toFixed(1)}초
          </em>
        </label>
      ) : (
        <span className="insp-dim">{p.pick ? "원본이 짧아 쓸 부분을 바꿀 수 없어요" : "영상 없음"}</span>
      )}
    </div>
  );
}

/** 고른 자막: 글 고치기. " / " 로 줄을 나눈다 */
function LineInspector(p: { n: number; line: Edit["lines"][number]; voiceSec: number; locked: boolean; onChange: (text: string) => void }) {
  const [text, setText] = useState(p.line.subtitle.join(" / "));
  const commit = () => {
    const next = text
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean)
      .join("\n");
    if (next && next !== p.line.subtitle.join("\n")) p.onChange(next);
  };
  return (
    <div className="insp">
      <b>자막 {p.n}</b>
      <span>
        {p.line.start.toFixed(1)}–{p.line.end.toFixed(1)}초{p.voiceSec ? ` · 목소리 ${p.voiceSec.toFixed(1)}초` : ""}
      </span>
      <input
        className="insp-text"
        value={text}
        disabled={p.locked}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        placeholder="자막 글"
      />
      <em className="insp-dim">" / " 로 줄 나누기 · Enter로 적용 · 말소리는 바뀌지 않아요</em>
    </div>
  );
}
