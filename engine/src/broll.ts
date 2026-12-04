import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { askStructured } from "./claude.js";
import { ENGINE_DIR } from "./paths.js";
import type { Storyboard } from "./storyboard.js";

// 무료 스톡 영상 공급처. .env 에 키가 있는 곳을 쓴다(둘 다 있으면 Pixabay 우선).
// 조건 요약은 docs/decisions.md 참고. 두 곳 모두 상업적 사용 가능, 출처는 credits.md 에 기록.
const ENV_FILE = path.resolve(ENGINE_DIR, "..", ".env");
const CACHE_HOURS = 24; // Pixabay 요청 규칙: 검색 결과는 24시간 저장해 두고 재사용

type Rendition = { width: number; height: number; link: string };
type Candidate = {
  provider: "pixabay" | "pexels";
  id: number;
  pageUrl: string;
  author: string;
  authorUrl: string;
  duration: number;
  files: Rendition[];
  tags: string[]; // 공급처가 붙인 영상 설명 단어(관련성 확인용)
  thumb: string | null; // 미리보기 그림 주소(AI 확인용)
};

export type BrollPick = {
  cut: number;
  query: string;
  file: string; // 프로젝트 폴더 기준 경로
  provider: "pixabay" | "pexels" | "mine" | "ai"; // mine = 직접 촬영(footage.ts), ai = AI 3D 애니메이션(anim.ts)
  sourceId: number;
  sourceUrl: string;
  author: string;
  authorUrl: string;
  width: number;
  height: number;
  duration: number;
  fit: "세로 원본" | "가로→세로 자르기";
  lowRes: boolean; // 세로로 자르면 1080px 폭이 안 되는 경우
  relevance?: number; // 검색어 단어 중 영상 설명에 들어 있는 비율(0~1)
  aiMatch?: boolean; // AI가 미리보기를 보고 장면 설명과 맞다고 했는지(확인 안 했으면 없음)
  from?: number; // 원본 안에서 쓸 시작 지점(초). 직접 촬영 영상은 AI가 고른 지점, 없으면 가운데 구간
  aiReason?: string;
};

type Provider = { name: "pixabay" | "pexels"; search: (q: string) => Promise<Candidate[]> };

export function getProvider(): Provider {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const pixabay = process.env.PIXABAY_API_KEY?.trim();
  const pexels = process.env.PEXELS_API_KEY?.trim();
  if (pixabay) return { name: "pixabay", search: (q) => searchPixabay(q, pixabay) };
  if (pexels) return { name: "pexels", search: (q) => searchPexels(q, pexels) };
  throw new Error(
    "스톡 영상 API 키가 없습니다. AetherCut 폴더의 .env 파일에 PIXABAY_API_KEY=키 를 적어 주세요.",
  );
}

function checkStatus(res: Response, name: string) {
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    throw new Error(`${name} API 키가 올바르지 않습니다. .env 파일의 키를 확인해 주세요.`);
  }
  if (res.status === 429) {
    throw new Error(`${name} 검색 한도를 넘었습니다. 잠시(1분~1시간) 뒤 다시 실행해 주세요.`);
  }
  if (!res.ok) throw new Error(`${name} 검색 실패 (${res.status})`);
}

// ── Pixabay (https://pixabay.com/api/docs/) — 세로 필터가 없어 크기를 보고 직접 고른다.
async function searchPixabay(q: string, key: string): Promise<Candidate[]> {
  const url = `https://pixabay.com/api/videos/?${new URLSearchParams({
    key,
    q: q.slice(0, 100),
    safesearch: "true",
    per_page: "30",
  })}`;
  const res = await fetch(url);
  checkStatus(res, "Pixabay");
  type Hit = {
    id: number;
    pageURL: string;
    duration: number;
    user: string;
    user_id: number;
    tags?: string;
    heading?: string;
    description?: string;
    isLowQuality?: boolean;
    videos: Record<string, { url: string; width: number; height: number; size: number; thumbnail?: string }>;
  };
  const data = (await res.json()) as { hits: Hit[] };
  return data.hits.filter((h) => !h.isLowQuality).map((h) => ({
    provider: "pixabay",
    id: h.id,
    pageUrl: h.pageURL,
    author: h.user,
    authorUrl: `https://pixabay.com/users/${h.user}-${h.user_id}/`,
    duration: h.duration,
    files: Object.values(h.videos)
      .filter((v) => v.url && v.width && v.height)
      .map((v) => ({ width: v.width, height: v.height, link: v.url })),
    tags: `${h.tags ?? ""} ${h.heading ?? ""} ${h.description ?? ""}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean),
    thumb: h.videos.tiny?.thumbnail ?? h.videos.small?.thumbnail ?? null,
  }));
}

// ── Pexels (https://www.pexels.com/api/documentation/) — 2026-12 현재 새 키 발급 중단. 키가 있으면 사용.
async function searchPexels(q: string, key: string): Promise<Candidate[]> {
  const url = `https://api.pexels.com/v1/videos/search?${new URLSearchParams({
    query: q,
    orientation: "portrait",
    per_page: "15",
  })}`;
  const res = await fetch(url, { headers: { Authorization: key } });
  checkStatus(res, "Pexels");
  type Video = {
    id: number;
    url: string;
    image?: string;
    duration: number;
    user: { name: string; url: string };
    video_files: { file_type: string; width: number | null; height: number | null; link: string }[];
  };
  const data = (await res.json()) as { videos: Video[] };
  return data.videos.map((v) => ({
    provider: "pexels",
    id: v.id,
    pageUrl: v.url,
    author: v.user.name,
    authorUrl: v.user.url,
    duration: v.duration,
    files: v.video_files
      .filter((f) => f.file_type === "video/mp4" && f.width && f.height)
      .map((f) => ({ width: f.width!, height: f.height!, link: f.link })),
    // Pexels 는 태그가 없어 주소의 설명 부분(예: /video/man-repairing-engine-123/)을 쓴다.
    tags: (v.url.split("/video/")[1] ?? "").toLowerCase().split(/[-/]+/).filter((w) => w && !/^\d+$/.test(w)),
    thumb: v.image ?? null,
  }));
}

/** 같은 검색어는 24시간 동안 다시 묻지 않는다(공급처 규칙 + 한도 절약). */
async function cachedSearch(p: Provider, q: string, cacheDir: string): Promise<Candidate[]> {
  // v3: 영상 설명 단어·미리보기 주소를 함께 저장하도록 바뀌어 예전 저장분은 쓰지 않는다.
  const file = path.join(cacheDir, `v3_${p.name}_${q.replace(/[^a-z0-9]+/gi, "_").slice(0, 60)}.json`);
  if (fs.existsSync(file)) {
    const ageH = (Date.now() - fs.statSync(file).mtimeMs) / 3_600_000;
    if (ageH < CACHE_HOURS) return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  const result = await p.search(q);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(result));
  return result;
}

const STOP = new Set(["a", "an", "the", "of", "on", "in", "at", "to", "with", "and", "or", "for", "up", "close", "closeup", "shot", "view", "video", "footage", "slow", "motion", "fast", "moving", "working"]);

/** 검색어의 뜻 있는 단어 중 영상 설명(tags)에 들어 있는 비율(0~1). 같은 단어이거나 복수형(s·es)일 때만 같은 말로 본다. */
export function relevance(query: string, tags: string[]): number {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w));
  if (!words.length || !tags.length) return 0;
  const base = (w: string) => w.replace(/(es|s)$/, "");
  const set = new Set(tags.flatMap((t) => t.split(/[^a-z0-9]+/)).filter(Boolean).map(base));
  const hit = words.filter((w) => set.has(base(w))).length;
  return hit / words.length;
}

/**
 * 9:16 화면에 쓸 파일 하나를 고른다. 점수가 높은 순:
 * 1) 세로 영상, 폭 1080px 이상 → 그중 가장 작은 파일(용량 절약)
 * 2) 가로 영상, 가운데를 세로로 잘랐을 때 폭 1080px 이상(보통 4K) → 그중 가장 작은 파일
 * 3) 그 외 → 가장 큰 파일(조금 흐릿할 수 있음, lowRes 표시)
 */
export function chooseFile(files: Rendition[]): { file: Rendition; fit: BrollPick["fit"]; lowRes: boolean } | null {
  if (!files.length) return null;
  // 세로로 잘랐을 때 남는 폭(세로 영상은 그대로)
  const usableWidth = (f: Rendition) =>
    f.height > f.width ? f.width : Math.floor((f.height * 9) / 16);
  const fitOf = (f: Rendition): BrollPick["fit"] => (f.height > f.width ? "세로 원본" : "가로→세로 자르기");

  const portrait = files.filter((f) => f.height > f.width && f.width >= 1080).sort((a, b) => a.width - b.width);
  if (portrait.length) return { file: portrait[0]!, fit: "세로 원본", lowRes: false };

  const croppable = files.filter((f) => f.height <= f.width && usableWidth(f) >= 1080).sort((a, b) => a.height - b.height);
  if (croppable.length) return { file: croppable[0]!, fit: "가로→세로 자르기", lowRes: false };

  const best = [...files].sort((a, b) => usableWidth(b) - usableWidth(a))[0]!;
  return { file: best, fit: fitOf(best), lowRes: true };
}

async function download(url: string, dest: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`영상 내려받기 실패 (${res.status})`);
  const tmp = `${dest}.part`;
  await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(tmp));
  fs.renameSync(tmp, dest);
}

type Found = { c: Candidate; q: string; choice: NonNullable<ReturnType<typeof chooseFile>>; rel: number; score: number };

/**
 * 컷 하나의 후보를 점수 순으로(1-9 개선): ① 검색어와 관련(영상 태그·제목·설명에 검색어 단어가 있는지) ② 화질 ③ 공급처 검색 순위.
 * 예전에는 화질만 보고 골라, 관련 없는 세로 영상이 뽑히는 일이 있었다.
 */
export async function candidatesFor(provider: Provider, queries: string[], need: number, used: Set<string>, cacheDir: string, k = 3): Promise<Found[]> {
  const all = new Map<string, Found>();
  for (const q of queries) {
    const list = await cachedSearch(provider, q, cacheDir);
    list.forEach((c, i) => {
      const key = `${c.provider}:${c.id}`;
      if (used.has(key) || c.duration < need) return;
      const choice = chooseFile(c.files);
      if (!choice) return;
      const rel = relevance(q, c.tags);
      // 검색어 단어를 모두 담은 영상이 압도적으로 앞서게(rel²), 화질·순위는 비슷할 때만 가른다.
      const score = rel * rel * 4 + (choice.lowRes ? 0 : 0.6) + 0.4 * (1 - i / Math.max(1, list.length));
      const prev = all.get(key);
      if (!prev || score > prev.score) all.set(key, { c, q, choice, rel, score });
    });
  }
  return [...all.values()].sort((a, b) => b.score - a.score).slice(0, k);
}

// ── AI 확인: 컷마다 후보 미리보기 그림을 Claude가 보고 장면 설명에 맞는 것을 고른다(유료, 승인 후).
const run = promisify(execFile);
const Check = z.object({
  cuts: z.array(
    z.object({
      cut: z.number().int(),
      choice: z.number().int().describe("맞는 후보 번호(1부터). 어느 것도 장면 설명과 맞지 않으면 0"),
      reason: z.string().describe("10~30자"),
      retry_queries: z
        .array(z.string())
        .describe("choice 가 0일 때만: 다시 찾을 영어 검색어 2~3개(앞서 쓴 검색어와 다르게). 맞는 후보가 있으면 빈 배열"),
    }),
  ),
});

/** 미리보기 그림을 받아 폭 320px JPEG로 줄인다(macOS 기본 도구 sips). */
async function thumbnail(url: string, out: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`미리보기 받기 실패 (${res.status})`);
  const raw = `${out}.src.jpg`;
  fs.writeFileSync(raw, Buffer.from(await res.arrayBuffer()));
  await run("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "70", "-Z", "320", raw, "--out", out]);
  fs.rmSync(raw, { force: true });
}

export type Verdict = { choice: number; reason: string; retry: string[] };

export async function aiCheck(
  projectDir: string,
  cuts: { cut: Storyboard["cuts"][number]; options: Found[]; queries: string[] }[],
  autoYes: boolean,
  round = 1,
): Promise<Map<number, Verdict> | null> {
  const thumbDir = path.join(projectDir, "assets", ".thumbs");
  fs.mkdirSync(thumbDir, { recursive: true });
  const images: { label: string; file: string }[] = [];
  const lines: string[] = [];
  process.stdout.write("   후보 미리보기를 받는 중…");
  for (const { cut, options, queries } of cuts) {
    lines.push(`컷 ${cut.index}: ${cut.visual} (나레이션 ${cut.line}번 문장 · 이번 검색어: ${queries.join(", ")}) — 후보 ${options.length}개`);
    for (const [k, o] of options.entries()) {
      if (!o.c.thumb) continue;
      const file = path.join(thumbDir, `${o.c.provider}-${o.c.id}.jpg`);
      try {
        if (!fs.existsSync(file)) await thumbnail(o.c.thumb, file);
        images.push({ label: `[컷 ${cut.index} 후보 ${k + 1}]`, file });
      } catch {
        // 미리보기를 못 받은 후보는 AI에게 보여 주지 않는다(점수 순 그대로 남음).
      }
    }
  }
  process.stdout.write(` ${images.length}장\n`);
  if (!images.length) {
    console.log("   미리보기를 받지 못해 AI 확인은 건너뜁니다(검색어 관련성 순으로 고릅니다).");
    return null;
  }
  const result = await askStructured({
    what:
      round === 1
        ? `배경 영상 맞는지 확인(컷 ${cuts.length}개 · 미리보기 ${images.length}장) — 안 맞는 컷은 다른 검색어로 최대 ${MAX_RETRY}번 더 찾고 그때마다 다시 묻습니다`
        : `안 맞던 컷 다시 찾기 ${round - 1}/${MAX_RETRY}회차(컷 ${cuts.length}개 · 미리보기 ${images.length}장)`,
    system: `당신은 숏폼 영상 편집자입니다. 컷마다 '장면 설명'과 무료 스톡 영상 후보의 미리보기 그림을 보고,
장면 설명(=나레이션 내용)과 가장 잘 맞는 후보 번호를 고릅니다.
- 기준: 나레이션을 들으며 이 장면을 본 시청자가 "말과 화면이 맞다"고 느끼는가. 어색하면 0.
- 주제와 관계없는 장면(예: 엔진 설명에 풍경·꽃밭·도시 전경, 자동차 엔진 설명에 전기톱·시계)은 고르지 않습니다.
- 완벽히 같지 않아도 같은 주제·물건이 화면에 분명히 보이면 고릅니다. 겉모습만 비슷한 다른 물건은 안 됩니다.
- 미리보기는 영상의 한 장면이라 조금 다를 수 있음을 감안합니다.
- 0을 고른 컷에는 retry_queries 에 다시 찾을 영어 검색어 2~3개를 줍니다. 무료 스톡 영상 사이트(Pixabay)에 실제로 많이 있을 법한
  짧고 흔한 말(2~3단어)로, 앞서 쓴 검색어와 다르게 씁니다. 딱 맞는 장면이 드물면 같은 뜻을 전하는 비슷한 장면도 좋습니다
  (예: "engine dyno" → "car mechanic engine", "motor test bench"). 맞는 후보가 있으면 빈 배열.`,
    userText: ["컷별 장면 설명:", ...lines, "", "cuts 에 컷마다 하나씩 답해 주세요."].join("\n"),
    schema: Check,
    images,
    outputLow: 400 + cuts.length * 25,
    outputHigh: 800 + cuts.length * 45,
    project: path.basename(projectDir),
    stage: "04_broll_check",
    autoYes,
    waitingMessage: "🧐 장면과 맞는지 확인하는 중… (20초~1분)",
  });
  fs.rmSync(thumbDir, { recursive: true, force: true });
  if (!result) return null;
  return new Map(result.cuts.map((c) => [c.cut, { choice: c.choice, reason: c.reason, retry: c.retry_queries }]));
}

const MAX_RETRY = 2; // 안 맞는 컷을 다른 검색어로 다시 찾는 최대 횟수

/**
 * 스토리보드의 컷마다 B-roll 영상을 하나씩 찾아 내려받는다.
 * 1) 컷마다 후보 3개를 고른다(무료, 검색어 관련성 순) → 2) (선택) AI가 미리보기를 보고 고른다(유료, 승인 후)
 *    → 2-1) 맞는 후보가 없는 컷은 AI가 준 새 검색어로 다시 찾아 다시 확인(최대 MAX_RETRY번, 매번 승인)
 *    → 그래도 없으면 그 컷은 비워 둔다(엉뚱한 영상을 넣지 않음. 렌더할 때 앞 컷 영상이 이어짐) → 3) 내려받기.
 * - AI 확인을 안 하면(--no-ai) 예전처럼 검색어 관련성이 가장 높은 영상을 쓴다.
 * - 이미 받은 컷은 건너뛴다(다시 실행해도 안전). 같은 영상을 두 컷에 쓰지 않는다. 컷 길이보다 짧은 영상은 피한다.
 */
export async function collectBroll(projectDir: string, redo: number[] = [], opts: { ai?: boolean; autoYes?: boolean } = {}) {
  const boardFile = path.join(projectDir, "03_storyboard.json");
  if (!fs.existsSync(boardFile)) {
    throw new Error("아직 스토리보드가 없습니다. 먼저 npm run storyboard 를 실행해 주세요.");
  }
  const board = JSON.parse(fs.readFileSync(boardFile, "utf8")) as Storyboard;
  const provider = getProvider();

  const brollDir = path.join(projectDir, "assets", "broll");
  const cacheDir = path.join(projectDir, "assets", ".stock-cache");
  fs.mkdirSync(brollDir, { recursive: true });
  const listFile = path.join(projectDir, "assets", "broll.json");
  const picks: BrollPick[] = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, "utf8")) : [];

  // 다시 고르기 요청된 컷은 기존 영상을 지우고, 같은 영상이 또 뽑히지 않게 기억한다.
  const rejected = new Set<string>();
  for (const n of redo) {
    const old = picks.find((p) => p.cut === n);
    if (old) {
      rejected.add(`${old.provider}:${old.sourceId}`);
      // 직접 찍은 영상 원본은 절대 지우지 않는다(목록에서만 뺀다)
      if (old.provider !== "mine") fs.rmSync(path.join(projectDir, old.file), { force: true });
      picks.splice(picks.indexOf(old), 1);
    }
  }

  // 1) 후보 모으기
  const todo: { cut: Storyboard["cuts"][number]; options: Found[]; queries: string[] }[] = [];
  const missing: number[] = [];
  const taken = () => new Set([...picks.map((p) => `${p.provider}:${p.sourceId}`), ...rejected]);
  // 한 번에 확인하는 컷끼리 같은 후보를 받지 않게(두 컷이 같은 영상을 골라 한쪽이 비는 일 방지)
  const offered = new Set<string>();
  const keyOf = (o: Found) => `${o.c.provider}:${o.c.id}`;
  for (const cut of board.cuts) {
    if (picks.some((p) => p.cut === cut.index)) continue;
    const options = await candidatesFor(provider, cut.broll_en, cut.end - cut.start, new Set([...taken(), ...offered]), cacheDir);
    options.forEach((o) => offered.add(keyOf(o)));
    if (!options.length) {
      missing.push(cut.index);
      console.log(`   컷 ${cut.index}: 맞는 영상을 찾지 못했습니다 (${cut.broll_en.join(", ")})`);
      continue;
    }
    todo.push({ cut, options, queries: cut.broll_en });
  }

  // 2) AI 확인(선택)
  let verdict: Map<number, Verdict> | null = null;
  if (opts.ai && todo.length) verdict = await aiCheck(projectDir, todo, opts.autoYes ?? false);
  const mismatched: number[] = [];
  const retried: number[] = []; // 다시 찾아서 맞는 영상을 구한 컷

  // 2-1) 맞는 후보가 없는 컷은 새 검색어로 다시 찾는다. 이미 보여 준 후보는 빼고.
  if (verdict) {
    const shown = new Set(todo.flatMap((t) => t.options.map((o) => `${o.c.provider}:${o.c.id}`)));
    const tried = new Map(todo.map((t) => [t.cut.index, new Set(t.queries.map((q) => q.toLowerCase()))]));
    for (let round = 2; round <= MAX_RETRY + 1; round++) {
      const again: typeof todo = [];
      for (const t of todo) {
        const v = verdict.get(t.cut.index);
        if (v && v.choice >= 1) continue;
        const seen = tried.get(t.cut.index)!;
        const queries = (v?.retry ?? []).map((q) => q.trim()).filter((q) => q && !seen.has(q.toLowerCase())).slice(0, 3);
        if (!queries.length) continue;
        queries.forEach((q) => seen.add(q.toLowerCase()));
        const options = await candidatesFor(provider, queries, t.cut.end - t.cut.start, new Set([...taken(), ...shown]), cacheDir);
        options.forEach((o) => shown.add(keyOf(o)));
        if (options.length) again.push({ cut: t.cut, options, queries });
      }
      if (!again.length) break;
      console.log(`\n🔁 안 맞던 컷 ${again.map((a) => a.cut.index).join(", ")}: 다른 검색어로 다시 찾았습니다.`);
      for (const a of again) console.log(`   컷 ${a.cut.index}: ${a.queries.join(", ")}`);
      const next = await aiCheck(projectDir, again, opts.autoYes ?? false, round);
      if (!next) break; // 취소하면 지금까지 결과로 진행
      for (const a of again) {
        a.options.forEach((o) => shown.add(`${o.c.provider}:${o.c.id}`));
        const v = next.get(a.cut.index);
        if (!v) continue;
        verdict.set(a.cut.index, v);
        if (v.choice >= 1) {
          const t = todo.find((x) => x.cut.index === a.cut.index)!;
          t.options = a.options;
          t.queries = a.queries;
          retried.push(a.cut.index);
        }
      }
    }
  }

  // 3) 고르고 내려받기
  for (const { cut, options } of todo) {
    const used = taken();
    const v = verdict?.get(cut.index);
    // AI가 끝까지 맞는 영상을 못 찾은 컷은 비워 둔다(엉뚱한 영상보다 앞 컷이 이어지는 편이 낫다).
    if (verdict && !(v && v.choice >= 1)) {
      mismatched.push(cut.index);
      console.log(`   컷 ${cut.index}/${board.cuts.length}: 맞는 영상이 없어 비워 둡니다 (${v?.reason ?? "후보 없음"})`);
      continue;
    }
    // AI 확인을 했으면 AI가 고른 후보만 쓴다(다른 컷이 먼저 가져갔으면 비워 둔다).
    const ordered = v ? options.filter((_, i) => i === v.choice - 1) : options;
    const found = ordered.find((o) => !used.has(`${o.c.provider}:${o.c.id}`));
    if (!found) {
      (verdict ? mismatched : missing).push(cut.index);
      if (verdict) console.log(`   컷 ${cut.index}/${board.cuts.length}: 고른 영상을 다른 컷이 먼저 써서 비워 둡니다`);
      continue;
    }
    const aiMatch = verdict ? true : undefined;
    if (!verdict && found.rel === 0) console.log(`   ⚠️ 컷 ${cut.index}: 검색어와 딱 맞는 영상이 없어 가장 가까운 것을 골랐습니다.`);

    const name = `cut-${String(cut.index).padStart(2, "0")}_${found.c.provider}-${found.c.id}.mp4`;
    process.stdout.write(`   컷 ${cut.index}/${board.cuts.length}: "${found.q}" 내려받는 중…`);
    await download(found.choice.file.link, path.join(brollDir, name));
    const notes = found.choice.lowRes ? "⚠️ 화질 낮음" : "";
    process.stdout.write(notes ? ` 완료 (${notes})\n` : " 완료\n");
    picks.push({
      cut: cut.index,
      query: found.q,
      file: path.join("assets", "broll", name),
      provider: found.c.provider,
      sourceId: found.c.id,
      sourceUrl: found.c.pageUrl,
      author: found.c.author,
      authorUrl: found.c.authorUrl,
      width: found.choice.file.width,
      height: found.choice.file.height,
      duration: found.c.duration,
      fit: found.choice.fit,
      lowRes: found.choice.lowRes,
      relevance: Math.round(found.rel * 100) / 100,
      ...(aiMatch === undefined ? {} : { aiMatch }),
    });
    picks.sort((a, b) => a.cut - b.cut);
    fs.writeFileSync(listFile, JSON.stringify(picks, null, 2) + "\n"); // 중간에 멈춰도 받은 것은 남는다
  }

  writeCredits(projectDir, picks);
  return { picks, missing, mismatched, retried, checked: Boolean(verdict), total: board.cuts.length, provider: provider.name };
}

const BEGIN = "<!-- broll:begin -->";
const END = "<!-- broll:end -->";
const PROVIDER_LABEL = { pixabay: "Pixabay", pexels: "Pexels", mine: "직접 촬영", ai: "AI 3D 애니메이션" } as const;
const LICENSE_LABEL = {
  pixabay: "Pixabay Content License (상업적 사용 가능)",
  pexels: "Pexels License (상업적 사용 가능)",
  mine: "본인 촬영물",
  ai: "AI 생성 영상(Gemini API·fal.ai 약관: 생성물 소유권 주장 없음, SynthID 등 표시 포함)",
} as const;

/** credits.md 의 B-roll 부분을 다시 쓴다(다른 출처 기록은 그대로 둔다). */
export function writeCredits(projectDir: string, picks: BrollPick[]) {
  const file = path.join(projectDir, "credits.md");
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "# 출처 기록 (credits)\n";
  const providers = [...new Set(picks.map((p) => p.provider))];
  const rows = picks.map(
    (p) =>
      `| ${p.file} | ${p.author} via ${PROVIDER_LABEL[p.provider]} (${p.authorUrl}) | ${LICENSE_LABEL[p.provider]} | ${p.sourceUrl} |`,
  );
  const block = [
    BEGIN,
    "## B-roll 영상",
    "",
    ...providers.map((p) =>
      p === "pixabay"
        ? "Videos via Pixabay — https://pixabay.com"
        : p === "pexels"
          ? "Videos provided by Pexels — https://www.pexels.com"
          : p === "ai"
            ? "AI로 생성한 3D 애니메이션 영상(생성 모델은 출처 칸 참고). 플랫폼의 'AI 생성 콘텐츠' 표시 규정을 따라 주세요."
            : "직접 촬영한 영상(본인 저작물)",
    ),
    "",
    "| 파일 | 출처 | 라이선스 | 링크 |",
    "|---|---|---|---|",
    ...rows,
    END,
  ].join("\n");
  const next = current.includes(BEGIN)
    ? current.replace(new RegExp(`${BEGIN}[\\s\\S]*?${END}`), block)
    : `${current.trimEnd()}\n\n${block}\n`;
  fs.writeFileSync(file, next);
}
