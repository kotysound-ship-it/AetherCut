// 4-3 API 키 보관: Mac 키체인이 지키는 암호(Electron safeStorage)로 잠가서 앱 데이터 폴더에 둔다.
// 키 글자는 화면으로 보내지 않는다(끝 4자리만). 엔진을 실행할 때만 환경 변수로 넘긴다.
import { app, safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

/** 엔진이 쓰는 키들(engine/src 의 process.env 이름과 같아야 한다) */
export const KEYS = [
  { name: "ANTHROPIC_API_KEY", label: "Claude", use: "스크립트·스토리보드·장면 확인 (유료)", url: "https://console.anthropic.com/settings/keys", important: true },
  { name: "PIXABAY_API_KEY", label: "Pixabay", use: "무료 배경 영상", url: "https://pixabay.com/api/docs/", important: true },
  { name: "GEMINI_API_KEY", label: "Google AI Studio", use: "AI 3D 애니메이션·장면 그림 (유료 등급)", url: "https://aistudio.google.com/apikey" },
  { name: "FAL_KEY", label: "fal.ai", use: "3D 애니메이션 다른 모델: Seedance·Kling·MiniMax (선택)", url: "https://fal.ai/dashboard/keys" },
  { name: "TYPECAST_API_KEY", label: "타입캐스트", use: "AI 목소리 (구독 중)" },
  { name: "GOOGLE_TTS_API_KEY", label: "Google 목소리", use: "AI 목소리 (월 100만 자 무료)", url: "https://console.cloud.google.com/apis/credentials" },
  { name: "GOOGLE_STT_API_KEY", label: "Google 받아 적기", use: "촬영본 말소리 받아 적기 (월 60분 무료)", url: "https://console.cloud.google.com/apis/credentials" },
  { name: "ELEVENLABS_API_KEY", label: "ElevenLabs", use: "AI 목소리·AI 작곡", url: "https://elevenlabs.io/app/settings/api-keys" },
  { name: "FREESOUND_API_KEY", label: "Freesound", use: "무료 배경음악 찾기", url: "https://freesound.org/apiv2/apply" },
  { name: "YOUTUBE_API_KEY", label: "YouTube", use: "소재 조사", url: "https://console.cloud.google.com/apis/credentials" },
  { name: "PEXELS_API_KEY", label: "Pexels", use: "배경 영상 (예비)", url: "https://www.pexels.com/api/" },
];
const NAMES = new Set(KEYS.map((k) => k.name));

const file = () => path.join(app.getPath("userData"), "keys.bin");

export function readAll() {
  if (!fs.existsSync(file()) || !safeStorage.isEncryptionAvailable()) return {};
  try {
    return JSON.parse(safeStorage.decryptString(fs.readFileSync(file())));
  } catch {
    return {};
  }
}

export function writeAll(keys) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Mac 키체인을 쓸 수 없어 키를 저장하지 못했습니다.");
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), safeStorage.encryptString(JSON.stringify(keys)), { mode: 0o600 });
}

function readDotEnv(envFile) {
  try {
    return parseEnv(fs.readFileSync(envFile, "utf8"));
  } catch {
    return {};
  }
}

const tail = (v) => (v && v.length > 8 ? `…${v.slice(-4)}` : "…");

/** 화면용: 키마다 어디에 있는지(키체인 / .env 파일 / 없음)와 끝 4자리 */
export function keyStatus(envFile) {
  const saved = readAll();
  const env = readDotEnv(envFile);
  return KEYS.map((k) => {
    const v = saved[k.name] || null;
    const e = env[k.name]?.trim() || null;
    return { ...k, where: v ? "keychain" : e ? "env" : "none", tail: v ? tail(v) : e ? tail(e) : "" };
  });
}

export function setKey(name, value) {
  if (!NAMES.has(name)) throw new Error("모르는 키 이름입니다.");
  const v = String(value ?? "").trim();
  if (!v || /\s/.test(v) || v.length > 400) throw new Error("키 모양이 맞지 않습니다. 복사한 키를 그대로 붙여 넣어 주세요.");
  writeAll({ ...readAll(), [name]: v });
}

export function removeKey(name) {
  const all = readAll();
  delete all[name];
  writeAll(all);
}

/** .env 파일에 있는 키를 키체인 보관함으로 옮긴다(.env 파일은 건드리지 않음). 옮긴 개수 */
export function importFromEnv(envFile) {
  const all = readAll();
  const env = readDotEnv(envFile);
  let n = 0;
  for (const k of KEYS) {
    const v = env[k.name]?.trim();
    if (v && !all[k.name]) {
      all[k.name] = v;
      n++;
    }
  }
  if (n) writeAll(all);
  return n;
}

/** 엔진 실행용 환경 변수. 엔진은 .env 보다 이 값을 먼저 쓴다(process.loadEnvFile 은 이미 있는 값을 덮지 않음). */
export function engineEnv() {
  const all = readAll();
  return Object.fromEntries(Object.entries(all).filter(([k, v]) => NAMES.has(k) && v));
}
