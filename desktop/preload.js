/* v3.32 桌面桥：系统通知被点击时，渲染层请主进程把窗口恢复并置前，
   否则窗口最小化/被遮挡时点了通知也看不到跳到的K线图。
   v3.32 本地模型中心：配置检测/自选下载/进度/取消。 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ChainRadarDesktop', {
  focusWindow: () => ipcRenderer.send('cr-focus-window'),
  sysInfo: () => ipcRenderer.invoke('cr-sys-info'),
  downloadModel: (req) => ipcRenderer.invoke('cr-model-download', req),
  cancelModel: () => ipcRenderer.send('cr-model-cancel'),
  deleteModel: (id) => ipcRenderer.invoke('cr-model-delete', { id }),
  deleteModelUndo: (id, trash) => ipcRenderer.invoke('cr-model-delete-undo', { id, trash }),
  modelDirGet: () => ipcRenderer.invoke('cr-model-dir-get'),
  modelDirAuto: () => ipcRenderer.invoke('cr-model-dir-auto'),
  modelDirPick: () => ipcRenderer.invoke('cr-model-dir-pick'),
  modelDirSet: (dir) => ipcRenderer.invoke('cr-model-dir-set', { dir }),
  modelDirOpen: () => ipcRenderer.invoke('cr-model-dir-open'),
  localModelExplain: (req) => ipcRenderer.invoke('cr-local-model-explain', req),
  onModelProgress: (fn) => {
    ipcRenderer.removeAllListeners('cr-model-progress');
    ipcRenderer.on('cr-model-progress', (event, p) => { try { fn(p); } catch (e) {} });
  }
});
