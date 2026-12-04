import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import { ENGINE_DIR, WORKSPACE_DIR } from "./paths.js";
import { readSettings } from "./settings.js";

export const MODEL = "claude-opus-5-5";
// 달러 기준 요금(100만 토큰당). 토큰 = AI가 글을 세는 단위, 한글 1~2글자 ≈ 1토큰.
const PRICE = { input: 4, output: 20 };
// 원화 환산은 대략값. 정확한 청구액은 console.anthropic.com 에서 확인.
const KRW_PER_USD = 1450;

const ENV_FILE = path.resolve(ENGINE_DIR, "..", ".env");

/** .env 에서 API 키를 읽어 Claude 연결을 만든다. 키는 화면·기록에 남기지 않는다. */
export function getClient(): Anthropic {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error(
      "Claude API 키가 없습니다. AetherCut 폴더의 .env 파일에 ANTHROPIC_API_KEY=키 를 적어 주세요.",
    );
  }
  return new Anthropic();
}

export function usd(inputTokens: number, outputTokens: number): number {
  return (inputTokens * PRICE.input + outputTokens * PRICE.output) / 1_000_000;
}

export function money(dollars: number): string {
  const won = Math.max(1, Math.round(dollars * KRW_PER_USD));
  return `$${dollars.toFixed(3)} (약 ${won.toLocaleString()}원)`;
}

/** 유료 호출 전 예상 비용을 보여 주고 승인을 받는다(CLAUDE.md §7). */
export async function confirmCost(opts: {
  what: string;
  inputTokens: number;
  outputLow: number;
  outputHigh: number;
  maxOutput: number;
  autoYes: boolean;
}): Promise<boolean> {
  const low = usd(opts.inputTokens, opts.outputLow);
  const high = usd(opts.inputTokens, opts.outputHigh);
  const max = usd(opts.inputTokens, opts.maxOutput);
  console.log(`\n💰 ${opts.what} — Claude API(유료) 호출 예상 비용`);
  console.log(`   보통 ${money(low)} ~ ${money(high)}`);
  console.log(`   최대 ${money(max)} (이 이상은 나오지 않음)`);
  const spent = monthSpend();
  console.log(`   이번 달 지금까지 사용: ${money(spent)}`);
  // 4-3 월 사용 한도: 보통 비용 상한까지 써도 한도를 넘으면 묻지 않고 멈춘다(--yes 여도)
  const limit = readSettings().monthLimitKrw;
  if (limit && limit > 0) {
    const toKrw = (d: number) => Math.round(d * KRW_PER_USD);
    console.log(`   이번 달 한도: ${limit.toLocaleString()}원 (남은 금액 약 ${Math.max(0, limit - toKrw(spent)).toLocaleString()}원)\n`);
    if (toKrw(spent + high) > limit) {
      console.log(`⛔ 이번 달 AI 사용 한도(${limit.toLocaleString()}원)를 넘을 수 있어 진행하지 않습니다. 비용은 나가지 않았습니다.`);
      console.log("   한도를 바꾸려면 앱의 설정(톱니바퀴)에서 고쳐 주세요.");
      return false;
    }
  } else console.log("");
  return askYes(opts.autoYes);
}

/** "진행할까요?" 질문. y 를 입력해야만 true. --yes 로 실행하면 묻지 않는다. */
/** 앱이 승인 창을 띄우는 신호(이 줄은 화면 기록에 나오지 않는다) */
export const APPROVE_MARK = "@@AETHER_APPROVE";

export async function askYes(autoYes: boolean): Promise<boolean> {
  if (autoYes) return true;
  // 앱(4-2)에서 실행할 때: 바로 위에 찍은 예상 비용을 앱이 승인 창으로 보여 주고, 사용자가 누른 답(y/n)을 한 줄로 보낸다.
  if (process.env.AETHER_APP === "1") {
    console.log(APPROVE_MARK);
    // 기다리는 동안만 입력 통로를 붙잡고, 답을 받으면 놓아 준다(안 그러면 작업이 끝나도 엔진이 안 꺼진다).
    const stdin = process.stdin as NodeJS.ReadStream & { ref?: () => void; unref?: () => void };
    stdin.ref?.();
    // readline 대신 한 줄을 직접 읽는다(readline 은 입력 통로를 다시 열 때 답을 놓치고 바로 "닫힘"으로 끝나는 경우가 있었다).
    const answer = await new Promise<string>((resolve) => {
      let buf = "";
      const done = (v: string) => {
        stdin.off("data", onData);
        stdin.off("end", onEnd);
        resolve(v);
      };
      const onData = (d: Buffer | string) => {
        buf += d.toString();
        const i = buf.indexOf("\n");
        if (i >= 0) done(buf.slice(0, i));
      };
      const onEnd = () => done(buf);
      stdin.on("data", onData);
      stdin.once("end", onEnd);
      stdin.resume();
    });
    stdin.pause();
    stdin.unref?.();
    return answer.trim().toLowerCase() === "y";
  }
  if (!process.stdin.isTTY) {
    console.log("승인을 받을 수 없는 환경이라 중단합니다.");
    return false;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question("진행할까요? 진행하려면 y 를 입력하고 Enter: "))
    .trim()
    .toLowerCase();
  rl.close();
  return answer === "y" || answer === "yes" || answer === "ㅛ";
}

/**
 * 모든 유료 AI 호출이 거치는 공통 통로:
 * 무료로 입력 분량 세기 → 예상 비용 보여 주고 승인 → 호출 → 실제 사용량 기록 → 결과(JSON) 검사.
 * 취소하면 null.
 */
export async function askStructured<T>(opts: {
  what: string;
  system: string;
  userText: string;
  schema: z.ZodType<T>;
  outputLow: number;
  outputHigh: number;
  project: string;
  stage: string;
  autoYes: boolean;
  waitingMessage: string;
  /** 함께 보낼 그림(JPEG). 각 그림 앞에 label 글이 붙는다. */
  images?: { label: string; file: string }[];
}): Promise<T | null> {
  const client = getClient();
  const content: Anthropic.ContentBlockParam[] = [];
  for (const im of opts.images ?? []) {
    content.push({ type: "text", text: im.label });
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: fs.readFileSync(im.file).toString("base64") } });
  }
  content.push({ type: "text", text: opts.userText });
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: opts.images?.length ? content : opts.userText }];
  const MAX_OUTPUT = 16000;

  const count = await client.messages.countTokens({ model: MODEL, system: opts.system, messages });
  const ok = await confirmCost({
    what: opts.what,
    inputTokens: count.input_tokens + 400, // 응답 형식 안내분 여유
    outputLow: opts.outputLow,
    outputHigh: opts.outputHigh,
    maxOutput: MAX_OUTPUT,
    autoYes: opts.autoYes,
  });
  if (!ok) {
    console.log("취소했습니다. 비용은 나가지 않았습니다.");
    return null;
  }

  console.log(opts.waitingMessage);
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: MAX_OUTPUT,
    system: opts.system,
    messages,
    output_config: { effort: "medium", format: betaZodOutputFormat(opts.schema) },
    // 안전 필터가 드물게 거절하면 서버가 자동으로 다른 모델로 다시 시도한다.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });

  const spent = logUsage({
    project: opts.project,
    stage: opts.stage,
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  });
  console.log(`   실제 사용: ${money(spent)}`);

  if (response.stop_reason === "refusal") {
    throw new Error("AI가 이 요청을 거절했습니다. 소재나 요청 문구를 바꿔 다시 시도해 주세요.");
  }
  if (response.stop_reason === "max_tokens" || !response.parsed_output) {
    throw new Error("AI 응답이 중간에 끊겼습니다. 한 번 더 실행해 주세요.");
  }
  return response.parsed_output as T;
}

const USAGE_FILE = path.join(WORKSPACE_DIR, "usage.jsonl");

/** 실제 사용량을 기록한다(나중에 월 사용 한도 기능에 쓴다). 키·내용은 기록하지 않는다. */
export function logUsage(entry: {
  project: string;
  stage: string;
  inputTokens: number;
  outputTokens: number;
}): number {
  const cost = usd(entry.inputTokens, entry.outputTokens);
  const line = {
    at: new Date().toISOString(),
    model: MODEL,
    ...entry,
    usd: Number(cost.toFixed(5)),
  };
  fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
  fs.appendFileSync(USAGE_FILE, JSON.stringify(line) + "\n");
  return cost;
}

/** Claude 말고 다른 유료 AI(3D 영상·이미지 등) 사용 금액도 같은 기록에 남긴다 → 월 한도·영상별 금액에 함께 잡힌다 */
export function logSpend(entry: { project: string; stage: string; model: string; usd: number; detail?: string }) {
  fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
  fs.appendFileSync(
    USAGE_FILE,
    JSON.stringify({ at: new Date().toISOString(), model: entry.model, project: entry.project, stage: entry.stage, inputTokens: 0, outputTokens: 0, usd: Number(entry.usd.toFixed(5)), ...(entry.detail ? { detail: entry.detail } : {}) }) + "\n",
  );
}

/** 이번 달 한도(설정)를 넘을지 미리 본다. 넘으면 안내하고 false */
export function withinMonthLimit(usdHigh: number): boolean {
  const limit = readSettings().monthLimitKrw;
  if (!limit || limit <= 0) return true;
  const spent = monthSpend();
  if (Math.round((spent + usdHigh) * KRW_PER_USD) > limit) {
    console.log(`⛔ 이번 달 AI 사용 한도(${limit.toLocaleString()}원)를 넘을 수 있어 진행하지 않습니다. 지금까지 ${money(spent)}, 이번 작업 최대 ${money(usdHigh)}. 비용은 나가지 않았습니다.`);
    return false;
  }
  return true;
}

export function monthSpend(): number {
  if (!fs.existsSync(USAGE_FILE)) return 0;
  const month = new Date().toISOString().slice(0, 7);
  return fs
    .readFileSync(USAGE_FILE, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { at: string; usd: number })
    .filter((e) => e.at.startsWith(month))
    .reduce((sum, e) => sum + e.usd, 0);
}
