// CLAUDE.md §6 영상 출력 규격 기본값. 템플릿(§12)이 있으면 템플릿 값이 우선한다.
export const DEFAULT_SPEC = {
  width: 1080,
  height: 1920,
  fps: 30,
  codec: "h264",
  audioCodec: "aac",
  subtitle: {
    maxCharsPerLine: 14,
    // 화면 상·하단 15%는 플랫폼 UI가 가리므로 비워 둔다.
    safeTopRatio: 0.15,
    safeBottomRatio: 0.15,
  },
} as const;

export type Spec = typeof DEFAULT_SPEC;
