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

// 완성 영상 레이아웃. 기본값은 CLAUDE.md §6, 템플릿(§12)이 생기면 그 값으로 바꾼다.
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
  subtitle: string[]; // 줄바꿈된 자막(한 줄 최대 14자)
  highlight: string;
};
export type ShortProps = {
  totalSeconds: number;
  cuts: ShortCut[];
  lines: ShortLine[];
  style: {
    font: string;
    fontSize: number;
    color: string;
    highlightColor: string;
    strokeColor: string;
    strokeWidth: number;
    bottomRatio: number; // 화면 아래에서 자막 아래끝까지(비율). 하단 15%는 플랫폼 UI 영역.
  };
};

export const shortDefaults: ShortProps = {
  totalSeconds: 5,
  cuts: [],
  lines: [],
  style: {
    font: '"Apple SD Gothic Neo", "Pretendard", "Noto Sans KR", sans-serif',
    fontSize: 84,
    color: "#ffffff",
    highlightColor: "#facc15",
    strokeColor: "#000000",
    strokeWidth: 10,
    bottomRatio: 0.27,
  },
};

const sec = (s: number, fps: number) => Math.round(s * fps);

/** 컷 하나: 영상을 꽉 채우고, 천천히 확대(정지 화면처럼 보이지 않게). 3초가 넘는 컷은 중간에 한 번 당겨서(펀치인) 화면을 바꾼다. */
const CutView: React.FC<{ cut: ShortCut; frames: number }> = ({ cut, frames }) => {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const slow = interpolate(frame, [0, frames], [1, 1.08], { extrapolateRight: "clamp" });
  const punch = frames > 3 * fps && frame > frames / 2 ? 1.12 : 1;
  const intro = Math.min(1, frame / 6);
  let scale = slow * punch;
  let x = 0;
  let opacity = 1;
  if (cut.transition === "줌인") scale *= interpolate(intro, [0, 1], [1.25, 1]);
  if (cut.transition === "줌아웃") scale *= interpolate(intro, [0, 1], [0.85, 1]);
  if (cut.transition === "스와이프") x = interpolate(intro, [0, 1], [width, 0]);
  if (cut.transition === "페이드") opacity = intro;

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

/** 크게 띄우는 글자(예: "1", "3가지"): 화면 가운데, 튀어나오듯 등장. */
const Overlay: React.FC<{ text: string; style: ShortProps["style"] }> = ({ text, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const pop = spring({ frame, fps, config: { damping: 10, stiffness: 160 } });
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", top: "-12%" }}>
      <div
        style={{
          fontFamily: style.font,
          fontWeight: 900,
          fontSize: 200,
          color: style.highlightColor,
          WebkitTextStroke: `${style.strokeWidth * 1.4}px ${style.strokeColor}`,
          paintOrder: "stroke fill",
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

const Subtitle: React.FC<{ line: ShortLine; style: ShortProps["style"] }> = ({ line, style }) => {
  const frame = useCurrentFrame();
  const { fps, height } = useVideoConfig();
  const pop = spring({ frame, fps, config: { damping: 14, stiffness: 200 } });
  return (
    <AbsoluteFill>
      <div
        style={{
          position: "absolute",
          left: 60,
          right: 60,
          bottom: height * style.bottomRatio,
          textAlign: "center",
          fontFamily: style.font,
          fontWeight: 900,
          fontSize: style.fontSize,
          lineHeight: 1.25,
          color: style.color,
          WebkitTextStroke: `${style.strokeWidth}px ${style.strokeColor}`,
          paintOrder: "stroke fill",
          transform: `scale(${interpolate(pop, [0, 1], [0.85, 1])})`,
          opacity: pop,
        }}
      >
        {segments(line.subtitle, line.highlight).map((segs, i) => (
          <div key={i}>
            {segs.map((s, j) => (
              <span key={j} style={s.hl ? { color: style.highlightColor } : undefined}>
                {s.text}
              </span>
            ))}
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
};

export const Short: React.FC<ShortProps> = ({ cuts, lines, style }) => {
  const { fps, durationInFrames } = useVideoConfig();
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      {cuts.map((c, i) => {
        const from = sec(c.start, fps);
        const to = i === cuts.length - 1 ? durationInFrames : sec(c.end, fps);
        const frames = Math.max(1, to - from);
        return (
          <Sequence key={`cut-${c.index}`} from={from} durationInFrames={frames} layout="none">
            <CutView cut={c} frames={frames} />
            {c.overlay ? <Overlay text={c.overlay} style={style} /> : null}
          </Sequence>
        );
      })}
      {lines.map((l, i) => {
        const from = sec(l.start, fps);
        const to = i === lines.length - 1 ? durationInFrames : sec(l.end, fps);
        return (
          <Sequence key={`line-${i}`} from={from} durationInFrames={Math.max(1, to - from)} layout="none">
            <Audio src={staticFile(l.audio)} />
            <Subtitle line={l} style={style} />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};
