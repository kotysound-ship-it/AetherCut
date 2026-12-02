import path from "node:path";
import { collectBroll } from "./broll.js";
import { createProject, findProject } from "./project.js";
import { renderTestVideo } from "./render.js";
import { generateScript, measure, pickVersion } from "./script.js";
import { generateStoryboard } from "./storyboard.js";

const argv = process.argv.slice(2);
const autoYes = argv.includes("--yes");
const [command, ...rest] = argv.filter((a) => a !== "--yes");

async function main() {
  switch (command) {
    case "new": {
      const name = rest.join(" ").trim();
      if (!name) throw new Error('소재 이름을 함께 적어 주세요. 예: npm run new -- "육아템 추천"');
      const { dir, created } = createProject(name);
      console.log(
        created
          ? "✅ 새 프로젝트를 만들었습니다."
          : "ℹ️ 같은 이름의 오늘 프로젝트가 이미 있어 그대로 둡니다.",
      );
      console.log(`   위치: ${dir}`);
      return;
    }
    case "test-render": {
      const name = rest.join(" ").trim();
      if (!name) {
        throw new Error('프로젝트 이름을 함께 적어 주세요. 예: npm run test-render -- "육아템 추천"');
      }
      const out = await renderTestVideo(findProject(name));
      console.log("✅ 테스트 영상을 만들었습니다.");
      console.log(`   위치: ${out}`);
      console.log(`   폴더: ${path.dirname(out)}`);
      return;
    }
    case "script": {
      // npm run script -- "프로젝트 이름" "추가 요청(선택)"
      const [name, request = ""] = rest;
      if (!name) {
        throw new Error('프로젝트 이름을 함께 적어 주세요. 예: npm run script -- "육아템 추천"');
      }
      const dir = findProject(name);
      const result = await generateScript(dir, request.trim(), autoYes);
      if (!result) return;
      console.log("\n✅ 스크립트 3개 버전을 만들었습니다.\n");
      result.versions.forEach((v, i) => {
        const { seconds } = measure(v.lines);
        console.log(`[${i + 1}번] ${v.label} · 약 ${seconds}초`);
        console.log(`   첫 문장: "${v.lines[0]?.text ?? ""}"`);
      });
      console.log(`\n   전체 보기: ${path.join(dir, "02_script.md")}`);
      console.log(`   고르기:   npm run pick -- "${name}" 번호`);
      return;
    }
    case "pick": {
      const [name, num] = rest;
      if (!name || !num) throw new Error('예: npm run pick -- "육아템 추천" 2');
      const v = pickVersion(findProject(name), Number(num));
      console.log(`✅ ${num}번 "${v.label}" 버전으로 정했습니다. 다음은 ③ 스토리보드 단계입니다.`);
      return;
    }
    case "storyboard": {
      // npm run storyboard -- "프로젝트 이름" "추가 요청(선택)"
      const [name, request = ""] = rest;
      if (!name) throw new Error('예: npm run storyboard -- "육아템 추천"');
      const dir = findProject(name);
      const board = await generateStoryboard(dir, request.trim(), autoYes);
      if (!board) return;
      const avg = board.totalSeconds / board.cuts.length;
      console.log(
        `\n✅ 스토리보드를 만들었습니다. 컷 ${board.cuts.length}개 · 약 ${board.totalSeconds.toFixed(1)}초 · 평균 컷 ${avg.toFixed(1)}초`,
      );
      console.log(`   전체 보기: ${path.join(dir, "03_storyboard.md")}`);
      return;
    }
    case "broll": {
      // npm run broll -- "프로젝트 이름"          → 빠진 컷만 받기
      // npm run broll -- "프로젝트 이름" 3 7      → 3번·7번 컷을 다른 영상으로 다시 받기
      const [name, ...nums] = rest;
      if (!name) throw new Error('예: npm run broll -- "육아템 추천"');
      const dir = findProject(name);
      console.log("🎞  무료 스톡 영상을 모으는 중… (무료, 비용 없음)");
      const { picks, missing, total, provider } = await collectBroll(
        dir,
        nums.map(Number).filter(Boolean),
      );
      const low = picks.filter((p) => p.lowRes).map((p) => p.cut);
      console.log(`\n✅ B-roll 영상 ${picks.length}/${total}개를 모았습니다. (출처: ${provider})`);
      if (low.length) {
        console.log(`   ⚠️ 화질이 낮을 수 있는 컷: ${low.join(", ")} — 바꾸려면 npm run broll -- "${name}" ${low.join(" ")}`);
      }
      if (missing.length) {
        console.log(`   ⚠️ 못 찾은 컷: ${missing.join(", ")} — 스토리보드 검색어를 바꾸거나 나중에 직접 넣을 수 있습니다.`);
      }
      console.log(`   폴더: ${path.join(dir, "assets", "broll")}`);
      console.log(`   출처 기록: ${path.join(dir, "credits.md")}`);
      return;
    }
    default:
      console.log("사용할 수 있는 명령: new, test-render, script, pick, storyboard, broll");
      process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  console.error("❌ 오류가 났습니다. 아래 메시지를 그대로 복사해 Claude에게 보내 주세요.");
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
