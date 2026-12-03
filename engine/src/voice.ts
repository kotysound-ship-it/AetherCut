import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { askYes } from "./claude.js";
import { ENGINE_DIR, WORKSPACE_DIR } from "./paths.js";
import type { SavedScript } from "./script.js";
import { renderStoryboard, type Storyboard } from "./storyboard.js";
import * as google from "./tts-google.js";
import * as typecast from "./tts-typecast.js";

// ElevenLabs (https://elevenlabs.io/docs) — CLAUDE.md §14 AI 목소리.
// - 무료 요금제: 시험용(상업적 사용 불가). 업로드할 영상은 Starter 이상 요금제에서 만든다.
// - 2026-12-03 사용자 결정: 기본 목소리는 Google Chirp 3: HD(tts-google.ts, 월 100만 자 무료·상업 사용 가능),
//   ElevenLabs 는 특별히 필요한 영상만 유료 구독한 달에 몰아서 만든다.
// - 글자마다 말한 시간(alignment)을 받아 자막 싱크와 컷 길이 조정에 쓴다.
const API = "https://api.elevenlabs.io";
const ENV_FILE = path.resolve(ENGINE_DIR, "..", ".env");
const MODEL = "eleven_multilingual_v2"; // 한국어 지원, 글자별 시간 정보 지원
const USD_PER_1K_CHARS = 0.08; // 요금제 밖 추가 사용 기준 목록가(2026-12 확인)
const LINE_GAP = 0.15; // 문장 사이 쉬는 시간(초)
const run = promisify(execFile);

export function apiKey(): string {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const key = process.env.ELEVENLABS_API_KEY?.trim();
  if (!key) {
    throw new Error(
      "ElevenLabs API 키가 없습니다. AetherCut 폴더의 .env 파일에 ELEVENLABS_API_KEY=키 를 적어 주세요.",
    );
  }
  return key;
}

async function call<T>(urlPath: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}${urlPath}`, {
    ...init,
    headers: { "xi-api-key": apiKey(), "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if (res.status === 401) throw new Error("ElevenLabs API 키가 올바르지 않습니다. .env 를 확인해 주세요.");
  if (res.status === 429) throw new Error("ElevenLabs 요청이 너무 많습니다. 잠시 뒤 다시 실행해 주세요.");
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`ElevenLabs 오류 (${res.status}): ${body.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

// ── 남은 글자 수(요금제 한도)
type Subscription = { tier: string; character_count: number; character_limit: number };
export async function quota(): Promise<Subscription> {
  return call<Subscription>("/v1/user/subscription");
}

// ── 목소리 목록
export type VoiceInfo = {
  no: number;
  id: string;
  name: string;
  gender: string;
  age: string;
  style: string;
  preview: string;
  source: "내 목록" | "공유 라이브러리(유료 요금제)" | "Google" | "Typecast";
  publicOwnerId?: string;
};
const VOICES_FILE = path.join(WORKSPACE_DIR, "voices.json");

type V2Voice = {
  voice_id: string;
  name: string;
  labels?: Record<string, string>;
  description?: string | null;
  preview_url?: string | null;
};
type SharedVoice = {
  voice_id: string;
  public_owner_id: string;
  name: string;
  gender?: string;
  age?: string;
  descriptive?: string;
  use_case?: string;
  preview_url?: string;
};

/** 내 목록(기본 목소리 포함) + 공유 라이브러리의 한국어 목소리. 번호를 붙여 저장해 둔다. */
export async function listVoices(): Promise<VoiceInfo[]> {
  const mine = await call<{ voices: V2Voice[] }>("/v2/voices?page_size=100");
  let shared: SharedVoice[] = [];
  try {
    const r = await call<{ voices: SharedVoice[] }>("/v1/shared-voices?language=ko&page_size=30");
    shared = r.voices;
  } catch {
    shared = []; // 라이브러리를 못 읽어도 내 목록은 보여 준다
  }
  const list: VoiceInfo[] = [];
  for (const v of mine.voices) {
    list.push({
      no: list.length + 1,
      id: v.voice_id,
      name: v.name,
      gender: v.labels?.gender ?? "",
      age: v.labels?.age ?? "",
      style: [v.labels?.descriptive, v.labels?.use_case, v.labels?.accent].filter(Boolean).join(", "),
      preview: v.preview_url ?? "",
      source: "내 목록",
    });
  }
  for (const v of shared) {
    if (list.some((x) => x.id === v.voice_id)) continue;
    list.push({
      no: list.length + 1,
      id: v.voice_id,
      name: v.name,
      gender: v.gender ?? "",
      age: v.age ?? "",
      style: [v.descriptive, v.use_case].filter(Boolean).join(", "),
      preview: v.preview_url ?? "",
      source: "공유 라이브러리(유료 요금제)",
      publicOwnerId: v.public_owner_id,
    });
  }
  fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
  fs.writeFileSync(VOICES_FILE, JSON.stringify(list, null, 2) + "\n");
  return list;
}

function savedVoice(no: number): VoiceInfo {
  if (!fs.existsSync(VOICES_FILE)) throw new Error("먼저 npm run voices 로 목소리 목록을 불러와 주세요.");
  const list = JSON.parse(fs.readFileSync(VOICES_FILE, "utf8")) as VoiceInfo[];
  const v = list.find((x) => x.no === no);
  if (!v) throw new Error(`목소리 번호는 1~${list.length} 중에서 골라 주세요.`);
  return v;
}

/** 목소리 샘플 듣기(무료: 서비스가 제공하는 미리 듣기 파일을 재생). */
export async function previewVoice(no: number): Promise<VoiceInfo> {
  const v = savedVoice(no);
  if (!v.preview) throw new Error("이 목소리는 미리 듣기 파일이 없습니다.");
  const res = await fetch(v.preview);
  if (!res.ok) throw new Error(`미리 듣기 파일을 받지 못했습니다 (${res.status})`);
  const tmp = path.join(WORKSPACE_DIR, ".preview.mp3");
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  await run("afplay", [tmp]);
  return v;
}

// ── 프로젝트 목소리 설정
export type VoiceSettings = { stability: number; similarity_boost: number; speed: number };
export type VoiceProvider = "elevenlabs" | "google" | "typecast";
export type ProjectVoice = {
  provider?: VoiceProvider; // 없으면 elevenlabs(예전 프로젝트)
  id: string;
  name: string;
  source: VoiceInfo["source"];
  settings: VoiceSettings;
};
const providerOf = (v: ProjectVoice): VoiceProvider => v.provider ?? "elevenlabs";
const DEFAULT_SETTINGS: VoiceSettings = { stability: 0.5, similarity_boost: 0.75, speed: 1.0 };

export async function setProjectVoice(projectDir: string, no: number, speed?: number) {
  const v = savedVoice(no);
  if (speed !== undefined && (speed < 0.7 || speed > 1.2)) {
    throw new Error("말 빠르기는 0.7~1.2 사이로 적어 주세요. (1.0 = 보통)");
  }
  if (v.source !== "내 목록" && v.publicOwnerId) {
    // 공유 라이브러리 목소리는 내 계정에 추가해야 API로 쓸 수 있다(무료 요금제는 불가).
    await call(`/v1/voices/add/${v.publicOwnerId}/${v.id}`, {
      method: "POST",
      body: JSON.stringify({ new_name: v.name }),
    });
  }
  const metaFile = path.join(projectDir, "project.json");
  const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  const voice: ProjectVoice = {
    id: v.id,
    name: v.name,
    source: v.source,
    settings: { ...DEFAULT_SETTINGS, ...(meta.voice?.settings ?? {}), ...(speed ? { speed } : {}) },
  };
  meta.voice = voice;
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + "\n");
  return voice;
}

/** 타입캐스트 목소리로 정하기(npm run voice -- "프로젝트" typecast 번호|tc_아이디 [빠르기]). */
export function setTypecastVoice(projectDir: string, ref: string, speed?: number) {
  const v = typecast.savedTypecastVoice(ref);
  if (speed !== undefined && (speed < 0.7 || speed > 1.5)) throw new Error("말 빠르기는 0.7~1.5 사이로 적어 주세요. (1.0 = 보통)");
  const metaFile = path.join(projectDir, "project.json");
  const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  const voice: ProjectVoice = {
    provider: "typecast",
    id: v.id,
    name: `${v.name} (타입캐스트${v.gender ? ` · ${v.gender}` : ""})`,
    source: "Typecast",
    settings: { ...DEFAULT_SETTINGS, speed: speed ?? meta.voice?.settings?.speed ?? 1.0 },
  };
  meta.voice = voice;
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + "\n");
  return voice;
}

/** Google 목소리로 정하기(npm run voice -- "프로젝트" google 번호 [빠르기]). */
export function setGoogleVoice(projectDir: string, no: number, speed?: number) {
  const v = google.savedGoogleVoice(no);
  if (speed !== undefined && (speed < 0.7 || speed > 1.3)) throw new Error("말 빠르기는 0.7~1.3 사이로 적어 주세요. (1.0 = 보통)");
  const metaFile = path.join(projectDir, "project.json");
  const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  const prevSpeed = meta.voice?.settings?.speed;
  const voice: ProjectVoice = {
    provider: "google",
    id: v.id,
    name: `${v.name} (Google${v.gender ? ` · ${v.gender}` : ""})`,
    source: "Google",
    settings: { ...DEFAULT_SETTINGS, speed: speed ?? prevSpeed ?? 1.0 },
  };
  meta.voice = voice;
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + "\n");
  return voice;
}

// ── 나레이션 생성
type Alignment = {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
};
type TtsResponse = { audio_base64: string; alignment: Alignment | null; normalized_alignment: Alignment | null };

export type Word = { text: string; start: number; end: number };
export type NarrationLine = {
  line: number;
  text: string; // 자막 = 원래 문장
  spoken: string; // 실제로 읽힌 문장(발음 고치기 적용)
  file: string;
  duration: number;
  words: Word[];
  hash: string;
  provider?: VoiceProvider;
  /** 이 문장 음성을 상업적으로 써도 되는지(만들 때의 요금제 기준). 없으면 = 예전 기록 → 확인 안 됨. */
  commercial?: boolean;
  plan?: string; // 만들 때 요금제(예: elevenlabs free / starter, google)
};
export type Narration = {
  voice: ProjectVoice;
  model: string;
  gap: number;
  totalSeconds: number;
  lines: NarrationLine[];
  /** 모든 문장이 상업 사용 가능할 때만 true. 업로드 전 검사가 이 값을 본다. */
  commercial?: boolean;
};

/** 업로드해도 되는 나레이션인지: 문장마다 만들 때 기록한 요금제로 판단한다(지금 요금제가 아님). */
export function narrationLicense(projectDir: string): { ok: boolean; bad: number[]; provider: string } | null {
  const file = path.join(projectDir, "audio", "narration.json");
  if (!fs.existsSync(file)) return null;
  const n = JSON.parse(fs.readFileSync(file, "utf8")) as Narration;
  const bad = n.lines.filter((l) => l.commercial !== true).map((l) => l.line);
  const provs = [...new Set(n.lines.map((l) => l.provider ?? "elevenlabs"))];
  const label: Record<string, string> = { google: "Google", typecast: "타입캐스트", elevenlabs: "ElevenLabs" };
  return { ok: bad.length === 0, bad, provider: provs.map((p) => label[p] ?? p).join(" + ") };
}

/** 발음 고치기 표: audio/pronunciation.json  예) {"AI": "에이아이"} */
function pronunciation(projectDir: string): Record<string, string> {
  const file = path.join(projectDir, "audio", "pronunciation.json");
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{}\n");
    return {};
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function applyPronunciation(text: string, table: Record<string, string>): string {
  let out = text;
  for (const [from, to] of Object.entries(table)) out = out.split(from).join(to);
  return out;
}

/**
 * 글자별 시간 → 단어(띄어쓰기 단위)별 시간. 자막 단어와 개수가 같으면 원래 단어를 붙이고,
 * 발음 고치기로 개수가 달라지면 읽힌 단어 그대로 둔다.
 */
export function wordsFromAlignment(a: Alignment, subtitle: string): Word[] {
  const spokenWords: Word[] = [];
  let cur: Word | null = null;
  a.characters.forEach((ch, i) => {
    if (/\s/.test(ch)) {
      if (cur) spokenWords.push(cur);
      cur = null;
      return;
    }
    const s = a.character_start_times_seconds[i]!;
    const e = a.character_end_times_seconds[i]!;
    if (!cur) cur = { text: ch, start: s, end: e };
    else {
      cur.text += ch;
      cur.end = e;
    }
  });
  if (cur) spokenWords.push(cur);
  const subWords = subtitle.trim().split(/\s+/);
  if (subWords.length === spokenWords.length) {
    return spokenWords.map((w, i) => ({ ...w, text: subWords[i]! }));
  }
  return spokenWords;
}

function readSelected(projectDir: string) {
  const file = path.join(projectDir, "02_script.json");
  if (!fs.existsSync(file)) throw new Error("아직 스크립트가 없습니다.");
  const data = JSON.parse(fs.readFileSync(file, "utf8")) as SavedScript;
  if (!data.selected) throw new Error("스크립트 버전을 아직 고르지 않았습니다. npm run pick 으로 골라 주세요.");
  return data.versions[data.selected - 1]!.lines;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * 문장마다 음성을 만든다. 같은 문장·같은 목소리·같은 설정이면 다시 만들지 않는다(비용 절약).
 * redo 에 번호를 주면 그 문장만 새로 만든다.
 */
export async function narrate(projectDir: string, redo: number[], autoYes: boolean) {
  const meta = JSON.parse(fs.readFileSync(path.join(projectDir, "project.json"), "utf8"));
  const voice = meta.voice as ProjectVoice | undefined;
  if (!voice) throw new Error('먼저 목소리를 골라 주세요. 예: npm run voice -- "프로젝트 이름" 3');
  const lines = readSelected(projectDir);
  const table = pronunciation(projectDir);

  const outDir = path.join(projectDir, "audio", "narration");
  fs.mkdirSync(outDir, { recursive: true });
  const jsonFile = path.join(projectDir, "audio", "narration.json");
  const old: Narration | null = fs.existsSync(jsonFile) ? JSON.parse(fs.readFileSync(jsonFile, "utf8")) : null;

  const provider = providerOf(voice);
  const model = provider === "google" ? google.GOOGLE_MODEL : provider === "typecast" ? `typecast-${typecast.TYPECAST_MODEL}` : MODEL;
  // ElevenLabs 는 지금 요금제를 먼저 확인(무료면 상업 사용 불가로 기록, 유료면 예전 무료 음성을 자동으로 다시 만든다)
  const elTier = provider === "elevenlabs" ? (await quota()).tier : null;
  const tcPlan = provider === "typecast" ? await typecast.plan() : null;
  const commercialNow =
    provider === "google" || (elTier !== null && elTier !== "free") || (tcPlan !== null && tcPlan.plan !== "free");

  const plan = lines.map((l, i) => {
    const spoken = applyPronunciation(l.text, table);
    const hash = crypto
      .createHash("sha1")
      .update(JSON.stringify(provider !== "elevenlabs" ? [spoken, voice.id, voice.settings.speed, model] : [spoken, voice.id, voice.settings, MODEL]))
      .digest("hex")
      .slice(0, 12);
    const prev = old?.lines.find((x) => x.line === i + 1);
    const reuse =
      !redo.includes(i + 1) &&
      prev &&
      prev.hash === hash &&
      fs.existsSync(path.join(projectDir, prev.file)) &&
      // 상업 사용이 안 되는 음성은, 지금 상업 사용 가능한 방법이면 다시 만든다
      !(commercialNow && prev.commercial !== true);
    return { i, text: l.text, spoken, hash, reuse: reuse ? prev : null };
  });

  const todo = plan.filter((p) => !p.reuse);
  const chars = todo.reduce((n, p) => n + [...p.spoken].length, 0);
  if (!todo.length) {
    console.log("바뀐 문장이 없어 새로 만들 음성이 없습니다. (비용 없음)");
  } else if (provider === "google") {
    const used = google.monthUsage();
    const usd = google.costUsd(chars);
    console.log(`\n🎙  AI 목소리 만들기(Google) — ${todo.length}문장 · ${chars}자 · 목소리: ${voice.name}`);
    console.log(
      `   이번 달 사용(이 앱 기준): ${used.toLocaleString()}자 / 무료 ${google.FREE_CHARS_PER_MONTH.toLocaleString()}자 · 상업 사용 가능`,
    );
    console.log(
      usd > 0
        ? `   💰 무료 한도를 넘어 약 $${usd.toFixed(3)} (약 ${Math.ceil(usd * 1450).toLocaleString()}원)이 청구됩니다.\n`
        : "   💰 무료 한도 안이라 0원입니다.\n",
    );
    const ok = await askYes(autoYes);
    if (!ok) {
      console.log("취소했습니다.");
      return null;
    }
  } else if (provider === "typecast") {
    const c = tcPlan!.credits;
    const left = c.plan_credits - c.used_credits;
    console.log(`\n🎙  AI 목소리 만들기(타입캐스트) — ${todo.length}문장 · ${chars}자 · 목소리: ${voice.name}`);
    console.log(`   요금제(${tcPlan!.plan}) 이번 달 남은 크레딧: ${left.toLocaleString()} / ${c.plan_credits.toLocaleString()}`);
    if (!commercialNow) {
      console.log("   ⚠️ 무료 요금제로 만든 음성은 상업 사용이 안 됩니다(업로드 불가·시험용). 올릴 영상은 Lite 이상에서 만들어야 합니다.");
    }
    if (chars > left && !commercialNow) throw new Error("이번 달 무료 크레딧이 부족합니다.");
    console.log(
      chars > left
        ? `   💰 남은 크레딧을 넘어 추가 사용분이 청구됩니다(Lite 기준 10만 크레딧 단위 $9).\n`
        : `   💰 요금제 크레딧에서 ${chars}이 차감됩니다(추가 금액 없음).\n`,
    );
    const ok = await askYes(autoYes);
    if (!ok) {
      console.log("취소했습니다. 크레딧은 차감되지 않았습니다.");
      return null;
    }
  } else {
    const q = await quota(); // 남은 글자 수 확인
    const left = q.character_limit - q.character_count;
    console.log(`\n🎙  AI 목소리 만들기 — ${todo.length}문장 · ${chars}자 · 목소리: ${voice.name}`);
    console.log(`   요금제(${q.tier}) 이번 달 남은 글자: ${left.toLocaleString()}자 / ${q.character_limit.toLocaleString()}자`);
    if (q.tier === "free") {
      console.log("   ⚠️ 무료 요금제로 만든 음성은 시험용입니다. 실제 업로드할 영상은 Starter 이상에서 다시 만들어야 합니다.");
    }
    if (chars > left) throw new Error("이번 달 남은 글자 수가 부족합니다. 요금제를 올리거나 다음 달에 다시 실행해 주세요.");
    console.log(
      `   💰 요금제 글자 수에서 ${chars}자가 차감됩니다. (요금제 밖 추가 사용이라면 약 $${((chars / 1000) * USD_PER_1K_CHARS).toFixed(3)})\n`,
    );
    const ok = await askYes(autoYes);
    if (!ok) {
      console.log("취소했습니다. 글자 수는 차감되지 않았습니다.");
      return null;
    }
  }

  const result: NarrationLine[] = [];
  for (const p of plan) {
    if (p.reuse) {
      result.push(p.reuse);
      continue;
    }
    process.stdout.write(`   ${p.i + 1}/${plan.length}: "${p.text}" … `);
    const file = path.join("audio", "narration", `line-${String(p.i + 1).padStart(2, "0")}.mp3`);
    if (provider === "typecast") {
      const r = await typecast.synthesize(p.spoken, voice.id, voice.settings.speed, plan[p.i - 1]?.spoken, plan[p.i + 1]?.spoken);
      fs.writeFileSync(path.join(projectDir, file), r.audio);
      const subWords = p.text.trim().split(/\s+/);
      const words = r.words.length === subWords.length ? r.words.map((w, k) => ({ ...w, text: subWords[k]! })) : r.words;
      result.push({
        line: p.i + 1,
        text: p.text,
        spoken: p.spoken,
        file,
        duration: r3(r.duration),
        words: words.map((w) => ({ ...w, start: r3(w.start), end: r3(w.end) })),
        hash: p.hash,
        provider,
        commercial: commercialNow,
        plan: `typecast ${tcPlan!.plan}`,
      });
      process.stdout.write(`${r.duration.toFixed(1)}초\n`);
      continue;
    }
    if (provider === "google") {
      const abs = path.join(projectDir, file);
      fs.writeFileSync(abs, await google.synthesize(p.spoken, voice.id, voice.settings.speed));
      const est = await google.estimateWords(abs, p.text);
      result.push({
        line: p.i + 1,
        text: p.text,
        spoken: p.spoken,
        file,
        duration: r3(est.duration),
        words: est.words.map((w) => ({ ...w, start: r3(w.start), end: r3(w.end) })),
        hash: p.hash,
        provider,
        commercial: true,
        plan: "google",
      });
      process.stdout.write(`${est.duration.toFixed(1)}초\n`);
      continue;
    }
    const res = await call<TtsResponse>(
      `/v1/text-to-speech/${voice.id}/with-timestamps?output_format=mp3_44100_128`,
      {
        method: "POST",
        body: JSON.stringify({
          text: p.spoken,
          model_id: MODEL,
          voice_settings: voice.settings,
          previous_text: plan[p.i - 1]?.spoken,
          next_text: plan[p.i + 1]?.spoken,
        }),
      },
    );
    const a = res.alignment ?? res.normalized_alignment;
    if (!a) throw new Error("ElevenLabs가 시간 정보를 주지 않았습니다. 다시 실행해 주세요.");
    fs.writeFileSync(path.join(projectDir, file), Buffer.from(res.audio_base64, "base64"));
    const duration = a.character_end_times_seconds.at(-1) ?? 0;
    result.push({
      line: p.i + 1,
      text: p.text,
      spoken: p.spoken,
      file,
      duration: r3(duration),
      words: wordsFromAlignment(a, p.text).map((w) => ({ ...w, start: r3(w.start), end: r3(w.end) })),
      hash: p.hash,
      provider,
      commercial: commercialNow,
      plan: `elevenlabs ${elTier}`,
    });
    process.stdout.write(`${duration.toFixed(1)}초\n`);
  }

  const total = result.reduce((s, l) => s + l.duration, 0) + LINE_GAP * Math.max(0, result.length - 1);
  const narration: Narration = {
    voice,
    model,
    gap: LINE_GAP,
    totalSeconds: r3(total),
    lines: result,
    commercial: result.every((l) => l.commercial === true),
  };
  fs.writeFileSync(jsonFile, JSON.stringify(narration, null, 2) + "\n");
  writeVoiceCredits(projectDir, voice);
  const board = retimeStoryboard(projectDir, narration);
  return { narration, board, made: todo.length };
}

/** 실제 말 길이로 스토리보드 시간을 다시 맞춘다(§14). 한 문장의 컷들은 길이를 나눠 갖는다. */
export function retimeStoryboard(projectDir: string, n: Narration): Storyboard | null {
  const file = path.join(projectDir, "03_storyboard.json");
  if (!fs.existsSync(file)) return null;
  const board = JSON.parse(fs.readFileSync(file, "utf8")) as Storyboard;
  let t = 0;
  // 촬영본으로 짠 영상(1-14)은 고른 구간 길이를 지키고, 말이 더 길 때만 그 문장 컷들을 늘린다.
  const fromFootage = (board as Storyboard & { source?: string }).source === "footage";
  for (const l of n.lines) {
    const cuts = board.cuts.filter((c) => c.line === l.line);
    const span = l.duration + (l.line < n.lines.length ? n.gap : 0);
    const own = cuts.map((c) => (c as { clipSpan?: number }).clipSpan ?? 0);
    const ownTotal = own.reduce((s, v) => s + v, 0);
    if (fromFootage && ownTotal > 0) {
      const k = Math.max(1, span / ownTotal);
      cuts.forEach((c, i) => {
        c.start = Math.round(t * 100) / 100;
        t += own[i]! * k;
        c.end = Math.round(t * 100) / 100;
      });
      continue;
    }
    cuts.forEach((c, k) => {
      c.start = Math.round((t + (span * k) / cuts.length) * 100) / 100;
      c.end = Math.round((t + (span * (k + 1)) / cuts.length) * 100) / 100;
    });
    t += span;
  }
  board.estimated = false;
  board.totalSeconds = Math.round(t * 100) / 100;
  fs.writeFileSync(file, JSON.stringify(board, null, 2) + "\n");
  const meta = JSON.parse(fs.readFileSync(path.join(projectDir, "project.json"), "utf8"));
  fs.writeFileSync(path.join(projectDir, "03_storyboard.md"), renderStoryboard(meta.name, board));
  return board;
}

export async function listen(projectDir: string, line?: number) {
  const n = JSON.parse(fs.readFileSync(path.join(projectDir, "audio", "narration.json"), "utf8")) as Narration;
  const targets = line ? n.lines.filter((l) => l.line === line) : n.lines;
  if (!targets.length) throw new Error(`문장 번호는 1~${n.lines.length} 중에서 골라 주세요.`);
  for (const l of targets) {
    console.log(`   ${l.line}. ${l.text}`);
    await run("afplay", [path.join(projectDir, l.file)]);
  }
}

const BEGIN = "<!-- voice:begin -->";
const END = "<!-- voice:end -->";
function writeVoiceCredits(projectDir: string, v: ProjectVoice) {
  const file = path.join(projectDir, "credits.md");
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "# 출처 기록 (credits)\n";
  const block = [
    BEGIN,
    "## AI 목소리",
    "",
    "| 파일 | 출처 | 라이선스 | 비고 |",
    "|---|---|---|---|",
    providerOf(v) === "typecast"
      ? `| audio/narration/*.mp3 | 타입캐스트(Typecast) · 목소리 "${v.name}" (${v.id}) · ${typecast.TYPECAST_MODEL} | 유료 API 요금제: 상업적 사용 가능 / 무료: 상업적 사용 불가·출처 표기 필요 | 문장별 요금제는 audio/narration.json 기록 |`
      : providerOf(v) === "google"
      ? `| audio/narration/*.mp3 | Google Cloud Text-to-Speech · 목소리 "${v.name}" (${v.id}) | 상업적 사용 가능(Google Cloud 서비스 약관: 생성물은 고객 데이터, Google은 소유권 주장 안 함) | 무료 한도(월 100만 자) 안에서 생성 |`
      : `| audio/narration/*.mp3 | ElevenLabs · 목소리 "${v.name}" (${v.id}) · ${MODEL} | 유료 요금제: 상업적 사용 가능 / 무료 요금제: 상업적 사용 불가 | ${v.source} |`,
    END,
  ].join("\n");
  const next = current.includes(BEGIN)
    ? current.replace(new RegExp(`${BEGIN}[\\s\\S]*?${END}`), block)
    : `${current.trimEnd()}\n\n${block}\n`;
  fs.writeFileSync(file, next);
}
