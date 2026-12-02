import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { askStructured } from "./claude.js";
import type { Analysis } from "./rea.js";

// 2-5 대표 화면 AI 해석: 컷마다 가운데 장면 + 첫 3초 장면을 작게(360×640) 뽑아
// 지금까지의 숫자 분석(컷·말·자막)과 함께 Claude에게 보여 주고, 훅·구성·장면 종류·스타일·편집 규칙으로 정리한다.
// 장면 그림은 분석용 폴더(work/)에만 만들고 분석이 끝나면 함께 지운다(§12).
const run = promisify(execFile);
const require = createRequire(import.meta.url);
const MAX_CUT_FRAMES = 24;
const HOOK_TIMES = [0.1, 1.0, 2.0];

const SHOT_KINDS = [
  "얼굴(말하는 사람)",
  "사람 전신·활동",
  "손·작업 클로즈업",
  "제품·물건",
  "음식",
  "장소·풍경",
  "화면 녹화",
  "글자·그래픽 화면",
  "기타",
] as const;

export const ReaAi = z.object({
  hook: z.object({
    method: z.string().describe("첫 3초 훅 방식을 짧게(4~12자). 예: 질문 던지기, 결과 먼저 보여 주기, 숫자 약속, 공감 상황, 강한 장면"),
    firstScreen: z.string().describe("첫 화면에 무엇이 보이는지 1~2문장(사람이면 '사람'으로만, 누구인지 추정하지 않음)"),
    why: z.string().describe("이 훅이 시청을 붙잡는 이유 1~2문장"),
  }),
  structure: z
    .array(
      z.object({
        part: z.string().describe("구간 이름. 예: 훅, 문제 제시, 본문 1, 반전, 정리, 마무리(행동 유도)"),
        start: z.number().describe("시작(초)"),
        end: z.number().describe("끝(초)"),
        summary: z.string().describe("이 구간에서 하는 일 한 문장(원문 대사를 그대로 옮기지 말고 요약)"),
      }),
    )
    .describe("영상 전체 흐름을 3~7개 구간으로"),
  shots: z
    .array(
      z.object({
        cut: z.number().describe("컷 번호(그림 앞 글의 '컷 N')"),
        kind: z.enum(SHOT_KINDS),
        framing: z.enum(["아주 가까이", "가까이", "중간", "멀리"]).describe("피사체를 얼마나 크게 잡았는지"),
        note: z.string().describe("장면 설명 6~20자"),
      }),
    )
    .describe("보여 준 컷 그림 하나마다 하나씩"),
  style: z.object({
    color: z.string().describe("색감·밝기·톤 한 문장"),
    subtitle: z.string().describe("자막 모양: 글꼴 굵기, 색, 테두리·그림자·배경 상자, 강조 방식 한 문장"),
    graphics: z.string().describe("이모지·스티커·화살표·효과 등 덧붙인 그래픽 한 문장. 없으면 '없음'"),
    pacing: z.string().describe("컷 길이·말 빠르기·자막 바뀌는 속도를 종합한 리듬감 한 문장"),
  }),
  recipe: z
    .array(z.string())
    .describe("이 레퍼런스처럼 만들기 위한 편집 규칙 5~8개. 숫자로 구체적으로(예: '컷은 1.5~2초, 3초 넘기지 않기'). 원본 대사·문구를 인용하지 말고 일반 규칙으로"),
  strengths: z.array(z.string()).describe("이 영상 편집의 잘된 점 2~4개"),
  caution: z.string().describe("따라 만들 때 주의할 점 한 문장(원본 문구·장면을 그대로 쓰지 않기 등)"),
});
export type ReaAiT = z.infer<typeof ReaAi>;

const SYSTEM = `당신은 한국어 숏폼(YouTube Shorts·Instagram Reels) 편집 분석가입니다.
사용자가 참고하려는 영상(레퍼런스)의 대표 장면 그림과, 프로그램이 잰 숫자 분석(컷·말·화면 자막)을 받아
"어떻게 편집했는지"를 구조·스타일·규칙으로 정리합니다. 목적은 내용 베끼기가 아니라 편집 방식 배우기입니다.

규칙
- 그림에 사람이 나와도 누구인지 추정하거나 이름을 말하지 않습니다. '사람', '진행자'처럼만 씁니다.
- 숫자는 주어진 분석 값을 우선합니다. 그림만 보고 시간·개수를 지어내지 않습니다.
- 원본 대사·자막 문구를 길게 옮기지 않습니다. 요약하고, 편집 규칙은 다른 주제에도 쓸 수 있는 일반 규칙으로 씁니다.
- 그림 한 장은 컷의 한 순간이라 움직임은 알 수 없습니다. 움직임은 추측이라고 밝히거나 쓰지 않습니다.`;

function ffmpeg() {
  const dir = path.dirname(require.resolve("@remotion/compositor-darwin-arm64/package.json"));
  return { bin: path.join(dir, "ffmpeg"), env: { ...process.env, DYLD_LIBRARY_PATH: dir } };
}

async function grab(video: string, t: number, out: string) {
  const { bin, env } = ffmpeg();
  await run(bin, ["-y", "-v", "error", "-ss", t.toFixed(3), "-i", video, "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "4", out], { env });
}

/** 보낼 장면 고르기: 첫 3초 3장 + 컷마다 가운데(컷이 많으면 고르게 24개). */
export function pickFrames(a: Analysis): { label: string; t: number; cut: number | null }[] {
  const out: { label: string; t: number; cut: number | null }[] = HOOK_TIMES.filter((t) => t < a.source.duration).map((t) => ({
    label: `[훅] ${t.toFixed(1)}초 장면`,
    t,
    cut: null,
  }));
  const cuts = a.cuts;
  const pick = cuts.length <= MAX_CUT_FRAMES ? cuts : Array.from({ length: MAX_CUT_FRAMES }, (_, i) => cuts[Math.round((i * (cuts.length - 1)) / (MAX_CUT_FRAMES - 1))]!);
  for (const c of pick) {
    const t = (c.start + c.end) / 2;
    out.push({ label: `[컷 ${c.index}] ${c.start.toFixed(1)}~${c.end.toFixed(1)}초 중 ${t.toFixed(1)}초 장면`, t, cut: c.index });
  }
  return out;
}

function summaryText(a: Analysis): string {
  const s = a.stats;
  const lines = [
    `영상 길이 ${a.source.duration.toFixed(1)}초 · ${a.source.width}×${a.source.height}`,
    `컷 ${s.count}개 · 평균 ${s.average}초 · 가장 짧은 ${s.shortest}초 · 가장 긴 ${s.longest}초`,
    "컷 목록: " + a.cuts.map((c) => `${c.index}(${c.start.toFixed(1)}~${c.end.toFixed(1)})`).join(" "),
  ];
  const sp = a.speech?.stats;
  if (a.speech && sp) {
    lines.push(
      `말: ${sp.firstWordAt}초에 시작 · 1초에 ${sp.syllablesPerSecond}글자 · 영상의 ${Math.round(sp.coverage * 100)}% 동안 말함 · ${sp.pausesMeasured ? `쉰 곳 ${sp.pauses}번` : "쉰 곳 측정 못함"}`,
      "받아쓰기(단어 시각 포함, 요약용):",
      chunks(a.speech.words.map((w) => `${w.text}@${w.start.toFixed(1)}`), 25).join("\n"),
    );
  } else lines.push("말: 말소리 없음(음악·효과음만 있거나 소리 없음)");
  const c = a.captions;
  if (!("unsupported" in c) && c.stats) {
    const t = c.stats;
    lines.push(
      `화면 자막: ${t.count}개 · 주로 화면 ${t.mainPosition}(위에서 ${Math.round(t.mainCenterY * 100)}%) · 평균 ${t.averageLines}줄 · 한 줄 평균 ${t.averageCharsPerLine}자 · 글자 높이 화면의 ${(t.lineHeight * 100).toFixed(1)}%`,
      "자막 목록:",
      ...c.items.map((x) => `${x.start.toFixed(2)}~${x.end.toFixed(2)} [${x.position}${x.kind ? `·${x.kind}` : ""}] ${x.text.replace(/\n/g, " / ")}`),
    );
  } else lines.push("화면 자막: 없음 또는 읽지 못함");
  return lines.join("\n");
}

function chunks(xs: string[], n: number) {
  const out: string[] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n).join(" "));
  return out;
}

export async function interpretReference(a: Analysis, video: string, workDir: string, autoYes: boolean): Promise<ReaAiT | null> {
  const frameDir = path.join(workDir, "frames");
  fs.mkdirSync(frameDir, { recursive: true });
  const frames = pickFrames(a);
  const images: { label: string; file: string }[] = [];
  for (const [i, f] of frames.entries()) {
    const file = path.join(frameDir, `${String(i).padStart(2, "0")}.jpg`);
    await grab(video, f.t, file);
    if (fs.existsSync(file)) images.push({ label: f.label, file });
  }
  const userText = [
    "위 그림들은 레퍼런스 영상의 대표 장면입니다(각 그림 앞 글이 그 장면의 시각).",
    "아래는 프로그램이 잰 분석 값입니다.",
    "",
    "<분석>",
    summaryText(a),
    "</분석>",
    "",
    `shots 에는 [컷 N] 그림마다 하나씩(${frames.filter((f) => f.cut != null).length}개) 넣어 주세요.`,
  ].join("\n");
  return askStructured<ReaAiT>({
    what: `레퍼런스 AI 해석(장면 ${images.length}장 + 분석 값)`,
    system: SYSTEM,
    userText,
    schema: ReaAi,
    images,
    outputLow: 1500,
    outputHigh: 3500,
    project: `reference:${a.name}`,
    stage: "rea_ai",
    autoYes,
    waitingMessage: "🧠 장면을 해석하는 중… (20초~1분)",
  });
}

export function renderAi(ai: ReaAiT, a: Analysis): string[] {
  const kinds = new Map<string, number>();
  for (const s of ai.shots) kinds.set(s.kind, (kinds.get(s.kind) ?? 0) + 1);
  const mix = [...kinds].sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k} ${n}`).join(" · ");
  return [
    "## AI 해석 (대표 장면 + 분석 값)",
    "",
    `### 훅(첫 3초): ${ai.hook.method}`,
    "",
    `- 첫 화면: ${ai.hook.firstScreen}`,
    `- 붙잡는 이유: ${ai.hook.why}`,
    "",
    "### 구성",
    "",
    "| 구간 | 시간 | 하는 일 |",
    "|---|---|---|",
    ...ai.structure.map((p) => `| ${p.part} | ${p.start.toFixed(1)}~${p.end.toFixed(1)}초 | ${p.summary} |`),
    "",
    "### 장면 종류",
    "",
    `- ${mix} (보여 준 컷 ${ai.shots.length}개 기준)`,
    "",
    "| 컷 | 종류 | 크기 | 장면 |",
    "|---|---|---|---|",
    ...ai.shots.map((s) => `| ${s.cut} | ${s.kind} | ${s.framing} | ${s.note} |`),
    "",
    "### 스타일",
    "",
    `- 색감: ${ai.style.color}`,
    `- 자막 모양: ${ai.style.subtitle}`,
    `- 그래픽: ${ai.style.graphics}`,
    `- 리듬: ${ai.style.pacing}`,
    "",
    "### 이렇게 만들면 비슷해집니다(편집 규칙)",
    "",
    ...ai.recipe.map((r, i) => `${i + 1}. ${r}`),
    "",
    "### 잘된 점",
    "",
    ...ai.strengths.map((r) => `- ${r}`),
    "",
    `> ⚠️ ${ai.caution}`,
    "",
    `> 대표 장면 ${ai.shots.length + HOOK_TIMES.filter((t) => t < a.source.duration).length}장을 작게 줄여 Claude에게 보내 해석했습니다. 장면 그림은 분석 뒤 지웠습니다.`,
    "",
  ];
}
