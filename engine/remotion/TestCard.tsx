import React from "react";
import {
  AbsoluteFill,
  Audio,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

export type TestCardProps = {
  projectName: string;
  subtitle: string;
  highlight: string;
  audioFile: string | null;
};

export const testCardSchemaDefaults: TestCardProps = {
  projectName: "테스트",
  subtitle: "이거 모르면 손해",
  highlight: "손해",
  audioFile: null,
};

const FONT =
  '"Apple SD Gothic Neo", "Pretendard", "Noto Sans KR", system-ui, sans-serif';

// 3초 이상 같은 화면이 이어지지 않게(§6) 1.5초마다 배경색이 바뀐다.
const COLORS = ["#1e3a8a", "#7c2d12", "#14532d", "#581c87"];

const SafeZone: React.FC<{ top: number; height: number; label: string }> = ({
  top,
  height,
  label,
}) => (
  <div
    style={{
      position: "absolute",
      left: 0,
      right: 0,
      top,
      height,
      background: "repeating-linear-gradient(45deg, rgba(255,255,255,0.08) 0 20px, transparent 20px 40px)",
      borderTop: "2px dashed rgba(255,255,255,0.4)",
      borderBottom: "2px dashed rgba(255,255,255,0.4)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      color: "rgba(255,255,255,0.55)",
      fontFamily: FONT,
      fontSize: 34,
    }}
  >
    {label}
  </div>
);

export const TestCard: React.FC<TestCardProps> = ({
  projectName,
  subtitle,
  highlight,
  audioFile,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height, durationInFrames } = useVideoConfig();
  const cut = Math.floor(frame / (fps * 1.5));
  const bg = COLORS[cut % COLORS.length];

  // 자막 등장 애니메이션: 0.5초부터 튀어 오르며 나타남
  const pop = spring({ frame: frame - fps * 0.5, fps, config: { damping: 12 } });
  const scale = interpolate(pop, [0, 1], [0.6, 1]);

  const safeH = height * 0.15;
  const [before, after] = highlight && subtitle.includes(highlight)
    ? [subtitle.slice(0, subtitle.indexOf(highlight)), subtitle.slice(subtitle.indexOf(highlight) + highlight.length)]
    : [subtitle, ""];
  const hasHighlight = highlight && subtitle.includes(highlight);

  const stroke = "8px #000";

  return (
    <AbsoluteFill style={{ backgroundColor: bg, fontFamily: FONT }}>
      {audioFile ? <Audio src={staticFile(audioFile)} /> : null}

      <SafeZone top={0} height={safeH} label="상단 15% · 플랫폼 UI 영역" />
      <SafeZone top={height - safeH} height={safeH} label="하단 15% · 플랫폼 UI 영역" />

      <div
        style={{
          position: "absolute",
          top: height * 0.3,
          width,
          textAlign: "center",
          color: "white",
        }}
      >
        <div style={{ fontSize: 60, opacity: 0.8 }}>AetherCut 테스트 렌더</div>
        <div style={{ fontSize: 96, fontWeight: 800, marginTop: 24 }}>{projectName}</div>
        <div style={{ fontSize: 44, opacity: 0.7, marginTop: 40 }}>
          {width}×{height} · {fps}fps · 컷 {cut + 1}
        </div>
        <div style={{ fontSize: 44, opacity: 0.7, marginTop: 12 }}>
          {(frame / fps).toFixed(1)}초 / {(durationInFrames / fps).toFixed(1)}초
        </div>
      </div>

      {/* 자막: 하단 1/3 위쪽(하단 15% 안전 영역 위), 굵게 + 외곽선, 핵심 단어 색 강조 */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: safeH + height * 0.08,
          textAlign: "center",
          transform: `scale(${scale})`,
          opacity: pop,
        }}
      >
        <span
          style={{
            fontSize: 92,
            fontWeight: 900,
            color: "white",
            WebkitTextStroke: stroke,
            paintOrder: "stroke fill",
          }}
        >
          {before}
          {hasHighlight ? <span style={{ color: "#facc15" }}>{highlight}</span> : null}
          {after}
        </span>
      </div>
    </AbsoluteFill>
  );
};
