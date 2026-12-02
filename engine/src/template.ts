import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { FONT, PRESETS, type Style } from "../remotion/styles.js";
import { WORKSPACE_DIR } from "./paths.js";
import { cleanName } from "./project.js";

// 3-1 템플릿 형식(스키마). 설명서: docs/template-schema.md
// 템플릿 = "어떻게 만드는가"(구성·리듬·화면 모양·소리 규칙·AI 지시문)만 담는다.
// 레퍼런스의 영상·음성·자막 원문·대사, 로고·얼굴 이미지, API 키는 절대 담지 않는다(CLAUDE.md §7·§12).
export const TEMPLATES_DIR = path.join(WORKSPACE_DIR, "templates");
export const SCHEMA_VERSION = 1;

const FontKey = z.enum(["round", "gothic", "hand", "serif"]).describe("글꼴 종류: round 둥근 · gothic 고딕 · hand 손글씨 · serif 영문 장식");
const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "색은 #RRGGBB 형식");
const Ratio = z.number().min(0).max(1);

export const SectionRole = z.enum(["hook", "setup", "body", "twist", "summary", "cta"]);
export const ROLE_NAMES: Record<z.infer<typeof SectionRole>, string> = {
  hook: "훅",
  setup: "문제·상황 제시",
  body: "본문",
  twist: "반전·포인트",
  summary: "정리",
  cta: "마무리(행동 유도)",
};

export const ShotKind = z.enum(["face", "person", "hands", "product", "food", "place", "screen", "graphic", "other"]);
export const SHOT_NAMES: Record<z.infer<typeof ShotKind>, string> = {
  face: "얼굴(말하는 사람)",
  person: "사람 전신·활동",
  hands: "손·작업 클로즈업",
  product: "제품·물건",
  food: "음식",
  place: "장소·풍경",
  screen: "화면 녹화",
  graphic: "글자·그래픽 화면",
  other: "기타",
};

/** Remotion 렌더러가 그대로 읽는 화면 모양(remotion/styles.ts 의 Style 과 같은 모양, 글꼴만 이름표로). */
export const RenderStyle = z.object({
  maxChars: z.number().int().min(6).max(30).describe("자막 한 줄 최대 글자 수"),
  sub: z.object({
    font: FontKey,
    size: z.number().min(30).max(140).describe("자막 글자 크기(px, 1080×1920 기준)"),
    color: Color,
    highlightColor: Color.nullable().describe("강조 단어 색. null = 강조 안 씀"),
    stroke: z.number().min(0).max(24).describe("외곽선 두께(px). 0 = 없음"),
    shadow: z.string().max(120).describe("CSS 그림자. 없으면 none"),
    bottomRatio: z.number().min(0.15).max(0.85).describe("화면 아래에서 자막 아래끝까지 비율. 0.15 아래는 플랫폼 버튼 영역이라 금지"),
    entrance: z.enum(["fade", "pop"]),
  }),
  title: z.object({
    layout: z.enum(["tilted", "stack"]),
    mainFont: FontKey,
    mainSize: z.number().min(40).max(200),
    mainWeight: z.number().int().min(100).max(900),
    subFont: FontKey,
    subSize: z.number().min(24).max(140),
    subTilt: z.number().min(-20).max(20),
    stroke: z.number().min(0).max(24),
  }),
  bigOverlay: z.boolean().describe("'1', '3가지' 같은 큰 숫자 글자 사용"),
  kenBurns: z.number().min(0).max(0.15).describe("컷 동안 천천히 확대하는 정도"),
  transitions: z.boolean().describe("전환 효과 사용(false = 하드컷)"),
});
export type RenderStyleT = z.infer<typeof RenderStyle>;

export const Template = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: z.string().regex(/^[^/\\]+$/).describe("파일 이름(확장자 제외)"),
  name: z.string().min(1).max(40),
  description: z.string().max(300),
  createdAt: z.string(),
  source: z.object({
    kind: z.enum(["builtin", "reference", "manual"]),
    reference: z.string().optional().describe("만든 레퍼런스 분석 이름(분석 폴더 이름만, 원본 파일·링크는 저장하지 않음)"),
    referenceSeconds: z.number().optional(),
  }),
  structure: z.object({
    targetSeconds: z.number().min(10).max(180).describe("목표 길이(초)"),
    sections: z
      .array(
        z.object({
          role: SectionRole,
          ratio: Ratio.describe("전체 길이 중 이 구간 비율(모두 더해 1)"),
          guide: z.string().max(200).describe("이 구간에서 할 일. 주제와 상관없는 일반 지시"),
        }),
      )
      .min(2)
      .max(8),
  }),
  cuts: z.object({
    averageSeconds: z.number().min(0.5).max(10),
    minSeconds: z.number().min(0.3).max(10),
    maxSeconds: z.number().min(0.5).max(15),
    perSentence: z.tuple([z.number().int().min(1), z.number().int().min(1)]).describe("문장 하나에 컷 몇 개(최소, 최대)"),
  }),
  speech: z.object({
    mode: z.enum(["voice", "none"]).describe("voice = AI 목소리 나레이션, none = 자막 + 배경음악만"),
    firstWordAt: z.number().min(0).max(5).describe("첫 말 시작(초)"),
    syllablesPerSecond: z.number().min(2).max(10).nullable().describe("말 빠르기(1초 글자 수). none 이면 null"),
    pauseSeconds: z.number().min(0).max(2).nullable().describe("문장 사이 쉼(초)"),
    tone: z.string().max(80).describe("말투. 예: 친근한 반말, 차분한 존댓말"),
  }),
  subtitles: z.object({
    unit: z.enum(["sentence", "phrase", "word"]).describe("자막이 바뀌는 단위"),
    maxLines: z.number().int().min(1).max(4),
    centerY: Ratio.describe("자막 가운데 높이(화면 위에서부터 비율). 참고 값 — 실제 위치는 render.sub.bottomRatio"),
    lineHeightRatio: z.number().min(0.01).max(0.12).describe("한 줄 높이 / 화면 높이. 참고 값"),
    offsetSeconds: z.number().min(-1).max(1).describe("말보다 자막이 늦게(+)/먼저(-) 뜨는 시간"),
    phrases: z.boolean().describe("말과 별개인 제목·강조 문구를 쓰는지"),
  }),
  title: z.object({
    use: z.boolean(),
    seconds: z.number().min(0).max(6).describe("첫 화면 제목이 떠 있는 시간"),
  }),
  visuals: z.object({
    shotMix: z.array(z.object({ kind: ShotKind, share: Ratio })).max(9).describe("장면 종류 비율(B-roll 고를 때 참고)"),
    color: z.string().max(120).describe("색감·톤"),
    graphics: z.object({ emoji: z.boolean(), note: z.string().max(120) }),
  }),
  audio: z.object({
    bgm: z.object({
      use: z.boolean(),
      style: z.string().max(60).describe("음악 검색어/분위기(영어 권장). 예: lofi chill"),
      loudnessLufs: z.number().min(-30).max(-8).describe("음악만 있을 때 목표 크기"),
      volumeUnderVoice: Ratio.describe("목소리가 있을 때 음악 크기(0~1)"),
    }),
    voiceSpeed: z.number().min(0.8).max(1.25).describe("AI 목소리 속도 배율"),
  }),
  prompts: z.object({
    script: z.array(z.string().max(200)).max(12).describe("스크립트 AI에게 줄 규칙(일반 규칙, 레퍼런스 대사 인용 금지)"),
    storyboard: z.array(z.string().max(200)).max(12).describe("스토리보드 AI에게 줄 규칙"),
  }),
  render: RenderStyle,
});
export type TemplateT = z.infer<typeof Template>;

// ── 글꼴 이름표 ↔ 렌더러 글꼴
const FONT_KEY_OF = new Map(Object.entries(FONT).map(([k, v]) => [v, k as keyof typeof FONT]));

export function toRenderStyle(s: Style): RenderStyleT {
  const key = (f: string) => FONT_KEY_OF.get(f) ?? "gothic";
  return {
    maxChars: s.maxChars,
    sub: { ...s.sub, font: key(s.sub.font) },
    title: { ...s.title, mainFont: key(s.title.mainFont), subFont: key(s.title.subFont) },
    bigOverlay: s.bigOverlay,
    kenBurns: s.kenBurns,
    transitions: s.transitions,
  };
}

/** 템플릿 → Remotion 이 쓰는 Style. */
export function styleOf(t: TemplateT): Style {
  const r = t.render;
  return {
    name: t.id,
    maxChars: r.maxChars,
    sub: { ...r.sub, font: FONT[r.sub.font] },
    title: { ...r.title, mainFont: FONT[r.title.mainFont], subFont: FONT[r.title.subFont] },
    bigOverlay: r.bigOverlay,
    kenBurns: r.kenBurns,
    transitions: r.transitions,
  };
}

// ── 기본 템플릿 3개(지금까지 쓰던 스타일 vlog · minimal · punchy 를 템플릿 모양으로)
const BUILTIN_INFO: Record<string, Omit<TemplateT, "schemaVersion" | "id" | "createdAt" | "source" | "render">> = {
  vlog: {
    name: "브이로그 · 차분하게",
    description: "둥근 글씨 자막을 문장 단위로 차분하게. 하드컷, 잔잔한 어쿠스틱 음악.",
    structure: {
      targetSeconds: 40,
      sections: [
        { role: "hook", ratio: 0.1, guide: "오늘 할 일이나 결과를 한 문장으로 먼저 보여 준다" },
        { role: "body", ratio: 0.75, guide: "과정을 순서대로, 한 문장에 한 동작씩" },
        { role: "cta", ratio: 0.15, guide: "느낀 점 한 줄 + 저장·팔로우 부탁" },
      ],
    },
    cuts: { averageSeconds: 2.5, minSeconds: 1.5, maxSeconds: 4, perSentence: [1, 2] },
    speech: { mode: "voice", firstWordAt: 0, syllablesPerSecond: 5, pauseSeconds: 0.4, tone: "친근한 존댓말" },
    subtitles: { unit: "sentence", maxLines: 2, centerY: 0.7, lineHeightRatio: 0.04, offsetSeconds: 0, phrases: false },
    title: { use: true, seconds: 3 },
    visuals: { shotMix: [{ kind: "hands", share: 0.4 }, { kind: "place", share: 0.3 }, { kind: "product", share: 0.3 }], color: "따뜻하고 밝은 톤", graphics: { emoji: true, note: "문장 끝 이모지 하나" } },
    audio: { bgm: { use: true, style: "acoustic happy", loudnessLufs: -16, volumeUnderVoice: 0.2 }, voiceSpeed: 1 },
    prompts: { script: ["한 문장은 20자 안팎으로 짧게", "과장 없이 경험을 말하듯"], storyboard: ["손·물건 클로즈업 위주", "같은 장면을 두 번 연속 쓰지 않기"] },
  },
  minimal: {
    name: "감성 미니멀",
    description: "가는 고딕 한 줄 자막을 화면 가운데에. 외곽선 없이 그림자만, 느린 확대, lofi 음악.",
    structure: {
      targetSeconds: 35,
      sections: [
        { role: "hook", ratio: 0.12, guide: "분위기를 보여 주는 장면 + 짧은 한 줄" },
        { role: "body", ratio: 0.73, guide: "장면마다 짧은 감상 한 줄" },
        { role: "cta", ratio: 0.15, guide: "여운 있는 마무리 한 줄" },
      ],
    },
    cuts: { averageSeconds: 3, minSeconds: 2, maxSeconds: 5, perSentence: [1, 2] },
    speech: { mode: "none", firstWordAt: 0, syllablesPerSecond: null, pauseSeconds: null, tone: "담담한 혼잣말" },
    subtitles: { unit: "sentence", maxLines: 1, centerY: 0.5, lineHeightRatio: 0.03, offsetSeconds: 0, phrases: true },
    title: { use: true, seconds: 3 },
    visuals: { shotMix: [{ kind: "place", share: 0.5 }, { kind: "hands", share: 0.3 }, { kind: "product", share: 0.2 }], color: "차분하고 부드러운 톤", graphics: { emoji: false, note: "영문 장식 글자" } },
    audio: { bgm: { use: true, style: "lofi chill", loudnessLufs: -16, volumeUnderVoice: 0.2 }, voiceSpeed: 1 },
    prompts: { script: ["한 줄 24자 이내", "설명보다 감상 위주"], storyboard: ["넓은 장소 장면과 가까운 장면을 번갈아"] },
  },
  punchy: {
    name: "정보형 · 빠르게",
    description: "굵은 고딕 + 노란 강조 + 큰 숫자. 짧은 컷과 전환 효과, 신나는 음악.",
    structure: {
      targetSeconds: 35,
      sections: [
        { role: "hook", ratio: 0.1, guide: "주제와 개수(예: N가지)를 숫자로 약속" },
        { role: "body", ratio: 0.75, guide: "항목마다 '번호+이름' 한 문장 → 설명 한두 문장 반복" },
        { role: "summary", ratio: 0.05, guide: "한 문장으로 정리" },
        { role: "cta", ratio: 0.1, guide: "시청자에게 고르게 하는 질문 + 댓글 요청" },
      ],
    },
    cuts: { averageSeconds: 1.8, minSeconds: 1, maxSeconds: 3, perSentence: [1, 2] },
    speech: { mode: "voice", firstWordAt: 0, syllablesPerSecond: 6, pauseSeconds: 0.3, tone: "빠르고 또렷한 존댓말" },
    subtitles: { unit: "sentence", maxLines: 2, centerY: 0.68, lineHeightRatio: 0.045, offsetSeconds: 0, phrases: false },
    title: { use: true, seconds: 3 },
    visuals: { shotMix: [{ kind: "product", share: 0.4 }, { kind: "hands", share: 0.3 }, { kind: "graphic", share: 0.3 }], color: "선명하고 대비가 강한 톤", graphics: { emoji: true, note: "큰 숫자 글자" } },
    audio: { bgm: { use: true, style: "upbeat energetic", loudnessLufs: -16, volumeUnderVoice: 0.2 }, voiceSpeed: 1.05 },
    prompts: { script: ["숫자로 약속하고 반드시 그 개수만큼 다루기", "한 문장 18자 안팎"], storyboard: ["장면이 말 내용과 직접 맞아야 함", "3초 넘는 컷 금지"] },
  },
};

export function builtinTemplate(id: string): TemplateT {
  const info = BUILTIN_INFO[id];
  const style = PRESETS[id];
  if (!info || !style) throw new Error(`기본 템플릿은 ${Object.keys(BUILTIN_INFO).join(", ")} 입니다.`);
  return Template.parse({
    schemaVersion: SCHEMA_VERSION,
    id,
    createdAt: "2026-12-02T00:00:00.000Z",
    source: { kind: "builtin" },
    ...info,
    render: toRenderStyle(style),
  });
}

export const BUILTIN_IDS = Object.keys(BUILTIN_INFO);

// ── 저장·불러오기
export function templateFile(id: string) {
  return path.join(TEMPLATES_DIR, `${id}.json`);
}

/** 파일을 읽어 형식 검사. 틀린 곳이 있으면 어느 칸이 왜 틀렸는지 한국어로 알려 준다. */
export function parseTemplate(json: unknown, where: string): TemplateT {
  const r = Template.safeParse(json);
  if (r.success) return r.data;
  const lines = r.error.issues.slice(0, 8).map((i) => `   - ${i.path.join(".") || "(전체)"}: ${i.message}`);
  throw new Error(`템플릿 형식이 맞지 않습니다(${where}):\n${lines.join("\n")}`);
}

export function loadTemplate(id: string): TemplateT {
  const file = templateFile(cleanName(id));
  if (fs.existsSync(file)) return parseTemplate(JSON.parse(fs.readFileSync(file, "utf8")), path.basename(file));
  if (BUILTIN_IDS.includes(id)) return builtinTemplate(id);
  throw new Error(`"${id}" 템플릿이 없습니다. 있는 템플릿: ${listTemplates().map((t) => t.id).join(", ")}`);
}

export function saveTemplate(t: TemplateT): string {
  const checked = parseTemplate(t, t.id);
  fs.mkdirSync(TEMPLATES_DIR, { recursive: true });
  const file = templateFile(checked.id);
  fs.writeFileSync(file, JSON.stringify(checked, null, 2) + "\n");
  return file;
}

export function listTemplates(): { id: string; name: string; kind: string; error?: string }[] {
  const out: { id: string; name: string; kind: string; error?: string }[] = BUILTIN_IDS.map((id) => ({ id, name: BUILTIN_INFO[id]!.name, kind: "기본" }));
  if (fs.existsSync(TEMPLATES_DIR)) {
    for (const f of fs.readdirSync(TEMPLATES_DIR).filter((f) => f.endsWith(".json")).sort()) {
      const id = f.replace(/\.json$/, "");
      try {
        const t = parseTemplate(JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, f), "utf8")), f);
        const i = out.findIndex((x) => x.id === id);
        const row = { id, name: t.name, kind: t.source.kind === "reference" ? "레퍼런스" : t.source.kind === "builtin" ? "기본(수정본)" : "직접 만듦" };
        if (i >= 0) out[i] = row;
        else out.push(row);
      } catch (e) {
        out.push({ id, name: "(형식 오류)", kind: "?", error: (e as Error).message });
      }
    }
  }
  return out;
}

/** 사람이 읽는 요약. */
export function describeTemplate(t: TemplateT): string {
  const sec = t.structure.sections.map((s) => `${ROLE_NAMES[s.role]} ${Math.round(s.ratio * t.structure.targetSeconds)}초`).join(" → ");
  const shots = t.visuals.shotMix.map((s) => `${SHOT_NAMES[s.kind]} ${Math.round(s.share * 100)}%`).join(" · ");
  return [
    `📐 ${t.name} (${t.id}) — ${t.description}`,
    `   구성: ${sec} (목표 ${t.structure.targetSeconds}초)`,
    `   컷: 평균 ${t.cuts.averageSeconds}초 (${t.cuts.minSeconds}~${t.cuts.maxSeconds}초) · 문장당 ${t.cuts.perSentence[0]}~${t.cuts.perSentence[1]}컷`,
    `   말: ${t.speech.mode === "voice" ? `AI 목소리 · 1초에 ${t.speech.syllablesPerSecond ?? "-"}글자 · ${t.speech.tone}` : `목소리 없음(자막+음악) · ${t.speech.tone}`}`,
    `   자막: ${t.render.sub.font} 글꼴 ${t.render.sub.size}px · 최대 ${t.subtitles.maxLines}줄 · 한 줄 ${t.render.maxChars}자 · 화면 위에서 ${Math.round(t.subtitles.centerY * 100)}%`,
    `   장면: ${shots}`,
    `   음악: ${t.audio.bgm.use ? t.audio.bgm.style : "없음"} · 전환 효과 ${t.render.transitions ? "있음" : "없음(하드컷)"}`,
  ].join("\n");
}

// ── 3-3 프로젝트에 템플릿 적용
type Meta = { template?: string; look?: { preset?: string; voice?: boolean } };

/** 프로젝트가 고른 템플릿(없으면 null — 예전 방식 그대로). */
export function projectTemplate(meta: Meta): TemplateT | null {
  return meta.template ? loadTemplate(meta.template) : null;
}

/** 목소리 사용 여부: 사용자가 voice-on/off 로 정했으면 그것, 아니면 템플릿, 둘 다 없으면 사용. */
export function voiceOn(meta: Meta): boolean {
  if (meta.look?.voice !== undefined) return meta.look.voice !== false;
  const t = projectTemplate(meta);
  return t ? t.speech.mode === "voice" : true;
}

/** 한 문장 예상 길이 계산에 쓰는 말 빠르기(1초 글자 수). */
export function charsPerSecond(t: TemplateT | null): number {
  return t?.speech.syllablesPerSecond ?? 5.5;
}

/** ② 스크립트 AI에게 덧붙일 템플릿 지시. */
export function scriptGuide(t: TemplateT): string {
  const cps = charsPerSecond(t);
  const voiceless = t.speech.mode === "none";
  // 목소리 없는 영상은 글을 읽는 속도(1초 약 4글자)로 분량을 잡는다.
  const rate = voiceless ? 4 : cps;
  const total = Math.round(t.structure.targetSeconds * rate * (voiceless ? 0.8 : 0.85));
  const maxSentence = t.render.maxChars * t.subtitles.maxLines;
  const sec = t.structure.sections
    .map((s) => {
      const secs = Math.round(s.ratio * t.structure.targetSeconds);
      const part = s.role === "hook" ? "hook" : s.role === "cta" ? "cta" : "body";
      return `- ${ROLE_NAMES[s.role]}(section=${part}) 약 ${secs}초 · 약 ${Math.round(secs * rate)}자: ${s.guide}`;
    })
    .join("\n");
  return [
    `<템플릿 "${t.name}">`,
    "아래 템플릿 규칙이 기본 규칙(길이·문장 길이)보다 우선합니다. 세 버전 모두 이 구성을 따르고, 훅 방식만 서로 다르게 합니다.",
    `- 목표 길이 약 ${t.structure.targetSeconds}초 → 나레이션 글자 수 합계(공백 제외) 약 ${Math.round(total * 0.9)}~${Math.round(total * 1.1)}자`,
    `- 한 문장 ${maxSentence}자 이내(자막 ${t.subtitles.maxLines}줄 × 한 줄 ${t.render.maxChars}자)`,
    voiceless ? "- 목소리 없이 자막으로만 읽히는 영상입니다. 짧고 읽기 쉬운 글로 씁니다." : `- 말투: ${t.speech.tone}`,
    "구성:",
    sec,
    t.prompts.script.length ? "추가 규칙:\n" + t.prompts.script.map((r) => `- ${r}`).join("\n") : "",
    "</템플릿>",
  ]
    .filter(Boolean)
    .join("\n");
}

/** ③ 스토리보드 AI에게 덧붙일 템플릿 지시. */
export function storyboardGuide(t: TemplateT): string {
  const mix = t.visuals.shotMix.map((s) => `${SHOT_NAMES[s.kind]} ${Math.round(s.share * 100)}%`).join(", ");
  return [
    `<템플릿 "${t.name}">`,
    `- 장면 종류 비율 목표: ${mix}`,
    `- 색감·톤: ${t.visuals.color}`,
    t.render.transitions ? "- 전환 효과를 강조 지점에 적당히 씁니다." : "- 전환은 하드컷으로 합니다(transition = 하드컷).",
    t.render.bigOverlay ? "- 숫자·핵심어는 text_overlay 로 크게 띄웁니다." : "- text_overlay 는 꼭 필요할 때만 씁니다.",
    ...t.prompts.storyboard.map((r) => `- ${r}`),
    "</템플릿>",
  ].join("\n");
}
