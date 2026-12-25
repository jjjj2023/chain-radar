#!/bin/bash
# 链上雷达 ChainRadar visual QA: PC 1600x1000 + mobile 412x915 screenshots
# into ~/workspace/your_files/chain-radar/screenshots/ (+ console-report.txt).
# Usage: tools/screenshot.sh [--wait 8000] [--out DIR] [--url URL] [--strict]
set -e
cd "$(dirname "$0")"
exec node screenshot.js "$@"
