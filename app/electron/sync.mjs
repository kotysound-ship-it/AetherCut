// 6-1 구글 계정 동기화 (2026-12-07 사용자 요청)
// "다른 Mac에서 AetherCut 설치 → 구글 로그인"만으로 이 Mac처럼 쓰게 한다.
//  - 로그인: 기본 브라우저로 구글 로그인(데스크톱 앱 방식: 127.0.0.1 로 돌아오기 + PKCE).
//  - 보관 위치: 사용자 구글 드라이브의 "앱 전용 숨은 폴더"(appDataFolder). 드라이브 화면에 안 보이고 AetherCut만 읽는다.
//  - 자동 동기화: API 키 · 설정 · 내 프롬프트 · 템플릿 · 레퍼런스 분석 · 소재 조사 · AI 사용 기록(월 한도 합산).
//  - 프로젝트(영상 파일 포함)는 커서 자동으로 올리지 않고, 설정 창에서 골라 [올리기]/[받기].
// 로그인 정보(갱신 토큰)는 키와 같은 방식(Mac 키체인 잠금, safeStorage)으로 이 Mac에만 둔다.
import { app, safeStorage, shell } from "electron";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { parseEnv, promisify } from "node:util";
import { KEYS, readAll, writeAll } from "./keys.mjs";

const run = promisify(execFile);
// drive.file: 휴대폰 앱(8단계)과 나눌 "AetherCut 휴대폰용" 폴더(이 앱이 만든 파일만 보임). 휴대폰의 기기 코드 로그인은 drive.appdata 를 못 받는다.
const SCOPES = "openid email https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/drive.file";
const MOBILE_FOLDER = "AetherCut 휴대폰용";
const STATE_NAME = "aethercut-state.json";
const PROJECT_PREFIX = "project-";
const KEY_NAMES = new Set(KEYS.map((k) => k.name));

let ctx = null; // { root, workspace, envFile, notify(state), mobileSummaries() }
let status = { signedIn: false, email: "", lastSync: null, syncing: false, error: "", configured: false, mobile: "", inbox: "" }; // inbox: 휴대폰에서 받은 것 안내 · mobile: "" | "relogin" | 오류 문구

const userFile = (n) => path.join(app.getPath("userData"), n);
const AUTH_FILE = () => userFile("google.bin");
const META_FILE = () => userFile("sync-meta.json");

// ── 로그인용 앱 정보(구글 클라우드에 등록한 "데스크톱 앱" 클라이언트). 빌드할 때 Resources/google-oauth.json 으로 넣는다.
function client() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ctx.root, "google-oauth.json"), "utf8"));
    if (j.clientId && j.clientSecret) return j;
  } catch {}
  try {
    const env = parseEnv(fs.readFileSync(ctx.envFile, "utf8"));
    if (env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET) return { clientId: env.GOOGLE_OAUTH_CLIENT_ID, clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET };
  } catch {}
  return null;
}

function readAuth() {
  try {
    return JSON.parse(safeStorage.decryptString(fs.readFileSync(AUTH_FILE())));
  } catch {
    return null;
  }
}
function writeAuth(a) {
  if (!a) return fs.rmSync(AUTH_FILE(), { force: true });
  fs.writeFileSync(AUTH_FILE(), safeStorage.encryptString(JSON.stringify(a)), { mode: 0o600 });
}
function readMeta() {
  try {
    return JSON.parse(fs.readFileSync(META_FILE(), "utf8"));
  } catch {
    return { keyTimes: {} };
  }
}
const writeMeta = (m) => fs.writeFileSync(META_FILE(), JSON.stringify(m, null, 2) + "\n");

function setStatus(patch) {
  status = { ...status, ...patch };
  ctx?.notify(syncStatus());
}
export const syncStatus = () => ({ ...status, configured: Boolean(client()) });

// ── 구글 로그인
const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function signIn() {
  const c = client();
  if (!c) throw new Error("구글 로그인 설정이 아직 이 앱에 들어 있지 않습니다. 새 버전으로 업데이트해 주세요.");
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));
  const { code, redirect } = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname !== "/") return void res.writeHead(404).end();
      const ok = u.searchParams.get("state") === state && u.searchParams.get("code");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><meta charset="utf-8"><title>AetherCut</title><body style="font-family:-apple-system;display:grid;place-items:center;height:90vh;color:#222"><div style="text-align:center"><h2>${ok ? "✅ 로그인했습니다" : "로그인하지 못했습니다"}</h2><p>${ok ? "이 창을 닫고 AetherCut으로 돌아가세요." : "AetherCut에서 다시 시도해 주세요."}</p></div>`,
      );
      clearTimeout(timer);
      server.close();
      if (ok) resolve({ code: u.searchParams.get("code"), redirect: `http://127.0.0.1:${server.address()?.port ?? port}` });
      else reject(new Error(u.searchParams.get("error") === "access_denied" ? "로그인을 취소했습니다." : "구글 로그인이 완료되지 않았습니다."));
    });
    let port = 0;
    const timer = setTimeout(() => {
      server.close();
      reject(new Error("5분 동안 로그인이 끝나지 않아 멈췄습니다. 다시 시도해 주세요."));
    }, 5 * 60_000);
    server.listen(0, "127.0.0.1", () => {
      port = server.address().port;
      const p = new URLSearchParams({
        client_id: c.clientId,
        redirect_uri: `http://127.0.0.1:${port}`,
        response_type: "code",
        scope: SCOPES,
        access_type: "offline",
        prompt: "consent select_account",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
      });
      void shell.openExternal(`https://accounts.google.com/o/oauth2/v2/auth?${p}`);
    });
  });
  const tok = await tokenRequest({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirect });
  if (!tok.refresh_token) throw new Error("구글이 로그인 유지 정보를 주지 않았습니다. 다시 시도해 주세요.");
  // 구글 로그인 화면에서 드라이브 권한은 따로 체크하는 칸이라, 빠지면 동기화가 안 된다
  if (!String(tok.scope ?? "").includes("drive.appdata")) throw new Error(NEED_DRIVE);
  const email = tok.id_token ? JSON.parse(Buffer.from(tok.id_token.split(".")[1], "base64url").toString()).email ?? "" : "";
  writeAuth({ refreshToken: tok.refresh_token, email });
  access = { token: tok.access_token, until: Date.now() + (tok.expires_in - 60) * 1000, scope: String(tok.scope ?? "") };
  setStatus({ signedIn: true, email, error: "", mobile: "" });
  const st = await syncNow(); // 처음 로그인: 클라우드 것을 받고 이 Mac 것을 합쳐 올린다
  if (st.error) throw new Error(st.error);
  return st;
}

export function signOut(keepError = false) {
  writeAuth(null);
  access = null;
  setStatus({ signedIn: false, email: "", lastSync: null, ...(keepError ? {} : { error: "" }) });
  return syncStatus();
}

async function tokenRequest(params) {
  const c = client();
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, ...params }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (j.error === "invalid_grant") {
      signOut(true);
      throw new Error("구글 로그인이 만료됐습니다. 설정에서 다시 로그인해 주세요.");
    }
    throw new Error(`구글 로그인 확인 실패(${res.status}${j.error ? ` ${j.error}` : ""})`);
  }
  return j;
}

const NEED_DRIVE = "구글 로그인 화면에서 'Google Drive … 구성 데이터' 칸(또는 '모두 선택')이 체크되지 않아 동기화할 수 없어요. 다시 [Google로 로그인]을 누르고 그 칸을 체크한 뒤 [계속]을 눌러 주세요.";
let access = null;
async function token() {
  if (access && access.until > Date.now()) return access.token;
  const a = readAuth();
  if (!a) throw new Error("구글에 로그인되어 있지 않습니다.");
  const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: a.refreshToken });
  access = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000, scope: String(t.scope ?? "") };
  return access.token;
}

// ── 구글 드라이브(앱 전용 숨은 폴더)
const DRIVE = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";

async function drive(url, init = {}) {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${await token()}`, ...(init.headers ?? {}) } });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    if (res.status === 403 && /accessNotConfigured|has not been used|disabled/i.test(t)) throw new Error("구글 드라이브 기능이 아직 켜지지 않았습니다(개발자 설정). 잠시 뒤 다시 시도해 주세요.");
    if (res.status === 403 && /storageQuotaExceeded/i.test(t)) throw new Error("구글 드라이브 저장 공간이 부족합니다.");
    if (res.status === 403 && /insufficient/i.test(t)) {
      signOut(true);
      throw new Error(NEED_DRIVE);
    }
    throw new Error(`구글 드라이브 요청 실패(${res.status}): ${t.slice(0, 200)}`);
  }
  return res;
}

async function listFiles(q, space = "appDataFolder") {
  const out = [];
  let pageToken = "";
  do {
    const p = new URLSearchParams({ spaces: space, fields: "nextPageToken,files(id,name,size,modifiedTime,appProperties)", pageSize: "200", ...(q ? { q } : {}), ...(pageToken ? { pageToken } : {}) });
    const j = await (await drive(`${DRIVE}?${p}`)).json();
    out.push(...(j.files ?? []));
    pageToken = j.nextPageToken ?? "";
  } while (pageToken);
  return out;
}
const findFile = async (name) => (await listFiles(`name='${name.replace(/'/g, "\\'")}'`))[0] ?? null;

/** 작은 파일 올리기(만들기/바꾸기) */
async function putSmall(name, body, mime, appProperties, existingId, parent = "appDataFolder") {
  const boundary = `aether${crypto.randomBytes(8).toString("hex")}`;
  const meta = existingId ? { appProperties } : { name, parents: [parent], appProperties };
  const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`;
  const data = Buffer.concat([Buffer.from(head), Buffer.isBuffer(body) ? body : Buffer.from(body), Buffer.from(`\r\n--${boundary}--`)]);
  await drive(`${UPLOAD}${existingId ? `/${existingId}` : ""}?uploadType=multipart`, {
    method: existingId ? "PATCH" : "POST",
    headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
    body: data,
  });
}

/** 큰 파일 올리기(이어 올리기 방식, 파일을 조금씩 읽어 보냄) */
async function putLarge(name, file, appProperties, existingId, onProgress, mime = "application/zip", parent = "appDataFolder") {
  const size = fs.statSync(file).size;
  const meta = existingId ? { appProperties } : { name, parents: [parent], appProperties };
  const start = await drive(`${UPLOAD}${existingId ? `/${existingId}` : ""}?uploadType=resumable`, {
    method: existingId ? "PATCH" : "POST",
    headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": mime, "X-Upload-Content-Length": String(size) },
    body: JSON.stringify(meta),
  });
  const session = start.headers.get("location");
  if (!session) throw new Error("구글 드라이브가 올리기 주소를 주지 않았습니다.");
  const CHUNK = 32 * 1024 * 1024; // 256KB 의 배수
  const fd = fs.openSync(file, "r");
  try {
    for (let at = 0; at < size; at += CHUNK) {
      const len = Math.min(CHUNK, size - at);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, at);
      const res = await fetch(session, { method: "PUT", headers: { "Content-Length": String(len), "Content-Range": `bytes ${at}-${at + len - 1}/${size}` }, body: buf });
      if (!(res.ok || res.status === 308)) throw new Error(`올리기가 중간에 실패했습니다(${res.status}). 다시 시도해 주세요.`);
      onProgress?.(Math.round(((at + len) / size) * 100));
    }
  } finally {
    fs.closeSync(fd);
  }
}

async function download(id, outFile) {
  const res = await drive(`${DRIVE}/${id}?alt=media`);
  if (!outFile) return Buffer.from(await res.arrayBuffer());
  const tmp = `${outFile}.part`;
  await new Promise((resolve, reject) => {
    const w = fs.createWriteStream(tmp);
    Readable.fromWeb(res.body).pipe(w).on("finish", resolve).on("error", reject);
  });
  fs.renameSync(tmp, outFile);
  return null;
}

// ── 자동 동기화 대상(작업 폴더 기준). 영상 프로젝트·캐시(목소리 목록 등)는 빼고 작은 파일만
const SYNC_FILES = ["settings.json", "prompts.json", "templates-index.json", "usage.jsonl", "google-tts-usage.json"];
const SYNC_DIRS = ["templates", "references", "research"];
const MAX_FILE = 5 * 1024 * 1024;

function localFiles() {
  const out = {};
  const add = (rel) => {
    const f = path.join(ctx.workspace, rel);
    const st = fs.statSync(f);
    if (st.size <= MAX_FILE) out[rel] = { mtime: st.mtimeMs, data: fs.readFileSync(f) };
  };
  for (const rel of SYNC_FILES) if (fs.existsSync(path.join(ctx.workspace, rel))) add(rel);
  for (const d of SYNC_DIRS) {
    const base = path.join(ctx.workspace, d);
    if (!fs.existsSync(base)) continue;
    for (const f of fs.readdirSync(base, { recursive: true })) {
      const rel = path.join(d, String(f));
      if (/(^|\/)\.DS_Store$/.test(rel)) continue;
      if (fs.statSync(path.join(ctx.workspace, rel)).isFile()) add(rel);
    }
  }
  return out;
}

/** 사용 기록은 두 기기 것을 합친다(줄 단위, 시간순, 중복 없이) */
function mergeUsage(a, b) {
  const lines = [...new Set([...a.toString("utf8").split("\n"), ...b.toString("utf8").split("\n")].map((l) => l.trim()).filter(Boolean))];
  const at = (l) => {
    try {
      return JSON.parse(l).at ?? "";
    } catch {
      return "";
    }
  };
  return Buffer.from(lines.sort((x, y) => at(x).localeCompare(at(y))).join("\n") + "\n");
}

/** 키를 바꾸거나 지울 때 시각을 적어 두어, 두 기기 중 나중에 바꾼 쪽을 고른다 */
export function noteKeyChange(name) {
  const m = readMeta();
  m.keyTimes = { ...(m.keyTimes ?? {}), [name]: Date.now() };
  writeMeta(m);
  schedule();
}

let running = null;
export async function syncNow() {
  if (!readAuth()) return syncStatus();
  if (running) return running;
  running = (async () => {
    setStatus({ syncing: true, error: "" });
    try {
      const remoteFile = await findFile(STATE_NAME);
      const remote = remoteFile ? JSON.parse((await download(remoteFile.id)).toString("utf8")) : { keys: {}, files: {} };
      const meta = readMeta();
      let changedLocal = false;

      // 키: 이름마다 나중에 바꾼 쪽(지운 것도 기록)
      const localKeys = readAll();
      const keys = {};
      const mergedKeys = { ...localKeys };
      for (const name of new Set([...Object.keys(localKeys), ...Object.keys(remote.keys ?? {}), ...Object.keys(meta.keyTimes ?? {})])) {
        if (!KEY_NAMES.has(name)) continue;
        const r = remote.keys?.[name]; // { v: 값 또는 null(지움), at }
        const lAt = meta.keyTimes?.[name] ?? 0;
        const l = { v: localKeys[name] ?? null, at: lAt };
        const win = r && r.at > l.at ? r : l.v !== null || lAt ? l : r;
        if (!win) continue;
        keys[name] = { v: win.v ?? null, at: win.at ?? 0 };
        if (win === r) {
          if (r.v) mergedKeys[name] = r.v;
          else delete mergedKeys[name];
          meta.keyTimes = { ...(meta.keyTimes ?? {}), [name]: r.at };
        }
      }
      if (JSON.stringify(mergedKeys) !== JSON.stringify(localKeys)) {
        writeAll(mergedKeys);
        changedLocal = true;
      }

      // 파일: 사용 기록은 합치고, 나머지는 나중에 고친 쪽
      const local = localFiles();
      const files = {};
      for (const rel of new Set([...Object.keys(local), ...Object.keys(remote.files ?? {})])) {
        const l = local[rel];
        const r = remote.files?.[rel];
        const rData = r ? Buffer.from(r.b64, "base64") : null;
        let data, mtime;
        if (l && rData && rel === "usage.jsonl") {
          data = mergeUsage(l.data, rData);
          mtime = Math.max(l.mtime, r.mtime);
        } else if (l && (!r || l.mtime >= r.mtime || l.data.equals(rData))) {
          data = l.data;
          mtime = l.mtime;
        } else {
          data = rData;
          mtime = r.mtime;
        }
        if (!l || !l.data.equals(data)) {
          const f = path.join(ctx.workspace, rel);
          fs.mkdirSync(path.dirname(f), { recursive: true });
          fs.writeFileSync(f, data);
          fs.utimesSync(f, new Date(), new Date(mtime));
          changedLocal = true;
        }
        files[rel] = { mtime, b64: data.toString("base64") };
      }

      const next = { version: 1, updatedAt: new Date().toISOString(), device: os.hostname(), keys, files };
      const body = JSON.stringify(next);
      const prev = remote.keys || remote.files ? JSON.stringify({ ...remote, updatedAt: next.updatedAt, device: next.device }) : "";
      if (body !== prev) await putSmall(STATE_NAME, body, "application/json", { kind: "state" }, remoteFile?.id);
      writeMeta({ ...readMeta(), keyTimes: meta.keyTimes, lastSync: Date.now() });
      await pullMobileRequests(); // 8-4: 휴대폰이 보낸 새 프로젝트·촬영본 먼저 받기
      await publishMobile(); // 8-2: 휴대폰 앱이 볼 요약·완성 영상(실패해도 동기화는 성공으로)
      setStatus({ syncing: false, lastSync: Date.now(), error: "" });
      if (changedLocal) ctx.notify({ ...status, changed: true });
    } catch (e) {
      setStatus({ syncing: false, error: e.message });
    } finally {
      running = null;
    }
    return syncStatus();
  })();
  return running;
}

let timer = null;
/** 바뀐 뒤 잠시 모아서 한 번에 올린다 */
export function schedule(ms = 4000) {
  if (!readAuth()) return;
  clearTimeout(timer);
  timer = setTimeout(() => void syncNow(), ms);
}

// ── 8-2 휴대폰 앱(AetherCut 모바일)용: 내 드라이브 "AetherCut 휴대폰용" 폴더에 프로젝트 요약(mobile-index.json) + 완성 영상
// 휴대폰은 같은 구글 클라우드 프로젝트의 다른 로그인(기기 코드 방식, drive.file)으로 이 폴더를 읽는다.
// 영상은 다시 렌더해서 바뀐 것만 다시 올린다. 폴더는 사용자 드라이브에 보인다(휴대폰 드라이브 앱으로도 열 수 있음).
const MOBILE_INDEX = "mobile-index.json";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const mobileVideoName = (folder) => `${folder}.mp4`;
let publishing = false;
async function mobileFolder() {
  const q = `name='${MOBILE_FOLDER}' and mimeType='${FOLDER_MIME}' and trashed=false`;
  const have = (await listFiles(q, "drive"))[0];
  if (have) return have.id;
  const res = await drive(`${DRIVE}?fields=id`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: MOBILE_FOLDER, mimeType: FOLDER_MIME }) });
  return (await res.json()).id;
}
async function publishMobile() {
  if (publishing || !ctx?.mobileSummaries) return;
  await token();
  if (!access?.scope?.includes("drive.file")) {
    if (status.mobile !== "relogin") setStatus({ mobile: "relogin" }); // 휴대폰 앱이 생기기 전에 로그인한 경우: 한 번 다시 로그인
    return;
  }
  publishing = true;
  try {
    const parent = await mobileFolder();
    const summaries = ctx.mobileSummaries(); // [{ folder, ..., finalFile(절대 경로) | null, finalAt }]
    const remote = await listFiles(`'${parent}' in parents and trashed=false`, "drive");
    const byName = new Map(remote.map((f) => [f.name, f]));
    const projects = [];
    for (const { finalFile, ...sum } of summaries) {
      let video = null;
      if (finalFile && fs.existsSync(finalFile)) {
        const name = mobileVideoName(sum.folder);
        const have = byName.get(name);
        const at = String(sum.finalAt);
        let id = have?.id;
        if (!have || have.appProperties?.finalAt !== at) {
          await putLarge(name, finalFile, { kind: "mobile-video", finalAt: at }, have?.id, undefined, "video/mp4", parent);
          id = (await listFiles(`'${parent}' in parents and name='${name.replace(/'/g, "\\'")}' and trashed=false`, "drive"))[0]?.id;
        }
        video = id ? { id, size: fs.statSync(finalFile).size } : null;
      }
      projects.push({ ...sum, video });
    }
    // 이 Mac에서 지운 프로젝트의 영상은 폴더에서도 지운다
    const keep = new Set(summaries.map((x) => mobileVideoName(x.folder)));
    for (const f of remote) if (f.appProperties?.kind === "mobile-video" && !keep.has(f.name)) await drive(`${DRIVE}/${f.id}`, { method: "DELETE" }).catch(() => {}); // 휴대폰이 보낸 촬영본은 건드리지 않음
    const body = JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), device: os.hostname(), projects });
    const idx = byName.get(MOBILE_INDEX);
    const prev = idx ? (await download(idx.id)).toString("utf8") : "";
    const same = prev && JSON.stringify({ ...JSON.parse(prev), updatedAt: "" }) === JSON.stringify({ ...JSON.parse(body), updatedAt: "" });
    if (!same) await putSmall(MOBILE_INDEX, body, "application/json", { kind: "mobile-index" }, idx?.id, parent);
    if (status.mobile) setStatus({ mobile: "" });
  } catch (e) {
    setStatus({ mobile: `휴대폰용 폴더 올리기 실패: ${e.message}` });
  } finally {
    publishing = false;
  }
}

// ── 8-4 휴대폰 → Mac: 새 프로젝트 · 촬영본 받기
// 휴대폰이 같은 폴더에 촬영본(kind=mobile-footage)을 먼저 올리고, 다 올린 뒤 요청서(kind=mobile-request, JSON)를 둔다.
// Mac은 요청서만 보고 → 촬영본을 받아 → 프로젝트를 만들거나 찾아 "내 영상"에 넣고(무료) → 드라이브에서 지운다.
let pulling = false;
async function pullMobileRequests() {
  if (pulling || !ctx?.applyMobileRequest || !readAuth()) return 0;
  await token();
  if (!access?.scope?.includes("drive.file")) return 0;
  pulling = true;
  let done = 0;
  try {
    const parent = await mobileFolder();
    const all = await listFiles(`'${parent}' in parents and trashed=false`, "drive");
    const reqs = all.filter((f) => f.appProperties?.kind === "mobile-request");
    const meta = readMeta();
    const finished = new Set(meta.mobileDone ?? []);
    const notes = [];
    let lastFolder = "";
    for (const f of reqs) {
      const req = JSON.parse((await download(f.id)).toString("utf8"));
      const remove = async () => {
        for (const v of req.files ?? []) await drive(`${DRIVE}/${v.id}`, { method: "DELETE" }).catch(() => {});
        await drive(`${DRIVE}/${f.id}`, { method: "DELETE" }).catch(() => {});
      };
      if (finished.has(req.id)) {
        await remove();
        continue;
      }
      const inbox = path.join(ctx.workspace, "inbox", String(req.id).replace(/[^\w-]/g, ""));
      fs.mkdirSync(inbox, { recursive: true });
      const paths = [];
      for (const [i, v] of (req.files ?? []).entries()) {
        const safe = `${String(i + 1).padStart(2, "0")}_${path.basename(String(v.name || "video.mp4")).replace(/[/\\:]/g, "_")}`;
        const out = path.join(inbox, safe);
        if (!fs.existsSync(out)) await download(v.id, out);
        paths.push(out);
      }
      const r = await ctx.applyMobileRequest(req, paths); // { folder, name } 또는 null(지금은 다른 작업 중 → 다음에)
      if (!r) break;
      fs.rmSync(inbox, { recursive: true, force: true });
      writeMeta({ ...readMeta(), mobileDone: [...(readMeta().mobileDone ?? []), req.id].slice(-200) });
      await remove();
      done++;
      lastFolder = r.folder;
      notes.push(`「${r.name}」${req.type === "new" ? " 새 프로젝트" : ""}${paths.length ? ` · 촬영본 ${paths.length}개` : ""}`);
    }
    // 휴대폰에서 올리다 멈춘 촬영본(요청서 없이 하루 넘게 남은 것) 정리
    for (const f of all) {
      if (f.appProperties?.kind !== "mobile-footage") continue;
      const old = Date.now() - new Date(f.modifiedTime).getTime() > 24 * 3600_000;
      const claimed = reqs.some((r) => r.appProperties?.req === f.appProperties?.req);
      if (old && !claimed) await drive(`${DRIVE}/${f.id}`, { method: "DELETE" }).catch(() => {});
    }
    if (done) {
      setStatus({ inbox: `📱 휴대폰에서 받았어요: ${notes.join(", ")}`, inboxFolder: lastFolder });
      ctx.notify({ ...status, changed: true });
    }
  } catch (e) {
    setStatus({ mobile: `휴대폰에서 보낸 것 받기 실패: ${e.message}` });
  } finally {
    pulling = false;
  }
  return done;
}
/** 앱이 켜져 있는 동안 1분마다 휴대폰이 보낸 것이 있는지 본다(받으면 휴대폰 목록도 바로 갱신) */
async function inboxTick() {
  const st = syncStatus();
  if (!st.signedIn || st.syncing) return;
  if ((await pullMobileRequests()) > 0) await publishMobile();
}

// ── 프로젝트 올리기·받기(영상 포함, 다시 만들 수 있는 손질본·임시 파일은 뺌)
const projectFileName = (folder) => `${PROJECT_PREFIX}${Buffer.from(folder).toString("base64url")}.zip`;
const folderOf = (fileName) => {
  const m = /^project-([A-Za-z0-9_-]+)\.zip$/.exec(fileName);
  return m ? Buffer.from(m[1], "base64url").toString("utf8") : null;
};
/** 드라이브 추가 정보는 이름+값이 124바이트까지라 한글은 잘라 둔다 */
const fit = (s, bytes = 100) => {
  let out = "";
  for (const ch of String(s)) {
    if (Buffer.byteLength(out + ch) > bytes) break;
    out += ch;
  }
  return out;
};

export async function cloudProjects() {
  if (!readAuth()) return [];
  const list = await listFiles(`name contains '${PROJECT_PREFIX}'`);
  return list
    .filter((f) => folderOf(f.name))
    .map((f) => ({ id: f.id, folder: folderOf(f.name), name: f.appProperties?.name ?? folderOf(f.name), size: Number(f.size ?? 0), updatedAt: f.appProperties?.updatedAt ?? f.modifiedTime, device: f.appProperties?.device ?? "" }))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

export async function uploadProject(folder, onProgress) {
  const dir = path.join(ctx.workspace, "projects", folder);
  if (!fs.existsSync(dir)) throw new Error("프로젝트 폴더를 찾지 못했습니다.");
  const tmp = path.join(os.tmpdir(), `aethercut-${Date.now()}.zip`);
  try {
    onProgress?.("압축하는 중…");
    await run("/usr/bin/zip", ["-r", "-q", "-y", tmp, folder, "-x", `${folder}/assets/broll-1080/*`, `${folder}/assets/ai3d/frames/*`, "*.DS_Store", "*.part", "*.part.mp4"], {
      cwd: path.join(ctx.workspace, "projects"),
      maxBuffer: 1 << 20,
    });
    let name = folder;
    try {
      name = JSON.parse(fs.readFileSync(path.join(dir, "project.json"), "utf8")).name ?? folder;
    } catch {}
    const existing = await findFile(projectFileName(folder));
    const props = { name: fit(name, 110), updatedAt: new Date().toISOString(), device: fit(os.hostname(), 100) };
    await putLarge(projectFileName(folder), tmp, props, existing?.id, (p) => onProgress?.(`올리는 중… ${p}%`));
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  schedule(500); // 사용 기록 등도 함께
  return cloudProjects();
}

export async function downloadProject(id, onProgress) {
  const files = await cloudProjects();
  const f = files.find((x) => x.id === id);
  if (!f) throw new Error("클라우드에서 그 프로젝트를 찾지 못했습니다.");
  const projects = path.join(ctx.workspace, "projects");
  fs.mkdirSync(projects, { recursive: true });
  const tmp = path.join(os.tmpdir(), `aethercut-${Date.now()}.zip`);
  try {
    onProgress?.("받는 중…");
    await download(id, tmp);
    const dest = path.join(projects, f.folder);
    if (fs.existsSync(dest)) await shell.trashItem(dest); // 이 Mac의 예전 것은 휴지통으로(되살릴 수 있게)
    onProgress?.("푸는 중…");
    await run("/usr/bin/ditto", ["-x", "-k", tmp, projects]);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return f.folder;
}

export async function deleteCloudProject(id) {
  await drive(`${DRIVE}/${id}`, { method: "DELETE" });
  return cloudProjects();
}

export function initSync(opts) {
  ctx = opts;
  const a = readAuth();
  status = { ...status, signedIn: Boolean(a), email: a?.email ?? "", lastSync: readMeta().lastSync ?? null };
  if (a) setTimeout(() => void syncNow(), 3000); // 앱을 켜면 클라우드 것을 먼저 받는다
  setInterval(() => void inboxTick().catch(() => {}), 60_000);
}
export const clearInbox = () => setStatus({ inbox: "", inboxFolder: "" });
