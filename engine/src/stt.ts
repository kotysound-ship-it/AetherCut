import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { nativeTool } from "./native.js";

// 2-3 음성 인식: macOS 26에 들어 있는 Apple 음성 인식(SpeechAnalyzer)을 쓴다.
// Mac 안에서만 처리하므로 소리가 인터넷으로 나가지 않고, 추가 다운로드·요금이 없다.
const run = promisify(execFile);
export type SttWord = { start: number; end: number; text: string; conf: number | null };
export type SttSegment = { start: number; end: number; text: string; words: SttWord[] };
export type SttResult = { locale: string; segments: SttSegment[] };

/** 16kHz 모노 wav → 단어별 시각이 들어 있는 글. */
export async function transcribe(wav: string, locale = "ko-KR"): Promise<SttResult> {
  const bin = await nativeTool("stt", "음성 인식");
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
