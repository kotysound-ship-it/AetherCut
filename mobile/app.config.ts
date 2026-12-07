// AetherCut 모바일(8단계) — Mac 앱의 짝꿍 앱. 구글 로그인 정보는 저장소에 올리지 않고 ../.env 에서 읽어 앱에 넣는다.
/// <reference types="node" />
import fs from "node:fs";
import path from "node:path";
import type { ExpoConfig } from "expo/config";

const env: Record<string, string> = {};
const envFile = path.join(__dirname, "..", ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const config: ExpoConfig = {
  name: "AetherCut",
  slug: "aethercut",
  version: "0.1.0",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "dark",
  backgroundColor: "#0b0f0d",
  ios: { supportsTablet: true, bundleIdentifier: "app.aethercut.mobile" },
  android: {
    package: "app.aethercut.mobile",
    adaptiveIcon: { backgroundColor: "#2ef0a0", foregroundImage: "./assets/android-icon-foreground.png", monochromeImage: "./assets/android-icon-monochrome.png" },
    predictiveBackGestureEnabled: false,
  },
  plugins: [
    "expo-secure-store",
    "expo-video",
    "expo-sharing",
    "expo-web-browser",
    ["expo-image-picker", { photosPermission: "Mac의 AetherCut으로 보낼 촬영본을 고르려면 사진 접근이 필요해요.", cameraPermission: false, microphonePermission: false }],
  ],
  extra: {
    // "TV 및 입력 제한 기기" 방식 구글 로그인(휴대폰에 코드를 보여 주고 구글 화면에서 입력) — Expo Go 에서도 됨
    googleDeviceClientId: env.GOOGLE_DEVICE_CLIENT_ID ?? "",
    googleDeviceClientSecret: env.GOOGLE_DEVICE_CLIENT_SECRET ?? "",
  },
};
export default config;
