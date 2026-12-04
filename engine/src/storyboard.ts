import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { askStructured } from "./claude.js";
import type { SavedScript } from "./script.js";
import { DEFAULT_SPEC } from "./spec.js";
import { charsPerSecond, projectTemplate, storyboardGuide, type TemplateT } from "./template.js";

// ── 시간 계산(코드가 함): 같은 입력이면 항상 같은 결과, 비용 없음.
// 나레이션 실제 길이는 ④ AI 목소리 단계(§14)에서 측정해 다시 맞춘다. 지금은 예상값.
const CHARS_PER_SEC = 5.5; // 한국어 나레이션 평균
const MIN_LINE_SEC = 1.2;
const MAX_CUT_SEC = 3; // §6: 3초 이상 같은 화면 금지

export function lineSeconds(text: string, cps: number = CHARS_PER_SEC): number {
  const chars = text.replace(/\s/g, "").length;
  return Math.max(MIN_LINE_SEC, chars / cps);
}

/** 문장 하나에 컷 몇 개. 템플릿이 있으면 그 평균 컷 길이·문장당 컷 수·최대 컷 길이를 따른다. */
export function cutsNeeded(seconds: number, t: TemplateT | null = null): number {
  if (!t) return Math.max(1, Math.ceil(seconds / MAX_CUT_SEC - 1e-9));
  const [lo, hi] = t.cuts.perSentence;
  let n = Math.min(hi, Math.max(lo, Math.round(seconds / t.cuts.averageSeconds)));
  while (seconds / n > t.cuts.maxSeconds + 1e-9) n++; // 최대 컷 길이는 반드시 지킨다
  return Math.max(1, n);
}

/** 자막을 화면에 맞게 줄바꿈한다(한 줄 최대 14자, 띄어쓰기 기준). */
export function wrapSubtitle(text: string, max: number = DEFAULT_SPEC.subtitle.maxCharsPerLine): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= max || !cur) cur = next;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

// ── AI가 채울 부분: 컷별 화면 계획
const TRANSITIONS = ["하드컷", "줌인", "줌아웃", "스와이프", "페이드"] as const;
const CutPlan = z.object({
  visual: z.string().describe("화면에 보일 장면 설명(한국어, 한 문장)"),
  broll_en: z
    .array(z.string())
    .describe("무료 스톡 영상 사이트(Pexels 등) 검색용 영어 키워드 2~3개. 짧은 구문"),
  transition: z.enum(TRANSITIONS).describe("이 컷으로 들어올 때의 전환"),
  sfx: z.string().describe("이 컷 시작에 넣을 효과음(예: 휙, 띵, 딸깍). 없으면 빈 문자열"),
  text_overlay: z
    .string()
    .describe("자막 외에 화면에 크게 띄울 짧은 글자(예: 숫자 '1'). 없으면 빈 문자열"),
});
const LinePlan = z.object({ line: z.number().int(), cuts: z.array(CutPlan) });
const StoryboardPlan = z.object({ lines: z.array(LinePlan) });
type CutPlanT = z.infer<typeof CutPlan>;

const SYSTEM = `당신은 한국어 숏폼(9:16 세로) 영상 편집자입니다.
나레이션 문장별로 정해진 개수의 컷을 계획합니다. 각 문장에 적힌 "컷 수"를 정확히 지킵니다.

규칙
- 실제 촬영 없이 무료 스톡 영상(Pexels 등)만으로 만들 수 있는 장면으로 계획합니다.
- 유명인·캐릭터·브랜드 로고·방송/영화 장면이 필요한 장면은 쓰지 않습니다.
- 첫 컷(훅)은 시선을 확 끄는 강한 장면으로, 전환은 하드컷 위주로 빠르게.
- 같은 문장 안에서 컷이 여러 개면 서로 다른 장면(각도·피사체)으로 바꿉니다.
- 효과음은 강조 지점에만 드물게(전체의 1/3 이하).
- broll_en 은 실제 스톡 사이트에서 검색이 잘 되는 일반적인 영어 표현으로 씁니다.
- 세로 화면 위·아래 15%는 플랫폼 버튼이 가리므로, text_overlay 는 화면 가운데에 둔다고 가정합니다.`;

export type Cut = CutPlanT & {
  index: number;
  line: number;
  section: string;
  start: number;
  end: number;
  subtitle: string[]; // 줄바꿈된 자막(같은 문장의 컷끼리 공유)
  highlight: string;
};

export type Storyboard = {
  createdAt: string;
  scriptVersion: number;
  estimated: boolean; // true = 예상 시간, false = ④ 실제 음성 길이로 맞춤
  totalSeconds: number;
  cuts: Cut[];
};

const round = (n: number) => Math.round(n * 100) / 100;

/** 대본 + AI 계획 → 시간이 붙은 컷 목록. AI가 컷 수를 틀려도 여기서 맞춘다. */
export function assemble(
  lines: SavedScript["versions"][number]["lines"],
  plan: z.infer<typeof StoryboardPlan>,
  scriptVersion: number,
  tpl: TemplateT | null = null,
): Storyboard {
  const cuts: Cut[] = [];
  let t = 0;
  lines.forEach((l, i) => {
    const sec = lineSeconds(l.text, charsPerSecond(tpl));
    const n = cutsNeeded(sec, tpl);
    const planned = plan.lines.find((p) => p.line === i + 1)?.cuts ?? [];
    const fallback: CutPlanT = {
      visual: "(장면 미정)",
      broll_en: [],
      transition: "하드컷",
      sfx: "",
      text_overlay: "",
    };
    for (let k = 0; k < n; k++) {
      // AI가 컷을 모자라게 주면 마지막 컷을 "다른 각도"로 재사용(효과음은 반복하지 않음).
      const reused = planned[k] === undefined && planned.length > 0;
      const base = planned[k] ?? planned[planned.length - 1] ?? fallback;
      const p: CutPlanT = reused
        ? { ...base, visual: `${base.visual} (다른 각도)`, sfx: "", transition: "하드컷" }
        : base;
      const start = t + (sec * k) / n;
      const end = t + (sec * (k + 1)) / n;
      cuts.push({
        ...p,
        index: cuts.length + 1,
        line: i + 1,
        section: l.section,
        start: round(start),
        end: round(end),
        subtitle: wrapSubtitle(l.text, tpl?.render.maxChars),
        highlight: l.highlight,
      });
    }
    t += sec;
  });
  return {
    createdAt: new Date().toISOString(),
    scriptVersion,
    estimated: true,
    totalSeconds: round(t),
    cuts,
  };
}

function readSelectedScript(projectDir: string) {
  const file = path.join(projectDir, "02_script.json");
  if (!fs.existsSync(file)) throw new Error("아직 스크립트가 없습니다. 먼저 npm run script 를 실행해 주세요.");
  const data = JSON.parse(fs.readFileSync(file, "utf8")) as SavedScript;
  if (!data.selected) {
    throw new Error("스크립트 버전을 아직 고르지 않았습니다. 먼저 npm run pick 으로 골라 주세요.");
  }
  return { version: data.selected, script: data.versions[data.selected - 1]! };
}

function meta3d(projectDir: string): boolean {
  try {
    return Boolean(JSON.parse(fs.readFileSync(path.join(projectDir, "project.json"), "utf8")).anim3d);
  } catch {
    return false;
  }
}

export async function generateStoryboard(projectDir: string, request: string, autoYes: boolean) {
  const meta = JSON.parse(fs.readFileSync(path.join(projectDir, "project.json"), "utf8"));
  const { version, script } = readSelectedScript(projectDir);
  const t = projectTemplate(meta);

  const table = script.lines
    .map((l, i) => {
      const sec = lineSeconds(l.text, charsPerSecond(t));
      return `${i + 1}. [${l.section}] "${l.text}" — 약 ${sec.toFixed(1)}초, 컷 수 ${cutsNeeded(sec, t)}`;
    })
    .join("\n");
  const userText = [
    `소재: ${meta.name}`,
    request ? `추가 요청: ${request}` : "",
    t ? `\n${storyboardGuide(t)}` : "",
    `\n나레이션 문장(번호 = line):\n${table}`,
  ]
    .filter(Boolean)
    .join("\n");

  const plan = await askStructured({
    what: "스토리보드(컷 계획) 만들기",
    // 3D 애니메이션 프로젝트(anim.ts): 스톡 영상 대신 캐릭터가 나오는 3D 장면으로 계획한다
    system: meta3d(projectDir)
      ? SYSTEM.replace("- 실제 촬영 없이 무료 스톡 영상(Pexels 등)만으로 만들 수 있는 장면으로 계획합니다.", "- 이 영상은 전체를 AI 3D 애니메이션으로 만듭니다. 귀엽고 표정 있는 오리지널 3D 캐릭터가 등장해 문장 내용을 연기하는 장면으로 계획합니다(visual 에 캐릭터·행동·배경을 구체적으로).")
      : SYSTEM,
    userText,
    schema: StoryboardPlan,
    outputLow: 2000,
    outputHigh: 6000,
    project: path.basename(projectDir),
    stage: "03_storyboard",
    autoYes,
    waitingMessage: "🎬 컷을 나누는 중… (30초~1분)",
  });
  if (!plan) return null;

  const board = assemble(script.lines, plan, version, t);
  fs.writeFileSync(path.join(projectDir, "03_storyboard.json"), JSON.stringify(board, null, 2) + "\n");
  fs.writeFileSync(path.join(projectDir, "03_storyboard.md"), renderStoryboard(meta.name, board));
  return board;
}

const SECTION: Record<string, string> = { hook: "훅", body: "본문", cta: "CTA" };
const esc = (s: string) => s.replace(/\|/g, "\\|");

export function renderStoryboard(name: string, b: Storyboard): string {
  const avg = b.totalSeconds / b.cuts.length;
  const out = [
    `# ③ 스토리보드 — ${name}`,
    "",
    `- 스크립트 ${b.scriptVersion}번 기준 · 컷 ${b.cuts.length}개 · 약 ${b.totalSeconds.toFixed(1)}초 · 평균 컷 ${avg.toFixed(1)}초`,
    b.estimated
      ? "- ⏱ 시간은 **예상값**입니다. ④ AI 목소리를 만든 뒤 실제 말 길이에 맞춰 자동으로 다시 맞춰집니다."
      : "- ⏱ 시간은 AI 목소리의 **실제 말 길이**에 맞춘 값입니다.",
    "",
    "| 컷 | 시간 | 구간 | 화면 | 자막 | 전환 | B-roll 검색어 | 효과음 |",
    "|---|---|---|---|---|---|---|---|",
  ];
  let prevLine = 0;
  for (const c of b.cuts) {
    // 같은 문장이 여러 컷에 걸치면 자막은 첫 컷에만 적는다(화면에는 계속 보임).
    const tooTall = c.subtitle.length > 2 ? " ⚠️3줄" : "";
    const sub = c.line === prevLine ? "〃" : c.subtitle.map(esc).join("<br>") + tooTall;
    prevLine = c.line;
    const visual = esc(c.visual) + (c.text_overlay ? `<br>🔤 "${esc(c.text_overlay)}"` : "");
    out.push(
      `| ${c.index} | ${c.start.toFixed(1)}–${c.end.toFixed(1)}s | ${SECTION[c.section] ?? c.section} | ${visual} | ${sub} | ${c.transition} | ${c.broll_en.map(esc).join(", ")} | ${esc(c.sfx) || "—"} |`,
    );
  }
  out.push("");
  return out.join("\n");
}
