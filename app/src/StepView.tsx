import { useState } from "react";
import { media, type Project } from "./types";

type Props = { stepKey: string; project: Project; selectedCut: number | null; onSelectCut: (index: number) => void };

/** 단계별 작업 화면. 4-1에서는 스크립트·스토리보드·소스·업로드를 실제 데이터로 보여 주고, 나머지는 4-2에서 채운다. */
export function StepView({ stepKey, project, selectedCut, onSelectCut }: Props) {
  if (stepKey === "storyboard") return <Storyboard project={project} selectedCut={selectedCut} onSelectCut={onSelectCut} />;
  if (stepKey === "script") return <ScriptView project={project} />;
  if (stepKey === "source") return <SourceView project={project} />;
  if (stepKey === "upload") return <UploadView project={project} />;
  if (stepKey === "edit") return <EditView project={project} />;
  return (
    <div className="empty">
      이 단계 화면은 4-2에서 만듭니다.
      <br />
      지금은 터미널 엔진으로 진행한 결과만 확인할 수 있어요.
    </div>
  );
}

function Storyboard({ project, selectedCut, onSelectCut }: Omit<Props, "stepKey">) {
  const board = project.storyboard;
  if (!board) return <div className="empty">아직 스토리보드가 없습니다.</div>;
  const picks = new Map((project.broll ?? []).map((p) => [p.cut, p]));
  const rendered = new Map((project.props?.cuts ?? []).map((c) => [c.index, c]));
  const missing = board.cuts.filter((c) => !picks.has(c.index)).length;
  return (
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
          const src = rendered.get(c.index)?.src;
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
                {src ? <video src={`${media(project.dir, src)}#t=0.6`} preload="metadata" muted /> : <div className="no-video">영상 없음</div>}
                <span className="dur">{(c.end - c.start).toFixed(1)}초</span>
              </div>
              <div className="cut-body">
                <div className="cut-head">
                  <b>컷 {c.index}</b>
                  {pick ? <span className="chip ok">{pick.lowRes ? "맞음 · 화질 낮음" : "맞음"}</span> : <span className="chip warn">영상 없음</span>}
                </div>
                <p className="sub">{c.subtitle.join(" ")}</p>
                <p className="vis">{c.visual}</p>
              </div>
            </button>
          );
        })}
      </div>
    </>
  );
}

function ScriptView({ project }: { project: Project }) {
  const s = project.script;
  const [shown, setShown] = useState(s ? s.selected - 1 : 0);
  if (!s) return <div className="empty">아직 스크립트가 없습니다.</div>;
  const v = s.versions[shown];
  return (
    <>
      <div className="tabs" role="tablist">
        {s.versions.map((x, i) => (
          <button key={i} role="tab" aria-selected={i === shown} className={`tab ${i === shown ? "on" : ""}`} onClick={() => setShown(i)}>
            {i + 1}안 · {x.label} {i + 1 === s.selected ? <span className="chip ok">선택됨</span> : null}
          </button>
        ))}
      </div>
      <ol className="lines">
        {v?.lines.map((l, i) => (
          <li key={i}>
            <span className="sec">{l.section === "hook" ? "훅" : l.section === "cta" ? "마무리" : "본문"}</span>
            <span>{l.text}</span>
          </li>
        ))}
      </ol>
    </>
  );
}

function SourceView({ project }: { project: Project }) {
  const picks = project.broll ?? [];
  const total = project.storyboard?.cuts.length ?? 0;
  return (
    <div className="facts-grid">
      <div className="fact">
        <span>배경 영상</span>
        <b>
          {picks.length} / {total}컷
        </b>
        <small>Pixabay · AI 확인 후 고름</small>
      </div>
      <div className="fact">
        <span>화질 낮을 수 있음</span>
        <b>{picks.filter((p) => p.lowRes).length}컷</b>
        <small>가로 영상을 세로로 자른 경우</small>
      </div>
      <div className="fact">
        <span>목소리</span>
        <b>{project.meta.voice ? project.meta.voice.name.split(" - ")[0] : "없음"}</b>
        <small>{project.props?.lines.some((l) => l.audio) ? "AI 나레이션 사용" : "이 영상은 자막 + 음악만"}</small>
      </div>
      <div className="fact">
        <span>배경음악</span>
        <b>{project.meta.bgm?.title ?? "없음"}</b>
        <small>{project.meta.bgm?.credit ?? ""}</small>
      </div>
    </div>
  );
}

function EditView({ project }: { project: Project }) {
  if (!project.props) return <div className="empty">아직 렌더하지 않았습니다.</div>;
  return (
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
  );
}

function UploadView({ project }: { project: Project }) {
  if (!project.upload) return <div className="empty">아직 업로드 글을 만들지 않았습니다.</div>;
  return <pre className="doc">{project.upload}</pre>;
}
