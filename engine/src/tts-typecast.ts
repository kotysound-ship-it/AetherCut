import fs from "node:fs";
import path from "node:path";
import { ENGINE_DIR, WORKSPACE_DIR } from "./paths.js";

// Typecast API (https://typecast.ai/docs) — 국내에서 많이 쓰는 AI 성우. 2026-12-03 사용자 요청으로 추가.
// - 요금(공식 API 요금표 2026-12 확인): Free 월 1.5만 자(상업 사용 불가·출처 표기 필요),
//   Lite 월 $15 / 20만 자(상업 사용 가능). 1글자 = 1크레딧. 웹 스튜디오 요금제와 API 요금제는 별개.
// - 단어별 시간 정보를 준다(/v1/text-to-speech/with-timestamps) → 자막 싱크가 정확하다.
const API = "https://api.typecast.ai";
const ENV_FILE = path.resolve(ENGINE_DIR, "..", ".env");
export const TYPECAST_MODEL = "ssfm-v31";
const VOICES_FILE = path.join(WORKSPACE_DIR, "voices-typecast.json");
// Typecast 문서가 연동 프로그램에 요청하는 식별 문구(개인 정보 없음)
const UA = "aethercut/1 typecast-integration/1 (source=api-docs; generated_by=claude-code)";

function apiKey(): string {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const key = process.env.TYPECAST_API_KEY?.trim();
  if (!key) throw new Error("타입캐스트 키가 없습니다. AetherCut 폴더의 .env 파일에 TYPECAST_API_KEY=키 를 적어 주세요.");
  return key;
}

async function call<T>(urlPath: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}${urlPath}`, {
    ...init,
    headers: { "X-API-KEY": apiKey(), "User-Agent": UA, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if (!res.ok) {
    const body = (await res.text()).slice(0, 200);
    if (res.status === 401) throw new Error("타입캐스트 키가 올바르지 않습니다. .env 를 확인해 주세요.");
    if (res.status === 402) throw new Error("타입캐스트 이번 달 크레딧이 부족합니다.");
    if (res.status === 403) throw new Error("타입캐스트가 요청을 거절했습니다. API 콘솔에서 새 키를 만들었는지, 계정이 휴면 상태가 아닌지 확인해 주세요.");
    if (res.status === 429) throw new Error("타입캐스트 요청이 너무 많습니다. 잠시 뒤 다시 실행해 주세요.");
    throw new Error(`타입캐스트 오류 (${res.status}): ${body}`);
  }
  return (await res.json()) as T;
}

export type TypecastPlan = { plan: string; credits: { plan_credits: number; used_credits: number } };
export const plan = () => call<TypecastPlan>("/v1/users/me/subscription");

// ── 목소리 목록: 한국어 이름이 있는 목소리 중 나레이션에 쓸 만한 용도(게임·애니 전용 제외)를 번호 붙여 저장
type ApiVoice = {
  voice_id: string;
  voice_name: { eng?: string; kor?: string };
  voice_type?: string;
  models: { version: string; emotions: string[] }[];
  gender: string;
  age: string;
  use_cases: string[];
  preview_url?: string;
};
export type TypecastVoice = { no: number; id: string; name: string; gender: string; age: string; uses: string; preview?: string };
const GENDER: Record<string, string> = { female: "여성", male: "남성" };
const AGE: Record<string, string> = { child: "어린이", teenager: "10대", young_adult: "청년", middle_age: "중년", elder: "노년" };
const USES = ["TikTok/Reels/Shorts", "Documentary", "E-learning/Explainer", "News Reporter", "Announcer", "Ads/Promotion", "Radio/Podcast", "Conversational", "Audiobook/Storytelling"];

export async function listTypecastVoices(): Promise<TypecastVoice[]> {
  const all = await call<ApiVoice[]>(`/v3/voices?model=${TYPECAST_MODEL}`);
  const list = all
    .filter((v) => v.voice_type !== "custom" && v.voice_name.kor && v.use_cases.some((u) => USES.includes(u)))
    .sort((a, b) => a.gender.localeCompare(b.gender) || (a.voice_name.kor ?? "").localeCompare(b.voice_name.kor ?? "", "ko"))
    .map((v, i) => ({
      no: i + 1,
      id: v.voice_id,
      name: `${v.voice_name.kor}(${v.voice_name.eng ?? ""})`,
      gender: GENDER[v.gender] ?? v.gender,
      age: AGE[v.age] ?? v.age,
      uses: v.use_cases.filter((u) => USES.includes(u)).join(", "),
      preview: v.preview_url ?? "",
    }));
  fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
  fs.writeFileSync(VOICES_FILE, JSON.stringify(list, null, 2) + "\n");
  return list;
}

/** 번호(목록 기준) 또는 voice_id(tc_…)로 목소리 찾기 */
export function savedTypecastVoice(ref: string): TypecastVoice {
  const list = fs.existsSync(VOICES_FILE) ? (JSON.parse(fs.readFileSync(VOICES_FILE, "utf8")) as TypecastVoice[]) : [];
  if (ref.startsWith("tc_") || ref.startsWith("uc_")) {
    return list.find((x) => x.id === ref) ?? { no: 0, id: ref, name: ref, gender: "", age: "", uses: "" };
  }
  if (!list.length) throw new Error("먼저 npm run voices -- typecast 로 목소리 목록을 불러와 주세요.");
  const v = list.find((x) => x.no === Number(ref));
  if (!v) throw new Error(`타입캐스트 목소리 번호는 1~${list.length} 중에서 골라 주세요.`);
  return v;
}

export type Word = { text: string; start: number; end: number };
type TsResponse = { audio: string; audio_duration: number; words: Word[] };

/** 문장 하나를 MP3 + 단어별 시간으로 만든다. 앞뒤 문장을 주면 감정을 문맥에 맞춘다(Smart Emotion). */
export async function synthesize(text: string, voiceId: string, speed: number, prev?: string, next?: string) {
  const r = await call<TsResponse>("/v1/text-to-speech/with-timestamps?granularity=word", {
    method: "POST",
    body: JSON.stringify({
      voice_id: voiceId,
      model: TYPECAST_MODEL,
      text,
      language: "kor",
      prompt: { emotion_type: "smart", ...(prev ? { previous_text: prev } : {}), ...(next ? { next_text: next } : {}) },
      output: { audio_format: "mp3", audio_tempo: speed },
    }),
  });
  return { audio: Buffer.from(r.audio, "base64"), duration: r.audio_duration, words: r.words };
}
