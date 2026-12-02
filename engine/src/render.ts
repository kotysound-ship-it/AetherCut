import fs from "node:fs";
import path from "node:path";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import type { ShortCut, ShortLine, ShortProps, Title } from "../remotion/Short.js";
import { PRESETS, shortDefaults } from "../remotion/Short.js";
import type { TestCardProps } from "../remotion/TestCard.js";
import { getBrowserExecutable } from "./browser.js";
import { ENGINE_DIR } from "./paths.js";
import { prepareBroll } from "./prep.js";
import type { SavedScript } from "./script.js";
import { wrapSubtitle, type Storyboard } from "./storyboard.js";
import { writeTestTone } from "./tone.js";
import type { Narration } from "./voice.js";

const logLevel = process.env.AETHERCUT_DEBUG ? "verbose" : "info";

/** 영상 설계도(Remotion)를 그려 MP4로 만든다. 프로젝트 폴더가 "재료 폴더"로 연결된다. */
async function renderComposition(
  projectDir: string,
  id: string,
  inputProps: Record<string, unknown>,
  out: string,
): Promise<void> {
  console.log("   영상 설계도를 준비하는 중…");
  const serveUrl = await bundle({
    entryPoint: path.join(ENGINE_DIR, "remotion", "index.ts"),
    publicDir: projectDir,
  });
  const browserExecutable = await getBrowserExecutable();
  const composition = await selectComposition({ serveUrl, browserExecutable, id, inputProps, logLevel });

  fs.mkdirSync(path.dirname(out), { recursive: true });
  console.log(`   영상을 만드는 중… (${(composition.durationInFrames / composition.fps).toFixed(1)}초 분량)`);
  let last = -1;
  await renderMedia({
    serveUrl,
    browserExecutable,
    composition,
    inputProps,
    codec: "h264",
    audioCodec: "aac",
    // Apple 하드웨어 인코더(VideoToolbox)만 쓴다. 안 되면 GPL 인코더(libx264)로 몰래 바뀌지 않고 오류를 낸다. 라이선스 방침은 docs/decisions.md 참고.
    hardwareAcceleration: "required",
    videoBitrate: "10M",
    outputLocation: out,
    logLevel,
    onProgress: ({ progress }) => {
      const pct = Math.floor(progress * 10) * 10;
      if (pct !== last) {
        last = pct;
        process.stdout.write(`   ${pct}%\n`);
      }
    },
  });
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

export type RenderOptions = { preset: string; title: Title | null; emoji: string[] };

/** 스토리보드 + 나레이션 + 손질한 B-roll → 완성 영상 설계도의 입력값 */
export function buildShortProps(
  board: Storyboard,
  narration: Narration,
  broll: Map<number, string>,
  opts: RenderOptions = { preset: "vlog", title: null, emoji: [] },
): ShortProps {
  const style = PRESETS[opts.preset];
  if (!style) throw new Error(`스타일 이름은 ${Object.keys(PRESETS).join(", ")} 중 하나로 적어 주세요.`);
  const lines: ShortLine[] = [];
  let t = 0;
  narration.lines.forEach((l, i) => {
    const cut = board.cuts.find((c) => c.line === l.line);
    const next = t + l.duration + narration.gap;
    const emoji = opts.emoji[i] ?? "";
    // 이모지는 자막에만 붙인다(나레이션으로 읽히지 않게).
    const wrapped = wrapSubtitle(l.text, style.maxChars);
    if (emoji) wrapped[wrapped.length - 1] += emoji;
    lines.push({
      start: Math.round(t * 1000) / 1000,
      end: Math.round((i === narration.lines.length - 1 ? t + l.duration + TAIL : next) * 1000) / 1000,
      audio: l.file,
      subtitle: wrapped,
      highlight: cut?.highlight ?? "",
    });
    t = next;
  });
  const totalSeconds = Math.round((t - narration.gap + TAIL) * 1000) / 1000;
  const cuts: ShortCut[] = board.cuts.map((c) => ({
    index: c.index,
    start: c.start,
    end: c.end,
    src: broll.get(c.index) ?? null,
    transition: c.transition,
    overlay: c.text_overlay,
  }));
  return { ...shortDefaults, totalSeconds, cuts, lines, title: opts.title?.main ? opts.title : null, style };
}

export async function renderFinal(projectDir: string): Promise<{ out: string; props: ShortProps }> {
  const read = <T,>(rel: string, hint: string): T => {
    const f = path.join(projectDir, rel);
    if (!fs.existsSync(f)) throw new Error(hint);
    return JSON.parse(fs.readFileSync(f, "utf8")) as T;
  };
  const board = read<Storyboard>("03_storyboard.json", "아직 스토리보드가 없습니다. npm run storyboard 를 먼저 실행해 주세요.");
  const narration = read<Narration>("audio/narration.json", "아직 나레이션이 없습니다. npm run narrate 를 먼저 실행해 주세요.");
  if (board.estimated) {
    throw new Error("스토리보드 시간이 아직 예상값입니다. npm run narrate 를 다시 실행해 시간을 맞춰 주세요.");
  }

  console.log("1/3 배경 영상 손질하기 (처음 한 번만 오래 걸림)");
  const broll = await prepareBroll(projectDir);
  const missing = board.cuts.filter((c) => !broll.has(c.index)).map((c) => c.index);
  if (missing.length) console.log(`   ⚠️ 영상이 없는 컷(검은 화면): ${missing.join(", ")}`);

  console.log("2/3 조립하고 렌더하기");
  const meta = JSON.parse(fs.readFileSync(path.join(projectDir, "project.json"), "utf8"));
  const script = read<SavedScript>("02_script.json", "아직 스크립트가 없습니다.");
  const chosen = script.versions[(script.selected ?? 1) - 1]!;
  const props = buildShortProps(board, narration, broll, {
    preset: meta.look?.preset ?? "vlog",
    title: meta.title ?? null,
    emoji: chosen.lines.map((l) => (l as { emoji?: string }).emoji ?? ""),
  });
  const out = path.join(projectDir, "output", "final.mp4");
  await renderComposition(projectDir, "Short", props as unknown as Record<string, unknown>, out);
  console.log("3/3 완료");
  return { out, props };
}
