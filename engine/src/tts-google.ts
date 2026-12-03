import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ENGINE_DIR, WORKSPACE_DIR } from "./paths.js";

// Google Cloud Text-to-Speech — Chirp 3: HD 한국어 목소리 (2026-12-03 사용자 결정: 기본 목소리, 비용 효율)
// - 요금(공식 요금표 2026-12 확인): 매달 100만 자까지 무료, 넘으면 100만 자당 $30.
// - 상업 사용: Google Cloud 서비스 약관 "Generated Output is Customer Data … Google does not assert any
//   ownership rights" → 만든 음성은 내 데이터. 무료 한도 안에서 만든 것도 같다.
// - Chirp 3: HD 는 단어별 시간 정보(timepoint)를 주지 않는다 → 소리 크기로 말 시작·끝을 찾고
//   그 사이를 글자 수 비율로 나눠 단어 시간을 추정한다(한국어는 글자마다 길이가 비슷해 잘 맞는다).
const API = "https://texttospeech.googleapis.com/v1";
const ENV_FILE = path.resolve(ENGINE_DIR, "..", ".env");
export const GOOGLE_MODEL = "google-chirp3-hd";
export const FREE_CHARS_PER_MONTH = 1_000_000;
export const USD_PER_1M_CHARS = 30;
const VOICES_FILE = path.join(WORKSPACE_DIR, "voices-google.json");
const USAGE_FILE = path.join(WORKSPACE_DIR, "google-tts-usage.json");
const run = promisify(execFile);

function apiKey(): string {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const key = process.env.GOOGLE_TTS_API_KEY?.trim();
  if (!key) {
    throw new Error("Google 목소리 키가 없습니다. AetherCut 폴더의 .env 파일에 GOOGLE_TTS_API_KEY=키 를 적어 주세요.");
  }
  return key;
}

async function call<T>(urlPath: string, init: RequestInit = {}): Promise<T> {
  const sep = urlPath.includes("?") ? "&" : "?";
  const res = await fetch(`${API}${urlPath}${sep}key=${encodeURIComponent(apiKey())}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if (!res.ok) {
    let msg = "";
    try {
      const body = (await res.json()) as { error?: { message?: string; status?: string } };
      msg = body.error?.message ?? "";
    } catch {
      /* 본문 없음 */
    }
    if (/has not been used|is disabled|SERVICE_DISABLED/i.test(msg)) {
      throw new Error("Google 프로젝트에서 Cloud Text-to-Speech API가 아직 켜져 있지 않습니다. 콘솔에서 '사용'을 눌러 주세요.");
    }
    if (/billing/i.test(msg)) throw new Error("Google 프로젝트에 결제 계정이 연결되어 있지 않습니다. 무료 한도 안에서도 연결은 필요합니다.");
    if (res.status === 400 && /API key not valid/i.test(msg)) throw new Error("Google 목소리 키가 올바르지 않습니다. .env 를 확인해 주세요.");
    if (res.status === 403) throw new Error("이 키로는 Text-to-Speech를 쓸 수 없습니다. 키의 'API 제한'에 Cloud Text-to-Speech API를 넣어 주세요.");
    if (res.status === 429) throw new Error("Google 요청이 너무 많습니다. 잠시 뒤 다시 실행해 주세요.");
    // 오류 문구에 키가 섞여 나오지 않도록 앞부분만 보여 준다.
    throw new Error(`Google 목소리 오류 (${res.status}): ${msg.replace(/key=[^&\s]+/g, "key=***").slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

// ── 이번 달 사용 글자 수(앱이 직접 센 값. 같은 결제 계정의 다른 사용은 포함 안 됨)
type Usage = Record<string, number>;
const monthKey = () => new Date().toISOString().slice(0, 7);
export function monthUsage(): number {
  if (!fs.existsSync(USAGE_FILE)) return 0;
  return (JSON.parse(fs.readFileSync(USAGE_FILE, "utf8")) as Usage)[monthKey()] ?? 0;
}
function addUsage(chars: number) {
  const u: Usage = fs.existsSync(USAGE_FILE) ? JSON.parse(fs.readFileSync(USAGE_FILE, "utf8")) : {};
  u[monthKey()] = (u[monthKey()] ?? 0) + chars;
  fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
  fs.writeFileSync(USAGE_FILE, JSON.stringify(u, null, 2) + "\n");
}
/** 이번 달 무료 한도를 넘는 글자에 대한 예상 금액(달러). */
export function costUsd(chars: number): number {
  const over = Math.max(0, monthUsage() + chars - FREE_CHARS_PER_MONTH) - Math.max(0, monthUsage() - FREE_CHARS_PER_MONTH);
  return (over / 1_000_000) * USD_PER_1M_CHARS;
}

// ── 목소리 목록
export type GoogleVoice = { no: number; id: string; name: string; gender: string };
type ApiVoice = { name: string; ssmlGender: string; languageCodes: string[] };
const GENDER: Record<string, string> = { FEMALE: "여성", MALE: "남성", NEUTRAL: "중성" };

export async function listGoogleVoices(): Promise<GoogleVoice[]> {
  const r = await call<{ voices: ApiVoice[] }>("/voices?languageCode=ko-KR");
  const list = r.voices
    .filter((v) => v.name.includes("Chirp3-HD"))
    .sort((a, b) => a.ssmlGender.localeCompare(b.ssmlGender) || a.name.localeCompare(b.name))
    .map((v, i) => ({ no: i + 1, id: v.name, name: v.name.split("-").at(-1)!, gender: GENDER[v.ssmlGender] ?? "" }));
  fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
  fs.writeFileSync(VOICES_FILE, JSON.stringify(list, null, 2) + "\n");
  return list;
}

export function savedGoogleVoice(no: number): GoogleVoice {
  if (!fs.existsSync(VOICES_FILE)) throw new Error("먼저 npm run voices -- google 로 목소리 목록을 불러와 주세요.");
  const list = JSON.parse(fs.readFileSync(VOICES_FILE, "utf8")) as GoogleVoice[];
  const v = list.find((x) => x.no === no);
  if (!v) throw new Error(`Google 목소리 번호는 1~${list.length} 중에서 골라 주세요.`);
  return v;
}

/** 문장 하나를 MP3로 만든다. 쓴 글자 수는 이번 달 사용량에 더한다. */
export async function synthesize(text: string, voiceId: string, speed: number): Promise<Buffer> {
  const r = await call<{ audioContent: string }>("/text:synthesize", {
    method: "POST",
    body: JSON.stringify({
      input: { text },
      voice: { languageCode: "ko-KR", name: voiceId },
      audioConfig: { audioEncoding: "MP3", speakingRate: speed },
    }),
  });
  addUsage([...text].length);
  return Buffer.from(r.audioContent, "base64");
}

const SAMPLE = "안녕하세요. 이 목소리로 영상 나레이션을 읽어 드릴게요.";
export async function previewGoogleVoice(no: number): Promise<GoogleVoice> {
  const v = savedGoogleVoice(no);
  const tmp = path.join(WORKSPACE_DIR, ".preview-google.mp3");
  fs.writeFileSync(tmp, await synthesize(SAMPLE, v.id, 1.0));
  await run("afplay", [tmp]);
  return v;
}

// ── 단어 시간 추정
function ffmpeg() {
  const dir = path.join(ENGINE_DIR, "node_modules", "@remotion", "compositor-darwin-arm64");
  return { bin: path.join(dir, "ffmpeg"), env: { ...process.env, DYLD_LIBRARY_PATH: dir } };
}

const RATE = 16000;
/** MP3 → 0.01초 단위 소리 크기(0~1) + 전체 길이(초). 기능을 줄인 FFmpeg라 WAV로 받아 읽는다. */
async function loudness(file: string): Promise<{ frames: number[]; duration: number }> {
  const { bin, env } = ffmpeg();
  const { stdout } = await run(bin, ["-v", "error", "-i", file, "-ac", "1", "-ar", String(RATE), "-c:a", "pcm_s16le", "-f", "wav", "-"], {
    env,
    encoding: "buffer",
    maxBuffer: 256 * 1024 * 1024,
  });
  const out = stdout as unknown as Buffer;
  const at = out.indexOf("data");
  const pcm = at >= 0 ? out.subarray(at + 8) : out.subarray(44);
  const n = Math.floor(pcm.length / 2);
  const per = RATE / 100;
  const frames: number[] = [];
  for (let i = 0; i < n; i += per) {
    let sum = 0;
    const end = Math.min(n, i + per);
    for (let j = i; j < end; j++) {
      const s = pcm.readInt16LE(j * 2) / 32768;
      sum += s * s;
    }
    frames.push(Math.sqrt(sum / Math.max(1, end - i)));
  }
  return { frames, duration: n / RATE };
}

export type Word = { text: string; start: number; end: number };

/** 말소리가 있는 구간을 찾고, 그 안을 단어 글자 수 비율로 나눈다(문장부호 뒤에는 짧은 쉼을 둔다). */
export async function estimateWords(file: string, subtitle: string): Promise<{ words: Word[]; duration: number }> {
  const { frames, duration } = await loudness(file);
  const peak = Math.max(...frames, 1e-6);
  const loud = (v: number) => v > peak * 0.06;
  const first = Math.max(0, frames.findIndex(loud));
  let last = frames.length - 1;
  while (last > first && !loud(frames[last]!)) last--;
  const start = first / 100;
  const end = Math.min(duration, (last + 1) / 100);

  const words = subtitle.trim().split(/\s+/).filter(Boolean);
  const weight = (w: string) => [...w.replace(/[^\p{L}\p{N}]/gu, "")].length + (/[,.!?…]$/.test(w) ? 0.6 : 0) + 0.3;
  const total = words.reduce((s, w) => s + weight(w), 0) || 1;
  let t = start;
  const out = words.map((w) => {
    const len = ((end - start) * weight(w)) / total;
    const word = { text: w, start: t, end: t + len };
    t += len;
    return word;
  });
  return { words: out, duration };
}
