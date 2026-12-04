import { useState } from "react";
import { media, type Project } from "./types";

const reload = () => window.dispatchEvent(new Event("aether:reload"));
const errText = (e: unknown) => String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/**
 * AI 요청 칸의 참고 이미지 첨부: 끌어다 놓기 또는 [파일 첨부].
 * 프로젝트(assets/ai3d/refs)에 JPEG로 저장되고, AI 3D 계획·캐릭터 시트·장면 그림과 AI 도우미가 함께 봅니다(최대 6장).
 */
export function RefDrop({ project, compact = false }: { project: Project; compact?: boolean }) {
  const [over, setOver] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const refs = project.refs ?? [];
  const add = async (paths: string[]) => {
    setMsg(null);
    if (!paths.length) return;
    try {
      await window.aether.addRefs(project.dir, paths);
      reload();
    } catch (e) {
      setMsg(errText(e));
    }
  };
  return (
    <div
      className={`refdrop ${over ? "over" : ""} ${compact ? "compact" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name));
        if (!files.length) return setMsg("이미지 파일만 넣을 수 있어요.");
        void add(files.map((f) => window.aether.pathForFile(f)));
      }}
    >
      {refs.length ? (
        <div className="ref-thumbs">
          {refs.map((r) => (
            <span key={r.name} className="ref-thumb">
              <img src={media(project.dir, r.rel)} alt="참고 이미지" />
              <button
                aria-label="빼기"
                title="이 참고 이미지 빼기"
                onClick={() => void window.aether.removeRef(project.dir, r.name).then(reload)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <div className="ref-hint">
        <span>{refs.length ? `참고 이미지 ${refs.length}/6 · 더 끌어다 놓기` : "제품 사진·캐릭터 예시 등 참고 이미지를 여기에 끌어다 놓거나"}</span>
        <button className="btn sm" onClick={() => void window.aether.pickImages().then(add)}>
          파일 첨부
        </button>
      </div>
      {msg ? <div className="notice warn">{msg}</div> : null}
    </div>
  );
}
