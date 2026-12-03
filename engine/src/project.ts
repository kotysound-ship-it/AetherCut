import fs from "node:fs";
import path from "node:path";
import { PROJECTS_DIR } from "./paths.js";
import { applyDefaults } from "./settings.js";
import { DEFAULT_SPEC } from "./spec.js";

const STAGE_FILES: Record<string, string> = {
  "01_research.md": "# ① 소재 발굴\n\n(아직 비어 있음)\n",
  "02_script.md": "# ② 스크립트\n\n(아직 비어 있음)\n",
  "03_storyboard.md":
    "# ③ 스토리보드\n\n| 시간 | 화면 설명 | 자막 | 전환 | B-roll 키워드 | 효과음 |\n|---|---|---|---|---|---|\n",
  "credits.md": "# 출처 기록 (credits)\n\n영상·이미지·음악·AI 목소리의 출처와 라이선스를 적는다.\n\n| 파일 | 출처 | 라이선스 | 링크 |\n|---|---|---|---|\n",
  "06_upload.md": "# ⑥ 업로드 패키지\n\n(아직 비어 있음)\n",
};

const STAGE_DIRS = ["assets", "audio", "output"];

/** 파일 이름에 쓸 수 없는 글자를 정리한다. 한글은 그대로 둔다. */
export function cleanName(name: string): string {
  const cleaned = name
    .normalize("NFC")
    .replace(/[\/\\:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/ /g, "-");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new Error("프로젝트 이름이 비어 있습니다. 소재 이름을 적어 주세요.");
  }
  return cleaned.slice(0, 60);
}

function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function createProject(name: string): { dir: string; created: boolean } {
  const folder = `${today()}_${cleanName(name)}`;
  const dir = path.join(PROJECTS_DIR, folder);
  if (fs.existsSync(dir)) return { dir, created: false };

  fs.mkdirSync(dir, { recursive: true });
  for (const d of STAGE_DIRS) fs.mkdirSync(path.join(dir, d));
  for (const [file, body] of Object.entries(STAGE_FILES)) {
    fs.writeFileSync(path.join(dir, file), body);
  }
  // 설정 창에서 정한 기본 스타일·목소리를 넣는다(4-3)
  const meta = applyDefaults({
    name: name.trim(),
    createdAt: new Date().toISOString(),
    stage: 1,
    spec: DEFAULT_SPEC,
  });
  fs.writeFileSync(path.join(dir, "project.json"), JSON.stringify(meta, null, 2) + "\n");
  return { dir, created: true };
}

/** 폴더 이름 전체, 또는 이름 일부로 프로젝트를 찾는다. 여러 개면 가장 최근 것. */
export function findProject(query: string): string {
  if (!fs.existsSync(PROJECTS_DIR)) throw new Error("아직 만든 프로젝트가 없습니다.");
  const q = query.normalize("NFC").trim();
  const all = fs
    .readdirSync(PROJECTS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name.normalize("NFC"))
    .sort()
    .reverse();
  // 1) 폴더 이름 그대로 2) 날짜를 뺀 이름이 정확히 같은 것 3) 이름이 들어 있는 것 (각각 최신 순)
  const want = cleanName(q);
  const hit =
    all.find((n) => n === q) ??
    all.find((n) => n.replace(/^\d{4}-\d{2}-\d{2}_/, "") === want) ??
    all.find((n) => n.includes(want));
  if (!hit) {
    throw new Error(
      `"${query}" 프로젝트를 찾지 못했습니다. 지금 있는 프로젝트: ${all.join(", ") || "(없음)"}`,
    );
  }
  return path.join(PROJECTS_DIR, hit);
}
