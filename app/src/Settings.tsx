import { Fragment, useEffect, useState } from "react";
import { ANIM_MODELS, type AnimModel, type KeyInfo, type Project, type ProjectSpend, type Settings as S } from "./types";
import { CloudSection } from "./Cloud";
import { UpdateSection } from "./Update";

const PRESETS: { id: "vlog" | "minimal" | "punchy"; name: string; hint: string }[] = [
  { id: "vlog", name: "브이로그", hint: "부드러운 자막·느린 확대" },
  { id: "minimal", name: "미니멀", hint: "작고 깔끔한 자막" },
  { id: "punchy", name: "펀치", hint: "큰 글씨·빠른 전환" },
];

const WHERE: Record<KeyInfo["where"], string> = { keychain: "키체인에 보관", env: ".env 파일에 있음", none: "없음" };

/** 4-3 설정 창: API 키(Mac 키체인) · 이번 달 AI 사용 한도 · 새 프로젝트 기본값 */
export function SettingsModal({ onClose, spend, project }: { onClose: () => void; spend: number; project: Project | null }) {
  const [keys, setKeys] = useState<KeyInfo[]>([]);
  const [settings, setSettings] = useState<S | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [limitText, setLimitText] = useState("");
  const [ws, setWs] = useState<{ path: string; isDefault: boolean } | null>(null);
  const [version, setVersion] = useState("");
  const [spends, setSpends] = useState<ProjectSpend[]>([]);
  const [openRow, setOpenRow] = useState<string | null>(null);

  const loadKeys = () => window.aether.keyStatus().then(setKeys);
  useEffect(() => {
    void loadKeys();
    window.aether.workspaceInfo().then(setWs);
    window.aether.appVersion().then(setVersion);
    window.aether.projectSpend().then(setSpends);
    window.aether.getSettings().then((s) => {
      setSettings(s);
      setLimitText(s.monthLimitKrw ? String(s.monthLimitKrw) : "");
    });
  }, []);

  const save = async (next: S, note: string) => {
    setSettings(await window.aether.saveSettings(next));
    setMsg(note);
  };
  const run = async (fn: () => Promise<unknown>, note: string) => {
    try {
      await fn();
      setMsg(note);
      await loadKeys();
    } catch (e) {
      setMsg((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    }
  };

  const inEnv = keys.filter((k) => k.where === "env").length;
  const limit = settings?.monthLimitKrw ?? null;
  const d = settings?.defaults ?? {};
  const projVoice = project?.meta.voice;

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal settings" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="설정">
        <div className="set-head">
          <div>
            <span className="eyebrow">설정</span>
            <h2>AetherCut 설정</h2>
          </div>
          <button className="btn icon" onClick={onClose} aria-label="닫기">
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
        {msg ? <div className="set-msg">{msg}</div> : null}

        <UpdateSection />

        <CloudSection />

        <section className="set-sec">
          <h3>이번 달 AI 사용 한도</h3>
          <p className="set-note">Claude AI(스크립트·스토리보드·장면 확인) 비용 기준입니다. 한도를 넘을 것 같으면 엔진이 승인 창을 띄우지 않고 멈춥니다. 목소리 구독(타입캐스트 등)은 각 서비스 요금제를 따릅니다.</p>
          <div className="meter">
            <i style={{ width: `${limit ? Math.min(100, (spend / limit) * 100) : 0}%` }} className={limit && spend / limit > 0.8 ? "warn" : ""} />
          </div>
          <div className="set-row">
            <span>
              지금까지 <b>{spend.toLocaleString()}원</b>
              {limit ? ` / 한도 ${limit.toLocaleString()}원` : " · 한도 없음"}
            </span>
            <label className="set-input">
              <input inputMode="numeric" value={limitText} placeholder="예: 10000" onChange={(e) => setLimitText(e.target.value.replace(/[^\d]/g, ""))} />원
            </label>
            <button
              className="btn sm"
              disabled={!settings}
              onClick={() => void save({ ...settings, monthLimitKrw: limitText ? Number(limitText) : null }, limitText ? `한도를 ${Number(limitText).toLocaleString()}원으로 정했습니다.` : "한도를 없앴습니다.")}
            >
              {limitText ? "한도 저장" : "한도 없애기"}
            </button>
          </div>
        </section>

        <section className="set-sec">
          <h3>영상별 AI 사용 금액</h3>
          <p className="set-note">프로젝트마다 Claude AI에 쓴 금액입니다(실제 사용 기록, 원화는 대략값). 소재 조사는 그 소재로 만든 프로젝트에 합쳐 보여 줍니다. 목소리·음악 서비스는 각 요금제 크레딧이라 여기에 들어가지 않아요. 줄을 누르면 단계별로 보여 줘요.</p>
          {spends.length ? (
            <table className="spend-table">
              <thead>
                <tr>
                  <th>영상(프로젝트)</th>
                  <th>이번 달</th>
                  <th>전체</th>
                  <th>AI 호출</th>
                </tr>
              </thead>
              <tbody>
                {spends.map((r) => (
                  <Fragment key={r.id}>
                    <tr className={`${r.isProject ? "" : "dim"} ${openRow === r.id ? "open" : ""}`} onClick={() => setOpenRow(openRow === r.id ? null : r.id)}>
                      <td>{r.name}</td>
                      <td>{r.month.toLocaleString()}원</td>
                      <td>
                        <b>{r.total.toLocaleString()}원</b>
                      </td>
                      <td>{r.calls}번</td>
                    </tr>
                    {openRow === r.id ? (
                      <tr className="detail">
                        <td colSpan={4}>
                          {Object.entries(r.stages).map(([k, v]) => (
                            <span key={k} className="stage-chip">
                              {k} <b>{v.toLocaleString()}원</b>
                            </span>
                          ))}
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>합계</td>
                  <td>{spends.reduce((n, r) => n + r.month, 0).toLocaleString()}원</td>
                  <td>
                    <b>{spends.reduce((n, r) => n + r.total, 0).toLocaleString()}원</b>
                  </td>
                  <td>{spends.reduce((n, r) => n + r.calls, 0)}번</td>
                </tr>
              </tfoot>
            </table>
          ) : (
            <p className="set-note dim">아직 AI를 쓴 기록이 없어요.</p>
          )}
        </section>

        <section className="set-sec">
          <h3>새 프로젝트 기본값</h3>
          <p className="set-note">새로 만드는 프로젝트에만 들어갑니다. 지금 프로젝트는 바뀌지 않아요.</p>
          <div className="set-row wrap">
            <span className="set-label">화면 스타일</span>
            <div className="seg">
              {PRESETS.map((p) => (
                <button key={p.id} className={(d.preset ?? "vlog") === p.id ? "on" : ""} title={p.hint} onClick={() => void save({ ...settings, defaults: { ...d, preset: p.id } }, `기본 스타일: ${p.name}`)}>
                  {p.name}
                </button>
              ))}
            </div>
          </div>
          <div className="set-row wrap">
            <span className="set-label">기본 목소리</span>
            <span className="set-val">{d.voiceProfile?.name ?? "정하지 않음 (프로젝트마다 고르기)"}</span>
            {projVoice && projVoice.name !== d.voiceProfile?.name ? (
              <button className="btn sm" onClick={() => void save({ ...settings, defaults: { ...d, voiceProfile: projVoice } }, `기본 목소리: ${projVoice.name}`)}>
                지금 프로젝트 목소리로 ({projVoice.name.split(" (")[0]})
              </button>
            ) : null}
            {d.voiceProfile ? (
              <button className="btn sm ghost" onClick={() => void save({ ...settings, defaults: { ...d, voiceProfile: null } }, "기본 목소리를 뺐습니다.")}>
                빼기
              </button>
            ) : null}
          </div>
          <div className="set-row wrap">
            <span className="set-label">3D 모델</span>
            <div className="seg">
              {(Object.keys(ANIM_MODELS) as AnimModel[]).map((m) => (
                <button
                  key={m}
                  className={(settings?.anim?.model ?? "omni") === m ? "on" : ""}
                  title={`약 $${ANIM_MODELS[m].usdPerSec}/초 · ${ANIM_MODELS[m].key === "FAL_KEY" ? "fal.ai 키" : "Google AI Studio 키"}`}
                  onClick={() => void save({ ...settings, anim: { model: m } }, `기본 3D 모델: ${ANIM_MODELS[m].label}`)}
                >
                  {ANIM_MODELS[m].label}
                </button>
              ))}
            </div>
          </div>
          <p className="set-note dim">영상 규격은 1080×1920 · 30fps · H.264로 고정입니다(쇼츠·릴스 공통).</p>
        </section>

        <section className="set-sec">
          <h3>작업 폴더</h3>
          <p className="set-note">프로젝트(영상·음성 파일)와 설정·사용 기록이 저장되는 곳입니다. 이미 만든 프로젝트가 있으면 그 폴더(안에 projects 폴더가 있는 곳)를 고르세요. 고르면 앱이 다시 켜집니다.</p>
          <div className="set-row wrap">
            <span className="set-val path">{ws?.path ?? "…"}</span>
          </div>
          <div className="set-row wrap">
            <button className="btn sm" onClick={() => void window.aether.openWorkspace()}>
              Finder에서 열기
            </button>
            <button className="btn sm" onClick={() => void window.aether.chooseWorkspace()}>
              다른 폴더 고르기…
            </button>
            {ws && !ws.isDefault ? (
              <button className="btn sm ghost" onClick={() => void window.aether.resetWorkspace()}>
                기본 위치로
              </button>
            ) : null}
          </div>
        </section>

        <section className="set-sec">
          <h3>API 키</h3>
          <p className="set-note">키는 Mac 키체인으로 잠가서 이 컴퓨터에만 보관하고, 화면에는 끝 4자리만 보여 줍니다. 키체인 키가 .env 파일보다 먼저 쓰입니다.</p>
          {inEnv ? (
            <div className="set-banner">
              <span>.env 파일에 있는 키 {inEnv}개를 키체인으로 옮길 수 있어요. (.env 파일은 그대로 둡니다)</span>
              <button className="btn sm primary" onClick={() => void run(() => window.aether.importKeys(), `키 ${inEnv}개를 키체인에 넣었습니다.`)}>
                키체인으로 옮기기
              </button>
            </div>
          ) : null}
          <div className="set-row wrap">
            <button
              className="btn sm"
              onClick={() =>
                void run(async () => {
                  const n = await window.aether.importKeyFile();
                  if (n === null) throw new Error("취소했습니다.");
                  if (!n) throw new Error("가져올 새 키가 없었어요(이미 있거나 파일에 키가 없음).");
                }, "키 파일에서 키를 가져와 키체인에 넣었습니다.")
              }
            >
              키 파일(.env)에서 가져오기…
            </button>
          </div>
          <ul className="keys">
            {keys.map((k) => (
              <li key={k.name}>
                <div className="key-name">
                  <b>{k.label}</b>
                  <small>{k.use}</small>
                </div>
                <span className={`key-badge ${k.where}`}>
                  {WHERE[k.where]}
                  {k.tail ? <em>{k.tail}</em> : null}
                </span>
                {editing === k.name ? (
                  <form
                    className="key-edit"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(() => window.aether.setKey(k.name, value), `${k.label} 키를 키체인에 저장했습니다.`).then(() => {
                        setEditing(null);
                        setValue("");
                      });
                    }}
                  >
                    <input type="password" autoFocus value={value} onChange={(e) => setValue(e.target.value)} placeholder="복사한 키 붙여 넣기" />
                    <button className="btn sm primary" disabled={!value.trim()}>
                      저장
                    </button>
                    <button type="button" className="btn sm" onClick={() => setEditing(null)}>
                      취소
                    </button>
                  </form>
                ) : (
                  <div className="key-act">
                    {k.url ? (
                      <button className="btn sm ghost" onClick={() => void window.aether.openKeyPage(k.name)} title="키를 받는 페이지를 브라우저로 엽니다">
                        받는 곳
                      </button>
                    ) : null}
                    {k.where === "keychain" ? (
                      <button className="btn sm ghost" onClick={() => void run(() => window.aether.removeKey(k.name), `${k.label} 키를 키체인에서 뺐습니다.`)}>
                        빼기
                      </button>
                    ) : null}
                    <button
                      className="btn sm"
                      onClick={() => {
                        setEditing(k.name);
                        setValue("");
                      }}
                    >
                      {k.where === "none" ? "넣기" : "바꾸기"}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section className="set-sec">
          <h3>정보 · 오픈소스 라이선스</h3>
          <p className="set-note">AetherCut {version} · 무료 앱. 아래 부품을 함께 넣어 만들었고, 각 부품의 저작권은 원래 만든 사람에게 있습니다.</p>
          <ul className="credits">
            <li>
              <b>FFmpeg</b> — LGPL v2.1 이상. <em>This software uses libraries from the FFmpeg project under the LGPLv2.1.</em> 원본 소스·빌드 설정을 함께 넣었습니다.
            </li>
            <li>
              <b>Remotion</b> — Remotion License(개인·소규모 무료). 영상 조립·렌더
            </li>
            <li>
              <b>Electron · Chromium</b> — MIT · BSD 계열
            </li>
            <li>
              <b>Pretendard · Gaegu · Jua</b> — SIL Open Font License 1.1
            </li>
            <li>
              <b>그 밖의 오픈소스 부품</b> — MIT·ISC·Apache-2.0·BSD·MPL-2.0 등(전체 목록은 아래)
            </li>
            <li>
              <b>소재</b> — 배경 영상 Pixabay·Pexels, 배경음악 Freesound(CC0)·ElevenLabs, AI 목소리 Google·타입캐스트·ElevenLabs. 영상마다 출처는 프로젝트의 credits.md
            </li>
          </ul>
          <div className="set-row wrap">
            <button className="btn sm" onClick={() => void run(() => window.aether.openLicenses("notice"), "라이선스 안내를 열었습니다.")}>
              라이선스 안내 열기
            </button>
            <button className="btn sm ghost" onClick={() => void run(() => window.aether.openLicenses("folder"), "라이선스 폴더를 열었습니다.")}>
              전체 원문·FFmpeg 소스 폴더
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
