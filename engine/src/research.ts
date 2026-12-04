import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { askStructured } from "./claude.js";
import { ENGINE_DIR, WORKSPACE_DIR } from "./paths.js";
import { cleanName, createProject } from "./project.js";

// ① 소재 발굴 (CLAUDE.md §3·§4)
// YouTube Data API v3(무료, 하루 10,000단위)로 최근 인기 숏츠를 모은 뒤
// "채널 크기 대비 조회수"가 높은 영상(작은 채널이 터진 것)을 골라 AI가 후보 소재로 정리한다.
// 사용량: 검색 1페이지 = 100단위, 영상·채널 정보 = 50개당 1단위 → 한 번 조사 ≈ 200단위.
const API = "https://www.googleapis.com/youtube/v3";
const ENV_FILE = path.resolve(ENGINE_DIR, "..", ".env");
export const RESEARCH_DIR = path.join(WORKSPACE_DIR, "research");
const MAX_SHORT_SECONDS = 180; // 숏츠 최대 길이(3분)
const MIN_VIEWS = 10_000; // 이보다 적으면 우연일 가능성이 커서 뺀다
const MIN_SUBS = 100; // 구독자 수가 아주 작을 때 비율이 튀지 않게 바닥값

function apiKey(): string {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const key = process.env.YOUTUBE_API_KEY?.trim();
  if (!key) {
    throw new Error(
      "YouTube API 키가 없습니다. AetherCut 폴더의 .env 파일에 YOUTUBE_API_KEY=키 를 적어 주세요. (발급 방법: README의 'YouTube 키 만들기')",
    );
  }
  return key;
}

export async function yt<T>(endpoint: string, params: Record<string, string>): Promise<T> {
  // 키는 주소(URL)가 아니라 요청 머리글(header)로 보낸다 → 기록에 남지 않게.
  const res = await fetch(`${API}/${endpoint}?${new URLSearchParams(params)}`, {
    headers: { "X-goog-api-key": apiKey() },
  });
  if (!res.ok) {
    const body = await res.text();
    if (res.status === 403 && body.includes("quota")) {
      throw new Error("오늘 YouTube 조회 한도를 다 썼습니다. 내일(미국 서부 시간 자정 이후) 다시 실행해 주세요.");
    }
    if (res.status === 400 && body.includes("API key not valid")) {
      throw new Error("YouTube API 키가 올바르지 않습니다. .env 를 확인해 주세요.");
    }
    if (res.status === 403 && body.includes("has not been used")) {
      throw new Error("Google Cloud에서 'YouTube Data API v3'를 아직 켜지 않았습니다. README의 키 만들기 3번을 확인해 주세요.");
    }
    throw new Error(`YouTube 오류 (${res.status}): ${body.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

/** "PT1M5S" → 65 */
function isoSeconds(iso: string): number {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
  if (!m) return Infinity;
  const [, d, h, mi, s] = m.map((x) => Number(x ?? 0));
  return d! * 86400 + h! * 3600 + mi! * 60 + s!;
}

export type Found = {
  id: string;
  url: string;
  title: string;
  channel: string;
  channelId: string;
  publishedAt: string;
  days: number;
  seconds: number;
  views: number;
  likes: number | null;
  comments: number | null;
  subs: number | null; // 비공개면 null
  ratio: number; // 조회수 ÷ 구독자 수
  perDay: number; // 하루 평균 조회수
};

function chunks<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/** 최근 days일 안에 올라온 숏츠를 검색어로 모은다(무료). */
export async function searchShorts(keyword: string, days: number, pages = 2): Promise<Found[]> {
  const after = new Date(Date.now() - days * 86400_000).toISOString();
  const ids: string[] = [];
  let pageToken = "";
  for (let p = 0; p < pages; p++) {
    type S = { items: { id: { videoId?: string } }[]; nextPageToken?: string };
    const r = await yt<S>("search", {
      part: "id",
      type: "video",
      q: keyword,
      order: "viewCount",
      videoDuration: "short", // 4분 미만
      publishedAfter: after,
      regionCode: "KR",
      relevanceLanguage: "ko",
      maxResults: "50",
      ...(pageToken ? { pageToken } : {}),
    });
    ids.push(...r.items.map((i) => i.id.videoId).filter((x): x is string => Boolean(x)));
    if (!r.nextPageToken) break;
    pageToken = r.nextPageToken;
  }
  const unique = [...new Set(ids)];

  type V = {
    items: {
      id: string;
      snippet: { title: string; channelTitle: string; channelId: string; publishedAt: string };
      contentDetails: { duration: string };
      statistics: { viewCount?: string; likeCount?: string; commentCount?: string };
    }[];
  };
  const videos: V["items"] = [];
  for (const c of chunks(unique, 50)) {
    videos.push(...(await yt<V>("videos", { part: "snippet,contentDetails,statistics", id: c.join(",") })).items);
  }

  type C = { items: { id: string; statistics: { subscriberCount?: string; hiddenSubscriberCount: boolean } }[] };
  const subs = new Map<string, number | null>();
  for (const c of chunks([...new Set(videos.map((v) => v.snippet.channelId))], 50)) {
    for (const ch of (await yt<C>("channels", { part: "statistics", id: c.join(",") })).items) {
      subs.set(ch.id, ch.statistics.hiddenSubscriberCount ? null : Number(ch.statistics.subscriberCount ?? 0));
    }
  }

  const now = Date.now();
  return videos
    .map((v): Found => {
      const views = Number(v.statistics.viewCount ?? 0);
      const s = subs.get(v.snippet.channelId) ?? null;
      const days = Math.max(1, (now - Date.parse(v.snippet.publishedAt)) / 86400_000);
      const num = (x?: string) => (x === undefined ? null : Number(x));
      return {
        id: v.id,
        url: `https://www.youtube.com/shorts/${v.id}`,
        title: v.snippet.title,
        channel: v.snippet.channelTitle,
        channelId: v.snippet.channelId,
        publishedAt: v.snippet.publishedAt,
        days: Math.round(days),
        seconds: isoSeconds(v.contentDetails.duration),
        views,
        likes: num(v.statistics.likeCount),
        comments: num(v.statistics.commentCount),
        subs: s,
        ratio: s === null ? 0 : views / Math.max(s, MIN_SUBS),
        perDay: Math.round(views / days),
      };
    })
    .filter((f) => f.seconds <= MAX_SHORT_SECONDS && f.views >= MIN_VIEWS)
    .sort((a, b) => b.ratio - a.ratio || b.perDay - a.perDay);
}

// ── AI 정리
const Candidate = z.object({
  topic: z.string().describe("소재 이름. 프로젝트 이름으로 쓰므로 공백 포함 20자 이내"),
  angle: z.string().describe("이 소재를 어떻게 풀지 한 문장"),
  score: z.number().describe("예상 반응 점수 0~100. 채널 대비 조회수·최근성·재현 가능성 기준"),
  why: z.string().describe("왜 될 것 같은지 근거 2~3문장. 데이터(배수·조회수·일수)를 인용. V번호 대신 채널 규모·숫자로 설명"),
  refs: z.array(z.string()).describe("근거가 된 영상 번호(목록의 V번호, 예: V3) 2~3개"),
  shooting: z.string().describe("촬영 필요 여부와 난이도. 예: '직접 촬영 필요 · 쉬움', '스톡 영상 가능 · 보통'"),
  hours: z.string().describe("예상 제작 시간. 예: 1~2시간"),
  saturated: z.boolean().describe("이미 비슷한 영상이 많아 포화된 소재인지"),
  differentiation: z.string().describe("포화된 경우 차별화 포인트, 아니면 빈 문자열"),
});
const ResearchResult = z.object({
  summary: z.string().describe("이번 검색 결과에서 보이는 전체 경향 2~3문장"),
  candidates: z.array(Candidate).describe("후보 소재 5~10개, 점수 높은 순"),
});
type ResearchT = z.infer<typeof ResearchResult>;

const SYSTEM = `당신은 한국어 숏폼(YouTube Shorts·Instagram Reels) 기획자입니다.
최근 인기 숏츠 데이터를 보고, 사용자가 직접 만들 수 있는 소재 후보를 제안합니다.

판단 기준
- 조회수가 큰 것보다 "채널 크기 대비 조회수(배수)"가 큰 것을 우선합니다. 작은 채널이 터진 소재가 재현 가능성이 높습니다.
- 유명인·대형 채널 효과, 방송·영화 클립, 저작권 음악 의존, 사건·사고 화제성으로 뜬 영상은 재현하기 어려우니 점수를 낮춥니다.
- 연예인·유명인 이름이나 방송 화제성에 기대는 소재는 후보로 내지 않습니다(초상·이름 사용과 저작권 위험, 재현성 낮음). 그런 영상에서 배울 형식(예: 2분 전자레인지 한 끼)만 다른 후보의 근거로 씁니다.
- 영상 하나를 베끼지 말고, 여러 영상에서 보이는 공통 패턴(형식·주제·훅)을 소재로 묶습니다.
- 근거에는 실제 숫자(배수, 조회수, 업로드 후 일수)를 인용합니다. 데이터에 없는 사실을 지어내지 않습니다.
- 건강·의학·금융처럼 사실 확인이 필요한 소재는 그 점을 근거에 적습니다.
- 비슷한 영상이 많으면 saturated=true 로 두고 차별화 포인트를 제안합니다.`;

const fmt = (n: number) =>
  n >= 10_000 ? `${(n / 10_000).toFixed(n >= 100_000 ? 0 : 1)}만` : n.toLocaleString("ko-KR");

export type SavedResearch = ResearchT & {
  keyword: string;
  days: number;
  createdAt: string;
  videos: Found[];
  request: string;
};

function researchFolder(keyword: string): string {
  return path.join(RESEARCH_DIR, cleanName(keyword));
}

export async function runResearch(keyword: string, days: number, request: string, autoYes: boolean) {
  console.log(`🔎 YouTube에서 최근 ${days}일 "${keyword}" 숏츠를 모으는 중… (무료)`);
  const found = await searchShorts(keyword, days);
  if (found.length === 0) {
    throw new Error("조건에 맞는 숏츠가 없습니다. 검색어를 넓히거나 기간을 늘려 보세요. 예: 60");
  }
  const withSubs = found.filter((f) => f.subs !== null);
  console.log(`   숏츠 ${found.length}개 (조회수 ${fmt(MIN_VIEWS)} 이상, 3분 이하)를 찾았습니다.`);

  const top = withSubs.slice(0, 40);
  const table = top
    .map(
      (f, i) =>
        `V${i + 1} | ${f.title.replace(/\s+/g, " ")} | 채널 ${f.channel} 구독 ${fmt(f.subs!)} | 조회 ${fmt(f.views)} | 배수 ${f.ratio.toFixed(1)} | ${f.days}일 전 | ${f.seconds}초 | 좋아요 ${f.likes ?? "?"} 댓글 ${f.comments ?? "?"}`,
    )
    .join("\n");
  const userText = [
    `검색어: ${keyword}`,
    `기간: 최근 ${days}일, 한국 지역, 3분 이하`,
    request ? `추가 요청: ${request}` : "",
    "",
    "<영상 목록> (배수 = 조회수 ÷ 구독자 수, 높은 순)",
    table,
    "</영상 목록>",
  ]
    .filter((x) => x !== "")
    .join("\n");

  const result = await askStructured<ResearchT>({
    what: "소재 후보 정리(5~10개)",
    system: SYSTEM,
    userText,
    schema: ResearchResult,
    outputLow: 1500,
    outputHigh: 4000,
    project: `research:${cleanName(keyword)}`,
    stage: "01_research",
    autoYes,
    waitingMessage: "🧠 후보 소재를 정리하는 중… (20~60초)",
  });
  if (!result) return null;

  // 근거 영상 번호(V3)를 실제 영상으로 바꾸고, 없는 번호는 버린다.
  const saved: SavedResearch = {
    keyword,
    days,
    request,
    createdAt: new Date().toISOString(),
    summary: result.summary,
    candidates: result.candidates
      .map((c) => ({ ...c, score: Math.round(Math.min(100, Math.max(0, c.score))) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 10),
    videos: top,
  };
  const dir = researchFolder(keyword);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "research.json"), JSON.stringify(saved, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "research.md"), renderResearch(saved));
  return { saved, dir };
}

function refVideos(s: SavedResearch, refs: string[]): Found[] {
  return refs
    .map((r) => s.videos[Number(r.replace(/\D/g, "")) - 1])
    .filter((v): v is Found => Boolean(v));
}

function videoLine(v: Found): string {
  return `[${v.title.replace(/[\[\]]/g, "")}](${v.url}) — ${v.channel}(구독 ${fmt(v.subs ?? 0)}) · 조회 ${fmt(v.views)} · **${v.ratio.toFixed(1)}배** · ${v.days}일 전`;
}

function candidateBlock(s: SavedResearch, i: number): string[] {
  const c = s.candidates[i]!;
  return [
    `### ${i + 1}. ${c.topic} — ${c.score}점`,
    "",
    `- **풀어갈 방향**: ${c.angle}`,
    `- **근거**: ${c.why}`,
    `- **촬영·난이도**: ${c.shooting} · 예상 제작 ${c.hours}`,
    ...(c.saturated ? [`- **포화된 소재** → 차별화: ${c.differentiation}`] : []),
    "- **레퍼런스**",
    ...refVideos(s, c.refs).map((v) => `  - ${videoLine(v)}`),
    "",
  ];
}

export function renderResearch(s: SavedResearch): string {
  return [
    `# ① 소재 발굴 — "${s.keyword}"`,
    "",
    `최근 ${s.days}일 · 한국 · 3분 이하 숏츠 기준 · ${s.createdAt.slice(0, 10)} 조사`,
    "",
    "**배수** = 조회수 ÷ 채널 구독자 수. 클수록 작은 채널에서 터진 영상(따라 하기 쉬운 소재)입니다.",
    "",
    `> ${s.summary}`,
    "",
    "## 후보 소재",
    "",
    ...s.candidates.flatMap((_, i) => candidateBlock(s, i)),
    "## 고르기",
    "",
    `\`npm run choose -- "${s.keyword}" 번호\` → 그 소재로 새 프로젝트를 만듭니다.`,
    "",
    "## 참고: 배수 높은 영상 상위 15개",
    "",
    ...s.videos.slice(0, 15).map((v, i) => `${i + 1}. ${videoLine(v)}`),
    "",
  ]
    .filter((l, i, a) => !(l === "" && a[i - 1] === ""))
    .join("\n");
}

export function loadResearch(keyword: string): SavedResearch {
  const file = path.join(researchFolder(keyword), "research.json");
  if (!fs.existsSync(file)) {
    throw new Error(`"${keyword}" 조사 결과가 없습니다. 먼저: npm run research -- "${keyword}"`);
  }
  return JSON.parse(fs.readFileSync(file, "utf8")) as SavedResearch;
}

/** 후보 하나를 골라 프로젝트를 만들고 01_research.md 를 채운다(스크립트 단계가 참고함). */
export function chooseCandidate(keyword: string, no: number) {
  const s = loadResearch(keyword);
  const c = s.candidates[no - 1];
  if (!c) throw new Error(`1~${s.candidates.length} 사이 번호를 적어 주세요.`);
  const { dir, created } = createProject(c.topic);
  const md = [
    `# ① 소재 발굴 — ${c.topic}`,
    "",
    `검색어 "${s.keyword}" · 최근 ${s.days}일 조사(${s.createdAt.slice(0, 10)})에서 ${no}번 후보를 골랐습니다.`,
    "",
    ...candidateBlock(s, no - 1).map((l) => l.replace(/^### \d+\. /, "## ")),
  ].join("\n");
  fs.writeFileSync(path.join(dir, "01_research.md"), md + "\n");
  const metaFile = path.join(dir, "project.json");
  const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  meta.research = { keyword: s.keyword, candidate: no, score: c.score };
  meta.stage = Math.max(meta.stage ?? 1, 2);
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2) + "\n");
  return { dir, created, candidate: c };
}
