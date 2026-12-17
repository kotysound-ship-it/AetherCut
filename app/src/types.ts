// 메인 프로세스(electron/main.mjs)가 넘겨주는 데이터 모양

export type StepStatus = "done" | "todo" | "skipped";
export type Step = { key: string; label: string; status: StepStatus };

/** 6-1 구글 계정 동기화 */
export type SyncState = { signedIn: boolean; email: string; lastSync: number | null; syncing: boolean; error: string; configured: boolean; changed?: boolean; mobile?: string; inbox?: string; inboxFolder?: string };
export type CloudProject = { id: string; folder: string; name: string; size: number; updatedAt: string; device: string };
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

export type BrollPick = { cut: number; query: string; file: string; lowRes: boolean; aiMatch?: boolean; author: string; provider?: string; sourceId?: number; from?: number; duration: number };

export type RenderedCut = { index: number; start: number; end: number; src: string | null; transition: string; overlay: string; cut?: number; from?: number };
export type RenderedLine = { start: number; end: number; audio: string | null; subtitle: string[]; highlight: string; voiceSec?: number };

/** 4-2b 직접 편집(engine/src/timeline.ts 와 같은 모양) */
export type TlClip = { cut: number; start: number; end: number; from?: number };
export type TlLine = { start: number; end: number; subtitle: string[] };
export type TimelineEdit = { version: 1; savedAt?: string; base: { lines: number; total: number; voice: number[] }; clips: TlClip[]; lines: TlLine[] };
export type RenderedProps = {
  totalSeconds: number;
  cuts: RenderedCut[];
  lines: RenderedLine[];
  bgm: { src: string; volume: number; song?: string; start?: number; auto?: boolean } | null;
  style: { name: string };
};

export type ScriptLine = { section: string; text: string; highlight: string };
export type Script = { selected: number; versions: { label: string; hook_type: string; lines: ScriptLine[] }[] };

export type Project = {
  dir: string;
  meta: {
    name: string;
    template?: string;
    bgm?: { title: string; credit: string };
    voice?: { name: string; provider?: string; id?: string; settings?: { speed: number } };
    look?: { voice?: boolean; preset?: string };
    sound?: { bgm?: boolean; bgmVolume?: number; platform?: Platform; bgmStart?: number };
    footage?: { keepAudio?: boolean };
    skipped?: { reference?: boolean };
    anim3d?: boolean; // 영상 전체를 AI 3D 애니메이션으로
    anim?: { model?: AnimModel };
  };
  script: Script | null;
  storyboard: { totalSeconds: number; cuts: BoardCut[] } | null;
  broll: BrollPick[] | null;
  narration: { commercial?: boolean; lines: { line: number; commercial?: boolean; plan?: string }[] } | null;
  props: RenderedProps | null;
  final: string | null;
  finalAt: number;
  upload: string | null;
  research: string | null;
  music: { query: string; list: MusicCandidate[] } | null;
  mine: Clip[];
  timeline: TimelineEdit | null;
  autoProps: RenderedProps | null; // 직접 편집 전 자동 배치(원래대로)
  mix?: MixReport | null; // 개선 #22 소리 미터(렌더할 때 잼)
  assistant: AssistTurn[]; // 4-4 AI 도우미 대화(assistant.jsonl)
  refs: { name: string; rel: string }[]; // 첨부한 참고 이미지(AI 3D·AI 도우미)
  animPlan: { summary: string; characters: string[] } | null;
  bubbles: { cut: number; text: string; sourceId: number }[]; // 3D 컷 말풍선에 얹은 글자(개선 #13)
  steps: Step[];
};

export type Clip = { id: string; name: string; file: string; duration: number; width: number; height: number; frames: { t: number; file: string }[]; description?: string };
export type MusicCandidate = { no: number; name: string; username: string; duration: number; preview: string; tags: string[] };
export type TypecastVoice = { no: number; id: string; name: string; gender: string; age: string; uses: string; preview?: string };
export type GoogleVoice = { no: number; id: string; name: string; gender: string };
export type TemplateInfo = { id: string; name: string; kind: string; error?: string };
export type ResearchCandidate = { topic: string; angle: string; score: number; why: string; saturated: boolean; differentiation?: string; shooting?: string };
export type AnimModel = "omni" | "seedance" | "kling" | "minimax";
/** engine/src/anim.ts MODELS 와 같은 값(화면 표시·예상 비용용) */
export const ANIM_MODELS: Record<AnimModel, { label: string; usdPerSec: number; min: number; key: "GEMINI_API_KEY" | "FAL_KEY" }> = {
  omni: { label: "Gemini Omni Flash 720p", usdPerSec: 0.0695, min: 3, key: "GEMINI_API_KEY" },
  seedance: { label: "Seedance 2.5 Flash 720p", usdPerSec: 0.3024, min: 4, key: "FAL_KEY" },
  kling: { label: "Kling 3 Pro", usdPerSec: 0.112, min: 3, key: "FAL_KEY" },
  minimax: { label: "MiniMax H3 768P", usdPerSec: 0.06, min: 5, key: "FAL_KEY" },
};
export type Settings = {
  anim?: { model?: AnimModel };
  monthLimitKrw?: number | null;
  defaults?: { preset?: "vlog" | "minimal" | "punchy"; voice?: boolean; voiceProfile?: Project["meta"]["voice"] | null };
};
export type KeyInfo = { name: string; label: string; use: string; url?: string; important?: boolean; where: "keychain" | "env" | "none"; tail: string };
export type AssistAction = { kind: string; arg: string; line: number; text: string; highlight: string; why: string };
export type AssistTurn = { at: string; role: "user" | "assistant"; text: string; actions?: AssistAction[] };
export type PromptPreset = { label: string; text: string };
export type UpdateState = {
  status: "idle" | "dev" | "checking" | "none" | "available" | "downloading" | "preparing" | "ready" | "error";
  current: string;
  latest: { version: string; notes?: string[]; date?: string; size?: number } | null;
  progress: number;
  error: string | null;
  checkedAt: number | null;
};
export type ProjectSpend = { id: string; name: string; isProject: boolean; total: number; month: number; calls: number; stages: Record<string, number>; last: string };
export type EngineMsg = { id: number; line?: string; stream?: "out" | "err"; lines?: string[]; code?: number };

declare global {
  interface Window {
    aether: {
      listProjects(): Promise<ProjectSummary[]>;
      loadProject(dir: string): Promise<Project>;
      monthSpend(): Promise<number>;
      projectSpend(): Promise<ProjectSpend[]>;
      audioPeaks(dir: string, rel: string): Promise<{ rate: number; peaks: number[] }>;
      saveTimeline(dir: string, data: TimelineEdit | null): Promise<boolean>;
      getPrompts(): Promise<PromptPreset[]>;
      savePrompts(list: PromptPreset[]): Promise<PromptPreset[]>;
      getSettings(): Promise<Settings>;
      saveSettings(s: Settings): Promise<Settings>;
      keyStatus(): Promise<KeyInfo[]>;
      setKey(name: string, value: string): Promise<void>;
      removeKey(name: string): Promise<void>;
      importKeys(): Promise<number>;
      importKeyFile(): Promise<number | null>;
      workspaceInfo(): Promise<{ path: string; isDefault: boolean }>;
      openLicenses(which: "notice" | "folder"): Promise<string>;
      appVersion(): Promise<string>;
      updateState(): Promise<UpdateState>;
      checkUpdate(): Promise<UpdateState>;
      downloadUpdate(): Promise<UpdateState>;
      applyUpdate(): Promise<void>;
      onUpdate(fn: (s: UpdateState) => void): () => void;
      openWorkspace(): Promise<string>;
      chooseWorkspace(): Promise<boolean>;
      resetWorkspace(): Promise<void>;
      openKeyPage(name: string): Promise<void>;
      run(args: string[]): Promise<number>;
      answer(id: number, yes: boolean): Promise<void>;
      cancel(id: number): Promise<void>;
      onEngine(fn: (kind: "line" | "approve" | "done", msg: EngineMsg) => void): () => void;
      workspaceJson<T = unknown>(rel: string): Promise<T | null>;
      workspaceList(rel: string): Promise<{ name: string; dir: boolean }[]>;
      pickVideos(): Promise<string[]>;
      pickReference(): Promise<string | null>;
      pickScriptFile(): Promise<string | null>;
      pathForFile(file: File): string;
      pickImages(): Promise<string[]>;
      addRefs(dir: string, paths: string[]): Promise<string[]>;
      removeRef(dir: string, name: string): Promise<boolean>;
      syncStatus(): Promise<SyncState>;
      signIn(): Promise<SyncState>;
      signOut(): Promise<SyncState>;
      syncNow(): Promise<SyncState>;
      clearInbox(): Promise<void>;
      revealProject(dir: string, ...rel: string[]): Promise<unknown>;
      onSync(fn: (s: SyncState) => void): () => void;
      cloudList(): Promise<CloudProject[]>;
      cloudUpload(folder: string): Promise<CloudProject[]>;
      cloudDownload(id: string): Promise<string>;
      cloudDelete(id: string): Promise<CloudProject[]>;
      onCloudProgress(fn: (p: { msg: string }) => void): () => void;
    };
  }
}

/** 프로젝트 안 파일을 화면에서 재생할 주소 */
export const media = (dir: string, rel: string) =>
  `aether-media://project/${encodeURIComponent(dir)}/${rel.split("/").map(encodeURIComponent).join("/")}`;

export const sec = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

/** 개선 #22: 업로드 플랫폼별 최종 소리 크기(engine/src/mix.ts 와 같은 값) */
export const PLATFORMS = {
  youtube: { label: "유튜브 쇼츠", lufs: -14, tp: -1 },
  reels: { label: "인스타 릴스", lufs: -12, tp: -1 },
  tiktok: { label: "틱톡", lufs: -12, tp: -1 },
  all: { label: "여러 곳 함께", lufs: -14, tp: -1 },
} as const;
export type Platform = keyof typeof PLATFORMS;
export type MixLevel = { lufs: number | null; peak: number | null; levels: number[] };
export type MixReport = {
  at: string;
  platform: Platform;
  target: { lufs: number; tp: number };
  sources: ({ key: "voice" | "bgm" | "original"; label: string } & MixLevel)[];
  before: MixLevel;
  after: MixLevel;
  gainDb: number;
};
