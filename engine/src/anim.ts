import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { createFalClient } from "@fal-ai/client";
import { Agent, fetch as longFetch } from "undici"; // 내장 fetch(undici 7)에 이 Agent(undici 8)를 넘기면 "fetch failed" → 같은 판의 fetch 를 쓴다
import { z } from "zod";
import { writeCredits, type BrollPick } from "./broll.js";
import { buildTrack, decideCut, locateBubble, readOverlays, removeOverlay, saveOverlay } from "./bubble.js";
import { askStructured, askYes, logSpend, money, withinMonthLimit } from "./claude.js";
import { ffmpeg } from "./ffbin.js";
import { ENGINE_DIR } from "./paths.js";
import { readSettings } from "./settings.js";
import type { Storyboard } from "./storyboard.js";

/**
 * AI 3D 애니메이션(레퍼런스: 귀여운 3D 캐릭터 광고 영상). 2026-12-04 사용자 결정:
 *  - 기본 모델: Google Gemini Omni Flash 720p(Veo 후속, Gemini API) — 약 $0.0695/초(720p 5,792토큰/초 × $12/100만 토큰)
 *  - fal.ai 키가 있으면 Seedance 2.5 Flash · Kling 3 Pro · MiniMax H3 도 고를 수 있다.
 * 흐름: ① Claude가 프로젝트 전체 캐릭터·세계관 + 컷별 장면/움직임 프롬프트를 짠다(유료·소액, 승인)
 *       ② 캐릭터 시트 1장(Nano Banana 2.1) → ③ 컷마다 키 이미지(같은 캐릭터 참고) → ④ 이미지→영상(컷 길이만큼)
 *       ⑤ 배경 영상 목록(broll.json)에 provider "ai" 로 넣어 기존 렌더·타임라인이 그대로 쓴다.
 * 비용은 만들기 전에 보여 주고 승인받으며, 실제 금액은 사용 기록(usage.jsonl)에 남겨 월 한도·영상별 금액에 잡힌다.
 */

const run = promisify(execFile);
const ENV_FILE = path.resolve(ENGINE_DIR, "..", ".env");
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/interactions";
const IMAGE_MODEL = "gemini-nano-banana-2.1";
const IMAGE_USD = 0.0336; // 1K 이미지 1장(공식 가격표)
// 영상 생성은 몇 분 걸릴 수 있어 기본 5분 대기 제한을 없앤다
const longWait = new Agent({ headersTimeout: 0, bodyTimeout: 0, connectTimeout: 30_000 });

export type AnimModel = "omni" | "seedance" | "kling" | "minimax";
export const MODELS: Record<AnimModel, { label: string; usdPerSec: number; min: number; max: number; needs: "GEMINI_API_KEY" | "FAL_KEY"; endpoint?: string }> = {
  omni: { label: "Gemini Omni Flash 720p (Google)", usdPerSec: 0.0695, min: 3, max: 15, needs: "GEMINI_API_KEY" },
  seedance: { label: "Seedance 2.5 Flash 720p (fal.ai)", usdPerSec: 0.3024, min: 4, max: 30, needs: "FAL_KEY", endpoint: "bytedance/seedance-2.5/flash/image-to-video" },
  kling: { label: "Kling 3 Pro (fal.ai, 소리 없이)", usdPerSec: 0.112, min: 3, max: 15, needs: "FAL_KEY", endpoint: "fal-ai/kling-video/v3/pro/image-to-video" },
  minimax: { label: "MiniMax H3 768P (fal.ai)", usdPerSec: 0.06, min: 5, max: 15, needs: "FAL_KEY", endpoint: "minimax/h3/image-to-video" },
};

function key(name: "GEMINI_API_KEY" | "FAL_KEY"): string {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const k = process.env[name]?.trim();
  if (!k) {
    throw new Error(
      name === "GEMINI_API_KEY"
        ? "Google AI Studio(Gemini API) 키가 없습니다. 설정 → API 키 → 'Google AI Studio'에 넣어 주세요(유료 등급 필요)."
        : "fal.ai 키가 없습니다. 설정 → API 키 → 'fal.ai'에 넣어 주세요.",
    );
  }
  return k;
}

// ── ① 3D 계획(Claude)
const Plan = z.object({
  style: z.string().describe("English. One line art style for every image/clip. e.g. 'adorable high-end 3D animated short film style, soft clay-like materials, warm cinematic lighting, shallow depth of field'"),
  world: z.string().describe("English. Setting/environment shared by the whole video, 1-2 sentences"),
  characters: z
    .array(z.object({ name: z.string(), look: z.string().describe("English. Extremely detailed, consistent visual description (shape, colors, face, size, materials). No real people, no brands") }))
    .describe("1-4 recurring characters"),
  cuts: z.array(
    z.object({
      cut: z.number().int(),
      image: z.string().describe("English key frame prompt for the FIRST frame of this cut: who, where, pose, camera framing, vertical 9:16 composition, no text"),
      motion: z.string().describe("English motion prompt: what moves and how during the clip, camera movement, single continuous shot"),
    }),
  ),
  summary: z.string().describe("한국어 한 문장: 어떤 캐릭터·세계로 정했는지"),
});
export type AnimPlan = z.infer<typeof Plan>;

const PLAN_SYSTEM = `You are an art director for short vertical (9:16) 3D animated ads, like award-winning AI commercials with cute 3D characters (e.g. adorable vegetables with faces walking in a garden).
Turn the Korean script and storyboard into ONE consistent cast and world, then write per-cut prompts.
Rules:
- Everything in English. Same characters and style in every cut; describe characters in the same words each time.
- Characters must be original (no famous characters, brands, logos, real people). Cute, expressive, high quality 3D.
- No written text, letters, subtitles or logos inside images/videos (subtitles are added later).
- Each cut: a key frame (first frame) prompt and a motion prompt for a single continuous shot with no scene cuts.
- Match each cut's meaning to its narration line, but show it with the characters.
- If the user attached reference images, they are authoritative: a product photo means that exact product must appear as a faithful 3D object (same shape, material, colors, label layout) wherever the story needs a product, replacing any generic product (e.g. a plain bottle). Describe it precisely in English in "characters" (as an object entry) and in each cut where it appears. Product label text may appear only as printed on the reference.`;

function readJson<T>(f: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8")) as T;
  } catch {
    return null;
  }
}
const dirOf = (projectDir: string) => path.join(projectDir, "assets", "ai3d");
const MAX_REFS = 6;
/** 사용자가 첨부한 참고 이미지(제품 사진·캐릭터 예시 등). 앱이 JPEG로 바꿔 assets/ai3d/refs 에 넣는다 */
export function refImages(projectDir: string): string[] {
  const d = path.join(dirOf(projectDir), "refs");
  if (!fs.existsSync(d)) return [];
  return fs
    .readdirSync(d)
    .filter((f) => /\.jpe?g$/i.test(f))
    .sort()
    .slice(0, MAX_REFS)
    .map((f) => path.join(d, f));
}
const refsKey = (refs: string[]) => refs.map((r) => `${path.basename(r)}:${fs.statSync(r).size}`).join("|");

export async function makePlan(projectDir: string, note: string, autoYes: boolean): Promise<AnimPlan | null> {
  const refs = refImages(projectDir);
  const board = readJson<Storyboard>(path.join(projectDir, "03_storyboard.json"));
  if (!board) throw new Error("먼저 스토리보드를 만들어 주세요.");
  const meta = readJson<Record<string, any>>(path.join(projectDir, "project.json")) ?? {};
  const lines = board.cuts.map((c) => `컷 ${c.index} (${(c.end - c.start).toFixed(1)}초) · 자막: ${c.subtitle.join(" ")} · 장면 메모: ${c.visual}`).join("\n");
  const plan = await askStructured({
    what: "3D 애니메이션 계획(캐릭터·컷별 장면) 만들기",
    system: PLAN_SYSTEM,
    userText: `주제: ${meta.name}\n${note ? `원하는 느낌(사용자): ${note}\n` : ""}${refs.length ? `사용자가 참고 이미지 ${refs.length}장을 첨부했습니다(아래 그림).\n` : ""}컷 목록:\n${lines}\n\ncuts 에 컷마다 하나씩(번호 그대로) 답해 주세요.`,
    schema: Plan,
    outputLow: 1500,
    outputHigh: 4000,
    project: path.basename(projectDir),
    stage: "anim_plan",
    autoYes,
    waitingMessage: "AI가 캐릭터와 컷별 장면을 짜는 중…",
    ...(refs.length ? { images: refs.map((file, i) => ({ label: `참고 이미지 ${i + 1} (사용자가 첨부, 요청 내용 참고)`, file })) } : {}),
  });
  if (!plan) return null;
  fs.mkdirSync(dirOf(projectDir), { recursive: true });
  fs.writeFileSync(path.join(dirOf(projectDir), "plan.json"), JSON.stringify({ ...plan, note, refs: refsKey(refs), createdAt: new Date().toISOString() }, null, 2) + "\n");
  console.log(`🎨 ${plan.summary}`);
  return plan;
}

// ── ② ③ 이미지(Nano Banana 2.1, Gemini Interactions API)
type Step = { type: string; content?: { type: string; data?: string; uri?: string; mime_type?: string }[] };
async function interactions(body: unknown): Promise<Step[]> {
  const res = await longFetch(GEMINI, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key("GEMINI_API_KEY"), "Api-Revision": "2026-05-20" },
    body: JSON.stringify(body),
    dispatcher: longWait,
  });
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 403 || /billing|paid tier|PERMISSION/i.test(text)) throw new Error(`Google AI Studio 키가 유료 등급이 아니거나 권한이 없습니다(${res.status}). 결제 등록을 확인해 주세요.`);
    if (/SAFETY|blocked|prohibited/i.test(text)) throw new Error("AI가 안전 기준 때문에 이 장면을 만들지 않았습니다. 장면 설명을 바꿔 다시 시도해 주세요.");
    throw new Error(`Google AI 요청이 실패했습니다(${res.status}): ${text.slice(0, 300)}`);
  }
  const j = JSON.parse(text) as { steps?: Step[]; status?: string };
  if (j.status && j.status !== "completed") throw new Error(`Google AI 작업이 끝나지 않았습니다(상태: ${j.status}).`);
  return j.steps ?? [];
}
async function firstMedia(steps: Step[], type: "image" | "video"): Promise<Buffer> {
  for (const s of steps) {
    if (s.type !== "model_output") continue;
    for (const c of s.content ?? []) {
      if (c.type !== type) continue;
      if (c.data) return Buffer.from(c.data, "base64");
      if (c.uri) {
        const r = await fetch(c.uri, { headers: { "x-goog-api-key": key("GEMINI_API_KEY") } });
        if (r.ok) return Buffer.from(await r.arrayBuffer());
      }
    }
  }
  throw new Error(`AI가 ${type === "image" ? "그림" : "영상"}을 돌려주지 않았습니다.`);
}

async function makeImage(prompt: string, refs: string[], out: string) {
  const input: unknown[] = [{ type: "text", text: prompt }];
  for (const r of refs) input.push({ type: "image", data: fs.readFileSync(r).toString("base64"), mime_type: "image/jpeg" });
  const steps = await interactions({ model: IMAGE_MODEL, input, response_format: { type: "image", mime_type: "image/jpeg", aspect_ratio: "9:16", image_size: "1K" } });
  fs.writeFileSync(out, await firstMedia(steps, "image"));
}

// ── ④ 이미지 → 영상
const clampSec = (m: AnimModel, s: number) => Math.min(MODELS[m].max, Math.max(MODELS[m].min, Math.ceil(s)));

async function videoOmni(image: string, prompt: string, seconds: number, out: string) {
  const steps = await interactions({
    model: "gemini-omni-1.2-flash",
    input: [
      { type: "image", data: fs.readFileSync(image).toString("base64"), mime_type: "image/jpeg" },
      { type: "text", text: prompt },
    ],
    response_format: { type: "video", aspect_ratio: "9:16", resolution: "720p", duration: `${seconds}s` },
  });
  fs.writeFileSync(out, await firstMedia(steps, "video"));
}

async function videoFal(model: Exclude<AnimModel, "omni">, image: string, prompt: string, seconds: number, out: string) {
  const fal = createFalClient({ credentials: key("FAL_KEY") });
  const url = await fal.storage.upload(new Blob([fs.readFileSync(image)], { type: "image/jpeg" }));
  const input =
    model === "kling"
      ? { start_image_url: url, prompt, duration: String(seconds), generate_audio: false }
      : model === "minimax"
        ? { image_url: url, prompt, duration: seconds, resolution: "768P", prompt_expansion_mode: "disabled" }
        : { image_url: url, prompt, duration: String(seconds), resolution: "720p", generate_audio: false };
  const r = await fal.subscribe(MODELS[model].endpoint!, { input, logs: false });
  const videoUrl = (r.data as { video?: { url?: string } }).video?.url;
  if (!videoUrl) throw new Error("fal.ai가 영상을 돌려주지 않았습니다.");
  const res = await fetch(videoUrl);
  if (!res.ok) throw new Error(`만든 영상을 받지 못했습니다(${res.status}).`);
  fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
}

async function seconds(file: string): Promise<number> {
  const { bin, env } = ffmpeg("ffprobe");
  const { stdout } = await run(bin, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { env });
  return Number(stdout.trim()) || 0;
}

/** 이 프로젝트에서 쓸 모델: 명령에서 고른 것 → 설정 → 기본(omni) */
export function chosenModel(arg?: string): AnimModel {
  const m = (arg ?? (readSettings() as { anim?: { model?: string } }).anim?.model ?? "omni") as AnimModel;
  if (!(m in MODELS)) throw new Error(`모델은 ${Object.keys(MODELS).join(", ")} 중 하나로 골라 주세요.`);
  return m;
}

/**
 * 고른 컷(없으면 전체)을 3D 애니메이션으로 만든다.
 * 계획(plan.json)이 없거나 replan 이면 먼저 만든다. 캐릭터 시트는 프로젝트에 한 번만 만든다.
 */
export async function animate(projectDir: string, opts: { cuts: number[]; model: AnimModel; note: string; replan: boolean; autoYes: boolean }) {
  const board = readJson<Storyboard>(path.join(projectDir, "03_storyboard.json"));
  if (!board) throw new Error("먼저 스토리보드를 만들어 주세요.");
  const dir = dirOf(projectDir);
  fs.mkdirSync(dir, { recursive: true });
  const project = path.basename(projectDir);
  const spec = MODELS[opts.model];
  const needKeys = () => {
    key(spec.needs); // 키가 없으면 비용을 쓰기 전에 멈춘다
    if (spec.needs === "FAL_KEY") key("GEMINI_API_KEY"); // 키 이미지는 Google(Nano Banana)로 만든다
  };
  if (!opts.note || !opts.cuts.length) needKeys(); // 고른 컷 요청은 "글자만 얹기"일 수 있어 영상을 만들 때 확인

  let plan = opts.replan ? null : readJson<AnimPlan>(path.join(dir, "plan.json"));
  const targets = (opts.cuts.length ? board.cuts.filter((c) => opts.cuts.includes(c.index)) : board.cuts).map((c) => ({ ...c, len: c.end - c.start }));
  if (!targets.length) throw new Error("만들 컷이 없습니다.");
  if (plan && targets.some((t) => !plan!.cuts.find((p) => p.cut === t.index))) plan = null; // 스토리보드가 바뀌었으면 다시 계획
  const refs = refImages(projectDir);
  const refsChanged = Boolean(plan) && (plan as AnimPlan & { refs?: string }).refs !== undefined ? (plan as AnimPlan & { refs?: string }).refs !== refsKey(refs) : Boolean(plan) && refs.length > 0;
  if (refsChanged) {
    console.log("   참고 이미지가 바뀌어 캐릭터·장면 계획과 캐릭터 시트를 새로 만듭니다.");
    plan = null;
  }
  // 개선 #13: 모든 컷을 다시 만들면서 새 요청을 쓰면, 예전 계획을 그대로 쓰지 않고 요청을 넣어 계획을 새로 짠다
  if (plan && !opts.cuts.length && opts.note && opts.note !== (plan as AnimPlan & { note?: string }).note) {
    console.log("   새 요청이 있어 캐릭터·장면 계획을 요청에 맞춰 새로 짭니다.");
    plan = null;
  }
  const planFresh = !plan;
  if (!plan) {
    plan = await makePlan(projectDir, opts.note, opts.autoYes);
    if (!plan) return null;
  }

  const listFile = path.join(projectDir, "assets", "broll.json");
  const picks: BrollPick[] = readJson<BrollPick[]>(listFile) ?? [];

  // 개선 #13: 고른 컷에 요청을 쓰면(계획은 그대로) AI가 요청을 먼저 읽는다 →
  //   "글자만 얹기"면 영상은 그대로 두고 말풍선 위치를 찾아 글자를 얹는다(영상 비용 없음),
  //   "다시 만들기"면 그 컷의 장면 지시만 요청대로 고쳐 다시 만든다.
  const textFor = new Map<number, { text: string; lines: string[] }>();
  if (!planFresh && opts.note && opts.cuts.length) {
    const textOnly: number[] = [];
    for (const t of targets) {
      const p = plan.cuts.find((x) => x.cut === t.index)!;
      const pick = picks.find((x) => x.cut === t.index && x.provider === "ai");
      const video = pick && fs.existsSync(path.join(projectDir, pick.file)) ? path.join(projectDir, pick.file) : null;
      const keyImage = path.join(dir, `cut-${String(t.index).padStart(2, "0")}.jpg`);
      const r = await decideCut({ projectDir, cut: t.index, note: opts.note, prompts: p, video, keyImage: fs.existsSync(keyImage) ? keyImage : null, autoYes: opts.autoYes });
      if (!r) return null;
      const d = r.decision;
      console.log(`   💬 컷 ${t.index}: ${d.summary}`);
      if (d.action === "text_only" && pick) {
        const track = await buildTrack(r.frames, d.boxes);
        if (!track.some((k) => k.v)) {
          console.log(`   ⚠️ 컷 ${t.index}: 영상에서 말풍선을 찾지 못했습니다. 말풍선이 있는 장면으로 다시 만들려면 요청에 "다시 만들어서"를 넣어 주세요.`);
        } else {
          saveOverlay(projectDir, { cut: t.index, sourceId: pick.sourceId, text: d.text, lines: d.lines.length ? d.lines : [d.text], track, raw: d.boxes, createdAt: new Date().toISOString() });
          console.log(`   ✍️ 컷 ${t.index}: 말풍선에 "${d.text}" 글자를 얹었습니다(영상은 그대로, 영상 비용 없음).`);
        }
        textOnly.push(t.index);
        continue;
      }
      if (d.image) p.image = d.image;
      if (d.motion) p.motion = d.motion;
      if (d.action === "regenerate_and_text" && d.text) textFor.set(t.index, { text: d.text, lines: d.lines.length ? d.lines : [d.text] });
    }
    const planFile = path.join(dir, "plan.json");
    const saved = readJson<Record<string, unknown>>(planFile) ?? {};
    fs.writeFileSync(planFile, JSON.stringify({ ...saved, cuts: plan.cuts }, null, 2) + "\n");
    targets.splice(0, targets.length, ...targets.filter((t) => !textOnly.includes(t.index)));
    if (!targets.length) {
      console.log(`\n✅ 영상은 그대로 두고 글자만 얹었습니다. 렌더하면 완성 영상에 들어갑니다.`);
      return { made: [], total: 0 };
    }
  }

  needKeys();
  const sheet = path.join(dir, "characters.jpg");
  const needSheet = !fs.existsSync(sheet) || opts.replan || refsChanged;
  const clipSecs = targets.map((t) => clampSec(opts.model, t.len));
  const usd = (needSheet ? IMAGE_USD : 0) + targets.length * IMAGE_USD + clipSecs.reduce((a, s) => a + s, 0) * spec.usdPerSec;
  console.log(`\n💰 3D 애니메이션 만들기 — ${spec.label}`);
  console.log(`   컷 ${targets.length}개 · 영상 모두 ${clipSecs.reduce((a, s) => a + s, 0)}초(모델 최소 ${spec.min}초 단위로 맞춤) · 그림 ${targets.length + (needSheet ? 1 : 0)}장`);
  console.log(`   예상 ${money(usd)} (다시 만들면 그만큼 더 듭니다)`);
  if (!withinMonthLimit(usd)) return null;
  if (!(await askYes(opts.autoYes))) {
    console.log("취소했습니다. 비용은 나가지 않았습니다.");
    return null;
  }

  const style = `${plan.style}. ${plan.world}`;
  const cast = plan.characters.map((c) => `${c.name}: ${c.look}`).join(" ");
  if (needSheet) {
    console.log("   캐릭터 시트 그리는 중…");
    await makeImage(
      `Character sheet, full body, all characters and objects side by side on a plain soft background. ${cast}. Style: ${style}.${refs.length ? " The attached reference images are authoritative: reproduce any product from them faithfully as a 3D object (shape, material, colors, label layout)." : " No text."}`,
      refs,
      sheet,
    );
    logSpend({ project, stage: "anim_image", model: IMAGE_MODEL, usd: IMAGE_USD, detail: "characters" });
  }

  const made: number[] = [];
  for (const [i, t] of targets.entries()) {
    const p = plan.cuts.find((x) => x.cut === t.index)!;
    const num = String(t.index).padStart(2, "0");
    const img = path.join(dir, `cut-${num}.jpg`);
    const vid = path.join(dir, `cut-${num}.mp4`);
    try {
      process.stdout.write(`   컷 ${t.index}: 장면 그림…`);
      await makeImage(
        `${p.image}. Characters and objects (keep exactly as in the first reference image, the sheet): ${cast}. Style: ${style}. Vertical 9:16.${refs.length ? " Any product must match the attached product reference exactly; no other text." : " No text, no letters."}`,
        [sheet, ...refs],
        img,
      );
      logSpend({ project, stage: "anim_image", model: IMAGE_MODEL, usd: IMAGE_USD, detail: `cut ${t.index}` });
      process.stdout.write(` 움직이는 영상(${clipSecs[i]}초)…`);
      const motion = `${p.motion}. In a single continuous shot. No scene cuts. Keep the characters and style exactly as in the image. No text. No dialogue.`;
      if (opts.model === "omni") await videoOmni(img, motion, clipSecs[i]!, vid);
      else await videoFal(opts.model, img, motion, clipSecs[i]!, vid);
      logSpend({ project, stage: "anim_video", model: opts.model, usd: clipSecs[i]! * spec.usdPerSec, detail: `cut ${t.index} ${clipSecs[i]}s` });
      const dur = await seconds(vid);
      const pick: BrollPick = {
        cut: t.index,
        query: `AI 3D · ${p.image.slice(0, 80)}`,
        file: path.relative(projectDir, vid),
        provider: "ai",
        sourceId: Math.floor(Date.now() / 1000), // 다시 만들면 손질 파일도 새로
        sourceUrl: "",
        author: spec.label,
        authorUrl: "",
        width: 720,
        height: 1280,
        duration: dur,
        fit: "세로 원본",
        lowRes: false,
        aiMatch: true,
      } as BrollPick;
      const k = picks.findIndex((x) => x.cut === t.index);
      if (k >= 0) picks[k] = pick;
      else picks.push(pick);
      picks.sort((a, b) => a.cut - b.cut);
      fs.writeFileSync(listFile, JSON.stringify(picks, null, 2) + "\n"); // 컷마다 저장(중간에 멈춰도 만든 것은 남음)
      made.push(t.index);
      process.stdout.write(` 완료\n`);
      // 말풍선 글자: 새 영상에 맞춰 위치를 다시 찾는다. 글자 요청이 없으면 예전 글자는 뺀다(위치가 달라져서)
      const want = textFor.get(t.index);
      if (want) {
        const loc = await locateBubble(projectDir, t.index, vid, opts.autoYes);
        const track = loc ? await buildTrack(loc.frames, loc.boxes) : [];
        if (track.some((k) => k.v)) {
          saveOverlay(projectDir, { cut: t.index, sourceId: pick.sourceId, ...want, track, raw: loc!.boxes, createdAt: new Date().toISOString() });
          console.log(`   ✍️ 컷 ${t.index}: 말풍선에 "${want.text}" 글자를 얹었습니다.`);
        } else console.log(`   ⚠️ 컷 ${t.index}: 새 영상에서 말풍선을 찾지 못해 글자는 넣지 못했습니다.`);
      } else if (readOverlays(projectDir).some((o) => o.cut === t.index) && removeOverlay(projectDir, t.index)) {
        console.log(`   컷 ${t.index}: 영상이 새로 바뀌어 예전 말풍선 글자는 뺐습니다. 필요하면 다시 요청해 주세요.`);
      }
    } catch (e) {
      process.stdout.write(" 실패\n");
      console.log(`   ⚠️ 컷 ${t.index}: ${(e as Error).message}`);
    }
  }
  if (made.length) writeCredits(projectDir, picks);
  const meta = readJson<Record<string, any>>(path.join(projectDir, "project.json")) ?? {};
  meta.anim = { ...(meta.anim ?? {}), model: opts.model, updated: new Date().toISOString() };
  fs.writeFileSync(path.join(projectDir, "project.json"), JSON.stringify(meta, null, 2) + "\n");
  console.log(`\n✅ 3D 애니메이션 컷 ${made.length}/${targets.length}개를 만들었습니다.${made.length < targets.length ? " 실패한 컷은 다시 시도할 수 있어요." : ""} 렌더하면 영상에 들어갑니다.`);
  return { made, total: targets.length };
}
