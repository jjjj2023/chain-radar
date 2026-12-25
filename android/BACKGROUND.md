# 链上雷达安卓壳：通知 / 常亮 / 后台运行说明

Web 端通过 JS 桥 `window.ChainRadarNative`（仅安卓 App 内存在，PC 浏览器没有，
调用前先判 `if (window.ChainRadarNative)`）使用以下能力：

| 方法 | 作用 |
|---|---|
| `notify(title, body)` / `showNotification(title, body)` | 发系统通知（高优先级渠道「链上雷达提醒」，带声音/震动，点击回 App） |
| `hasNotificationPermission()` | 是否已有通知权限（Android 13 以下恒为 true） |
| `requestNotificationPermission()` | 主动弹通知权限申请（Android 13+） |
| `setKeepScreenOn(bool)` / `keepScreenOn(bool)` / `isKeepScreenOn()` | 保持屏幕常亮开关（`FLAG_KEEP_SCREEN_ON`，默认关） |
| `setBackgroundKeepAlive(bool)` / `isBackgroundKeepAlive()` | 尽量后台运行开关（默认关，见下） |
| `capabilities()` | 返回 JSON 能力摘要，含 `backgroundPollingGuaranteed:false` |
| `saveBase64File(name, mime, base64)` | 导出文件到下载文件夹（既有） |

## 通知权限容错

- Android 13+ 通知是运行时权限：第一次 `notify()` 会自动申请；用户拒绝后
  通知静默不发、不崩溃，App 内提醒仍是准绳。Web UI 可用
  `hasNotificationPermission()` 提示用户去系统设置开启，或调
  `requestNotificationPermission()` 重新申请（系统可能不再弹窗）。
- 建议在用户主动开启「提醒」开关时就调 `requestNotificationPermission()`，
  不要等第一条异动来了才申请。

## 后台运行的真实限制（重要）

WebView **无法真后台常驻轮询**，这是安卓系统限制，不是壳没写好：

- App 切到后台后，Android/Chromium 会节流甚至冻结 WebView 的 JS 定时器，
  WebSocket 也可能被断；国产 ROM 的电池管理还可能直接杀进程。
- `setBackgroundKeepAlive(true)` 只是「尽量」：拿 partial wake lock（最长 12 小时
  安全上限）+ 后台时不主动 pause WebView 定时器。能提高存活概率，
  **不保证**轮询/智能体分析持续跑，也会明显耗电。
- 可靠方案只有两条：
  1. **保持前台**：App 开着放桌面，配合 `setKeepScreenOn(true)` 常亮
     （建议插电），通知照常弹——这是当前最可靠的「常驻分析」方式。
  2. **服务器推送**：异动检测放服务器、用 FCM 等推送到手机——本壳没有
     服务器和推送通道，需要另行建设。
- 没有做前台服务（Foreground Service）：它能提高进程存活率，但同样救不了
  被冻结的 WebView 定时器，还会在通知栏常驻一条通知、Android 14+ 对类型
  审核更严；收益有限。如后续实测后台存活太差，可再评估加。
