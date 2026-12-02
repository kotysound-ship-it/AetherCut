import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const ENGINE_DIR = path.resolve(here, "..");

// 개발 중엔 저장소의 workspace/, 앱에서는 ~/Library/Application Support/AetherCut/ 을 쓴다(§8).
export const WORKSPACE_DIR = process.env.AETHERCUT_WORKSPACE
  ? path.resolve(process.env.AETHERCUT_WORKSPACE)
  : path.resolve(ENGINE_DIR, "..", "workspace");

export const PROJECTS_DIR = path.join(WORKSPACE_DIR, "projects");
