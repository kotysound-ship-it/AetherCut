import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { askStructured } from "./claude.js";
import { ffmpeg } from "./ffbin.js";

/**
 * 개선 #13 (2026-12-07): 컷 하나만 3D로 다시 만들 때 요청 글이 무시되던 문제.
 *  - 요청 글을 AI(Claude)가 먼저 읽고 "지금 영상에 글자만 얹기" 또는 "그 컷 장면을 고쳐 다시 만들기"를 정한다.
 *  - 말풍선 글자는 AI 영상에 그리지 않고(한글이 자주 틀림) 렌더할 때 말풍선 위치를 따라 얹는다(무료, 정확).
 * 말풍선 위치: 영상에서 고르게 뽑은 장면들에서 AI가 말풍선 몸통 상자를 찾고 → 흰 영역 분석으로 다듬고 → 사이를 이어 준다.
 */

const run = promisify(execFile);

/** 말풍선 위치 한 점. t = 원본 영상 기준 초, x·y·w·h = 화면 비율(0~1), v = 보이는지 */
export type BubbleKey = { t: number; x: number; y: number; w: number; h: number; v: boolean };
export type BubbleOverlay = { cut: number; sourceId: number; text: string; lines: string[]; track: BubbleKey[]; raw?: AiBox[]; createdAt: string };
export type AiBox = { frame: number; visible: boolean; x: number; y: number; w: number; h: number };

const fileOf = (projectDir: string) => path.join(projectDir, "assets", "ai3d", "overlays.json");

export function readOverlays(projectDir: string): BubbleOverlay[] {
  try {
    return JSON.parse(fs.readFileSync(fileOf(projectDir), "utf8")) as BubbleOverlay[];
  } catch {
    return [];
  }
}
export function writeOverlays(projectDir: string, list: BubbleOverlay[]) {
  fs.mkdirSync(path.dirname(fileOf(projectDir)), { recursive: true });
  fs.writeFileSync(fileOf(projectDir), JSON.stringify(list.sort((a, b) => a.cut - b.cut), null, 2) + "\n");
}
export function saveOverlay(projectDir: string, o: BubbleOverlay) {
  writeOverlays(projectDir, [...readOverlays(projectDir).filter((x) => x.cut !== o.cut), o]);
}
export function removeOverlay(projectDir: string, cut: number): boolean {
  const list = readOverlays(projectDir);
  const left = list.filter((x) => x.cut !== cut);
  writeOverlays(projectDir, left);
  return left.length !== list.length;
}

export async function duration(file: string): Promise<number> {
  const { bin, env } = ffmpeg("ffprobe");
  const { stdout } = await run(bin, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { env });
  return Number(stdout.trim()) || 0;
}

/** 영상에서 n장을 고르게 뽑는다(JPEG, 작게). [{t, file}] */
export async function sampleFrames(video: string, n: number, outDir: string): Promise<{ t: number; file: string }[]> {
  const dur = await duration(video);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const { bin, env } = ffmpeg();
  const out: { t: number; file: string }[] = [];
  for (let i = 0; i < n; i++) {
    const t = Math.min(dur - 0.05, (dur * (i + 0.5)) / n);
    const file = path.join(outDir, `f${String(i + 1).padStart(2, "0")}.jpg`);
    await run(bin, ["-y", "-v", "error", "-ss", t.toFixed(3), "-i", video, "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "4", file], { env });
    out.push({ t: Math.round(t * 1000) / 1000, file });
  }
  return out;
}

// ── 요청 해석 + 말풍선 찾기(Claude 한 번)
const Box = z.object({
  frame: z.number().int().describe("장면 번호(1부터)"),
  visible: z.boolean().describe("이 장면에 말풍선이 보이는지"),
  x: z.number().describe("말풍선 몸통(꼬리 제외) 왼쪽, 0~1000"),
  y: z.number().describe("위쪽, 0~1000"),
  w: z.number().describe("너비, 0~1000"),
  h: z.number().describe("높이, 0~1000"),
});
const Decision = z.object({
  action: z
    .enum(["text_only", "regenerate", "regenerate_and_text"])
    .describe("text_only: 지금 영상은 그대로 두고 말풍선에 글자만 얹기 / regenerate: 장면을 고쳐 다시 만들기 / regenerate_and_text: 다시 만들고 그 말풍선에 글자도 얹기"),
  text: z.string().describe("말풍선에 넣을 글(사용자가 쓴 그대로, 따옴표 없이). 글자 요청이 없으면 빈 문자열"),
  lines: z.array(z.string()).describe("text 를 말풍선 안에 1~2줄로 자연스럽게 나눈 것(한 줄 최대 약 8자). 글자 요청이 없으면 빈 배열"),
  boxes: z.array(Box).describe("text_only 일 때만: 장면마다 말풍선 몸통 상자. 아니면 빈 배열"),
  image: z.string().describe("regenerate 계열일 때만: 이 컷 첫 장면 그림 지시(영어, 기존 지시를 요청대로 고친 것). 아니면 빈 문자열"),
  motion: z.string().describe("regenerate 계열일 때만: 움직임 지시(영어). 아니면 빈 문자열"),
  summary: z.string().describe("한국어 한 문장: 무엇을 하기로 했는지"),
});
export type CutDecision = z.infer<typeof Decision>;

const DECIDE_SYSTEM = `You help edit ONE cut of a short vertical 3D animated video. The user wrote a request in Korean for this cut.
Decide what to do:
- "text_only": the user wants to keep the current animation and only add words (e.g. inside a speech bubble). Nothing is regenerated; the words are drawn on top later, exactly. Choose this whenever the user says to keep the animation (e.g. "그대로") and asks for text, and a speech bubble is visible in the frames.
- "regenerate": the user wants the picture or motion changed. Rewrite this cut's English image and motion prompts to satisfy the request, keeping characters, style and everything else the same.
- "regenerate_and_text": changes are needed AND words must appear (e.g. there is no speech bubble yet). Rewrite the prompts so a large, clearly visible, EMPTY white speech bubble is in the shot for the whole clip; the words are drawn on top later.
Never put letters or words into image/motion prompts: AI video draws Korean text wrongly. On-screen words always go in "text".
For text_only, give a box for EVERY frame you are shown: the speech bubble's main body (the rounded part, without the tail), in 0-1000 coordinates of that frame (x,y = top-left). Be precise; if the bubble is not visible in a frame, set visible false.`;

const LOCATE_SYSTEM = `Find the speech bubble in each frame of a short vertical video clip. For EVERY frame give the bubble's main body (the rounded part, without the tail) as a box in 0-1000 coordinates of that frame (x,y = top-left). Be precise. If no bubble is visible in a frame, set visible false.`;
const Located = z.object({ boxes: z.array(Box) });

const FRAMES = 10;

export async function decideCut(opts: {
  projectDir: string;
  cut: number;
  note: string;
  prompts: { image: string; motion: string } | null;
  video: string | null;
  keyImage: string | null;
  autoYes: boolean;
}): Promise<{ decision: CutDecision; frames: { t: number; file: string }[] } | null> {
  const frames = opts.video ? await sampleFrames(opts.video, FRAMES, path.join(opts.projectDir, "assets", "ai3d", "frames")) : [];
  const images = [
    ...(opts.keyImage && !frames.length ? [{ label: "지금 이 컷의 첫 장면 그림", file: opts.keyImage }] : []),
    ...frames.map((f, i) => ({ label: `장면 ${i + 1} (지금 영상 ${f.t.toFixed(2)}초)`, file: f.file })),
  ];
  const decision = await askStructured({
    what: `컷 ${opts.cut} 요청 읽기(글자만 얹을지, 다시 만들지)`,
    system: DECIDE_SYSTEM,
    userText: `사용자 요청(컷 ${opts.cut}): ${opts.note}\n\n지금 이 컷의 지시(영어):\n- image: ${opts.prompts?.image ?? "(없음)"}\n- motion: ${opts.prompts?.motion ?? "(없음)"}\n\n${frames.length ? `위 장면 ${frames.length}장은 지금 영상에서 고르게 뽑은 것입니다.` : "아직 이 컷의 영상이 없습니다(text_only 불가)."}`,
    schema: Decision,
    outputLow: 300,
    outputHigh: 1500,
    project: path.basename(opts.projectDir),
    stage: "anim_edit",
    autoYes: opts.autoYes,
    waitingMessage: "AI가 요청을 읽고 말풍선 위치를 보는 중…",
    images,
  });
  if (!decision) return null;
  if (decision.action === "text_only" && !frames.length) decision.action = "regenerate_and_text";
  return { decision, frames };
}

/** 새로 만든 영상에서 말풍선 위치만 찾는다(글자 얹기용). 취소하면 null */
export async function locateBubble(projectDir: string, cut: number, video: string, autoYes: boolean) {
  const frames = await sampleFrames(video, FRAMES, path.join(projectDir, "assets", "ai3d", "frames"));
  const r = await askStructured({
    what: `컷 ${cut} 새 영상에서 말풍선 위치 찾기(글자 얹기용)`,
    system: LOCATE_SYSTEM,
    userText: `장면 ${frames.length}장의 말풍선 몸통 상자를 장면마다 하나씩 알려 주세요.`,
    schema: Located,
    outputLow: 300,
    outputHigh: 1000,
    project: path.basename(projectDir),
    stage: "anim_edit",
    autoYes,
    waitingMessage: "AI가 새 영상에서 말풍선 위치를 찾는 중…",
    images: frames.map((f, i) => ({ label: `장면 ${i + 1} (${f.t.toFixed(2)}초)`, file: f.file })),
  });
  return r ? { boxes: r.boxes, frames } : null;
}

// ── 위치 다듬기: 흰 말풍선 영역을 픽셀로 찾아 AI 상자를 바로잡는다
async function rawFrame(file: string, W: number, H: number): Promise<Buffer> {
  const { bin, env } = ffmpeg();
  const { stdout } = await run(bin, ["-v", "error", "-i", file, "-vf", `scale=${W}:${H}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], {
    env,
    encoding: "buffer",
    maxBuffer: W * H * 3 + 1024,
  });
  return stdout as unknown as Buffer;
}

/** 상자 주변에서 하얀(밝고 색이 거의 없는) 덩어리를 찾아 그 테두리 상자를 돌려준다. 믿기 어려우면 null */
export function refineBox(px: Buffer, W: number, H: number, b: { x: number; y: number; w: number; h: number }) {
  const pad = 0.15;
  const x0 = Math.max(0, Math.floor((b.x - b.w * pad) * W));
  const x1 = Math.min(W - 1, Math.ceil((b.x + b.w * (1 + pad)) * W));
  const y0 = Math.max(0, Math.floor((b.y - b.h * pad) * H));
  const y1 = Math.min(H - 1, Math.ceil((b.y + b.h * (1 + pad)) * H));
  const white1 = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return false;
    const i = (y * W + x) * 3;
    const r = px[i]!, g = px[i + 1]!, bl = px[i + 2]!;
    const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl);
    return mn > 175 && mx - mn < 40;
  };
  // 둘레 2칸까지 모두 하얀 점만(얇게 이어진 옆 물체—은색 포장지 등—와 떨어뜨리기)
  const E = 2;
  const white = (x: number, y: number) => white1(x, y) && white1(x + E, y) && white1(x - E, y) && white1(x, y + E) && white1(x, y - E);
  // 상자 가운데에서 가장 가까운 흰 점에서 시작
  const cx = Math.round((b.x + b.w / 2) * W), cy = Math.round((b.y + b.h / 2) * H);
  let seed: [number, number] | null = null;
  for (let r = 0; r < Math.max(b.w * W, b.h * H) / 2 && !seed; r++) {
    for (let dy = -r; dy <= r && !seed; dy++)
      for (let dx = -r; dx <= r && !seed; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = cx + dx, y = cy + dy;
        if (x >= x0 && x <= x1 && y >= y0 && y <= y1 && white(x, y)) seed = [x, y];
      }
  }
  if (!seed) return null;
  const seen = new Uint8Array(W * H);
  const stack = [seed];
  let minX = W, maxX = 0, minY = H, maxY = 0, n = 0;
  while (stack.length) {
    const [x, y] = stack.pop()!;
    if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    const k = y * W + x;
    if (seen[k] || !white(x, y)) continue;
    seen[k] = 1;
    n++;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
  const r = { x: (minX - E) / W, y: (minY - E) / H, w: (maxX - minX + 1 + 2 * E) / W, h: (maxY - minY + 1 + 2 * E) / H };
  // 겹침(IoU)이 낮으면(옆의 흰 물체와 붙은 경우 등) 버린다
  const ix = Math.max(0, Math.min(r.x + r.w, b.x + b.w) - Math.max(r.x, b.x));
  const iy = Math.max(0, Math.min(r.y + r.h, b.y + b.h) - Math.max(r.y, b.y));
  const inter = ix * iy;
  const iou = inter / (r.w * r.h + b.w * b.h - inter);
  if (iou < 0.5 || n < 30) return null;
  // 흰 덩어리엔 꼬리가 붙어 있을 수 있어, 아래쪽은 AI 상자를 넘지 않게 한다
  const bottom = Math.min(r.y + r.h, b.y + b.h * 1.05);
  return { x: r.x, y: r.y, w: r.w, h: Math.max(b.h * 0.6, bottom - r.y) };
}

/** AI 상자(0~1000) → 다듬은 위치 목록 */
export async function buildTrack(frames: { t: number; file: string }[], boxes: z.infer<typeof Box>[]): Promise<BubbleKey[]> {
  const W = 180, H = 320;
  const track: BubbleKey[] = [];
  for (const [i, f] of frames.entries()) {
    const b = boxes.find((x) => x.frame === i + 1);
    if (!b || !b.visible || b.w <= 0 || b.h <= 0) {
      track.push({ t: f.t, x: 0, y: 0, w: 0, h: 0, v: false });
      continue;
    }
    const nb = { x: b.x / 1000, y: b.y / 1000, w: b.w / 1000, h: b.h / 1000 };
    let fixed: ReturnType<typeof refineBox> = null;
    try {
      fixed = refineBox(await rawFrame(f.file, W, H), W, H, nb);
    } catch {
      fixed = null;
    }
    const use = fixed ?? nb;
    const r4 = (n: number) => Math.round(n * 10000) / 10000;
    track.push({ t: f.t, x: r4(use.x), y: r4(use.y), w: r4(use.w), h: r4(use.h), v: true });
  }
  return track;
}
