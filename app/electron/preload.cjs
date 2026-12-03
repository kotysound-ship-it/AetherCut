// 화면에 열어 주는 통로. 여기 적힌 기능만 화면에서 쓸 수 있다.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("aether", {
  listProjects: () => ipcRenderer.invoke("projects:list"),
  loadProject: (dir) => ipcRenderer.invoke("project:load", dir),
  monthSpend: () => ipcRenderer.invoke("usage:month"),
  audioPeaks: (dir, rel) => ipcRenderer.invoke("audio:peaks", dir, rel),
});
