package com.chen.chainradar;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Native foreground-service monitor: the "background resident agent".
 *
 * Why native: a backgrounded WebView cannot be trusted to keep polling —
 * Chromium throttles/freezes hidden-page JS timers and sockets, and the
 * process is a prime kill target. So the polling that matters runs here,
 * in a foreground service with a persistent notification, independent of
 * the WebView lifecycle:
 *
 *  - Prices: POST https://api.hyperliquid.xyz/info {"type":"metaAndAssetCtxs"}
 *    (same source as the web data layer) for the synced watch symbols.
 *    Alerts on: user price alerts (above/below), a fast move since the
 *    previous poll (>= priceMovePctThreshold, default 1%, 15-min cooldown
 *    per symbol), and 24h change crossing +/-5% / +/-10% (6h cooldown).
 *  - Watched addresses: POST {"type":"userFills","user":addr} (same as web
 *    smart.js), checked at most once a minute; new fills at/above
 *    largeUsdThreshold raise a notification. First sight of an address
 *    only seeds the watermark — history never alerts.
 *  - Config (symbols / watchAddresses / priceAlerts / thresholds /
 *    intervalSec) is synced by the web layer via
 *    ChainRadarNative.syncMonitorConfig(json) into SharedPreferences and
 *    re-read every cycle, so edits apply without restarting the service.
 *  - Alert notifications carry symbol/address extras; tapping one opens
 *    MainActivity, which forwards a deep link into the WebView
 *    ('chainradar:deeplink' CustomEvent + localStorage 'chainradar.deeplink').
 *
 * Started ONLY by explicit user action (web toggle startMonitor(), restored
 * on app launch if left enabled). Persistent notification discloses the
 * battery cost and has a stop button.
 *
 * Honest limits: OEM ROMs (Xiaomi/Huawei/OPPO/vivo...) may still kill the
 * service or block autostart unless the user allows background running /
 * disables battery optimization — the app guides them to those settings,
 * but cannot flip them itself. Android 15+ caps dataSync foreground
 * services at ~6h per 24h. No boot receiver: after reboot, open the app
 * once and the monitor restores itself if it was left enabled. Network
 * loss simply skips cycles; watermarks never advance on failed requests.
 */
public class MonitorService extends Service {

    static final String ACTION_STOP = "com.chen.chainradar.action.STOP_MONITOR";

    static final String PREFS = "chain_radar";
    private static final String PREF_ENABLED = "monitor_enabled";
    private static final String PREF_CONFIG_JSON = "monitor_config_json";
    private static final String PREF_ADDR_SEEN_PREFIX = "monitor_addr_seen_";
    private static final String PREF_FIRED_PRICE_ALERTS = "monitor_fired_price_alerts";
    private static final String PREF_COOLDOWN_PREFIX = "monitor_cooldown_";

    private static final String HL_INFO_URL = "https://api.hyperliquid.xyz/info";
    private static final int MAX_SYMBOLS = 30;
    private static final int MAX_ADDRESSES = 20;
    private static final long ADDRESS_POLL_MIN_MS = 60_000L;
    private static final long MOVE_COOLDOWN_MS = 15L * 60_000L;
    private static final long LEVEL_COOLDOWN_MS = 6L * 60L * 60_000L;
    private static final long WAKELOCK_CAP_MS = 12L * 60L * 60_000L;

    static volatile boolean running = false;

    private ScheduledExecutorService executor;
    private PowerManager.WakeLock wakeLock;
    private final Map<String, Double> lastPrices = new HashMap<String, Double>();
    private long lastAddressPollMs = 0L;

    // ---------------------------------------------------------------- prefs

    static boolean isEnabledByUser(Context context) {
        return prefs(context).getBoolean(PREF_ENABLED, false);
    }

    static void setEnabledByUser(Context context, boolean enabled) {
        prefs(context).edit().putBoolean(PREF_ENABLED, enabled).apply();
    }

    /** Store the web-synced monitor config JSON verbatim (parsed per cycle). */
    static void saveConfigJson(Context context, String json) {
        if (json == null) {
            return;
        }
        prefs(context).edit().putString(PREF_CONFIG_JSON, json).apply();
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /**
     * Start the monitor. Must be called while the app is in the foreground
     * (Android 12+ forbids foreground-service starts from the background).
     * Throws on failure so the caller can tell the user.
     */
    static void start(Context context) {
        Intent intent = new Intent(context, MonitorService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent);
        } else {
            context.startService(intent);
        }
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, MonitorService.class));
    }

    // ------------------------------------------------------------- lifecycle

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        acquireWakeLock();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            setEnabledByUser(this, false);
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(Notifications.ID_KEEPALIVE,
                        Notifications.buildKeepAlive(this),
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(Notifications.ID_KEEPALIVE,
                        Notifications.buildKeepAlive(this));
            }
        } catch (Exception e) {
            setEnabledByUser(this, false);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (executor == null || executor.isShutdown()) {
            executor = Executors.newSingleThreadScheduledExecutor();
            // Fixed 15s tick; the effective poll interval comes from config
            // (intervalSec, clamped 15..600) checked inside each cycle.
            executor.scheduleWithFixedDelay(new Runnable() {
                @Override
                public void run() {
                    try {
                        pollCycle();
                    } catch (Exception ignored) {
                        // A failed cycle must never kill the monitor loop.
                    }
                }
            }, 3, 15, TimeUnit.SECONDS);
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
        releaseWakeLock();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
                if (pm == null) {
                    return;
                }
                wakeLock = pm.newWakeLock(
                        PowerManager.PARTIAL_WAKE_LOCK, "ChainRadar:Monitor");
                wakeLock.setReferenceCounted(false);
            }
            if (!wakeLock.isHeld()) {
                // Capped so a forgotten toggle cannot drain forever; renewed
                // by poll cycles while the monitor is genuinely running.
                wakeLock.acquire(WAKELOCK_CAP_MS);
            }
        } catch (Exception ignored) {
            wakeLock = null;
        }
    }

    private void releaseWakeLock() {
        if (wakeLock != null) {
            try {
                if (wakeLock.isHeld()) {
                    wakeLock.release();
                }
            } catch (Exception ignored) { }
            wakeLock = null;
        }
    }

    // ---------------------------------------------------------------- config

    private static final class Config {
        List<String> symbols = new ArrayList<String>();
        List<String> addresses = new ArrayList<String>();
        JSONArray priceAlerts = new JSONArray();
        double largeUsdThreshold = 50000d;
        double movePctThreshold = 1.0d;
        int intervalSec = 30;
    }

    private Config readConfig() {
        Config cfg = new Config();
        String json = prefs(this).getString(PREF_CONFIG_JSON, null);
        if (json == null) {
            cfg.symbols.add("BTC");
            cfg.symbols.add("ETH");
            return cfg;
        }
        try {
            JSONObject o = new JSONObject(json);
            JSONArray syms = o.optJSONArray("symbols");
            if (syms != null) {
                for (int i = 0; i < syms.length() && cfg.symbols.size() < MAX_SYMBOLS; i++) {
                    String s = syms.optString(i, "").trim().toUpperCase(Locale.US);
                    if (s.matches("[A-Z0-9]{1,15}") && !cfg.symbols.contains(s)) {
                        cfg.symbols.add(s);
                    }
                }
            }
            String current = o.optString("currentSymbol", "").trim().toUpperCase(Locale.US);
            if (current.matches("[A-Z0-9]{1,15}") && !cfg.symbols.contains(current)
                    && cfg.symbols.size() < MAX_SYMBOLS) {
                cfg.symbols.add(current);
            }
            JSONArray addrs = o.optJSONArray("watchAddresses");
            if (addrs != null) {
                for (int i = 0; i < addrs.length() && cfg.addresses.size() < MAX_ADDRESSES; i++) {
                    Object item = addrs.opt(i);
                    String addr = null;
                    if (item instanceof String) {
                        addr = (String) item;
                    } else if (item instanceof JSONObject) {
                        addr = ((JSONObject) item).optString("address", null);
                    }
                    if (addr != null) {
                        addr = addr.trim();
                        if (addr.matches("0x[0-9a-fA-F]{40}")
                                && !cfg.addresses.contains(addr)) {
                            cfg.addresses.add(addr);
                        }
                    }
                }
            }
            JSONArray alerts = o.optJSONArray("priceAlerts");
            if (alerts != null) {
                cfg.priceAlerts = alerts;
            }
            cfg.largeUsdThreshold = o.optDouble("largeUsdThreshold", 50000d);
            if (!(cfg.largeUsdThreshold > 0)) {
                cfg.largeUsdThreshold = 50000d;
            }
            cfg.movePctThreshold = o.optDouble("priceMovePctThreshold", 1.0d);
            if (!(cfg.movePctThreshold > 0)) {
                cfg.movePctThreshold = 1.0d;
            }
            cfg.intervalSec = Math.max(15, Math.min(600, o.optInt("intervalSec", 30)));
        } catch (Exception ignored) {
            // Malformed config: fall back to defaults rather than crash.
            if (cfg.symbols.isEmpty()) {
                cfg.symbols.add("BTC");
                cfg.symbols.add("ETH");
            }
        }
        return cfg;
    }

    // ---------------------------------------------------------------- polling

    private long lastPricePollMs = 0L;

    private void pollCycle() {
        if (!isEnabledByUser(this)) {
            return;
        }
        acquireWakeLock(); // renew the capped wake lock while running
        Config cfg = readConfig();
        long now = System.currentTimeMillis();
        if (now - lastPricePollMs >= cfg.intervalSec * 1000L) {
            lastPricePollMs = now;
            pollPrices(cfg);
        }
        if (!cfg.addresses.isEmpty()
                && now - lastAddressPollMs >= Math.max(ADDRESS_POLL_MIN_MS,
                        cfg.intervalSec * 1000L)) {
            lastAddressPollMs = now;
            pollAddresses(cfg);
        }
    }

    private void pollPrices(Config cfg) {
        if (cfg.symbols.isEmpty()) {
            return;
        }
        String body = httpPostJson(HL_INFO_URL, "{\"type\":\"metaAndAssetCtxs\"}");
        if (body == null) {
            return;
        }
        Map<String, double[]> quotes = new HashMap<String, double[]>(); // sym -> {price, change24hPct}
        try {
            JSONArray root = new JSONArray(body);
            JSONArray universe = root.getJSONObject(0).getJSONArray("universe");
            JSONArray ctxs = root.getJSONArray(1);
            Set<String> wanted = new HashSet<String>(cfg.symbols);
            for (int i = 0; i < universe.length() && i < ctxs.length(); i++) {
                String name = universe.getJSONObject(i).optString("name", "");
                if (!wanted.contains(name.toUpperCase(Locale.US))) {
                    continue;
                }
                JSONObject ctx = ctxs.getJSONObject(i);
                double price = parseDouble(ctx.optString("midPx", null));
                if (!(price > 0)) {
                    price = parseDouble(ctx.optString("markPx", null));
                }
                double prevDay = parseDouble(ctx.optString("prevDayPx", null));
                if (!(price > 0)) {
                    continue;
                }
                double change = prevDay > 0 ? (price - prevDay) / prevDay * 100d : 0d;
                quotes.put(name.toUpperCase(Locale.US), new double[]{price, change});
            }
        } catch (Exception e) {
            return;
        }

        for (Map.Entry<String, double[]> e : quotes.entrySet()) {
            String symbol = e.getKey();
            double price = e.getValue()[0];
            double change24h = e.getValue()[1];
            checkPriceAlerts(cfg, symbol, price);
            Double prev = lastPrices.put(symbol, price);
            if (prev != null && prev > 0) {
                double movePct = (price - prev) / prev * 100d;
                if (Math.abs(movePct) >= cfg.movePctThreshold
                        && cooldownReady("move_" + symbol, MOVE_COOLDOWN_MS)) {
                    Notifications.showAlert(this,
                            symbol + (movePct >= 0 ? " 快速拉升 " : " 快速下跌 ")
                                    + fmtPct(movePct),
                            symbol + " 现价 $" + fmtPrice(price) + "，短时"
                                    + (movePct >= 0 ? "上涨 " : "下跌 ")
                                    + fmtPct(Math.abs(movePct))
                                    + "，24h " + fmtPct(change24h) + "。点此查看。",
                            symbol, null);
                }
            }
            double absChange = Math.abs(change24h);
            int level = absChange >= 10 ? 10 : (absChange >= 5 ? 5 : 0);
            if (level > 0 && cooldownReady(
                    "level_" + symbol + "_" + level + "_" + (change24h >= 0 ? "up" : "dn"),
                    LEVEL_COOLDOWN_MS)) {
                Notifications.showAlert(this,
                        symbol + " 24h " + (change24h >= 0 ? "涨幅" : "跌幅")
                                + "达 " + fmtPct(absChange),
                        symbol + " 现价 $" + fmtPrice(price) + "，24h "
                                + fmtPct(change24h) + "。点此查看分析。",
                        symbol, null);
            }
        }
    }

    private void checkPriceAlerts(Config cfg, String symbol, double price) {
        SharedPreferences p = prefs(this);
        Set<String> fired = new HashSet<String>(
                p.getStringSet(PREF_FIRED_PRICE_ALERTS, new HashSet<String>()));
        boolean changed = false;
        for (int i = 0; i < cfg.priceAlerts.length(); i++) {
            JSONObject a = cfg.priceAlerts.optJSONObject(i);
            if (a == null) {
                continue;
            }
            String sym = a.optString("symbol", "").toUpperCase(Locale.US);
            double target = a.optDouble("price", 0d);
            String dir = a.optString("dir", "");
            if (!symbol.equals(sym) || !(target > 0)) {
                continue;
            }
            boolean hit = "above".equals(dir) ? price >= target
                    : "below".equals(dir) && price <= target;
            String key = sym + "|" + dir + "|" + target;
            if (hit && !fired.contains(key)) {
                fired.add(key);
                changed = true;
                Notifications.showAlert(this,
                        symbol + " 价格提醒触发",
                        symbol + " 已" + ("above".equals(dir) ? "涨破" : "跌破")
                                + " $" + fmtPrice(target) + "，现价 $"
                                + fmtPrice(price) + "。点此查看。",
                        symbol, null);
            }
        }
        if (changed) {
            p.edit().putStringSet(PREF_FIRED_PRICE_ALERTS, fired).apply();
        }
    }

    private void pollAddresses(Config cfg) {
        SharedPreferences p = prefs(this);
        for (String address : cfg.addresses) {
            String seenKey = PREF_ADDR_SEEN_PREFIX + address.toLowerCase(Locale.US);
            long lastSeen = p.getLong(seenKey, -1L);
            String body = httpPostJson(HL_INFO_URL,
                    "{\"type\":\"userFills\",\"user\":\"" + address + "\"}");
            if (body == null) {
                continue; // failed request: watermark stays, retry next cycle
            }
            try {
                JSONArray fills = new JSONArray(body);
                long latest = lastSeen;
                List<String[]> fresh = new ArrayList<String[]>(); // {coin, text}
                for (int i = 0; i < fills.length(); i++) {
                    JSONObject f = fills.getJSONObject(i);
                    long time = f.optLong("time", 0L);
                    if (time > latest) {
                        latest = time;
                    }
                    if (lastSeen < 0 || time <= lastSeen) {
                        continue;
                    }
                    double px = parseDouble(f.optString("px", null));
                    double sz = parseDouble(f.optString("sz", null));
                    double usd = px * sz;
                    if (usd < cfg.largeUsdThreshold) {
                        continue;
                    }
                    String coin = f.optString("coin", "");
                    String dir = dirToZh(f.optString("dir", ""));
                    fresh.add(new String[]{coin,
                            "关注地址 " + shortAddress(address) + " " + dir + " "
                                    + coin + " $" + fmtUsd(usd)
                                    + " @ $" + fmtPrice(px)});
                }
                if (lastSeen < 0) {
                    // First sight: seed only, never alert on history.
                    p.edit().putLong(seenKey,
                            latest > 0 ? latest : System.currentTimeMillis()).apply();
                    continue;
                }
                if (latest > lastSeen) {
                    p.edit().putLong(seenKey, latest).apply();
                }
                int shown = Math.min(3, fresh.size());
                for (int i = 0; i < shown; i++) {
                    Notifications.showAlert(this, "关注地址大额异动",
                            fresh.get(i)[1] + "。点此查看。",
                            fresh.get(i)[0], address);
                }
                if (fresh.size() > shown) {
                    Notifications.showAlert(this, "关注地址大额异动",
                            "关注地址 " + shortAddress(address) + " 还有 "
                                    + (fresh.size() - shown)
                                    + " 笔大额成交，点此查看。",
                            null, address);
                }
            } catch (Exception ignored) {
                // Malformed response for this address: skip, retry next cycle.
            }
        }
    }

    private boolean cooldownReady(String key, long cooldownMs) {
        SharedPreferences p = prefs(this);
        long now = System.currentTimeMillis();
        long last = p.getLong(PREF_COOLDOWN_PREFIX + key, 0L);
        if (now - last < cooldownMs) {
            return false;
        }
        p.edit().putLong(PREF_COOLDOWN_PREFIX + key, now).apply();
        return true;
    }

    // ---------------------------------------------------------------- helpers

    private String httpPostJson(String url, String json) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10_000);
            conn.setReadTimeout(15_000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("User-Agent", "ChainRadar/2.0 Android");
            OutputStream out = conn.getOutputStream();
            out.write(json.getBytes(StandardCharsets.UTF_8));
            out.close();
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                return null;
            }
            InputStream in = conn.getInputStream();
            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(in, StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            char[] buf = new char[8192];
            int n;
            while ((n = reader.read(buf)) > 0) {
                sb.append(buf, 0, n);
                if (sb.length() > 8_000_000) {
                    break; // sanity cap; userFills can be large
                }
            }
            reader.close();
            return sb.toString();
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private static double parseDouble(String s) {
        if (s == null) {
            return 0d;
        }
        try {
            return Double.parseDouble(s);
        } catch (NumberFormatException e) {
            return 0d;
        }
    }

    private static String dirToZh(String dir) {
        if ("Open Long".equals(dir)) return "开多";
        if ("Open Short".equals(dir)) return "开空";
        if ("Close Long".equals(dir)) return "平多";
        if ("Close Short".equals(dir)) return "平空";
        if ("Long > Short".equals(dir) || "Short > Long".equals(dir)) return "反手";
        return dir == null || dir.length() == 0 ? "成交" : dir;
    }

    private static String shortAddress(String address) {
        if (address == null || address.length() <= 12) {
            return address == null ? "" : address;
        }
        return address.substring(0, 6) + "…" + address.substring(address.length() - 4);
    }

    private static String fmtPrice(double v) {
        if (v >= 1000) return String.format(Locale.US, "%,.1f", v);
        if (v >= 1) return String.format(Locale.US, "%.3f", v);
        return String.format(Locale.US, "%.6f", v);
    }

    private static String fmtPct(double v) {
        return String.format(Locale.US, "%+.2f%%", v);
    }

    private static String fmtUsd(double v) {
        if (v >= 1_000_000) return String.format(Locale.US, "%.2fM", v / 1_000_000d);
        if (v >= 1_000) return String.format(Locale.US, "%.1fK", v / 1_000d);
        return String.format(Locale.US, "%.0f", v);
    }
}
