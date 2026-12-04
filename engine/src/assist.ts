import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { askStructured } from "./claude.js";
import { renderMarkdown, type SavedScript } from "./script.js";
import { renderStoryboard, wrapSubtitle, type Storyboard } from "./storyboard.js";
import { refImages } from "./anim.js";
import { listTemplates } from "./template.js";

/**
 * 4-4 AI 도우미(CLAUDE.md §11): 사용자가 말로 지시하면, 지금 프로젝트 상태를 보고
 * "짧은 답 + 앱이 바로 실행할 수 있는 할 일 목록(JSON)"을 돌려준다. 말로만 답하고 끝내지 않는다.
 * 할 일은 기존 엔진 명령으로만 실행되므로, 유료 단계는 각 명령이 다시 비용 승인을 받는다.
 * 대화는 프로젝트 폴더의 assistant.jsonl 에 남는다.
 */

const Action = z.object({
  kind: z
    .enum([
      "research", // 소재 조사 (arg = 검색어)
      "script", // 스크립트 3개 버전 새로 만들기 (arg = 추가 요청)
      "pick", // 스크립트 버전 고르기 (arg = 번호)
      "edit_line", // 고른 스크립트의 한 문장 바꾸기 (line, text, highlight) — 무료, 바로 적용
      "storyboard", // 스토리보드 새로 만들기 (arg = 추가 요청)
      "look", // 화면 스타일 (arg = vlog | minimal | punchy)
      "voice_on",
      "voice_off",
      "template", // 템플릿 적용 (arg = 템플릿 id, "해제"면 해제)
      "broll", // 배경 영상 모으기 (arg = 컷 번호, 비우면 빠진 컷 전부)
      "narrate", // 나레이션 만들기(바뀐 문장만)
      "music", // 배경음악 찾기 (arg = 영어 분위기 검색어)
      "render", // 영상 렌더
      "upload", // 업로드 글 만들기 (arg = 추가 요청)
      "anim", // AI 3D 애니메이션 만들기/다시 만들기 (arg = "all" 또는 컷 번호들 "2,5", text = 원하는 느낌·바꿀 점)
    ])
    .describe("할 일 종류"),
  arg: z.string().describe("종류별 값(검색어·요청·번호·스타일·템플릿 id 등). 필요 없으면 빈 문자열"),
  line: z.number().int().describe("edit_line 일 때 바꿀 문장 번호(1부터). 아니면 0"),
  text: z.string().describe("edit_line 일 때 새 문장(나레이션=자막, 28자 이내, 이모지 없이). 아니면 빈 문자열"),
  highlight: z.string().describe("edit_line 일 때 강조 단어(새 문장 안에 그대로 있는 단어). 아니면 빈 문자열"),
  why: z.string().describe("이 할 일을 하는 이유, 사용자에게 보일 짧은 한국어 한 줄"),
});
const Reply = z.object({
  reply: z.string().describe("사용자에게 보일 답. 쉬운 한국어 1~3문장. 전문 용어·영어 피하기"),
  actions: z.array(Action).describe("순서대로 실행할 할 일. 답만 하면 되는 질문이면 빈 배열"),
});
export type AssistReply = z.infer<typeof Reply>;
export type AssistAction = z.infer<typeof Action>;

const SYSTEM = `당신은 숏폼 영상 제작 앱 AetherCut 안의 AI 도우미입니다. 사용자는 코딩을 모르는 사람입니다.
사용자의 지시를 앱이 실행할 "할 일(actions)"로 바꾸고, 짧고 쉬운 한국어로 답합니다.

제작 순서: 소재 → 스크립트(3개 버전 중 고르기) → 스토리보드 → 배경 영상·목소리·음악 → 렌더 → 업로드 글.

규칙
- 할 일은 정해진 종류만 씁니다. 앱에 없는 기능이면 할 일 없이, 지금 할 수 있는 가장 가까운 방법을 답에 적습니다.
- 문장 몇 개만 고치면 되는 요청(예: "훅을 더 자극적으로", "마지막 문장 바꿔줘")은 스크립트를 새로 만들지 말고 edit_line 으로 직접 고칩니다(무료). 이때 새 문장을 당신이 직접 씁니다.
  - 새 문장 규칙: 28자 이내, 구어체, 이모지·해시태그 없이, 사실 정보는 단정하지 않기.
  - 목소리를 쓰는 프로젝트에서 문장을 고쳤으면 뒤에 narrate 를, 이미 렌더한 영상이 있으면 그다음 render 를 붙입니다.
  - 스토리보드 컷 장면까지 바꿔야 할 만큼 내용이 크게 바뀌면 storyboard 를 붙입니다.
- 전체를 다시 써야 하는 요청이면 script(추가 요청에 사용자의 바람을 구체적으로)를 씁니다. 새로 만든 뒤 버전은 사용자가 고르므로 pick 은 붙이지 않습니다.
- 아직 안 된 앞 단계가 있으면 그 단계부터 제안합니다(예: 스크립트를 고르기 전에는 스토리보드를 만들 수 없음).
- 유료 단계(script·storyboard·research·upload·narrate·broll 의 AI 확인)는 실행할 때 앱이 비용 승인을 따로 받는다는 점을 기억하고, 한 번에 너무 많은 유료 단계를 붙이지 않습니다.
- 저작권: 유명인·캐릭터·방송/영화 장면·저작권 음악·남의 영상 원문을 쓰라는 요청은 하지 않고 대안을 말합니다.
- "자막 색을 노랗게"처럼 지금 앱에 없는 세부 조절은, 가까운 스타일(look)이나 템플릿을 제안하고 직접 조절은 아직 안 된다고 솔직히 말합니다.
- 사용자가 참고 이미지(제품 사진 등)를 첨부했고 3D 애니메이션에 반영하길 원하면 anim 을 씁니다(arg 는 "all" 또는 바꿀 컷 번호, text 에 바꿀 점을 한국어로). 첨부 이미지는 3D 계획·그림에 자동으로 들어갑니다.`;

const HISTORY = "assistant.jsonl";
type Turn = { at: string; role: "user" | "assistant"; text: string; actions?: AssistAction[] };

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

export function readHistory(projectDir: string): Turn[] {
  const f = path.join(projectDir, HISTORY);
  if (!fs.existsSync(f)) return [];
  return fs
    .readFileSync(f, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Turn];
      } catch {
        return [];
      }
    });
}

function append(projectDir: string, turn: Turn) {
  fs.appendFileSync(path.join(projectDir, HISTORY), JSON.stringify(turn) + "\n");
}

/** AI에게 보여 줄 프로젝트 상태(글만, 짧게) */
function projectState(projectDir: string): string {
  const p = (...r: string[]) => path.join(projectDir, ...r);
  const meta = readJson<Record<string, any>>(p("project.json")) ?? {};
  const script = readJson<SavedScript>(p("02_script.json"));
  const board = readJson<Storyboard>(p("03_storyboard.json"));
  const research = fs.existsSync(p("01_research.md")) ? fs.readFileSync(p("01_research.md"), "utf8") : "";
  const out: string[] = [`프로젝트 이름: ${meta.name}`];
  out.push(`소재 조사: ${research && !research.includes("(아직 비어 있음)") ? "됨" : "안 함"}`);
  out.push(`템플릿: ${meta.template ?? "없음"} · 화면 스타일: ${meta.look?.preset ?? "vlog"} · 목소리: ${meta.look?.voice === false ? "끔(자막+음악)" : (meta.voice?.name ?? "아직 안 고름")}`);
  if (script) {
    out.push(`스크립트: ${script.versions.length}개 버전, 고른 버전 ${script.selected ?? "없음"}`);
    script.versions.forEach((v, i) => {
      out.push(`  [${i + 1}번${script.selected === i + 1 ? " ✅고름" : ""}] ${v.label} (${v.hook_type}형)`);
      if (script.selected === i + 1 || !script.selected) v.lines.forEach((l, j) => out.push(`     ${j + 1}. (${l.section}) ${l.text}`));
    });
  } else out.push("스크립트: 아직 없음");
  out.push(board ? `스토리보드: 컷 ${board.cuts.length}개 · 약 ${board.totalSeconds.toFixed(1)}초` : "스토리보드: 아직 없음");
  out.push(`배경 영상: ${fs.existsSync(p("assets", "broll.json")) ? `${(readJson<unknown[]>(p("assets", "broll.json")) ?? []).length}컷 모음` : "아직 없음"}`);
  out.push(`나레이션: ${fs.existsSync(p("audio", "narration.json")) ? "있음" : "없음"} · 배경음악: ${meta.bgm?.title ?? "없음"}`);
  out.push(`렌더한 영상: ${fs.existsSync(p("output", "final.mp4")) ? "있음" : "없음"} · 업로드 글: ${fs.existsSync(p("06_upload.md")) && !fs.readFileSync(p("06_upload.md"), "utf8").includes("(아직 비어 있음)") ? "있음" : "없음"}`);
  out.push(`쓸 수 있는 템플릿: ${listTemplates().filter((t) => !t.error).map((t) => `${t.id}(${t.name})`).join(", ")}`);
  return out.join("\n");
}

export async function assist(projectDir: string, request: string, autoYes: boolean): Promise<AssistReply | null> {
  const history = readHistory(projectDir).slice(-8);
  const refs = refImages(projectDir); // 사용자가 첨부한 참고 이미지(3D 칸·AI 도우미 공통)
  const past = history.map((t) => `${t.role === "user" ? "사용자" : "도우미"}: ${t.text}${t.actions?.length ? ` [할 일: ${t.actions.map((a) => a.kind).join(", ")}]` : ""}`).join("\n");
  const userText = [
    "## 지금 프로젝트 상태",
    projectState(projectDir),
    past ? `\n## 최근 대화\n${past}` : "",
    refs.length ? `\n## 첨부한 참고 이미지\n${refs.length}장(아래 그림). 3D 애니메이션 계획·그림에 쓰입니다.` : "",
    `\n## 사용자의 새 지시\n${request}`,
  ].join("\n");
  const r = await askStructured({
    what: "AI 도우미 답 만들기",
    system: SYSTEM,
    userText,
    schema: Reply,
    outputLow: 250,
    outputHigh: 1200,
    project: path.basename(projectDir),
    stage: "assist",
    autoYes,
    waitingMessage: "AI 도우미가 생각하는 중…",
    ...(refs.length ? { images: refs.map((file, i) => ({ label: `첨부한 참고 이미지 ${i + 1}`, file })) } : {}),
  });
  if (!r) return null;
  const now = new Date().toISOString();
  append(projectDir, { at: now, role: "user", text: request });
  append(projectDir, { at: now, role: "assistant", text: r.reply, actions: r.actions });
  return r;
}

/** 고른 스크립트의 한 문장을 바꾼다(무료). 스토리보드 자막도 같이 고친다. 나레이션은 narrate 로 바뀐 문장만 다시 만든다. */
export function editLine(projectDir: string, line: number, text: string, highlight: string) {
  const file = path.join(projectDir, "02_script.json");
  const data = readJson<SavedScript>(file);
  if (!data?.selected) throw new Error("먼저 스크립트 버전을 골라 주세요.");
  const v = data.versions[data.selected - 1]!;
  const l = v.lines[line - 1];
  if (!l) throw new Error(`문장 번호는 1~${v.lines.length} 중에서 적어 주세요.`);
  const clean = text.trim();
  if (!clean) throw new Error("새 문장이 비어 있습니다.");
  const before = l.text;
  l.text = clean;
  l.highlight = highlight && clean.includes(highlight) ? highlight : "";
  if (line === 1) {
    // 첫 화면 큰 제목은 첫 문장을 줄인 것이라, 첫 문장을 바꾸면 그대로 두지 않고 알려만 준다
    console.log("   ℹ️ 첫 문장을 바꿨습니다. 첫 화면 큰 제목은 그대로이니 필요하면 스크립트를 다시 만들어 주세요.");
  }
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
  const metaFile = path.join(projectDir, "project.json");
  const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  fs.writeFileSync(path.join(projectDir, "02_script.md"), renderMarkdown(meta.name, data));
  const boardFile = path.join(projectDir, "03_storyboard.json");
  const board = readJson<Storyboard>(boardFile);
  if (board) {
    for (const c of board.cuts.filter((c) => c.line === line)) {
      c.subtitle = wrapSubtitle(clean);
      c.highlight = l.highlight;
    }
    fs.writeFileSync(boardFile, JSON.stringify(board, null, 2) + "\n");
    fs.writeFileSync(path.join(projectDir, "03_storyboard.md"), renderStoryboard(meta.name, board));
  }
  return { before, after: clean };
}

/**
 * 개선 #2: 사용자가 스크립트 한 버전의 문장들을 직접 고쳐 저장한다(무료).
 * 문장 수가 같으면 스토리보드 자막도 함께 고치고, 문장 수가 바뀌면 스토리보드를 다시 만들어야 한다고 알린다.
 */
export function saveScriptLines(
  projectDir: string,
  version: number,
  lines: { section: "hook" | "body" | "cta"; text: string; highlight?: string; emoji?: string }[],
) {
  const file = path.join(projectDir, "02_script.json");
  const data = readJson<SavedScript>(file);
  if (!data) throw new Error("아직 스크립트가 없습니다.");
  const v = data.versions[version - 1];
  if (!v) throw new Error(`버전 번호는 1~${data.versions.length} 중에서 적어 주세요.`);
  const clean = lines
    .map((l) => ({ ...l, text: String(l.text ?? "").replace(/\s+/g, " ").trim() }))
    .filter((l) => l.text);
  if (!clean.length) throw new Error("문장이 하나도 없습니다.");
  const before = v.lines.length;
  v.lines = clean.map((l) => ({
    section: (["hook", "body", "cta"] as const).includes(l.section) ? l.section : "body",
    text: l.text,
    highlight: l.highlight && l.text.includes(l.highlight) ? l.highlight : "",
    emoji: l.emoji ?? "",
  }));
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
  const meta = JSON.parse(fs.readFileSync(path.join(projectDir, "project.json"), "utf8"));
  fs.writeFileSync(path.join(projectDir, "02_script.md"), renderMarkdown(meta.name, data));
  const board = readJson<Storyboard>(path.join(projectDir, "03_storyboard.json"));
  let boardNote = "";
  if (board && data.selected === version) {
    if (clean.length === before) {
      v.lines.forEach((l, i) => {
        for (const c of board.cuts.filter((c) => c.line === i + 1)) {
          c.subtitle = wrapSubtitle(l.text);
          c.highlight = l.highlight;
        }
      });
      fs.writeFileSync(path.join(projectDir, "03_storyboard.json"), JSON.stringify(board, null, 2) + "\n");
      fs.writeFileSync(path.join(projectDir, "03_storyboard.md"), renderStoryboard(meta.name, board));
      boardNote = "스토리보드 자막도 함께 고쳤습니다.";
    } else boardNote = `문장 수가 ${before}개 → ${clean.length}개로 바뀌어, 스토리보드를 다시 만들어야 합니다.`;
  }
  return { count: clean.length, boardNote };
}
