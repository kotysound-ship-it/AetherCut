import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PRESETS } from "../remotion/Short.js";
import { assist, editLine, saveScriptLines } from "./assist.js";
import { analyzeLink } from "./rea-link.js";
import { animate, chosenModel } from "./anim.js";
import { removeOverlay } from "./bubble.js";
import { collectBroll } from "./broll.js";
import { WORKSPACE_DIR } from "./paths.js";
import { createProject, findProject } from "./project.js";
import { renderFinal, renderTestVideo } from "./render.js";
import { chooseCandidate, runResearch } from "./research.js";
import { analyzeReference } from "./rea.js";
import { STYLE_QUERY, musicQueries, composeMusic, installBgm, listenMusic, pickMusic, searchMusic } from "./music.js";
import { generateScript, measure, pickVersion } from "./script.js";
import { importScriptFile } from "./scriptfile.js";
import { generateStoryboard } from "./storyboard.js";
import { BUILTIN_IDS, describeTemplate, listTemplates, loadTemplate, parseTemplate, projectTemplate, saveTemplate, templateFile } from "./template.js";
import { makeTemplate } from "./template-make.js";
import { makeUploadPackage } from "./upload.js";
import { PLATFORMS, type Platform } from "./mix.js";
import { deleteClip, importFootage, placeFootage, readClips, removeFootage } from "./footage.js";
import { makeFromFootage } from "./footage-make.js";
import { listGoogleVoices, previewGoogleVoice } from "./tts-google.js";
import { listTypecastVoices } from "./tts-typecast.js";
import { listVoices, listen, narrate, previewVoice, setGoogleVoice, setProjectVoice, setTypecastVoice } from "./voice.js";

const argv = process.argv.slice(2);
const autoYes = argv.includes("--yes");
const noAi = argv.includes("--no-ai");
const noAudio = argv.includes("--no-audio");
const replan = argv.includes("--replan");
const mode3d = argv.includes("--3d");
const [command, ...rest] = argv.filter((a) => !["--yes", "--no-ai", "--no-audio", "--replan", "--3d"].includes(a));

async function main() {
  switch (command) {
    case "new": {
      const name = rest.join(" ").trim();
      if (!name) throw new Error('소재 이름을 함께 적어 주세요. 예: npm run new -- "육아템 추천"');
      const { dir, created } = createProject(name);
      if (created && mode3d) {
        // 3D 애니메이션 영상으로 만드는 프로젝트(스토리보드·소스 단계가 3D 장면 기준)
        const f = path.join(dir, "project.json");
        fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), anim3d: true }, null, 2) + "\n");
      }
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
    case "assist": {
      // npm run assist -- "프로젝트 이름" "지시"   (4-4 AI 도우미: 답 + 할 일 목록)
      const [name, ...words] = rest;
      const request = words.join(" ").trim();
      if (!name || !request) throw new Error('예: npm run assist -- "육아템 추천" "훅을 더 자극적으로 바꿔줘"');
      const r = await assist(findProject(name), request, autoYes);
      if (!r) return;
      console.log(`\n💬 ${r.reply}`);
      if (r.actions.length) {
        console.log("\n   제안하는 할 일:");
        r.actions.forEach((a, i) => console.log(`   ${i + 1}. ${a.kind}${a.kind === "edit_line" ? ` ${a.line}번 → "${a.text}"` : a.arg ? ` (${a.arg})` : ""} — ${a.why}`));
      }
      return;
    }
    case "line-edit": {
      // npm run line-edit -- "프로젝트 이름" 문장번호 "새 문장" ["강조 단어"]
      const [name, num, text, highlight = ""] = rest;
      if (!name || !num || !text) throw new Error('예: npm run line-edit -- "육아템 추천" 1 "이거 모르면 손해예요" "손해"');
      const r = editLine(findProject(name), Number(num), text, highlight);
      console.log(`✅ ${num}번 문장을 바꿨습니다.\n   전: ${r.before}\n   후: ${r.after}`);
      return;
    }
    case "script-file": {
      // 개선 #24: 내가 쓴 스크립트 파일 넣기. npm run script-file -- "프로젝트 이름" 파일경로 [as-is|ai]
      const [name, file, mode = "as-is"] = rest;
      if (!name || !file) throw new Error('예: npm run script-file -- "육아템 추천" ~/Desktop/내스크립트.txt as-is');
      if (mode !== "as-is" && mode !== "ai") throw new Error("방식은 as-is(그대로) 또는 ai(AI 정리) 중 하나입니다.");
      const r = await importScriptFile(findProject(name), file, mode, autoYes);
      if (!r) return;
      const { chars, seconds } = measure(r.version.lines);
      console.log(`✅ ${path.basename(file)} 을(를) ${r.n}안 「${r.version.label}」으로 넣고 이 버전으로 골랐습니다.`);
      console.log(`   ${r.version.lines.length}문장 · ${chars}자 · 약 ${seconds}초`);
      const long = r.version.lines.filter((l) => l.text.replace(/\s/g, "").length > 28).length;
      if (long) console.log(`   ⚠️ 28자가 넘는 문장 ${long}개 — 자막이 길어요. 아래 편집 칸에서 나눠 주세요.`);
      if (r.hasBoard) console.log("   ⚠️ 이미 만든 스토리보드는 예전 스크립트 기준입니다. 스토리보드 단계에서 [다시 만들기]를 눌러 주세요.");
      return;
    }
    case "script-save": {
      // 앱 전용: 스크립트 한 버전의 문장들을 직접 고쳐 저장(무료). 문장들은 JSON 으로 받는다.
      const [name, ver, json] = rest;
      if (!name || !ver || !json) throw new Error("프로젝트·버전·문장(JSON)이 필요합니다.");
      const r = saveScriptLines(findProject(name), Number(ver), JSON.parse(json));
      console.log(`✅ ${ver}안 스크립트를 저장했습니다(${r.count}문장). ${r.boardNote}`.trim());
      if (r.boardNote.includes("다시 만들어야")) console.log("   ⚠️ 스토리보드 단계에서 [다시 만들기]를 눌러 주세요.");
      return;
    }
    case "sound": {
      // 개선 #1: 프로젝트마다 넣을 소리를 따로 켜고 끈다. 예: sound "육아템 추천" bgm off
      const [name, kind, onoff] = rest;
      if (name && kind === "bgm-start") {
        // 개선 #23: 곡 시작 위치(초) 또는 auto. 예: sound "아라 vlog" bgm-start 12.4
        const file = path.join(findProject(name), "project.json");
        const meta = JSON.parse(fs.readFileSync(file, "utf8"));
        const v = Number(onoff);
        if (onoff !== "auto" && !(Number.isFinite(v) && v >= 0 && v < 3600)) throw new Error("예: sound 프로젝트 bgm-start 12.4|auto");
        const sound = { ...(meta.sound ?? {}) };
        if (onoff === "auto") delete sound.bgmStart;
        else sound.bgmStart = Math.round(v * 100) / 100;
        meta.sound = sound;
        fs.writeFileSync(file, JSON.stringify(meta, null, 2) + "\n");
        console.log(onoff === "auto" ? "✅ 배경음악 시작 위치를 자동(박자 맞춤)으로 정했습니다." : `✅ 배경음악을 곡의 ${sound.bgmStart}초부터 씁니다.`);
        return;
      }
      if (name && kind === "platform") {
        // 개선 #22: 올릴 곳(최종 소리 크기 기준). 예: sound "아라 vlog" platform reels
        if (!["youtube", "reels", "tiktok", "all"].includes(onoff ?? "")) throw new Error("예: sound 프로젝트 platform youtube|reels|tiktok|all");
        const file = path.join(findProject(name), "project.json");
        const meta = JSON.parse(fs.readFileSync(file, "utf8"));
        meta.sound = { ...(meta.sound ?? {}), platform: onoff };
        fs.writeFileSync(file, JSON.stringify(meta, null, 2) + "\n");
        const t = PLATFORMS[onoff as Platform];
        console.log(`✅ ${t.label} 기준(${t.lufs} LUFS · 최고 ${t.tp} dBTP)으로 소리를 맞춥니다. 다시 렌더하면 반영됩니다.`);
        return;
      }
      if (name && kind === "bgm-volume") {
        // 개선 #21: 배경음악 크기(기본 대비 %). 예: sound "아라 vlog" bgm-volume 150
        const pct = Math.round(Number(onoff));
        if (!Number.isFinite(pct) || pct < 0 || pct > 300) throw new Error("예: sound 프로젝트 bgm-volume 0~300");
        const file = path.join(findProject(name), "project.json");
        const meta = JSON.parse(fs.readFileSync(file, "utf8"));
        meta.sound = { ...(meta.sound ?? {}), bgmVolume: pct };
        fs.writeFileSync(file, JSON.stringify(meta, null, 2) + "\n");
        console.log(`✅ 배경음악 크기를 기본의 ${pct}%로 정했습니다. 다시 렌더하면 영상에 반영됩니다.`);
        return;
      }
      if (!name || !["voice", "bgm", "original"].includes(kind ?? "") || !["on", "off"].includes(onoff ?? "")) {
        throw new Error("예: sound 프로젝트 voice|bgm|original on|off");
      }
      const file = path.join(findProject(name), "project.json");
      const meta = JSON.parse(fs.readFileSync(file, "utf8"));
      const on = onoff === "on";
      if (kind === "voice") meta.look = { ...(meta.look ?? {}), voice: on };
      if (kind === "bgm") meta.sound = { ...(meta.sound ?? {}), bgm: on };
      if (kind === "original") meta.footage = { ...(meta.footage ?? {}), keepAudio: on };
      fs.writeFileSync(file, JSON.stringify(meta, null, 2) + "\n");
      const label = { voice: "AI 나레이션", bgm: "배경음악", original: "촬영본 원본 소리" }[kind as "voice"];
      console.log(`✅ ${label}을(를) ${on ? "넣습니다" : "뺍니다"}. 다시 렌더하면 영상에 반영됩니다.`);
      return;
    }
    case "anim": {
      // AI 3D 애니메이션: anim "프로젝트" [all|3|2,5,7] [omni|seedance|kling|minimax] ["원하는 느낌"] [--replan]
      const [name, which = "all", modelArg, note = ""] = rest;
      if (!name) throw new Error('예: anim "육아템 추천" all omni "귀여운 채소 캐릭터"');
      const cuts = which === "all" ? [] : which.split(",").map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0);
      await animate(findProject(name), { cuts, model: chosenModel(modelArg && modelArg !== "-" ? modelArg : undefined), note: note.trim(), replan, autoYes });
      return;
    }
    case "bubble": {
      // 개선 #13: 3D 컷 말풍선 글자 빼기 — bubble "프로젝트" del 2
      const [name, act, cutArg] = rest;
      if (!name || act !== "del" || !Number(cutArg)) throw new Error('예: bubble "육아템 추천" del 2');
      const ok = removeOverlay(findProject(name), Number(cutArg));
      console.log(ok ? `✅ 컷 ${cutArg}의 말풍선 글자를 뺐습니다. 다시 렌더하면 반영됩니다.` : `컷 ${cutArg}에는 말풍선 글자가 없습니다.`);
      return;
    }
    case "rename": {
      // 개선 #8: 프로젝트 이름(화면에 보이는 이름) 바꾸기. 폴더 이름은 그대로 둔다(파일 경로가 바뀌지 않게).
      const [name, ...words] = rest;
      const next = words.join(" ").replace(/\s+/g, " ").trim();
      if (!name || !next) throw new Error("새 이름을 적어 주세요.");
      if (next.length > 60) throw new Error("이름은 60자 이내로 적어 주세요.");
      const file = path.join(findProject(name), "project.json");
      const meta = JSON.parse(fs.readFileSync(file, "utf8"));
      const before = meta.name;
      meta.name = next;
      fs.writeFileSync(file, JSON.stringify(meta, null, 2) + "\n");
      console.log(`✅ 프로젝트 이름을 바꿨습니다: ${before} → ${next}`);
      return;
    }
    case "skip-step": {
      // 개선 #3·#18: 고를 수 있는 단계(레퍼런스·촬영본)를 사용자가 직접 건너뛰거나 되돌린다
      const [name, step, undo] = rest;
      if (!name || (step !== "reference" && step !== "footage")) throw new Error("예: skip-step 프로젝트 reference|footage [undo]");
      const file = path.join(findProject(name), "project.json");
      const meta = JSON.parse(fs.readFileSync(file, "utf8"));
      meta.skipped = { ...(meta.skipped ?? {}), [step]: undo !== "undo" };
      fs.writeFileSync(file, JSON.stringify(meta, null, 2) + "\n");
      const label = step === "footage" ? "촬영본" : "레퍼런스";
      console.log(undo === "undo" ? `✅ ${label} 단계를 다시 할 차례로 돌렸습니다.` : `✅ ${label} 없이 다음 단계로 넘어갑니다.`);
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
      console.log("🎞  무료 스톡 영상을 모으는 중… (영상은 무료 · 장면 맞는지 AI 확인은 유료, 건너뛰려면 --no-ai)");
      const { picks, missing, mismatched, retried, checked, total, provider } = await collectBroll(dir, nums.map(Number).filter(Boolean), {
        ai: !noAi,
        autoYes,
      });
      const low = picks.filter((p) => p.lowRes).map((p) => p.cut);
      console.log(`\n✅ B-roll 영상 ${picks.length}/${total}개를 모았습니다. (출처: ${provider})`);
      if (low.length) {
        console.log(`   ⚠️ 화질이 낮을 수 있는 컷: ${low.join(", ")} — 바꾸려면 npm run broll -- "${name}" ${low.join(" ")}`);
      }
      if (missing.length) {
        console.log(`   ⚠️ 못 찾은 컷: ${missing.join(", ")} — 스토리보드 검색어를 바꾸거나 나중에 직접 넣을 수 있습니다.`);
      }
      if (checked) {
        if (retried.length) console.log(`   🔁 다른 검색어로 다시 찾아 맞는 영상을 구한 컷: ${retried.join(", ")}`);
        console.log(
          mismatched.length
            ? `   ⚠️ 맞는 영상을 끝내 못 찾아 비워 둔 컷: ${mismatched.join(", ")} — 렌더하면 바로 앞 컷 영상이 이어집니다.\n` +
                `      다시 찾으려면 npm run broll -- "${name}" (비운 컷만 다시 찾음) · 직접 넣는 기능은 앱 타임라인(4-2b)에서`
            : "   🧐 AI 확인: 모든 컷이 장면 설명과 맞습니다.",
        );
      }
      console.log(`   폴더: ${path.join(dir, "assets", "broll")}`);
      console.log(`   출처 기록: ${path.join(dir, "credits.md")}`);
      return;
    }
    case "voices": {
      // npm run voices                → 목록 보기
      // npm run voices -- 3           → 3번 목소리 미리 듣기
      // npm run voices -- google      → Google 한국어 목소리(무료 한도·상업 사용 가능)
      // npm run voices -- google 3    → 3번 미리 듣기(한국어 샘플, 약 30자 사용)
      if (rest[0] === "typecast") {
        // npm run voices -- typecast   → 타입캐스트 한국어 나레이션 목소리 목록(무료로 조회)
        const list = await listTypecastVoices();
        console.log("🎙  타입캐스트 한국어 목소리 (쇼츠·다큐·설명·뉴스 용도)\n");
        for (const v of list) console.log(`  ${String(v.no).padStart(3)}. ${v.name} — ${v.gender} · ${v.age} · ${v.uses}`);
        console.log('\n   고르기: npm run voice -- "프로젝트 이름" typecast 번호');
        console.log("   ※ 무료 요금제 음성은 업로드 불가. 올릴 영상은 Lite(월 $15) 이상에서 만들어야 합니다.");
        return;
      }
      if (rest[0] === "google") {
        const n = rest[1];
        if (n) {
          const v = await previewGoogleVoice(Number(n));
          console.log(`🔊 ${v.no}번 ${v.name}(${v.gender}) 한국어 샘플을 재생했습니다.`);
          return;
        }
        const list = await listGoogleVoices();
        console.log("🎙  Google 한국어 목소리 (Chirp 3: HD · 월 100만 자 무료 · 상업 사용 가능)\n");
        for (const v of list) console.log(`  ${String(v.no).padStart(2)}. ${v.name} — ${v.gender}`);
        console.log('\n   미리 듣기: npm run voices -- google 번호');
        console.log('   고르기:   npm run voice -- "프로젝트 이름" google 번호');
        return;
      }
      const [num] = rest;
      if (num) {
        const v = await previewVoice(Number(num));
        console.log(`🔊 ${v.no}번 ${v.name} 미리 듣기를 재생했습니다. (영어 샘플일 수 있음)`);
        return;
      }
      const list = await listVoices();
      console.log("🎙  쓸 수 있는 목소리\n");
      for (const v of list) {
        const tags = [v.gender, v.age, v.style].filter(Boolean).join(" · ");
        const paid = v.source === "내 목록" ? "" : "  (유료 요금제)";
        console.log(`  ${String(v.no).padStart(2)}. ${v.name}${tags ? ` — ${tags}` : ""}${paid}`);
      }
      console.log('\n   미리 듣기: npm run voices -- 번호');
      console.log('   고르기:   npm run voice -- "프로젝트 이름" 번호');
      return;
    }
    case "voice": {
      // npm run voice -- "프로젝트 이름" 3 [빠르기]
      if (rest[1] === "typecast") {
        // npm run voice -- "프로젝트 이름" typecast 번호|tc_아이디 [빠르기]
        const [name, , ref, tspeed] = rest;
        if (!name || !ref) throw new Error('예: npm run voice -- "육아템 추천" typecast 12');
        const v = setTypecastVoice(findProject(name), ref, tspeed ? Number(tspeed) : undefined);
        console.log(`✅ 목소리를 "${v.name}"(빠르기 ${v.settings.speed})으로 정했습니다.`);
        console.log(`   다음: npm run narrate -- "${name}"`);
        return;
      }
      if (rest[1] === "google") {
        // npm run voice -- "프로젝트 이름" google 3 [빠르기]
        const [name, , gnum, gspeed] = rest;
        if (!name || !gnum) throw new Error('예: npm run voice -- "육아템 추천" google 3');
        const v = setGoogleVoice(findProject(name), Number(gnum), gspeed ? Number(gspeed) : undefined);
        console.log(`✅ 목소리를 "${v.name}"(빠르기 ${v.settings.speed})으로 정했습니다. 상업 사용 가능 · 월 100만 자 무료`);
        console.log(`   다음: npm run narrate -- "${name}"`);
        return;
      }
      const [name, num, speed] = rest;
      if (!name || !num) throw new Error('예: npm run voice -- "육아템 추천" 3   (빠르기 바꾸기: 끝에 1.1)');
      const v = await setProjectVoice(findProject(name), Number(num), speed ? Number(speed) : undefined);
      console.log(`✅ 목소리를 "${v.name}"(빠르기 ${v.settings.speed})으로 정했습니다.`);
      console.log(`   다음: npm run narrate -- "${name}"`);
      return;
    }
    case "narrate": {
      // npm run narrate -- "프로젝트 이름"        → 바뀐 문장만 만들기
      // npm run narrate -- "프로젝트 이름" 3 5    → 3번·5번 문장 다시 만들기
      // npm run narrate -- "프로젝트 이름" 전체   → 모든 문장 다시 만들기
      const [name, ...nums] = rest;
      if (!name) throw new Error('예: npm run narrate -- "육아템 추천"');
      const dir = findProject(name);
      // "전체" = 모든 문장 다시 만들기(예: 유료 요금제로 바꾼 뒤)
      const redo = nums.includes("전체") ? Array.from({ length: 999 }, (_, i) => i + 1) : nums.map(Number).filter(Boolean);
      const r = await narrate(dir, redo, autoYes);
      if (!r) return;
      const { narration, board } = r;
      console.log(`\n✅ 나레이션 ${narration.lines.length}문장 · 총 ${narration.totalSeconds.toFixed(1)}초`);
      if (board) {
        const long = board.cuts.filter((c) => c.end - c.start > 3.0001).map((c) => c.index);
        console.log(`   스토리보드 시간을 실제 말 길이로 다시 맞췄습니다. (컷 ${board.cuts.length}개)`);
        if (long.length) console.log(`   ⚠️ 3초가 넘는 컷: ${long.join(", ")}`);
      }
      console.log(`   전체 듣기: npm run listen -- "${name}"`);
      console.log(`   한 문장 듣기: npm run listen -- "${name}" 번호`);
      console.log(`   발음 고치기: ${path.join(dir, "audio", "pronunciation.json")}  예) {"AI": "에이아이"}`);
      return;
    }
    case "listen": {
      const [name, num] = rest;
      if (!name) throw new Error('예: npm run listen -- "육아템 추천"');
      await listen(findProject(name), num ? Number(num) : undefined);
      return;
    }
    case "title": {
      // npm run title -- "프로젝트 이름" "큰 제목" "보조 문구(선택)" "장식 영문(선택, 예: Vlog)"   → 빈 제목 "" 이면 끄기
      const [name, main, sub = "", tag = ""] = rest;
      if (!name || main === undefined) throw new Error('예: npm run title -- "육아템 추천" "아기 치즈 호빵👶" "두부와 당근을 넣은"');
      const dir = findProject(name);
      const file = path.join(dir, "project.json");
      const meta = JSON.parse(fs.readFileSync(file, "utf8"));
      meta.title = main ? { main, sub, ...(tag ? { tag } : {}) } : null;
      fs.writeFileSync(file, JSON.stringify(meta, null, 2) + "\n");
      console.log(main ? `✅ 첫 화면 제목: "${main}"${sub ? ` / 보조: "${sub}"` : ""}` : "✅ 첫 화면 제목을 껐습니다.");
      return;
    }
    case "look": {
      // npm run look -- "프로젝트 이름" vlog|punchy|minimal
      const [name, preset] = rest;
      if (!name || !preset || !(preset in PRESETS)) {
        throw new Error(`예: npm run look -- "육아템 추천" vlog   (고를 수 있는 스타일: ${Object.keys(PRESETS).join(", ")})`);
      }
      const file = path.join(findProject(name), "project.json");
      const meta = JSON.parse(fs.readFileSync(file, "utf8"));
      meta.look = { ...(meta.look ?? {}), preset };
      if (meta.template) {
        console.log(`   (템플릿 "${meta.template}" 적용을 해제하고 기본 스타일로 돌아갑니다)`);
        delete meta.template;
      }
      fs.writeFileSync(file, JSON.stringify(meta, null, 2) + "\n");
      console.log(`✅ 영상 스타일을 "${preset}"(으)로 정했습니다. 다시 만들기: npm run render -- "${name}"`);
      return;
    }
    case "voice-off":
    case "voice-on": {
      // 목소리 없이 자막 + 배경음악만 / 다시 나레이션 쓰기
      const name = rest.join(" ").trim();
      if (!name) throw new Error(`예: npm run ${command} -- "육아템 추천"`);
      const file = path.join(findProject(name), "project.json");
      const meta = JSON.parse(fs.readFileSync(file, "utf8"));
      meta.look = { ...(meta.look ?? {}), voice: command === "voice-on" };
      fs.writeFileSync(file, JSON.stringify(meta, null, 2) + "\n");
      console.log(
        command === "voice-on"
          ? "✅ AI 나레이션을 씁니다."
          : "✅ 목소리 없이 자막 + 배경음악으로 만듭니다. 자막은 읽기 편한 속도로 자동으로 맞춥니다.",
      );
      console.log(`   다시 만들기: npm run render -- "${name}"`);
      return;
    }
    case "bgm": {
      // npm run bgm -- "프로젝트 이름" "음악 파일 경로" "출처·라이선스"
      const [name, src, license] = rest;
      if (!name || !src || !license) {
        throw new Error(
          '예: npm run bgm -- "육아템 추천" "/Users/.../song.mp3" "YouTube 오디오 보관함 · 저작자 표시 불필요"\n   (상업적 사용이 허락된 음악만 넣어 주세요. 출처·라이선스는 credits.md에 기록됩니다)',
        );
      }
      const dir = findProject(name);
      const from = path.resolve(src.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
      if (!fs.existsSync(from)) throw new Error(`음악 파일을 찾지 못했습니다: ${from}`);
      installBgm(dir, from, { source: "file", title: path.basename(from), credit: "", license });
      console.log(`✅ 배경음악을 넣었습니다: ${path.basename(from)}`);
      console.log(`   출처 기록: ${path.join(dir, "credits.md")}`);
      console.log(`   다시 만들기: npm run render -- "${name}"`);
      return;
    }
    case "music": {
      // npm run music -- "프로젝트 이름" ["검색어(영어가 결과 많음)"]
      const [name, q] = rest;
      if (!name) throw new Error('예: npm run music -- "육아템 추천"');
      const dir = findProject(name);
      const pmeta = JSON.parse(fs.readFileSync(path.join(dir, "project.json"), "utf8"));
      const preset: string = pmeta.look?.preset ?? "vlog";
      const fallback = projectTemplate(pmeta)?.audio.bgm.style || STYLE_QUERY[preset] || "acoustic";
      const queries = await musicQueries(dir, q ?? "", fallback, autoYes);
      if (!queries) return;
      let list: Awaited<ReturnType<typeof searchMusic>> = [];
      const tries = [...new Set(queries)];
      for (const [i, query] of tries.entries()) {
        console.log(`🔎 Freesound에서 CC0(완전 무료) 음악 검색: "${query}" (무료)`);
        list = await searchMusic(dir, query);
        if (list.length) break;
        if (i < tries.length - 1) console.log("   이 검색어로는 찾은 음악이 없어 다음 검색어로 찾습니다.");
      }
      if (!list.length) {
        console.log("   찾은 음악이 없습니다. 분위기를 짧게 적어 다시 찾아 주세요. 예: 잔잔한 피아노, 밝은 우쿨렐레, cute playful");
        return;
      }
      for (const c of list) console.log(`[${c.no}] ${c.name} · ${c.duration}초 · ${c.username} · ${c.tags.join(", ")}`);
      console.log(`\n   미리 듣기(앞 20초): npm run music-listen -- "${name}" 번호`);
      console.log(`   고르기:            npm run music-pick -- "${name}" 번호`);
      console.log(`   마음에 드는 게 없으면 AI 작곡(유료 요금제): npm run music-make -- "${name}" "분위기(선택)"`);
      return;
    }
    case "music-listen": {
      const [name, num] = rest;
      if (!name || !num) throw new Error('예: npm run music-listen -- "육아템 추천" 2');
      await listenMusic(findProject(name), Number(num));
      return;
    }
    case "music-pick": {
      const [name, num] = rest;
      if (!name || !num) throw new Error('예: npm run music-pick -- "육아템 추천" 2');
      const dir = findProject(name);
      const c = await pickMusic(dir, Number(num));
      console.log(`✅ ${num}번 "${c.name}"을 배경음악으로 넣었습니다. (CC0 · 출처는 credits.md에 기록)`);
      console.log(`   영상에 반영: npm run render -- "${name}"`);
      return;
    }
    case "music-make": {
      const [name, mood = ""] = rest;
      if (!name) throw new Error('예: npm run music-make -- "육아템 추천" "따뜻하고 귀여운"');
      const dir = findProject(name);
      const r = await composeMusic(dir, mood.trim(), autoYes);
      if (!r) return;
      console.log(`✅ ${r.seconds}초짜리 배경음악을 만들어 넣었습니다: ${r.title}`);
      console.log(`   영상에 반영: npm run render -- "${name}"`);
      return;
    }
    case "rea": {
      // npm run rea -- "영상 파일 경로" ["레퍼런스 이름"]
      const [file, name] = rest;
      if (!file) {
        throw new Error('영상 파일을 함께 적어 주세요. 예: npm run rea -- "~/Downloads/레퍼런스.mp4" "브이로그 레퍼런스"\n   (Finder에서 파일을 터미널 창으로 끌어다 놓으면 경로가 자동으로 들어갑니다)');
      }
      // 파일이 아니면 우리 프로젝트 이름으로 보고 그 완성 영상을 쓴다(긴 경로를 붙여넣지 않아도 되게).
      let input = file.trim();
      let refName = name?.trim();
      const asPath = path.resolve(input.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
      if (!fs.existsSync(asPath) && !/[\\/]/.test(input)) {
        let proj: string | null = null;
        try {
          proj = findProject(input);
        } catch {
          proj = null;
        }
        const video = proj && path.join(proj, "output", "final.mp4");
        if (!video || !fs.existsSync(video)) {
          throw new Error(
            `"${input}" 영상 파일을 찾지 못했습니다. 파일을 터미널 창으로 끌어다 놓아 경로를 넣거나, 완성 영상이 있는 프로젝트 이름을 적어 주세요.`,
          );
        }
        input = video;
        refName ||= `${path.basename(proj!).replace(/^\d{4}-\d{2}-\d{2}_/, "")} 분석`;
        console.log(`   프로젝트 "${path.basename(proj!)}"의 완성 영상을 분석합니다.`);
      }
      console.log("🎬 레퍼런스 영상을 분석하는 중… (컷 나누기 + 받아쓰기 + 화면 자막 읽기, 1분짜리 영상 기준 30초~1분 반)");
      const { dir, analysis } = await analyzeReference(input, refName, {
        autoYes,
        ai: !noAi,
        onBasic: (analysis) => {
          const s = analysis.stats;
          console.log(`\n✅ 분석했습니다: ${analysis.source.duration.toFixed(1)}초 · 컷 ${s.count}개 · 평균 ${s.average}초 · 1분당 ${s.perMinute}번`);
          console.log(`   가장 짧은 컷 ${s.shortest}초 · 가장 긴 컷 ${s.longest}초 · 3초 넘는 컷 ${s.over3s}개`);
          const sp = analysis.speech;
          if (!sp) console.log("   말: 소리가 없는 영상입니다.");
          else if (!sp.stats) console.log("   말: 말소리를 찾지 못했습니다(음악·효과음만 있는 영상일 수 있습니다).");
          else {
            const t = sp.stats;
            console.log(`   말: ${t.firstWordAt}초에 시작 · 1초에 ${t.syllablesPerSecond}글자 · 영상의 ${Math.round(t.coverage * 100)}% 동안 말함 · ${t.pausesMeasured ? `쉰 곳 ${t.pauses}번` : "쉰 곳은 배경음이 커서 못 잼"}`);
          }
          const cap = analysis.captions;
          if ("unsupported" in cap) console.log(`   화면 자막: ${cap.unsupported}`);
          else if (!cap.stats) console.log("   화면 자막: 화면에 박힌 글자를 찾지 못했습니다.");
          else {
            const t = cap.stats;
            console.log(`   화면 자막: ${t.count}개 · 주로 화면 ${t.mainPosition} · 평균 ${t.averageLines}줄 · 한 줄 평균 ${t.averageCharsPerLine}자 · 평균 ${t.averageSeconds}초씩`);
          }
          console.log("\n   이어서 대표 장면을 Claude에게 보여 주고 훅·구성·장면 종류·스타일을 해석합니다(유료, 건너뛰려면 n).");
        },
      });
      console.log(analysis.ai ? `\n✅ AI 해석까지 끝났습니다: 훅은 "${analysis.ai.hook.method}", 편집 규칙 ${analysis.ai.recipe.length}개` : "\n   AI 해석은 건너뛰었습니다(무료 분석 결과는 저장됨).");
      console.log("   분석용으로 복사한 영상과 장면 그림은 지웠습니다(원래 파일은 그대로).");
      const outline = path.join(dir, "outline.md");
      console.log(process.env.AETHER_APP === "1" ? "\n   이어서 이 분석으로 템플릿을 만듭니다." : `\n   편집 아웃라인(컷 표)을 엽니다: ${outline}`);
      if (process.env.AETHER_APP !== "1") spawn("open", [outline], { stdio: "ignore", detached: true }).unref();
      return;
    }
    case "rea-link": {
      // 개선 #9: 레퍼런스를 링크로(영상은 내려받지 않음). rea-link "링크" ["레퍼런스 이름"] ["한 줄 설명"]
      const [url, name, memo] = rest;
      if (!url) throw new Error("레퍼런스 영상 링크를 적어 주세요.");
      const r = await analyzeLink(url, name?.trim() || undefined, { memo, autoYes });
      if (!r) return;
      console.log(process.env.AETHER_APP === "1" ? "\n   이어서 이 분석으로 템플릿을 만듭니다." : `\n   편집 아웃라인: ${path.join(r.dir, "outline.md")}`);
      return;
    }
    case "templates": {
      // npm run templates  → 템플릿 목록
      const all = listTemplates();
      // 앱(4-2)이 읽는 목록 파일
      fs.writeFileSync(path.join(WORKSPACE_DIR, "templates-index.json"), JSON.stringify(all, null, 2) + "\n");
      console.log(`📚 템플릿 ${all.length}개`);
      for (const t of all) console.log(`   - ${t.id} · ${t.name} [${t.kind}]${t.error ? `\n${t.error}` : ""}`);
      console.log('\n   자세히 보기: npm run template -- "이름"');
      return;
    }
    case "template": {
      // npm run template -- "이름" | "파일.json"  → 내용 요약(파일이면 형식 검사)
      const [id] = rest;
      if (!id) throw new Error('템플릿 이름을 적어 주세요. 예: npm run template -- punchy   (목록: npm run templates)');
      const asFile = path.resolve(id.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
      const t = id.endsWith(".json") && fs.existsSync(asFile) ? parseTemplate(JSON.parse(fs.readFileSync(asFile, "utf8")), path.basename(asFile)) : loadTemplate(id.trim());
      console.log(describeTemplate(t));
      console.log("\n   ✅ 형식 검사 통과");
      return;
    }
    case "use-template": {
      // npm run use-template -- "프로젝트 이름" "템플릿 이름"   → 이 프로젝트에 템플릿 적용
      // npm run use-template -- "프로젝트 이름" 해제            → 템플릿 없이(기본 방식)
      const [name, tid] = rest;
      if (!name || !tid) throw new Error('예: npm run use-template -- "육아템 추천" punchy   (템플릿 목록: npm run templates)');
      const dir = findProject(name);
      const file = path.join(dir, "project.json");
      const meta = JSON.parse(fs.readFileSync(file, "utf8"));
      if (tid.trim() === "해제") {
        delete meta.template;
        fs.writeFileSync(file, JSON.stringify(meta, null, 2) + "\n");
        console.log("✅ 템플릿 적용을 해제했습니다.");
        return;
      }
      const t = loadTemplate(tid.trim());
      meta.template = t.id;
      if (meta.look) delete meta.look.preset; // 화면 모양은 템플릿이 정한다
      fs.writeFileSync(file, JSON.stringify(meta, null, 2) + "\n");
      console.log(`✅ "${path.basename(dir)}" 프로젝트에 템플릿을 적용했습니다.\n`);
      console.log(describeTemplate(t));
      const has = (f: string) => fs.existsSync(path.join(dir, f));
      console.log("\n   이제부터 따르는 단계:");
      console.log(`   - ② 스크립트: 구성·길이·말투 규칙${has("02_script.json") ? " (이미 만든 스크립트는 그대로. 템플릿대로 다시 쓰려면 npm run script)" : ""}`);
      console.log(`   - ③ 스토리보드: 컷 길이·장면 비율${has("03_storyboard.json") ? " (다시 만들려면 npm run storyboard)" : ""}`);
      console.log("   - 음악 검색어·작곡 분위기, 자막 모양·위치, 목소리 사용 여부, 렌더");
      if (meta.look?.voice !== undefined && (meta.look.voice !== false) !== (t.speech.mode === "voice")) {
        console.log(`   ⚠️ 이 프로젝트는 목소리를 직접 ${meta.look.voice === false ? "껐" : "켰"}습니다. 템플릿(${t.speech.mode === "voice" ? "목소리 있음" : "목소리 없음"})보다 직접 정한 것이 우선합니다.`);
      }
      return;
    }
    case "template-make": {
      // npm run template-make -- "레퍼런스 분석 이름" ["템플릿 이름"] [--no-ai]
      const [ref, tname] = rest;
      if (!ref) throw new Error('레퍼런스 분석 이름을 적어 주세요. 예: npm run template-make -- "엔진 테스트 분석"');
      const r = await makeTemplate(ref.trim(), tname?.trim(), { ai: !noAi, autoYes });
      if (!r) return;
      const t = r.template;
      // 같은 이름이 있으면 덮어쓰지 않고 뒤에 번호를 붙인다(기본 템플릿 이름도 피함).
      let id = t.id;
      for (let n = 2; fs.existsSync(templateFile(id)) || BUILTIN_IDS.includes(id); n++) id = `${t.id}-${n}`;
      t.id = id;
      const file = saveTemplate(t);
      console.log(`\n✅ 템플릿을 만들었습니다: ${file}\n`);
      console.log(describeTemplate(t));
      if (r.removed.length) {
        console.log(`\n   🔒 레퍼런스 문장과 겹쳐서 뺀 규칙 ${r.removed.length}개(템플릿에는 형식만 남깁니다):`);
        for (const x of r.removed) console.log(`      - ${x}`);
      }
      if (r.bottomTooLow) console.log("\n   ⚠️ 레퍼런스 자막이 화면 맨 아래(플랫폼 버튼 영역)까지 내려와 있어, 템플릿에서는 조금 올렸습니다.");
      console.log(`\n   자세히 보기: npm run template -- "${id}"`);
      return;
    }
    case "research": {
      // npm run research -- "검색어" [최근 며칠, 기본 30] ["추가 요청"]
      const [keyword, a, b] = rest;
      if (!keyword) throw new Error('검색어를 함께 적어 주세요. 예: npm run research -- "자취 요리"');
      const days = a && /^\d+$/.test(a) ? Number(a) : 30;
      const request = (a && !/^\d+$/.test(a) ? a : b ?? "").trim();
      const r = await runResearch(keyword.trim(), days, request, autoYes);
      if (!r) return;
      console.log(`\n✅ 후보 소재 ${r.saved.candidates.length}개를 정리했습니다.\n`);
      r.saved.candidates.forEach((c, i) => {
        console.log(`[${i + 1}번] ${c.topic} — ${c.score}점${c.saturated ? " (포화·차별화 필요)" : ""}`);
        console.log(`   ${c.angle}`);
      });
      console.log(`\n   근거·레퍼런스 링크 전체 보기: open "${path.join(r.dir, "research.md")}"`);
      console.log(`   고르기: npm run choose -- "${keyword.trim()}" 번호`);
      return;
    }
    case "choose": {
      const [keyword, num] = rest;
      if (!keyword || !num) throw new Error('예: npm run choose -- "자취 요리" 2');
      const { dir, created, candidate } = chooseCandidate(keyword.trim(), Number(num));
      console.log(`✅ ${num}번 "${candidate.topic}" 소재로 ${created ? "새 프로젝트를 만들었습니다" : "기존 오늘 프로젝트에 조사 내용을 넣었습니다"}.`);
      console.log(`   위치: ${dir}`);
      console.log(`   다음 단계(② 스크립트): npm run script -- "${candidate.topic}"`);
      return;
    }
    case "footage": {
      // npm run footage -- "프로젝트 이름" 파일·폴더 …   → 직접 촬영한 영상 넣기(무료)
      // npm run footage -- "프로젝트 이름"                → 넣은 영상 목록
      const [name, ...files] = rest;
      if (!name) throw new Error('예: npm run footage -- "육아템 추천" ~/Movies/촬영');
      const dir = findProject(name);
      if (!files.length) {
        const clips = readClips(dir);
        console.log(clips.length ? `🎥 넣은 내 영상 ${clips.length}개` : "아직 넣은 내 영상이 없습니다.");
        for (const c of clips) console.log(`   ${c.id}. ${c.name} · ${c.duration.toFixed(1)}초${c.description ? ` · ${c.description}` : ""}`);
        return;
      }
      console.log("🎥 내 영상 넣기 (무료 · 프로젝트 폴더에 복사하고 장면 그림을 뽑습니다)");
      const { added, clips } = await importFootage(dir, files);
      console.log(`\n✅ ${added.length}개 넣음 · 모두 ${clips.length}개`);
      console.log(`   컷에 배치하기(AI·유료): npm run footage-place -- "${name}"`);
      return;
    }
    case "footage-place": {
      // npm run footage-place -- "프로젝트 이름" [컷 번호…]  → AI가 컷마다 어울리는 내 영상 구간을 고름
      const [name, ...nums] = rest;
      if (!name) throw new Error('예: npm run footage-place -- "육아템 추천"');
      const dir = findProject(name);
      const r = await placeFootage(dir, { autoYes, only: nums.map(Number).filter(Boolean) });
      if (!r) return;
      console.log(`\n✅ 내 영상을 ${r.placed.length}개 컷에 배치했습니다: ${r.placed.join(", ") || "없음"}`);
      for (const d of r.decisions) {
        const c = r.clips.find((x) => x.id === d.clip);
        console.log(`   컷 ${d.cut}: ${c ? `${c.id} ${d.from.toFixed(1)}초부터` : "비움"} — ${d.reason}`);
      }
      if (r.empty.length) console.log(`\n   비운 컷 ${r.empty.map((e) => e.cut).join(", ")} 은 스톡으로 채울 수 있습니다: npm run broll -- "${name}"`);
      console.log(`   영상에 반영: npm run render -- "${name}"`);
      return;
    }
    case "footage-make": {
      // npm run footage-make -- "프로젝트 이름" ["요청(선택)"] [--no-audio]
      //   → 내 영상만으로 자막·컷 구성을 AI가 짬(스크립트·스토리보드·배경 영상 목록을 새로 씀). 기본은 원본 소리 살림.
      const [name, request = ""] = rest;
      if (!name) throw new Error('예: npm run footage-make -- "아기 첫 잡고 서기" "감동적으로"');
      const dir = findProject(name);
      const r = await makeFromFootage(dir, { request: request.trim(), autoYes, keepAudio: !noAudio });
      if (!r) return;
      console.log(`\n✅ 촬영본으로 영상을 짰습니다: "${r.plan.title_main}" · ${r.lines.length}문장 · 컷 ${r.board.cuts.length}개 · 약 ${r.board.totalSeconds.toFixed(1)}초`);
      r.lines.forEach((l, i) => console.log(`   ${i + 1}. ${l.text}  [${l.cuts.map((c) => `${c.clip.id} ${c.from.toFixed(1)}~${c.to.toFixed(1)}초`).join(" · ")}]`));
      if (r.plan.skipped.length) console.log(`   버린 구간: ${r.plan.skipped.join(" / ")}`);
      console.log(`   소리: ${noAudio ? "원본 소리 끔" : "원본 소리 살림"} · 나레이션 없음(넣으려면 목소리 켜기 → 나레이션 만들기)`);
      console.log(`   영상 만들기: npm run render -- "${name}"`);
      return;
    }
    case "footage-remove": {
      // npm run footage-remove -- "프로젝트 이름" [컷 번호…]  → 컷에서 내 영상 빼기(번호 없으면 전부)
      const [name, ...nums] = rest;
      if (!name) throw new Error('예: npm run footage-remove -- "육아템 추천" 3');
      const n = removeFootage(findProject(name), nums.map(Number).filter(Boolean));
      console.log(`✅ ${n}개 컷에서 내 영상을 뺐습니다. (원본 파일은 그대로 둠)`);
      return;
    }
    case "footage-delete": {
      // npm run footage-delete -- "프로젝트 이름" m2  → "내 영상"에서 빼기(프로젝트 안 복사본만 지움)
      const [name, id] = rest;
      if (!name || !id) throw new Error('예: npm run footage-delete -- "육아템 추천" m2');
      const { clip, uncut } = deleteClip(findProject(name), id);
      console.log(`✅ 내 영상 ${clip.id}(${clip.name})를 뺐습니다.${uncut ? ` 이 영상을 쓰던 컷 ${uncut}개는 비었어요 — 소스·음성에서 [빠진 컷 영상 찾기]로 채워 주세요.` : ""} (원본 파일은 그대로 둠)`);
      return;
    }
    case "upload": {
      // npm run upload -- "프로젝트 이름" "추가 요청(선택)"
      const [name, request = ""] = rest;
      if (!name) throw new Error('예: npm run upload -- "육아템 추천"');
      const dir = findProject(name);
      const u = await makeUploadPackage(dir, request.trim(), autoYes);
      if (!u) return;
      console.log("\n✅ 업로드 패키지를 만들었습니다.\n");
      u.titles.forEach((t, i) => console.log(`   제목 ${i + 1}: ${t.text}`));
      console.log(`   해시태그: ${u.hashtags.join(" ")}`);
      if (u.voiceUsed && u.voiceLicense && !u.voiceLicense.ok) {
        console.log(`   ⛔ AI 목소리 ${u.voiceLicense.bad.length}문장이 상업 사용 불가로 만들어져 이대로 올리면 안 됩니다. 06_upload.md 참고`);
      }
      console.log(`\n   전체 보기(복사해서 쓰기): ${path.join(dir, "06_upload.md")}`);
      if (u.coverImage) console.log(`   커버 이미지: ${u.coverImage}`);
      return;
    }
    case "render": {
      const name = rest.join(" ").trim();
      if (!name) throw new Error('예: npm run render -- "육아템 추천"');
      const { out, props, voice } = await renderFinal(findProject(name));
      console.log(`\n✅ 완성 영상을 만들었습니다. (${props.totalSeconds.toFixed(1)}초 · 컷 ${props.cuts.length}개)`);
      console.log(
        `   스타일: ${props.style.name} · 소리: ${voice ? "AI 나레이션" : "목소리 없음"}${props.bgm ? " + 배경음악" : ""}`,
      );
      console.log(`   위치: ${out}`);
      console.log(`   바로 보기: open "${out}"`);
      return;
    }
    default:
      console.log(
        "사용할 수 있는 명령: new, test-render, script, pick, storyboard, broll, voices, voice, narrate, listen, title, look, voice-off, voice-on, bgm, render, upload",
      );
      process.exitCode = 1;
  }
}


main().catch((err: unknown) => {
  console.error("❌ 오류가 났습니다. 아래 메시지를 그대로 복사해 Claude에게 보내 주세요.");
  console.error(err instanceof Error ? err.message : err);
  // 연결 오류(fetch failed 등)는 진짜 원인이 cause 안에 있다
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : null;
  if (cause) console.error(`   원인: ${cause instanceof Error ? cause.message : String(cause)}`);
  process.exitCode = 1;
});
