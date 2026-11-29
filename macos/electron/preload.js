// Exposes a tiny bridge to the page: the page stays sandboxed (no Node), only these calls exist.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("native", {
  isApp: true,
  // key change for niconico: the main process injects the pitch shifter into the player frame
  setNicoPitch: (semitones, engine) => ipcRenderer.invoke("nico-pitch", Number(semitones) || 0, engine === "lite" ? "lite" : "hq"),
});
