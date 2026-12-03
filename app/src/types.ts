// 메인 프로세스(electron/main.mjs)가 넘겨주는 데이터 모양

export type StepStatus = "done" | "todo" | "skipped";
export type Step = { key: string; label: string; status: StepStatus };

export type ProjectSummary = { dir: string; name: string; createdAt: string; updatedAt: number };

export type BoardCut = {
  index: number;
  line: number;
  section: string;
  start: number;
  end: number;
  visual: string;
  broll_en: string[];
  subtitle: string[];
  transition: string;
  text_overlay: string;
};

export type BrollPick = { cut: number; query: string; file: string; lowRes: boolean; aiMatch?: boolean; author: string };

export type RenderedCut = { index: number; start: number; end: number; src: string | null; transition: string; overlay: string };
export type RenderedLine = { start: number; end: number; audio: string | null; subtitle: string[]; highlight: string };
export type RenderedProps = {
  totalSeconds: number;
  cuts: RenderedCut[];
  lines: RenderedLine[];
  bgm: { src: string; volume: number } | null;
  style: { name: string };
};

export type ScriptLine = { section: string; text: string; highlight: string };
export type Script = { selected: number; versions: { label: string; hook_type: string; lines: ScriptLine[] }[] };

export type Project = {
  dir: string;
  meta: { name: string; template?: string; bgm?: { title: string; credit: string }; voice?: { name: string } };
  script: Script | null;
  storyboard: { totalSeconds: number; cuts: BoardCut[] } | null;
  broll: BrollPick[] | null;
  narration: unknown;
  props: RenderedProps | null;
  final: string | null;
  upload: string | null;
  steps: Step[];
};

declare global {
  interface Window {
    aether: {
      listProjects(): Promise<ProjectSummary[]>;
      loadProject(dir: string): Promise<Project>;
      monthSpend(): Promise<number>;
      audioPeaks(dir: string, rel: string): Promise<{ rate: number; peaks: number[] }>;
    };
  }
}

/** 프로젝트 안 파일을 화면에서 재생할 주소 */
export const media = (dir: string, rel: string) =>
  `aether-media://project/${encodeURIComponent(dir)}/${rel.split("/").map(encodeURIComponent).join("/")}`;

export const sec = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
