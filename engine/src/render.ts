import { execFile } from "node:child_process";
import fs from "node:fs";
import { promisify } from "node:util";
import path from "node:path";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import type { ShortCut, ShortLine, ShortProps, Title } from "../remotion/Short.js";
import { PRESETS, shortDefaults } from "../remotion/Short.js";
import { readable, type Style } from "../remotion/styles.js";
import type { TestCardProps } from "../remotion/TestCard.js";
import type { BrollPick } from "./broll.js";
import { getBrowserExecutable } from "./browser.js";
import { readOverlays } from "./bubble.js";
import { aacEncoder, ffDir, ffmpeg, isLgpl } from "./ffbin.js";
import { ENGINE_DIR, WORKSPACE_DIR } from "./paths.js";
import { finishAudio, platformOf } from "./mix.js";
import { fitMusic } from "./musicsync.js";
import { normalizeBgm, prepareBroll, type BrollJob } from "./prep.js";
import type { SavedScript } from "./script.js";
import { wrapSubtitle, type Storyboard } from "./storyboard.js";
import { projectTemplate, styleOf, voiceOn } from "./template.js";
import { applyTimeline } from "./timeline.js";
import { writeTestTone } from "./tone.js";
import type { Narration } from "./voice.js";

const logLevel = process.env.AETHERCUT_DEBUG ? "verbose" : "info";

/** 영상 설계도(Remotion)를 그려 MP4로 만든다. 프로젝트 폴더가 "재료 폴더"로 연결된다. */
async function renderComposition(
  projectDir: string,
  id: string,
  inputProps: Record<string, unknown>,
  out: string,
  finish?: (wav: string) => Promise<string>, // 개선 #22: 최종 소리 다듬기(플랫폼 기준 크기)
): Promise<void> {
  console.log("   영상 설계도를 준비하는 중…");
  const serveUrl = await bundle({
    entryPoint: path.join(ENGINE_DIR, "remotion", "index.ts"),
    publicDir: projectDir,
    // 5-2: 설치한 앱 안(읽기 전용)에는 쓰지 않도록, 설계도 준비 캐시를 작업 폴더로 옮긴다
    ...(process.env.AETHER_PACKAGED === "1"
      ? {
          webpackOverride: (config) => ({
            ...config,
            cache: { type: "filesystem" as const, cacheDirectory: path.join(WORKSPACE_DIR, ".cache", "webpack") },
          }),
        }
      : {}),
  });
  const browserExecutable = await getBrowserExecutable();
  const composition = await selectComposition({ serveUrl, browserExecutable, binariesDirectory: ffDir(), id, inputProps, logLevel });

  fs.mkdirSync(path.dirname(out), { recursive: true });
  console.log(`   영상을 만드는 중… (${(composition.durationInFrames / composition.fps).toFixed(1)}초 분량)`);
  if (!isLgpl()) console.log("   (개발용 FFmpeg 사용 중 — 배포 전에는 scripts/build-ffmpeg-lgpl.sh 로 LGPL 판을 만들어 주세요)");
  // 5-1: Remotion은 AAC를 libfdk_aac로만 만들어서, 그림(무음 mp4)과 소리(wav)를 따로 받은 뒤 LGPL 인코더로 합친다.
  const videoTmp = `${out}.video.mp4`;
  const audioTmp = `${out}.audio.wav`;
  for (const f of [videoTmp, audioTmp]) fs.rmSync(f, { force: true });
  let last = -1;
  await renderMedia({
    serveUrl,
    browserExecutable,
    binariesDirectory: ffDir(),
    composition,
    inputProps,
    codec: "h264",
    separateAudioTo: audioTmp,
    // Apple 하드웨어 인코더(VideoToolbox)만 쓴다. 안 되면 GPL 인코더(libx264)로 몰래 바뀌지 않고 오류를 낸다. 라이선스 방침은 docs/decisions.md 참고.
    hardwareAcceleration: "required",
    videoBitrate: "10M",
    outputLocation: videoTmp,
    logLevel,
    onProgress: ({ progress }) => {
      const pct = Math.floor(progress * 10) * 10;
      if (pct !== last) {
        last = pct;
        process.stdout.write(`   ${pct}%\n`);
      }
    },
  });
  if (fs.existsSync(audioTmp)) {
    const { bin, env } = ffmpeg();
    let audio = audioTmp;
    if (finish) {
      try {
        audio = await finish(audioTmp);
      } catch (e) {
        console.log(`   ⚠️ 소리 크기 맞추기를 못 해 원래 소리로 만듭니다: ${(e as Error).message.split("\n")[0]}`);
      }
    }
    await promisify(execFile)(
      bin,
      ["-y", "-v", "error", "-i", videoTmp, "-i", audio, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", aacEncoder(), "-b:a", "256k", "-movflags", "+faststart", "-shortest", out],
      { env },
    );
    fs.rmSync(videoTmp, { force: true });
    fs.rmSync(audioTmp, { force: true });
    if (audio !== audioTmp) fs.rmSync(audio, { force: true });
  } else fs.renameSync(videoTmp, out);
}

export async function renderTestVideo(projectDir: string): Promise<string> {
  const meta = JSON.parse(fs.readFileSync(path.join(projectDir, "project.json"), "utf8"));
  fs.mkdirSync(path.join(projectDir, "audio"), { recursive: true });
  writeTestTone(path.join(projectDir, "audio", "test-tone.wav"));
  const inputProps: TestCardProps = {
    projectName: meta.name,
    subtitle: "이거 모르면 손해",
    highlight: "손해",
    audioFile: "audio/test-tone.wav",
  };
  const out = path.join(projectDir, "output", "test.mp4");
  await renderComposition(projectDir, "TestCard", inputProps, out);
  return out;
}

const TAIL = 0.6; // 마지막 말 뒤 여유(초)
const GAP = 0.15; // 문장 사이 쉬는 시간(초)

/** 영상의 문장 하나: 길이와 (있으면) 목소리 파일 */
export type Beat = { line: number; text: string; duration: number; audio: string | null };

/** 목소리 없이 자막만 쓸 때: 읽기 편한 시간 = 1초 + 글자당 0.14초 (최소 2초) */
export function readingSeconds(text: string): number {
  return Math.max(2, 1 + text.replace(/\s/g, "").length * 0.14);
}

export type RenderOptions = {
  preset: string;
  title: Title | null;
  emoji: string[];
  bgm: string | null; // 프로젝트 폴더 기준 배경음악 파일
  voice: boolean; // false = 자막 + 배경음악만
  style?: Style; // 템플릿에서 온 화면 모양(있으면 preset 대신)
  bgmUnderVoice?: number; // 목소리가 있을 때 음악 크기(기본 0.2)
};

/** 문장들 + 스토리보드 + 손질한 B-roll → 완성 영상 설계도의 입력값. 컷 시간은 문장 길이를 나눠 갖는다. */
export function buildShortProps(
  board: Storyboard,
  beats: Beat[],
  broll: Map<number, string>,
  opts: RenderOptions,
): ShortProps {
  const base = opts.style ?? PRESETS[opts.preset];
  if (!base) throw new Error(`스타일 이름은 ${Object.keys(PRESETS).join(", ")} 중 하나로 적어 주세요.`);
  const style = readable(base);
  const lines: ShortLine[] = [];
  const cuts: ShortCut[] = [];
  const r = (n: number) => Math.round(n * 1000) / 1000;
  let t = 0;
  beats.forEach((b, i) => {
    const last = i === beats.length - 1;
    const span = b.duration + (last ? TAIL : GAP);
    const emoji = opts.emoji[i] ?? "";
    // 이모지는 자막에만 붙인다(나레이션으로 읽히지 않게).
    const wrapped = wrapSubtitle(b.text, style.maxChars);
    if (emoji) wrapped[wrapped.length - 1] += emoji;
    const firstCut = board.cuts.find((c) => c.line === b.line);
    lines.push({ start: r(t), end: r(t + span), audio: b.audio, subtitle: wrapped, highlight: firstCut?.highlight ?? "", voiceSec: r(b.duration) });
    const mine = board.cuts.filter((c) => c.line === b.line);
    mine.forEach((c, k) => {
      cuts.push({
        index: c.index,
        start: r(t + (span * k) / mine.length),
        end: r(t + (span * (k + 1)) / mine.length),
        src: broll.get(c.index) ?? null,
        transition: c.transition,
        overlay: c.text_overlay,
      });
    });
    t += span;
  });
  // 곡 크기를 -16 LUFS로 맞춘 뒤(prep.ts normalizeBgm) 목소리가 있으면 약 -14dB 낮게 깐다.
  const bgm = opts.bgm ? { src: opts.bgm, volume: opts.voice ? (opts.bgmUnderVoice ?? 0.2) : 1 } : null;
  return { ...shortDefaults, totalSeconds: r(t), cuts, lines, title: opts.title?.main ? opts.title : null, bgm, style };
}

/** audio/ 안의 bgm.mp3 · bgm.m4a · bgm.wav 중 있는 것 */
export function findBgm(projectDir: string): string | null {
  for (const ext of ["mp3", "m4a", "wav", "aac"]) {
    const rel = path.join("audio", `bgm.${ext}`);
    if (fs.existsSync(path.join(projectDir, rel))) return rel;
  }
  return null;
}

export async function renderFinal(projectDir: string): Promise<{ out: string; props: ShortProps; voice: boolean }> {
  const read = <T,>(rel: string, hint: string): T => {
    const f = path.join(projectDir, rel);
    if (!fs.existsSync(f)) throw new Error(hint);
    return JSON.parse(fs.readFileSync(f, "utf8")) as T;
  };
  const meta = JSON.parse(fs.readFileSync(path.join(projectDir, "project.json"), "utf8"));
  const voice = voiceOn(meta);
  const t = projectTemplate(meta);
  const board = read<Storyboard>("03_storyboard.json", "아직 스토리보드가 없습니다. npm run storyboard 를 먼저 실행해 주세요.");
  const script = read<SavedScript>("02_script.json", "아직 스크립트가 없습니다.");
  if (!script.selected) throw new Error("스크립트 버전을 아직 고르지 않았습니다. npm run pick 으로 골라 주세요.");
  const chosen = script.versions[script.selected - 1]!;
  // 개선 #1: 프로젝트에서 배경음악을 끄면(sound bgm off) 음악 파일이 있어도 넣지 않는다
  const bgm = meta.sound?.bgm === false ? null : findBgm(projectDir);

  let beats: Beat[];
  if (voice) {
    const narration = read<Narration>(
      "audio/narration.json",
      '아직 나레이션이 없습니다. npm run narrate 를 먼저 실행하거나, 목소리 없이 만들려면 npm run voice-off -- "프로젝트 이름"',
    );
    beats = narration.lines.map((l) => ({ line: l.line, text: l.text, duration: l.duration, audio: l.file }));
  } else {
    // 촬영본으로 짠 영상(footage-make)은 고른 구간 길이가 곧 문장 길이
    const fromFootage = (board as Storyboard & { source?: string }).source === "footage";
    beats = chosen.lines.map((l, i) => {
      const own = board.cuts.filter((c) => c.line === i + 1);
      const span = own.reduce((s, c) => s + (c.end - c.start), 0);
      const pad = i === chosen.lines.length - 1 ? TAIL : GAP;
      return { line: i + 1, text: l.text, duration: fromFootage && span ? Math.max(0.5, span - pad) : readingSeconds(l.text), audio: null };
    });
    if (!bgm && !meta.footage?.keepAudio) console.log("   ⚠️ 목소리·배경음악·원본 소리가 모두 꺼져 있어 소리 없는 영상이 됩니다.");
  }

  const props = buildShortProps(board, beats, new Map(), {
    preset: meta.look?.preset ?? "vlog",
    ...(t ? { style: styleOf(t), bgmUnderVoice: t.audio.bgm.volumeUnderVoice } : {}),
    title: t && !t.title.use ? null : (meta.title ?? null),
    emoji: chosen.lines.map((l) => (l as { emoji?: string }).emoji ?? ""),
    bgm,
    voice,
  });

  // 촬영본으로 짠 영상은 스토리보드의 컷 시간(고른 구간 길이)을 그대로 쓴다. 나레이션은 문장 첫 컷에서 시작.
  if ((board as Storyboard & { source?: string }).source === "footage") {
    const at = new Map(board.cuts.map((c) => [c.index, c]));
    for (const c of props.cuts) {
      const b = at.get(c.index);
      if (b) Object.assign(c, { start: b.start, end: b.end });
    }
    props.lines.forEach((l, i) => {
      const own = board.cuts.filter((c) => c.line === i + 1);
      if (own.length) Object.assign(l, { start: own[0]!.start, end: own[own.length - 1]!.end });
    });
    props.totalSeconds = board.cuts.at(-1)?.end ?? props.totalSeconds;
  }
  // 촬영본 원본 소리 살리기: 나레이션이 있으면 작게, 없으면 그대로. 배경음악은 원본 소리 아래로 낮춘다.
  const keepAudio = Boolean(meta.footage?.keepAudio);
  // 개선 #20: 0.25(약 -28 LUFS)는 휴대폰 스피커에서 거의 안 들려서 0.5(약 -22 LUFS, 말소리와 비슷하거나 조금 아래)로
  if (keepAudio && props.bgm && !voice) props.bgm.volume = Math.min(props.bgm.volume, 0.5);
  // 개선 #21: 사용자가 정한 배경음악 크기(기본 대비 %). 1(원래 크기)을 넘기지는 않는다(소리 깨짐 방지)
  const bgmPct = Number(meta.sound?.bgmVolume);
  if (props.bgm && Number.isFinite(bgmPct) && bgmPct !== 100) props.bgm.volume = Math.min(1, Math.round(props.bgm.volume * bgmPct) / 100);

  fillEmptyCuts(projectDir, props.cuts);
  // 4-2b: 자동 배치(직접 편집 전) 설계도를 남겨 앱의 "원래대로"에 쓰고, 직접 고친 컷·자막이 있으면 덮어쓴다
  const auto = JSON.parse(JSON.stringify(props)) as ShortProps;
  applyTimeline(projectDir, props, brollCuts(projectDir));
  // 개선 #23: 곡 시작 위치 — 직접 정한 값이 있으면 그것, 없으면 조용한 인트로를 건너뛰고 컷 순간에 박자가 오도록 자동
  if (props.bgm) {
    const song = props.bgm.src;
    const manual = meta.sound?.bgmStart;
    let start = 0;
    let auto = true;
    if (typeof manual === "number" && Number.isFinite(manual) && manual >= 0) {
      start = manual;
      auto = false;
      console.log(`   배경음악: 직접 정한 ${start.toFixed(2)}초부터`);
    } else {
      try {
        const fit = await fitMusic(path.join(projectDir, song), props.totalSeconds, props.cuts.map((c) => c.start));
        start = fit.start;
        console.log(
          `   배경음악 맞추기: 곡 ${start.toFixed(2)}초부터${fit.section ? "(곡이 커지는 부분 시작)" : ""} · 컷 ${fit.cutCount}곳 중 ${fit.beatHits}곳에서 박자와 맞음`,
        );
      } catch (e) {
        console.log(`   (배경음악 자동 맞추기 실패, 처음부터 씁니다: ${(e as Error).message.split("\n")[0]})`);
      }
    }
    props.bgm.src = await normalizeBgm(projectDir, song, props.totalSeconds, start);
    Object.assign(props.bgm, { song, start, auto });
  }
  console.log("1/3 배경 영상 손질하기 (처음 한 번만 오래 걸림)");
  const jobs: BrollJob[] = props.cuts.map((c) => ({ id: c.index, cut: c.cut ?? c.index, seconds: c.end - c.start, from: c.from }));
  const broll = await prepareBroll(projectDir, jobs, { keepAudio });
  for (const c of props.cuts) {
    const b = broll.get(c.index);
    c.src = b?.file ?? null;
    if (b) Object.assign(c, { cut: c.cut ?? c.index, from: b.from });
    if (b?.sound) c.sound = 1;
  }
  attachBubbles(projectDir, props.cuts);
  // 나레이션이 있으면 말하는 동안만 원본 소리를 25%로 줄이고, 말 없는 틈에는 원래 크기로(덕킹)
  if (voice && props.cuts.some((c) => c.sound)) {
    const dur = new Map(beats.map((b) => [b.line, b.duration]));
    props.speech = {
      duckTo: 0.25,
      spans: props.lines.map((l, i) => [l.start, l.start + (dur.get(i + 1) ?? l.end - l.start)] as [number, number]),
    };
  }
  const missing = props.cuts.filter((c) => !c.src).map((c) => c.index);
  if (missing.length) console.log(`   ⚠️ 영상이 없는 컷(검은 화면): ${missing.join(", ")}`);

  console.log("2/3 조립하고 렌더하기");
  const out = path.join(projectDir, "output", "final.mp4");
  const platform = platformOf(meta.sound?.platform);
  await renderComposition(projectDir, "Short", props as unknown as Record<string, unknown>, out, (wav) => finishAudio(projectDir, props, wav, platform));
  // 앱 타임라인이 실제로 렌더된 컷·자막 시간을 그대로 보여 주도록 설계도를 함께 남긴다.
  fs.writeFileSync(path.join(projectDir, "output", "final.props.json"), JSON.stringify(props, null, 2) + "\n");
  fs.writeFileSync(path.join(projectDir, "output", "auto.props.json"), JSON.stringify(auto, null, 2) + "\n");
  console.log("3/3 완료");
  return { out, props, voice };
}

/**
 * 배경 영상이 없는 컷(AI가 맞는 영상을 못 찾아 비워 둔 컷 등)은 검은 화면 대신
 * 바로 앞 컷이 그 시간까지 이어지게 합니다(첫 컷이면 뒤 컷이 당겨짐). 이어 붙일 영상이 짧으면 반복 재생합니다.
 */
export function fillEmptyCuts(projectDir: string, cuts: ShortProps["cuts"]) {
  const listFile = path.join(projectDir, "assets", "broll.json");
  const picks: BrollPick[] = fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, "utf8")) : [];
  const clipLen = new Map(picks.map((p) => [p.cut, p.duration]));
  const filled: number[] = [];
  for (let i = 0; i < cuts.length; i++) {
    const c = cuts[i]!;
    if (clipLen.has(c.index)) continue;
    const prev = cuts[i - 1];
    const next = cuts[i + 1];
    const prevOk = prev && clipLen.has(prev.index);
    const nextOk = next && clipLen.has(next.index);
    // 영상 길이가 충분한 쪽을 먼저 쓰고, 둘 다 짧으면 앞 컷(없으면 뒤 컷) 영상을 반복 재생해 채운다(prep.ts).
    if (prevOk && clipLen.get(prev.index)! >= c.end - prev.start) prev.end = c.end;
    else if (nextOk && clipLen.get(next.index)! >= next.end - c.start) next.start = c.start;
    else if (prevOk) prev.end = c.end;
    else if (nextOk) next.start = c.start;
    else continue;
    filled.push(c.index);
    cuts.splice(i, 1);
    i--;
  }
  if (filled.length) console.log(`   빈 컷 ${filled.join(", ")}: 옆 컷 영상이 이어서 나옵니다.`);
}

/** broll.json 에 영상이 있는 컷 번호들 */
function brollCuts(projectDir: string): Set<number> {
  const f = path.join(projectDir, "assets", "broll.json");
  const picks: BrollPick[] = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : [];
  return new Set(picks.map((p) => p.cut));
}

/** 개선 #13: 3D 컷 말풍선 글자(assets/ai3d/overlays.json)를 그 컷 조각에 붙인다. 영상이 바뀌었으면(sourceId 다름) 붙이지 않는다 */
function attachBubbles(projectDir: string, cuts: ShortProps["cuts"]) {
  const overlays = readOverlays(projectDir);
  if (!overlays.length) return;
  let picks: BrollPick[] = [];
  try {
    picks = JSON.parse(fs.readFileSync(path.join(projectDir, "assets", "broll.json"), "utf8")) as BrollPick[];
  } catch {
    return;
  }
  let n = 0;
  for (const c of cuts) {
    const id = c.cut ?? c.index;
    const o = overlays.find((x) => x.cut === id);
    const pk = picks.find((x) => x.cut === id);
    if (!o || !pk || !c.src) continue;
    if (pk.sourceId !== o.sourceId) {
      console.log(`   ⚠️ 컷 ${id}: 영상이 바뀌어 말풍선 글자("${o.text}")는 넣지 않았습니다. 다시 요청해 주세요.`);
      continue;
    }
    c.bubble = { lines: o.lines, track: o.track, srcFrom: c.from ?? 0, srcDur: pk.duration };
    n++;
  }
  if (n) console.log(`   ✍️ 말풍선 글자 ${n}곳을 얹습니다.`);
}
