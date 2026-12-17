import { RefDrop } from "./RefDrop";
import { useEffect, useMemo, useRef, useState } from "react";
import { AskRow, useEngine } from "./engine";
import { ANIM_MODELS, PLATFORMS, media, sec, type MixLevel, type Platform, type AnimModel, type GoogleVoice, type Project, type ResearchCandidate, type ScriptLine, type TemplateInfo, type TypecastVoice } from "./types";

type Props = { stepKey: string; project: Project; selectedCut: number | null; onSelectCut: (index: number) => void; onScriptShown?: (i: number) => void };

/** 단계별 작업 화면. 4-2: 각 단계에서 엔진을 직접 실행(유료 단계는 승인 창을 거친다). */
/** 개선 #5: 단계마다 먼저 끝나 있어야 하는 것. 비어 있으면 진행 가능 */
export function blockerOf(stepKey: string, p: Project): string | null {
  const scriptPicked = Boolean(p.script?.selected);
  const voiceOn = p.meta.look?.voice !== false;
  if (stepKey === "storyboard" && !scriptPicked) return "먼저 「스크립트」 단계에서 쓸 버전을 골라 주세요.";
  if (stepKey === "source" && !p.storyboard) return "먼저 「스토리보드」를 만들어 주세요. 컷이 있어야 배경 영상을 찾을 수 있어요.";
  if (stepKey === "edit") {
    if (!p.storyboard) return "먼저 「스토리보드」를 만들어 주세요.";
    if (!p.broll?.length) return "먼저 「소스·음성」 단계에서 [빠진 컷 영상 찾기]로 배경 영상을 모아 주세요.";
    if (voiceOn && !p.narration) return "AI 나레이션이 켜져 있어요. 「소스·음성」에서 [나레이션 만들기]를 하거나, '넣을 소리'에서 AI 나레이션을 꺼 주세요.";
  }
  if (stepKey === "upload" && !scriptPicked) return "먼저 「스크립트」 단계에서 쓸 버전을 골라 주세요.";
  return null;
}

export function StepView({ stepKey, project, selectedCut, onSelectCut, onScriptShown }: Props) {
  if (stepKey === "footage") return <FootageView project={project} />;
  if (stepKey === "research") return <ResearchView project={project} />;
  if (stepKey === "reference") return <ReferenceView project={project} />;
  if (stepKey === "script") return <ScriptView project={project} onShown={onScriptShown} />;
  if (stepKey === "storyboard") return <Storyboard project={project} selectedCut={selectedCut} onSelectCut={onSelectCut} />;
  if (stepKey === "source") return <SourceView project={project} selectedCut={selectedCut} />;
  if (stepKey === "edit") return <EditView project={project} />;
  if (stepKey === "upload") return <UploadView project={project} />;
  return null;
}

function Section({ title, note, children, right }: { title: string; note?: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="sect">
      <div className="sect-head">
        <div>
          <h3>{title}</h3>
          {note ? <p>{note}</p> : null}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

const Paid = () => <span className="chip paid">유료 · 승인 후</span>;
const Free = () => <span className="chip ok">무료</span>;
const PlayIcon = ({ pause }: { pause?: boolean }) => (
  <svg viewBox="0 0 16 16" aria-hidden>
    {pause ? <path d="M4.5 3h2.4v10H4.5zM9.1 3h2.4v10H9.1z" className="fill" /> : <path d="M5 3.2v9.6L12.8 8z" className="fill" />}
  </svg>
);

// ① 소재
function ResearchView({ project }: { project: Project }) {
  const { start } = useEngine();
  const [keyword, setKeyword] = useState("");
  const [cands, setCands] = useState<ResearchCandidate[] | null>(null);
  const folder = (k: string) => k.normalize("NFC").replace(/[/\\:*?"<>|]/g, " ").replace(/\s+/g, " ").trim().replace(/ /g, "-");
  const load = async (k: string) => {
    const r = await window.aether.workspaceJson<{ candidates: ResearchCandidate[] }>(`research/${folder(k)}/research.json`);
    setCands(r?.candidates ?? []);
  };
  return (
    <>
      <Section title="뜨는 소재 찾기" note="YouTube에서 최근 영상을 모아 구독자 대비 조회수가 높은 소재를 정리합니다." right={<Paid />}>
        <AskRow
          placeholder="검색어 (예: 자취 요리)"
          button="소재 조사"
          primary
          required
          onRun={async (k) => {
            setKeyword(k);
            if (await start(["research", k], `소재 조사 · ${k}`)) await load(k);
          }}
        />
        <AskRow
          placeholder="이미 조사한 검색어 다시 보기"
          button="불러오기"
          required
          onRun={(k) => {
            setKeyword(k);
            void load(k);
          }}
        />
      </Section>
      {cands ? (
        <Section title={cands.length ? `후보 소재 ${cands.length}개` : "조사 결과가 없습니다"} note="고르면 그 소재로 프로젝트가 만들어집니다(이미 있으면 조사 내용만 넣음).">
          <div className="cand-list">
            {cands.map((c, i) => (
              <div key={i} className="cand">
                <div className="cand-head">
                  <b>
                    {i + 1}. {c.topic}
                  </b>
                  <span className={`chip ${c.saturated ? "warn" : "ok"}`}>
                    {c.score}점{c.saturated ? " · 포화" : ""}
                  </span>
                </div>
                <p>{c.angle}</p>
                {c.differentiation ? <p className="muted-p">차별화: {c.differentiation}</p> : null}
                <button className="btn sm" onClick={() => void start(["choose", keyword, String(i + 1)], `소재 정하기 · ${c.topic}`)}>
                  이 소재로 정하기
                </button>
              </div>
            ))}
          </div>
        </Section>
      ) : null}
      {project.research ? (
        <Section title="이 프로젝트의 조사 내용">
          <pre className="doc">{project.research}</pre>
        </Section>
      ) : null}
    </>
  );
}

// ② 레퍼런스(템플릿)
function ReferenceView({ project }: { project: Project }) {
  const { start, busy } = useEngine();
  const [list, setList] = useState<TemplateInfo[]>([]);
  useEffect(() => {
    void (async () => {
      const have = await window.aether.workspaceJson<TemplateInfo[]>("templates-index.json");
      if (have) return setList(have);
      if (await start(["templates"], "템플릿 목록 불러오기")) setList((await window.aether.workspaceJson<TemplateInfo[]>("templates-index.json")) ?? []);
    })();
  }, [start]);
  const reload = async () => {
    if (await start(["templates"], "템플릿 목록 불러오기")) setList((await window.aether.workspaceJson<TemplateInfo[]>("templates-index.json")) ?? []);
  };
  // 레퍼런스 영상 → 분석(컷·말·자막, 무료 + AI 해석 유료) → 템플릿 만들기(유료) → 목록 새로고침
  const analyze = async () => {
    const file = await window.aether.pickReference();
    if (!file) return;
    const name = `${project.meta.name} 레퍼런스`;
    if (!(await start(["rea", file, name], "레퍼런스 영상 분석"))) return;
    if (!(await start(["template-make", name], "레퍼런스로 템플릿 만들기"))) return;
    await reload();
  };
  // 개선 #9: 링크로 넣기(영상은 내려받지 않음 — 공식 정보·썸네일로 AI가 형식을 추정)
  const [link, setLink] = useState("");
  const [memo, setMemo] = useState("");
  const isInsta = /instagram\.com/i.test(link);
  const analyzeLink = async () => {
    const url = link.trim();
    if (!url) return;
    const name = `${project.meta.name} 레퍼런스`;
    if (!(await start(["rea-link", url, name, memo.trim()], "레퍼런스 링크 분석"))) return;
    if (!(await start(["template-make", name], "레퍼런스로 템플릿 만들기"))) return;
    setLink("");
    setMemo("");
    await reload();
  };
  const skipped = Boolean(project.meta.skipped?.reference);
  return (
    <>
    <Section
      title="레퍼런스 영상으로 템플릿 만들기"
      note="따라 하고 싶은 숏폼의 링크를 붙여 넣으면(YouTube·TikTok·Instagram) 공식 정보와 썸네일로 AI가 컷 속도·말투·자막·구성을 추정해 템플릿으로 만듭니다. 영상은 내려받지 않아요(플랫폼 약관). 영상 파일이 있으면 직접 재서 더 정확해요. 원문 문장·영상은 쓰지 않고 형식만 가져옵니다."
      right={<Paid />}
    >
      <form
        className="link-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && link.trim() && (!isInsta || memo.trim())) void analyzeLink();
        }}
      >
        <input className="search" value={link} onChange={(e) => setLink(e.target.value)} placeholder="레퍼런스 링크 · 예: https://youtube.com/shorts/…" />
        <input
          className="search"
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
          placeholder={isInsta ? "어떤 느낌인지 한 줄(인스타그램은 필수) · 예: 1초마다 컷, 아래 노란 자막" : "어떤 점을 따라 하고 싶은지 한 줄(선택)"}
        />
        <button className="btn primary" disabled={busy || !link.trim() || (isInsta && !memo.trim())}>
          링크로 분석
        </button>
      </form>
      <div className="btn-row">
        <button className="btn" disabled={busy} onClick={() => void analyze()}>
          영상 파일로 분석(더 정확)
        </button>
        {project.meta.template ? null : skipped ? (
          <button className="btn ghost sm" disabled={busy} onClick={() => void start(["skip-step", project.dir, "reference", "undo"], "레퍼런스 단계 되돌리기")}>
            건너뛴 것 취소
          </button>
        ) : (
          <button className="btn ghost sm" disabled={busy} onClick={() => void start(["skip-step", project.dir, "reference"], "레퍼런스 건너뛰기")}>
            레퍼런스 없이 건너뛰기
          </button>
        )}
      </div>
    </Section>
    <Section
      title="템플릿 고르기"
      note="템플릿은 구성·컷 길이·자막 모양·목소리 사용 여부를 정합니다. 위에서 레퍼런스 영상으로 새 템플릿을 만들 수도 있어요."
      right={<Free />}
    >
      <div className="opt-list">
        {list.map((t) => {
          const on = project.meta.template === t.id;
          return (
            <div key={t.id} className={`opt ${on ? "on" : ""}`}>
              <div>
                <b>{t.name}</b>
                <small>
                  {t.id} · {t.kind}
                  {t.error ? " · 형식 오류" : ""}
                </small>
              </div>
              {on ? (
                <span className="chip ok">적용됨</span>
              ) : (
                <button className="btn sm" disabled={busy || Boolean(t.error)} onClick={() => void start(["use-template", project.dir, t.id], `템플릿 적용 · ${t.name}`)}>
                  적용
                </button>
              )}
            </div>
          );
        })}
      </div>
      {project.meta.template ? (
        <button className="btn ghost sm" disabled={busy} onClick={() => void start(["use-template", project.dir, "해제"], "템플릿 해제")}>
          템플릿 없이 진행
        </button>
      ) : null}
    </Section>
    </>
  );
}

// ③ 스크립트
function ScriptView({ project, onShown }: { project: Project; onShown?: (i: number) => void }) {
  const { start, busy } = useEngine();
  const s = project.script;
  const [shown, setShown] = useState(s ? s.selected - 1 : 0);
  useEffect(() => setShown(s?.selected ? s.selected - 1 : 0), [s]);
  useEffect(() => onShown?.(shown), [shown, onShown]);
  const v = s?.versions[shown];
  const clips = project.mine ?? [];
  return (
    <>
      {clips.length ? (
        <Section
          title="촬영본 보고 스크립트 짜기"
          note={`촬영본 ${clips.length}개를 AI가 보고(장면 그림 + 말소리 받아쓰기) 좋은 구간을 골라 순서를 짜고, 스크립트·스토리보드·컷 영상까지 한 번에 만들어요. 원본 소리는 살려요. 지금 스크립트가 있으면 새로 바뀌어요.`}
          right={<Paid />}
        >
          <AskRow
            placeholder="원하는 분위기·방향(선택) 예: 감동적으로, 웃기게, 30초 안으로"
            button={s ? "촬영본으로 다시 짜기" : "촬영본 보고 짜기"}
            primary={!s}
            onRun={(t) => void start(["footage-make", project.dir, ...(t ? [t] : [])], "촬영본 보고 스크립트 짜기")}
          />
        </Section>
      ) : null}
      <ScriptFileImport project={project} />
      <Section title={clips.length ? "촬영본 없이 스크립트 만들기" : s ? "스크립트 다시 만들기" : "스크립트 만들기"} note="3가지 버전을 만듭니다. 원하는 방향이 있으면 적어 주세요." right={<Paid />}>
        <AskRow
          placeholder="추가 요청 (선택) · 예: 더 짧게, 숫자로 시작"
          button={s ? "다시 만들기" : "만들기"}
          primary={!s && !clips.length}
          onRun={(r) => void start(["script", project.dir, ...(r ? [r] : [])], "스크립트 만들기")}
        />
      </Section>
      {s ? (
        <>
          <div className="tabs" role="tablist">
            {s.versions.map((x, i) => (
              <button key={i} role="tab" aria-selected={i === shown} className={`tab ${i === shown ? "on" : ""}`} onClick={() => setShown(i)}>
                {i + 1}안 · {x.label} {i + 1 === s.selected ? <span className="chip ok">선택됨</span> : null}
              </button>
            ))}
          </div>
          {v ? <ScriptEditor key={`${shown}-${JSON.stringify(v.lines)}`} project={project} version={shown + 1} lines={v.lines} /> : null}
          {shown + 1 !== s.selected ? (
            <div className="row-end">
              <button className="btn primary" disabled={busy} onClick={() => void start(["pick", project.dir, String(shown + 1)], `${shown + 1}안으로 정하기`)}>
                {shown + 1}안으로 정하기
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}

/**
 * 개선 #24: 내가 쓴 스크립트 파일 넣기(.txt .md .docx .doc .rtf .odt). 끌어다 놓거나 [파일 첨부] →
 * [그대로 넣기](무료, 문장마다 자막 한 줄로 자동 나눔) 또는 [AI로 자막 줄 정리](유료·승인 후, 내용은 원문 그대로).
 * 새 버전(○안 · 내 스크립트)으로 덧붙고 바로 고른 버전이 됩니다. 아래 편집 칸에서 이어서 고칠 수 있어요.
 */
const SCRIPT_EXT = /\.(txt|md|markdown|docx|doc|rtf|odt)$/i;
function ScriptFileImport({ project }: { project: Project }) {
  const { start, busy } = useEngine();
  const [file, setFile] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const choose = (f: string | null | undefined) => {
    setMsg(null);
    if (!f) return;
    if (!SCRIPT_EXT.test(f)) return setMsg("글 파일(.txt .md .docx .doc .rtf .odt)만 넣을 수 있어요. 한글(.hwp)·PDF는 내용을 복사해 메모장이나 워드에 붙여 저장해 주세요.");
    setFile(f);
  };
  const run = (mode: "as-is" | "ai") => {
    if (!file) return;
    void start(["script-file", project.dir, file, mode], mode === "ai" ? "내 스크립트 AI 정리" : "내 스크립트 넣기");
    setFile(null);
  };
  const name = file ? file.split("/").pop() : null;
  return (
    <Section
      title="내 스크립트 파일 넣기"
      note="직접 쓴 나레이션 원고를 넣으면 문장마다 자막 한 줄로 나눠 새 버전으로 넣고, 그 버전을 고른 상태로 둡니다. [훅] [본문] [마무리] 표시가 있으면 구간도 그대로 따라요."
    >
      <div
        className={`refdrop ${over ? "over" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const f = e.dataTransfer.files[0];
          if (f) choose(window.aether.pathForFile(f));
        }}
      >
        <div className="ref-hint">
          <span>{name ? `📄 ${name}` : "스크립트 파일(.txt .md .docx 등)을 여기에 끌어다 놓거나"}</span>
          <span className="row-gap">
            {name ? (
              <button className="btn sm ghost" disabled={busy} onClick={() => setFile(null)}>
                취소
              </button>
            ) : null}
            <button className="btn sm" disabled={busy} onClick={() => void window.aether.pickScriptFile().then(choose)}>
              {name ? "다른 파일" : "파일 첨부"}
            </button>
          </span>
        </div>
        {name ? (
          <div className="row-end sf-actions">
            <button className="btn" disabled={busy} title="AI 없이 문장 끝(. ? !)과 줄바꿈 기준으로 나눕니다" onClick={() => run("as-is")}>
              그대로 넣기 <span className="chip ok">무료</span>
            </button>
            <button className="btn primary" disabled={busy} title="내용·말투는 그대로 두고 자막 줄 나누기·강조 단어·이모지·첫 화면 제목만 AI가 정합니다" onClick={() => run("ai")}>
              AI로 자막 줄 정리 <span className="chip paid">유료 · 승인 후</span>
            </button>
          </div>
        ) : null}
        {msg ? <div className="notice warn">{msg}</div> : null}
      </div>
    </Section>
  );
}

/** 개선 #2: AI가 만든 문장을 직접 고치기(문장 고치기·줄 추가·삭제·구간 바꾸기) → [저장](무료) */
type EditLine = { section: "hook" | "body" | "cta"; text: string; highlight: string; emoji?: string };
function ScriptEditor({ project, version, lines }: { project: Project; version: number; lines: ScriptLine[] }) {
  const { start, busy } = useEngine();
  const init = lines.map((l) => ({ section: l.section as EditLine["section"], text: l.text, highlight: l.highlight, emoji: (l as { emoji?: string }).emoji ?? "" }));
  const [draft, setDraft] = useState<EditLine[]>(init);
  const dirty = JSON.stringify(draft) !== JSON.stringify(init);
  const set = (i: number, patch: Partial<EditLine>) => setDraft((d) => d.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const chars = draft.reduce((n, l) => n + l.text.replace(/\s/g, "").length, 0);
  return (
    <div className="script-edit">
      <ol className="lines edit">
        {draft.map((l, i) => {
          const len = l.text.replace(/\s/g, "").length;
          return (
            <li key={i}>
              <select value={l.section} onChange={(e) => set(i, { section: e.target.value as EditLine["section"] })} aria-label="구간">
                <option value="hook">훅</option>
                <option value="body">본문</option>
                <option value="cta">마무리</option>
              </select>
              <textarea rows={1} value={l.text} onChange={(e) => set(i, { text: e.target.value.replace(/\n/g, " ") })} aria-label={`${i + 1}번 문장`} />
              <input className="hl" value={l.highlight} placeholder="강조 단어" onChange={(e) => set(i, { highlight: e.target.value })} aria-label="강조 단어" />
              <span className={`len ${len > 28 ? "warn" : ""}`} title="자막 두 줄 기준 28자 이내 권장">
                {len}자
              </span>
              <span className="line-btns">
                <button className="btn sm icon ghost" title="아래에 문장 추가" onClick={() => setDraft((d) => [...d.slice(0, i + 1), { section: l.section, text: "", highlight: "" }, ...d.slice(i + 1)])}>
                  +
                </button>
                <button className="btn sm icon ghost" title="이 문장 지우기" disabled={draft.length < 2} onClick={() => setDraft((d) => d.filter((_, k) => k !== i))}>
                  −
                </button>
              </span>
            </li>
          );
        })}
      </ol>
      <div className="row-end">
        <span className="muted">
          모두 {chars}자 · 약 {Math.round(chars / 5.5)}초 {dirty ? "· 고친 내용이 있어요" : ""}
        </span>
        {dirty ? (
          <button className="btn ghost" disabled={busy} onClick={() => setDraft(init)}>
            되돌리기
          </button>
        ) : null}
        <button
          className="btn"
          disabled={busy || !dirty || draft.some((l) => !l.text.trim())}
          onClick={() => void start(["script-save", project.dir, String(version), JSON.stringify(draft)], `${version}안 스크립트 저장`)}
        >
          고친 내용 저장 (무료)
        </button>
      </div>
    </div>
  );
}

// ④ 스토리보드
function Storyboard({ project, selectedCut, onSelectCut }: Omit<Props, "stepKey" | "onScriptShown">) {
  const { start } = useEngine();
  const board = project.storyboard;
  const picks = new Map((project.broll ?? []).map((p) => [p.cut, p]));
  const rendered = new Map((project.props?.cuts ?? []).map((c) => [c.index, c]));
  const missing = board ? board.cuts.filter((c) => !picks.has(c.index)).length : 0;
  return (
    <>
      <Section title={board ? "스토리보드 다시 만들기" : "스토리보드 만들기"} note="고른 스크립트로 컷별 화면·시간·자막을 짭니다." right={<Paid />}>
        {!project.script?.selected ? (
          <div className="notice warn">먼저 「스크립트」 단계에서 쓸 버전을 골라 주세요({project.script ? "버전 탭에서 [○안으로 정하기]" : "스크립트를 아직 만들지 않았어요"}).</div>
        ) : null}
        <AskRow
          disabled={!project.script?.selected}
          placeholder="추가 요청 (선택) · 예: 컷을 더 빠르게"
          button={board ? "다시 만들기" : "만들기"}
          primary={!board}
          onRun={(r) => void start(["storyboard", project.dir, ...(r ? [r] : [])], "스토리보드 만들기")}
        />
      </Section>
      {board ? (
        <>
          <div className="stats">
            <span>
              컷 <b>{board.cuts.length}</b>
            </span>
            <span>
              영상 맞음 <b className="ok">{board.cuts.length - missing}</b>
            </span>
            <span>
              비어 있음 <b className="warn">{missing}</b>
            </span>
            <span className="muted">비어 있는 컷은 렌더할 때 앞 컷 영상이 이어집니다</span>
          </div>
          <div className="cuts">
            {board.cuts.map((c) => {
              const pick = picks.get(c.index);
              // 컷 영상을 바꾸면(3D·다른 스톡·내 영상) 렌더 전에도 카드에 바로 보이게: 고른 원본 영상을 먼저 쓴다
              const src = pick?.file ?? rendered.get(c.index)?.src ?? null;
              return (
                <button
                  key={c.index}
                  className={`cut ${selectedCut === c.index ? "sel" : ""}`}
                  onClick={() => onSelectCut(c.index)}
                  ref={(el) => {
                    if (el && selectedCut === c.index) el.scrollIntoView({ block: "nearest" });
                  }}
                >
                  <div className="thumb">
                    {src ? <video key={src} src={`${media(project.dir, src)}#t=${((pick?.from ?? 0) + 0.6).toFixed(1)}`} preload="metadata" muted /> : <div className="no-video">영상 없음</div>}
                    <span className="dur">{(c.end - c.start).toFixed(1)}초</span>
                  </div>
                  <div className="cut-body">
                    <div className="cut-head">
                      <b>컷 {c.index}</b>
                      {pick?.provider === "mine" ? (
                        <span className="chip mine">내 영상</span>
                      ) : pick ? (
                        <span className="chip ok">{pick.lowRes ? "맞음 · 화질 낮음" : "맞음"}</span>
                      ) : (
                        <span className="chip warn">영상 없음</span>
                      )}
                    </div>
                    <p className="sub">{c.subtitle.join(" ")}</p>
                    <p className="vis">{c.visual}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </>
      ) : null}
    </>
  );
}

// ⑤ 소스·음성
function SourceView({ project, selectedCut }: { project: Project; selectedCut: number | null }) {
  const { start, busy } = useEngine();
  const picks = project.broll ?? [];
  const total = project.storyboard?.cuts.length ?? 0;
  const voiceOn = project.meta.look?.voice !== false;
  const n = project.narration;
  const bad = n?.lines.filter((l) => l.commercial !== true).length ?? 0;
  return (
    <>
      {blockerOf("source", project) ? <div className="notice warn">{blockerOf("source", project)}</div> : null}
      <SoundMix project={project} />

      {project.meta.anim3d ? <Anim3D project={project} selectedCut={selectedCut} /> : null}

      <MineSection project={project} />

      {project.meta.anim3d ? null : <Anim3D project={project} selectedCut={selectedCut} />}

      <Section title="배경 영상(스톡)" note={`${picks.length} / ${total}컷 채워짐 · 내 영상으로 못 채운 컷을 무료 스톡(Pixabay)으로 채웁니다. 장면이 맞는지 AI가 확인합니다.`} right={<Paid />}>
        <div className="btn-row">
          <button className="btn primary" disabled={busy || !total} onClick={() => void runAndRerender(start, project, ["broll", project.dir], "배경 영상 모으기")}>
            빠진 컷 영상 찾기
          </button>
          <button
            className="btn"
            disabled={busy || !selectedCut}
            title={selectedCut ? "" : "스토리보드나 타임라인에서 컷을 먼저 고르세요"}
            onClick={() => selectedCut && void runAndRerender(start, project, ["broll", project.dir, String(selectedCut)], `컷 ${selectedCut} 다른 영상으로`)}
          >
            {selectedCut ? `컷 ${selectedCut} 다른 영상으로` : "고른 컷 다른 영상으로"}
          </button>
        </div>
      </Section>

      <Section
        title="AI 목소리"
        note={voiceOn ? `지금: ${project.meta.voice?.name ?? "아직 안 고름"}${n ? ` · 나레이션 ${n.lines.length}문장` : ""}` : "AI 나레이션이 꺼져 있어요. 위 '넣을 소리'에서 켤 수 있어요."}
      >
        {voiceOn ? (
          <>
            {n && bad > 0 ? <div className="notice warn">⛔ {bad}문장이 상업 사용 불가(무료 요금제)로 만들어졌습니다. 유료·Google 목소리로 나레이션을 다시 만들어 주세요.</div> : null}
            {n && bad === 0 ? <div className="notice ok">✅ 모든 문장이 상업 사용 가능한 방법으로 만들어졌습니다.</div> : null}
            <VoicePicker project={project} />
            <div className="btn-row">
              <button className="btn primary" disabled={busy || !project.meta.voice || !project.script?.selected} onClick={() => void start(["narrate", project.dir], "나레이션 만들기")}>
                나레이션 만들기
              </button>
              <span className="muted">바뀐 문장만 새로 만듭니다(비용 절약)</span>
            </div>
          </>
        ) : null}
      </Section>

      <MusicPicker project={project} />
    </>
  );
}


/** 컷 영상을 바꾸는 명령을 실행하고, 성공했고 이미 완성 영상이 있으면 자동으로 다시 렌더한다(무료, 이 Mac에서) */
async function runAndRerender(start: (a: string[], l: string) => Promise<boolean>, project: Project, args: string[], label: string) {
  if (!(await start(args, label))) return false;
  if (project.final) await start(["render", project.dir], "바뀐 컷 반영 · 다시 렌더");
  return true;
}

/** AI 3D 애니메이션(anim.ts): 모든 컷 또는 고른 컷을 3D 캐릭터 영상으로 */
function Anim3D({ project, selectedCut }: { project: Project; selectedCut: number | null }) {
  const { start, busy } = useEngine();
  const [model, setModel] = useState<AnimModel>(project.meta.anim?.model ?? "omni");
  const [note, setNote] = useState("");
  const [replan, setReplan] = useState(false);
  useEffect(() => {
    if (project.meta.anim?.model) return;
    void window.aether.getSettings().then((st) => st.anim?.model && setModel(st.anim.model));
  }, [project.meta.anim?.model]);
  const cuts = project.storyboard?.cuts ?? [];
  const aiPicks = (project.broll ?? []).filter((p) => p.provider === "ai");
  const aiCuts = aiPicks.length;
  const voiceOn = project.meta.look?.voice !== false;
  const spec = ANIM_MODELS[model];
  const est = (list: typeof cuts) => {
    const secs = list.reduce((n, c) => n + Math.max(spec.min, Math.ceil(c.end - c.start)), 0);
    return Math.round((secs * spec.usdPerSec + (list.length + 1) * 0.0336) * 1450);
  };
  const sel = cuts.find((c) => c.index === selectedCut);
  const run = (which: string, label: string) => void runAndRerender(start, project, ["anim", project.dir, which, model, note.trim(), ...(replan ? ["--replan"] : [])], label);
  return (
    <Section
      title="AI 3D 애니메이션"
      note={`스크립트·스토리보드에 맞춰 귀여운 3D 캐릭터 영상을 만듭니다. 캐릭터 시트 1장으로 모든 컷의 캐릭터를 맞추고, 컷 길이만큼 영상을 만들어 배경 영상 자리에 넣어요. 만들기 전에 예상 금액을 보여 주고 승인을 받아요.${aiCuts ? ` · 지금 3D 컷 ${aiCuts}개` : ""}`}
      right={<Paid />}
    >
      {!cuts.length ? <div className="notice warn">먼저 「스토리보드」를 만들어 주세요.</div> : null}
      <div className="seg anim-models" role="radiogroup" aria-label="3D 모델">
        {(Object.keys(ANIM_MODELS) as AnimModel[]).map((m) => (
          <button key={m} className={model === m ? "on" : ""} onClick={() => setModel(m)} title={`약 $${ANIM_MODELS[m].usdPerSec}/초 · ${ANIM_MODELS[m].key === "FAL_KEY" ? "fal.ai 키 필요" : "Google AI Studio 키 필요"}`}>
            {ANIM_MODELS[m].label}
          </button>
        ))}
      </div>
      <input className="search" value={note} onChange={(e) => setNote(e.target.value)} placeholder="원하는 캐릭터·느낌(선택) · 예: 우유병 대신 첨부한 우리 제품을 3D로" />
      {aiCuts && sel && note.trim() && !replan ? (
        <p className="muted small">
          컷 {sel.index}에 요청을 쓰면 AI가 먼저 읽어요(약 30~70원). "지금 애니메이션은 그대로 + 말풍선 글자"처럼 글자만 넣는 요청이면 영상은 다시 만들지 않고 말풍선 위치를 찾아 글자를 얹어요(영상 비용 없음, 한글 정확). 장면을 바꾸는 요청이면 그 컷만 고쳐 다시 만들어요.
        </p>
      ) : null}
      <RefDrop project={project} />
      <label className="check-row">
        <input type="checkbox" checked={replan} onChange={(e) => setReplan(e.target.checked)} /> 캐릭터·장면 계획부터 새로 짜기(처음이거나 느낌을 바꿀 때)
      </label>
      <div className="btn-row">
        <button className="btn primary" disabled={busy || !cuts.length} onClick={() => run("all", "3D 애니메이션 · 모든 컷")}>
          모든 컷 3D로 만들기 (약 {est(cuts).toLocaleString()}원)
        </button>
        <button className="btn" disabled={busy || !sel} title={sel ? "" : "스토리보드나 타임라인에서 컷을 먼저 고르세요"} onClick={() => sel && run(String(sel.index), `3D 애니메이션 · 컷 ${sel.index}`)}>
          {sel ? `컷 ${sel.index}만 3D로 (약 ${est([sel]).toLocaleString()}원)` : "고른 컷만 3D로"}
        </button>
      </div>
      {aiPicks.length ? (
        <div className="anim-done">
          <div className="anim-done-head">
            <b>만든 3D 컷 {aiPicks.length}개</b>
            {project.animPlan?.summary ? <small>{project.animPlan.summary}</small> : null}
          </div>
          <div className="anim-clips">
            {aiPicks.map((p) => (
              <figure key={p.cut} className="anim-clip" title={`컷 ${p.cut} · 마우스를 올리면 재생`}>
                <video
                  src={media(project.dir, p.file)}
                  muted
                  loop
                  playsInline
                  preload="metadata"
                  onMouseEnter={(e) => void e.currentTarget.play()}
                  onMouseLeave={(e) => {
                    e.currentTarget.pause();
                    e.currentTarget.currentTime = 0;
                  }}
                />
                <figcaption>컷 {p.cut}</figcaption>
              </figure>
            ))}
          </div>
          {project.bubbles?.length ? (
            <div className="anim-bubbles">
              {project.bubbles.map((b) => {
                const stale = aiPicks.find((p) => p.cut === b.cut)?.sourceId !== b.sourceId;
                return (
                  <span key={b.cut} className={`chip ${stale ? "" : "ok"}`} title={stale ? "영상이 바뀌어 렌더에 들어가지 않아요. 다시 요청해 주세요." : "렌더할 때 말풍선 위치를 따라 얹어요"}>
                    컷 {b.cut} 말풍선: “{b.text}”{stale ? " (영상 바뀜)" : ""}
                    <button className="btn sm" disabled={busy} onClick={() => void runAndRerender(start, project, ["bubble", project.dir, "del", String(b.cut)], `컷 ${b.cut} 말풍선 글자 빼기`)}>
                      빼기
                    </button>
                  </span>
                );
              })}
            </div>
          ) : null}
          <div className="anim-next">
            <span>다음 할 일:</span>
            {voiceOn && !project.narration ? (
              <button className="btn sm primary" disabled={busy || !project.meta.voice} onClick={() => void start(["narrate", project.dir], "나레이션 만들기")}>
                ① 나레이션 만들기
              </button>
            ) : (
              <span className="chip ok">{voiceOn ? "나레이션 있음" : "목소리 없이(자막+음악)"}</span>
            )}
            <button className="btn sm primary" disabled={busy || (voiceOn && !project.narration)} onClick={() => void start(["render", project.dir], "영상 렌더")}>
              {voiceOn && !project.narration ? "② 렌더" : "렌더해서 완성 영상 보기"}
            </button>
          </div>
        </div>
      ) : null}
      <p className="muted small">이미 완성 영상이 있으면 만든 뒤 자동으로 다시 렌더해 미리보기에 바로 반영돼요. 금액은 대략값이에요(처음엔 계획 만들기 약 30~80원 추가). 다시 만들면 그만큼 더 들어요. AI가 만든 영상은 플랫폼에 올릴 때 'AI 생성 콘텐츠'로 표시해 주세요.</p>
    </Section>
  );
}

/** 개선 #1: 이 프로젝트에 넣을 소리를 자유롭게 조합(켜고 끄기, 무료) */
function SoundMix({ project }: { project: Project }) {
  const { start, busy } = useEngine();
  const m = project.meta;
  const items: { key: "voice" | "bgm" | "original"; label: string; hint: string; on: boolean }[] = [
    { key: "voice", label: "AI 나레이션", hint: m.voice?.name ? m.voice.name.split(" (")[0]! : "목소리는 아래에서 고르기", on: m.look?.voice !== false },
    { key: "bgm", label: "배경음악", hint: m.bgm?.title ?? "음악은 아래에서 고르기", on: m.sound?.bgm !== false },
    { key: "original", label: "촬영본 원본 소리", hint: (project.mine ?? []).length ? "내 영상의 현장음·말소리" : "내 영상을 넣으면 쓸 수 있어요", on: Boolean(m.footage?.keepAudio) },
  ];
  return (
    <Section title="넣을 소리" note="이 프로젝트에 넣을 소리를 골라 주세요. 여러 개를 함께 켜면 목소리가 나올 때 다른 소리는 자동으로 작아집니다. 바꾼 뒤 다시 렌더하면 반영돼요." right={<Free />}>
      <div className="sound-mix">
        {items.map((it) => (
          <button
            key={it.key}
            className={`sound-opt ${it.on ? "on" : ""}`}
            disabled={busy}
            aria-pressed={it.on}
            onClick={() => void start(["sound", project.dir, it.key, it.on ? "off" : "on"], `${it.label} ${it.on ? "빼기" : "넣기"}`)}
          >
            <span className="check" aria-hidden>{it.on ? "✓" : ""}</span>
            <span>
              <b>{it.label}</b>
              <small>{it.hint}</small>
            </span>
          </button>
        ))}
      </div>
    </Section>
  );
}

/** 1-13: 직접 촬영한 영상 넣기 → AI가 컷에 배치 */
/** 개선 #18: 맨 앞 "촬영본" 단계 — 넣어 두면 스크립트 단계에서 AI가 영상을 보고 스크립트를 짠다 */
function FootageView({ project }: { project: Project }) {
  const clips = project.mine ?? [];
  return (
    <>
      <MineSection project={project} intake />
      <Section title="다음은?" note="">
        <p className="sect-note">
          {clips.length
            ? "촬영본이 준비됐어요. 「스크립트」 단계에서 [촬영본 보고 스크립트 짜기]를 누르면 AI가 장면과 말소리를 보고 스크립트·스토리보드를 한 번에 짜요(유료, 승인 후). 소재·레퍼런스 단계는 필요 없으면 넘어가도 돼요."
            : "직접 찍은 영상이 있으면 여기에 넣어 주세요(휴대폰 AetherCut 앱에서 보낸 것도 여기로 와요). 없으면 아래 [촬영본 없이 다음 단계]로 넘어가 소재부터 시작해요."}
        </p>
      </Section>
    </>
  );
}

function MineSection({ project, intake = false }: { project: Project; intake?: boolean }) {
  const { start, busy } = useEngine();
  const clips = project.mine ?? [];
  const used = new Map<string, number[]>();
  for (const p of project.broll ?? []) {
    if (p.provider !== "mine") continue;
    const id = clips.find((c) => c.file === p.file)?.id;
    if (id) used.set(id, [...(used.get(id) ?? []), p.cut]);
  }
  const placed = [...used.values()].flat().length;
  return (
    <Section
      title="내 영상"
      note={clips.length ? `${clips.length}개 · ${placed}개 컷에 배치됨 · 직접 찍은 영상이 스톡보다 먼저 쓰입니다.` : "직접 촬영한 영상을 넣으면 AI가 장면을 보고 어울리는 컷과 구간에 배치합니다. 남는 컷만 스톡으로 채워요."}
      right={<span className="chip ok">넣기 무료 · 배치 유료</span>}
    >
      <div className="btn-row">
        <button
          className={`btn ${clips.length ? "" : "primary"}`}
          disabled={busy}
          onClick={async () => {
            const files = await window.aether.pickVideos();
            if (files.length) void start(["footage", project.dir, ...files], `내 영상 넣기 · ${files.length}개`);
          }}
        >
          영상·폴더 넣기
        </button>
        {!intake ? (
          <button className={`btn ${clips.length ? "primary" : ""}`} disabled={busy || !clips.length || !project.storyboard} onClick={() => void start(["footage-place", project.dir], "내 영상 컷에 배치")}>
            AI로 컷에 배치
          </button>
        ) : null}
        {clips.length ? (
          <button className="btn ghost sm" onClick={() => void window.aether.revealProject(project.dir, "assets", "mine")}>
            Finder에서 보기
          </button>
        ) : null}
        {placed ? (
          <button className="btn ghost sm" disabled={busy} onClick={() => void start(["footage-remove", project.dir], "내 영상 배치 모두 빼기")}>
            배치 모두 빼기
          </button>
        ) : null}
      </div>
      {clips.length && !intake ? (
        <>
          <p className="sect-note">
            촬영본만으로 영상을 만들 수도 있어요. AI가 좋은 구간을 골라 순서를 짜고 자막을 붙입니다(원본 소리 살림). 지금 스크립트·스토리보드는 새로 바뀝니다.
          </p>
          <AskRow
            placeholder="원하는 분위기(선택) 예: 감동적으로, 웃기게"
            button="촬영본으로 영상 짜기"
            onRun={(t) => void start(["footage-make", project.dir, ...(t ? [t] : [])], "촬영본으로 영상 짜기")}
          />
        </>
      ) : null}
      {clips.length ? (
        <div className="mine-grid">
          {clips.map((c) => (
            <div key={c.id} className="mine">
              <div className="mine-frames">
                {c.frames.slice(0, 3).map((f) => (
                  <img key={f.file} src={media(project.dir, f.file)} alt="" />
                ))}
              </div>
              <div className="mine-txt">
                <b>
                  {c.id} · {sec(c.duration)}
                  {used.get(c.id) ? <span className="chip ok">컷 {used.get(c.id)!.join(", ")}</span> : null}
                </b>
                <small title={c.name}>{c.description ?? c.name}</small>
                <button
                  className="btn ghost sm mine-del"
                  disabled={busy}
                  onClick={() => {
                    const cuts = used.get(c.id);
                    const ok = window.confirm(`내 영상 ${c.id}(${c.name})를 뺄까요?${cuts ? `\n이 영상을 쓰던 컷 ${cuts.join(", ")}번은 비게 돼요.` : ""}\n프로젝트 안 복사본만 지우고, 휴대폰·Mac의 원본 영상은 그대로예요.`);
                    if (ok) void start(["footage-delete", project.dir, c.id], `내 영상 빼기 · ${c.id}`);
                  }}
                >
                  빼기
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </Section>
  );
}

function VoicePicker({ project }: { project: Project }) {
  const { start, busy } = useEngine();
  const [tab, setTab] = useState<"typecast" | "google">(project.meta.voice?.provider === "google" ? "google" : "typecast");
  const [tc, setTc] = useState<TypecastVoice[]>([]);
  const [gg, setGg] = useState<GoogleVoice[]>([]);
  const [q, setQ] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const load = async () => {
    setTc((await window.aether.workspaceJson<TypecastVoice[]>("voices-typecast.json")) ?? []);
    setGg((await window.aether.workspaceJson<GoogleVoice[]>("voices-google.json")) ?? []);
  };
  useEffect(() => {
    void load();
    return () => audio.current?.pause();
  }, []);
  const cur = project.meta.voice?.id;
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    const hit = tc.filter((v) => !s || v.name.toLowerCase().includes(s) || v.uses.toLowerCase().includes(s) || v.gender === s || v.age === s);
    return hit.sort((a, b) => Number(b.id === cur) - Number(a.id === cur)).slice(0, 60);
  }, [tc, q, cur]);
  const play = (id: string, url?: string) => {
    audio.current?.pause();
    if (!url || playing === id) return setPlaying(null);
    audio.current = new Audio(url);
    audio.current.onended = () => setPlaying(null);
    void audio.current.play();
    setPlaying(id);
  };
  const list = tab === "typecast" ? tc : gg;
  return (
    <div className="picker-box">
      <div className="tabs small" role="tablist">
        <button className={`tab ${tab === "typecast" ? "on" : ""}`} onClick={() => setTab("typecast")}>
          타입캐스트 <span className="tab-note">API 요금제</span>
        </button>
        <button className={`tab ${tab === "google" ? "on" : ""}`} onClick={() => setTab("google")}>
          Google <span className="tab-note">월 100만 자 무료</span>
        </button>
      </div>
      {!list.length ? (
        <button className="btn sm" disabled={busy} onClick={async () => (await start(["voices", tab], "목소리 목록 불러오기")) && load()}>
          목록 불러오기 (무료)
        </button>
      ) : null}
      {tab === "typecast" && tc.length ? (
        <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`이름·용도로 찾기 (${tc.length}개) · 예: 필재, 서현, Shorts, 여성`} />
      ) : null}
      <div className="voice-list">
        {tab === "typecast"
          ? shown.map((v) => (
              <div key={v.id} className={`voice ${cur === v.id ? "on" : ""}`}>
                <button className="play sm" aria-label="미리 듣기" disabled={!v.preview} onClick={() => play(v.id, v.preview)}>
                  <PlayIcon pause={playing === v.id} />
                </button>
                <div className="voice-txt">
                  <b>{v.name}</b>
                  <small>
                    {v.gender} · {v.age} · {v.uses}
                  </small>
                </div>
                {cur === v.id ? (
                  <span className="chip ok">사용 중</span>
                ) : (
                  <button className="btn sm" disabled={busy} onClick={() => void start(["voice", project.dir, "typecast", v.id], `목소리 정하기 · ${v.name}`)}>
                    고르기
                  </button>
                )}
              </div>
            ))
          : gg.map((v) => (
              <div key={v.id} className={`voice ${cur === v.id ? "on" : ""}`}>
                <button
                  className="play sm"
                  aria-label="미리 듣기"
                  disabled={busy}
                  title="한국어 샘플(약 30자, 무료 한도)"
                  onClick={() => void start(["voices", "google", String(v.no)], `미리 듣기 · ${v.name}`)}
                >
                  <PlayIcon />
                </button>
                <div className="voice-txt">
                  <b>{v.name}</b>
                  <small>{v.gender}</small>
                </div>
                {cur === v.id ? (
                  <span className="chip ok">사용 중</span>
                ) : (
                  <button className="btn sm" disabled={busy} onClick={() => void start(["voice", project.dir, "google", String(v.no)], `목소리 정하기 · ${v.name}`)}>
                    고르기
                  </button>
                )}
              </div>
            ))}
      </div>
    </div>
  );
}

function MusicPicker({ project }: { project: Project }) {
  const { start, busy } = useEngine();
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<number | null>(null);
  useEffect(() => () => audio.current?.pause(), []);
  const toggle = (no: number, url: string) => {
    audio.current?.pause();
    if (playing === no) return setPlaying(null);
    audio.current = new Audio(url);
    audio.current.onended = () => setPlaying(null);
    void audio.current.play();
    setPlaying(no);
  };
  return (
    <Section
      title="배경음악"
      note={`지금: ${project.meta.bgm?.title ?? "없음"} · Freesound의 CC0(완전 무료·출처 표기 불필요) 음악만 찾습니다. 비워 두면 영상 스타일에 맞게, 말로 적으면(예: 스크립트에 맞게 밝은 느낌) AI가 검색어로 바꿔 찾아요(약 10원, 승인 후).`}
      right={<Free />}
    >
      <AskRow placeholder="비워 두거나 원하는 분위기를 말로 · 예: 스크립트에 맞게 귀엽고 밝은 느낌 / calm piano" button="음악 찾기" onRun={(q) => void start(["music", project.dir, ...(q ? [q] : [])], "배경음악 찾기")} />
      {project.music && !project.music.list.length ? (
        <div className="notice warn">
          "{project.music.query}"(으)로는 찾은 음악이 없어요. 분위기를 짧게 적어 다시 찾아 보세요. 예: 잔잔한 피아노, 밝은 우쿨렐레, cute playful
        </div>
      ) : null}
      {project.music?.list.length ? (
        <div className="voice-list">
          {project.music.list.map((m) => (
            <div key={m.no} className={`voice ${project.meta.bgm?.title === m.name ? "on" : ""}`}>
              <button className="play sm" aria-label="미리 듣기" onClick={() => toggle(m.no, m.preview)}>
                <PlayIcon pause={playing === m.no} />
              </button>
              <div className="voice-txt">
                <b>{m.name}</b>
                <small>
                  {m.duration}초 · {m.username} · {m.tags.slice(0, 4).join(", ")}
                </small>
              </div>
              {project.meta.bgm?.title === m.name ? (
                <span className="chip ok">사용 중</span>
              ) : (
                <button className="btn sm" disabled={busy} onClick={() => void start(["music-pick", project.dir, String(m.no)], `배경음악 정하기 · ${m.name}`)}>
                  고르기
                </button>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </Section>
  );
}

// ⑥ 편집
function EditView({ project }: { project: Project }) {
  const { start, busy } = useEngine();
  return (
    <>
      <Section title={project.final ? "다시 렌더하기" : "영상 만들기(렌더)"} note="배경 영상·자막·목소리·음악을 합쳐 1080×1920 영상을 만듭니다. 1~3분 걸려요." right={<Free />}>
        {blockerOf("edit", project) ? <div className="notice warn">{blockerOf("edit", project)}</div> : null}
        <button className="btn primary" disabled={busy || Boolean(blockerOf("edit", project))} onClick={() => void start(["render", project.dir], "영상 렌더")}>
          {project.final ? "다시 렌더" : "렌더 시작"}
        </button>
      </Section>
      <SoundMeter project={project} />
      <BgmVolume project={project} />
      {project.props ? (
        <div className="facts-grid">
          <div className="fact">
            <span>완성 영상</span>
            <b>{project.props.totalSeconds.toFixed(1)}초</b>
            <small>1080×1920 · 오른쪽 미리보기에서 재생</small>
          </div>
          <div className="fact">
            <span>스타일</span>
            <b>{project.props.style.name}</b>
            <small>{project.meta.template ? `템플릿 ${project.meta.template}` : "기본 스타일"}</small>
          </div>
          <div className="fact">
            <span>컷</span>
            <b>{project.props.cuts.length}개</b>
            <small>아래 타임라인에서 위치 확인</small>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** 개선 #22: 소스별 소리 미터 + 업로드 플랫폼 기준 최종 크기 */
const METER_MIN = -40; // 미터 왼쪽 끝(LUFS)
const METER_MAX = 0;
const pctOf = (v: number) => Math.max(0, Math.min(100, ((v - METER_MIN) / (METER_MAX - METER_MIN)) * 100));
const SRC_COLOR: Record<string, string> = { voice: "#7fe3f0", bgm: "#e9c77b", original: "#9dbcff", final: "var(--accent)" };

function Meter({ label, color, level, target, note }: { label: string; color: string; level: MixLevel; target?: { lufs: number; tp: number }; note?: string }) {
  const v = level.lufs;
  const max = Math.max(1, level.levels.length);
  return (
    <div className="smeter">
      <div className="sm-head">
        <span className="sm-dot" style={{ background: color }} />
        <b>{label}</b>
        <span className="sm-num">{v === null ? "소리 없음" : `${v.toFixed(1)} LUFS`}</span>
        <span className="sm-peak">{level.peak === null ? "" : `최고 ${level.peak.toFixed(1)} dBTP`}</span>
        {note ? <span className="sm-note">{note}</span> : null}
      </div>
      <div className="sm-bar">
        {target ? <i className="sm-target" style={{ left: `${pctOf(target.lufs - 1)}%`, width: `${pctOf(target.lufs + 1) - pctOf(target.lufs - 1)}%` }} title={`목표 ${target.lufs} LUFS`} /> : null}
        {v !== null ? <span className="sm-fill" style={{ width: `${pctOf(v)}%`, background: color }} /> : null}
        {level.peak !== null ? <i className="sm-pk" style={{ left: `${pctOf(level.peak)}%` }} /> : null}
      </div>
      <svg className="sm-spark" viewBox={`0 0 ${max} 20`} preserveAspectRatio="none" aria-hidden>
        <polyline fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" points={level.levels.map((x, i) => `${i},${20 - (pctOf(x) / 100) * 20}`).join(" ")} />
      </svg>
    </div>
  );
}

function SoundMeter({ project }: { project: Project }) {
  const { start, busy } = useEngine();
  const mix = project.mix;
  const platform: Platform = project.meta.sound?.platform ?? "youtube";
  const t = PLATFORMS[platform];
  const stale = mix && mix.platform !== platform;
  return (
    <Section
      title="소리 미터 · 업로드 기준 맞추기"
      note={`렌더할 때 소리를 ${t.label} 기준(${t.lufs} LUFS · 최고 ${t.tp} dBTP)에 맞춰요. 너무 크면 플랫폼이 줄이고, 너무 작으면 다른 영상보다 작게 들려요. 소스별 크기는 최종 영상에서 들리는 크기예요.`}
      right={<Free />}
    >
      <div className="btn-row">
        <span className="dim">올릴 곳</span>
        {(Object.keys(PLATFORMS) as Platform[]).map((k) => (
          <button
            key={k}
            className={`btn sm ${k === platform ? "primary" : "ghost"}`}
            disabled={busy}
            title={`${PLATFORMS[k].lufs} LUFS · 최고 ${PLATFORMS[k].tp} dBTP`}
            onClick={() => k !== platform && void start(["sound", project.dir, "platform", k], `올릴 곳: ${PLATFORMS[k].label}`)}
          >
            {PLATFORMS[k].label} {PLATFORMS[k].lufs}
          </button>
        ))}
        {stale ? (
          <button className="btn sm primary" disabled={busy || Boolean(blockerOf("edit", project))} onClick={() => void start(["render", project.dir], "영상 렌더 · 소리 기준 반영")}>
            이 기준으로 다시 렌더
          </button>
        ) : null}
      </div>
      {mix ? (
        <div className="smeters">
          {mix.sources.map((s) => (
            <Meter key={s.key} label={s.label} color={SRC_COLOR[s.key]!} level={s} />
          ))}
          <Meter
            label="최종 (영상에 들어간 소리)"
            color={SRC_COLOR.final!}
            level={mix.after}
            target={mix.target}
            note={mix.before.lufs !== null ? `맞추기 전 ${mix.before.lufs.toFixed(1)} → ${mix.gainDb >= 0 ? "+" : ""}${mix.gainDb.toFixed(1)}dB` : undefined}
          />
          <p className="sect-note">
            초록 칸 = {PLATFORMS[mix.platform].label} 목표({mix.target.lufs} LUFS) · 흰 선 = 가장 큰 순간 · 아래 선 = 시간에 따른 크기.
            {mix.sources.length > 1 ? " 소스끼리 너무 차이 나면 '배경음악 크기'로 조절하세요(말소리보다 음악이 4~8 작으면 듣기 편해요)." : ""}
            {stale ? " 올릴 곳을 바꿨어요 — 다시 렌더하면 새 기준으로 맞춰요." : ""}
          </p>
        </div>
      ) : (
        <p className="sect-note">한 번 렌더하면 소스별 소리 크기가 여기에 나와요.</p>
      )}
    </Section>
  );
}

/** 개선 #21: 배경음악 크기 조절(기본 대비 %) → 다시 렌더(무료) */
function BgmVolume({ project }: { project: Project }) {
  const { start, busy } = useEngine();
  const saved = project.meta.sound?.bgmVolume ?? 100;
  const [pct, setPct] = useState(saved);
  useEffect(() => setPct(saved), [saved]);
  if (project.meta.sound?.bgm === false || !project.meta.bgm) return null;
  const voiceOn = project.meta.look?.voice !== false;
  const original = Boolean(project.meta.footage?.keepAudio);
  const base = voiceOn ? "나레이션 아래로 작게" : original ? "촬영본 소리보다 조금 작게" : "음악만 있어 원래 크기";
  const atMax = project.props?.bgm ? project.props.bgm.volume >= 1 && pct >= saved : false;
  return (
    <Section title="배경음악 크기" note={`100% = 기본(${base}). 바꾼 뒤 [이 크기로 다시 렌더]를 누르면 영상에 반영돼요.`} right={<Free />}>
      <div className="vol-row">
        <span className="vol-icon" aria-hidden>
          🔈
        </span>
        <input type="range" min={0} max={300} step={10} value={pct} disabled={busy} onChange={(e) => setPct(Number(e.target.value))} aria-label="배경음악 크기" />
        <span className="vol-icon" aria-hidden>
          🔊
        </span>
        <b className="vol-val">{pct === 0 ? "끔" : `${pct}%`}</b>
      </div>
      <div className="btn-row">
        {[50, 100, 150, 200].map((v) => (
          <button key={v} className={`btn sm ${pct === v ? "primary" : "ghost"}`} disabled={busy} onClick={() => setPct(v)}>
            {v === 100 ? "기본" : `${v}%`}
          </button>
        ))}
        <button
          className="btn primary"
          disabled={busy || Boolean(blockerOf("edit", project))}
          onClick={async () => {
            if (pct !== saved && !(await start(["sound", project.dir, "bgm-volume", String(pct)], `배경음악 크기 ${pct}%`))) return;
            void start(["render", project.dir], "영상 렌더");
          }}
        >
          이 크기로 다시 렌더
        </button>
      </div>
      {atMax ? <p className="sect-note">이미 음악 원래 크기예요. 더 키워도 소리가 깨지지 않게 여기서 멈춰요.</p> : null}
    </Section>
  );
}

// ⑦ 업로드
function UploadView({ project }: { project: Project }) {
  const { start } = useEngine();
  const [copied, setCopied] = useState(false);
  return (
    <>
      <Section title={project.upload ? "업로드 글 다시 만들기" : "업로드 글 만들기"} note="제목 3개·설명·해시태그·썸네일 문구를 만들고, 올리기 전 확인 사항을 검사합니다." right={<Paid />}>
        {blockerOf("upload", project) ? <div className="notice warn">{blockerOf("upload", project)}</div> : null}
        <AskRow
          disabled={Boolean(blockerOf("upload", project))}
          placeholder="추가 요청 (선택) · 예: 제목에 숫자 넣기"
          button={project.upload ? "다시 만들기" : "만들기"}
          primary={!project.upload}
          onRun={(r) => void start(["upload", project.dir, ...(r ? [r] : [])], "업로드 글 만들기")}
        />
      </Section>
      {project.upload ? (
        <>
          <div className="row-end">
            <button
              className="btn sm"
              onClick={() => {
                void navigator.clipboard.writeText(project.upload ?? "");
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? "복사했어요" : "전체 복사"}
            </button>
          </div>
          <pre className="doc">{project.upload}</pre>
        </>
      ) : null}
    </>
  );
}
