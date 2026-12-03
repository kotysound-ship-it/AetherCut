import fs from "node:fs";
import path from "node:path";
import { WORKSPACE_DIR } from "./paths.js";

/**
 * 4-3 설정(비밀이 아닌 값만). 앱 설정 창이 workspace/settings.json 에 쓰고, 엔진은 여기서 읽는다.
 * API 키는 여기에 두지 않는다 — 앱이 Mac 키체인으로 암호화해 보관하고 실행할 때만 엔진에 넘긴다.
 */
export type Settings = {
  /** 이번 달 Claude AI 사용 한도(원). 없으면 한도 없음 */
  monthLimitKrw?: number | null;
  /** 새 프로젝트를 만들 때 넣을 기본값 */
  defaults?: {
    preset?: "vlog" | "minimal" | "punchy";
    voice?: boolean; // false = 목소리 없이 자막 + 배경음악
    voiceProfile?: Record<string, unknown> | null; // 기본 AI 목소리(project.json 의 voice 와 같은 모양)
  };
};

export const SETTINGS_FILE = path.join(WORKSPACE_DIR, "settings.json");

export function readSettings(): Settings {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")) as Settings;
  } catch {
    return {};
  }
}

/** 새 프로젝트 project.json 에 기본값 넣기 */
export function applyDefaults(meta: Record<string, unknown>): Record<string, unknown> {
  const d = readSettings().defaults;
  if (!d) return meta;
  const look: Record<string, unknown> = {};
  if (d.preset) look.preset = d.preset;
  if (d.voice !== undefined) look.voice = d.voice;
  if (Object.keys(look).length) meta.look = look;
  if (d.voiceProfile && d.voice !== false) meta.voice = d.voiceProfile;
  return meta;
}
