// 화면에 열어 주는 통로. 여기 적힌 기능만 화면에서 쓸 수 있다.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("aether", {
  listProjects: () => ipcRenderer.invoke("projects:list"),
  loadProject: (dir) => ipcRenderer.invoke("project:load", dir),
  monthSpend: () => ipcRenderer.invoke("usage:month"),
  audioPeaks: (dir, rel) => ipcRenderer.invoke("audio:peaks", dir, rel),
  saveTimeline: (dir, data) => ipcRenderer.invoke("timeline:save", dir, data),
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
});
