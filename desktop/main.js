const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const path = require('path');

if (!app.requestSingleInstanceLock()) { app.quit(); }
else {
  let win = null;
  function createWindow() {
    win = new BrowserWindow({
      width: 1600, height: 1000, minWidth: 1024, minHeight: 640,
      title: '链上雷达 ChainRadar',
      icon: path.join(__dirname, 'icon.png'),
      backgroundColor: '#0b0e13',
      autoHideMenuBar: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false }
    });
    win.maximize();
    win.loadFile(path.join(__dirname, 'app', 'index.html'));
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith('file://')) { e.preventDefault(); shell.openExternal(url); }
    });
    win.on('close', (e) => {
      const r = dialog.showMessageBoxSync(win, {
        type: 'question', buttons: ['退出', '取消'], defaultId: 1, cancelId: 1,
        title: '链上雷达', message: '确定要退出链上雷达吗？',
        detail: '退出后常驻分析与提醒将停止。'
      });
      if (r !== 0) e.preventDefault();
    });
    win.on('closed', () => { win = null; });
  }
  const menu = Menu.buildFromTemplate([
    { label: '文件', submenu: [
      { label: '刷新数据页面', accelerator: 'CmdOrCtrl+R', click: () => win && win.webContents.reload() },
      { type: 'separator' },
      { label: '退出', accelerator: 'Alt+F4', click: () => app.quit() }
    ]},
    { label: '视图', submenu: [
      { label: '放大', accelerator: 'CmdOrCtrl+=', click: () => win && win.webContents.setZoomLevel(win.webContents.getZoomLevel() + 0.5) },
      { label: '缩小', accelerator: 'CmdOrCtrl+-', click: () => win && win.webContents.setZoomLevel(win.webContents.getZoomLevel() - 0.5) },
      { label: '恢复缩放', accelerator: 'CmdOrCtrl+0', click: () => win && win.webContents.setZoomLevel(0) },
      { label: '全屏', accelerator: 'F11', click: () => win && win.setFullScreen(!win.isFullScreen()) }
    ]},
    { label: '帮助', submenu: [
      { label: '关于链上雷达', click: () => dialog.showMessageBox(win, { title: '关于', message: '链上雷达 ChainRadar v3.1', detail: '专业交易终端 + 智能分析。数据来自公开接口，不保证盈利，非投资建议。' }) }
    ]}
  ]);
  app.whenReady().then(() => { Menu.setApplicationMenu(menu); createWindow(); });
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('window-all-closed', () => app.quit());
}
