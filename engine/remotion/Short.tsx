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
import { PRESETS, type Style } from "./styles";
export { PRESETS, type Style };

// 완성 영상 레이아웃. 세부 값은 나중에 앱(§10)과 템플릿(§12)에서 사용자가 조절한다.
export type ShortCut = {
  index: number;
  start: number;
  end: number;
  src: string | null; // 프로젝트 폴더 기준 경로(없으면 검은 화면)
  transition: string;
  overlay: string;
};
export type ShortLine = {
  start: number;
  end: number; // 자막이 사라지는 시각(다음 문장 시작 직전)
  audio: string;
  subtitle: string[]; // 줄바꿈된 자막
  highlight: string;
};
export type Title = { main: string; sub: string };

export type ShortProps = {
  totalSeconds: number;
  cuts: ShortCut[];
  lines: ShortLine[];
  title: Title | null; // 있으면 첫 문장 동안 자막 대신 큰 제목을 띄운다
  style: Style;
};

export const shortDefaults: ShortProps = {
  totalSeconds: 5,
  cuts: [],
  lines: [],
  title: null,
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

const CutView: React.FC<{ cut: ShortCut; frames: number; style: Style }> = ({ cut, frames, style }) => {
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
      {cut.src ? (
        <OffthreadVideo
          src={staticFile(cut.src)}
          muted
          style={{ width: "100%", height: "100%", objectFit: "cover", transform: `scale(${scale})` }}
        />
      ) : null}
    </AbsoluteFill>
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
  return (
    <AbsoluteFill>
      <div
        style={{
          position: "absolute",
          left: 50,
          right: 50,
          bottom: height * s.bottomRatio,
          textAlign: "center",
          fontFamily: s.font,
          fontSize: s.size,
          lineHeight: 1.28,
          color: s.color,
          ...outlined(s.stroke, s.shadow),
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

/** 첫 화면 제목: 큰 둥근 제목 + 위쪽에 비스듬한 손글씨 보조 문구. */
const TitleCard: React.FC<{ title: Title; style: Style }> = ({ title, style }) => {
  const frame = useCurrentFrame();
  const { fps, height } = useVideoConfig();
  const pop = spring({ frame, fps, config: { damping: 12, stiffness: 170 } });
  const subIn = spring({ frame: frame - 5, fps, config: { damping: 14, stiffness: 150 } });
  const t = style.title;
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
            fontWeight: 700,
            fontSize: t.subSize,
            color: "#fff",
            ...outlined(9, "0 4px 12px rgba(0,0,0,0.4)"),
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
          lineHeight: 1.15,
          color: "#fff",
          ...outlined(14, "0 6px 18px rgba(0,0,0,0.5)"),
          transform: `scale(${interpolate(pop, [0, 1], [0.8, 1])})`,
          opacity: Math.min(1, pop * 1.5),
        }}
      >
        <Txt text={title.main} />
      </div>
    </AbsoluteFill>
  );
};

export const Short: React.FC<ShortProps> = ({ cuts, lines, title, style }) => {
  const { fps, durationInFrames } = useVideoConfig();
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      {cuts.map((c, i) => {
        const from = sec(c.start, fps);
        const to = i === cuts.length - 1 ? durationInFrames : sec(c.end, fps);
        const frames = Math.max(1, to - from);
        return (
          <Sequence key={`cut-${c.index}`} from={from} durationInFrames={frames} layout="none">
            <CutView cut={c} frames={frames} style={style} />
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
            <Audio src={staticFile(l.audio)} />
            {showTitle ? <TitleCard title={title} style={style} /> : <Subtitle line={l} style={style} />}
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};
