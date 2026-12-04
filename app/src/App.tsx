import { useCallback, useEffect, useRef, useState } from "react";
import { media, sec, type Project, type ProjectSummary } from "./types";
import { Timeline } from "./Timeline";
import { StepView } from "./StepView";
import { SettingsModal } from "./Settings";
import { Assistant } from "./Assistant";
import { EngineProvider, RunPanel, useEngine } from "./engine";

const STEP_HINT: Record<string, string> = {
  research: "조회수 대비 구독자 비율로 뜨는 소재를 찾습니다",
  reference: "참고 영상을 분석해 템플릿을 만듭니다 (선택)",
  script: "3가지 버전 중 하나를 고릅니다",
  storyboard: "컷별 화면·시간·자막을 확인합니다",
  source: "배경 영상·목소리·음악을 고릅니다",
  edit: "조립·자막·소리를 맞춰 렌더합니다",
  upload: "제목·설명·해시태그를 만듭니다",
};

const Icon = {
  spark: (
    <svg viewBox="0 0 16 16" aria-hidden>
      <path d="M8 1.8l1.5 4.2 4.2 1.5-4.2 1.5L8 13.2 6.5 9 2.3 7.5 6.5 6z" />
    </svg>
  ),
  gear: (
    <svg viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />
    </svg>
  ),
  play: (
    <svg viewBox="0 0 16 16" aria-hidden>
      <path d="M5 3.2v9.6L12.8 8z" className="fill" />
    </svg>
  ),
  pause: (
    <svg viewBox="0 0 16 16" aria-hidden>
      <path d="M4.5 3h2.4v10H4.5zM9.1 3h2.4v10H9.1z" className="fill" />
    </svg>
  ),
  check: (
    <svg viewBox="0 0 16 16" aria-hidden>
      <path d="M3.5 8.4l2.9 2.9 6.1-6.6" />
    </svg>
  ),
};

export function App() {
  const [reloadKey, setReloadKey] = useState(0);
  const [focusNewest, setFocusNewest] = useState(false);
  return (
    <EngineProvider
      onFinish={(args) => {
        // 프로젝트를 새로 만드는 명령 뒤에는 가장 최근 프로젝트로 이동
        if (args[0] === "new" || args[0] === "choose") setFocusNewest(true);
        setReloadKey((k) => k + 1);
      }}
    >
      <Main reloadKey={reloadKey} focusNewest={focusNewest} onFocused={() => setFocusNewest(false)} />
    </EngineProvider>
  );
}

function Main({ reloadKey, focusNewest, onFocused }: { reloadKey: number; focusNewest: boolean; onFocused: () => void }) {
  const engine = useEngine();
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [dir, setDir] = useState<string | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const [spend, setSpend] = useState(0);
  const [limit, setLimit] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [assistOpen, setAssistOpen] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selectedCut, setSelectedCut] = useState<number | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    window.aether.listProjects().then((list) => {
      setProjects(list);
      setDir((d) => (focusNewest || !d || !list.some((p) => p.dir === d) ? (list[0]?.dir ?? null) : d));
      if (focusNewest) onFocused();
    });
    window.aether.monthSpend().then(setSpend);
    window.aether.getSettings().then((st) => setLimit(st.monthLimitKrw ?? null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey]);
  const firstLoad = useRef<string | null>(null);

  useEffect(() => {
    if (!dir) return;
    setError(null);
    window.aether
      .loadProject(dir)
      .then((p) => {
        setProject(p);
        // 같은 프로젝트를 다시 읽을 때(작업 끝난 뒤)는 보던 단계·선택을 그대로 둔다
        if (firstLoad.current === dir) return;
        firstLoad.current = dir;
        const firstTodo = p.steps.findIndex((s) => s.status === "todo");
        setStep(firstTodo === -1 ? 3 : firstTodo);
        setSelectedCut(null);
        setTime(0);
        setPlaying(false);
      })
      .catch((e: Error) => setError(e.message));
  }, [dir, reloadKey]);

  const seek = useCallback((t: number) => {
    const v = videoRef.current;
    if (v) v.currentTime = t;
    setTime(t);
  }, []);

  const toggle = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play();
    else v.pause();
  }, []);

  // 스페이스바로 재생/멈춤(입력칸에 있을 때는 제외)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || (e.target as HTMLElement).closest("input, select, textarea")) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  const selectCut = useCallback(
    (index: number) => {
      setSelectedCut(index);
      const cuts = project?.props?.cuts ?? [];
      // 직접 편집(4-2b) 뒤에는 조각 번호와 컷 번호가 다르므로 조각이 쓰는 컷(cut)으로 찾는다
      const cutOf = (x: (typeof cuts)[number]) => x.cut ?? x.index;
      const c = cuts.find((x) => cutOf(x) === index) ?? cuts.filter((x) => cutOf(x) < index).at(-1);
      if (c) seek(c.start + 0.05);
    },
    [project, seek],
  );

  const steps = project?.steps ?? [];
  const current = steps[step];
  const nextTodo = steps.findIndex((s) => s.status === "todo");
  const doneCount = steps.filter((s) => s.status !== "todo").length;
  const showTimeline = step >= 3 && Boolean(project?.props);

  return (
    <div className={`app ${showTimeline ? "" : "no-tl"}`}>
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden />
          AetherCut
        </div>
        <span className="divider" />
        <label className="picker">
          <span className="sr">프로젝트</span>
          <select value={dir ?? ""} onChange={(e) => setDir(e.target.value)}>
            {projects.map((p) => (
              <option key={p.dir} value={p.dir}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <button className="btn icon" title="새 프로젝트" aria-label="새 프로젝트" disabled={engine.busy} onClick={() => setNewOpen(true)}>
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M8 3v10M3 8h10" />
          </svg>
        </button>
        <div className="top-right">
          <span className={`spend ${limit && spend / limit > 0.8 ? "near" : ""}`} title="이번 달 Claude API 사용 금액(실제 기록) · 한도는 설정에서">
            <span className="dot" />
            이번 달 AI <b>{spend.toLocaleString()}원</b>
            {limit ? <em> / {limit.toLocaleString()}원</em> : null}
          </span>
          <button className={`btn soft ${assistOpen ? "on" : ""}`} disabled={!project} title="말로 지시하기" onClick={() => setAssistOpen((o) => !o)}>
            {Icon.spark}
            AI 도우미
          </button>
          <button className="btn icon" title="설정 · API 키·사용 한도·기본값" aria-label="설정" onClick={() => setSettingsOpen(true)}>
            {Icon.gear}
          </button>
        </div>
      </header>

      <nav className="panel steps" aria-label="제작 단계">
        <div className="steps-head">
          <span className="panel-title">제작 단계</span>
          <span className="progress-num">
            {doneCount}/{steps.length}
          </span>
        </div>
        <div className="progress">
          <i style={{ width: `${steps.length ? (doneCount / steps.length) * 100 : 0}%` }} />
        </div>
        <ol className="step-list">
          {steps.map((s, i) => (
            <li key={s.key}>
              <button className={`step ${s.status} ${i === step ? "on" : ""}`} onClick={() => setStep(i)}>
                <span className="num">{s.status === "done" ? Icon.check : s.status === "skipped" ? "–" : i + 1}</span>
                <span className="txt">
                  <b>{s.label}</b>
                  <small>{s.status === "done" ? "완료" : s.status === "skipped" ? "건너뜀" : i === nextTodo ? "지금 할 차례" : "대기"}</small>
                </span>
              </button>
            </li>
          ))}
        </ol>
        <div className="steps-foot">
          {project?.meta.template ? (
            <div>
              <span>템플릿</span>
              <b>{project.meta.template}</b>
            </div>
          ) : null}
          {project?.meta.voice ? (
            <div>
              <span>목소리</span>
              <b>{project.meta.voice.name.split(" - ")[0]}</b>
            </div>
          ) : null}
        </div>
      </nav>

      <main className="panel work">
        {error ? <div className="empty">{error}</div> : null}
        {!error && projects.length === 0 ? (
          <div className="welcome">
            <span className="eyebrow">시작하기</span>
            <h1>첫 영상을 만들어 볼까요?</h1>
            <p>
              새 프로젝트를 만들면 소재 → 스크립트 → 스토리보드 → 소스·음성 → 편집 → 업로드 순서로 안내해 드려요. 먼저 설정(톱니바퀴)에서 API 키를 넣어 주세요.
            </p>
            <p>이미 만든 프로젝트가 있다면 설정 → 작업 폴더에서 그 폴더를 고르면 그대로 이어서 할 수 있어요.</p>
            <div className="row">
              <button className="btn primary" disabled={engine.busy} onClick={() => setNewOpen(true)}>
                새 프로젝트 만들기
              </button>
              <button className="btn" onClick={() => setSettingsOpen(true)}>
                설정 열기
              </button>
            </div>
          </div>
        ) : null}
        {project && current ? (
          <>
            <div className="work-head">
              <span className="eyebrow">
                단계 {step + 1} / {steps.length}
              </span>
              <h1>{current.label}</h1>
              <p>{STEP_HINT[current.key]}</p>
            </div>
            <div className="work-body">
              <StepView stepKey={current.key} project={project} selectedCut={selectedCut} onSelectCut={selectCut} />
            </div>
            <RunPanel />
            <div className="work-foot">
              <span className="foot-note">
                {engine.busy ? "작업이 끝날 때까지 다른 실행 버튼은 잠깁니다" : current.status === "done" ? "이 단계는 끝났습니다" : "위에서 이 단계를 진행한 뒤 다음으로 넘어가세요"}
              </span>
              <button className="btn primary" onClick={() => setStep(Math.min(step + 1, steps.length - 1))} disabled={step === steps.length - 1}>
                승인하고 다음 단계
                <svg viewBox="0 0 16 16" aria-hidden>
                  <path d="M3 8h9.5M8.5 4l4 4-4 4" />
                </svg>
              </button>
            </div>
          </>
        ) : null}
      </main>

      {assistOpen && project ? <Assistant project={project} onClose={() => setAssistOpen(false)} /> : null}
      <aside className="panel preview" aria-label="미리보기" hidden={assistOpen && Boolean(project)}>
        <div className="panel-title">미리보기</div>
        <div className="stage">
          {project?.final ? (
            <video
              ref={videoRef}
              className="phone"
              src={media(project.dir, project.final)}
              preload="metadata"
              onClick={toggle}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
              onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
              onSeeked={(e) => setTime(e.currentTarget.currentTime)}
            />
          ) : (
            <div className="phone empty-phone">아직 렌더한 영상이 없습니다</div>
          )}
        </div>
        {project?.final ? (
          <div className="player">
            <button className="play" onClick={toggle} aria-label={playing ? "멈춤" : "재생"}>
              {playing ? Icon.pause : Icon.play}
            </button>
            <div
              className="scrub"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                seek(((e.clientX - r.left) / r.width) * (duration || 0));
              }}
            >
              <i style={{ width: `${duration ? (time / duration) * 100 : 0}%` }} />
            </div>
            <span className="ptime">
              {sec(time)} <em>/ {sec(duration || 0)}</em>
            </span>
          </div>
        ) : null}
        {project?.props ? (
          <dl className="facts">
            <div>
              <dt>길이</dt>
              <dd>{project.props.totalSeconds.toFixed(1)}초</dd>
            </div>
            <div>
              <dt>컷</dt>
              <dd>{project.props.cuts.length}개</dd>
            </div>
            <div>
              <dt>스타일</dt>
              <dd>{project.props.style.name}</dd>
            </div>
          </dl>
        ) : null}
      </aside>

      {settingsOpen ? (
        <SettingsModal
          project={project}
          spend={spend}
          onClose={() => {
            setSettingsOpen(false);
            window.aether.getSettings().then((st) => setLimit(st.monthLimitKrw ?? null));
          }}
        />
      ) : null}

      {newOpen ? (
        <div className="modal-bg" onClick={() => setNewOpen(false)}>
          <form
            className="modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              if (!newName.trim()) return;
              setNewOpen(false);
              void engine.start(["new", newName.trim()], `새 프로젝트 · ${newName.trim()}`);
              setNewName("");
            }}
          >
            <span className="eyebrow">새 프로젝트</span>
            <h2>어떤 영상을 만들까요?</h2>
            <p className="modal-note">소재 이름을 적어 주세요. 뜨는 소재를 먼저 찾고 싶으면 아무 프로젝트의 '소재' 단계에서 조사할 수 있어요.</p>
            <input className="search" autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="예: 육아템 추천" />
            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => setNewOpen(false)}>
                취소
              </button>
              <button className="btn primary" disabled={!newName.trim()}>
                만들기
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {showTimeline && project?.props ? (
        <section className="panel tl-wrap" aria-label="타임라인">
          <Timeline project={project as Project & { props: NonNullable<Project["props"]> }} time={time} onSeek={seek} onSelectCut={setSelectedCut} />
        </section>
      ) : null}
    </div>
  );
}
