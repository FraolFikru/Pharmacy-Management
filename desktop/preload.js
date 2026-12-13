// Only the shell (sign-in screen + app bar) gets this bridge; the three apps
// run exactly as they do on the web.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("seerDesktop", {
  signedIn: (apps) => ipcRenderer.send("desktop:signed-in", apps),
  signedOut: () => ipcRenderer.send("desktop:signed-out"),
  open: (id) => ipcRenderer.send("desktop:open", id),
  reload: () => ipcRenderer.send("desktop:reload"),
  installUpdate: () => ipcRenderer.send("desktop:install-update"),
  info: () => ipcRenderer.invoke("desktop:info"),
  setServer: (address) => ipcRenderer.invoke("desktop:set-server", address),
  connectCode: (code) => ipcRenderer.invoke("desktop:connect-code", code),
  onActive: (fn) => ipcRenderer.on("desktop:active", (_e, id) => fn(id)),
  onUpdate: (fn) => ipcRenderer.on("desktop:update", (_e, version) => fn(version)),
  onPharmacy: (fn) => ipcRenderer.on("desktop:pharmacy", (_e, pharmacy) => fn(pharmacy)),
});
