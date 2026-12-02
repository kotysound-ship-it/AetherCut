import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureBrowser } from "@remotion/renderer";

// 렌더용 브라우저(Chrome Headless Shell)를 영문으로만 된 경로에 두고 쓴다.
// 이유: Finder로 만든 한글 폴더 이름은 글자 저장 방식(NFD)이 달라서,
// 그 안에서는 브라우저가 자기 부품 파일(icudtl.dat)을 찾지 못하고 꺼진다.
// 앱 데이터 위치(§8)와 같은 곳이라 나중에 앱에서도 그대로 쓸 수 있다.
const BROWSER_HOME = path.join(
  os.homedir(),
  "Library",
  "Application Support",
  "AetherCut",
  "browser",
);

export async function getBrowserExecutable(): Promise<string> {
  const status = await ensureBrowser(); // 없으면 내려받는다(처음 한 번)
  if (!("path" in status)) {
    throw new Error("렌더용 브라우저를 내려받지 못했습니다. 인터넷 연결을 확인한 뒤 다시 실행해 주세요.");
  }
  const exe = status.path;
  const srcDir = path.dirname(exe);
  const version = path.basename(path.dirname(path.dirname(srcDir))); // 예: 158.0.8127.2-remotion-v3
  const destDir = path.join(BROWSER_HOME, version, path.basename(srcDir));
  const destExe = path.join(destDir, path.basename(exe));

  if (!fs.existsSync(destExe)) {
    console.log("   렌더용 브라우저를 앱 데이터 폴더로 옮기는 중… (처음 한 번)");
    fs.mkdirSync(path.dirname(destDir), { recursive: true });
    // ditto: 실행 권한·링크를 그대로 보존하는 macOS 복사 도구
    execFileSync("ditto", [srcDir, destDir]);
  }
  return destExe;
}
