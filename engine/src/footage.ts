import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { ffDir } from "./ffbin.js";
import { promisify } from "node:util";
import { z } from "zod";
import type { BrollPick } from "./broll.js";
import { askStructured } from "./claude.js";
import type { Storyboard } from "./storyboard.js";

// 1-13 (2026-12-03 사용자 요청): 직접 촬영한 영상으로 컷 채우기.
// 1) 넣기: 클립을 프로젝트 assets/mine/ 에 복사하고, 길이·크기를 재고, 몇 초 간격으로 장면 그림을 뽑아 둔다(무료).
// 2) 배치: 스토리보드 컷 설명 + 장면 그림을 AI에게 보여 주고, 컷마다 어울리는 클립과 시작 지점을 고른다(유료, 승인 후).
//    고른 컷은 배경 영상 목록(assets/broll.json)에 '직접 촬영'으로 들어가 렌더·타임라인이 그대로 쓴다.
//    안 맞는 컷은 비워 두고 → npm run broll 이 빠진 컷만 스톡으로 채운다.
const run = promisify(execFile);
const require = createRequire(import.meta.url);
const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm"]);

function ff(tool: "ffmpeg" | "ffprobe") {
  const dir = ffDir();
  return { bin: path.join(dir, tool), env: { ...process.env, DYLD_LIBRARY_PATH: dir } };
}

export type Clip = {
  id: string; // m1, m2 …
  name: string; // 원래 파일 이름
  file: string; // 프로젝트 기준 경로
  duration: number;
  width: number; // 화면에 보이는 방향 기준(세로로 찍었으면 width < height)
  height: number;
  frames: { t: number; file: string }[];
  description?: string; // AI가 본 장면 요약(배치 때 채움)
};

const mineDir = (dir: string) => path.join(dir, "assets", "mine");
const indexFile = (dir: string) => path.join(mineDir(dir), "index.json");
export const readClips = (dir: string): Clip[] => (fs.existsSync(indexFile(dir)) ? JSON.parse(fs.readFileSync(indexFile(dir), "utf8")) : []);
const saveClips = (dir: string, clips: Clip[]) => fs.writeFileSync(indexFile(dir), JSON.stringify(clips, null, 2) + "\n");

async function probe(file: string) {
  const { bin, env } = ff("ffprobe");
  const { stdout } = await run(
    bin,
    ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:stream_side_data=rotation:format=duration", "-of", "json", file],
    { env },
  );
  const j = JSON.parse(stdout) as {
    streams?: { width: number; height: number; side_data_list?: { rotation?: number }[] }[];
    format?: { duration?: string };
  };
  const s = j.streams?.[0];
  if (!s) throw new Error("영상 화면이 없는 파일입니다.");
  const rot = Math.abs(s.side_data_list?.find((x) => x.rotation !== undefined)?.rotation ?? 0) % 180;
  return { duration: Number(j.format?.duration ?? 0), width: rot ? s.height : s.width, height: rot ? s.width : s.height };
}

/** 장면 그림 개수: 약 4초마다 1장, 클립당 2~8장 */
const frameTimes = (d: number) => {
  const n = Math.max(2, Math.min(8, Math.round(d / 4)));
  return Array.from({ length: n }, (_, i) => Math.round(((d * (i + 0.5)) / n) * 10) / 10);
};

/** 파일이나 폴더를 받아 영상 클립을 프로젝트에 넣는다. 같은 이름·크기 파일은 다시 넣지 않는다. */
export async function importFootage(projectDir: string, inputs: string[]) {
  const files: string[] = [];
  for (const raw of inputs) {
    const p = path.resolve(raw.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
    if (!fs.existsSync(p)) throw new Error(`파일을 찾지 못했습니다: ${p}`);
    if (fs.statSync(p).isDirectory()) {
      for (const f of fs.readdirSync(p).sort()) if (VIDEO_EXT.has(path.extname(f).toLowerCase())) files.push(path.join(p, f));
    } else if (VIDEO_EXT.has(path.extname(p).toLowerCase())) files.push(p);
  }
  if (!files.length) throw new Error("넣을 영상 파일이 없습니다. (mp4·mov·m4v 등)");

  fs.mkdirSync(path.join(mineDir(projectDir), "frames"), { recursive: true });
  const clips = readClips(projectDir);
  const added: Clip[] = [];
  const { bin, env } = ff("ffmpeg");
  for (const src of files) {
    const name = path.basename(src).normalize("NFC");
    const size = fs.statSync(src).size;
    const same = clips.find((c) => c.name === name && fs.existsSync(path.join(projectDir, c.file)) && fs.statSync(path.join(projectDir, c.file)).size === size);
    if (same) {
      console.log(`   이미 넣은 영상: ${name} (${same.id})`);
      continue;
    }
    const n = clips.reduce((m, c) => Math.max(m, Number(c.id.slice(1))), 0) + 1;
    const id = `m${n}`;
    const rel = path.join("assets", "mine", `${id}${path.extname(src).toLowerCase()}`);
    process.stdout.write(`   ${id}: ${name} 넣는 중…`);
    fs.copyFileSync(src, path.join(projectDir, rel));
    const info = await probe(path.join(projectDir, rel));
    const frames: Clip["frames"] = [];
    for (const t of frameTimes(info.duration)) {
      const fr = path.join("assets", "mine", "frames", `${id}_${t.toFixed(1)}.jpg`);
      await run(bin, ["-y", "-v", "error", "-ss", t.toFixed(2), "-i", path.join(projectDir, rel), "-frames:v", "1", "-vf", "scale=320:-2", "-q:v", "5", "-update", "1", path.join(projectDir, fr)], { env });
      frames.push({ t, file: fr });
    }
    const clip: Clip = { id, name, file: rel, ...info, duration: Math.round(info.duration * 100) / 100, frames };
    clips.push(clip);
    added.push(clip);
    process.stdout.write(` ${clip.duration.toFixed(1)}초 · ${clip.width}×${clip.height}${clip.height > clip.width ? " 세로" : " 가로"} · 장면 그림 ${frames.length}장\n`);
  }
  saveClips(projectDir, clips);
  return { clips, added };
}

const Match = z.object({
  clips: z.array(z.object({ id: z.string(), description: z.string().describe("이 클립에 무엇이 찍혔는지 한 문장") })),
  cuts: z.array(
    z.object({
      cut: z.number().int(),
      clip: z.string().describe("고른 클립 id(m1 등). 어울리는 클립이 없으면 빈 문자열"),
      from: z.number().describe("클립 안에서 쓸 시작 지점(초)"),
      reason: z.string().describe("왜 이 장면인지 또는 왜 비웠는지 짧게"),
    }),
  ),
});

/**
 * 스토리보드 컷마다 내 영상의 어느 클립·어느 지점을 쓸지 AI가 고른다.
 * only 를 주면 그 컷만, replaceStock=false 면 이미 스톡 영상이 들어간 컷은 그대로 둔다.
 */
export async function placeFootage(projectDir: string, opts: { autoYes: boolean; only?: number[]; replaceStock?: boolean }) {
  const boardFile = path.join(projectDir, "03_storyboard.json");
  if (!fs.existsSync(boardFile)) throw new Error("먼저 스토리보드를 만들어 주세요.");
  const board = JSON.parse(fs.readFileSync(boardFile, "utf8")) as Storyboard;
  const clips = readClips(projectDir);
  if (!clips.length) throw new Error('먼저 내 영상을 넣어 주세요. 예: npm run footage -- "프로젝트 이름" ~/Movies/촬영폴더');
  const listFile = path.join(projectDir, "assets", "broll.json");
  const picks: BrollPick[] = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, "utf8")) : [];
  const replaceStock = opts.replaceStock ?? true;
  const targets = board.cuts.filter((c) => {
    if (opts.only?.length) return opts.only.includes(c.index);
    const p = picks.find((x) => x.cut === c.index);
    return !p || p.provider !== "mine" ? replaceStock || !p : false;
  });
  if (!targets.length) {
    console.log("배치할 컷이 없습니다. (모든 컷에 이미 내 영상이 들어 있음)");
    return null;
  }

  const images = clips.flatMap((c) =>
    c.frames.filter((f) => fs.existsSync(path.join(projectDir, f.file))).map((f) => ({ label: `[${c.id} · ${f.t.toFixed(1)}초 지점]`, file: path.join(projectDir, f.file) })),
  );
  const clipLines = clips.map((c) => `${c.id}: 길이 ${c.duration.toFixed(1)}초 · ${c.height > c.width ? "세로" : "가로"} 촬영${c.description ? ` · 이전에 본 내용: ${c.description}` : ""}`);
  const cutLines = targets.map((c) => `컷 ${c.index} (${(c.end - c.start).toFixed(1)}초 필요): ${c.visual} / 자막: ${c.subtitle.join(" ")}`);

  const r = await askStructured({
    what: `내 영상 배치(클립 ${clips.length}개 · 장면 그림 ${images.length}장 → 컷 ${targets.length}개)`,
    system: `당신은 숏폼 영상 편집자입니다. 사용자가 직접 촬영한 클립들의 장면 그림(클립 id와 그 장면의 시각이 붙어 있음)과
스토리보드 컷 설명을 보고, 컷마다 가장 어울리는 클립과 그 클립 안의 시작 지점(초)을 고릅니다.
- 직접 찍은 영상은 스톡 영상보다 우선입니다. 조금이라도 내용이 맞으면 쓰고, 확실히 안 맞을 때만 비웁니다(clip 빈 문자열).
- 시작 지점 + 컷 길이가 클립 길이를 넘지 않게 고릅니다. 장면 그림 시각을 참고해 그 장면이 보이는 지점을 고릅니다.
- 같은 클립을 여러 컷에 써도 되지만, 가능하면 서로 다른 구간을 씁니다(같은 장면 반복 피하기).
- 흔들림·초점 나감·손가락 가림처럼 쓰기 어려운 장면은 피합니다.
- clips 에는 모든 클립을 한 문장으로 요약합니다.`,
    userText: ["클립:", ...clipLines, "", "채울 컷:", ...cutLines, "", "cuts 에 위 컷마다 하나씩 답해 주세요."].join("\n"),
    schema: Match,
    images,
    outputLow: 300 + targets.length * 40,
    outputHigh: 700 + targets.length * 70,
    project: path.basename(projectDir),
    stage: "04_footage_place",
    autoYes: opts.autoYes,
    waitingMessage: "🎬 내 영상을 컷에 맞춰 보는 중… (20초~1분)",
  });
  if (!r) return null;

  for (const d of r.clips) {
    const c = clips.find((x) => x.id === d.id);
    if (c) c.description = d.description;
  }
  saveClips(projectDir, clips);

  const placed: number[] = [];
  const empty: { cut: number; reason: string }[] = [];
  for (const cut of targets) {
    const a = r.cuts.find((x) => x.cut === cut.index);
    const clip = a?.clip ? clips.find((c) => c.id === a.clip) : undefined;
    if (!a || !clip) {
      empty.push({ cut: cut.index, reason: a?.reason ?? "답 없음" });
      continue;
    }
    const need = cut.end - cut.start;
    const from = Math.max(0, Math.min(a.from, clip.duration - need));
    const old = picks.findIndex((p) => p.cut === cut.index);
    // 스톡 영상 파일은 그대로 둔다(내 영상을 빼면 다시 쓸 수 있게). 목록에서만 바꾼다.
    if (old >= 0) picks.splice(old, 1);
    picks.push({
      cut: cut.index,
      query: "직접 촬영",
      file: clip.file,
      provider: "mine",
      sourceId: Number(clip.id.slice(1)),
      sourceUrl: "",
      author: "직접 촬영",
      authorUrl: "",
      width: clip.width,
      height: clip.height,
      duration: clip.duration,
      fit: clip.height > clip.width ? "세로 원본" : "가로→세로 자르기",
      lowRes: Math.min(clip.width, clip.height) < 720,
      from: Math.round(from * 10) / 10,
      aiMatch: true,
      aiReason: a.reason,
    } as BrollPick);
    placed.push(cut.index);
  }
  picks.sort((a, b) => a.cut - b.cut);
  fs.writeFileSync(listFile, JSON.stringify(picks, null, 2) + "\n");
  return { placed, empty, clips, decisions: r.cuts };
}

/** 컷에서 내 영상을 빼기(그 컷은 비고, broll 로 스톡을 다시 채울 수 있음) */
export function removeFootage(projectDir: string, cuts: number[]) {
  const listFile = path.join(projectDir, "assets", "broll.json");
  const picks: BrollPick[] = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, "utf8")) : [];
  const left = picks.filter((p) => !(p.provider === "mine" && (!cuts.length || cuts.includes(p.cut))));
  fs.writeFileSync(listFile, JSON.stringify(left, null, 2) + "\n");
  return picks.length - left.length;
}

/** 17번 요청: "내 영상"에서 하나 빼기 — 프로젝트 안 복사본·장면 그림을 지우고, 그 영상을 쓰던 컷 배치도 뺀다(원본 파일은 그대로) */
export function deleteClip(projectDir: string, id: string) {
  const clips = readClips(projectDir);
  const clip = clips.find((c) => c.id === id);
  if (!clip) throw new Error(`내 영상 ${id}를 찾지 못했습니다.`);
  const listFile = path.join(projectDir, "assets", "broll.json");
  const picks: BrollPick[] = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, "utf8")) : [];
  const left = picks.filter((p) => !(p.provider === "mine" && p.file === clip.file));
  if (left.length !== picks.length) fs.writeFileSync(listFile, JSON.stringify(left, null, 2) + "\n");
  for (const rel of [clip.file, ...clip.frames.map((f) => f.file)]) fs.rmSync(path.join(projectDir, rel), { force: true });
  saveClips(projectDir, clips.filter((c) => c.id !== id));
  return { clip, uncut: picks.length - left.length };
}
