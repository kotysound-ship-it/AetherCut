import React from "react";
import {
  AbsoluteFill,
  Audio,
  interpolate,
  OffthreadVideo,
  Sequence,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { FONT, PRESETS, type Style } from "./styles";
export { PRESETS, type Style };

// 완성 영상 레이아웃. 세부 값은 나중에 앱(§10)과 템플릿(§12)에서 사용자가 조절한다.
export type ShortCut = {
  index: number;
  start: number;
  end: number;
  src: string | null; // 프로젝트 폴더 기준 경로(없으면 검은 화면)
  transition: string;
  overlay: string;
  sound?: number; // 촬영본 원본 소리 크기(0~1). 없으면 소리 끔
  cut?: number; // 어느 컷의 영상(broll.json)인지. 없으면 index 와 같음(4-2b 나누기·순서 바꾸기 뒤에는 다름)
  from?: number; // 원본 영상에서 실제로 쓴 시작 위치(초) — 앱 타임라인 편집용 기록
  bubble?: Bubble; // 개선 #13: 3D 영상 말풍선에 얹는 글자
};
/** 말풍선 글자. track 의 t 는 원본 영상 기준 초, x·y·w·h 는 화면 비율(0~1). srcFrom/srcDur 로 이 조각의 시간을 원본 시간으로 바꾼다 */
export type Bubble = { lines: string[]; track: { t: number; x: number; y: number; w: number; h: number; v: boolean }[]; srcFrom: number; srcDur: number };
/** 말하는 구간 [시작, 끝](초). 이 구간에서는 촬영본 원본 소리를 duckTo 만큼 줄이고, 말 없는 틈에는 원래 크기로 키운다. */
export type Speech = { spans: [number, number][]; duckTo: number };

/** t초의 원본 소리 배율: 말하는 중이면 duckTo, 말 앞뒤 0.25초에 걸쳐 부드럽게 오르내림 */
export function duckGain(t: number, speech: Speech | null | undefined): number {
  if (!speech) return 1;
  const RAMP = 0.25;
  let g = 1;
  for (const [s, e] of speech.spans) {
    const d = Math.max(s - t, t - e, 0);
    g = Math.min(g, speech.duckTo + (1 - speech.duckTo) * Math.min(1, d / RAMP));
  }
  return g;
}
export type ShortLine = {
  start: number;
  end: number; // 자막이 사라지는 시각(다음 문장 시작 직전)
  audio: string | null; // null = 목소리 없음(자막만)
  subtitle: string[]; // 줄바꿈된 자막
  highlight: string;
  voiceSec?: number; // 목소리(또는 읽는 시간) 길이. 앱 타임라인이 자막을 이보다 짧게 줄이지 못하게 쓴다
};
export type Title = { main: string; sub: string; tag?: string }; // tag: "Vlog" 같은 영문 장식 글자
export type Bgm = { src: string; volume: number; song?: string; start?: number; auto?: boolean }; // song·start: 원곡과 시작 위치(앱 타임라인 표시용)

export type ShortProps = {
  totalSeconds: number;
  cuts: ShortCut[];
  lines: ShortLine[];
  title: Title | null; // 있으면 첫 문장 동안 자막 대신 큰 제목을 띄운다
  bgm: Bgm | null;
  style: Style;
  speech?: Speech | null;
};

export const shortDefaults: ShortProps = {
  totalSeconds: 5,
  cuts: [],
  lines: [],
  title: null,
  bgm: null,
  style: PRESETS.vlog!,
};

const sec = (s: number, fps: number) => Math.round(s * fps);

/** 글자 외곽선 + 그림자. 외곽선을 글자 뒤에 그려(paint-order) 글자가 가늘어지지 않게 한다. */
const outlined = (stroke: number, shadow: string): React.CSSProperties => ({
  WebkitTextStroke: `${stroke}px #000`,
  paintOrder: "stroke fill",
  textShadow: shadow,
});

/** 이모지에는 외곽선을 그리지 않는다(색이 뭉개짐). */
const EMOJI = /(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*)/u;
const Txt: React.FC<{ text: string }> = ({ text }) => (
  <>
    {text.split(EMOJI).map((part, i) =>
      i % 2 === 1 ? (
        <span key={i} style={{ WebkitTextStroke: 0, textShadow: "none" }}>
          {part}
        </span>
      ) : (
        part
      ),
    )}
  </>
);

const CutView: React.FC<{ cut: ShortCut; frames: number; style: Style; speech?: Speech | null }> = ({ cut, frames, style, speech }) => {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const slow = interpolate(frame, [0, frames], [1, 1 + style.kenBurns], { extrapolateRight: "clamp" });
  let scale = slow;
  let x = 0;
  let opacity = 1;
  if (style.transitions) {
    // 3초가 넘는 컷은 중간에 한 번 당겨서(펀치인) 화면을 바꾼다.
    if (frames > 3 * fps && frame > frames / 2) scale *= 1.12;
    const intro = Math.min(1, frame / 6);
    if (cut.transition === "줌인") scale *= interpolate(intro, [0, 1], [1.25, 1]);
    if (cut.transition === "줌아웃") scale *= interpolate(intro, [0, 1], [0.85, 1]);
    if (cut.transition === "스와이프") x = interpolate(intro, [0, 1], [width, 0]);
    if (cut.transition === "페이드") opacity = intro;
  }
  return (
    <AbsoluteFill style={{ backgroundColor: "#000", opacity, transform: `translateX(${x}px)` }}>
      <AbsoluteFill style={{ transform: `scale(${scale})` }}>
        {cut.src ? (
          <OffthreadVideo
            src={staticFile(cut.src)}
            muted={!cut.sound}
            volume={(f) => (cut.sound ?? 0) * duckGain(cut.start + f / fps, speech)}
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
          />
        ) : null}
        {cut.src && cut.bubble ? <BubbleText bubble={cut.bubble} /> : null}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

/** t초(원본 기준)의 말풍선 위치: 앞뒤 점 사이를 부드럽게 잇는다. 안 보이는 구간은 v=0 */
export function bubbleAt(track: Bubble["track"], t: number) {
  if (!track.length) return null;
  const k = track.findIndex((p) => p.t > t);
  const a = k === -1 ? track[track.length - 1]! : k === 0 ? track[0]! : track[k - 1]!;
  const b = k === -1 || k === 0 ? a : track[k]!;
  if (!a.v && !b.v) return null;
  if (!a.v || !b.v) {
    const on = a.v ? a : b;
    const near = a.v ? t - a.t < (b.t - a.t) / 2 : b.t - t < (b.t - a.t) / 2;
    return near ? { ...on, o: 1 } : null;
  }
  // 크기가 확 바뀌는 구간(말풍선이 막 튀어나오는 중 등)은 위치를 믿기 어려워 글자를 잠깐 숨긴다
  if (Math.max(a.w, b.w) / Math.max(1e-6, Math.min(a.w, b.w)) > 1.5) return null;
  const u = b.t === a.t ? 0 : Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)));
  const e = u * u * (3 - 2 * u);
  const mix = (p: number, q: number) => p + (q - p) * e;
  return { x: mix(a.x, b.x), y: mix(a.y, b.y), w: mix(a.w, b.w), h: mix(a.h, b.h), v: true, o: 1 };
}

const BubbleText: React.FC<{ bubble: Bubble }> = ({ bubble }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  let t = bubble.srcFrom + frame / fps;
  if (bubble.srcDur > 0 && t >= bubble.srcDur) t %= bubble.srcDur;
  const p = bubbleAt(bubble.track, t);
  if (!p) return null;
  const w = p.w * width, h = p.h * height;
  const lines = bubble.lines.filter((l) => l.trim());
  const longest = Math.max(1, ...lines.map((l) => [...l].length));
  // 말풍선 몸통 안쪽(가로 82%, 세로 66%)에 들어가는 가장 큰 글자
  const size = Math.min((w * 0.82) / (longest * 0.98), (h * 0.66) / (lines.length * 1.18));
  // 말풍선이 막 나타나 아직 작을 때는 글자를 숨겼다가, 커지면서 서서히 보이게(글자가 풍선 밖으로 넘치지 않게)
  const show = Math.min(1, Math.max(0, (size - width * 0.03) / (width * 0.015)));
  if (show <= 0) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: p.x * width,
        top: p.y * height,
        width: w,
        height: h * 0.9, // 아래쪽엔 꼬리가 붙어 있어 글자를 살짝 위로
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: FONT.round,
        fontWeight: 400,
        fontSize: size,
        lineHeight: 1.18,
        color: "#1d1d1f",
        letterSpacing: "-0.02em",
        textAlign: "center",
        whiteSpace: "nowrap",
        opacity: show,
      }}
    >
      {lines.map((l, i) => (
        <div key={i}>
          <Txt text={l} />
        </div>
      ))}
    </div>
  );
};

const BigOverlay: React.FC<{ text: string; style: Style }> = ({ text, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const pop = spring({ frame, fps, config: { damping: 10, stiffness: 160 } });
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", top: "-12%" }}>
      <div
        style={{
          fontFamily: style.title.mainFont,
          fontSize: 200,
          color: style.sub.highlightColor ?? "#fff",
          ...outlined(style.sub.stroke * 1.4, style.sub.shadow),
          transform: `scale(${pop})`,
        }}
      >
        {text}
      </div>
    </AbsoluteFill>
  );
};

/** 자막 줄들에서 강조 단어 위치를 찾아 색을 입힌다(줄바꿈을 넘어도 됨). */
function segments(lines: string[], highlight: string) {
  const full = lines.join(" ");
  const at = highlight ? full.indexOf(highlight) : -1;
  let offset = 0;
  return lines.map((line) => {
    const from = offset;
    offset += line.length + 1;
    if (at < 0) return [{ text: line, hl: false }];
    const a = Math.max(0, at - from);
    const b = Math.min(line.length, at + highlight.length - from);
    if (b <= 0 || a >= line.length) return [{ text: line, hl: false }];
    return [
      { text: line.slice(0, a), hl: false },
      { text: line.slice(a, b), hl: true },
      { text: line.slice(b), hl: false },
    ].filter((s) => s.text);
  });
}

const Subtitle: React.FC<{ line: ShortLine; style: Style }> = ({ line, style }) => {
  const frame = useCurrentFrame();
  const { fps, height } = useVideoConfig();
  const s = style.sub;
  let transform = "none";
  let opacity = 1;
  if (s.entrance === "pop") {
    const pop = spring({ frame, fps, config: { damping: 14, stiffness: 200 } });
    transform = `scale(${interpolate(pop, [0, 1], [0.85, 1])})`;
    opacity = pop;
  } else {
    // 차분하게: 0.2초 동안 살짝 떠오르며 나타난다.
    const t = interpolate(frame, [0, 6], [0, 1], { extrapolateRight: "clamp" });
    transform = `translateY(${(1 - t) * 14}px)`;
    opacity = t;
  }
  // 외곽선이 약한 스타일(미니멀 등)은 밝은 배경에서 안 읽히므로 얇은 외곽선 + 자막 뒤 은은한 어두운 띠를 더한다.
  const soft = s.stroke < 4;
  const band = line.subtitle.length * s.size * 1.28 + 140;
  return (
    <AbsoluteFill>
      {soft ? (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: height * s.bottomRatio - 70,
            height: band,
            background: "linear-gradient(to bottom, rgba(0,0,0,0) 0%, rgba(0,0,0,0.38) 30%, rgba(0,0,0,0.38) 70%, rgba(0,0,0,0) 100%)",
            opacity,
          }}
        />
      ) : null}
      <div
        style={{
          position: "absolute",
          left: 50,
          right: 50,
          bottom: height * s.bottomRatio,
          textAlign: "center",
          fontFamily: s.font,
          fontSize: s.size,
          fontWeight: s.stroke ? 400 : 600,
          lineHeight: 1.28,
          color: s.color,
          ...outlined(soft ? Math.max(s.stroke, 3) : s.stroke, s.shadow),
          transform,
          opacity,
        }}
      >
        {segments(line.subtitle, s.highlightColor ? line.highlight : "").map((segs, i) => (
          <div key={i}>
            {segs.map((seg, j) => (
              <span key={j} style={seg.hl ? { color: s.highlightColor ?? undefined } : undefined}>
                <Txt text={seg.text} />
              </span>
            ))}
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
};

/** 첫 화면 제목. tilted: 큰 둥근 제목 + 위쪽에 비스듬한 보조 문구 / stack: 왼쪽 정렬로 보조·제목·장식 글자를 쌓는다. */
const TitleCard: React.FC<{ title: Title; style: Style }> = ({ title, style }) => {
  const frame = useCurrentFrame();
  const { fps, height } = useVideoConfig();
  const pop = spring({ frame, fps, config: { damping: 12, stiffness: 170 } });
  const subIn = spring({ frame: frame - 5, fps, config: { damping: 14, stiffness: 150 } });
  const t = style.title;
  const look = (stroke: number, shadow: string) =>
    stroke ? outlined(stroke, shadow) : { textShadow: "0 3px 12px rgba(0,0,0,0.6), 0 0 3px rgba(0,0,0,0.4)" };

  if (t.layout === "stack") {
    const fade = interpolate(frame, [0, 10], [0, 1], { extrapolateRight: "clamp" });
    return (
      <AbsoluteFill>
        <div
          style={{
            position: "absolute",
            left: 90,
            right: 70,
            top: height * 0.36,
            color: "#fff",
            opacity: fade,
            transform: `translateY(${(1 - fade) * 20}px)`,
            ...look(0, ""),
          }}
        >
          {title.sub ? (
            <div style={{ fontFamily: t.subFont, fontSize: t.subSize, fontWeight: 400, marginBottom: 14 }}>
              <Txt text={title.sub} />
            </div>
          ) : null}
          <div style={{ fontFamily: t.mainFont, fontSize: t.mainSize, fontWeight: t.mainWeight, lineHeight: 1.22 }}>
            <Txt text={title.main} />
          </div>
          {title.tag ? (
            <div style={{ fontFamily: FONT.serif, fontSize: t.mainSize * 1.6, lineHeight: 1.1, marginTop: 10 }}>
              {title.tag}
            </div>
          ) : null}
        </div>
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill>
      {title.sub ? (
        <div
          style={{
            position: "absolute",
            left: 90,
            right: 90,
            top: height * 0.34,
            fontFamily: t.subFont,
            fontSize: t.subSize,
            color: "#fff",
            ...look(t.stroke ? 9 : 0, "0 4px 12px rgba(0,0,0,0.4)"),
            transform: `rotate(${t.subTilt}deg) translateX(${(1 - subIn) * -40}px)`,
            transformOrigin: "left center",
            opacity: subIn,
          }}
        >
          <Txt text={title.sub} />
        </div>
      ) : null}
      <div
        style={{
          position: "absolute",
          left: 40,
          right: 40,
          bottom: height * 0.27,
          textAlign: "center",
          fontFamily: t.mainFont,
          fontSize: t.mainSize,
          fontWeight: t.mainWeight,
          lineHeight: 1.15,
          color: "#fff",
          ...look(t.stroke, "0 6px 18px rgba(0,0,0,0.5)"),
          transform: `scale(${interpolate(pop, [0, 1], [0.8, 1])})`,
          opacity: Math.min(1, pop * 1.5),
        }}
      >
        <Txt text={title.main} />
      </div>
    </AbsoluteFill>
  );
};

/** 배경음악: 0.5초 동안 커지고 끝 1.5초 동안 작아진다. */
const Music: React.FC<{ bgm: Bgm }> = ({ bgm }) => {
  const { fps, durationInFrames } = useVideoConfig();
  return (
    <Audio
      src={staticFile(bgm.src)}
      loop
      volume={(f) =>
        bgm.volume *
        interpolate(f, [0, fps * 0.5, durationInFrames - fps * 1.5, durationInFrames], [0, 1, 1, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        })
      }
    />
  );
};

export const Short: React.FC<ShortProps> = ({ cuts, lines, title, bgm, style, speech }) => {
  const { fps, durationInFrames } = useVideoConfig();
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      {bgm ? <Music bgm={bgm} /> : null}
      {cuts.map((c, i) => {
        const from = sec(c.start, fps);
        const to = i === cuts.length - 1 ? durationInFrames : sec(c.end, fps);
        const frames = Math.max(1, to - from);
        return (
          <Sequence key={`cut-${c.index}`} from={from} durationInFrames={frames} layout="none">
            <CutView cut={c} frames={frames} style={style} speech={speech} />
            {style.bigOverlay && c.overlay ? <BigOverlay text={c.overlay} style={style} /> : null}
          </Sequence>
        );
      })}
      {lines.map((l, i) => {
        const from = sec(l.start, fps);
        const to = i === lines.length - 1 ? durationInFrames : sec(l.end, fps);
        const showTitle = i === 0 && title?.main;
        return (
          <Sequence key={`line-${i}`} from={from} durationInFrames={Math.max(1, to - from)} layout="none">
            {l.audio ? <Audio src={staticFile(l.audio)} /> : null}
            {showTitle ? <TitleCard title={title} style={style} /> : <Subtitle line={l} style={style} />}
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};
