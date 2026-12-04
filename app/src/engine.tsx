import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

/**
 * 4-2: 화면에서 엔진 명령을 실행한다.
 * - 한 번에 하나만 실행. 실행 기록은 작업 화면 아래 '진행 상황'에 줄 단위로 보인다.
 * - 유료 단계는 엔진이 예상 비용을 보여 준 뒤 멈추고, 여기서 승인 창을 띄운다(승인해야만 돈이 나간다).
 */
type Run = {
  id: number;
  label: string;
  lines: { line: string; err: boolean }[];
  state: "running" | "ok" | "fail" | "cancelled";
  approve: string[] | null;
};

type Ctx = {
  run: Run | null;
  busy: boolean;
  start: (args: string[], label: string) => Promise<boolean>;
  answer: (yes: boolean) => void;
  cancel: () => void;
  dismiss: () => void;
};

const EngineCtx = createContext<Ctx | null>(null);
export const useEngine = () => useContext(EngineCtx)!;

/** 엔진 오류 문구 속 터미널 명령(npm run …)을 앱의 단계 이름으로 바꾼다 */
const STEP_OF: Record<string, string> = {
  research: "소재", choose: "소재", script: "스크립트", pick: "스크립트", storyboard: "스토리보드",
  broll: "소스·음성", voice: "소스·음성", voices: "소스·음성", narrate: "소스·음성", music: "소스·음성", bgm: "소스·음성",
  "voice-off": "소스·음성", "voice-on": "소스·음성", footage: "소스·음성", render: "편집", upload: "업로드",
  rea: "레퍼런스", "template-make": "레퍼런스", "use-template": "레퍼런스", templates: "레퍼런스",
};
function appWords(line: string): string {
  return line
    .replace(/(먼저\s*)?npm run ([\w-]+)(\s+--\s+("[^"]*"|\S+))*(\s*(을|를|으로|로)\s*)?/g, (_m, _a, cmd: string) => `앱의 「${STEP_OF[cmd] ?? "해당"}」 단계에서 `)
    .replace(/\s{2,}/g, " ");
}

export function EngineProvider({ children, onFinish }: { children: ReactNode; onFinish: (args: string[], ok: boolean) => void }) {
  const [run, setRun] = useState<Run | null>(null);
  const waiters = useRef(new Map<number, { args: string[]; resolve: (ok: boolean) => void }>());
  const declined = useRef(new Set<number>());
  const finish = useRef(onFinish);
  finish.current = onFinish;

  useEffect(
    () =>
      window.aether.onEngine((kind, msg) => {
        setRun((r) => {
          if (!r || r.id !== msg.id) return r;
          if (kind === "line") {
            // 터미널용 안내(npm run …·open …)는 앱에서는 버튼으로 대신하므로 숨긴다
            // 단, 오류 줄은 절대 숨기지 않는다(개선 #4) — 터미널 명령 안내만 앱 말로 바꾼다
            const isErr = msg.stream === "err";
            if (!isErr && /npm run |^\s*(바로 보기|전체 보기|자세히 보기).*(open |npm )/.test(msg.line ?? "")) return r;
            const text = isErr ? appWords(msg.line ?? "") : (msg.line ?? "");
            const lines = [...r.lines, { line: text, err: isErr }].slice(-400);
            return { ...r, lines };
          }
          if (kind === "approve") return { ...r, approve: msg.lines ?? [] };
          if (kind === "done") {
            const state = declined.current.has(r.id) ? "cancelled" : msg.code === 0 ? "ok" : "fail";
            return { ...r, state, approve: null };
          }
          return r;
        });
        if (kind === "done") {
          const w = waiters.current.get(msg.id);
          waiters.current.delete(msg.id);
          const ok = msg.code === 0 && !declined.current.has(msg.id);
          if (w) {
            finish.current(w.args, ok);
            w.resolve(ok);
          }
        }
      }),
    [],
  );

  const start = useCallback(async (args: string[], label: string) => {
    let id: number;
    try {
      id = await window.aether.run(args);
    } catch (e) {
      setRun({ id: -1, label, lines: [{ line: (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""), err: true }], state: "fail", approve: null });
      return false;
    }
    setRun({ id, label, lines: [], state: "running", approve: null });
    return new Promise<boolean>((resolve) => waiters.current.set(id, { args, resolve }));
  }, []);

  const answer = useCallback(
    (yes: boolean) => {
      if (!run) return;
      if (!yes) declined.current.add(run.id);
      void window.aether.answer(run.id, yes);
      setRun((r) => (r ? { ...r, approve: null } : r));
    },
    [run],
  );

  const cancel = useCallback(() => {
    if (run?.state === "running") {
      declined.current.add(run.id);
      void window.aether.cancel(run.id);
    }
  }, [run]);

  const dismiss = useCallback(() => setRun((r) => (r && r.state !== "running" ? null : r)), []);

  // 잘 끝난 작업은 결과가 화면에 반영되므로 기록 창을 잠시 뒤 닫는다(오류·취소는 직접 닫을 때까지 둔다)
  useEffect(() => {
    if (run?.state !== "ok") return;
    const id = run.id;
    const t = setTimeout(() => setRun((r) => (r?.id === id && r.state === "ok" ? null : r)), 6000);
    return () => clearTimeout(t);
  }, [run?.state, run?.id]);

  return (
    <EngineCtx.Provider value={{ run, busy: run?.state === "running", start, answer, cancel, dismiss }}>
      {children}
    </EngineCtx.Provider>
  );
}

/** 작업 화면 아래에 붙는 진행 상황 + 승인 창 */
export function RunPanel() {
  const { run, answer, cancel, dismiss } = useEngine();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [run?.lines.length]);
  if (!run) return null;
  const head =
    run.state === "running" ? (run.approve ? "승인을 기다리는 중" : "진행 중") : run.state === "ok" ? "완료" : run.state === "cancelled" ? "취소됨" : "오류";
  return (
    <>
      <div className={`runlog ${run.state}`}>
        <div className="runlog-head">
          <span className={`run-dot ${run.state}`} />
          <b>{run.label}</b>
          <span className="run-state">{head}</span>
          {run.state === "running" ? (
            <button className="btn ghost sm" onClick={cancel}>
              중단
            </button>
          ) : (
            <button className="btn ghost sm" onClick={dismiss}>
              닫기
            </button>
          )}
        </div>
        <div className="runlog-body" ref={box}>
          {run.lines.filter((l) => l.line.trim()).map((l, i) => (
            <div key={i} className={l.err ? "err" : ""}>
              {l.line}
            </div>
          ))}
          {run.state === "running" && !run.approve ? <div className="cursor">…</div> : null}
        </div>
      </div>
      {run.approve ? (
        <div className="modal-bg">
          <div className="modal" role="dialog" aria-label="비용 승인">
            <span className="eyebrow">비용 승인</span>
            <h2>{run.label}</h2>
            <p className="modal-note">이 단계는 유료 AI를 씁니다. 아래 예상 금액을 확인하고 진행할지 정해 주세요.</p>
            <pre className="cost">{run.approve.filter((l) => l.trim()).join("\n")}</pre>
            <div className="modal-foot">
              <button className="btn" onClick={() => answer(false)}>
                취소 (비용 없음)
              </button>
              <button className="btn primary" onClick={() => answer(true)} autoFocus>
                승인하고 진행
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** 한 줄 입력 + 실행 버튼 (추가 요청, 검색어 등) */
export function AskRow({
  placeholder,
  button,
  onRun,
  initial = "",
  primary = false,
  required = false,
  disabled = false,
}: {
  placeholder: string;
  button: string;
  onRun: (text: string) => void;
  initial?: string;
  primary?: boolean;
  required?: boolean;
  disabled?: boolean;
}) {
  const [text, setText] = useState(initial);
  const { busy } = useEngine();
  return (
    <form
      className="askrow"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !disabled && (!required || text.trim())) onRun(text.trim());
      }}
    >
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} />
      <button className={`btn ${primary ? "primary" : ""}`} disabled={busy || disabled || (required && !text.trim())}>
        {button}
      </button>
    </form>
  );
}
