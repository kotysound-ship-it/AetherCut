import path from "node:path";
import { createProject, findProject } from "./project.js";
import { renderTestVideo } from "./render.js";

const [command, ...rest] = process.argv.slice(2);
const arg = rest.join(" ").trim();

async function main() {
  switch (command) {
    case "new": {
      if (!arg) throw new Error('소재 이름을 함께 적어 주세요. 예: npm run new -- "육아템 추천"');
      const { dir, created } = createProject(arg);
      console.log(created ? "✅ 새 프로젝트를 만들었습니다." : "ℹ️ 같은 이름의 오늘 프로젝트가 이미 있어 그대로 둡니다.");
      console.log(`   위치: ${dir}`);
      return;
    }
    case "test-render": {
      if (!arg) throw new Error('프로젝트 이름을 함께 적어 주세요. 예: npm run test-render -- "육아템 추천"');
      const dir = findProject(arg);
      const out = await renderTestVideo(dir);
      console.log("✅ 테스트 영상을 만들었습니다.");
      console.log(`   위치: ${out}`);
      console.log(`   폴더: ${path.dirname(out)}`);
      return;
    }
    default:
      console.log("사용할 수 있는 명령: new, test-render");
      process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  console.error("❌ 오류가 났습니다. 아래 메시지를 그대로 복사해 Claude에게 보내 주세요.");
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
