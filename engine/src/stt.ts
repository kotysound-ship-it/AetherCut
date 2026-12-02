import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// 2-3 음성 인식: macOS 26에 들어 있는 Apple 음성 인식(SpeechAnalyzer)을 쓴다.
// Mac 안에서만 처리하므로 소리가 인터넷으로 나가지 않고, 추가 다운로드·요금이 없다.
// 작은 Swift 도우미(native/stt.swift)를 처음 쓸 때 build/ 에 한 번 만들어 둔다(앱에서는 미리 만들어 넣는다).
const run = promisify(execFile);
const ENGINE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = path.join(ENGINE_DIR, "native", "stt.swift");
const BINARY = path.join(ENGINE_DIR, "build", "aethercut-stt");

export type SttWord = { start: number; end: number; text: string; conf: number | null };
export type SttSegment = { start: number; end: number; text: string; words: SttWord[] };
export type SttResult = { locale: string; segments: SttSegment[] };

async function helper(): Promise<string> {
  const fresh = fs.existsSync(BINARY) && fs.statSync(BINARY).mtimeMs >= fs.statSync(SOURCE).mtimeMs;
  if (fresh) return BINARY;
  fs.mkdirSync(path.dirname(BINARY), { recursive: true });
  console.log("   (처음 한 번) 음성 인식 도우미를 준비하는 중… (30초~1분)");
  try {
    await run("swiftc", ["-parse-as-library", "-O", SOURCE, "-o", BINARY], { maxBuffer: 16 * 1024 * 1024 });
  } catch (e) {
    const msg = String((e as { stderr?: string }).stderr ?? e);
    if (/command not found|ENOENT/.test(msg)) {
      throw new Error("음성 인식 도우미를 만들 도구(Xcode Command Line Tools)가 없습니다. 터미널에 xcode-select --install 을 붙여넣어 설치한 뒤 다시 해 주세요.");
    }
    throw new Error(`음성 인식 도우미를 만들지 못했습니다: ${msg.slice(0, 400)}`);
  }
  return BINARY;
}

/** 16kHz 모노 wav → 단어별 시각이 들어 있는 글. */
export async function transcribe(wav: string, locale = "ko-KR"): Promise<SttResult> {
  const bin = await helper();
  try {
    const { stdout } = await run(bin, [wav, locale], { maxBuffer: 64 * 1024 * 1024 });
    const r = JSON.parse(stdout) as SttResult;
    for (const s of r.segments) for (const w of s.words) w.conf ??= null;
    return r;
  } catch (e) {
    const err = e as { code?: number; stderr?: string };
    if (err.code === 5) throw new Error("이 Mac에서는 음성 인식을 쓸 수 없습니다(macOS 26 이상 필요).");
    if (err.code === 3) throw new Error(`이 Mac의 음성 인식이 "${locale}" 언어를 지원하지 않습니다.`);
    throw new Error(`음성 인식에 실패했습니다: ${String(err.stderr ?? e).slice(0, 400)}`);
  }
}
