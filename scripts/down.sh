#!/usr/bin/env bash
pkill -f "[c]loudflared" 2>/dev/null || true
if systemctl list-unit-files 2>/dev/null | grep -q "^travelpot.service"; then
  sudo systemctl stop travelpot
else
  pkill -f "[s]erver.py" 2>/dev/null || true
fi
echo "여행팟 서버와 터널을 모두 종료했습니다."
