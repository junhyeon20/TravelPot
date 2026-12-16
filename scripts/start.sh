#!/usr/bin/env bash
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
pkill -f "[s]erver.py" 2>/dev/null || true
sleep 0.3
cd "$APP_DIR"
nohup python3 -u "$APP_DIR/server.py" > /tmp/travelpot.log 2>&1 &
sleep 0.5
echo "여행팟 서버 시작 완료 (http://localhost:8787)"
