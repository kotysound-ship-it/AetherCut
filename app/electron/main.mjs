// AetherCut Mac 앱 본체(메인 프로세스).
// 화면(renderer)은 파일·네트워크에 직접 손대지 못하고, 여기서 정해 둔 통로(IPC)로만 프로젝트를 읽는다.
import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { KEYS, engineEnv, importFromEnv, keyStatus, removeKey, setKey } from "./keys.mjs";
import { applyUpdate, checkForUpdate, downloadUpdate, initUpdater, updateState } from "./updater.mjs";
import { clearInbox, cloudProjects, deleteCloudProject, downloadProject, initSync, noteKeyChange, schedule, signIn, signOut, syncNow, syncStatus, uploadProject } from "./sync.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 5-2: 설치한 앱(.app)에서는 엔진·FFmpeg가 앱 안(Resources)에 있고, 작업물·설정은 앱 밖
//      ~/Library/Application Support/AetherCut 에 둔다(앱 안에는 절대 쓰지 않는다).
//      개발 중(npm start)에는 지금처럼 저장소 폴더를 쓴다.
const PACKAGED = app.isPackaged;
if (PACKAGED) app.setPath("userData", process.env.AETHERCUT_USER_DATA || path.join(app.getPath("appData"), "AetherCut")); // 시험용으로 다른 데이터 폴더를 줄 수 있다
const ROOT = PACKAGED ? process.resourcesPath : path.resolve(HERE, "..", ".."); // 개발: AetherCut 폴더
// 작업 폴더: 설정 창에서 바꾼 곳(location.json)이 있으면 그곳, 없으면 기본 위치
const LOCATION = path.join(app.getPath("userData"), "location.json");
// 15번(2026-12-07): 설치 앱의 기본 작업 폴더를 숨은 Library 대신 보이는 "동영상/AetherCut"(~/Movies, iCloud 동기화 안 되는 곳)으로.
// 예전 위치(~/Library/Application Support/AetherCut/workspace)에 있던 것은 처음 켤 때 한 번 옮긴다(같은 디스크라 즉시).
const OLD_WORKSPACE = path.join(app.getPath("userData"), "workspace");
const DEFAULT_WORKSPACE = (() => {
  if (!PACKAGED) return path.join(ROOT, "workspace");
  if (process.env.AETHERCUT_USER_DATA) return OLD_WORKSPACE; // 시험용 데이터 폴더는 그 안에
  const visible = path.join(app.getPath("videos"), "AetherCut");
  if (fs.existsSync(visible)) return visible;
  if (!fs.existsSync(OLD_WORKSPACE)) return visible;
  try {
    fs.mkdirSync(path.dirname(visible), { recursive: true });
    fs.renameSync(OLD_WORKSPACE, visible);
    return visible;
  } catch {
    return OLD_WORKSPACE; // 옮기지 못하면 예전 곳을 그대로 쓴다
  }
})();
const CUSTOM_WORKSPACE = (() => {
  try {
    const w = JSON.parse(fs.readFileSync(LOCATION, "utf8")).workspace;
    return typeof w === "string" && fs.existsSync(w) ? w : null;
  } catch {
    return null;
  }
})();
const WORKSPACE = CUSTOM_WORKSPACE ?? DEFAULT_WORKSPACE;
const PROJECTS = path.join(WORKSPACE, "projects");
const USAGE = path.join(WORKSPACE, "usage.jsonl");
const KRW_PER_USD = 1450; // engine/src/claude.ts 와 같은 값
// 5-1: 직접 빌드한 LGPL 판이 있으면 그것을 쓴다(engine/src/ffbin.ts 와 같은 규칙)
const FF_LGPL = path.join(ROOT, "vendor", "ffmpeg-lgpl");
const FF_DIR = fs.existsSync(path.join(FF_LGPL, "ffmpeg")) && fs.existsSync(path.join(FF_LGPL, "remotion"))
  ? FF_LGPL
  : path.join(ROOT, "engine", "node_modules", "@remotion", "compositor-darwin-arm64");
const PEAKS_PER_SEC = 100;
const ENGINE = path.join(ROOT, "engine");
const APPROVE_MARK = "@@AETHER_APPROVE"; // engine/src/claude.ts 와 같은 값
const ENV_FILE = path.join(ROOT, ".env");
const SETTINGS = path.join(WORKSPACE, "settings.json"); // engine/src/settings.ts 와 같은 파일

// ── 4-3 설정(비밀 아닌 값): 월 AI 한도·새 프로젝트 기본값
function readSettings() {
  return readJson(SETTINGS) ?? {};
}
// 4-4 내 프롬프트(자주 쓰는 지시문)
const PROMPTS = path.join(WORKSPACE, "prompts.json");
function savePrompts(list) {
  if (!Array.isArray(list)) throw new Error("형식이 맞지 않습니다.");
  const clean = list
    .filter((x) => x && typeof x.text === "string" && x.text.trim())
    .slice(0, 50)
    .map((x) => ({ label: String(x.label ?? x.text).trim().slice(0, 30), text: x.text.trim().slice(0, 500) }));
  fs.mkdirSync(WORKSPACE, { recursive: true });
  fs.writeFileSync(PROMPTS, JSON.stringify(clean, null, 2) + "\n");
  return clean;
}

function saveSettings(next) {
  const limit = next?.monthLimitKrw;
  const d = next?.defaults ?? {};
  const clean = {
    monthLimitKrw: Number.isFinite(limit) && limit > 0 ? Math.round(limit) : null,
    defaults: {
      ...(["vlog", "minimal", "punchy"].includes(d.preset) ? { preset: d.preset } : {}),
      ...(typeof d.voice === "boolean" ? { voice: d.voice } : {}),
      ...(d.voiceProfile && typeof d.voiceProfile === "object" ? { voiceProfile: d.voiceProfile } : {}),
    },
    ...(["omni", "seedance", "kling", "minimax"].includes(next?.anim?.model) ? { anim: { model: next.anim.model } } : {}),
  };
  fs.mkdirSync(WORKSPACE, { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify(clean, null, 2) + "\n");
  return clean;
}

// 프로젝트 폴더의 영상·음성을 화면에서 재생하기 위한 전용 주소(aether-media://project/폴더/파일)
protocol.registerSchemesAsPrivileged([
  { scheme: "aether-media", privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
]);

const MIME = { ".mp4": "video/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".png": "image/png", ".jpg": "image/jpeg", ".mov": "video/quicktime", ".m4v": "video/mp4" };

/** 프로젝트 폴더 밖의 파일은 절대 열지 않는다. */
function insideProjects(...parts) {
  const file = path.resolve(PROJECTS, ...parts);
  return file.startsWith(PROJECTS + path.sep) ? file : null;
}

function serveMedia(request) {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const file = insideProjects(...parts);
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return new Response("not found", { status: 404 });
  const size = fs.statSync(file).size;
  const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const range = /bytes=(\d*)-(\d*)/.exec(request.headers.get("range") ?? "");
  if (range) {
    // 영상 앞뒤로 옮겨 보기(탐색)를 위해 일부분만 보내기
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
      status: 206,
      headers: { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1), "Accept-Ranges": "bytes" },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), {
    headers: { "Content-Type": type, "Content-Length": String(size), "Accept-Ranges": "bytes" },
  });
}

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
const filled = (text) => Boolean(text && !text.includes("(아직 비어 있음)"));

function listProjects() {
  if (!fs.existsSync(PROJECTS)) return [];
  return fs
    .readdirSync(PROJECTS, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(PROJECTS, e.name, "project.json")))
    .map((e) => {
      const meta = readJson(path.join(PROJECTS, e.name, "project.json")) ?? {};
      return { dir: e.name, name: meta.name ?? e.name, createdAt: meta.createdAt ?? "", updatedAt: fs.statSync(path.join(PROJECTS, e.name)).mtimeMs };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function loadProject(dir) {
  const base = insideProjects(dir);
  if (!base || path.dirname(base) !== PROJECTS || !fs.existsSync(path.join(base, "project.json"))) throw new Error("프로젝트를 찾을 수 없습니다.");
  const p = (...rel) => path.join(base, ...rel);
  const meta = readJson(p("project.json")) ?? {};
  const script = readJson(p("02_script.json"));
  const storyboard = readJson(p("03_storyboard.json"));
  const broll = readJson(p("assets", "broll.json"));
  const narration = readJson(p("audio", "narration.json"));
  const props = readJson(p("output", "final.props.json"));
  const upload = readText(p("06_upload.md"));
  const research = readText(p("01_research.md"));
  const final = fs.existsSync(p("output", "final.mp4")) ? "output/final.mp4" : null;
  const finalAt = final ? Math.round(fs.statSync(p("output", "final.mp4")).mtimeMs) : 0; // 다시 렌더하면 미리보기가 새 파일을 읽도록
  const voiceOff = meta.voice === false || meta.voiceOff === true || (props && props.lines?.every((l) => !l.audio));

  const mineCount = (readJson(p("assets", "mine", "index.json")) ?? []).length;
  const steps = [
    // 개선 #18: 촬영본을 맨 앞에서 받아야 AI가 영상을 보고 스크립트를 짠다. 없으면 [건너뛰기]
    { key: "footage", label: "촬영본", status: mineCount ? "done" : meta.skipped?.footage ? "skipped" : "todo" },
    { key: "research", label: "소재", status: filled(research) ? "done" : "todo" },
    // 개선 #3: 레퍼런스는 템플릿을 적용하거나 사용자가 [건너뛰기]를 눌러야 지나간다(자동으로 건너뛰지 않음)
    { key: "reference", label: "레퍼런스", status: meta.template ? "done" : meta.skipped?.reference ? "skipped" : "todo" },
    { key: "script", label: "스크립트", status: script?.selected ? "done" : "todo" },
    { key: "storyboard", label: "스토리보드", status: storyboard ? "done" : "todo" },
    { key: "source", label: "소스·음성", status: broll && (narration || voiceOff) ? "done" : "todo" },
    { key: "edit", label: "편집", status: final ? "done" : "todo" },
    { key: "upload", label: "업로드", status: filled(upload) ? "done" : "todo" },
  ];
  // 뒤 단계가 이미 끝났는데 비어 있는 앞 단계는 '건너뜀'(예: 소재 조사 없이 바로 시작한 프로젝트)
  const lastDone = steps.map((s) => s.status).lastIndexOf("done");
  steps.forEach((s, i) => {
    if (s.status === "todo" && i < lastDone) s.status = "skipped";
  });
  const music = readJson(p("audio", "music-candidates.json"));
  const mine = readJson(p("assets", "mine", "index.json")) ?? [];
  // AI 3D: 첨부한 참고 이미지 · 계획 요약
  const refsDir = p("assets", "ai3d", "refs");
  const refs = fs.existsSync(refsDir) ? fs.readdirSync(refsDir).filter((f) => /\.jpe?g$/i.test(f)).sort().map((f) => ({ name: f, rel: `assets/ai3d/refs/${f}` })) : [];
  const animPlanRaw = readJson(p("assets", "ai3d", "plan.json"));
  const animPlan = animPlanRaw ? { summary: animPlanRaw.summary ?? "", characters: (animPlanRaw.characters ?? []).map((c) => c.name) } : null;
  const bubbles = (readJson(p("assets", "ai3d", "overlays.json")) ?? []).map((o) => ({ cut: o.cut, text: o.text, sourceId: o.sourceId })); // 개선 #13 말풍선 글자
  const timeline = readJson(p("timeline.json"));
  const autoProps = readJson(p("output", "auto.props.json"));
  const assistant = (readText(p("assistant.jsonl")) ?? "").split("\n").flatMap((l) => {
    try {
      return l ? [JSON.parse(l)] : [];
    } catch {
      return [];
    }
  });
  return {
    dir, meta, script, storyboard, broll, narration, props, final, steps, music, mine, timeline, autoProps, assistant, refs, animPlan, bubbles, finalAt,
    mix: final ? readJson(p("output", "mix.json")) : null, // 개선 #22 소리 미터
    upload: filled(upload) ? upload : null,
    research: filled(research) ? research : null,
  };
}

/** 8-2 휴대폰 앱용 프로젝트 요약(글자만, 작게). 완성 영상은 sync.mjs 가 따로 올린다. */
function mobileSummaries() {
  return listProjects().flatMap(({ dir, createdAt, updatedAt }) => {
    try {
      const p = loadProject(dir);
      const v = p.script?.versions?.[(p.script.selected ?? 1) - 1];
      return [{
        folder: dir,
        name: p.meta.name ?? dir,
        createdAt,
        updatedAt: Math.round(updatedAt),
        title: p.meta.title ?? null,
        template: p.meta.template ?? null,
        steps: p.steps.map(({ key, label, status }) => ({ key, label, status })),
        script: v ? { label: v.label, lines: v.lines.map((l) => ({ section: l.section, text: l.text, highlight: l.highlight })) } : null,
        storyboard: p.storyboard
          ? { totalSeconds: p.storyboard.totalSeconds, cuts: p.storyboard.cuts.map((c) => ({ no: c.index, start: c.start, end: c.end, visual: c.visual ?? "", subtitle: (c.subtitle ?? []).join(" ") })) }
          : null,
        upload: p.upload,
        finalAt: p.finalAt,
        finalFile: p.final ? path.join(PROJECTS, dir, p.final) : null,
      }];
    } catch {
      return [];
    }
  });
}

/** 4-2b: 타임라인에서 직접 고친 내용 저장(null 이면 지워서 원래대로). 렌더할 때 엔진이 읽는다(engine/src/timeline.ts). */
function saveTimeline(dir, data) {
  const base = insideProjects(dir);
  if (!base || path.dirname(base) !== PROJECTS || !fs.existsSync(path.join(base, "project.json"))) throw new Error("프로젝트를 찾을 수 없습니다.");
  const file = path.join(base, "timeline.json");
  if (data === null) {
    fs.rmSync(file, { force: true });
    return true;
  }
  if (!data || data.version !== 1 || !Array.isArray(data.clips) || !Array.isArray(data.lines)) throw new Error("타임라인 형식이 맞지 않습니다.");
  fs.writeFileSync(file, JSON.stringify({ ...data, savedAt: new Date().toISOString() }, null, 2) + "\n");
  return true;
}

/**
 * 타임라인 파형: 소리 파일을 8kHz 모노로 풀어 0.01초마다 가장 큰 소리 크기(0~1)를 뽑는다.
 * 같은 파일이면 audio/.peaks 에 저장해 둔 값을 다시 쓴다.
 */
function audioPeaks(dir, rel) {
  const base = insideProjects(String(dir));
  const file = base && path.dirname(base) === PROJECTS ? insideProjects(String(dir), ...String(rel).split("/")) : null;
  if (!file || !fs.existsSync(file)) return Promise.reject(new Error("소리 파일이 없습니다."));
  const cacheDir = path.join(base, "audio", ".peaks");
  const cache = path.join(cacheDir, `${String(rel).replace(/[^\w.-]+/g, "_")}_${Math.round(fs.statSync(file).mtimeMs)}.json`);
  const hit = readJson(cache);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve, reject) => {
    execFile(
      path.join(FF_DIR, "ffmpeg"),
      // 기능을 줄인 FFmpeg 빌드라 원시(s16le) 출력이 없어 WAV로 받고 data 부분만 읽는다.
      ["-v", "error", "-i", file, "-ac", "1", "-ar", "8000", "-c:a", "pcm_s16le", "-f", "wav", "-"],
      { env: { ...process.env, DYLD_LIBRARY_PATH: FF_DIR }, encoding: "buffer", maxBuffer: 1 << 28 },
      (err, out) => {
        if (err) return reject(err);
        const at = out.indexOf("data");
        const pcm = at >= 0 ? out.subarray(at + 8) : out.subarray(44);
        const n = Math.floor(pcm.length / 2);
        const per = 8000 / PEAKS_PER_SEC;
        const raw = [];
        for (let i = 0; i < n; i += per) {
          let m = 0;
          for (let j = i; j < Math.min(n, i + per); j++) m = Math.max(m, Math.abs(pcm.readInt16LE(j * 2)));
          raw.push(m / 32768);
        }
        const top = Math.max(0.0001, ...raw);
        const result = { rate: PEAKS_PER_SEC, peaks: raw.map((v) => Math.round((v / top) * 1000) / 1000) };
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(cache, JSON.stringify(result));
        resolve(result);
      },
    );
  });
}

// 개선 #7: 영상(프로젝트)별 Claude AI 사용 금액(usage.jsonl). 소재 조사(research:검색어)는 그 검색어로 만든 프로젝트에 붙인다.
const STAGE_LABEL = {
  "01_research": "소재 조사", "02_script": "스크립트", "03_storyboard": "스토리보드", "04_broll_check": "배경 영상 확인",
  "04_footage_place": "내 영상 배치", "02_footage_make": "촬영본으로 짜기", "06_upload": "업로드 글", assist: "AI 도우미",
  rea_ai: "레퍼런스 분석", template_make: "템플릿 만들기", music_query: "음악 검색어",
};
function projectSpend() {
  const text = readText(USAGE) ?? "";
  const ym = new Date().toISOString().slice(0, 7);
  const norm = (x) => String(x ?? "").normalize("NFC").replace(/[\s-]+/g, "").toLowerCase();
  const projects = listProjects();
  const byKeyword = new Map();
  for (const p of projects) {
    const kw = readJson(path.join(PROJECTS, p.dir, "project.json"))?.research?.keyword;
    if (kw && !byKeyword.has(norm(kw))) byKeyword.set(norm(kw), p);
  }
  const rows = new Map();
  for (const line of text.split("\n")) {
    let r;
    try {
      r = line ? JSON.parse(line) : null;
    } catch {
      r = null;
    }
    if (!r) continue;
    const key = String(r.project ?? "");
    let id = key;
    let name = key;
    const proj = projects.find((p) => p.dir.normalize("NFC") === key.normalize("NFC"));
    if (proj) name = proj.name;
    else if (key.startsWith("research:")) {
      const hit = byKeyword.get(norm(key.slice(9)));
      if (hit) [id, name] = [hit.dir, hit.name];
      else name = `소재 조사 · ${key.slice(9).replace(/-/g, " ")}`;
    } else if (key.startsWith("reference:")) name = `레퍼런스 · ${key.slice(10).replace(/-/g, " ")}`;
    else name = key.replace(/^\d{4}-\d{2}-\d{2}_/, "").replace(/-/g, " ") + " (지운 프로젝트)";
    const row = rows.get(id) ?? { id, name, isProject: Boolean(proj) || projects.some((p) => p.dir === id), total: 0, month: 0, calls: 0, stages: {}, last: "" };
    const krw = (Number(r.usd) || 0) * KRW_PER_USD;
    row.total += krw;
    if (String(r.at).startsWith(ym)) row.month += krw;
    row.calls += 1;
    const st = STAGE_LABEL[r.stage] ?? r.stage;
    row.stages[st] = (row.stages[st] ?? 0) + krw;
    if (String(r.at) > row.last) row.last = String(r.at);
    rows.set(id, row);
  }
  return [...rows.values()]
    .map((r) => ({ ...r, total: Math.round(r.total), month: Math.round(r.month), stages: Object.fromEntries(Object.entries(r.stages).map(([k, v]) => [k, Math.round(v)]).sort((a, b) => b[1] - a[1])) }))
    .sort((a, b) => b.last.localeCompare(a.last));
}

function monthSpendKrw() {
  const text = readText(USAGE);
  if (!text) return 0;
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  let usd = 0;
  for (const line of text.split("\n")) {
    try {
      const r = JSON.parse(line);
      if (String(r.at).startsWith(ym)) usd += Number(r.usd) || 0;
    } catch {
      // 빈 줄 등은 건너뜀
    }
  }
  return Math.round(usd * KRW_PER_USD);
}

// ── 4-2: 엔진 명령 실행. 한 번에 하나만. 출력은 줄 단위로 화면에 보내고,
//    유료 단계는 엔진이 예상 비용을 찍은 뒤 승인 신호를 보내면 화면이 승인 창을 띄운다.
//    Electron 자체를 Node로 실행(ELECTRON_RUN_AS_NODE)하므로 컴퓨터에 Node가 따로 없어도 된다.
const ALLOWED = new Set([
  "research", "choose", "new", "script", "pick", "storyboard", "broll", "voices", "voice", "narrate",
  "music", "music-pick", "music-make", "use-template", "templates", "render", "upload", "voice-on", "voice-off",
  "footage", "footage-place", "footage-remove", "footage-make", "footage-delete",
  "assist", "line-edit", "look",
  "sound", "script-save", "script-file", "skip-step", "rea", "rea-link", "template-make", "rename", "anim",
]);
let job = null; // { id, child, sender, recent: string[] }

function runEngine(sender, args) {
  if (job) throw new Error("이미 실행 중인 작업이 있습니다. 끝난 뒤 다시 눌러 주세요.");
  if (mobileBusy) throw new Error("휴대폰에서 보낸 촬영본을 넣는 중입니다. 잠시 뒤 다시 눌러 주세요.");
  if (!Array.isArray(args) || !ALLOWED.has(args[0]) || args.some((a) => typeof a !== "string")) {
    throw new Error("허용되지 않은 명령입니다.");
  }
  const id = Date.now();
  const child = spawn(process.execPath, [path.join(ENGINE, "node_modules", "tsx", "dist", "cli.mjs"), path.join(ENGINE, "src", "cli.ts"), ...args], {
    cwd: ENGINE,
    env: { ...process.env, ...engineEnv(), AETHERCUT_WORKSPACE: WORKSPACE, AETHERCUT_FFMPEG_DIR: FF_DIR, ...(PACKAGED ? { AETHER_PACKAGED: "1" } : {}), ELECTRON_RUN_AS_NODE: "1", AETHER_APP: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  job = { id, child, sender, recent: [] };
  const send = (ch, payload) => {
    if (!sender.isDestroyed()) sender.send(ch, { id, ...payload });
  };
  const onText = (stream) => {
    let buf = "";
    return (chunk) => {
      buf += chunk.toString("utf8");
      const parts = buf.split(/\r?\n|\r/);
      buf = parts.pop() ?? "";
      for (const raw of parts) {
        const line = raw.replace(/\x1b\[[0-9;]*m/g, "");
        if (line.trim() === APPROVE_MARK) {
          // 승인 창에는 방금 찍힌 비용 안내 줄들을 보여 준다
          send("engine:approve", { lines: job?.recent.slice(-12) ?? [] });
          continue;
        }
        if (job) job.recent.push(line);
        send("engine:line", { line, stream });
      }
    };
  };
  child.stdout.on("data", onText("out"));
  child.stderr.on("data", onText("err"));
  child.on("close", (code) => {
    if (job?.id === id) job = null;
    send("engine:done", { code: code ?? 1 });
    schedule(); // 사용 기록·설정이 바뀌었을 수 있어 클라우드에도
  });
  child.on("error", (err) => send("engine:line", { line: `❌ 실행하지 못했습니다: ${err.message}`, stream: "err" }));
  return id;
}

/** 8-4 휴대폰 요청 처리용: 화면 없이 엔진 명령 하나를 끝까지 돌린다 */
function engineOnce(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ENGINE, "node_modules", "tsx", "dist", "cli.mjs"), path.join(ENGINE, "src", "cli.ts"), ...args], {
      cwd: ENGINE,
      env: { ...process.env, ...engineEnv(), AETHERCUT_WORKSPACE: WORKSPACE, AETHERCUT_FFMPEG_DIR: FF_DIR, ...(PACKAGED ? { AETHER_PACKAGED: "1" } : {}), ELECTRON_RUN_AS_NODE: "1", AETHER_APP: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(out.split("\n").filter((l) => l.includes("❌") || l.includes("Error")).pop() || `엔진 오류(${code})`))));
  });
}
let mobileBusy = false;
/** 휴대폰이 보낸 요청: 새 프로젝트면 만들고, 촬영본을 "내 영상"에 넣는다(무료). 다른 작업 중이면 null → 다음에 */
async function applyMobileRequest(req, files) {
  if (job || mobileBusy) return null;
  mobileBusy = true;
  try {
    let folder = String(req.folder ?? "");
    const name = String(req.name ?? "").trim() || "휴대폰 촬영";
    if (req.type === "new") {
      const out = await engineOnce(["new", name]);
      const dir = out.match(/위치: (.+)/)?.[1]?.trim();
      if (!dir) throw new Error("새 프로젝트를 만들지 못했습니다.");
      folder = path.basename(dir);
    }
    if (!folder) throw new Error("어느 프로젝트에 넣을지 알 수 없습니다.");
    if (files.length) await engineOnce(["footage", folder, ...files]);
    return { folder, name: req.type === "new" ? name : (() => {
      try {
        return loadProject(folder).meta?.name ?? folder;
      } catch {
        return folder;
      }
    })() };
  } finally {
    mobileBusy = false;
  }
}

function answerEngine(id, yes) {
  if (job?.id !== id) return;
  job.recent = [];
  job.child.stdin.write(yes ? "y\n" : "n\n");
}

function cancelEngine(id) {
  if (job?.id === id) job.child.kill("SIGTERM");
}

/** 엔진이 만든 목록 파일(목소리·음악 후보·조사 결과·템플릿) 읽기. workspace 안의 .json 만. */
function readWorkspaceJson(rel) {
  const file = path.resolve(WORKSPACE, String(rel));
  if (!file.startsWith(WORKSPACE + path.sep) || !file.endsWith(".json")) throw new Error("읽을 수 없는 파일입니다.");
  return readJson(file);
}

function listWorkspace(rel) {
  const dir = path.resolve(WORKSPACE, String(rel));
  if (!dir.startsWith(WORKSPACE + path.sep) || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name.normalize("NFC"), dir: e.isDirectory() }));
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1120,
    minHeight: 720,
    title: "AetherCut",
    // macOS 유리 효과: 창 뒤가 은은하게 비치는 바탕(패널은 그 위에 떠 있는 카드)
    backgroundColor: "#00000000",
    vibrancy: "under-window",
    visualEffectState: "active",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 18 },
    webPreferences: {
      preload: path.join(HERE, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // 링크는 앱 안이 아니라 기본 브라우저로
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.loadFile(path.join(HERE, "..", "dist", "index.html"));

  // 개발 확인용: AETHER_SNAPSHOT=저장경로.png 로 실행하면 화면을 그림으로 저장하고 종료(화면 오류는 터미널에 출력)
  const snap = process.env.AETHER_SNAPSHOT;
  if (snap) {
    win.webContents.on("console-message", (e) => console.log(`[화면 ${e.level}] ${e.message}`));
    win.webContents.once("did-finish-load", () => {
      setTimeout(async () => {
        const js = process.env.AETHER_SNAPSHOT_JS;
        if (js) await win.webContents.executeJavaScript(js).catch((err) => console.log("[스냅샷 스크립트 오류]", err.message));
        setTimeout(async () => {
          fs.writeFileSync(snap, (await win.webContents.capturePage()).toPNG());
          app.quit();
        }, 1500);
      }, 2500);
    });
  }
}

app.whenReady().then(() => {
  protocol.handle("aether-media", serveMedia);
  ipcMain.handle("projects:list", () => listProjects());
  ipcMain.handle("project:load", (_e, dir) => loadProject(String(dir)));
  ipcMain.handle("usage:month", () => monthSpendKrw());
  ipcMain.handle("usage:projects", () => projectSpend());
  ipcMain.handle("prompts:get", () => readJson(PROMPTS) ?? []);
  ipcMain.handle("prompts:save", (_e, list) => {
    const r = savePrompts(list);
    schedule();
    return r;
  });
  ipcMain.handle("settings:get", () => readSettings());
  ipcMain.handle("settings:save", (_e, next) => {
    const r = saveSettings(next);
    schedule();
    return r;
  });
  ipcMain.handle("keys:status", () => keyStatus(ENV_FILE));
  ipcMain.handle("keys:set", (_e, name, value) => {
    setKey(String(name), value);
    noteKeyChange(String(name));
  });
  ipcMain.handle("keys:remove", (_e, name) => {
    removeKey(String(name));
    noteKeyChange(String(name));
  });
  ipcMain.handle("keys:import", () => {
    const n = importFromEnv(ENV_FILE);
    if (n) KEYS.forEach((k) => noteKeyChange(k.name));
    return n;
  });
  // 6-1 구글 계정 동기화
  ipcMain.handle("sync:status", () => syncStatus());
  ipcMain.handle("sync:signin", () => signIn());
  ipcMain.handle("sync:signout", () => signOut());
  ipcMain.handle("sync:now", () => syncNow());
  ipcMain.handle("sync:clear-inbox", () => clearInbox());
  ipcMain.handle("project:reveal", (_e, dir, ...rel) => {
    // 15번: 프로젝트 안 폴더(예: 내 영상)를 Finder로 열기
    const target = insideProjects(String(dir), ...rel.map(String));
    if (!target) return false;
    fs.mkdirSync(target, { recursive: true });
    return shell.openPath(target);
  });
  ipcMain.handle("cloud:list", () => cloudProjects());
  ipcMain.handle("cloud:upload", (e, folder) => uploadProject(String(folder), (msg) => e.sender.send("cloud:progress", { folder, msg })));
  ipcMain.handle("cloud:download", (e, id) => downloadProject(String(id), (msg) => e.sender.send("cloud:progress", { id, msg })));
  ipcMain.handle("cloud:delete", (_e, id) => deleteCloudProject(String(id)));
  // 키 파일(.env)을 골라서 가져오기 — 설치한 앱은 개발 폴더의 .env 를 모르므로
  ipcMain.handle("keys:import-file", async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(win, { title: "키 파일(.env) 고르기", properties: ["openFile", "showHiddenFiles"] });
    if (r.canceled || !r.filePaths[0]) return null;
    return importFromEnv(r.filePaths[0]);
  });
  // 작업 폴더(프로젝트·설정·사용 기록이 있는 곳)
  // 5-4 라이선스 고지 폴더(설치 앱: Resources/licenses, 개발: build/licenses — scripts/collect-licenses.mjs)
  ipcMain.handle("licenses:open", (_e, which) => {
    const dir = PACKAGED ? path.join(ROOT, "licenses") : path.join(ROOT, "build", "licenses");
    const file = which === "notice" ? path.join(dir, "NOTICE.md") : dir;
    if (!fs.existsSync(file)) throw new Error("라이선스 고지가 아직 없습니다. (개발 중: node scripts/collect-licenses.mjs)");
    return shell.openPath(file);
  });
  ipcMain.handle("app:version", () => app.getVersion());
  // 자동 업데이트(updater.mjs)
  initUpdater((st) => BrowserWindow.getAllWindows().forEach((w) => !w.isDestroyed() && w.webContents.send("update:state", st)));
  ipcMain.handle("update:state", () => updateState());
  ipcMain.handle("update:check", () => checkForUpdate());
  ipcMain.handle("update:download", () => downloadUpdate());
  ipcMain.handle("update:apply", () => {
    if (job) throw new Error("작업이 끝난 뒤에 업데이트해 주세요.");
    applyUpdate();
  });
  setTimeout(() => void checkForUpdate(), 8000);
  setInterval(() => void checkForUpdate(), 6 * 60 * 60 * 1000);
  ipcMain.handle("workspace:info", () => ({ path: WORKSPACE, isDefault: !CUSTOM_WORKSPACE }));
  ipcMain.handle("workspace:open", () => {
    fs.mkdirSync(WORKSPACE, { recursive: true });
    return shell.openPath(WORKSPACE);
  });
  ipcMain.handle("workspace:choose", async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(win, { title: "작업 폴더 고르기 (projects 폴더가 들어 있는 곳)", properties: ["openDirectory", "createDirectory"] });
    if (r.canceled || !r.filePaths[0]) return false;
    let dir = r.filePaths[0];
    if (path.basename(dir) === "projects") dir = path.dirname(dir); // projects 폴더 자체를 골랐으면 그 위
    fs.writeFileSync(LOCATION, JSON.stringify({ workspace: dir }, null, 2));
    app.relaunch();
    app.exit(0);
    return true;
  });
  ipcMain.handle("workspace:reset", () => {
    fs.rmSync(LOCATION, { force: true });
    app.relaunch();
    app.exit(0);
  });
  ipcMain.handle("keys:open", (_e, name) => {
    const k = KEYS.find((x) => x.name === name);
    if (k?.url) void shell.openExternal(k.url);
  });
  ipcMain.handle("timeline:save", (_e, dir, data) => saveTimeline(String(dir), data));
  ipcMain.handle("audio:peaks", (_e, dir, rel) => audioPeaks(dir, rel));
  ipcMain.handle("engine:run", (e, args) => runEngine(e.sender, args));
  ipcMain.handle("engine:answer", (_e, id, yes) => answerEngine(id, Boolean(yes)));
  ipcMain.handle("engine:cancel", (_e, id) => cancelEngine(id));
  ipcMain.handle("workspace:json", (_e, rel) => readWorkspaceJson(rel));
  ipcMain.handle("workspace:list", (_e, rel) => listWorkspace(rel));
  // 직접 촬영한 영상 고르기(macOS 파일 선택 창). 고른 경로만 엔진에 넘긴다.
  // 레퍼런스 영상 하나 고르기(분석만 하고 원본은 건드리지 않음)
  // 참고 이미지 첨부(최대 6장): JPEG로 바꾸고(긴 변 1600px) 프로젝트 assets/ai3d/refs 에 넣는다
  ipcMain.handle("dialog:images", async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(win, {
      title: "참고 이미지 고르기",
      buttonLabel: "첨부",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "이미지", extensions: ["jpg", "jpeg", "png", "webp", "heic", "gif", "tiff", "bmp"] }],
    });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle("refs:add", async (_e, dir, paths) => {
    const base = insideProjects(String(dir));
    if (!base || path.dirname(base) !== PROJECTS) throw new Error("프로젝트를 찾을 수 없습니다.");
    const out = path.join(base, "assets", "ai3d", "refs");
    fs.mkdirSync(out, { recursive: true });
    const have = fs.readdirSync(out).filter((f) => /\.jpe?g$/i.test(f)).length;
    const list = (Array.isArray(paths) ? paths : []).map(String).filter((f) => f && fs.existsSync(f) && fs.statSync(f).isFile());
    if (have + list.length > 6) throw new Error("참고 이미지는 6장까지 넣을 수 있어요. 필요 없는 이미지를 빼 주세요.");
    const added = [];
    for (const [i, src] of list.entries()) {
      const name = `ref-${Date.now()}-${i + 1}.jpg`;
      try {
        await new Promise((res, rej) =>
          execFile("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "88", "-Z", "1600", src, "--out", path.join(out, name)], (err) => (err ? rej(err) : res())),
        );
        added.push(name);
      } catch {
        throw new Error(`${path.basename(src)}: 이미지 파일로 열 수 없습니다.`);
      }
    }
    return added;
  });
  ipcMain.handle("refs:remove", (_e, dir, name) => {
    const file = insideProjects(String(dir), "assets", "ai3d", "refs", path.basename(String(name)));
    if (file && fs.existsSync(file)) fs.rmSync(file);
    return true;
  });
  // 개선 #24: 내가 쓴 스크립트 파일 하나 고르기(엔진 script-file 이 읽어서 스크립트 버전으로 넣음)
  ipcMain.handle("dialog:script", async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(win, {
      title: "내 스크립트 파일 고르기",
      buttonLabel: "첨부",
      properties: ["openFile"],
      filters: [{ name: "스크립트(글 파일)", extensions: ["txt", "md", "markdown", "docx", "doc", "rtf", "odt"] }],
    });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle("dialog:reference", async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(win, {
      title: "레퍼런스 영상 고르기",
      buttonLabel: "분석하기",
      properties: ["openFile"],
      filters: [{ name: "영상", extensions: ["mp4", "mov", "m4v", "webm", "mkv"] }],
    });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle("dialog:videos", async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(win, {
      title: "내 영상 넣기",
      buttonLabel: "넣기",
      properties: ["openFile", "openDirectory", "multiSelections"],
      filters: [{ name: "영상", extensions: ["mp4", "mov", "m4v", "avi", "mkv", "webm"] }],
    });
    return r.canceled ? [] : r.filePaths;
  });
  createWindow();
  initSync({
    root: ROOT,
    workspace: WORKSPACE,
    envFile: ENV_FILE,
    notify: (st) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send("sync:state", st)),
    mobileSummaries,
    applyMobileRequest,
  });
  app.on("browser-window-focus", () => {
    const st = syncStatus();
    if (st.signedIn && !st.syncing && Date.now() - (st.lastSync ?? 0) > 2 * 60_000) void syncNow(); // 다른 Mac에서 바꾼 것 받기
  });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
