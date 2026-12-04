import { useEffect, useState } from "react";
import type { UpdateState } from "./types";

/** 자동 업데이트 상태(electron/updater.mjs) */
export function useUpdate() {
  const [st, setSt] = useState<UpdateState | null>(null);
  useEffect(() => {
    void window.aether.updateState().then(setSt);
    return window.aether.onUpdate(setSt);
  }, []);
  return st;
}

const err = (e: unknown) => String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/** 위쪽 막대: 새 버전이 있을 때만 보인다 */
export function UpdateChip({ onOpen }: { onOpen: () => void }) {
  const st = useUpdate();
  if (!st || !["available", "downloading", "preparing", "ready"].includes(st.status)) return null;
  const label =
    st.status === "available" ? `새 버전 ${st.latest?.version}` : st.status === "downloading" ? `업데이트 받는 중 ${st.progress}%` : st.status === "preparing" ? "업데이트 준비 중…" : "업데이트 준비됨 · 다시 시작";
  return (
    <button className={`btn sm update-chip ${st.status === "ready" ? "ready" : ""}`} onClick={onOpen} title="설정 → 업데이트">
      <span className="dot" />
      {label}
    </button>
  );
}

/** 설정 창의 업데이트 칸 */
export function UpdateSection() {
  const st = useUpdate();
  const [msg, setMsg] = useState<string | null>(null);
  if (!st) return null;
  const busy = ["checking", "downloading", "preparing"].includes(st.status);
  const status =
    st.status === "dev"
      ? "개발용으로 실행 중이라 업데이트를 확인하지 않아요(설치한 앱에서만 동작)."
      : st.status === "checking"
        ? "확인하는 중…"
        : st.status === "none"
          ? "최신 버전이에요."
          : st.status === "available"
            ? `새 버전 ${st.latest?.version}이 있어요${st.latest?.size ? ` (${Math.round(st.latest.size / 1048576)}MB)` : ""}.`
            : st.status === "downloading"
              ? `내려받는 중… ${st.progress}%`
              : st.status === "preparing"
                ? "새 앱을 준비하는 중…"
                : st.status === "ready"
                  ? `새 버전 ${st.latest?.version} 준비 완료. 다시 시작하면 바뀌어요(프로젝트·키는 그대로).`
                  : st.status === "error"
                    ? `확인하지 못했어요: ${st.error}`
                    : "아직 확인하지 않았어요.";
  return (
    <section className="set-sec">
      <h3>업데이트</h3>
      <p className="set-note">
        지금 버전 {st.current} · 앱을 켤 때와 6시간마다 새 버전을 확인합니다. 새 버전은 내려받은 뒤 파일이 맞는지(지문) 확인하고, 다시 시작할 때 바꿔 끼웁니다.
      </p>
      <div className="set-row wrap">
        <span className="set-val">{status}</span>
      </div>
      {st.error && st.status !== "error" ? <div className="notice warn">{st.error}</div> : null}
      {st.latest?.notes?.length && ["available", "downloading", "preparing", "ready"].includes(st.status) ? (
        <ul className="credits">
          {st.latest.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      ) : null}
      {msg ? <div className="notice warn">{msg}</div> : null}
      <div className="set-row wrap">
        <button className="btn sm" disabled={busy || st.status === "dev"} onClick={() => void window.aether.checkUpdate().catch((e) => setMsg(err(e)))}>
          지금 확인
        </button>
        {st.status === "available" ? (
          <button className="btn sm primary" onClick={() => void window.aether.downloadUpdate().catch((e) => setMsg(err(e)))}>
            업데이트 받기
          </button>
        ) : null}
        {st.status === "ready" ? (
          <button className="btn sm primary" onClick={() => void window.aether.applyUpdate().catch((e) => setMsg(err(e)))}>
            다시 시작해서 적용
          </button>
        ) : null}
      </div>
    </section>
  );
}
