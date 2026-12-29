package com.chen.chainradar;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.DialogInterface;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.DownloadListener;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.Button;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * 链上雷达 ChainRadar — minimal native shell.
 * Loads the bundled web app from assets/www/index.html in a full-screen WebView.
 * External http(s) links open in the system browser.
 */
public class MainActivity extends Activity {

    private static final String HOME_URL = "file:///android_asset/www/index.html";
    private static final String ASSET_PATH = "www/index.html";

    private WebView webView;
    private LinearLayout loadingView;
    private boolean showingErrorPage = false;
    private float pullStartY = -1f;
    private float pullStartX = -1f;
    private boolean pullArmed = false;
    private ValueCallback<Uri[]> filePathCallback;
    private static final int REQUEST_FILE_CHOOSER = 1001;
    private static final int REQUEST_NOTIFICATIONS = 1002;
    private long lastBackPressMs = 0L;
    private boolean notifiedPermissionHintShown = false;
    private volatile boolean keepScreenOnEnabled = false;
    private ModelStore modelStore;
    private ModelStore models() {
        if (modelStore == null) {
            modelStore = new ModelStore(this, new ModelStore.Progress() {
                @Override public void onProgress(final org.json.JSONObject p) {
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            if (webView != null) webView.evaluateJavascript(
                                "window.__crModelProgress&&window.__crModelProgress(" + p.toString() + ")", null);
                        }
                    });
                }
            });
        }
        return modelStore;
    }
    private String pendingDeepLinkSymbol;
    private String pendingDeepLinkAddress;
    private boolean pageLoaded = false;
    private final Handler bootHandler = new Handler(Looper.getMainLooper());
    private Button bootRetryButton;
    // v3.21: loading overlay must never spin forever. Force-enter the UI
    // after 3s even if onPageFinished/progress callbacks never arrive
    // (slow network, heavy JS init, WebView quirk); data loads in background.
    private final Runnable forceEnterRunnable = new Runnable() {
        @Override public void run() { hideLoading(); }
    };
    private final Runnable bootRetryRunnable = new Runnable() {
        @Override public void run() {
            if (!pageLoaded && bootRetryButton != null) {
                bootRetryButton.setVisibility(View.VISIBLE);
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        captureDeepLink(getIntent());

        // Dark status / navigation bars to match a typical dark analytics UI.
        getWindow().setStatusBarColor(Color.rgb(10, 14, 26));
        getWindow().setNavigationBarColor(Color.rgb(10, 14, 26));
        // Immersive dark bars: clear the "light bar" flags so icons stay white.
        int uiFlags = getWindow().getDecorView().getSystemUiVisibility();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            uiFlags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            uiFlags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        getWindow().getDecorView().setSystemUiVisibility(uiFlags);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(10, 14, 26));

        webView = new WebView(this);
        webView.setBackgroundColor(Color.rgb(10, 14, 26));
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        // Chinese loading overlay, hidden once the page finishes loading.
        loadingView = new LinearLayout(this);
        loadingView.setOrientation(LinearLayout.VERTICAL);
        loadingView.setGravity(Gravity.CENTER);
        loadingView.setBackgroundColor(Color.rgb(10, 14, 26));
        TextView title = new TextView(this);
        title.setText("链上雷达");
        title.setTextColor(Color.WHITE);
        title.setTextSize(26);
        title.setGravity(Gravity.CENTER);
        TextView subtitle = new TextView(this);
        subtitle.setText("正在加载链上数据…");
        subtitle.setTextColor(Color.rgb(148, 163, 184));
        subtitle.setTextSize(14);
        subtitle.setGravity(Gravity.CENTER);
        subtitle.setPadding(0, 24, 0, 40);
        ProgressBar spinner = new ProgressBar(this);
        loadingView.addView(title);
        loadingView.addView(subtitle);
        loadingView.addView(spinner);
        root.addView(loadingView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        // v3.21: if the page still has not finished after 8s, offer a
        // visible Chinese reload button instead of an endless spinner.
        bootRetryButton = new Button(this);
        bootRetryButton.setText("页面没出来？点此重新加载");
        bootRetryButton.setTextSize(16);
        bootRetryButton.setVisibility(View.GONE);
        bootRetryButton.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                bootRetryButton.setVisibility(View.GONE);
                pageLoaded = false;
                if (loadingView != null) loadingView.setVisibility(View.VISIBLE);
                scheduleBootWatchdog();
                if (webView != null) webView.loadUrl(HOME_URL);
            }
        });
        FrameLayout.LayoutParams retryLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        retryLp.bottomMargin = 96;
        root.addView(bootRetryButton, retryLp);

        setContentView(root);
        setupWebView();

        // Notification channels + Android 13+ runtime permission. The user
        // asked for important-move alerts in the notification shade, so ask
        // once up front (system suppresses repeat prompts after a denial);
        // notify() also re-checks and never crashes without permission.
        Notifications.ensureChannels(this);
        requestNotificationPermissionIfNeeded();

        // Restore manually-enabled background monitor (user turned it on
        // earlier and never turned it off). Starting here is legal: the
        // app is in the foreground.
        if (MonitorService.isEnabledByUser(this) && !MonitorService.running) {
            try {
                MonitorService.start(this);
            } catch (Exception ignored) {
                // Leave the preference on; the web toggle reflects user
                // intent and the user can retry from the settings UI.
            }
        }

        if (savedInstanceState != null && webView.restoreState(savedInstanceState) != null) {
            hideLoading();
        } else if (assetExists()) {
            // Deep-link symbol also rides in the URL query for the web layer.
            String url = HOME_URL;
            if (pendingDeepLinkSymbol != null) {
                url += "?symbol=" + Uri.encode(pendingDeepLinkSymbol);
            }
            webView.loadUrl(url);
            scheduleBootWatchdog();
        } else {
            showErrorPage("应用资源缺失",
                    "未找到内置页面（www/index.html），请重新安装最新版本的应用。");
        }
    }

    private boolean assetExists() {
        InputStream in = null;
        try {
            in = getAssets().open(ASSET_PATH);
            return true;
        } catch (IOException e) {
            return false;
        } finally {
            if (in != null) {
                try { in.close(); } catch (IOException ignored) { }
            }
        }
    }

    private void setupWebView() {
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        // Bundled file:// page needs to call public https APIs (CORS-permitting ones).
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        // Pinch zoom on (chart / small text), but no on-screen +/- buttons.
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        // Large-text support: follow the system font scale, capped so the
        // layout does not break at extreme accessibility settings.
        float fontScale = getResources().getConfiguration().fontScale;
        int textZoom = Math.round(100f * Math.max(0.85f, Math.min(1.3f, fontScale)));
        s.setTextZoom(textZoom);
        s.setLoadsImagesAutomatically(true);
        s.setDefaultTextEncodingName("UTF-8");
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        String ua = s.getUserAgentString();
        if (ua != null && !ua.contains("ChainRadar")) {
            s.setUserAgentString(ua + " ChainRadar/3.40 Android");
        }

        CookieManager.getInstance().setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
        }

        // Native bridge for the web layer:
        //   saveBase64File(name, mime, base64) / saveFailed(msg) — exports
        //   notify(title, body)                — important-move notification
        //   setKeepScreenOn(enabled)           — keep display awake
        //   syncMonitorConfig(json)            — watchlist/alerts -> native
        //   startMonitor() / stopMonitor()     — foreground-service monitor
        //   setKeepAlive(enabled)              — alias of start/stopMonitor
        //   hasNotificationPermission() / requestNotificationPermission()
        webView.addJavascriptInterface(new NativeBridge(), "ChainRadarNative");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress >= 100) {
                    hideLoading();
                }
            }

            @Override
            public boolean onShowFileChooser(WebView view,
                                             ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                String[] accept = params != null ? params.getAcceptTypes() : null;
                if (accept != null && accept.length == 1 && accept[0] != null
                        && accept[0].contains("/")) {
                    intent.setType(accept[0]);
                }
                if (params != null
                        && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                try {
                    startActivityForResult(intent, REQUEST_FILE_CHOOSER);
                    return true;
                } catch (ActivityNotFoundException e) {
                    filePathCallback = null;
                    Toast.makeText(MainActivity.this, "未找到文件选择器",
                            Toast.LENGTH_SHORT).show();
                    return false;
                }
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUrl(request.getUrl() != null ? request.getUrl().toString() : null);
            }

            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUrl(url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                hideLoading();
                pageLoaded = true;
                bootHandler.removeCallbacks(bootRetryRunnable);
                if (bootRetryButton != null) bootRetryButton.setVisibility(View.GONE);
                deliverDeepLink();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request,
                                        WebResourceError error) {
                if (request.isForMainFrame() && !showingErrorPage) {
                    showErrorPage("页面加载失败",
                            "无法加载页面，请检查网络连接后重试。");
                }
            }

            @SuppressWarnings("deprecation")
            @Override
            public void onReceivedError(WebView view, int errorCode,
                                        String description, String failingUrl) {
                if (!showingErrorPage && failingUrl != null
                        && failingUrl.startsWith("file:///android_asset/")) {
                    showErrorPage("页面加载失败",
                            "无法加载内置页面，请重新打开应用或重新安装。");
                }
            }
        });

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent,
                                        String contentDisposition, String mimeType,
                                        long contentLength) {
                handleDownload(url, userAgent, contentDisposition, mimeType);
            }
        });

        // Lightweight pull-to-refresh: only when already scrolled to the top
        // and the user pulls down a long way. Never consumes the touch, so
        // normal scrolling / tapping in the web app is unaffected.
        webView.setOnTouchListener(new View.OnTouchListener() {
            @Override
            public boolean onTouch(View v, MotionEvent event) {
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        pullStartY = event.getY();
                        pullStartX = event.getX();
                        pullArmed = webView.getScrollY() <= 0 && !showingErrorPage;
                        break;
                    case MotionEvent.ACTION_UP:
                        if (pullArmed && pullStartY >= 0) {
                            float dy = event.getY() - pullStartY;
                            float dx = Math.abs(event.getX() - pullStartX);
                            float threshold = 180f * getResources().getDisplayMetrics().density;
                            if (dy > threshold && dx < dy * 0.6f
                                    && webView.getScrollY() <= 0) {
                                Toast.makeText(MainActivity.this,
                                        "正在刷新…", Toast.LENGTH_SHORT).show();
                                webView.reload();
                            }
                        }
                        pullArmed = false;
                        pullStartY = -1f;
                        break;
                    case MotionEvent.ACTION_CANCEL:
                        pullArmed = false;
                        pullStartY = -1f;
                        break;
                    default:
                        break;
                }
                return false;
            }
        });
    }

    private void handleDownload(String url, String userAgent,
                                String contentDisposition, String mimeType) {
        if (url == null) {
            return;
        }
        String fileName = URLUtil.guessFileName(url, contentDisposition, mimeType);
        if (url.startsWith("blob:") || url.startsWith("data:")) {
            // Fetch the blob inside the page and hand base64 to the bridge.
            String js = "(function(){fetch(" + jsString(url) + ")"
                    + ".then(function(r){return r.blob();})"
                    + ".then(function(b){var fr=new FileReader();"
                    + "fr.onload=function(){var s=String(fr.result);"
                    + "ChainRadarNative.saveBase64File(" + jsString(fileName) + ","
                    + jsString(mimeType != null ? mimeType : "application/octet-stream")
                    + ",s.substring(s.indexOf(',')+1));};"
                    + "fr.readAsDataURL(b);})"
                    + ".catch(function(e){ChainRadarNative.saveFailed(String(e));});})()";
            webView.evaluateJavascript(js, null);
            return;
        }
        if (url.startsWith("http://") || url.startsWith("https://")) {
            try {
                DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                if (mimeType != null) {
                    req.setMimeType(mimeType);
                }
                if (userAgent != null) {
                    req.addRequestHeader("User-Agent", userAgent);
                }
                String cookie = CookieManager.getInstance().getCookie(url);
                if (cookie != null) {
                    req.addRequestHeader("Cookie", cookie);
                }
                req.setTitle(fileName);
                req.setNotificationVisibility(
                        DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                req.setDestinationInExternalPublicDir(
                        Environment.DIRECTORY_DOWNLOADS, fileName);
                DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                if (dm != null) {
                    dm.enqueue(req);
                    Toast.makeText(this, "开始下载：" + fileName,
                            Toast.LENGTH_SHORT).show();
                    return;
                }
            } catch (Exception ignored) {
                // fall through to the browser
            }
        }
        openExternal(url);
    }

    private static String jsString(String v) {
        if (v == null) {
            return "''";
        }
        return "'" + v.replace("\\", "\\\\").replace("'", "\\'")
                .replace("\n", "\\n").replace("\r", "\\r") + "'";
    }

    /** Saves exported files (logs / CSV) into the public Downloads folder. */
    public class NativeBridge {
        @JavascriptInterface
        public void saveBase64File(final String fileName, final String mimeType,
                                   final String base64) {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        byte[] data = Base64.decode(base64, Base64.DEFAULT);
                        final String saved = saveToDownloads(
                                sanitizeFileName(fileName), mimeType, data);
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                Toast.makeText(MainActivity.this,
                                        "已保存到下载文件夹：" + saved,
                                        Toast.LENGTH_LONG).show();
                            }
                        });
                    } catch (final Exception e) {
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                Toast.makeText(MainActivity.this,
                                        "保存失败：" + e.getMessage(),
                                        Toast.LENGTH_LONG).show();
                            }
                        });
                    }
                }
            }).start();
        }

        /**
         * ChainRadarNative.shareText(title, text) — open the Android system
         * share sheet (ACTION_SEND text/plain) so the user can send the
         * AI summary to Muse / WeChat etc. with one tap. The app itself
         * cannot contact Amani in the background; user picks the target.
         */
        @JavascriptInterface
        public void shareText(final String title, final String text) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent send = new Intent(Intent.ACTION_SEND);
                        send.setType("text/plain");
                        send.putExtra(Intent.EXTRA_SUBJECT,
                                title != null ? title : "链上雷达总结");
                        send.putExtra(Intent.EXTRA_TEXT, text != null ? text : "");
                        startActivity(Intent.createChooser(send,
                                "一键分享给 Amani（选 Muse / 微信）"));
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this,
                                "调起分享失败，请用复制/导出备用",
                                Toast.LENGTH_LONG).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public void saveFailed(final String message) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(MainActivity.this, "导出失败：" + message,
                            Toast.LENGTH_LONG).show();
                }
            });
        }

        /**
         * ChainRadarNative.notify(title, body) — post a system notification
         * for an important move. Tapping it opens the app. On Android 13+
         * without notification permission this requests permission (when in
         * foreground) and hints once, but never throws into JS.
         */
        @JavascriptInterface
        public void notify(final String title, final String body) {
            boolean posted = Notifications.showAlert(MainActivity.this, title, body);
            if (!posted) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        requestNotificationPermissionIfNeeded();
                        if (!notifiedPermissionHintShown
                                && !Notifications.hasPermission(MainActivity.this)) {
                            notifiedPermissionHintShown = true;
                            Toast.makeText(MainActivity.this,
                                    "通知权限未开启，异动提醒无法显示，请在系统设置中允许通知",
                                    Toast.LENGTH_LONG).show();
                        }
                    }
                });
            }
        }

        /** v3.48 notify(title, body, symbol)：点通知带币种深链回 App，
         *  网页层把提醒币加入多图K线版块。 */
        @JavascriptInterface
        public void notify(final String title, final String body, final String symbol) {
            boolean posted = Notifications.showAlert(MainActivity.this, title, body, symbol, null);
            if (!posted) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() { requestNotificationPermissionIfNeeded(); }
                });
            }
        }

        @JavascriptInterface
        public void showNotification(String title, String body) {
            notify(title, body);
        }

        /** ChainRadarNative.setKeepScreenOn(enabled) — FLAG_KEEP_SCREEN_ON. */
        @JavascriptInterface
        public void setKeepScreenOn(final boolean enabled) {
            keepScreenOnEnabled = enabled;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (enabled) {
                        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    } else {
                        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    }
                }
            });
        }

        @JavascriptInterface
        public void keepScreenOn(boolean enabled) {
            setKeepScreenOn(enabled);
        }

        @JavascriptInterface
        public boolean isKeepScreenOn() {
            return keepScreenOnEnabled;
        }

        /**
         * ChainRadarNative.syncMonitorConfig(json) — web layer syncs
         * {enabled, symbols, currentSymbol, watchAddresses, priceAlerts,
         * largeUsdThreshold, intervalSec} into SharedPreferences; the
         * native MonitorService re-reads it every poll cycle.
         */
        @JavascriptInterface
        public void syncMonitorConfig(String json) {
            MonitorService.saveConfigJson(MainActivity.this, json);
        }

        /**
         * ChainRadarNative.startMonitor() — start the native foreground-
         * service monitor (price + watched-address polling with system
         * notifications, independent of the WebView). Only from this
         * explicit user toggle; restored on launch if left enabled.
         * Persistent notification discloses battery cost, has stop button.
         */
        @JavascriptInterface
        public void startMonitor() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    startMonitorInternal(true);
                }
            });
        }

        /** ChainRadarNative.stopMonitor() — stop background monitoring. */
        @JavascriptInterface
        public void stopMonitor() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    stopMonitorInternal(true);
                }
            });
        }

        @JavascriptInterface
        public boolean isMonitorRunning() {
            return MonitorService.running;
        }

        @JavascriptInterface
        public boolean isMonitorEnabled() {
            return MonitorService.isEnabledByUser(MainActivity.this);
        }

        /** Alias: setKeepAlive(true/false) == startMonitor()/stopMonitor(). */
        @JavascriptInterface
        public void setKeepAlive(final boolean enabled) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (enabled) {
                        startMonitorInternal(true);
                    } else {
                        stopMonitorInternal(true);
                    }
                }
            });
        }

        @JavascriptInterface
        public void setBackgroundKeepAlive(boolean enabled) {
            setKeepAlive(enabled);
        }

        @JavascriptInterface
        public boolean isKeepAliveEnabled() {
            return MonitorService.isEnabledByUser(MainActivity.this);
        }

        @JavascriptInterface
        public boolean isBackgroundKeepAlive() {
            return MonitorService.isEnabledByUser(MainActivity.this);
        }

        /**
         * ChainRadarNative.openBatterySettings() — guide the user to allow
         * background running: explains OEM autostart/battery steps, then
         * opens the system battery-optimization exemption (with fallbacks).
         */
        @JavascriptInterface
        public void openBatterySettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    showBatteryGuide();
                }
            });
        }

        @JavascriptInterface
        public boolean isIgnoringBatteryOptimizations() {
            return MainActivity.this.isIgnoringBatteryOptimizations();
        }

        /** Capability/limitation summary for the web UI to display. */
        @JavascriptInterface
        public String capabilities() {
            return "{\"notify\":true,\"keepScreenOn\":true,"
                    + "\"foregroundServiceMonitor\":true,"
                    + "\"backgroundPollingGuaranteed\":false,"
                    + "\"monitorRunning\":" + MonitorService.running + ","
                    + "\"notificationPermission\":"
                    + Notifications.hasPermission(MainActivity.this) + ","
                    + "\"ignoringBatteryOptimizations\":"
                    + MainActivity.this.isIgnoringBatteryOptimizations() + "}";
        }

        /** ChainRadarNative.hasNotificationPermission() — for settings UI. */
        @JavascriptInterface
        public boolean hasNotificationPermission() {
            return Notifications.hasPermission(MainActivity.this);
        }

        /** ChainRadarNative.requestNotificationPermission() — settings UI. */
        /** v3.40 App版模型：下载到手机存储，下完回调自动加载启用。 */
        @JavascriptInterface
        public String modelScan() { return models().scan().toString(); }

        @JavascriptInterface
        public void modelDownload(String json) {
            try { models().enqueue(new org.json.JSONObject(json)); }
            catch (Exception e) { Toast.makeText(MainActivity.this, "模型下载启动失败：" + e.getMessage(), Toast.LENGTH_LONG).show(); }
        }

        @JavascriptInterface
        public void modelCancel() { models().cancel(); }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestNotificationPermissionIfNeeded();
                }
            });
        }
    }

    /** Android 13+ POST_NOTIFICATIONS runtime permission (no-op below). */
    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33 && !Notifications.hasPermission(this)) {
            try {
                requestPermissions(
                        new String[]{"android.permission.POST_NOTIFICATIONS"},
                        REQUEST_NOTIFICATIONS);
            } catch (Exception ignored) { }
        }
    }

    private void startMonitorInternal(boolean toast) {
        Notifications.ensureChannels(this);
        requestNotificationPermissionIfNeeded();
        try {
            MonitorService.start(this);
            MonitorService.setEnabledByUser(this, true);
            if (toast) {
                Toast.makeText(this,
                        "后台监控已开启：通知栏常驻提示，会增加耗电；"
                                + "请允许自启动/后台运行并关闭电池优化",
                        Toast.LENGTH_LONG).show();
            }
            // Guide at most once a day on (re)start; the explicit
            // openBatterySettings() bridge call always shows it.
            if (!isIgnoringBatteryOptimizations()) {
                android.content.SharedPreferences prefs =
                        getSharedPreferences(MonitorService.PREFS, MODE_PRIVATE);
                long lastGuide = prefs.getLong("battery_guide_last_ms", 0L);
                if (System.currentTimeMillis() - lastGuide > 24L * 60L * 60_000L) {
                    prefs.edit().putLong("battery_guide_last_ms",
                            System.currentTimeMillis()).apply();
                    showBatteryGuide();
                }
            }
        } catch (Exception e) {
            MonitorService.setEnabledByUser(this, false);
            Toast.makeText(this, "后台监控开启失败：" + e.getMessage(),
                    Toast.LENGTH_LONG).show();
        }
    }

    private void stopMonitorInternal(boolean toast) {
        MonitorService.setEnabledByUser(this, false);
        MonitorService.stop(this);
        if (toast) {
            Toast.makeText(this, "后台监控已关闭", Toast.LENGTH_SHORT).show();
        }
    }

    private boolean isIgnoringBatteryOptimizations() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return true;
        }
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
    }

    /**
     * Battery / autostart guidance. Android lets us request the battery-
     * optimization exemption, but OEM autostart switches (Xiaomi/Huawei/
     * OPPO/vivo) can only be flipped by the user in vendor settings, so we
     * explain the steps and deep-link as far as the system allows, with
     * fallbacks at every hop. ROM differences cannot be verified without
     * the actual devices.
     */
    private void showBatteryGuide() {
        String msg = "要让后台监控不被系统杀掉，请完成两步：\n\n"
                + "1）关闭电池优化：点「去设置」后选择允许「链上雷达」"
                + "不受电池优化限制。\n"
                + "2）允许自启动/后台运行（国产 ROM 需手动开）：\n"
                + "· 小米：设置 → 应用设置 → 应用管理 → 链上雷达 → 自启动，"
                + "并在省电策略选「无限制」\n"
                + "· 华为/荣耀：设置 → 应用 → 应用启动管理 → 链上雷达，"
                + "关闭自动管理并允许自启动/后台活动\n"
                + "· OPPO/一加：设置 → 电池 → 应用耗电管理 → 链上雷达，"
                + "允许后台运行\n"
                + "· vivo：设置 → 电池 → 后台耗电管理 → 链上雷达，"
                + "允许后台高耗电，并开启自启动\n\n"
                + "后台监控会增加耗电，不需要时可在应用内或通知栏停止。";
        try {
            new AlertDialog.Builder(this)
                    .setTitle("允许后台运行")
                    .setMessage(msg)
                    .setPositiveButton("去设置", new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            openBatteryOptimizationSettings();
                        }
                    })
                    .setNegativeButton("知道了", null)
                    .show();
        } catch (Exception ignored) {
            openBatteryOptimizationSettings();
        }
    }

    private void openBatteryOptimizationSettings() {
        // 1) Direct exemption request for this package (Android 6+).
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                && !isIgnoringBatteryOptimizations()) {
            try {
                Intent intent = new Intent(
                        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + getPackageName()));
                startActivity(intent);
                return;
            } catch (Exception ignored) { }
        }
        // 2) Battery optimization list.
        try {
            startActivity(new Intent(
                    Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            return;
        } catch (Exception ignored) { }
        // 3) App details page (vendor ROMs expose autostart/battery here).
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (Exception e) {
            Toast.makeText(this, "无法打开系统设置，请手动在设置中允许后台运行",
                    Toast.LENGTH_LONG).show();
        }
    }

    // --- deep links from alert notifications ---

    private void captureDeepLink(Intent intent) {
        if (intent == null) {
            return;
        }
        String symbol = intent.getStringExtra(Notifications.EXTRA_SYMBOL);
        String address = intent.getStringExtra(Notifications.EXTRA_ADDRESS);
        Uri data = intent.getData();
        if (symbol == null && data != null && "chainradar".equals(data.getScheme())
                && "symbol".equals(data.getHost())
                && data.getPathSegments() != null
                && !data.getPathSegments().isEmpty()) {
            symbol = data.getPathSegments().get(0);
        }
        if (symbol != null && symbol.trim().length() > 0) {
            pendingDeepLinkSymbol = symbol.trim().toUpperCase(java.util.Locale.US);
        }
        if (address != null && address.trim().length() > 0) {
            pendingDeepLinkAddress = address.trim();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureDeepLink(intent);
        if (pageLoaded) {
            deliverDeepLink();
        }
    }

    /**
     * Forward a pending deep link into the WebView. Web contract:
     *   window.addEventListener('chainradar:deeplink', function (e) {
     *     // e.detail = {symbol: 'BTC', address: '0x...'} (either may be null)
     *   });
     * Also persisted to localStorage 'chainradar.deeplink' so a cold start
     * can read it after boot, and symbol rides in the home URL query.
     */
    private void deliverDeepLink() {
        if (webView == null
                || (pendingDeepLinkSymbol == null && pendingDeepLinkAddress == null)) {
            return;
        }
        String detail = "{symbol:"
                + (pendingDeepLinkSymbol != null
                        ? jsString(pendingDeepLinkSymbol) : "null")
                + ",address:"
                + (pendingDeepLinkAddress != null
                        ? jsString(pendingDeepLinkAddress) : "null")
                + "}";
        pendingDeepLinkSymbol = null;
        pendingDeepLinkAddress = null;
        String js = "(function(){var d=" + detail + ";"
                + "try{localStorage.setItem('chainradar.deeplink',"
                + "JSON.stringify(d));}catch(e){}"
                + "try{window.dispatchEvent(new CustomEvent("
                + "'chainradar:deeplink',{detail:d}));}catch(e){}"
                + "})()";
        webView.evaluateJavascript(js, null);
    }

    private static String sanitizeFileName(String name) {
        if (name == null || name.trim().length() == 0) {
            return "chain-radar-export.txt";
        }
        return name.replaceAll("[\\\\/:*?\"<>|]", "_");
    }

    private String saveToDownloads(String fileName, String mimeType, byte[] data)
            throws IOException {
        String mime = mimeType != null ? mimeType : "application/octet-stream";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
            values.put(MediaStore.Downloads.MIME_TYPE, mime);
            values.put(MediaStore.Downloads.RELATIVE_PATH,
                    Environment.DIRECTORY_DOWNLOADS);
            Uri uri = getContentResolver().insert(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                throw new IOException("无法创建下载文件");
            }
            OutputStream out = getContentResolver().openOutputStream(uri);
            if (out == null) {
                throw new IOException("无法写入下载文件");
            }
            try {
                out.write(data);
            } finally {
                out.close();
            }
            return fileName;
        }
        // Pre-Android-10: app-specific external dir needs no permission.
        File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) {
            dir = getFilesDir();
        }
        File file = new File(dir, fileName);
        FileOutputStream out = new FileOutputStream(file);
        try {
            out.write(data);
        } finally {
            out.close();
        }
        return file.getAbsolutePath();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_FILE_CHOOSER || filePathCallback == null) {
            return;
        }
        Uri[] result = null;
        if (resultCode == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                int count = data.getClipData().getItemCount();
                result = new Uri[count];
                for (int i = 0; i < count; i++) {
                    result[i] = data.getClipData().getItemAt(i).getUri();
                }
            } else if (data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
        }
        filePathCallback.onReceiveValue(result);
        filePathCallback = null;
    }

    /** Returns true if the URL was handled outside the WebView. */
    private boolean handleUrl(String url) {
        if (url == null || url.length() == 0) {
            return false;
        }
        if (url.startsWith("file:///android_asset/")
                || url.startsWith("data:")
                || url.startsWith("blob:")
                || url.startsWith("about:")
                || url.startsWith("javascript:")) {
            showingErrorPage = false;
            return false; // let the WebView load it
        }
        // External links (http/https and app schemes like tg:, mailto:) -> browser / other app.
        openExternal(url);
        return true;
    }

    private void openExternal(String url) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "无法打开链接：" + url, Toast.LENGTH_SHORT).show();
        }
    }

    private void scheduleBootWatchdog() {
        bootHandler.removeCallbacks(forceEnterRunnable);
        bootHandler.removeCallbacks(bootRetryRunnable);
        bootHandler.postDelayed(forceEnterRunnable, 3000L);
        bootHandler.postDelayed(bootRetryRunnable, 8000L);
    }

    private void hideLoading() {
        if (loadingView != null) {
            loadingView.setVisibility(View.GONE);
        }
    }

    private void showErrorPage(String heading, String message) {
        showingErrorPage = true;
        hideLoading();
        String html = "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
                + "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
                + "<title>链上雷达</title><style>"
                + "body{margin:0;background:#0a0e1a;color:#e2e8f0;font-family:sans-serif;"
                + "display:flex;align-items:center;justify-content:center;min-height:100vh}"
                + ".box{text-align:center;padding:32px 24px;max-width:420px}"
                + "h1{font-size:24px;margin:0 0 12px}p{color:#94a3b8;line-height:1.6;margin:0 0 24px}"
                + "a{display:inline-block;background:#14b8a6;color:#04211d;text-decoration:none;"
                + "padding:12px 28px;border-radius:10px;font-weight:bold}"
                + "</style></head><body><div class=\"box\">"
                + "<h1>" + heading + "</h1><p>" + message + "</p>"
                + "<a href=\"" + HOME_URL + "\">重新加载</a>"
                + "</div></body></html>";
        webView.loadDataWithBaseURL(HOME_URL, html, "text/html", "UTF-8", null);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack() && !showingErrorPage) {
            webView.goBack();
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastBackPressMs < 2000L) {
            super.onBackPressed();
        } else {
            lastBackPressMs = now;
            Toast.makeText(this, "再按一次返回退出", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    protected void onPause() {
        if (webView != null && !MonitorService.isEnabledByUser(this)) {
            // With the background monitor on, leave WebView timers running
            // too (best-effort; native polling in MonitorService is the
            // reliable path, the OS may still throttle the WebView).
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
        }
    }

    @Override
    protected void onDestroy() {
        bootHandler.removeCallbacks(forceEnterRunnable);
        bootHandler.removeCallbacks(bootRetryRunnable);
        if (webView != null) {
            ViewGroup parent = (ViewGroup) webView.getParent();
            if (parent != null) {
                parent.removeView(webView);
            }
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
