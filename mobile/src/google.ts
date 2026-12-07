// 구글 로그인(기기 코드 방식) + 내 드라이브 "AetherCut 휴대폰용" 폴더 읽기(drive.file: AetherCut이 만든 파일만 보임).
// 기기 코드 로그인은 앱 전용 숨은 폴더(drive.appdata)를 못 받아서, Mac 앱(app/electron/sync.mjs publishMobile)이 이 폴더에 올린다.
import Constants from "expo-constants";
import { File, UploadType } from "expo-file-system";
import * as SecureStore from "expo-secure-store";

const extra = (Constants.expoConfig?.extra ?? {}) as { googleDeviceClientId?: string; googleDeviceClientSecret?: string };
const CLIENT_ID = extra.googleDeviceClientId ?? "";
const CLIENT_SECRET = extra.googleDeviceClientSecret ?? "";
const SCOPES = "openid email https://www.googleapis.com/auth/drive.file";
const FOLDER = "AetherCut 휴대폰용";
const AUTH_KEY = "aethercut.google";
const DRIVE = "https://www.googleapis.com/drive/v3/files";

export const configured = () => Boolean(CLIENT_ID && CLIENT_SECRET);
export type Auth = { refresh: string; email: string };
export type DeviceCode = { deviceCode: string; userCode: string; url: string; interval: number; expiresAt: number };

const form = (o: Record<string, string>) =>
  Object.entries(o)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");

async function post(url: string, body: Record<string, string>) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: form(body) });
  return { ok: res.ok, j: (await res.json().catch(() => ({}))) as Record<string, any> };
}

export async function loadAuth(): Promise<Auth | null> {
  const s = await SecureStore.getItemAsync(AUTH_KEY);
  return s ? (JSON.parse(s) as Auth) : null;
}
export async function signOut() {
  access = null;
  await SecureStore.deleteItemAsync(AUTH_KEY);
}

/** 1) 휴대폰에 보여 줄 코드 받기 */
export async function startDeviceLogin(): Promise<DeviceCode> {
  const { ok, j } = await post("https://oauth2.googleapis.com/device/code", { client_id: CLIENT_ID, scope: SCOPES });
  if (!ok) throw new Error(`구글이 로그인 코드를 주지 않았어요(${j.error ?? "알 수 없음"}).`);
  return { deviceCode: j.device_code, userCode: j.user_code, url: j.verification_url ?? j.verification_uri, interval: j.interval ?? 5, expiresAt: Date.now() + (j.expires_in ?? 1800) * 1000 };
}

const emailOf = (idToken?: string) => {
  try {
    let part = (idToken ?? "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    while (part.length % 4) part += "=";
    return (JSON.parse(atob(part)).email as string) ?? ""; // 이메일은 영문이라 그대로 풀어도 됨
  } catch {
    return "";
  }
};

/** 2) 사용자가 구글 화면에서 코드를 넣고 허용할 때까지 기다리기. 취소하면 null */
export async function waitDeviceLogin(dc: DeviceCode, cancelled: () => boolean): Promise<Auth | null> {
  let wait = dc.interval;
  while (!cancelled()) {
    if (Date.now() > dc.expiresAt) throw new Error("코드 시간이 지났어요. 다시 시도해 주세요.");
    await new Promise((r) => setTimeout(r, wait * 1000));
    if (cancelled()) return null;
    const { ok, j } = await post("https://oauth2.googleapis.com/token", {
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      device_code: dc.deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    if (ok) {
      if (!String(j.scope ?? "").includes("drive.file")) throw new Error("구글 화면에서 Google Drive 칸을 체크해야 해요. 다시 시도해 주세요.");
      if (!j.refresh_token) throw new Error("구글이 로그인 유지 정보를 주지 않았어요. 다시 시도해 주세요.");
      const auth = { refresh: j.refresh_token as string, email: emailOf(j.id_token) };
      await SecureStore.setItemAsync(AUTH_KEY, JSON.stringify(auth));
      access = { token: j.access_token, until: Date.now() + (j.expires_in - 60) * 1000 };
      return auth;
    }
    if (j.error === "authorization_pending") continue;
    if (j.error === "slow_down") {
      wait += 5;
      continue;
    }
    if (j.error === "access_denied") throw new Error("구글 화면에서 허용하지 않았어요.");
    if (j.error === "expired_token") throw new Error("코드 시간이 지났어요. 다시 시도해 주세요.");
    throw new Error(`로그인 실패(${j.error ?? "알 수 없음"})`);
  }
  return null;
}

let access: { token: string; until: number } | null = null;
export async function token(): Promise<string> {
  if (access && Date.now() < access.until) return access.token;
  const a = await loadAuth();
  if (!a) throw new Error("로그인이 필요해요.");
  const { ok, j } = await post("https://oauth2.googleapis.com/token", { client_id: CLIENT_ID, client_secret: CLIENT_SECRET, refresh_token: a.refresh, grant_type: "refresh_token" });
  if (!ok) {
    if (j.error === "invalid_grant") {
      await signOut();
      throw new Error("구글 로그인이 풀렸어요. 다시 로그인해 주세요.");
    }
    throw new Error(`구글 연결 실패(${j.error ?? "알 수 없음"})`);
  }
  access = { token: j.access_token, until: Date.now() + (j.expires_in - 60) * 1000 };
  return access.token;
}

async function drive(url: string, init: RequestInit = {}) {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${await token()}`, ...((init.headers as Record<string, string>) ?? {}) } });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    if (/storageQuotaExceeded/i.test(t)) throw new Error("구글 드라이브 저장 공간이 부족해요.");
    throw new Error(`구글 드라이브 요청 실패(${res.status})`);
  }
  return res;
}

type DriveFile = { id: string; name: string; modifiedTime: string; appProperties?: Record<string, string> };
async function list(q: string): Promise<DriveFile[]> {
  const p = new URLSearchParams({ q: `${q} and trashed=false`, fields: "files(id,name,modifiedTime,appProperties)", pageSize: "200" });
  return (await (await drive(`${DRIVE}?${p}`)).json()).files ?? [];
}
const FOLDER_MIME = "application/vnd.google-apps.folder";
/** "AetherCut 휴대폰용" 폴더. create=true 면 없을 때 만든다(Mac이 아직 한 번도 안 올렸을 때) */
async function folderId(create = false): Promise<string | null> {
  const have = (await list(`name='${FOLDER}' and mimeType='${FOLDER_MIME}'`))[0];
  if (have || !create) return have?.id ?? null;
  const res = await drive(`${DRIVE}?fields=id`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: FOLDER, mimeType: FOLDER_MIME }) });
  return (await res.json()).id;
}
/** Mac이 올린 폴더 안의 파일 찾기. 폴더가 아직 없으면 null */
export async function findFile(name: string): Promise<{ id: string; modifiedTime: string } | null> {
  const folder = await folderId();
  if (!folder) return null;
  return (await list(`'${folder}' in parents and name='${name}'`))[0] ?? null;
}

// ── 8-4 휴대폰 → Mac: 새 프로젝트 · 촬영본 보내기
// 촬영본을 먼저 다 올리고(kind=mobile-footage), 마지막에 요청서(kind=mobile-request)를 둔다. Mac은 요청서가 생기면 처리하고 지운다.
export type PickedVideo = { uri: string; name: string; size: number; mime: string };
export type MobileRequest = { version: 1; id: string; type: "new" | "footage"; name: string; folder?: string; files: { id: string; name: string; size: number }[]; createdAt: string };
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";

async function uploadVideo(folder: string, req: string, v: PickedVideo, onBytes: (sent: number) => void, signal: AbortSignal) {
  const size = v.size || new File(v.uri).size || 0;
  const start = await drive(`${UPLOAD}?uploadType=resumable&fields=id`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": v.mime, ...(size ? { "X-Upload-Content-Length": String(size) } : {}) },
    body: JSON.stringify({ name: `촬영본-${req}-${v.name}`, parents: [folder], appProperties: { kind: "mobile-footage", req } }),
  });
  const session = start.headers.get("location");
  if (!session) throw new Error("구글 드라이브가 올리기 주소를 주지 않았어요.");
  const r = await new File(v.uri).upload(session, {
    httpMethod: "PUT",
    uploadType: UploadType.BINARY_CONTENT,
    headers: { "Content-Type": v.mime },
    onProgress: (p) => onBytes(p.bytesSent),
    sessionType: "foreground",
    signal,
  });
  if (r.status < 200 || r.status >= 300) throw new Error(`촬영본 올리기 실패(${r.status})`);
  return { id: JSON.parse(r.body).id as string, name: v.name, size };
}

/** 촬영본을 올리고 요청서를 둔다. onProgress(0~1, 안내 문구) */
export async function sendToMac(
  what: { type: "new"; name: string } | { type: "footage"; name: string; folder: string },
  videos: PickedVideo[],
  onProgress: (ratio: number, label: string) => void,
  signal: AbortSignal,
) {
  const folder = (await folderId(true))!;
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const total = videos.reduce((n, v) => n + (v.size || 0), 0) || 1;
  let before = 0;
  const files: MobileRequest["files"] = [];
  try {
    for (const [i, v] of videos.entries()) {
      onProgress(before / total, `촬영본 ${i + 1}/${videos.length} 올리는 중…`);
      files.push(await uploadVideo(folder, id, v, (sent) => onProgress(Math.min(1, (before + sent) / total), `촬영본 ${i + 1}/${videos.length} 올리는 중…`), signal));
      before += v.size || 0;
    }
    const req: MobileRequest = { version: 1, id, ...what, files, createdAt: new Date().toISOString() };
    const boundary = `aether${id}`;
    const meta = { name: `요청-${id}.json`, parents: [folder], appProperties: { kind: "mobile-request", req: id } };
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(req)}\r\n--${boundary}--`;
    await drive(`${UPLOAD}?uploadType=multipart&fields=id`, { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body });
    onProgress(1, "보냈어요");
  } catch (e) {
    for (const f of files) await drive(`${DRIVE}/${f.id}`, { method: "DELETE" }).catch(() => {}); // 중간에 멈추면 올린 것 정리
    throw e;
  }
}

/** 보냈지만 Mac이 아직 안 받은 요청들 */
export async function pendingRequests(): Promise<MobileRequest[]> {
  const folder = await folderId();
  if (!folder) return [];
  const reqs = await list(`'${folder}' in parents and appProperties has { key='kind' and value='mobile-request' }`);
  const out: MobileRequest[] = [];
  for (const f of reqs) out.push(await readJson<MobileRequest>(f.id).catch(() => null as unknown as MobileRequest));
  return out.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** 아직 Mac이 안 받은 요청 취소(촬영본도 지움) */
export async function cancelRequest(r: MobileRequest) {
  const folder = await folderId();
  if (!folder) return;
  for (const f of r.files) await drive(`${DRIVE}/${f.id}`, { method: "DELETE" }).catch(() => {});
  for (const f of await list(`'${folder}' in parents and name='요청-${r.id}.json'`)) await drive(`${DRIVE}/${f.id}`, { method: "DELETE" }).catch(() => {});
}
export async function readJson<T>(id: string): Promise<T> {
  return (await (await drive(`${DRIVE}/${id}?alt=media`)).json()) as T;
}
export const mediaUrl = (id: string) => `${DRIVE}/${id}?alt=media`;
