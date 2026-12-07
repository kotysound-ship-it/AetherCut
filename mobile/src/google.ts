// 구글 로그인(기기 코드 방식) + 내 드라이브 "AetherCut 휴대폰용" 폴더 읽기(drive.file: AetherCut이 만든 파일만 보임).
// 기기 코드 로그인은 앱 전용 숨은 폴더(drive.appdata)를 못 받아서, Mac 앱(app/electron/sync.mjs publishMobile)이 이 폴더에 올린다.
import Constants from "expo-constants";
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

async function drive(url: string) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${await token()}` } });
  if (!res.ok) throw new Error(`구글 드라이브 요청 실패(${res.status})`);
  return res;
}

async function list(q: string): Promise<{ id: string; name: string; modifiedTime: string }[]> {
  const p = new URLSearchParams({ q: `${q} and trashed=false`, fields: "files(id,name,modifiedTime)", pageSize: "100" });
  return (await (await drive(`${DRIVE}?${p}`)).json()).files ?? [];
}
/** Mac이 올린 폴더 안의 파일 찾기. 폴더가 아직 없으면 null */
export async function findFile(name: string): Promise<{ id: string; modifiedTime: string } | null> {
  const folder = (await list(`name='${FOLDER}' and mimeType='application/vnd.google-apps.folder'`))[0];
  if (!folder) return null;
  return (await list(`'${folder.id}' in parents and name='${name}'`))[0] ?? null;
}
export async function readJson<T>(id: string): Promise<T> {
  return (await (await drive(`${DRIVE}/${id}?alt=media`)).json()) as T;
}
export const mediaUrl = (id: string) => `${DRIVE}/${id}?alt=media`;
