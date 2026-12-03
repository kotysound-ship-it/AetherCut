// 영상 스타일 표. 폰트 파일은 remotion/fonts.ts 에서 불러온다(이 파일은 엔진 명령에서도 읽으므로 폰트 파일을 직접 가져오지 않음).
export const FONT = {
  round: '"AC Jua", "Apple SD Gothic Neo", sans-serif', // 둥근 자막·큰 제목
  hand: '"AC Gaegu", "Apple SD Gothic Neo", sans-serif', // 손글씨 보조 문구
  gothic: '"Apple SD Gothic Neo", "Noto Sans KR", sans-serif',
  serif: 'Didot, "Bodoni 72", Georgia, serif', // "Vlog" 같은 영문 장식 글자(macOS 기본 글꼴)
};

export type Style = {
  name: string;
  maxChars: number; // 자막 한 줄 최대 글자 수
  sub: {
    font: string;
    size: number;
    color: string;
    highlightColor: string | null; // null = 강조색 안 씀
    stroke: number;
    shadow: string;
    bottomRatio: number; // 화면 아래에서 자막 아래끝까지. 하단 15%는 플랫폼 UI 영역.
    entrance: "fade" | "pop";
  };
  title: {
    layout: "tilted" | "stack"; // tilted: 가운데 큰 제목 + 비스듬한 보조 문구 / stack: 왼쪽 정렬로 쌓기
    mainFont: string;
    mainSize: number;
    mainWeight: number;
    subFont: string;
    subSize: number;
    subTilt: number;
    stroke: number; // 0 = 외곽선 없음(그림자만)
  };
  bigOverlay: boolean; // "1", "3가지" 같은 큰 글자
  kenBurns: number; // 컷 동안 천천히 확대하는 정도(0 = 안 함)
  transitions: boolean; // 줌인·스와이프 등 전환 효과(false = 하드컷)
};

export const PRESETS: Record<string, Style> = {
  // 레퍼런스(브이로그·레시피 릴스): 둥근 글씨 + 얇은 외곽선 + 부드러운 그림자, 문장 단위로 차분하게, 하드컷.
  vlog: {
    name: "vlog",
    maxChars: 18,
    sub: {
      font: FONT.round,
      size: 68,
      color: "#ffffff",
      highlightColor: null,
      stroke: 8,
      shadow: "0 4px 14px rgba(0,0,0,0.45)",
      bottomRatio: 0.25,
      entrance: "fade",
    },
    title: { layout: "tilted", mainFont: FONT.round, mainSize: 120, mainWeight: 400, subFont: FONT.round, subSize: 78, subTilt: -9, stroke: 14 },
    bigOverlay: false,
    kenBurns: 0.03,
    transitions: false,
  },
  // 정보형(빠른 템포): 굵은 고딕 + 노란 강조 + 큰 숫자 + 전환 효과.
  punchy: {
    name: "punchy",
    maxChars: 14,
    sub: {
      font: FONT.gothic,
      size: 84,
      color: "#ffffff",
      highlightColor: "#facc15",
      stroke: 10,
      shadow: "none",
      bottomRatio: 0.27,
      entrance: "pop",
    },
    title: { layout: "tilted", mainFont: FONT.round, mainSize: 120, mainWeight: 400, subFont: FONT.round, subSize: 78, subTilt: -9, stroke: 14 },
    bigOverlay: true,
    kenBurns: 0.08,
    transitions: true,
  },
  // 레퍼런스 2(감성 브이로그): 가는 고딕, 외곽선 없이 그림자만, 화면 가운데 한 줄, 왼쪽 정렬 제목 + 영문 장식 글자.
  minimal: {
    name: "minimal",
    maxChars: 24,
    sub: {
      font: FONT.gothic,
      size: 50,
      color: "#ffffff",
      highlightColor: null,
      stroke: 0,
      shadow: "0 2px 8px rgba(0,0,0,0.65), 0 0 2px rgba(0,0,0,0.5)",
      bottomRatio: 0.46,
      entrance: "fade",
    },
    title: { layout: "stack", mainFont: FONT.gothic, mainSize: 84, mainWeight: 600, subFont: FONT.gothic, subSize: 56, subTilt: 0, stroke: 0 },
    bigOverlay: false,
    kenBurns: 0.02,
    transitions: false,
  },
};

/**
 * 읽기 쉬운 최소 기준(2026-12-03, 밝은 배경에서 미니멀 자막이 안 읽히던 문제).
 * - 자막 글씨는 60px 이상. 커진 만큼 한 줄 글자 수를 줄여 화면 폭(약 980px) 안에 들어가게 한다.
 * - 외곽선이 거의 없는 스타일은 Short.tsx 에서 얇은 외곽선 + 자막 뒤 은은한 어두운 띠를 더한다.
 * 템플릿·기본 스타일 값은 그대로 두고 렌더할 때만 적용한다.
 */
export const MIN_SUB_SIZE = 60;
export function readable(style: Style): Style {
  const size = Math.max(style.sub.size, MIN_SUB_SIZE);
  const fit = Math.floor(980 / (size * 0.95)); // 한글 한 글자 폭 ≈ 글씨 크기의 0.95배
  return { ...style, maxChars: Math.min(style.maxChars, fit), sub: { ...style.sub, size } };
}

