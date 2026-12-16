#!/usr/bin/env bash
set -e

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CF_BIN="$HOME/.local/bin/cloudflared"
[ -x "$CF_BIN" ] || CF_BIN="$(command -v cloudflared || true)"

# 1. Start or restart TravelPot server
if systemctl list-unit-files 2>/dev/null | grep -q "^travelpot.service"; then
  sudo systemctl restart travelpot
else
  pkill -f "[s]erver.py" 2>/dev/null || true
  sleep 0.3
  nohup python3 -u "$APP_DIR/server.py" > "$HOME/travelpot.log" 2>&1 &
fi

# 2. Restart Cloudflare Quick Tunnel in background
pkill -f "[c]loudflared" 2>/dev/null || true
sleep 0.5
rm -f "$HOME/cf.log"

if [ -z "$CF_BIN" ]; then
  echo "cloudflared가 없습니다. 먼저 bash $APP_DIR/scripts/rpi_setup.sh 를 실행해 주세요."
  exit 1
fi

nohup "$CF_BIN" tunnel --url http://127.0.0.1:8787 > "$HOME/cf.log" 2>&1 &

echo "외부 접속 주소 생성 중..."
URL=""
for _ in $(seq 1 20); do
  URL="$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$HOME/cf.log" 2>/dev/null | head -n 1 || true)"
  [ -n "$URL" ] && break
  sleep 1
done

echo ""
if [ -n "$URL" ]; then
  echo "=============================================="
  echo " 여행팟 실행 완료! (15초 뒤 접속 가능)"
  echo " 주소: $URL"
  echo "=============================================="
else
  echo "주소 생성이 지연되고 있습니다. 잠시 후 아래로 확인하세요:"
  echo "  grep -o 'https://[a-z0-9-]*\\.trycloudflare\\.com' ~/cf.log | head -n 1"
fi
