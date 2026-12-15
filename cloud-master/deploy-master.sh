#!/usr/bin/env bash
# 一键在您自己的总控服务器上部署 NovaPass Cloud Master 云控与授权中心
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "请使用 sudo bash cloud-master/deploy-master.sh 运行" >&2
  exit 1
fi

MASTER_DOMAIN="${1:-}"
if [ -z "$MASTER_DOMAIN" ]; then
  read -r -p "请输入云控总台绑定的域名（如 master.example.com）：" MASTER_DOMAIN
fi

MASTER_DOMAIN="$(printf '%s' "$MASTER_DOMAIN" | tr '[:upper:]' '[:lower:]' | sed -E 's#^https?://##; s#/.*$##; s#[[:space:]]+##g')"
if [[ ! "$MASTER_DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]]; then
  echo "错误：MASTER_DOMAIN 格式不合法（${MASTER_DOMAIN}），必须为合法域名（例如 master.example.com）" >&2
  exit 1
fi

SUITE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$SUITE_DIR/cloud-master/.env"

if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y -qq nodejs
fi
NODE_BIN="$(command -v node)"

umask 077
if [ -f "$ENV_FILE" ]; then
  cp -p "$ENV_FILE" "${ENV_FILE}.bak.$(date +%Y%m%d-%H%M%S)"
  ADMIN_PASS="$(awk -F= '/^MASTER_ADMIN_PASSWORD=/{sub(/^[^=]*=/, ""); print; exit}' "$ENV_FILE" | tr -d '\r\n"'"'"'')"
  ADMIN_PATH="$(awk -F= '/^MASTER_ADMIN_PATH=/{sub(/^[^=]*=/, ""); print; exit}' "$ENV_FILE" | tr -d '\r\n"'"'"'')"
  [ -z "$ADMIN_PASS" ] && ADMIN_PASS="$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 16)"
  [ -z "$ADMIN_PATH" ] && ADMIN_PATH="/mc-$(openssl rand -hex 4)"
  if grep -q '^MASTER_PUBLIC_URL=' "$ENV_FILE"; then
    sed -i "s#^MASTER_PUBLIC_URL=.*#MASTER_PUBLIC_URL=https://${MASTER_DOMAIN}#" "$ENV_FILE"
  else
    printf '\nMASTER_PUBLIC_URL=https://%s\n' "$MASTER_DOMAIN" >> "$ENV_FILE"
  fi
  grep -q '^MASTER_ADMIN_PASSWORD=' "$ENV_FILE" || printf 'MASTER_ADMIN_PASSWORD=%s\n' "$ADMIN_PASS" >> "$ENV_FILE"
  grep -q '^MASTER_ADMIN_PATH=' "$ENV_FILE" || printf 'MASTER_ADMIN_PATH=%s\n' "$ADMIN_PATH" >> "$ENV_FILE"
  grep -q '^TRUST_PROXY=' "$ENV_FILE" || printf 'TRUST_PROXY=1\n' >> "$ENV_FILE"
  ENV_NOTE="已保留既有 .env 配置与管理员密码（旧文件已备份）"
else
  ADMIN_PASS="$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 16)"
  ADMIN_PATH="/mc-$(openssl rand -hex 4)"
  cat > "$ENV_FILE" <<EOF
MASTER_PORT=3200
MASTER_HOST=127.0.0.1
MASTER_PUBLIC_URL=https://$MASTER_DOMAIN
MASTER_ADMIN_PASSWORD=$ADMIN_PASS
MASTER_ADMIN_PATH=$ADMIN_PATH
TRUST_PROXY=1
EOF
  ENV_NOTE="首次生成全新 .env 配置 (权限 0600)"
fi
chmod 600 "$ENV_FILE"

cat > /etc/systemd/system/novapass-master.service <<EOF
[Unit]
Description=NovaPass Cloud Master Control & Ed25519 Licensing Server
After=network.target

[Service]
Type=simple
WorkingDirectory=$SUITE_DIR/cloud-master
ExecStart=$NODE_BIN $SUITE_DIR/cloud-master/server.js
Restart=always
RestartSec=3
UMask=0077
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now novapass-master

if command -v caddy >/dev/null 2>&1 && [ -f /etc/caddy/Caddyfile ]; then
  ESCAPED_DOM="${MASTER_DOMAIN//./\\.}"
  if ! grep -Eq "^[[:space:]]*(https?://)?${ESCAPED_DOM}[[:space:]]*\\{" /etc/caddy/Caddyfile; then
    cp -p /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak.$(date +%Y%m%d-%H%M%S)"
    cat >> /etc/caddy/Caddyfile <<EOF

$MASTER_DOMAIN {
  encode zstd gzip
  reverse_proxy 127.0.0.1:3200
}
EOF
    if caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
      systemctl reload caddy || true
    fi
  fi
fi

echo "=========================================================="
echo "NovaPass 云控代装与商业授权总控面板已启动！"
echo "总控后台地址: https://${MASTER_DOMAIN}${ADMIN_PATH}"
echo "总控管理员密码: ${ADMIN_PASS}"
echo "配置状态: ${ENV_NOTE}"
echo "配置文件位置: $ENV_FILE (权限 0600)"
echo "=========================================================="
