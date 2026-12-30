package com.chen.chainradar;

import android.app.ActivityManager;
import android.content.Context;
import android.os.Environment;
import android.os.StatFs;
import android.os.Build;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * v3.42 App 版本地模型：原生下载到应用专属存储（卸载才删，更新不丢），
 * 断点续传、候选地址逐个试、域名白名单、SHA256 校验、启动扫描自动加载。
 * 只下载 gguf/safetensors/json/txt 安全格式，拒绝可执行文件。
 */
public class ModelStore {
    public interface Progress { void onProgress(JSONObject p); }

    private static final String[] HOSTS = {
        "huggingface.co", "hf.co", "hf-mirror.com", "modelscope.cn",
        "modelscope.oss-cn-beijing.aliyuncs.com"
    };
    private final Context ctx;
    private final Progress progress;
    private final ConcurrentLinkedQueue<JSONObject> queue = new ConcurrentLinkedQueue<>();
    private final AtomicBoolean running = new AtomicBoolean(false);
    private volatile boolean cancelled = false;
    private volatile HttpURLConnection current;

    public ModelStore(Context ctx, Progress progress) {
        this.ctx = ctx.getApplicationContext();
        this.progress = progress;
    }

    public File modelRoot() {
        File base = ctx.getExternalFilesDir(null);
        if (base == null) base = ctx.getFilesDir();
        File dir = new File(base, "ChainRadarModels");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    static boolean hostAllowed(String host) {
        if (host == null) return false;
        host = host.toLowerCase(Locale.US);
        for (String h : HOSTS) {
            if (host.equals(h) || host.endsWith("." + h)) return true;
        }
        return false;
    }

    static boolean safeName(String name) {
        if (name == null) return false;
        String n = name.toLowerCase(Locale.US);
        if (n.contains("/") || n.contains("\\") || n.contains("..")) return false;
        return n.endsWith(".gguf") || n.endsWith(".safetensors")
            || n.endsWith(".json") || n.endsWith(".txt");
    }

    /** 扫描已下载模型（启动/打开模型中心自动加载用）。 */
    public JSONObject scan() {
        JSONObject out = new JSONObject();
        try {
            File root = modelRoot();
            out.put("dir", root.getAbsolutePath());
            JSONObject installed = new JSONObject();
            File[] subs = root.listFiles();
            if (subs != null) {
                for (File sub : subs) {
                    if (!sub.isDirectory()) continue;
                    long total = 0; int files = 0; boolean partial = false;
                    File[] fs = sub.listFiles();
                    if (fs != null) for (File f : fs) {
                        if (f.getName().endsWith(".part")) partial = true;
                        else if (f.isFile() && safeName(f.getName())) { total += f.length(); files++; }
                    }
                    if (files > 0 && !partial) {
                        JSONObject m = new JSONObject();
                        m.put("sizeMB", Math.round(total / 1048576.0));
                        m.put("files", files);
                        installed.put(sub.getName(), m);
                    }
                }
            }
            out.put("installed", installed);
            ActivityManager am = (ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
            if (am != null) {
                ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
                am.getMemoryInfo(mi);
                out.put("ramGB", Math.round(mi.totalMem / 1073741824.0));
            }
            out.put("cores", Runtime.getRuntime().availableProcessors());
            StatFs sf = new StatFs(root.getAbsolutePath());
            out.put("freeGB", Math.round(sf.getAvailableBytes() / 1073741824.0));
            out.put("totalGB", Math.round(sf.getTotalBytes() / 1073741824.0));
            out.put("deviceModel", Build.MANUFACTURER + " " + Build.MODEL);
            out.put("soc", Build.VERSION.SDK_INT >= 31 ? Build.SOC_MODEL : Build.HARDWARE);
            out.put("androidVersion", Build.VERSION.RELEASE);
            out.put("sdkInt", Build.VERSION.SDK_INT);
            out.put("note", "手机存储 · 更新App不丢");
        } catch (Exception e) {
            try { out.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) {}
        }
        return out;
    }

    public boolean onWifi() {
        try {
            ConnectivityManager cm = (ConnectivityManager)
                ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            NetworkCapabilities nc = cm.getNetworkCapabilities(cm.getActiveNetwork());
            return nc != null && nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
        } catch (Exception e) { return false; }
    }

    public void enqueue(JSONObject req) {
        if (req.optBoolean("wifiOnly", false) && !onWifi()) {
            try {
                JSONObject p = new JSONObject();
                p.put("id", req.optString("id")); p.put("done", true);
                p.put("error", "已设仅WiFi下载：当前不在WiFi，已暂停防耗流量，连上WiFi再点下载");
                if (progress != null) progress.onProgress(p);
            } catch (Exception ignored) {}
            return;
        }
        queue.add(req);
        if (running.compareAndSet(false, true)) {
            cancelled = false;
            new Thread(new Runnable() {
                @Override public void run() {
                    try {
                        JSONObject r;
                        while (!cancelled && (r = queue.poll()) != null) downloadModel(r);
                    } finally { running.set(false); }
                }
            }, "cr-model-dl").start();
        }
    }

    public void cancel() {
        cancelled = true;
        queue.clear();
        HttpURLConnection c = current;
        if (c != null) c.disconnect();
    }

    private void emit(String id, String file, Integer pct, String note, String error, boolean done) {
        try {
            JSONObject p = new JSONObject();
            p.put("id", id);
            if (file != null) p.put("file", file);
            if (pct != null) p.put("pct", pct.intValue());
            if (note != null) p.put("note", note);
            if (error != null) p.put("error", error);
            p.put("done", done);
            p.put("source", "手机本地");
            progress.onProgress(p);
        } catch (Exception ignored) {}
    }

    private void downloadModel(JSONObject req) {
        String id = req.optString("id", "");
        try {
            if (!id.matches("[a-z0-9\\-]+")) throw new Exception("模型id不合法");
            JSONArray files = req.optJSONArray("files");
            if (files == null || files.length() == 0)
                throw new Exception("这个模型需先在电脑版下载（手机版暂不支持自动搜索魔改版），或选官方原版");
            File dir = new File(modelRoot(), id);
            if (!dir.exists()) dir.mkdirs();
            for (int i = 0; i < files.length(); i++) {
                if (cancelled) throw new Exception("已取消");
                JSONObject f = files.getJSONObject(i);
                String name = f.optString("name", "");
                if (!safeName(name)) throw new Exception("不安全的文件名：" + name);
                JSONArray cands = f.optJSONArray("candidates");
                String sha = normalizeSha(f.optString("sha256", ""));
                if (sha == null && files.length() == 1) sha = normalizeSha(req.optString("sha256", ""));
                downloadFile(id, dir, name, cands, sha,
                    f.optString("repo", ""), f.optString("path", name));
            }
            emit(id, null, 100, "下载完成，已自动加载启用", null, true);
        } catch (Exception e) {
            emit(id, null, null, null, cancelled ? "已取消" : String.valueOf(e.getMessage()), true);
        }
    }

    /** 只认 64 位十六进制哈希；"null"/空/其它一律视为无固定哈希。
     *  v3.40 旧版把 JSON null 读成字符串 "null" 当哈希比对，
     *  无固定哈希的模型（Kronos/Chronos 等）下完必报对不上。 */
    static String normalizeSha(String s) {
        if (s == null) return null;
        s = s.trim().toLowerCase(Locale.US);
        return s.matches("[0-9a-f]{64}") ? s : null;
    }

    private static class Expected {
        String sha256;      // LFS 大文件官方登记 SHA256
        String gitSha1;     // 非 LFS 小文件官方 Git blob 校验值
        long size = -1;     // 官方登记文件大小
    }

    /** 向官方仓库（国内镜像优先、国外官方兜底）取文件登记哈希与大小。 */
    private Expected expectedFromRepo(String repo, String path) {
        if (repo == null || repo.isEmpty() || path == null || path.isEmpty()) return null;
        String[] bases = {"https://hf-mirror.com", "https://huggingface.co"};
        for (String base : bases) {
            try {
                String url = base + "/api/models/" + repo + "/tree/main?recursive=true";
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(15000); c.setReadTimeout(30000);
                c.setRequestProperty("User-Agent", "ChainRadar/3.42 Android");
                if (c.getResponseCode() != 200) { c.disconnect(); continue; }
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                InputStream in = c.getInputStream(); byte[] buf = new byte[65536]; int r;
                while ((r = in.read(buf)) > 0) bos.write(buf, 0, r);
                in.close(); c.disconnect();
                JSONArray tree = new JSONArray(bos.toString("UTF-8"));
                for (int i = 0; i < tree.length(); i++) {
                    JSONObject e = tree.optJSONObject(i);
                    if (e == null || !path.equals(e.optString("path", ""))) continue;
                    Expected ex = new Expected();
                    JSONObject lfs = e.optJSONObject("lfs");
                    if (lfs != null) {
                        ex.sha256 = normalizeSha(lfs.optString("oid", ""));
                        ex.size = lfs.optLong("size", -1);
                    }
                    if (ex.sha256 == null) {
                        String oid = e.optString("oid", "").trim().toLowerCase(Locale.US);
                        if (oid.matches("[0-9a-f]{40}")) ex.gitSha1 = oid;
                    }
                    if (ex.size < 0) ex.size = e.optLong("size", -1);
                    return ex;
                }
            } catch (Exception ignored) { /* 试下一个源 */ }
        }
        return null;
    }

    /** 校验已下载文件：大小 + 官方哈希（SHA256 或 Git blob）。无登记值时只查大小/非空。 */
    private boolean verify(File dest, String fixedSha, Expected ex) throws Exception {
        if (!dest.exists() || dest.length() == 0) return false;
        if (ex != null && ex.size > 0 && dest.length() != ex.size) return false;
        String wantSha = fixedSha != null ? fixedSha : (ex != null ? ex.sha256 : null);
        if (wantSha != null) return sha256(dest).equalsIgnoreCase(wantSha);
        if (ex != null && ex.gitSha1 != null) return gitBlobSha1(dest).equalsIgnoreCase(ex.gitSha1);
        return true;
    }

    private void downloadFile(String id, File dir, String name, JSONArray cands, String sha,
                              String repo, String path) throws Exception {
        File dest = new File(dir, name);
        Expected ex = expectedFromRepo(repo, path);
        if (dest.exists() && dest.length() > 0) {
            if (verify(dest, sha, ex)) {
                emit(id, name, 100, "已存在且校验通过，自动加载 " + name, null, false);
                return;
            }
            dest.delete();
        }
        Exception last = null;
        int n = cands == null ? 0 : cands.length();
        for (int i = 0; i < n; i++) {
            String url = cands.optString(i, "");
            try {
                emit(id, name, null, "正在试地址 " + (i + 1) + "/" + n + "：" + new URL(url).getHost(), null, false);
                fetch(id, dest, url);
                emit(id, name, null, "校验哈希与文件大小…", null, false);
                if (!verify(dest, sha, ex)) {
                    dest.delete();
                    new File(dir, name + ".part").delete();
                    throw new Exception("哈希/大小与官方登记不一致，已删除换地址重下");
                }
                emit(id, name, null, (sha != null || (ex != null && (ex.sha256 != null || ex.gitSha1 != null)))
                    ? "哈希校验通过，无篡改" : "大小校验通过（官方哈希暂取不到）", null, false);
                return;
            } catch (Exception e) {
                last = e;
                if (cancelled) throw e;
            }
        }
        throw last != null ? last : new Exception("没有可用下载地址");
    }

    private void fetch(String id, File dest, String urlStr) throws Exception {
        File part = new File(dest.getParentFile(), dest.getName() + ".part");
        long have = part.exists() ? part.length() : 0;
        String url = urlStr;
        for (int hop = 0; hop < 10; hop++) {
            URL u = new URL(url);
            if (!"https".equalsIgnoreCase(u.getProtocol()) || !hostAllowed(u.getHost()))
                throw new Exception("下载域名不在优选名单：" + u.getHost());
            HttpURLConnection c = (HttpURLConnection) u.openConnection();
            current = c;
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(60000);
            c.setRequestProperty("User-Agent", "ChainRadar/3.42 Android");
            if (have > 0) c.setRequestProperty("Range", "bytes=" + have + "-");
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null) throw new Exception("跳转无地址");
                url = new URL(u, loc).toString();
                continue;
            }
            if (code == 416) { part.delete(); have = 0; c.disconnect(); continue; }
            if (code != 200 && code != 206) { c.disconnect(); throw new Exception("HTTP " + code); }
            boolean append = code == 206 && have > 0;
            if (append) {
                // 续传起点必须与已下字节数一致，否则拼出的文件必坏（哈希对不上）
                String cr = c.getHeaderField("Content-Range");
                long startAt = -1;
                if (cr != null) {
                    try { startAt = Long.parseLong(cr.substring(cr.indexOf(' ') + 1, cr.indexOf('-')).trim()); }
                    catch (Exception ignored) {}
                }
                if (startAt != have) { c.disconnect(); part.delete(); have = 0; continue; }
            }
            if (!append) have = 0;
            long total = c.getContentLengthLong();
            if (total > 0 && append) total += have;
            InputStream in = c.getInputStream();
            FileOutputStream out = new FileOutputStream(part, append);
            byte[] buf = new byte[65536];
            long got = have; int r; long lastEmit = 0;
            try {
                while ((r = in.read(buf)) > 0) {
                    if (cancelled) throw new Exception("已取消");
                    out.write(buf, 0, r);
                    got += r;
                    long now = System.currentTimeMillis();
                    if (now - lastEmit > 800) {
                        lastEmit = now;
                        Integer pct = total > 0 ? (int) Math.min(99, got * 100 / total) : null;
                        emit(id, dest.getName(), pct,
                            "下载中 " + Math.round(got / 1048576.0) + "MB" +
                            (total > 0 ? " / " + Math.round(total / 1048576.0) + "MB" : ""), null, false);
                    }
                }
            } finally {
                try { out.close(); } catch (Exception ignored) {}
                try { in.close(); } catch (Exception ignored) {}
                c.disconnect();
                current = null;
            }
            if (dest.exists()) dest.delete();
            if (!part.renameTo(dest)) throw new Exception("保存文件失败");
            return;
        }
        throw new Exception("跳转次数过多");
    }

    /** Git blob 校验：sha1("blob <大小>\0" + 内容)，与官方仓库小文件 oid 比对。 */
    static String gitBlobSha1(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-1");
        md.update(("blob " + f.length() + "\0").getBytes("UTF-8"));
        InputStream in = new FileInputStream(f);
        byte[] buf = new byte[65536]; int r;
        try { while ((r = in.read(buf)) > 0) md.update(buf, 0, r); }
        finally { in.close(); }
        StringBuilder sb = new StringBuilder();
        for (byte b : md.digest()) sb.append(String.format(Locale.US, "%02x", b));
        return sb.toString();
    }

    static String sha256(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        InputStream in = new FileInputStream(f);
        byte[] buf = new byte[65536]; int r;
        try { while ((r = in.read(buf)) > 0) md.update(buf, 0, r); }
        finally { in.close(); }
        StringBuilder sb = new StringBuilder();
        for (byte b : md.digest()) sb.append(String.format(Locale.US, "%02x", b));
        return sb.toString();
    }
}
