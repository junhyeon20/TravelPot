#!/usr/bin/env bash
set -e

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
USER_NAME="$(whoami)"
ARCH="$(uname -m)"

echo "=== 여행팟 라즈베리파이 세팅 시작 ==="
echo "폴더: $APP_DIR / 사용자: $USER_NAME / 아키텍처: $ARCH"

# 1. Check python3
if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 설치 중..."
  sudo apt-get update && sudo apt-get install -y python3
fi

# 2. Install cloudflared for ARM64 or ARMhf if missing
mkdir -p "$HOME/.local/bin"
if [ ! -x "$HOME/.local/bin/cloudflared" ] && ! command -v cloudflared >/dev/null 2>&1; then
  if [ "$ARCH" = "aarch64" ] || [ "$ARCH" = "arm64" ]; then
    CF_URL="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64"
  elif [ "$ARCH" = "armv7l" ] || [ "$ARCH" = "armhf" ]; then
    CF_URL="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm"
  else
    CF_URL="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64"
  fi
  echo "cloudflared 다운로드 중 ($ARCH)..."
  curl -L "$CF_URL" -o "$HOME/.local/bin/cloudflared"
  chmod +x "$HOME/.local/bin/cloudflared"
fi

# 3. Register systemd auto-start service for TravelPot server.py
SERVICE_FILE="/etc/systemd/system/travelpot.service"
echo "자동 실행 서비스(systemd) 등록 중..."
sudo tee "$SERVICE_FILE" >/dev/null <<EOF
[Unit]
Description=TravelPot Shared Calendar Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${USER_NAME}
WorkingDirectory=${APP_DIR}
ExecStart=/usr/bin/python3 -u ${APP_DIR}/server.py
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now travelpot.service

echo ""
echo "=== 여행팟 서버 자동 실행 세팅 완료! ==="
echo "로컬 확인: http://localhost:8787"
echo ""
echo "이제 아래 명령어로 외부 접속 주소를 여세요:"
echo "  bash ${APP_DIR}/scripts/up.sh"
