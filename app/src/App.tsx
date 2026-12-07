import { useCallback, useEffect, useRef, useState } from "react";
import { media, sec, type Project, type ProjectSummary } from "./types";
import { Timeline } from "./Timeline";
import { StepView, blockerOf } from "./StepView";
import { SettingsModal } from "./Settings";
import { Assistant } from "./Assistant";
import { UpdateChip } from "./Update";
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
  const [inbox, setInbox] = useState<{ text: string; folder: string } | null>(null);
  const [openReq, setOpenReq] = useState<{ dir: string; step: string } | null>(null);
  // 엔진 명령 없이 파일만 바꾼 뒤(참고 이미지 첨부 등) 화면을 다시 읽게 하는 신호
  useEffect(() => {
    const h = () => setReloadKey((k) => k + 1);
    window.addEventListener("aether:reload", h);
    // 다른 Mac에서 바꾼 설정·키를 받아 오면 화면도 다시 읽는다
    const off = window.aether.onSync((st) => {
      if (st.changed) h();
      if (st.inbox) setInbox({ text: st.inbox, folder: st.inboxFolder ?? "" });
    });
    void window.aether.syncStatus().then((st) => st.inbox && setInbox({ text: st.inbox, folder: st.inboxFolder ?? "" }));
    return () => {
      window.removeEventListener("aether:reload", h);
      off();
    };
  }, []);
  const [focusNewest, setFocusNewest] = useState(false);
  return (
    <EngineProvider
      onFinish={(args) => {
        // 프로젝트를 새로 만드는 명령 뒤에는 가장 최근 프로젝트로 이동
        if (args[0] === "new" || args[0] === "choose") setFocusNewest(true);
        setReloadKey((k) => k + 1);
      }}
    >
      <Main reloadKey={reloadKey} focusNewest={focusNewest} onFocused={() => setFocusNewest(false)} openReq={openReq} onOpened={() => setOpenReq(null)} />
      {inbox ? (
        <div className="inbox-toast" role="status">
          <span>{inbox.text}</span>
          {inbox.folder ? (
            <button
              className="btn sm primary"
              onClick={() => {
                setOpenReq({ dir: inbox.folder, step: "source" }); // 15번: 받은 프로젝트의 소스·음성(내 영상)으로 바로
                setInbox(null);
                void window.aether.clearInbox();
              }}
            >
              열기
            </button>
          ) : null}
          <button
            className="btn sm"
            onClick={() => {
              setInbox(null);
              void window.aether.clearInbox();
            }}
          >
            닫기
          </button>
        </div>
      ) : null}
    </EngineProvider>
  );
}

function Main({
  reloadKey,
  focusNewest,
  onFocused,
  openReq,
  onOpened,
}: {
  reloadKey: number;
  focusNewest: boolean;
  onFocused: () => void;
  openReq: { dir: string; step: string } | null;
  onOpened: () => void;
}) {
  const engine = useEngine();
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [new3d, setNew3d] = useState(false);
  const [renameText, setRenameText] = useState<string | null>(null); // 개선 #8: 프로젝트 이름 고치기
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [dir, setDir] = useState<string | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const [spend, setSpend] = useState(0);
  const [limit, setLimit] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [assistOpen, setAssistOpen] = useState(false);
  const [scriptShown, setScriptShown] = useState(0); // 스크립트 화면에서 보고 있는 버전(0부터)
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
  const wantStep = useRef<string | null>(null); // 휴대폰에서 받은 프로젝트 [열기] → 이 단계로
  useEffect(() => {
    if (!openReq) return;
    wantStep.current = openReq.step;
    if (dir === openReq.dir && project) {
      const i = project.steps.findIndex((s) => s.key === openReq.step);
      if (i >= 0) setStep(i);
      wantStep.current = null;
    } else {
      firstLoad.current = null;
      setDir(openReq.dir);
    }
    onOpened();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openReq]);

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
        const wanted = wantStep.current ? p.steps.findIndex((s) => s.key === wantStep.current) : -1;
        wantStep.current = null;
        const board = p.steps.findIndex((s) => s.key === "storyboard");
        setStep(wanted >= 0 ? wanted : firstTodo === -1 ? board : firstTodo);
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
  const showTimeline = step >= steps.findIndex((s) => s.key === "storyboard") && Boolean(project?.props);

  // 개선 #5: [승인하고 다음 단계]가 필요한 선택 없이 넘어가 뒤에서 막히지 않게
  //  - 스크립트: 버전을 안 골랐으면 지금 보고 있는 버전으로 정하고 넘어간다
  //  - 레퍼런스: 템플릿 없이 누르면 '건너뛰기'로 기록하고 넘어간다
  //  - 그 밖에 아직 안 끝난 단계: 넘어가기는 되지만, 다음 단계에 필요한 것이 빠졌으면 무엇을 먼저 할지 알려 준다
  const nextKey = steps[step + 1]?.key;
  const nextBlocker = project && nextKey ? blockerOf(nextKey, project) : null;
  const scriptAutoPick = current?.key === "script" && Boolean(project?.script) && !project?.script?.selected;
  const skippable = (current?.key === "reference" || current?.key === "footage") && current.status === "todo";
  const nextLabel = scriptAutoPick ? `${scriptShown + 1}안으로 정하고 다음 단계` : skippable ? `${current.label} 없이 다음 단계` : "승인하고 다음 단계";
  const nextWarn = scriptAutoPick ? null : current?.status === "todo" && nextBlocker ? `아직 이 단계를 끝내지 않았어요. ${nextBlocker}` : null;
  const approveAndNext = async () => {
    if (!project || !current) return;
    if (scriptAutoPick) {
      const n = scriptShown + 1;
      if (!(await engine.start(["pick", project.dir, String(n)], `${n}안으로 정하기`))) return;
    } else if (skippable) {
      if (!(await engine.start(["skip-step", project.dir, current.key], `${current.label} 건너뛰기`))) return;
    }
    setStep((s) => Math.min(s + 1, steps.length - 1));
  };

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
        <button
          className="btn icon"
          title="프로젝트 이름 고치기"
          aria-label="프로젝트 이름 고치기"
          disabled={!project || engine.busy}
          onClick={() => setRenameText(project?.meta.name ?? "")}
        >
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M10.5 3.2l2.3 2.3M3 13l.6-2.9 7.6-7.6 2.3 2.3-7.6 7.6z" />
          </svg>
        </button>
        <button className="btn icon" title="새 프로젝트" aria-label="새 프로젝트" disabled={engine.busy} onClick={() => setNewOpen(true)}>
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M8 3v10M3 8h10" />
          </svg>
        </button>
        <div className="top-right">
          <UpdateChip onOpen={() => setSettingsOpen(true)} />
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
              <StepView stepKey={current.key} project={project} selectedCut={selectedCut} onSelectCut={selectCut} onScriptShown={setScriptShown} />
            </div>
            <RunPanel />
            <div className="work-foot">
              <span className={`foot-note ${nextWarn ? "warn" : ""}`}>
                {engine.busy ? "작업이 끝날 때까지 다른 실행 버튼은 잠깁니다" : nextWarn ?? (current.status === "done" ? "이 단계는 끝났습니다" : "위에서 이 단계를 진행한 뒤 다음으로 넘어가세요")}
              </span>
              <button className="btn primary" onClick={() => void approveAndNext()} disabled={step === steps.length - 1 || engine.busy}>
                {nextLabel}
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
              src={`${media(project.dir, project.final)}?v=${project.finalAt}`}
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

      {renameText !== null && project ? (
        <div className="modal-bg" onClick={() => setRenameText(null)}>
          <form
            className="modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              const next = renameText.trim();
              setRenameText(null);
              if (next && next !== project.meta.name) void engine.start(["rename", project.dir, next], `이름 바꾸기 · ${next}`);
            }}
          >
            <span className="eyebrow">프로젝트 이름</span>
            <h2>이름 고치기</h2>
            <p className="modal-note">화면에 보이는 이름만 바뀌어요. 만든 영상·파일은 그대로입니다.</p>
            <input className="search" autoFocus maxLength={60} value={renameText} onChange={(e) => setRenameText(e.target.value)} />
            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => setRenameText(null)}>
                취소
              </button>
              <button className="btn primary" disabled={!renameText.trim() || renameText.trim() === project.meta.name}>
                바꾸기
              </button>
            </div>
          </form>
        </div>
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
              void engine.start(["new", newName.trim(), ...(new3d ? ["--3d"] : [])], `새 프로젝트 · ${newName.trim()}`);
              setNewName("");
            }}
          >
            <span className="eyebrow">새 프로젝트</span>
            <h2>어떤 영상을 만들까요?</h2>
            <p className="modal-note">소재 이름을 적어 주세요. 뜨는 소재를 먼저 찾고 싶으면 아무 프로젝트의 '소재' 단계에서 조사할 수 있어요.</p>
            <input className="search" autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="예: 육아템 추천" />
            <label className="check-row">
              <input type="checkbox" checked={new3d} onChange={(e) => setNew3d(e.target.checked)} /> 영상 전체를 AI 3D 애니메이션으로 만들기(귀여운 3D 캐릭터 · 유료, 1분 약 7천 원부터)
            </label>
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
