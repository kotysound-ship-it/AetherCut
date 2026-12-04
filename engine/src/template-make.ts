import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { askStructured } from "./claude.js";
import { cleanName } from "./project.js";
import { REFERENCES_DIR, type Analysis } from "./rea.js";
import {
  builtinTemplate,
  ROLE_NAMES,
  SCHEMA_VERSION,
  SectionRole,
  ShotKind,
  SHOT_NAMES,
  Template,
  type TemplateT,
} from "./template.js";

// 3-2 레퍼런스 분석 → 템플릿.
// 숫자(길이·컷·말 빠르기·자막 위치·크기·장면 비율)는 프로그램이 분석 값에서 바로 채운다(무료).
// 글로 된 규칙(구간 지시·말투·AI 지시문·자막 모양 선택)은 Claude가 "주제와 상관없는 일반 규칙"으로 다듬는다(유료, 승인 후).
// 마지막에 레퍼런스 대사·자막 문장이 섞였는지 자동 검사해 걸러낸다(§12).

const round = (x: number, d = 100) => Math.round(x * d) / d;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
};
const norm = (s: string) => s.toLowerCase().replace(/[^가-힣a-z0-9]/g, "");

export function loadAnalysis(name: string): { dir: string; analysis: Analysis } {
  const direct = path.join(REFERENCES_DIR, cleanName(name));
  let dir = fs.existsSync(path.join(direct, "analysis.json")) ? direct : "";
  if (!dir && fs.existsSync(REFERENCES_DIR)) {
    const want = cleanName(name);
    const hit = fs
      .readdirSync(REFERENCES_DIR)
      .filter((d) => fs.existsSync(path.join(REFERENCES_DIR, d, "analysis.json")))
      .find((d) => d.normalize("NFC").includes(want.normalize("NFC")));
    if (hit) dir = path.join(REFERENCES_DIR, hit);
  }
  if (!dir) {
    const have = fs.existsSync(REFERENCES_DIR) ? fs.readdirSync(REFERENCES_DIR).filter((d) => fs.existsSync(path.join(REFERENCES_DIR, d, "analysis.json"))) : [];
    throw new Error(`"${name}" 레퍼런스 분석이 없습니다. 먼저 npm run rea 로 분석해 주세요. 지금 있는 분석: ${have.join(", ") || "(없음)"}`);
  }
  return { dir, analysis: JSON.parse(fs.readFileSync(path.join(dir, "analysis.json"), "utf8")) as Analysis };
}

const KIND_KEY: Record<string, z.infer<typeof ShotKind>> = Object.fromEntries(
  Object.entries(SHOT_NAMES).map(([k, v]) => [v, k as z.infer<typeof ShotKind>]),
);

// ── 1) 숫자 칸: 분석 값에서 바로
export function measuredParts(a: Analysis) {
  const dur = a.source.duration;
  const sp = a.speech?.stats ?? null;
  const cap = "unsupported" in a.captions ? null : a.captions;
  const capStats = cap?.stats ?? null;
  const speechCaps = cap?.items.filter((c) => c.kind === "말 자막" || (c.kind === null && c.position !== "위")) ?? [];

  // 문장(말 자막) 하나에 컷 몇 개가 걸치는지
  const perSentence = speechCaps.map((c) => a.cuts.filter((k) => k.end > c.start + 0.2 && k.start < c.end - 0.2).length).filter((n) => n > 0);
  const ps: [number, number] = perSentence.length
    ? [clamp(Math.min(...perSentence), 1, 4), clamp(Math.max(...perSentence), 1, 4)]
    : [1, 2];

  // 자막 바뀌는 단위: 자막 하나가 짧게 떠 있고 글자가 적을수록 단어·구절 단위
  const capSeconds = capStats?.medianSeconds ?? 3;
  const capChars = capStats ? capStats.averageCharsPerLine * capStats.averageLines : 15;
  const unit = capSeconds < 0.9 || capChars <= 4 ? "word" : capSeconds < 1.8 || capChars <= 9 ? "phrase" : "sentence";

  // 렌더 칸: 우리 렌더 영상으로 맞춘 환산(글자 크기 ≈ 글자 상자 높이 × 0.86, 한 줄 글자 수 ≈ 띄어쓰기 뺀 최대 × 1.25)
  const lineH = capStats?.lineHeight ?? 0.04;
  const bottoms = speechCaps.map((c) => c.y + c.h);
  const bottomRatio = bottoms.length ? 1 - median(bottoms) : 0.25;

  // 첫 화면 제목: 1초 안에 뜨는 "문구"
  const titleCap = cap?.items.find((c) => c.start <= 1 && c.kind !== "말 자막" && c.kind !== null);

  const shots = a.ai?.shots ?? [];
  const counts = new Map<z.infer<typeof ShotKind>, number>();
  for (const s of shots) {
    const k = KIND_KEY[s.kind] ?? "other";
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const shotMix = [...counts]
    .sort((x, y) => y[1] - x[1])
    .map(([kind, n]) => ({ kind, share: round(n / shots.length) }));

  return {
    targetSeconds: Math.round(clamp(dur, 10, 180)),
    cuts: {
      averageSeconds: round(clamp(a.stats.average, 0.5, 10)),
      minSeconds: round(clamp(a.stats.shortest, 0.3, 10)),
      maxSeconds: round(clamp(a.stats.longest, 0.5, 15)),
      perSentence: ps,
    },
    speech: {
      mode: (sp ? "voice" : "none") as "voice" | "none",
      firstWordAt: sp ? round(clamp(sp.firstWordAt, 0, 5)) : 0,
      syllablesPerSecond: sp ? round(clamp(sp.syllablesPerSecond, 2, 10), 10) : null,
      pauseSeconds: sp?.pausesMeasured && sp.pauses ? round(clamp(sp.averagePause, 0, 2)) : null,
      voiceSpeed: sp ? round(clamp(sp.syllablesPerSecond / 5.5, 0.85, 1.2)) : 1,
    },
    subtitles: {
      unit: unit as "word" | "phrase" | "sentence",
      maxLines: capStats ? clamp(Math.max(...speechCaps.map((c) => c.lines), 1), 1, 4) : 2,
      centerY: capStats?.mainCenterY ?? 0.7,
      lineHeightRatio: round(clamp(lineH, 0.01, 0.12), 1000),
      offsetSeconds: round(clamp(capStats?.offset ?? 0, -1, 1)),
      phrases: (capStats?.phrases ?? 0) > (titleCap ? 1 : 0),
    },
    title: { use: Boolean(titleCap), seconds: titleCap ? round(clamp(titleCap.end - titleCap.start, 0, 6)) : 0 },
    shotMix,
    render: {
      size: Math.round(clamp(lineH * 1920 * 0.86, 30, 140)),
      maxChars: Math.round(clamp((capStats?.maxCharsPerLine ?? 14) * 1.25, 6, 30)),
      bottomRatio: round(clamp(bottomRatio, 0.15, 0.85)),
      bottomTooLow: bottomRatio < 0.15,
    },
    sectionsFromAi: (a.ai?.structure ?? []).map((p) => ({ part: p.part, ratio: (p.end - p.start) / dur })),
  };
}

// ── 2) 글 칸: Claude 가 일반 규칙으로
const Writing = z.object({
  name: z.string().describe("템플릿 이름 8~20자. 레퍼런스 주제·채널명 말고 스타일로. 예: 숫자 정보형 빠른 컷"),
  description: z.string().describe("어떤 영상에 맞는 템플릿인지 1~2문장(주제 언급 없이)"),
  sections: z
    .array(
      z.object({
        role: SectionRole,
        ratio: z.number().describe("0~1, 모두 더해 1"),
        guide: z.string().describe("이 구간에서 할 일. 어떤 주제에도 쓸 수 있는 일반 지시 15~60자. 레퍼런스의 소재·대사 금지"),
      }),
    )
    .describe("주어진 구성을 2~6개 역할로 묶은 것"),
  tone: z.string().describe("말투 4~20자. 예: 빠르고 또렷한 존댓말"),
  color: z.string().describe("색감·톤 일반 설명 30자 이내(특정 장면 묘사 말고)"),
  graphicsNote: z.string().describe("덧붙인 그래픽 30자 이내. 없으면 없음"),
  emoji: z.boolean(),
  bgmStyle: z.string().describe("배경음악 검색어(영어 2~3단어). 예: upbeat energetic, lofi chill, acoustic happy"),
  scriptRules: z.array(z.string()).describe("스크립트 AI에게 줄 규칙 4~8개, 각 60자 이내. 숫자로 구체적으로, 주제 무관"),
  storyboardRules: z.array(z.string()).describe("스토리보드(장면 고르기) AI에게 줄 규칙 3~6개, 각 60자 이내"),
  subtitleLook: z.object({
    font: z.enum(["round", "gothic", "hand"]).describe("round 둥근 · gothic 고딕 · hand 손글씨"),
    color: z.string().describe("#RRGGBB"),
    highlightColor: z.string().nullable().describe("강조 단어 색 #RRGGBB, 강조 안 하면 null"),
    stroke: z.boolean().describe("외곽선 있음"),
    shadow: z.boolean().describe("그림자 있음"),
    entrance: z.enum(["fade", "pop"]),
  }),
  titleLayout: z.enum(["tilted", "stack"]).describe("tilted 가운데 큰 제목+비스듬한 보조 / stack 왼쪽 정렬로 쌓기"),
  transitions: z.boolean().describe("하드컷 말고 전환 효과를 쓰는지(모르면 false)"),
});
type WritingT = z.infer<typeof Writing>;

const SYSTEM = `당신은 숏폼 편집 템플릿 설계자입니다.
레퍼런스 영상을 분석한 결과(숫자 + AI 해석)를 받아, 다른 주제의 새 영상에도 그대로 쓸 수 있는 "형식 규칙"으로 바꿉니다.

절대 규칙
- 레퍼런스의 소재·대사·자막 문장·고유명사를 쓰지 않습니다. 예: 레퍼런스가 엔진 이야기여도 '엔진'이라는 말은 나오면 안 됩니다.
- 규칙은 숫자로 구체적으로 씁니다(초, 글자 수, 개수).
- 분석에 없는 것은 지어내지 말고 무난한 기본값을 고릅니다.
- 레퍼런스의 약점(예: 장면이 말과 안 맞음, 오타)은 따라 하지 말고 반대로 규칙에 반영합니다.`;

function writingInput(a: Analysis, m: ReturnType<typeof measuredParts>): string {
  const ai = a.ai;
  const lines = [
    `길이 ${m.targetSeconds}초 · 컷 평균 ${m.cuts.averageSeconds}초(${m.cuts.minSeconds}~${m.cuts.maxSeconds}) · 문장당 컷 ${m.cuts.perSentence.join("~")}개`,
    m.speech.mode === "voice"
      ? `말: ${m.speech.firstWordAt}초 시작 · 1초에 ${m.speech.syllablesPerSecond}글자 · 쉼 ${m.speech.pauseSeconds ?? "측정 못함"}초`
      : "말: 없음(자막 + 음악만)",
    `자막: ${m.subtitles.unit} 단위 · 최대 ${m.subtitles.maxLines}줄 · 화면 위에서 ${Math.round(m.subtitles.centerY * 100)}% · 제목 문구 ${m.title.use ? `있음(${m.title.seconds}초)` : "없음"}`,
    `장면 비율: ${m.shotMix.map((s) => `${SHOT_NAMES[s.kind]} ${Math.round(s.share * 100)}%`).join(", ") || "모름"}`,
  ];
  if (ai) {
    lines.push(
      "",
      `AI 해석 — 훅 방식: ${ai.hook.method} (${ai.hook.why})`,
      "구성:",
      ...ai.structure.map((p) => `- ${p.part} ${p.start.toFixed(1)}~${p.end.toFixed(1)}초: ${p.summary}`),
      `색감: ${ai.style.color}`,
      `자막 모양: ${ai.style.subtitle}`,
      `그래픽: ${ai.style.graphics}`,
      `리듬: ${ai.style.pacing}`,
      "편집 규칙:",
      ...ai.recipe.map((r) => `- ${r}`),
      `주의: ${ai.caution}`,
    );
  } else lines.push("", "AI 해석 없음 — 숫자만 보고 무난하게 정해 주세요.");
  return lines.join("\n");
}

// ── 3) 레퍼런스 문장이 섞였는지 검사: 레퍼런스 대사·자막과 8글자 이상 똑같이 이어지면 걸러낸다.
export function leakChecker(a: Analysis) {
  const sources: string[] = [];
  if (a.speech) sources.push(norm(a.speech.text));
  if (a.link) sources.push(norm(a.link.title), norm(a.link.description)); // 링크 레퍼런스의 제목·설명 문장도 옮겨 쓰지 않게
  if (!("unsupported" in a.captions)) for (const c of a.captions.items) sources.push(norm(c.text));
  const all = sources.join("|");
  return (text: string): string | null => {
    const t = norm(text);
    for (let i = 0; i + 8 <= t.length; i++) {
      const piece = t.slice(i, i + 8);
      if (all.includes(piece)) return piece;
    }
    return null;
  };
}

function hex(c: string | null | undefined, fallback: string | null): string | null {
  return c && /^#[0-9a-fA-F]{6}$/.test(c) ? c : fallback;
}

/** 구성 비율을 정리: 같은 역할이 이어지면 합치고, 모두 더해 1이 되게. */
function tidySections(sections: { role: z.infer<typeof SectionRole>; ratio: number; guide: string }[]) {
  const merged: typeof sections = [];
  for (const s of sections) {
    const last = merged[merged.length - 1];
    if (last && last.role === s.role) {
      last.ratio += s.ratio;
      if (!last.guide.includes(s.guide)) last.guide = `${last.guide} / ${s.guide}`.slice(0, 200);
    } else merged.push({ ...s, ratio: Math.max(0.02, s.ratio) });
  }
  const sum = merged.reduce((x, s) => x + s.ratio, 0);
  let acc = 0;
  return merged.map((s, i) => {
    const r = i === merged.length - 1 ? round(1 - acc) : round(s.ratio / sum);
    acc += r;
    return { ...s, ratio: r };
  });
}

/** AI 없이 만들 때: 구간 이름으로 역할을 짐작하고, 지시는 역할별 기본 문장. */
function guessSections(parts: { part: string; ratio: number }[]) {
  const roleOf = (p: string): z.infer<typeof SectionRole> =>
    /훅|hook/i.test(p) ? "hook" : /문제|상황|맥락|소개/.test(p) ? "setup" : /반전|포인트/.test(p) ? "twist" : /정리|요약|결론/.test(p) ? "summary" : /마무리|행동|cta|댓글/i.test(p) ? "cta" : "body";
  const DEFAULT: Record<z.infer<typeof SectionRole>, string> = {
    hook: "첫 3초 안에 주제와 얻을 것을 한 문장으로 약속",
    setup: "왜 알아야 하는지 상황을 한 문장으로",
    body: "핵심 내용을 순서대로, 한 문장에 한 가지씩",
    twist: "예상 밖의 포인트 하나",
    summary: "한 문장으로 정리",
    cta: "질문 또는 저장·팔로우 요청으로 마무리",
  };
  if (!parts.length) {
    return [
      { role: "hook" as const, ratio: 0.1, guide: DEFAULT.hook },
      { role: "body" as const, ratio: 0.75, guide: DEFAULT.body },
      { role: "cta" as const, ratio: 0.15, guide: DEFAULT.cta },
    ];
  }
  return parts.map((p) => ({ role: roleOf(p.part), ratio: p.ratio, guide: DEFAULT[roleOf(p.part)] }));
}

export async function makeTemplate(refName: string, templateName: string | undefined, opts: { ai: boolean; autoYes: boolean }) {
  const { analysis: a } = loadAnalysis(refName);
  const m = measuredParts(a);
  const base = builtinTemplate(m.speech.mode === "none" ? "minimal" : m.cuts.averageSeconds < 2.2 ? "punchy" : "vlog");

  let w: WritingT | null = null;
  if (opts.ai) {
    w = await askStructured<WritingT>({
      what: "레퍼런스 → 템플릿 규칙 다듬기",
      system: SYSTEM,
      userText: writingInput(a, m),
      schema: Writing,
      outputLow: 700,
      outputHigh: 1500,
      project: `reference:${a.name}`,
      stage: "template_make",
      autoYes: opts.autoYes,
      waitingMessage: "📐 템플릿 규칙을 정리하는 중… (10~30초)",
    });
    if (!w) return null;
  }

  // 레퍼런스 문장이 섞인 글은 버리고 알려 준다.
  const leak = leakChecker(a);
  const removed: string[] = [];
  const clean = (s: string, fallback: string) => {
    const hit = leak(s);
    if (hit) {
      removed.push(s);
      return fallback;
    }
    return s;
  };
  const cleanList = (xs: string[]) => xs.filter((s) => (leak(s) ? (removed.push(s), false) : true)).map((s) => s.slice(0, 200)).slice(0, 12);

  const sections = tidySections(
    w
      ? w.sections.map((s) => ({ role: s.role, ratio: s.ratio, guide: clean(s.guide, guessSections([{ part: ROLE_NAMES[s.role], ratio: 1 }])[0]!.guide).slice(0, 200) }))
      : guessSections(m.sectionsFromAi),
  );

  const id = cleanName(templateName || (w?.name ?? `${a.name} 템플릿`));
  const look = w?.subtitleLook;
  const render = structuredClone(base.render);
  render.maxChars = m.render.maxChars;
  render.sub.size = m.render.size;
  render.sub.bottomRatio = m.render.bottomRatio;
  if (look) {
    render.sub.font = look.font;
    render.sub.color = hex(look.color, render.sub.color)!;
    render.sub.highlightColor = hex(look.highlightColor, null);
    render.sub.stroke = look.stroke ? Math.max(6, Math.round(m.render.size / 9)) : 0;
    render.sub.shadow = look.shadow ? "0 4px 14px rgba(0,0,0,0.45)" : "none";
    render.sub.entrance = look.entrance;
    render.title.layout = w!.titleLayout;
    render.title.mainFont = look.font;
    render.title.subFont = look.font;
    render.transitions = w!.transitions;
  }

  const t: TemplateT = Template.parse({
    schemaVersion: SCHEMA_VERSION,
    id,
    name: clean(w?.name ?? `${a.name} 스타일`, `${a.name} 스타일`).slice(0, 40),
    description: clean(w?.description ?? "레퍼런스 분석 숫자로 만든 템플릿", "레퍼런스 분석으로 만든 템플릿").slice(0, 300),
    createdAt: new Date().toISOString(),
    source: { kind: "reference", reference: a.name, referenceSeconds: round(a.source.duration, 10) },
    structure: { targetSeconds: m.targetSeconds, sections },
    cuts: m.cuts,
    speech: {
      mode: m.speech.mode,
      firstWordAt: m.speech.firstWordAt,
      syllablesPerSecond: m.speech.syllablesPerSecond,
      pauseSeconds: m.speech.pauseSeconds,
      tone: clean(w?.tone ?? base.speech.tone, base.speech.tone).slice(0, 80),
    },
    subtitles: m.subtitles,
    title: m.title,
    visuals: {
      shotMix: m.shotMix.length ? m.shotMix : base.visuals.shotMix,
      color: clean(w?.color ?? base.visuals.color, base.visuals.color).slice(0, 120),
      graphics: { emoji: w?.emoji ?? base.visuals.graphics.emoji, note: clean(w?.graphicsNote ?? base.visuals.graphics.note, "없음").slice(0, 120) },
    },
    audio: {
      bgm: { use: true, style: (w?.bgmStyle ?? base.audio.bgm.style).slice(0, 60), loudnessLufs: -16, volumeUnderVoice: 0.2 },
      voiceSpeed: m.speech.voiceSpeed,
    },
    prompts: {
      script: w ? cleanList(w.scriptRules) : cleanList(a.ai?.recipe ?? base.prompts.script),
      storyboard: w ? cleanList(w.storyboardRules) : base.prompts.storyboard,
    },
    render,
  });
  return { template: t, removed, bottomTooLow: m.render.bottomTooLow };
}
