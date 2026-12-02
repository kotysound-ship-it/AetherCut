import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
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
};

export type BrollPick = {
  cut: number;
  query: string;
  file: string; // 프로젝트 폴더 기준 경로
  provider: "pixabay" | "pexels";
  sourceId: number;
  sourceUrl: string;
  author: string;
  authorUrl: string;
  width: number;
  height: number;
  duration: number;
  fit: "세로 원본" | "가로→세로 자르기";
  lowRes: boolean; // 세로로 자르면 1080px 폭이 안 되는 경우
};

type Provider = { name: "pixabay" | "pexels"; search: (q: string) => Promise<Candidate[]> };

function getProvider(): Provider {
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
    videos: Record<string, { url: string; width: number; height: number; size: number }>;
  };
  const data = (await res.json()) as { hits: Hit[] };
  return data.hits.map((h) => ({
    provider: "pixabay",
    id: h.id,
    pageUrl: h.pageURL,
    author: h.user,
    authorUrl: `https://pixabay.com/users/${h.user}-${h.user_id}/`,
    duration: h.duration,
    files: Object.values(h.videos)
      .filter((v) => v.url && v.width && v.height)
      .map((v) => ({ width: v.width, height: v.height, link: v.url })),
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
  }));
}

/** 같은 검색어는 24시간 동안 다시 묻지 않는다(공급처 규칙 + 한도 절약). */
async function cachedSearch(p: Provider, q: string, cacheDir: string): Promise<Candidate[]> {
  const file = path.join(cacheDir, `${p.name}_${q.replace(/[^a-z0-9]+/gi, "_").slice(0, 60)}.json`);
  if (fs.existsSync(file)) {
    const ageH = (Date.now() - fs.statSync(file).mtimeMs) / 3_600_000;
    if (ageH < CACHE_HOURS) return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  const result = await p.search(q);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(result));
  return result;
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

/**
 * 스토리보드의 컷마다 B-roll 영상을 하나씩 찾아 내려받는다.
 * - 이미 받은 컷은 건너뛴다(다시 실행해도 안전).
 * - 같은 영상을 두 컷에 쓰지 않는다. 컷 길이보다 짧은 영상은 피한다.
 * - 화질이 좋은 후보(점수 1·2)를 먼저 찾고, 없을 때만 흐릿한 후보(3)를 쓴다.
 */
export async function collectBroll(projectDir: string, redo: number[] = []) {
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
      fs.rmSync(path.join(projectDir, old.file), { force: true });
      picks.splice(picks.indexOf(old), 1);
    }
  }

  const missing: number[] = [];
  for (const cut of board.cuts) {
    if (picks.some((p) => p.cut === cut.index)) continue;
    const need = cut.end - cut.start;
    const used = new Set([...picks.map((p) => `${p.provider}:${p.sourceId}`), ...rejected]);

    type Found = { c: Candidate; q: string; choice: NonNullable<ReturnType<typeof chooseFile>> };
    let sharp: Found | null = null;
    let blurry: Found | null = null;
    for (const q of cut.broll_en) {
      for (const c of await cachedSearch(provider, q, cacheDir)) {
        if (used.has(`${c.provider}:${c.id}`) || c.duration < need) continue;
        const choice = chooseFile(c.files);
        if (!choice) continue;
        if (!choice.lowRes) {
          sharp = { c, q, choice };
          break;
        }
        blurry ??= { c, q, choice };
      }
      if (sharp) break;
    }
    const found = sharp ?? blurry;
    if (!found) {
      missing.push(cut.index);
      console.log(`   컷 ${cut.index}: 맞는 영상을 찾지 못했습니다 (${cut.broll_en.join(", ")})`);
      continue;
    }

    const name = `cut-${String(cut.index).padStart(2, "0")}_${found.c.provider}-${found.c.id}.mp4`;
    process.stdout.write(`   컷 ${cut.index}/${board.cuts.length}: "${found.q}" 내려받는 중…`);
    await download(found.choice.file.link, path.join(brollDir, name));
    process.stdout.write(found.choice.lowRes ? " 완료 (⚠️ 화질 낮음)\n" : " 완료\n");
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
    });
    picks.sort((a, b) => a.cut - b.cut);
    fs.writeFileSync(listFile, JSON.stringify(picks, null, 2) + "\n"); // 중간에 멈춰도 받은 것은 남는다
  }

  writeCredits(projectDir, picks);
  return { picks, missing, total: board.cuts.length, provider: provider.name };
}

const BEGIN = "<!-- broll:begin -->";
const END = "<!-- broll:end -->";
const PROVIDER_LABEL = { pixabay: "Pixabay", pexels: "Pexels" } as const;
const LICENSE_LABEL = {
  pixabay: "Pixabay Content License (상업적 사용 가능)",
  pexels: "Pexels License (상업적 사용 가능)",
} as const;

/** credits.md 의 B-roll 부분을 다시 쓴다(다른 출처 기록은 그대로 둔다). */
function writeCredits(projectDir: string, picks: BrollPick[]) {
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
      p === "pixabay" ? "Videos via Pixabay — https://pixabay.com" : "Videos provided by Pexels — https://www.pexels.com",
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
