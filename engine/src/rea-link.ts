import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { askStructured } from "./claude.js";
import { ffmpeg } from "./ffbin.js";
import { cleanName } from "./project.js";
import { ReaAi } from "./rea-ai.js";
import { REFERENCES_DIR, renderOutline, type Analysis, type Cut } from "./rea.js";
import { yt } from "./research.js";

/**
 * 개선 #9: 레퍼런스를 링크로 넣기 — 영상은 내려받지 않는다(2026-12-04 사용자 결정, 플랫폼 약관).
 * 공식으로 받을 수 있는 정보만 쓴다:
 *  - YouTube(Shorts 포함): YouTube Data API(제목·길이·설명·태그·조회수·썸네일)
 *  - TikTok: 공식 oEmbed(제목·만든 사람·썸네일)
 *  - Instagram: 공식 조회에 별도 승인이 필요 → 링크와 사용자가 적은 한 줄 설명만
 * 이 정보와 썸네일 그림을 Claude에게 보여 컷 길이·말 빠르기·자막 위치·구성을 "추정"하게 하고(유료, 승인 후),
 * 파일 분석과 같은 모양(analysis.json)으로 저장해 템플릿 만들기(template-make)가 그대로 쓰게 한다.
 */

type Platform = "youtube" | "tiktok" | "instagram";
const run = promisify(execFile);

export function parseLink(url: string): { platform: Platform; id: string | null } {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new Error("링크 모양이 맞지 않습니다. 영상 주소 전체(https://…)를 붙여 넣어 주세요.");
  }
  const host = u.hostname.replace(/^www\.|^m\./, "");
  if (host === "youtu.be") return { platform: "youtube", id: u.pathname.slice(1).split("/")[0] || null };
  if (host.endsWith("youtube.com")) {
    const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/);
    return { platform: "youtube", id: m?.[1] ?? u.searchParams.get("v") };
  }
  if (host.endsWith("tiktok.com")) return { platform: "tiktok", id: null };
  if (host.endsWith("instagram.com")) return { platform: "instagram", id: null };
  throw new Error("YouTube·TikTok·Instagram 링크만 넣을 수 있어요.");
}

/** ISO 8601 길이(PT1M5S) → 초 */
const isoSeconds = (d: string) => {
  const m = d.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?/);
  return m ? Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0) : 0;
};

type Meta = { title: string; channel: string; description: string; tags: string[]; views: number | null; seconds: number | null; thumbnail: string | null };

async function fetchMeta(url: string, platform: Platform, id: string | null): Promise<Meta> {
  if (platform === "youtube") {
    if (!id) throw new Error("YouTube 링크에서 영상 번호를 찾지 못했습니다.");
    type R = { items: { snippet: { title: string; channelTitle: string; description: string; tags?: string[]; thumbnails: Record<string, { url: string }> }; contentDetails: { duration: string }; statistics: { viewCount?: string } }[] };
    const r = await yt<R>("videos", { part: "snippet,contentDetails,statistics", id });
    const v = r.items[0];
    if (!v) throw new Error("이 YouTube 영상을 찾지 못했습니다(비공개·삭제됐을 수 있어요).");
    const t = v.snippet.thumbnails;
    return {
      title: v.snippet.title,
      channel: v.snippet.channelTitle,
      description: v.snippet.description.slice(0, 800),
      tags: (v.snippet.tags ?? []).slice(0, 15),
      views: v.statistics.viewCount ? Number(v.statistics.viewCount) : null,
      seconds: isoSeconds(v.contentDetails.duration) || null,
      thumbnail: (t.maxres ?? t.standard ?? t.high ?? t.medium ?? t.default)?.url ?? null,
    };
  }
  if (platform === "tiktok") {
    const res = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`);
    if (!res.ok) throw new Error("TikTok 영상 정보를 받지 못했습니다(비공개·삭제됐을 수 있어요).");
    const j = (await res.json()) as { title?: string; author_name?: string; thumbnail_url?: string };
    return { title: j.title ?? "", channel: j.author_name ?? "", description: "", tags: [], views: null, seconds: null, thumbnail: j.thumbnail_url ?? null };
  }
  return { title: "", channel: "", description: "", tags: [], views: null, seconds: null, thumbnail: null };
}

/** 썸네일(공식 정보에 들어 있는 그림)을 잠깐 받아 JPEG로 바꿔 AI에게 보여 주고 바로 지운다 */
async function thumbnailJpeg(src: string | null): Promise<string | null> {
  if (!src) return null;
  try {
    const res = await fetch(src);
    if (!res.ok) return null;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aether-thumb-"));
    const raw = path.join(dir, "thumb");
    fs.writeFileSync(raw, Buffer.from(await res.arrayBuffer()));
    const out = path.join(dir, "thumb.jpg");
    const { bin, env } = ffmpeg();
    await run(bin, ["-y", "-v", "error", "-i", raw, "-vf", "scale='min(720,iw)':-2", "-frames:v", "1", out], { env });
    fs.rmSync(raw, { force: true });
    return out;
  } catch {
    return null;
  }
}

const Estimate = z.object({
  seconds: z.number().describe("영상 길이(초). 알려 준 길이가 있으면 그 값"),
  cuts: z.object({
    averageSeconds: z.number().describe("컷 평균 길이(초) 추정"),
    shortestSeconds: z.number(),
    longestSeconds: z.number(),
  }),
  speech: z.object({
    hasVoice: z.boolean().describe("말(나레이션·사람 목소리)이 있을 것 같은지"),
    syllablesPerSecond: z.number().describe("말 빠르기: 1초에 한국어 몇 글자(보통 5~7)"),
    firstWordAt: z.number().describe("첫 말이 나오는 시각(초)"),
  }),
  captions: z.object({
    position: z.enum(["위", "가운데", "아래"]),
    centerY: z.number().describe("말 자막 가운데 높이: 화면 위에서부터 비율 0~1"),
    lines: z.number().int().describe("자막 줄 수 1~3"),
    charsPerLine: z.number().int().describe("한 줄 글자 수(띄어쓰기 빼고)"),
    unit: z.enum(["word", "phrase", "sentence"]).describe("자막이 바뀌는 단위"),
    titleAtStart: z.boolean().describe("첫 1초 안에 큰 제목 문구가 뜨는지"),
  }),
  ai: ReaAi.omit({ shots: true }),
  confidence: z.string().describe("이 추정을 얼마나 믿을 수 있는지와 이유, 한국어 한 문장"),
});

const SYSTEM = `당신은 한국어 숏폼(YouTube Shorts·Instagram Reels·TikTok) 편집 분석가입니다.
영상 파일은 볼 수 없고, 공식으로 받은 정보(제목·길이·설명·태그·조회수)와 썸네일 그림, 사용자의 한 줄 설명만 있습니다.
이것으로 이 영상의 편집 형식(컷 길이, 말 빠르기, 자막 위치·단위, 구성, 훅, 스타일)을 그럴듯하게 추정합니다.
- 숏폼 일반 경향과 썸네일·제목에서 보이는 단서를 근거로, 모르면 무난한 값을 고릅니다.
- 원문 제목·설명·대사를 그대로 옮기지 말고 일반 규칙으로 씁니다. 사람이 보이면 '사람'으로만 쓰고 누구인지 추정하지 않습니다.
- 구성(structure)의 시간은 영상 길이 안에서 정합니다.`;


export type LinkEstimate = z.infer<typeof Estimate>;
/** 공식 정보 + AI 추정값 → 파일 분석과 같은 모양(analysis.json) */
export function buildLinkAnalysis(x: { url: string; platform: Platform; meta: Meta; memo: string; est: LinkEstimate; refName: string }): Analysis {
  const { url, platform, meta, memo, est, refName } = x;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const seconds = meta.seconds ?? Math.max(5, est.seconds);
  const avg = Math.max(0.4, est.cuts.averageSeconds);
  const n = Math.max(1, Math.round(seconds / avg));
  const cuts: Cut[] = Array.from({ length: n }, (_, i) => ({ index: i + 1, start: r2((seconds * i) / n), end: r2((seconds * (i + 1)) / n), duration: r2(seconds / n) }));
  const unitSec = est.captions.unit === "word" ? 0.6 : est.captions.unit === "phrase" ? 1.3 : 2.6;
  const capY = Math.min(0.92, Math.max(0.08, est.captions.centerY));
  const capH = 0.045 * Math.max(1, est.captions.lines);
  return {
    name: refName,
    createdAt: new Date().toISOString(),
    sourceKind: "link",
    link: { url, platform, title: meta.title, channel: meta.channel, description: meta.description, views: meta.views, memo },
    source: { file: url, duration: seconds, width: 1080, height: 1920, fps: 30, hasAudio: est.speech.hasVoice },
    cuts,
    stats: {
      count: n,
      average: r2(seconds / n),
      median: r2(seconds / n),
      shortest: r2(Math.min(est.cuts.shortestSeconds, avg)),
      longest: r2(Math.max(est.cuts.longestSeconds, avg)),
      perMinute: r2((n / seconds) * 60),
      over3s: est.cuts.longestSeconds > 3 ? 1 : 0,
    },
    speech: est.speech.hasVoice
      ? {
          locale: "ko-KR",
          words: [],
          pauses: [],
          text: "",
          stats: {
            words: 0,
            firstWordAt: est.speech.firstWordAt,
            speakingSeconds: seconds * 0.85,
            coverage: 0.85,
            syllablesPerSecond: est.speech.syllablesPerSecond,
            pauses: 0,
            averagePause: 0,
            longestPause: 0,
            pausesMeasured: false,
            confidence: null,
          },
        }
      : null,
    captions: {
      interval: 0.5,
      items: [
        ...(est.captions.titleAtStart ? [{ start: 0, end: 1.5, text: "", lines: 1, x: 0.1, y: 0.35, w: 0.8, h: 0.08, lineHeight: 0.06, position: "가운데" as const, kind: "문구" as const }] : []),
        { start: 1, end: 1 + unitSec, text: "", lines: est.captions.lines, x: 0.1, y: capY - capH / 2, w: 0.8, h: capH, lineHeight: 0.04, position: est.captions.position, kind: "말 자막" as const },
      ],
      stats: {
        count: Math.round(seconds / unitSec),
        perMinute: Math.round(60 / unitSec),
        averageSeconds: unitSec,
        medianSeconds: unitSec,
        averageLines: est.captions.lines,
        averageCharsPerLine: est.captions.charsPerLine,
        maxCharsPerLine: est.captions.charsPerLine,
        coverage: 0.8,
        mainPosition: est.captions.position,
        mainCenterY: capY,
        lineHeight: 0.04,
        speechCaptions: Math.round(seconds / unitSec),
        phrases: est.captions.titleAtStart ? 2 : 0,
        offset: 0,
      },
    },
    ai: { ...est.ai, shots: [] },
  };
}

export async function analyzeLink(url: string, name: string | undefined, opts: { memo?: string; autoYes: boolean }): Promise<{ dir: string; analysis: Analysis } | null> {
  const { platform, id } = parseLink(url);
  const memo = (opts.memo ?? "").trim();
  if (platform === "instagram" && !memo) {
    throw new Error("Instagram은 공식 정보 조회가 막혀 있어요. 어떤 느낌의 영상인지 한 줄로 적어 주세요(예: 1초마다 컷이 바뀌는 빠른 정보형, 아래 노란 자막).");
  }
  console.log(`🔗 ${platform === "youtube" ? "YouTube" : platform === "tiktok" ? "TikTok" : "Instagram"} 링크의 공식 정보를 가져옵니다(영상은 내려받지 않음, 무료).`);
  const meta = await fetchMeta(url, platform, id);
  if (meta.title) console.log(`   "${meta.title}" · ${meta.channel}${meta.seconds ? ` · ${meta.seconds}초` : ""}${meta.views ? ` · 조회수 ${meta.views.toLocaleString()}` : ""}`);
  const thumb = await thumbnailJpeg(meta.thumbnail);

  const refName = cleanName(name || meta.title || `${platform} 레퍼런스`);
  let est: z.infer<typeof Estimate> | null;
  try {
    est = await askStructured({
      what: "링크 레퍼런스 형식 추정(제목·썸네일 보고)",
      system: SYSTEM,
      userText: [
        `플랫폼: ${platform}`,
        meta.title ? `제목: ${meta.title}` : "",
        meta.seconds ? `길이: ${meta.seconds}초` : "길이: 모름(숏폼이면 보통 15~60초)",
        meta.views ? `조회수: ${meta.views}` : "",
        meta.tags.length ? `태그: ${meta.tags.join(", ")}` : "",
        meta.description ? `설명(앞부분): ${meta.description}` : "",
        memo ? `사용자 설명: ${memo}` : "",
        thumb ? "위 그림은 이 영상의 썸네일입니다." : "썸네일 없음",
      ]
        .filter(Boolean)
        .join("\n"),
      schema: Estimate,
      outputLow: 900,
      outputHigh: 2000,
      project: `reference:${refName}`,
      stage: "rea_link",
      autoYes: opts.autoYes,
      waitingMessage: "AI가 링크 정보로 편집 형식을 추정하는 중…",
      ...(thumb ? { images: [{ label: "썸네일", file: thumb }] } : {}),
    });
  } finally {
    if (thumb) fs.rmSync(path.dirname(thumb), { recursive: true, force: true });
  }
  if (!est) return null;

  const analysis = buildLinkAnalysis({ url, platform, meta, memo, est, refName });
  const dir = path.join(REFERENCES_DIR, refName);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "analysis.json"), JSON.stringify(analysis, null, 2) + "\n");
  fs.writeFileSync(
    path.join(dir, "outline.md"),
    `> 링크 레퍼런스(영상은 내려받지 않음): ${url}\n> 아래 숫자는 공식 정보·썸네일을 보고 AI가 **추정**한 값입니다. ${est.confidence}\n\n` + renderOutline(analysis),
  );
  console.log(`✅ 추정 완료: 컷 평균 약 ${Math.max(0.4, est.cuts.averageSeconds).toFixed(1)}초 · ${est.speech.hasVoice ? `말 1초에 약 ${est.speech.syllablesPerSecond}글자` : "말 없음"} · 자막 ${est.captions.position} · 훅 "${est.ai.hook.method}"`);
  console.log(`   (추정값이라 파일 분석보다 덜 정확해요. ${est.confidence})`);
  return { dir, analysis };
}
