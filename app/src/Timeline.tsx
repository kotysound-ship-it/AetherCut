import { useEffect, useRef, useState } from "react";
import { media, sec, type Project, type RenderedProps } from "./types";

type Props = {
  dir: string;
  props: RenderedProps;
  meta: Project["meta"];
  time: number;
  onSeek: (t: number) => void;
  selectedCut: number | null;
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
function Wave({ dir, src, width, seconds, color }: { dir: string; src: string; width: number; seconds: number; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  useEffect(() => {
    let live = true;
    loadPeaks(dir, src)
      .then((p) => live && setPeaks(p))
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
      const a = Math.floor(x * perPx);
      const b = Math.max(a + 1, Math.floor((x + 1) * perPx));
      let m = 0;
      for (let i = a; i < b && i < peaks.length; i++) m = Math.max(m, peaks[i]!);
      // 작은 소리도 보이도록 살짝 키워서(0.7제곱) 그린다
      const bar = Math.max(0.6, Math.pow(m, 0.7) * (h - 4) * 0.5);
      g.fillRect(x, mid - bar, 1, bar * 2);
    }
  }, [peaks, width, seconds, color]);
  return <canvas ref={ref} className="wave" style={{ width }} />;
}

/** 4-1: 보기 전용 타임라인. 실제로 렌더된 컷·자막 시간(final.props.json)을 그대로 그린다. 직접 편집은 4-2b. */
export function Timeline({ dir, props, meta, time, onSeek, selectedCut, onSelectCut }: Props) {
  const [pps, setPps] = useState(40); // 1초당 픽셀(확대/축소)
  const scroller = useRef<HTMLDivElement>(null);
  const total = props.totalSeconds;
  const width = Math.ceil(total * pps) + 48;

  // 재생 위치가 화면 밖으로 나가면 따라가기
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const x = time * pps;
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 48) el.scrollLeft = Math.max(0, x - 160);
  }, [time, pps]);

  const toTime = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.min(total, Math.max(0, (e.clientX - r.left) / pps));
  };

  const step = pps >= 60 ? 1 : pps >= 24 ? 1 : 5;
  const ticks: number[] = [];
  for (let s = 0; s <= total; s += step) ticks.push(s);
  const voiced = props.lines.filter((l) => l.audio);
  const w = (a: number, b: number, pad = 2) => Math.max(2, (b - a) * pps - pad);

  return (
    <div className="tl">
      <div className="tl-bar">
        <span className="panel-title">타임라인</span>
        <span className="tl-time">
          <b>{sec(time)}</b> / {sec(total)}
        </span>
        <span className="tl-note">보기 전용 · 직접 편집은 4-2b에서</span>
        <label className="zoom">
          <svg viewBox="0 0 16 16" aria-hidden><path d="M3 8h10" /></svg>
          <input type="range" min={14} max={160} value={pps} onChange={(e) => setPps(Number(e.target.value))} aria-label="타임라인 확대" />
          <svg viewBox="0 0 16 16" aria-hidden><path d="M3 8h10M8 3v10" /></svg>
        </label>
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
          <div className="tl-canvas" style={{ width }} onClick={(e) => onSeek(toTime(e))}>
            <div className="tl-ruler">
              {ticks.map((s) => (
                <span key={s} className={s % 5 === 0 ? "major" : ""} style={{ left: s * pps }}>
                  {s % 5 === 0 ? sec(s).replace(/\.0$/, "") : ""}
                </span>
              ))}
            </div>
            <div className="trk video">
              {props.cuts.map((c, i) => {
                const next = props.cuts[i + 1];
                const merged = Boolean(next && next.index - c.index > 1);
                const label = merged ? `${c.index}–${next!.index - 1}` : String(c.index);
                return (
                  <button
                    key={c.index}
                    className={`clip ${selectedCut === c.index ? "sel" : ""} ${merged ? "merged" : ""}`}
                    style={{ left: c.start * pps, width: w(c.start, c.end) }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectCut(c.index);
                    }}
                    title={merged ? `컷 ${label}: 빈 컷을 앞 컷 영상이 이어받음` : `컷 ${c.index}`}
                  >
                    {c.src ? <video src={`${media(dir, c.src)}#t=0.4`} preload="metadata" muted /> : null}
                    <span className="clip-label">{label}</span>
                  </button>
                );
              })}
            </div>
            <div className="trk sub">
              {props.lines.map((l, i) => (
                <div key={i} className="clip" style={{ left: l.start * pps, width: w(l.start, l.end) }} title={l.subtitle.join(" ")}>
                  <span className="clip-text">{l.subtitle.join(" ")}</span>
                </div>
              ))}
            </div>
            <div className="trk voice">
              {voiced.length ? (
                voiced.map((l, i) => (
                  <div key={i} className="clip" style={{ left: l.start * pps, width: w(l.start, l.end) }}>
                    <Wave dir={dir} src={l.audio!} width={w(l.start, l.end)} seconds={l.end - l.start} color="#7fe3f0" />
                  </div>
                ))
              ) : (
                <div className="trk-empty">목소리 없음 · 자막 + 배경음악</div>
              )}
            </div>
            <div className="trk music">
              {props.bgm ? (
                <div className="clip" style={{ left: 0, width: total * pps }}>
                  <Wave dir={dir} src={props.bgm.src} width={total * pps} seconds={total} color="#e9c77b" />
                  <span className="clip-tag">{meta.bgm?.title ?? "배경음악"}</span>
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
