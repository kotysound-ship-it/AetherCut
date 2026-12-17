import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { askStructured } from "./claude.js";
import { pickVersion, type SavedScript } from "./script.js";

/**
 * 개선 #24: 사용자가 직접 쓴 스크립트 파일을 넣어 스크립트 버전으로 쓴다.
 * - 읽는 파일: .txt .md (UTF-8·한글 윈도우 EUC-KR 모두), .docx .doc .rtf .odt (macOS 내장 textutil 로 글자만 꺼냄)
 * - as-is(무료): 줄바꿈·문장 끝(. ? !)을 기준으로 자막 한 줄(28자 이내)씩 나눈다. 첫 문장 = 훅, 마지막 문장 = 마무리.
 * - ai(유료, 승인 후): Claude가 원문 단어를 최대한 그대로 두고 자막 줄 나누기·구간·강조 단어·이모지·첫 화면 제목만 정한다.
 * 결과는 02_script.json 에 새 버전으로 덧붙이고 그 버전을 고른 상태로 둔다(기존 버전은 그대로 남음).
 */

export const SCRIPT_FILE_EXT = ["txt", "md", "markdown", "docx", "doc", "rtf", "odt"];
const MAX_LINE = 28; // 공백 제외, 자막 두 줄(한 줄 14자) 기준

export function readScriptFile(file: string): string {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error("스크립트 파일을 찾을 수 없습니다.");
  if (fs.statSync(file).size > 2_000_000) throw new Error("스크립트 파일이 너무 큽니다(2MB 이하).");
  const ext = path.extname(file).slice(1).toLowerCase();
  if (!SCRIPT_FILE_EXT.includes(ext)) {
    throw new Error(`읽을 수 있는 파일: ${SCRIPT_FILE_EXT.map((e) => "." + e).join(" ")} (한글 .hwp·PDF는 내용을 복사해 메모장(.txt)이나 워드에 붙여 저장해 주세요)`);
  }
  let text: string;
  if (["txt", "md", "markdown"].includes(ext)) {
    const buf = fs.readFileSync(file);
    text = new TextDecoder("utf-8").decode(buf);
    // 윈도우 메모장 등에서 저장한 한글(EUC-KR/CP949)은 UTF-8로 읽으면 깨진다 → 다시 읽기
    if (text.includes("\uFFFD")) text = new TextDecoder("euc-kr").decode(buf);
  } else {
    try {
      text = execFileSync("/usr/bin/textutil", ["-convert", "txt", "-stdout", "-encoding", "UTF-8", file], { maxBuffer: 20_000_000 }).toString("utf8");
    } catch {
      throw new Error(`${path.basename(file)}: 문서를 열 수 없습니다. 워드에서 .docx 로 다시 저장하거나 .txt 로 저장해 주세요.`);
    }
  }
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/** 제목·목록 기호·[훅] 같은 표시를 걷어 낸 문단들. 구간 표시가 있으면 함께 돌려준다. */
type Para = { text: string; section?: "hook" | "body" | "cta" };
function paragraphs(raw: string): Para[] {
  const out: Para[] = [];
  let section: Para["section"];
  for (let line of raw.split("\n")) {
    line = line.trim();
    if (!line || /^(-{3,}|\*{3,}|_{3,}|```)/.test(line)) continue;
    // 구간 표시: "훅", "[본문]", "## 마무리(CTA)", "CTA:" 등
    const mark = line.match(/^[#\s[(【<]*(훅|hook|도입|오프닝|본문|body|내용|마무리|cta|엔딩|클로징)[\s\])】>:：]*(?:\(cta\))?[\s\])】>:：]*/i);
    if (mark) {
      const w = mark[1]!.toLowerCase();
      section = /훅|hook|도입|오프닝/.test(w) ? "hook" : /본문|body|내용/.test(w) ? "body" : "cta";
      line = line.slice(mark[0].length).trim();
      if (!line) continue;
    }
    if (/^#+\s/.test(line)) continue; // 마크다운 제목줄(# 제목)은 읽지 않는 글
    line = line
      .replace(/^(?:[-*•·▶►]|\d+[.)]|\(\d+\))\s+/, "")
      .replace(/^(?:나레이션|내레이션|NA|N|자막)\s*[:：]\s*/i, "")
      .replace(/\*\*|__|`/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (line) out.push({ text: line, section });
  }
  return out;
}

const len = (s: string) => s.replace(/\s/g, "").length;

/** 긴 문장을 28자 이내 조각으로: 문장 끝 → 쉼표 → 띄어쓰기 순서로 자른다. */
function splitLong(text: string): string[] {
  if (len(text) <= MAX_LINE) return [text];
  const sentences = text.split(/(?<=[.?!。？！…~]|[다요죠까네]\.)\s+/).filter(Boolean);
  if (sentences.length > 1) return sentences.flatMap(splitLong);
  const commas = text.split(/(?<=[,，])\s+/).filter(Boolean);
  if (commas.length > 1) return merge(commas).flatMap(splitLong);
  // 띄어쓰기 기준으로 반쯤에서 자르기
  const words = text.split(" ");
  if (words.length < 2) return [text];
  let best = 1;
  let bestGap = Infinity;
  for (let i = 1; i < words.length; i++) {
    const gap = Math.abs(len(words.slice(0, i).join(" ")) - len(words.slice(i).join(" ")));
    if (gap < bestGap) [best, bestGap] = [i, gap];
  }
  return [words.slice(0, best).join(" "), words.slice(best).join(" ")].flatMap(splitLong);
}
/** 너무 짧게 잘린 조각은 앞 조각과 합친다(28자 안에서). */
function merge(parts: string[]): string[] {
  const out: string[] = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (last !== undefined && (len(last) < 10 || len(p) < 10) && len(last) + len(p) <= MAX_LINE) out[out.length - 1] = `${last} ${p}`;
    else out.push(p);
  }
  return out;
}

const short12 = (s: string) => {
  const t = s.replace(/[.?!,…~]+$/g, "").trim();
  if ([...t].length <= 12) return t;
  const cut = [...t].slice(0, 13).join("");
  const sp = cut.lastIndexOf(" ");
  return (sp > 3 ? cut.slice(0, sp) : [...t].slice(0, 12).join("")).trim(); // 낱말 중간에서 자르지 않기
};

type Line = { section: "hook" | "body" | "cta"; text: string; highlight: string; emoji: string };
type Version = SavedScript["versions"][number];

function asIsVersion(raw: string, label: string): Version {
  const paras = paragraphs(raw);
  const lines: Line[] = [];
  for (const p of paras) for (const t of splitLong(p.text)) lines.push({ section: p.section ?? "body", text: t, highlight: "", emoji: "" });
  if (!lines.length) throw new Error("파일에 글자가 없습니다.");
  if (lines.length > 80) throw new Error(`문장이 ${lines.length}개로 너무 많습니다(숏폼 스크립트는 보통 10~20문장). 쓸 부분만 남겨 다시 넣어 주세요.`);
  // 구간 표시가 없던 파일: 첫 문장 = 훅, 마지막 문장 = 마무리
  if (!paras.some((p) => p.section)) {
    lines[0]!.section = "hook";
    if (lines.length > 2) lines[lines.length - 1]!.section = "cta";
  }
  return {
    label,
    hook_type: "직접 작성",
    title_main: short12(lines[0]!.text),
    title_sub: "",
    lines,
    why: "직접 쓴 스크립트를 그대로 넣었습니다(줄 나누기만 자동).",
  };
}

const AiLine = z.object({
  section: z.enum(["hook", "body", "cta"]),
  text: z.string().describe("나레이션 한 문장 = 자막 한 줄. 원문 표현 그대로, 공백 제외 28자 이내"),
  highlight: z.string().describe("자막에서 강조할 핵심 단어(text 안에 그대로 있는 단어). 없으면 빈 문자열"),
  emoji: z.string().describe("자막 끝 이모지 1개. 어울리지 않으면 빈 문자열"),
});
const AiResult = z.object({
  hook_type: z.enum(["질문", "반전", "숫자", "모르면 손해"]).describe("첫 문장이 가장 가까운 훅 방식"),
  title_main: z.string().describe("첫 화면 큰 제목. 첫 문장을 공백 포함 12자 이내로 줄임, 끝에 이모지 1개 가능"),
  title_sub: z.string().describe("큰 제목 위 보조 문구. 공백 포함 12자 이내"),
  lines: z.array(AiLine),
  fact_check: z.array(z.string()).describe("사실 확인이 필요한 주장(건강·의학·금융·통계). 없으면 빈 배열"),
});

const AI_SYSTEM = `당신은 한국어 숏폼(YouTube Shorts·Instagram Reels) 편집자입니다.
사용자가 직접 쓴 나레이션 스크립트를 받아, 내용과 말투는 바꾸지 않고 영상 자막 단위로만 정리합니다.

규칙
- 원문의 단어·어미·순서를 그대로 씁니다. 새 문장을 지어내거나 내용을 빼지 않습니다(맞춤법이 명백히 틀린 글자만 고침).
- 제목·장면 설명·촬영 지시·괄호 속 메모처럼 소리 내어 읽지 않을 부분은 나레이션에서 뺍니다.
- 한 문장 = 한 화면 = 한 자막. 공백 제외 28자를 넘으면 말이 자연스럽게 끊기는 곳에서 나눕니다.
- section: 첫 1~2문장 = hook, 마지막 CTA(저장·팔로우·댓글 유도, 다음 예고) = cta, 나머지 = body. 원문에 구간 표시가 있으면 따릅니다.
- text 에는 이모지·해시태그를 넣지 않습니다. 이모지는 emoji 칸에, 전체 문장의 절반 이하에만.
- 사실 정보는 고치지 말고, 확인이 필요하면 fact_check 에 적습니다.`;

export async function importScriptFile(projectDir: string, file: string, mode: "as-is" | "ai", autoYes: boolean) {
  const raw = readScriptFile(file);
  const name = path.basename(file);
  let version: Version;
  let facts: string[] = [];
  if (mode === "ai") {
    const text = paragraphs(raw).map((p) => p.text).join("\n");
    if (!text.trim()) throw new Error("파일에 글자가 없습니다.");
    if (text.length > 6000) throw new Error("스크립트가 너무 깁니다(6,000자 이하). 쓸 부분만 남겨 다시 넣어 주세요.");
    const r = await askStructured({
      what: "내 스크립트 자막 줄 정리",
      system: AI_SYSTEM,
      userText: `<내 스크립트 원문>\n${raw.slice(0, 8000)}\n</내 스크립트 원문>`,
      schema: AiResult,
      outputLow: 600,
      outputHigh: Math.min(6000, 800 + text.length * 3),
      project: path.basename(projectDir),
      stage: "02_script",
      autoYes,
      waitingMessage: "✍️  내 스크립트를 자막 줄로 정리하는 중… (10~30초)",
    });
    if (!r) return null;
    const lines = r.lines
      .map((l) => ({ ...l, text: l.text.trim(), highlight: l.text.includes(l.highlight) ? l.highlight : "" }))
      .filter((l) => l.text);
    if (!lines.length) throw new Error("정리된 문장이 없습니다. [그대로 넣기]로 다시 해 주세요.");
    version = {
      label: "내 스크립트(AI 정리)",
      hook_type: r.hook_type,
      title_main: r.title_main,
      title_sub: r.title_sub,
      lines,
      why: `직접 쓴 스크립트(${name})를 자막 줄로 정리했습니다. 내용은 원문 그대로입니다.`,
    };
    facts = r.fact_check;
  } else {
    version = asIsVersion(raw, "내 스크립트");
    version.why = `직접 쓴 스크립트(${name})를 그대로 넣었습니다(줄 나누기만 자동).`;
  }

  // 원본은 프로젝트 안에 보관(나중에 다시 넣거나 비교할 수 있게)
  const keep = path.join(projectDir, "assets", "my-script");
  fs.mkdirSync(keep, { recursive: true });
  fs.copyFileSync(file, path.join(keep, name));

  const jsonFile = path.join(projectDir, "02_script.json");
  const data: SavedScript = fs.existsSync(jsonFile)
    ? JSON.parse(fs.readFileSync(jsonFile, "utf8"))
    : { createdAt: new Date().toISOString(), request: "", selected: null, versions: [], fact_check: [] };
  data.versions.push(version);
  for (const f of facts) if (!data.fact_check.includes(f)) data.fact_check.push(f);
  fs.writeFileSync(jsonFile, JSON.stringify(data, null, 2) + "\n");
  const n = data.versions.length;
  pickVersion(projectDir, n); // 넣은 스크립트를 바로 고른 버전으로(02_script.md·첫 화면 제목도 갱신)
  return { n, version, hasBoard: fs.existsSync(path.join(projectDir, "03_storyboard.json")) };
}
