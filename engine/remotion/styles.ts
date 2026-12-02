// 영상 스타일 표. 폰트 파일은 remotion/fonts.ts 에서 불러온다(이 파일은 엔진 명령에서도 읽으므로 폰트 파일을 직접 가져오지 않음).
export const FONT = {
  round: '"AC Jua", "Apple SD Gothic Neo", sans-serif', // 둥근 자막·큰 제목
  hand: '"AC Gaegu", "Apple SD Gothic Neo", sans-serif', // 손글씨 보조 문구
  gothic: '"Apple SD Gothic Neo", "Noto Sans KR", sans-serif',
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
  title: { mainFont: string; mainSize: number; subFont: string; subSize: number; subTilt: number };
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
    title: { mainFont: FONT.round, mainSize: 120, subFont: FONT.round, subSize: 78, subTilt: -9 },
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
    title: { mainFont: FONT.round, mainSize: 120, subFont: FONT.hand, subSize: 76, subTilt: -9 },
    bigOverlay: true,
    kenBurns: 0.08,
    transitions: true,
  },
};

