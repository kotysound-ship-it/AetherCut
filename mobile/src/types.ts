// Mac 앱이 올리는 mobile-index.json (app/electron/main.mjs mobileSummaries)
export type StepStatus = "done" | "todo" | "skipped";
export type MobileProject = {
  folder: string;
  name: string;
  createdAt: string;
  updatedAt: number;
  title: { main?: string; sub?: string } | null;
  template: string | null;
  steps: { key: string; label: string; status: StepStatus }[];
  script: { label: string; lines: { section: string; text: string; highlight: string }[] } | null;
  storyboard: { totalSeconds: number; cuts: { no: number; start: number; end: number; visual: string; subtitle: string }[] } | null;
  upload: string | null;
  finalAt: number;
  video: { id: string; size: number } | null;
};
export type MobileIndex = { version: 1; updatedAt: string; device: string; projects: MobileProject[] };
