// 화면에 열어 주는 통로. 여기 적힌 기능만 화면에서 쓸 수 있다.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("aether", {
  listProjects: () => ipcRenderer.invoke("projects:list"),
  loadProject: (dir) => ipcRenderer.invoke("project:load", dir),
  monthSpend: () => ipcRenderer.invoke("usage:month"),
  projectSpend: () => ipcRenderer.invoke("usage:projects"),
  audioPeaks: (dir, rel) => ipcRenderer.invoke("audio:peaks", dir, rel),
  saveTimeline: (dir, data) => ipcRenderer.invoke("timeline:save", dir, data),
  // 4-4 내 프롬프트
  getPrompts: () => ipcRenderer.invoke("prompts:get"),
  savePrompts: (list) => ipcRenderer.invoke("prompts:save", list),
  // 4-3 설정
  getSettings: () => ipcRenderer.invoke("settings:get"),
  saveSettings: (s) => ipcRenderer.invoke("settings:save", s),
  keyStatus: () => ipcRenderer.invoke("keys:status"),
  setKey: (name, value) => ipcRenderer.invoke("keys:set", name, value),
  removeKey: (name) => ipcRenderer.invoke("keys:remove", name),
  importKeys: () => ipcRenderer.invoke("keys:import"),
  importKeyFile: () => ipcRenderer.invoke("keys:import-file"),
  workspaceInfo: () => ipcRenderer.invoke("workspace:info"),
  openLicenses: (which) => ipcRenderer.invoke("licenses:open", which),
  appVersion: () => ipcRenderer.invoke("app:version"),
  updateState: () => ipcRenderer.invoke("update:state"),
  checkUpdate: () => ipcRenderer.invoke("update:check"),
  downloadUpdate: () => ipcRenderer.invoke("update:download"),
  applyUpdate: () => ipcRenderer.invoke("update:apply"),
  onUpdate: (fn) => {
    const h = (_e, st) => fn(st);
    ipcRenderer.on("update:state", h);
    return () => ipcRenderer.removeListener("update:state", h);
  },
  openWorkspace: () => ipcRenderer.invoke("workspace:open"),
  chooseWorkspace: () => ipcRenderer.invoke("workspace:choose"),
  resetWorkspace: () => ipcRenderer.invoke("workspace:reset"),
  openKeyPage: (name) => ipcRenderer.invoke("keys:open", name),
  // 4-2 엔진 실행
  run: (args) => ipcRenderer.invoke("engine:run", args),
  answer: (id, yes) => ipcRenderer.invoke("engine:answer", id, yes),
  cancel: (id) => ipcRenderer.invoke("engine:cancel", id),
  onEngine: (fn) => {
    const wrap = (ch) => (_e, msg) => fn(ch.replace("engine:", ""), msg);
    const subs = ["engine:line", "engine:approve", "engine:done"].map((ch) => [ch, wrap(ch)]);
    subs.forEach(([ch, h]) => ipcRenderer.on(ch, h));
    return () => subs.forEach(([ch, h]) => ipcRenderer.removeListener(ch, h));
  },
  workspaceJson: (rel) => ipcRenderer.invoke("workspace:json", rel),
  workspaceList: (rel) => ipcRenderer.invoke("workspace:list", rel),
  pickVideos: () => ipcRenderer.invoke("dialog:videos"),
  pickReference: () => ipcRenderer.invoke("dialog:reference"),
  pickScriptFile: () => ipcRenderer.invoke("dialog:script"),
  // 참고 이미지(제품 사진 등) 첨부: 끌어다 놓은 파일의 경로 · 파일 고르기 · 프로젝트에 넣기/빼기
  pathForFile: (file) => webUtils.getPathForFile(file),
  pickImages: () => ipcRenderer.invoke("dialog:images"),
  addRefs: (dir, paths) => ipcRenderer.invoke("refs:add", dir, paths),
  removeRef: (dir, name) => ipcRenderer.invoke("refs:remove", dir, name),
  // 6-1 구글 계정 동기화 · 클라우드 프로젝트
  syncStatus: () => ipcRenderer.invoke("sync:status"),
  signIn: () => ipcRenderer.invoke("sync:signin"),
  signOut: () => ipcRenderer.invoke("sync:signout"),
  syncNow: () => ipcRenderer.invoke("sync:now"),
  clearInbox: () => ipcRenderer.invoke("sync:clear-inbox"),
  revealProject: (dir, ...rel) => ipcRenderer.invoke("project:reveal", dir, ...rel),
  onSync: (fn) => {
    const h = (_e, st) => fn(st);
    ipcRenderer.on("sync:state", h);
    return () => ipcRenderer.removeListener("sync:state", h);
  },
  cloudList: () => ipcRenderer.invoke("cloud:list"),
  cloudUpload: (folder) => ipcRenderer.invoke("cloud:upload", folder),
  cloudDownload: (id) => ipcRenderer.invoke("cloud:download", id),
  cloudDelete: (id) => ipcRenderer.invoke("cloud:delete", id),
  onCloudProgress: (fn) => {
    const h = (_e, p) => fn(p);
    ipcRenderer.on("cloud:progress", h);
    return () => ipcRenderer.removeListener("cloud:progress", h);
  },
});
