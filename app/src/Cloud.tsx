import { useEffect, useState } from "react";
import type { CloudProject, ProjectSummary, SyncState } from "./types";

const clean = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
const when = (t: number | string | null | undefined) => {
  if (!t) return "";
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const mb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}GB` : `${Math.max(1, Math.round(n / 1e6))}MB`);
const reload = () => window.dispatchEvent(new Event("aether:reload"));

/** 6-1 설정 창: 구글 계정 동기화 + 클라우드 프로젝트(올리기·받기) */
export function CloudSection() {
  const [st, setSt] = useState<SyncState | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [cloud, setCloud] = useState<CloudProject[]>([]);
  const [local, setLocal] = useState<ProjectSummary[]>([]);

  const loadLists = async () => {
    setLocal(await window.aether.listProjects());
    try {
      setCloud(await window.aether.cloudList());
    } catch (e) {
      setMsg(clean(e));
    }
  };
  useEffect(() => {
    void window.aether.syncStatus().then((s) => {
      setSt(s);
      if (s.signedIn) void loadLists();
    });
    const off1 = window.aether.onSync((s) => setSt(s));
    const off2 = window.aether.onCloudProgress((p) => setMsg(p.msg));
    return () => {
      off1();
      off2();
    };
  }, []);

  const act = async (key: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(key);
    setMsg("");
    try {
      await fn();
      setMsg(done);
    } catch (e) {
      setMsg(clean(e));
    } finally {
      setBusy(null);
    }
  };

  if (!st) return null;
  const cloudOf = (folder: string) => cloud.find((c) => c.folder === folder);
  const onlyCloud = cloud.filter((c) => !local.some((l) => l.dir === c.folder));

  return (
    <section className="set-sec">
      <h3>구글 계정 동기화</h3>
      <p className="set-note">
        구글로 로그인하면 API 키 · 설정 · 내 프롬프트 · 템플릿 · 소재 조사 · AI 사용 기록이 내 구글 드라이브의 AetherCut 전용 숨은 공간에 보관돼요(드라이브 화면엔 안 보여요). 다른 Mac에서 AetherCut을 설치하고 같은 계정으로 로그인하면 그대로 이어서 쓸 수 있어요. 영상 프로젝트는 커서 아래에서 골라 올리고 받아요.
      </p>
      {!st.configured ? <div className="notice warn">이 버전에는 구글 로그인 설정이 아직 없어요. 새 버전으로 업데이트해 주세요.</div> : null}
      {st.signedIn ? (
        <div className="set-row wrap">
          <span>
            <b>{st.email || "구글 계정"}</b> 로그인됨 ·{" "}
            {st.syncing ? "동기화 중…" : st.lastSync ? `마지막 동기화 ${when(st.lastSync)}` : "아직 동기화 전"}
          </span>
          <button className="btn sm" disabled={st.syncing || Boolean(busy)} onClick={() => void act("sync", async () => { const r = await window.aether.syncNow(); setSt(r); if (r.error) throw new Error(r.error); reload(); await loadLists(); }, "동기화했습니다.")}>
            지금 동기화
          </button>
          <button className="btn sm" disabled={Boolean(busy)} onClick={() => void act("out", async () => setSt(await window.aether.signOut()), "로그아웃했습니다. 이 Mac의 키·프로젝트는 그대로 있어요.")}>
            로그아웃
          </button>
        </div>
      ) : (
        <div className="set-row wrap">
          <button
            className="btn primary"
            disabled={!st.configured || Boolean(busy)}
            onClick={() =>
              void act(
                "in",
                async () => {
                  setMsg("브라우저에서 구글 계정을 고르고 허용을 눌러 주세요…");
                  setSt(await window.aether.signIn());
                  reload();
                  await loadLists();
                },
                "로그인하고 동기화했습니다.",
              )
            }
          >
            {busy === "in" ? "브라우저에서 로그인 중…" : "Google로 로그인"}
          </button>
        </div>
      )}
      {st.error ? <div className="notice warn">⚠️ {st.error}</div> : null}
      {st.signedIn && st.mobile === "relogin" ? (
        <div className="notice warn">📱 휴대폰 앱에서 프로젝트를 보려면 [로그아웃] → [Google로 로그인]을 한 번 다시 해 주세요(구글 화면에서 칸 2개 모두 체크). 키·설정·프로젝트는 그대로 있어요.</div>
      ) : st.signedIn && st.mobile ? (
        <div className="notice warn">📱 {st.mobile}</div>
      ) : null}
      {msg ? <p className="set-note">{msg}</p> : null}

      {st.signedIn ? (
        <>
          <h4 className="cloud-title">영상 프로젝트</h4>
          <table className="spend-table cloud-table">
            <thead>
              <tr>
                <th>프로젝트</th>
                <th>클라우드</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {local.map((p) => {
                const c = cloudOf(p.dir);
                return (
                  <tr key={p.dir}>
                    <td>{p.name}</td>
                    <td className="dim">{c ? `${when(c.updatedAt)} 올림 · ${mb(c.size)}${c.device ? ` · ${c.device}` : ""}` : "없음"}</td>
                    <td className="cloud-btns">
                      <button
                        className="btn sm"
                        disabled={Boolean(busy)}
                        onClick={() => void act(`up:${p.dir}`, async () => setCloud(await window.aether.cloudUpload(p.dir)), `「${p.name}」을(를) 클라우드에 올렸습니다.`)}
                      >
                        {busy === `up:${p.dir}` ? "올리는 중…" : c ? "다시 올리기" : "올리기"}
                      </button>
                      {c ? (
                        <button
                          className="btn sm"
                          disabled={Boolean(busy)}
                          title="이 Mac의 같은 프로젝트는 휴지통으로 옮기고 클라우드 것으로 바꿔요"
                          onClick={() => {
                            if (!confirmSafe(`이 Mac의 「${p.name}」을(를) 휴지통으로 옮기고 클라우드 것(${when(c.updatedAt)})으로 바꿀까요?`)) return;
                            void act(`down:${c.id}`, async () => { await window.aether.cloudDownload(c.id); reload(); await loadLists(); }, `「${p.name}」을(를) 클라우드 것으로 바꿨습니다.`);
                          }}
                        >
                          {busy === `down:${c.id}` ? "받는 중…" : "클라우드 것으로 바꾸기"}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
              {onlyCloud.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td className="dim">
                    {when(c.updatedAt)} 올림 · {mb(c.size)}
                    {c.device ? ` · ${c.device}` : ""} · 이 Mac엔 없음
                  </td>
                  <td className="cloud-btns">
                    <button className="btn sm primary" disabled={Boolean(busy)} onClick={() => void act(`down:${c.id}`, async () => { await window.aether.cloudDownload(c.id); reload(); await loadLists(); }, `「${c.name}」을(를) 이 Mac으로 받았습니다.`)}>
                      {busy === `down:${c.id}` ? "받는 중…" : "이 Mac으로 받기"}
                    </button>
                    <button
                      className="btn sm"
                      disabled={Boolean(busy)}
                      onClick={() => {
                        if (!confirmSafe(`클라우드의 「${c.name}」을(를) 지울까요? (이 Mac에는 없어요)`)) return;
                        void act(`del:${c.id}`, async () => setCloud(await window.aether.cloudDelete(c.id)), "클라우드에서 지웠습니다.");
                      }}
                    >
                      지우기
                    </button>
                  </td>
                </tr>
              ))}
              {!local.length && !onlyCloud.length ? (
                <tr>
                  <td colSpan={3} className="dim">
                    아직 프로젝트가 없어요.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          <p className="set-note dim">배경 영상 손질본처럼 다시 만들 수 있는 파일은 빼고 올려요(렌더할 때 다시 만들어짐). 두 Mac에서 같은 프로젝트를 동시에 고치면 나중에 올린 것이 남아요.</p>
        </>
      ) : null}
    </section>
  );
}

/** 확인 창(앱 안 기본 confirm) */
function confirmSafe(text: string) {
  return window.confirm(text);
}
