import { useEffect, useRef, useState } from "react";
import { useEngine } from "./engine";
import { RefDrop } from "./RefDrop";
import type { AssistAction, Project, PromptPreset } from "./types";

/** 할 일 → 엔진 명령 · 화면 이름 · 비용 표시 */
function plan(a: AssistAction, dir: string): { args: string[]; title: string; paid: boolean } | null {
  const arg = a.arg.trim();
  switch (a.kind) {
    case "research":
      return arg ? { args: ["research", arg], title: `소재 조사 · ${arg}`, paid: true } : null;
    case "script":
      return { args: ["script", dir, ...(arg ? [arg] : [])], title: "스크립트 3개 버전 새로 만들기", paid: true };
    case "pick":
      return /^\d+$/.test(arg) ? { args: ["pick", dir, arg], title: `스크립트 ${arg}번으로 정하기`, paid: false } : null;
    case "edit_line":
      return a.line > 0 && a.text.trim() ? { args: ["line-edit", dir, String(a.line), a.text.trim(), a.highlight ?? ""], title: `${a.line}번 문장 바꾸기`, paid: false } : null;
    case "storyboard":
      return { args: ["storyboard", dir, ...(arg ? [arg] : [])], title: "스토리보드 새로 만들기", paid: true };
    case "look":
      return ["vlog", "minimal", "punchy"].includes(arg) ? { args: ["look", dir, arg], title: `화면 스타일 · ${arg}`, paid: false } : null;
    case "voice_on":
      return { args: ["voice-on", dir], title: "AI 나레이션 켜기", paid: false };
    case "voice_off":
      return { args: ["voice-off", dir], title: "목소리 끄기 (자막 + 음악)", paid: false };
    case "template":
      return arg ? { args: ["use-template", dir, arg], title: arg === "해제" ? "템플릿 해제" : `템플릿 적용 · ${arg}`, paid: false } : null;
    case "broll":
      return { args: ["broll", dir, ...(/^\d+$/.test(arg) ? [arg] : [])], title: /^\d+$/.test(arg) ? `컷 ${arg} 배경 영상 다시 찾기` : "배경 영상 모으기", paid: true };
    case "narrate":
      return { args: ["narrate", dir], title: "나레이션 만들기 (바뀐 문장만)", paid: true };
    case "music":
      return { args: ["music", dir, ...(arg ? [arg] : [])], title: `배경음악 찾기${arg ? ` · ${arg}` : ""}`, paid: false };
    case "render":
      return { args: ["render", dir], title: "영상 렌더", paid: false };
    case "upload":
      return { args: ["upload", dir, ...(arg ? [arg] : [])], title: "업로드 글 만들기", paid: true };
    case "anim":
      return { args: ["anim", dir, arg || "all", "-", a.text ?? ""], title: arg && arg !== "all" ? `3D 애니메이션 · 컷 ${arg}` : "3D 애니메이션 · 모든 컷", paid: true };
    default:
      return null;
  }
}

const EXAMPLES = ["훅을 더 자극적으로 바꿔줘", "마지막 문장을 댓글 유도로 바꿔줘", "더 빠르고 강한 느낌으로", "업로드 제목을 궁금하게"];

/** 4-4 AI 도우미: 말로 지시 → 답 + 할 일 카드(눌러서 실행). 대화는 프로젝트 폴더에 남는다. */
export function Assistant({ project, onClose }: { project: Project; onClose: () => void }) {
  const engine = useEngine();
  const [text, setText] = useState("");
  const [presets, setPresets] = useState<PromptPreset[]>([]);
  const [done, setDone] = useState<Record<string, "ok" | "fail" | "run">>({});
  const list = useRef<HTMLDivElement>(null);
  const turns = project.assistant ?? [];

  useEffect(() => {
    window.aether.getPrompts().then(setPresets);
  }, []);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" });
  }, [turns.length]);

  const send = async (t: string) => {
    const q = t.trim();
    if (!q || engine.busy) return;
    if (await engine.start(["assist", project.dir, q], "AI 도우미")) setText("");
  };

  /** 한 할 일 실행. 성공하면 true */
  const runOne = async (key: string, a: AssistAction) => {
    const p = plan(a, project.dir);
    if (!p) return false;
    setDone((d) => ({ ...d, [key]: "run" }));
    let ok = await engine.start(p.args, `AI 도우미 · ${p.title}`);
    if (ok && project.final && ["anim", "broll"].includes(p.args[0]!)) ok = await engine.start(["render", project.dir], "바뀐 컷 반영 · 다시 렌더");
    setDone((d) => ({ ...d, [key]: ok ? "ok" : "fail" }));
    return ok;
  };
  const runAll = async (at: string, actions: AssistAction[]) => {
    for (let i = 0; i < actions.length; i++) {
      const key = `${at}#${i}`;
      if (done[key] === "ok" || !plan(actions[i]!, project.dir)) continue;
      if (!(await runOne(key, actions[i]!))) break; // 실패·취소하면 멈춤
    }
  };

  const savePreset = async () => {
    const q = text.trim();
    if (!q || presets.some((p) => p.text === q)) return;
    setPresets(await window.aether.savePrompts([...presets, { label: q.slice(0, 18), text: q }]));
  };
  const removePreset = async (i: number) => setPresets(await window.aether.savePrompts(presets.filter((_, k) => k !== i)));

  const lastAssistant = [...turns].reverse().find((t) => t.role === "assistant");

  return (
    <aside className="assist panel" aria-label="AI 도우미">
      <div className="as-head">
        <div>
          <span className="panel-title">AI 도우미</span>
          <small>말로 지시하면 할 일을 만들어 드려요 · 한 번에 약 20~60원(승인 후)</small>
        </div>
        <button className="btn icon" onClick={onClose} aria-label="닫기">
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>

      <div className="as-list" ref={list}>
        {turns.length === 0 ? (
          <div className="as-empty">
            <p>이 프로젝트에서 하고 싶은 걸 편하게 적어 주세요.</p>
            {EXAMPLES.map((e) => (
              <button key={e} className="chip" disabled={engine.busy} onClick={() => setText(e)}>
                {e}
              </button>
            ))}
          </div>
        ) : null}
        {turns.map((t, ti) =>
          t.role === "user" ? (
            <div key={ti} className="msg me">
              {t.text}
            </div>
          ) : (
            <div key={ti} className="msg ai">
              <p>{t.text}</p>
              {t.actions?.length ? (
                <div className="acts">
                  {t.actions.map((a, i) => {
                    const p = plan(a, project.dir);
                    const key = `${t.at}#${i}`;
                    const st = done[key];
                    return (
                      <div key={i} className={`act ${st ?? ""} ${p ? "" : "bad"}`}>
                        <div className="act-main">
                          <b>
                            {i + 1}. {p?.title ?? "앱에 없는 할 일"}
                          </b>
                          {a.kind === "edit_line" ? <q>{a.text}</q> : null}
                          <small>{a.why}</small>
                        </div>
                        <span className={`tag ${p?.paid ? "paid" : ""}`}>{p?.paid ? "유료·승인" : "무료"}</span>
                        <button className="btn sm" disabled={!p || engine.busy || st === "ok"} onClick={() => void runOne(key, a)}>
                          {st === "ok" ? "완료" : st === "fail" ? "다시" : st === "run" ? "실행 중" : "실행"}
                        </button>
                      </div>
                    );
                  })}
                  {t === lastAssistant && t.actions.length > 1 ? (
                    <button className="btn sm primary" disabled={engine.busy} onClick={() => void runAll(t.at, t.actions!)}>
                      위에서부터 모두 실행
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ),
        )}
        {engine.busy && engine.run?.label === "AI 도우미" ? <div className="msg ai thinking">생각하는 중…</div> : null}
      </div>

      {presets.length ? (
        <div className="as-presets" aria-label="내 프롬프트">
          {presets.map((p, i) => (
            <span key={i} className="chip preset" title={p.text}>
              <button disabled={engine.busy} onClick={() => setText(p.text)}>
                {p.label}
              </button>
              <button className="x" aria-label="지우기" onClick={() => void removePreset(i)}>
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}

      <div className="as-refs">
        <RefDrop project={project} compact />
      </div>

      <form
        className="as-input"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <textarea
          value={text}
          rows={2}
          placeholder="예: 훅을 더 자극적으로 3개 더"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send(text);
            }
          }}
        />
        <div className="as-btns">
          <button type="button" className="btn sm ghost" disabled={!text.trim() || presets.some((p) => p.text === text.trim())} onClick={() => void savePreset()} title="자주 쓰는 지시문으로 저장">
            ☆ 저장
          </button>
          <button className="btn sm primary" disabled={!text.trim() || engine.busy}>
            보내기
          </button>
        </div>
      </form>
    </aside>
  );
}
