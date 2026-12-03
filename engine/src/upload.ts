import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { BrollPick } from "./broll.js";
import { askStructured } from "./claude.js";
import type { SavedScript } from "./script.js";
import { voiceOn } from "./template.js";
import { narrationLicense } from "./voice.js";

// ⑥ 업로드 패키지: 제목 3안 · 설명문 · 해시태그 · 썸네일(커버) 문구 + 출처 · AI 사용 안내 · 커버 이미지
const run = promisify(execFile);
const require = createRequire(import.meta.url);

const UploadResult = z.object({
  titles: z
    .array(
      z.object({
        text: z.string().describe("영상 제목. 공백 포함 40자 이내, 해시태그 없이"),
        angle: z.string().describe("이 제목의 노림수를 6~12자로. 예: 호기심, 숫자, 공감"),
      }),
    )
    .describe("서로 다른 방식의 제목 정확히 3개"),
  description: z
    .string()
    .describe("YouTube Shorts 설명문. 2~4문장, 영상 내용 요약 + 저장·구독 유도. 해시태그는 넣지 않음"),
  caption: z
    .string()
    .describe("Instagram 릴스 캡션. 첫 줄은 짧은 훅, 이어서 2~4줄 본문. 줄바꿈 사용, 이모지 2~4개. 해시태그는 넣지 않음"),
  hashtags: z.array(z.string()).describe("해시태그 8~12개. # 포함, 공백 없이. 넓은 것 3개 + 주제 구체적인 것 나머지"),
  cover: z.object({
    main: z.string().describe("썸네일(커버) 큰 문구. 공백 포함 12자 이내"),
    sub: z.string().describe("썸네일 보조 문구. 공백 포함 14자 이내. 없으면 빈 문자열"),
  }),
});
type UploadT = z.infer<typeof UploadResult>;

const SYSTEM = `당신은 한국어 숏폼(YouTube Shorts·Instagram Reels) 업로드 담당자입니다.
완성된 영상의 나레이션(자막) 원고를 보고 업로드에 필요한 글을 씁니다.

규칙
- 영상에 실제로 나오는 내용만 씁니다. 과장·낚시·사실과 다른 약속을 하지 않습니다.
- 건강·의학·금융·통계 같은 사실 정보는 단정하지 않습니다.
- 실제 인물·브랜드를 비방하거나 저작권 있는 문구를 인용하지 않습니다.
- 제목 3개는 서로 다른 방식(호기심·숫자·공감 등)으로 씁니다.
- 해시태그는 영상과 관련 있는 것만, 같은 뜻을 반복하지 않습니다. #Shorts 는 넣지 않습니다(자동으로 붙임).`;

function ffmpeg() {
  const dir = path.dirname(require.resolve("@remotion/compositor-darwin-arm64/package.json"));
  return { bin: path.join(dir, "ffmpeg"), env: { ...process.env, DYLD_LIBRARY_PATH: dir } };
}

/** 완성 영상에서 커버로 쓸 장면을 한 장 뽑는다(제목 화면이 있으면 그 장면). */
async function exportCover(projectDir: string, hasTitle: boolean): Promise<string | null> {
  const video = path.join(projectDir, "output", "final.mp4");
  if (!fs.existsSync(video)) return null;
  const out = path.join(projectDir, "output", "cover.png");
  const { bin, env } = ffmpeg();
  await run(bin, ["-y", "-v", "error", "-ss", hasTitle ? "1.2" : "0.5", "-i", video, "-frames:v", "1", out], { env });
  return out;
}

export function creditLines(projectDir: string): string[] {
  const file = path.join(projectDir, "assets", "broll.json");
  if (!fs.existsSync(file)) return [];
  const picks = JSON.parse(fs.readFileSync(file, "utf8")) as BrollPick[];
  const byProvider = new Map<string, Set<string>>();
  for (const p of picks) {
    if (p.provider === "mine") continue; // 직접 촬영은 출처 표기 불필요
    const name = p.provider === "pixabay" ? "Pixabay" : p.provider === "pexels" ? "Pexels" : p.provider;
    if (!byProvider.has(name)) byProvider.set(name, new Set());
    byProvider.get(name)!.add(p.author);
  }
  return [...byProvider].map(([prov, authors]) => `영상: ${[...authors].join(", ")} via ${prov}`);
}

export async function makeUploadPackage(projectDir: string, request: string, autoYes: boolean) {
  const meta = JSON.parse(fs.readFileSync(path.join(projectDir, "project.json"), "utf8"));
  const scriptFile = path.join(projectDir, "02_script.json");
  if (!fs.existsSync(scriptFile)) throw new Error("아직 스크립트가 없습니다.");
  const script = JSON.parse(fs.readFileSync(scriptFile, "utf8")) as SavedScript;
  if (!script.selected) throw new Error("스크립트 버전을 아직 고르지 않았습니다.");
  const lines = script.versions[script.selected - 1]!.lines;
  if (!fs.existsSync(path.join(projectDir, "output", "final.mp4"))) {
    console.log("   ⚠️ 아직 완성 영상(final.mp4)이 없습니다. 글은 만들 수 있지만 커버 이미지는 건너뜁니다.");
  }

  const userText = [
    `소재: ${meta.name}`,
    meta.title?.main ? `영상 첫 화면 제목: ${meta.title.sub ? `${meta.title.sub} / ` : ""}${meta.title.main}` : "",
    request ? `추가 요청: ${request}` : "",
    "",
    "<나레이션 원고>",
    ...lines.map((l, i) => `${i + 1}. ${l.text}`),
    "</나레이션 원고>",
  ]
    .filter((x) => x !== "")
    .join("\n");

  const result = await askStructured<UploadT>({
    what: "업로드 글 만들기(제목 3안·설명·해시태그·커버 문구)",
    system: SYSTEM,
    userText,
    schema: UploadResult,
    outputLow: 600,
    outputHigh: 2000,
    project: path.basename(projectDir),
    stage: "06_upload",
    autoYes,
    waitingMessage: "📝 업로드 글을 쓰는 중… (10~30초)",
  });
  if (!result) return null;

  const voiceUsed = voiceOn(meta) && fs.existsSync(path.join(projectDir, "audio", "narration.json"));
  // 지금 요금제가 아니라, 음성을 만들 때 기록한 요금제로 판단한다(무료로 만든 음성은 나중에 유료로 바꿔도 상업 사용 불가).
  const voiceLicense = voiceUsed ? narrationLicense(projectDir) : null;
  const coverImage = await exportCover(projectDir, Boolean(meta.title?.main));
  const credits = creditLines(projectDir);
  if (meta.bgm?.credit && fs.existsSync(path.join(projectDir, "audio"))) credits.push(`음악: ${meta.bgm.credit}`);
  const tags = [...new Set(result.hashtags.map((h) => (h.startsWith("#") ? h : `#${h}`).replace(/\s+/g, "")))];

  const saved = { createdAt: new Date().toISOString(), request, voiceUsed, voiceLicense, coverImage, credits, ...result, hashtags: tags };
  fs.writeFileSync(path.join(projectDir, "06_upload.json"), JSON.stringify(saved, null, 2) + "\n");
  fs.writeFileSync(path.join(projectDir, "06_upload.md"), renderUpload(meta.name, saved));
  return saved;
}

type Saved = UploadT & {
  voiceUsed: boolean;
  voiceLicense: ReturnType<typeof narrationLicense>;
  coverImage: string | null; credits: string[] };

export function renderUpload(name: string, u: Saved): string {
  const tagLine = u.hashtags.join(" ");
  const creditBlock = u.credits.length ? ["", "—", ...u.credits] : [];
  const out = [
    `# ⑥ 업로드 패키지 — ${name}`,
    "",
    "## 제목 (하나를 골라 쓰세요)",
    "",
    ...u.titles.map((t, i) => `${i + 1}. **${t.text}** — ${t.angle}`),
    "",
    "## YouTube Shorts",
    "",
    "**제목**: 위에서 고른 제목 + ` #Shorts`",
    "",
    "**설명** (아래 상자 전체를 복사)",
    "",
    "```",
    u.description,
    ...creditBlock,
    "",
    `${tagLine} #Shorts`,
    "```",
    "",
    "## Instagram 릴스",
    "",
    "**캡션** (아래 상자 전체를 복사)",
    "",
    "```",
    u.caption,
    ...creditBlock,
    "",
    tagLine,
    "```",
    "",
    "## 썸네일(커버)",
    "",
    `- 큰 문구: **${u.cover.main}**`,
    u.cover.sub ? `- 보조 문구: ${u.cover.sub}` : "",
    u.coverImage ? `- 커버 이미지(영상에서 뽑은 장면): \`output/cover.png\`` : "- 커버 이미지: 완성 영상이 없어 만들지 않았습니다.",
    "",
    "## 올리기 전 확인",
    "",
  ];
  if (u.voiceUsed && u.voiceLicense && !u.voiceLicense.ok) {
    out.push(
      `- ⛔ **AI 목소리 ${u.voiceLicense.bad.length}문장(${u.voiceLicense.bad.join(", ")}번)이 상업적으로 쓸 수 없는 방법(ElevenLabs 무료 요금제 등)으로 만들어져 이대로 올리면 안 됩니다.** 무료로 바꾸는 방법: \`npm run voices -- google\`로 Google 목소리를 고르고(\`npm run voice -- "프로젝트 이름" google 번호\`) \`npm run narrate\` → \`npm run render\`. 무료로 만든 음성은 나중에 유료 요금제로 바꿔도 상업 사용이 안 되므로 꼭 다시 만들어야 합니다.`,
    );
  }
  if (u.voiceUsed) {
    out.push(
      `- **AI 목소리 사용 안내**: 나레이션은 AI 음성(${u.voiceLicense?.provider ?? "AI"})입니다. 업로드 화면에 "AI로 만들었거나 변형한 콘텐츠"를 표시하는 항목이 있으면, 각 플랫폼의 현재 정책을 확인하고 해당하면 표시하세요. 설명란에 "AI 음성 사용"이라고 적어 두는 것도 좋습니다.`,
    );
  }
  out.push(
    "- 영상 속 사실 정보(숫자·건강·금융 등)가 맞는지 한 번 더 확인하세요.",
    "- 배경음악·영상 출처는 `credits.md`에 기록되어 있습니다.",
    "",
  );
  return out.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
}
