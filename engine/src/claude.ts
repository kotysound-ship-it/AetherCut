import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import Anthropic from "@anthropic-ai/sdk";
import { ENGINE_DIR, WORKSPACE_DIR } from "./paths.js";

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
  console.log(`   이번 달 지금까지 사용: ${money(monthSpend())}\n`);
  if (opts.autoYes) return true;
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
