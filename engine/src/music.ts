import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { askStructured, askYes } from "./claude.js";
import { ENGINE_DIR } from "./paths.js";
import { projectTemplate, voiceOn } from "./template.js";
import { apiKey as elevenKey, quota } from "./voice.js";

// ④-3 배경음악 (CLAUDE.md §3·§7)
// 1) Freesound(무료): CC0(출처 표기도 필요 없는 완전 무료) 음악만 검색 → 미리 듣기 → 고르기
// 2) ElevenLabs Eleven Music(유료 요금제): 영상 길이·분위기에 맞춰 새로 작곡
const run = promisify(execFile);
const ENV_FILE = path.resolve(ENGINE_DIR, "..", ".env");
const FS_API = "https://freesound.org/apiv2";
const BGM_EXTS = ["mp3", "m4a", "wav", "aac"];
const CREDITS_PER_MINUTE = 900; // Eleven Music 대략치(ElevenLabs 요금 안내, 2026-12 확인)

// 스타일마다 기본 검색어(영어가 결과가 많다)
export const STYLE_QUERY: Record<string, string> = {
  vlog: "acoustic happy",
  minimal: "lofi chill",
  punchy: "upbeat energetic",
};
const STYLE_MOOD: Record<string, string> = {
  vlog: "warm, cheerful acoustic guitar and light percussion, cozy everyday vlog",
  minimal: "calm lo-fi chill beat with soft piano, emotional and minimal",
  punchy: "upbeat energetic pop beat, punchy drums, fast and fun",
};

function readMeta(dir: string) {
  return JSON.parse(fs.readFileSync(path.join(dir, "project.json"), "utf8"));
}
function writeMeta(dir: string, meta: unknown) {
  fs.writeFileSync(path.join(dir, "project.json"), JSON.stringify(meta, null, 2) + "\n");
}

/** 영상 길이(초) 짐작: 나레이션이 있으면 그 길이, 없으면 스토리보드 길이. */
export function videoSeconds(dir: string): number {
  const narr = path.join(dir, "audio", "narration.json");
  const meta = readMeta(dir);
  if (voiceOn(meta) && fs.existsSync(narr)) {
    return JSON.parse(fs.readFileSync(narr, "utf8")).totalSeconds + 0.6;
  }
  const sb = path.join(dir, "03_storyboard.json");
  if (fs.existsSync(sb)) return JSON.parse(fs.readFileSync(sb, "utf8")).totalSeconds + 4; // 자막만 모드는 조금 길어짐
  return 40;
}

// ── 출처 기록
export function writeBgmCredits(dir: string, file: string, license: string) {
  const f = path.join(dir, "credits.md");
  const cur = fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "# 출처 기록 (credits)\n";
  const block = [
    "<!-- bgm:begin -->",
    "## 배경음악",
    "",
    "| 파일 | 원래 파일 이름 | 출처·라이선스 |",
    "|---|---|---|",
    `| audio/bgm.* | ${file} | ${license} |`,
    "<!-- bgm:end -->",
  ].join("\n");
  const next = cur.includes("<!-- bgm:begin -->")
    ? cur.replace(/<!-- bgm:begin -->[\s\S]*?<!-- bgm:end -->/, block)
    : `${cur.trimEnd()}\n\n${block}\n`;
  fs.writeFileSync(f, next);
}

export type BgmInfo = { source: "file" | "freesound" | "elevenlabs"; title: string; credit: string; license: string };

/** 음악 파일을 프로젝트의 audio/bgm.확장자 로 넣고 출처를 남긴다. move=true 면 원본을 옮긴다. */
export function installBgm(dir: string, from: string, info: BgmInfo, move = false) {
  const ext = path.extname(from).slice(1).toLowerCase();
  if (!BGM_EXTS.includes(ext)) throw new Error("mp3, m4a, wav, aac 파일만 넣을 수 있습니다.");
  for (const f of [...BGM_EXTS.map((e) => `bgm.${e}`), "bgm-norm.mp3", "bgm-norm.m4a", "bgm-norm.json"]) fs.rmSync(path.join(dir, "audio", f), { force: true });
  fs.mkdirSync(path.join(dir, "audio"), { recursive: true });
  const to = path.join(dir, "audio", `bgm.${ext}`);
  if (move) fs.renameSync(from, to);
  else fs.copyFileSync(from, to);
  writeBgmCredits(dir, info.title, info.license);
  const meta = readMeta(dir);
  meta.bgm = info;
  writeMeta(dir, meta);
  return to;
}

// ── 1) Freesound
function freesoundKey(): string {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const key = process.env.FREESOUND_API_KEY?.trim();
  if (!key) {
    throw new Error(
      "Freesound API 키가 없습니다. AetherCut 폴더의 .env 파일에 FREESOUND_API_KEY=키 를 적어 주세요. (발급 방법: README의 'Freesound 키 만들기')",
    );
  }
  return key;
}

async function fsGet<T>(urlPath: string, params: Record<string, string>): Promise<T> {
  // 키는 주소가 아니라 머리글로 보낸다(기록에 남지 않게).
  const res = await fetch(`${FS_API}${urlPath}?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Token ${freesoundKey()}` },
  });
  if (res.status === 401) throw new Error("Freesound API 키가 올바르지 않습니다. .env 를 확인해 주세요.");
  if (res.status === 429) throw new Error("Freesound 요청이 너무 많습니다(하루 2,000번·분당 60번). 잠시 뒤 다시 실행해 주세요.");
  if (!res.ok) throw new Error(`Freesound 오류 (${res.status}): ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

export type MusicCandidate = {
  no: number;
  id: number;
  name: string;
  username: string;
  duration: number;
  url: string;
  preview: string;
  tags: string[];
  license: string;
};

const candFile = (dir: string) => path.join(dir, "audio", "music-candidates.json");
const cacheDir = (dir: string) => path.join(dir, "audio", "music-preview");

/** CC0 음악을 검색해 번호를 붙여 저장한다(무료). */
export async function searchMusic(dir: string, query: string): Promise<MusicCandidate[]> {
  const need = videoSeconds(dir);
  type R = {
    results: {
      id: number;
      name: string;
      username: string;
      duration: number;
      url: string;
      license: string;
      tags: string[];
      previews: Record<string, string>;
    }[];
  };
  const r = await fsGet<R>("/search/", {
    query,
    // CC0만, 음악 태그, 영상보다 길거나(그대로) 15초 이상(반복 재생)
    filter: `license:"Creative Commons 0" tag:music duration:[15 TO 300]`,
    sort: "rating_desc",
    page_size: "40",
    fields: "id,name,username,duration,url,license,tags,previews",
  });
  const list = r.results
    .filter((s) => s.license.includes("publicdomain/zero") || s.license.includes("Creative Commons 0"))
    // 영상 길이 이상인 곡을 먼저(반복 없이 자연스럽게), 그다음 나머지
    .sort((a, b) => Number(b.duration >= need) - Number(a.duration >= need))
    .slice(0, 10)
    .map((s, i) => ({
      no: i + 1,
      id: s.id,
      name: s.name,
      username: s.username,
      duration: Math.round(s.duration),
      url: s.url,
      preview: s.previews["preview-hq-mp3"] ?? "",
      tags: s.tags.slice(0, 6),
      license: "CC0",
    }))
    .filter((s) => s.preview);
  fs.mkdirSync(path.join(dir, "audio"), { recursive: true });
  fs.writeFileSync(candFile(dir), JSON.stringify({ query, need: Math.round(need), list }, null, 2) + "\n");
  return list;
}

/**
 * 개선 #6: "스크립트에 맞는 걸로"처럼 말로 한 요청(한글·문장)은 그대로 검색하면 결과가 0개다.
 * → Claude가 스크립트·스타일을 읽고 Freesound에서 잘 찾히는 짧은 영어 검색어 2~3개로 바꾼다(유료·소액, 승인 후).
 * 짧은 영어 단어면 그대로 쓴다(무료).
 */
const MusicQueries = z.object({
  queries: z.array(z.string()).describe("Freesound에서 잘 찾히는 짧은 영어 검색어 2~3개(각 1~3단어, 장르·악기·분위기). 예: cute ukulele, calm piano, happy acoustic"),
  why: z.string().describe("이 검색어를 고른 이유, 한국어 한 문장"),
});
export function isPlainQuery(q: string) {
  return !/[ㄱ-ㅎ가-힣]/.test(q) && q.trim().split(/\s+/).length <= 4;
}
export async function musicQueries(dir: string, request: string, fallback: string, autoYes: boolean): Promise<string[] | null> {
  const req = request.trim();
  if (!req) return [fallback];
  if (isPlainQuery(req)) return [req, fallback];
  const read = (rel: string) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, rel), "utf8"));
    } catch {
      return null;
    }
  };
  const meta = read("project.json") ?? {};
  const script = read("02_script.json");
  const v = script ? script.versions[(script.selected ?? 1) - 1] : null;
  const lines = v ? v.lines.map((l: { text: string }) => `- ${l.text}`).join("\n") : "(스크립트 없음)";
  const r = await askStructured({
    what: "배경음악 검색어 만들기",
    system:
      "당신은 숏폼 영상 음악 감독입니다. 사용자의 요청과 영상 스크립트를 보고, 무료 음악 사이트 Freesound(CC0 음악)에서 결과가 잘 나오는 짧은 영어 검색어를 만듭니다. 가사 있는 곡·유명 곡 이름·아티스트 이름은 쓰지 않습니다.",
    userText: `영상 주제: ${meta.name ?? ""}\n화면 스타일: ${meta.look?.preset ?? "vlog"} (기본 검색어: ${fallback})\n스크립트:\n${lines}\n\n사용자 요청: ${req}`,
    schema: MusicQueries,
    outputLow: 80,
    outputHigh: 250,
    project: path.basename(dir),
    stage: "music_query",
    autoYes,
    waitingMessage: "요청에 맞는 음악 검색어를 고르는 중…",
  });
  if (!r) return null;
  console.log(`   검색어: ${r.queries.join(" / ")} — ${r.why}`);
  return [...r.queries.map((q) => q.trim()).filter(Boolean), fallback];
}

export function loadCandidates(dir: string): { query: string; need: number; list: MusicCandidate[] } {
  if (!fs.existsSync(candFile(dir))) throw new Error("먼저 음악을 검색해 주세요: npm run music -- \"프로젝트 이름\"");
  return JSON.parse(fs.readFileSync(candFile(dir), "utf8"));
}

function candidate(dir: string, no: number): MusicCandidate {
  const { list } = loadCandidates(dir);
  const c = list.find((x) => x.no === no);
  if (!c) throw new Error(`1~${list.length} 사이 번호를 적어 주세요.`);
  return c;
}

async function previewFile(dir: string, c: MusicCandidate): Promise<string> {
  const file = path.join(cacheDir(dir), `freesound-${c.id}.mp3`);
  if (fs.existsSync(file)) return file;
  const res = await fetch(c.preview);
  if (!res.ok || !res.body) throw new Error(`음악을 받지 못했습니다 (${res.status}). 다른 번호를 골라 주세요.`);
  // Freesound 서버가 느릴 때가 있어(1분 가까이) 진행률을 보여 준다.
  const total = Number(res.headers.get("content-length") ?? 0);
  const parts: Buffer[] = [];
  let got = 0;
  let shown = -1;
  for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
    parts.push(Buffer.from(chunk));
    got += chunk.length;
    const pct = total ? Math.floor((got / total) * 10) * 10 : -1;
    if (pct !== shown && pct >= 0) {
      process.stdout.write(`\r   음악 받는 중… ${pct}% (${(got / 1e6).toFixed(1)}MB)   `);
      shown = pct;
    }
  }
  if (total) process.stdout.write("\n");
  fs.mkdirSync(cacheDir(dir), { recursive: true });
  fs.writeFileSync(file, Buffer.concat(parts));
  return file;
}

/** 미리 듣기: 앞 20초만 재생한다. */
export async function listenMusic(dir: string, no: number) {
  const c = candidate(dir, no);
  const file = await previewFile(dir, c);
  console.log(`🎧 ${no}번 "${c.name}" (${c.duration}초) 앞 20초를 재생합니다…`);
  await run("afplay", ["-t", "20", file]);
}

/** 고르기: 프로젝트 배경음악으로 넣고, 나머지 미리 듣기 파일은 지운다(Freesound 약관: 필요 없는 사본 삭제). */
export async function pickMusic(dir: string, no: number) {
  const c = candidate(dir, no);
  const file = await previewFile(dir, c);
  const credit = `"${c.name}" by ${c.username} (Freesound, CC0)`;
  installBgm(dir, file, { source: "freesound", title: c.name, credit, license: `Freesound · ${c.username} · CC0 1.0(출처 표기 불필요) · ${c.url}` }, true);
  fs.rmSync(cacheDir(dir), { recursive: true, force: true });
  return c;
}

// ── 2) ElevenLabs 작곡
export async function composeMusic(dir: string, mood: string, autoYes: boolean) {
  const meta = readMeta(dir);
  const preset: string = meta.look?.preset ?? "vlog";
  const t = projectTemplate(meta);
  const moodLine = t ? `Style: ${t.audio.bgm.style}; overall look: ${t.visuals.color}.` : (STYLE_MOOD[preset] ?? STYLE_MOOD.vlog);
  const seconds = Math.min(600, Math.max(10, Math.ceil(videoSeconds(dir) + 2)));
  const credits = Math.ceil((seconds / 60) * CREDITS_PER_MINUTE);

  const sub = await quota();
  if (sub.tier === "free") {
    throw new Error(
      "ElevenLabs 무료 요금제는 작곡 기능을 API로 쓸 수 없습니다(Starter 이상 필요). 무료로는 npm run music 으로 Freesound 음악을 찾아 주세요.",
    );
  }
  const left = sub.character_limit - sub.character_count;
  const prompt = [
    "Instrumental background music for a Korean short-form video (YouTube Shorts / Instagram Reels), no vocals.",
    moodLine,
    mood ? `Mood requested: ${mood}.` : "",
    "Keep it unobtrusive so narration and subtitles stay clear; consistent energy, clean ending.",
  ]
    .filter(Boolean)
    .join(" ");

  console.log(`🎼 ElevenLabs로 ${seconds}초짜리 배경음악을 새로 만듭니다.`);
  console.log(`   분위기: ${moodLine}${mood ? ` + "${mood}"` : ""}`);
  console.log(`   예상 사용: 약 ${credits.toLocaleString()} 크레딧 (남은 크레딧 ${left.toLocaleString()} · 요금제 ${sub.tier})`);
  console.log("   정확한 차감량은 요금제마다 조금 다를 수 있습니다.");
  if (credits > left) throw new Error("남은 크레딧이 부족합니다.");
  if (!(await askYes(autoYes))) {
    console.log("취소했습니다. 크레딧은 쓰지 않았습니다.");
    return null;
  }

  console.log("   작곡 중… (30초~2분)");
  const res = await fetch("https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128", {
    method: "POST",
    headers: { "xi-api-key": elevenKey(), "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      music_length_ms: seconds * 1000,
      model_id: "music_v2_5",
      force_instrumental: true,
    }),
  });
  if (res.status === 401) throw new Error("ElevenLabs API 키가 올바르지 않습니다. .env 를 확인해 주세요.");
  if (!res.ok) throw new Error(`ElevenLabs 작곡 오류 (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const tmp = path.join(dir, "audio", "bgm-new.mp3");
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  const title = `AI 작곡 (${preset}${mood ? `, ${mood}` : ""})`;
  installBgm(
    dir,
    tmp,
    {
      source: "elevenlabs",
      title,
      credit: "Music: ElevenLabs Eleven Music (AI)",
      license: `ElevenLabs Eleven Music · ${sub.tier} 요금제 · 상업적 사용 가능(영화·TV·라디오·게임 제외, 음원 스트리밍 배포는 Creator 이상) · ${new Date().toISOString().slice(0, 10)}`,
    },
    true,
  );
  return { seconds, title };
}
