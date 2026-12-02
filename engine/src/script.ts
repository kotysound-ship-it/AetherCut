import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { MODEL, confirmCost, getClient, logUsage, money } from "./claude.js";

// AI가 돌려줄 스크립트 형식(JSON). 화면·스토리보드에 바로 채울 수 있게 구조로 받는다(§11).
const Line = z.object({
  section: z.enum(["hook", "body", "cta"]),
  text: z.string().describe("나레이션 한 문장 = 자막 한 줄 = 한 화면"),
  highlight: z
    .string()
    .describe("자막에서 색으로 강조할 핵심 단어(문장 안에 그대로 있는 단어). 없으면 빈 문자열"),
});
const Version = z.object({
  label: z.string().describe("이 버전의 특징을 6~12자로. 예: 숫자형 훅, 반전형"),
  hook_type: z.enum(["질문", "반전", "숫자", "모르면 손해"]),
  lines: z.array(Line),
  why: z.string().describe("이 버전이 왜 반응이 좋을 것 같은지 한두 문장"),
});
const ScriptResult = z.object({
  versions: z.array(Version),
  fact_check: z
    .array(z.string())
    .describe("사실 확인이 필요한 주장 목록(건강·의학·금융·통계 등). 없으면 빈 배열"),
});
export type ScriptResultT = z.infer<typeof ScriptResult>;
type SavedScript = ScriptResultT & { createdAt: string; request: string; selected: number | null };

const SYSTEM = `당신은 한국어 숏폼(YouTube Shorts·Instagram Reels) 전문 작가입니다.
주어진 소재로 나레이션 스크립트를 서로 다른 훅 방식으로 정확히 3개 버전 작성합니다.

규칙
- 구조: hook(첫 1~2초) → body → cta(마지막 약 3초).
- 훅은 질문 / 반전 / 숫자 / "이거 모르면 손해" 중 하나로 시작하고, 세 버전은 서로 다른 훅 방식을 씁니다.
- 전체 길이 30~45초: 나레이션 글자 수 합계(공백 제외) 150~250자.
- 한 문장 = 한 화면 = 한 자막. 문장은 짧게, 한 문장 28자 이내(자막 두 줄, 한 줄 14자 기준).
- CTA는 저장·팔로우·댓글 유도 또는 다음 영상 예고.
- 말하듯 자연스러운 구어체. 이모지·해시태그는 넣지 않습니다(나레이션으로 읽히므로).
- 사실 정보(건강·의학·금융·통계)는 단정하지 말고, 확인이 필요한 주장은 fact_check 에 따로 적습니다.
- 실제 인물·브랜드를 비방하거나 저작권 있는 대사·가사를 인용하지 않습니다.`;

/** 소재 조사 메모(01_research.md)가 채워져 있으면 참고 자료로 넣는다. */
function researchNotes(projectDir: string): string {
  const file = path.join(projectDir, "01_research.md");
  if (!fs.existsSync(file)) return "";
  const text = fs.readFileSync(file, "utf8");
  return text.includes("(아직 비어 있음)") ? "" : text;
}

export async function generateScript(
  projectDir: string,
  request: string,
  autoYes: boolean,
): Promise<SavedScript | null> {
  const meta = JSON.parse(fs.readFileSync(path.join(projectDir, "project.json"), "utf8"));
  const notes = researchNotes(projectDir);
  const userText = [
    `소재: ${meta.name}`,
    request ? `추가 요청: ${request}` : "",
    notes ? `\n<소재 조사 메모>\n${notes}\n</소재 조사 메모>` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const client = getClient();
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: userText }];

  // 입력 분량(토큰)은 무료로 미리 셀 수 있다.
  const count = await client.messages.countTokens({ model: MODEL, system: SYSTEM, messages });
  const MAX_OUTPUT = 16000;
  const ok = await confirmCost({
    what: "스크립트 3개 버전 만들기",
    inputTokens: count.input_tokens + 400, // 응답 형식 안내분 여유
    outputLow: 2500,
    outputHigh: 7000,
    maxOutput: MAX_OUTPUT,
    autoYes,
  });
  if (!ok) {
    console.log("취소했습니다. 비용은 나가지 않았습니다.");
    return null;
  }

  console.log("✍️  스크립트를 쓰는 중… (30초~1분)");
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: MAX_OUTPUT,
    system: SYSTEM,
    messages,
    output_config: { effort: "medium", format: betaZodOutputFormat(ScriptResult) },
    // 안전 필터가 드물게 거절하면 서버가 자동으로 다른 모델로 다시 시도한다.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });

  const spent = logUsage({
    project: path.basename(projectDir),
    stage: "02_script",
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  });
  console.log(`   실제 사용: ${money(spent)}`);

  if (response.stop_reason === "refusal") {
    throw new Error(
      "AI가 이 소재로 스크립트 작성을 거절했습니다. 소재나 추가 요청을 바꿔 다시 시도해 주세요.",
    );
  }
  if (response.stop_reason === "max_tokens" || !response.parsed_output) {
    throw new Error("AI 응답이 중간에 끊겼습니다. 한 번 더 실행해 주세요.");
  }

  const saved: SavedScript = {
    createdAt: new Date().toISOString(),
    request,
    selected: null,
    ...response.parsed_output,
  };
  fs.writeFileSync(path.join(projectDir, "02_script.json"), JSON.stringify(saved, null, 2) + "\n");
  fs.writeFileSync(path.join(projectDir, "02_script.md"), renderMarkdown(meta.name, saved));
  return saved;
}

/** 공백 제외 글자 수와, 한국어 나레이션 기준 대략 길이(초당 약 5.5자). */
export function measure(lines: { text: string }[]) {
  const chars = lines.reduce((n, l) => n + l.text.replace(/\s/g, "").length, 0);
  return { chars, seconds: Math.round(chars / 5.5) };
}

const SECTION = { hook: "훅", body: "본문", cta: "마무리(CTA)" } as const;

export function renderMarkdown(name: string, data: SavedScript): string {
  const out: string[] = [`# ② 스크립트 — ${name}`, ""];
  if (data.selected) out.push(`> ✅ 선택된 버전: **${data.selected}번**`, "");
  else out.push("> 아직 선택 전입니다. 마음에 드는 버전 번호를 골라 주세요.", "");

  data.versions.forEach((v, i) => {
    const { chars, seconds } = measure(v.lines);
    const mark = data.selected === i + 1 ? " ✅" : "";
    const range = chars < 150 || chars > 250 ? " ⚠️ 기준(150~250자) 밖" : "";
    out.push(`## ${i + 1}번 — ${v.label} (${v.hook_type}형)${mark}`, "");
    out.push(`- 길이: 약 ${seconds}초 · ${chars}자${range}`);
    out.push(`- 기대 포인트: ${v.why}`, "");
    out.push("| # | 구간 | 나레이션 = 자막 | 강조 |", "|---|---|---|---|");
    v.lines.forEach((l, j) => {
      const warn = l.text.replace(/\s/g, "").length > 28 ? " ⚠️길다" : "";
      const text = l.text.replace(/\|/g, "\\|");
      out.push(`| ${j + 1} | ${SECTION[l.section]} | ${text}${warn} | ${l.highlight} |`);
    });
    out.push("");
  });

  if (data.fact_check.length) {
    out.push("## 🔎 사실 확인이 필요한 내용", "");
    for (const f of data.fact_check) out.push(`- ${f}`);
    out.push("");
  }
  return out.join("\n");
}

/** 사용자가 고른 버전을 기록한다(② 승인 게이트). */
export function pickVersion(projectDir: string, n: number) {
  const file = path.join(projectDir, "02_script.json");
  if (!fs.existsSync(file)) {
    throw new Error("아직 스크립트가 없습니다. 먼저 npm run script 를 실행해 주세요.");
  }
  const data = JSON.parse(fs.readFileSync(file, "utf8")) as SavedScript;
  if (!Number.isInteger(n) || n < 1 || n > data.versions.length) {
    throw new Error(`버전 번호는 1~${data.versions.length} 중에서 골라 주세요.`);
  }
  data.selected = n;
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
  const metaFile = path.join(projectDir, "project.json");
  const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  meta.stage = Math.max(meta.stage ?? 1, 3); // ② 승인 → 다음은 ③ 스토리보드
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + "\n");
  fs.writeFileSync(path.join(projectDir, "02_script.md"), renderMarkdown(meta.name, data));
  return data.versions[n - 1];
}
