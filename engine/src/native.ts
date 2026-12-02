import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// Mac 내장 기능(음성 인식·글자 인식)을 쓰는 작은 Swift 도우미들.
// 처음 쓸 때 native/<이름>.swift 를 build/aethercut-<이름> 으로 한 번 만들어 둔다(앱에서는 미리 만들어 넣는다).
const run = promisify(execFile);
const ENGINE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function nativeTool(name: "stt" | "ocr", label: string): Promise<string> {
  const source = path.join(ENGINE_DIR, "native", `${name}.swift`);
  const binary = path.join(ENGINE_DIR, "build", `aethercut-${name}`);
  if (fs.existsSync(binary) && fs.statSync(binary).mtimeMs >= fs.statSync(source).mtimeMs) return binary;
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  console.log(`   (처음 한 번) ${label} 도우미를 준비하는 중… (30초~1분)`);
  try {
    await run("swiftc", ["-parse-as-library", "-O", source, "-o", binary], { maxBuffer: 16 * 1024 * 1024 });
  } catch (e) {
    const msg = String((e as { stderr?: string }).stderr ?? e);
    if (/command not found|ENOENT/.test(msg)) {
      throw new Error(`${label} 도우미를 만들 도구(Xcode Command Line Tools)가 없습니다. 터미널에 xcode-select --install 을 붙여넣어 설치한 뒤 다시 해 주세요.`);
    }
    throw new Error(`${label} 도우미를 만들지 못했습니다: ${msg.slice(0, 400)}`);
  }
  return binary;
}
