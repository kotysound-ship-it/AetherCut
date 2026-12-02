import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ENGINE_DIR } from "./paths.js";
import type { Storyboard } from "./storyboard.js";

// Pexels 무료 스톡 영상 API (https://www.pexels.com/api/documentation/)
// - 상업적 사용 가능, 출처 표시는 권장 → credits.md 에 항상 기록하고, 업로드 설명에 "Pexels" 표기.
// - 기본 한도: 시간당 200회, 월 20,000회. 같은 검색어는 다시 묻지 않도록 저장해 둔다.
const API = "https://api.pexels.com/v1/videos/search";
const ENV_FILE = path.resolve(ENGINE_DIR, "..", ".env");

type PexelsFile = {
  id: number;
  quality: string | null;
  file_type: string;
  width: number | null;
  height: number | null;
  link: string;
};
type PexelsVideo = {
  id: number;
  width: number;
  height: number;
  duration: number;
  url: string;
  user: { name: string; url: string };
  video_files: PexelsFile[];
};

export type BrollPick = {
  cut: number;
  query: string;
  file: string; // 프로젝트 폴더 기준 경로
  pexelsId: number;
  pexelsUrl: string;
  author: string;
  authorUrl: string;
  width: number;
  height: number;
  duration: number;
};

function pexelsKey(): string {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const key = process.env.PEXELS_API_KEY?.trim();
  if (!key) {
    throw new Error(
      "Pexels API 키가 없습니다. AetherCut 폴더의 .env 파일에 PEXELS_API_KEY=키 를 적어 주세요.",
    );
  }
  return key;
}

async function search(query: string, key: string, cacheDir: string): Promise<PexelsVideo[]> {
  const cacheFile = path.join(cacheDir, `${query.replace(/[^a-z0-9]+/gi, "_").slice(0, 60)}.json`);
  if (fs.existsSync(cacheFile)) return JSON.parse(fs.readFileSync(cacheFile, "utf8"));

  const url = `${API}?${new URLSearchParams({ query, orientation: "portrait", per_page: "15" })}`;
  const res = await fetch(url, { headers: { Authorization: key } });
  if (res.status === 401 || res.status === 403) {
    throw new Error("Pexels API 키가 올바르지 않습니다. .env 의 PEXELS_API_KEY 를 확인해 주세요.");
  }
  if (res.status === 429) {
    throw new Error("Pexels 검색 한도(시간당 200회)를 넘었습니다. 1시간 뒤 다시 실행해 주세요.");
  }
  if (!res.ok) throw new Error(`Pexels 검색 실패 (${res.status})`);
  const data = (await res.json()) as { videos: PexelsVideo[] };
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(data.videos));
  return data.videos;
}

/** 세로(9:16) 화면에 쓸 파일 하나를 고른다: 세로 mp4 중 1080px 폭 이상에서 가장 작은 것(용량 절약). */
export function chooseFile(v: PexelsVideo): PexelsFile | null {
  const mp4 = v.video_files.filter(
    (f) => f.file_type === "video/mp4" && f.width && f.height && f.height > f.width,
  );
  if (!mp4.length) return null;
  const bigEnough = mp4.filter((f) => f.width! >= 1080).sort((a, b) => a.width! - b.width!);
  if (bigEnough.length) return bigEnough[0]!;
  return mp4.sort((a, b) => b.width! - a.width!)[0]!; // 없으면 가장 큰 것(조금 확대해서 씀)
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
 * - 같은 영상을 두 컷에 쓰지 않는다.
 * - 컷 길이보다 짧은 영상은 피한다.
 */
export async function collectBroll(projectDir: string, redo: number[] = []) {
  const boardFile = path.join(projectDir, "03_storyboard.json");
  if (!fs.existsSync(boardFile)) {
    throw new Error("아직 스토리보드가 없습니다. 먼저 npm run storyboard 를 실행해 주세요.");
  }
  const board = JSON.parse(fs.readFileSync(boardFile, "utf8")) as Storyboard;
  const key = pexelsKey();

  const brollDir = path.join(projectDir, "assets", "broll");
  const cacheDir = path.join(projectDir, "assets", ".pexels-cache");
  fs.mkdirSync(brollDir, { recursive: true });
  const listFile = path.join(projectDir, "assets", "broll.json");
  const picks: BrollPick[] = fs.existsSync(listFile)
    ? JSON.parse(fs.readFileSync(listFile, "utf8"))
    : [];

  // 다시 고르기(redo) 요청된 컷은 기존 선택을 지우되, 같은 영상이 또 뽑히지 않게 기억한다.
  const rejected = new Set<number>();
  for (const n of redo) {
    const old = picks.find((p) => p.cut === n);
    if (old) {
      rejected.add(old.pexelsId);
      fs.rmSync(path.join(projectDir, old.file), { force: true });
      picks.splice(picks.indexOf(old), 1);
    }
  }

  const missing: number[] = [];
  for (const cut of board.cuts) {
    if (picks.some((p) => p.cut === cut.index)) continue;
    const need = cut.end - cut.start;
    const used = new Set([...picks.map((p) => p.pexelsId), ...rejected]);
    let found: { v: PexelsVideo; f: PexelsFile; q: string } | null = null;

    for (const q of cut.broll_en) {
      const videos = await search(q, key, cacheDir);
      for (const v of videos) {
        if (used.has(v.id) || v.duration < need) continue;
        const f = chooseFile(v);
        if (f) {
          found = { v, f, q };
          break;
        }
      }
      if (found) break;
    }

    if (!found) {
      missing.push(cut.index);
      console.log(`   컷 ${cut.index}: 맞는 영상을 찾지 못했습니다 (${cut.broll_en.join(", ")})`);
      continue;
    }

    const name = `cut-${String(cut.index).padStart(2, "0")}_pexels-${found.v.id}.mp4`;
    process.stdout.write(`   컷 ${cut.index}/${board.cuts.length}: "${found.q}" 내려받는 중…`);
    await download(found.f.link, path.join(brollDir, name));
    process.stdout.write(" 완료\n");
    picks.push({
      cut: cut.index,
      query: found.q,
      file: path.join("assets", "broll", name),
      pexelsId: found.v.id,
      pexelsUrl: found.v.url,
      author: found.v.user.name,
      authorUrl: found.v.user.url,
      width: found.f.width!,
      height: found.f.height!,
      duration: found.v.duration,
    });
    picks.sort((a, b) => a.cut - b.cut);
    fs.writeFileSync(listFile, JSON.stringify(picks, null, 2) + "\n"); // 중간에 멈춰도 받은 것은 남는다
  }

  writeCredits(projectDir, picks);
  return { picks, missing, total: board.cuts.length };
}

const BEGIN = "<!-- broll:begin -->";
const END = "<!-- broll:end -->";

/** credits.md 의 B-roll 부분을 다시 쓴다(다른 출처 기록은 그대로 둔다). */
function writeCredits(projectDir: string, picks: BrollPick[]) {
  const file = path.join(projectDir, "credits.md");
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "# 출처 기록 (credits)\n";
  const rows = picks.map(
    (p) =>
      `| ${p.file} | Pexels · ${p.author} (${p.authorUrl}) | Pexels License (상업적 사용 가능) | ${p.pexelsUrl} |`,
  );
  const block = [
    BEGIN,
    "## B-roll 영상 (Pexels)",
    "",
    "Videos provided by Pexels — https://www.pexels.com",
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
