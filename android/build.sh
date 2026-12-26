#!/bin/bash
# Build 链上雷达 ChainRadar APK (v3.20, versionCode 24) without Gradle:
# CHECK_ONLY=1 ./build.sh  -> verify toolchain/compile/dex only, no final APK.
# aapt2 + javac + d8 + zipalign + apksigner (same pattern as tv-player).
#
# Web assets: copies ../index.html + ../css + ../js into assets/www when present.
# If ../index.html is missing, a placeholder page is staged (build dir only,
# web sources are never touched) so the shell still builds, and this is
# reported loudly as PLACEHOLDER.
set -e
# UTF-8 locale so Java tools handle the Chinese APK filename correctly.
export LANG=C.UTF-8
export LC_ALL=C.UTF-8
cd "$(dirname "$0")"
ANDROID_DIR="$PWD"
WEB_DIR="$(dirname "$ANDROID_DIR")"

# --- toolchain (shared with tv-player) ---
TOOLS="$HOME/workspace/tv-player/tools"
if [ ! -d "$TOOLS" ]; then
  TOOLS="$(cd "$ANDROID_DIR/../../tv-player/tools" 2>/dev/null && pwd || true)"
fi
export JAVA_HOME="$TOOLS/jdk-17.0.21.1+2"
export PATH="$JAVA_HOME/bin:$PATH"
SDK="$TOOLS/android-sdk"
BT="$SDK/build-tools/34.0.0"
ANDROID_JAR="$SDK/platforms/android-34/android.jar"
for p in "$JAVA_HOME/bin/javac" "$BT/aapt2" "$BT/d8" "$BT/apksigner" "$ANDROID_JAR"; do
  if [ ! -e "$p" ]; then echo "ERROR: toolchain missing: $p" >&2; exit 1; fi
done

OUT_DIR="$HOME/workspace/your_files/chain-radar"
OUT_APK="$OUT_DIR/链上雷达.apk"
mkdir -p build/classes build/dex "$OUT_DIR"

# --- launcher icon (regenerate only if missing) ---
if [ ! -f res/drawable-xxxhdpi/icon.png ]; then
  echo "== generate launcher icon =="
  python3 tools/make_icon.py
fi

# --- stage web assets into build/assets/www ---
echo "== stage web assets =="
rm -rf build/assets
mkdir -p build/assets/www
ASSET_MODE="placeholder"
if [ -f "$WEB_DIR/index.html" ]; then
  cp "$WEB_DIR/index.html" build/assets/www/index.html
  if [ -d "$WEB_DIR/css" ]; then cp -r "$WEB_DIR/css" build/assets/www/css; else echo "WARN: ../css missing"; fi
  if [ -d "$WEB_DIR/js" ]; then cp -r "$WEB_DIR/js" build/assets/www/js; else echo "WARN: ../js missing"; fi
  # Optional v2 asset folders, copied only when the web build provides them.
  for d in assets img images fonts; do
    if [ -d "$WEB_DIR/$d" ]; then cp -r "$WEB_DIR/$d" "build/assets/www/$d"; echo "staged optional ../$d"; fi
  done
  ASSET_MODE="real"
  echo "Bundling REAL web assets from $WEB_DIR"
else
  echo "WARN: $WEB_DIR/index.html not found -> staging PLACEHOLDER page (build dir only)"
  cat > build/assets/www/index.html <<'HTML'
<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>链上雷达</title>
<style>body{margin:0;background:#0a0e1a;color:#e2e8f0;font-family:sans-serif;
display:flex;align-items:center;justify-content:center;min-height:100vh}
.box{text-align:center;padding:32px 24px}h1{font-size:28px;margin:0 0 12px}
p{color:#94a3b8;line-height:1.7}</style></head>
<body><div class="box"><h1>链上雷达</h1>
<p>占位页面：网页版资源尚未打包进此安装包。<br>请放入 index.html / css / js 后重新构建。</p>
</div></body></html>
HTML
fi
# 双版本构建开关：EDITION=personal 个人版永久解锁；默认 public 公开版试用+打赏
EDITION="${EDITION:-public}"
if [ "$EDITION" = "personal" ] && [ -f build/assets/www/js/edition.js ]; then
  sed -i "s/window.CR_EDITION = 'public'/window.CR_EDITION = 'personal'/" build/assets/www/js/edition.js
  echo "EDITION=personal（个人版永久解锁）"
else
  echo "EDITION=public（公开版试用+打赏解锁）"
fi
find build/assets -type f | sort

echo "== compile resources =="
"$BT/aapt2" compile --dir res -o build/res.zip
"$BT/aapt2" link -o build/unsigned.apk -I "$ANDROID_JAR" \
  --manifest AndroidManifest.xml build/res.zip \
  -A build/assets \
  --min-sdk-version 21 --target-sdk-version 34 \
  --version-code 24 --version-name 3.20

echo "== compile java =="
find src -name '*.java' > build/sources.txt
javac -encoding UTF-8 -source 8 -target 8 -bootclasspath "$ANDROID_JAR" \
  -d build/classes @build/sources.txt

echo "== dex =="
"$BT/d8" --lib "$ANDROID_JAR" --min-api 21 --output build/dex \
  $(find build/classes -name '*.class')

if [ "${CHECK_ONLY:-0}" = "1" ]; then
  echo "CHECK_ONLY=1: toolchain + resources + javac + dex OK; stopping before"
  echo "package/sign/copy, so no final APK was produced or overwritten."
  echo "ASSET_MODE=$ASSET_MODE"
  exit 0
fi

echo "== package =="
cp build/unsigned.apk build/with-dex.apk
(cd build/dex && zip -q ../with-dex.apk classes.dex)
"$BT/zipalign" -f 4 build/with-dex.apk build/aligned.apk

echo "== sign (debug key) =="
if [ ! -f build/debug.keystore ]; then
  keytool -genkeypair -keystore build/debug.keystore -storepass android \
    -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 \
    -validity 10000 -dname "CN=Android Debug,O=Chen,C=CN"
fi
"$BT/apksigner" sign --ks build/debug.keystore --ks-pass pass:android \
  --key-pass pass:android --out build/signed.apk build/aligned.apk

cp build/signed.apk "$OUT_APK"

echo "== verify =="
# Verify the ASCII-named signed APK (byte-identical copy of $OUT_APK),
# so verification never depends on locale handling of the Chinese filename.
cmp build/signed.apk "$OUT_APK"
"$BT/apksigner" verify --verbose build/signed.apk
"$BT/aapt2" dump badging build/signed.apk
echo "== bundled assets =="
unzip -l "$OUT_APK" | grep -E 'assets/|classes.dex' || true
ls -lh "$OUT_APK"
echo "ASSET_MODE=$ASSET_MODE"
if [ "$ASSET_MODE" = "placeholder" ]; then
  echo "RESULT: APK built with PLACEHOLDER web page (real ../index.html was missing)."
else
  echo "RESULT: APK built with REAL web assets."
fi
echo "APK: $OUT_APK"
