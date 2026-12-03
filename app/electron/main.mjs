// AetherCut Mac 앱 본체(메인 프로세스).
// 화면(renderer)은 파일·네트워크에 직접 손대지 못하고, 여기서 정해 둔 통로(IPC)로만 프로젝트를 읽는다.
import { app, BrowserWindow, ipcMain, protocol, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", ".."); // AetherCut 폴더
const PROJECTS = path.join(ROOT, "workspace", "projects");
const USAGE = path.join(ROOT, "workspace", "usage.jsonl");
const KRW_PER_USD = 1450; // engine/src/claude.ts 와 같은 값
// 엔진이 쓰는 FFmpeg(Remotion 내장). 배포 전 LGPL 빌드로 교체 예정(5-1).
const FF_DIR = path.join(ROOT, "engine", "node_modules", "@remotion", "compositor-darwin-arm64");
const PEAKS_PER_SEC = 100;

// 프로젝트 폴더의 영상·음성을 화면에서 재생하기 위한 전용 주소(aether-media://project/폴더/파일)
protocol.registerSchemesAsPrivileged([
  { scheme: "aether-media", privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
]);

const MIME = { ".mp4": "video/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".png": "image/png", ".jpg": "image/jpeg" };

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
  const voiceOff = meta.voice === false || meta.voiceOff === true || (props && props.lines?.every((l) => !l.audio));

  const steps = [
    { key: "research", label: "소재", status: filled(research) ? "done" : "todo" },
    { key: "reference", label: "레퍼런스", status: meta.template ? "done" : "skipped" },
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
  return { dir, meta, script, storyboard, broll, narration, props, final, upload: filled(upload) ? upload : null, steps };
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
  ipcMain.handle("audio:peaks", (_e, dir, rel) => audioPeaks(dir, rel));
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
