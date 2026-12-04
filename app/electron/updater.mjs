// 자동 업데이트: GitHub Releases 의 latest.json 을 보고 새 버전이 있으면 내려받아(크기·SHA-256 확인) 앱을 바꿔 끼운다.
// 정식 서명(5-3)이 없어 Electron 기본 업데이트(Squirrel)는 쓸 수 없으므로 직접 한다:
//   내려받기 → .dmg 열기(hdiutil) → 새 AetherCut.app 을 캐시에 복사 → [다시 시작해서 적용] → 앱이 꺼진 뒤 작은 스크립트가 바꿔 끼우고 다시 연다.
// 작업물·키는 앱 밖(~/Library/Application Support/AetherCut)에 있어 그대로 남는다.
import { app } from "electron";
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const OFFICIAL = "https://github.com/kotysound-ship-it/AetherCut/releases/";
// 시험용: AETHERCUT_UPDATE_FEED 로 이 Mac 안의 주소를 줄 수 있다(배포판에서는 쓰지 않음)
export const FEED = process.env.AETHERCUT_UPDATE_FEED || `${OFFICIAL}latest/download/latest.json`;
const WORK = () => path.join(app.getPath("home"), "Library", "Caches", "AetherCut", "updates");

/** "0.1.10" > "0.1.9" 처럼 숫자로 비교 */
export function newer(a, b) {
  const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}

let state = { status: "idle", current: "", latest: null, progress: 0, error: null, staged: null, checkedAt: null };
let notify = () => {};
const set = (patch) => {
  state = { ...state, ...patch };
  notify(state);
};
export const updateState = () => state;
export function initUpdater(onChange) {
  notify = onChange;
  state.current = app.getVersion();
}

/** 새 버전 확인(무료, 작은 파일 하나). 개발 중(npm start)에는 하지 않는다 */
export async function checkForUpdate() {
  if (!app.isPackaged) return set({ status: "dev", error: null, checkedAt: Date.now() });
  if (state.status === "downloading" || state.status === "ready") return state;
  set({ status: "checking", error: null });
  try {
    const res = await fetch(FEED, { redirect: "follow", headers: { "Cache-Control": "no-cache" } });
    if (res.status === 404) return set({ status: "none", latest: null, checkedAt: Date.now() }); // 아직 올린 버전이 없음
    if (!res.ok) throw new Error(`업데이트 정보를 받지 못했습니다(${res.status}).`);
    const info = await res.json();
    if (!info?.version || !info?.url || !/^[0-9a-f]{64}$/.test(info?.sha256 ?? "")) throw new Error("업데이트 정보 형식이 맞지 않습니다.");
    const okUrl = String(info.url).startsWith(`${OFFICIAL}download/`) || (process.env.AETHERCUT_UPDATE_FEED && String(info.url).startsWith("http://127.0.0.1:"));
    if (!okUrl) throw new Error("업데이트 주소가 AetherCut 배포 위치가 아닙니다.");
    return set({ status: newer(info.version, app.getVersion()) ? "available" : "none", latest: info, checkedAt: Date.now() });
  } catch (e) {
    return set({ status: "error", error: e.message, checkedAt: Date.now() });
  }
}

/** 내려받기 → 확인 → 새 앱을 캐시에 준비 */
export async function downloadUpdate() {
  const info = state.latest;
  if (state.status !== "available" || !info) return state;
  const dir = WORK();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const dmg = path.join(dir, `AetherCut-${info.version}.dmg`);
  set({ status: "downloading", progress: 0, error: null });
  try {
    const res = await fetch(info.url, { redirect: "follow" });
    if (!res.ok || !res.body) throw new Error(`내려받지 못했습니다(${res.status}).`);
    const total = Number(res.headers.get("content-length")) || info.size || 0;
    const hash = createHash("sha256");
    const out = fs.createWriteStream(dmg);
    let got = 0;
    let lastPct = -1;
    for await (const chunk of res.body) {
      hash.update(chunk);
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
      const pct = total ? Math.floor((got / total) * 100) : 0;
      if (pct !== lastPct) {
        lastPct = pct;
        set({ progress: pct });
      }
    }
    await new Promise((r, j) => out.end((err) => (err ? j(err) : r())));
    if (info.size && got !== info.size) throw new Error("내려받은 파일 크기가 맞지 않습니다. 다시 시도해 주세요.");
    if (hash.digest("hex") !== info.sha256) throw new Error("내려받은 파일이 손상됐습니다(지문 불일치). 다시 시도해 주세요.");

    set({ status: "preparing" });
    const mnt = path.join(dir, "mnt");
    fs.mkdirSync(mnt, { recursive: true });
    await run("hdiutil", ["attach", dmg, "-nobrowse", "-readonly", "-mountpoint", mnt]);
    const staged = path.join(dir, "AetherCut.app");
    try {
      await run("ditto", [path.join(mnt, "AetherCut.app"), staged]);
    } finally {
      await run("hdiutil", ["detach", mnt, "-force"]).catch(() => {});
    }
    fs.rmSync(dmg, { force: true });
    const { stdout } = await run("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleShortVersionString", path.join(staged, "Contents", "Info.plist")]);
    if (stdout.trim() !== info.version) throw new Error("내려받은 앱의 버전이 맞지 않습니다.");
    await run("xattr", ["-dr", "com.apple.quarantine", staged]).catch(() => {});
    return set({ status: "ready", staged, progress: 100 });
  } catch (e) {
    return set({ status: "available", error: e.message });
  }
}

/** 앱을 끄고, 끝난 뒤 새 앱으로 바꿔 끼우고 다시 연다 */
export function applyUpdate() {
  if (state.status !== "ready" || !state.staged) throw new Error("준비된 업데이트가 없습니다.");
  const target = path.resolve(process.execPath, "..", "..", ".."); // …/AetherCut.app
  if (!target.endsWith(".app")) throw new Error("설치된 앱 위치를 찾지 못했습니다.");
  try {
    fs.accessSync(path.dirname(target), fs.constants.W_OK);
  } catch {
    throw new Error(`${path.dirname(target)} 폴더에 쓸 수 없어 자동으로 바꾸지 못했습니다. 새 .dmg를 직접 열어 덮어써 주세요.`);
  }
  const script = path.join(WORK(), "apply.sh");
  fs.writeFileSync(
    script,
    `#!/bin/bash
# AetherCut 업데이트 적용: 앱이 꺼질 때까지 기다린 뒤 바꿔 끼우고 다시 연다
PID="$1"; NEW="$2"; TARGET="$3"
for i in $(seq 1 120); do kill -0 "$PID" 2>/dev/null || break; sleep 0.5; done
OLD="$TARGET.old-$$"
mv "$TARGET" "$OLD" && mv "$NEW" "$TARGET" && rm -rf "$OLD" || { [ -d "$OLD" ] && [ ! -d "$TARGET" ] && mv "$OLD" "$TARGET"; }
open "$TARGET"
`,
    { mode: 0o755 },
  );
  spawn("/bin/bash", [script, String(process.pid), state.staged, target], { detached: true, stdio: "ignore" }).unref();
  app.quit();
}
