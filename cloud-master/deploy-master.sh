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

SUITE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ADMIN_PASS="$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 16)"
ADMIN_PATH="/mc-$(openssl rand -hex 4)"

if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y -qq nodejs
fi

cat > "$SUITE_DIR/cloud-master/.env" <<EOF
MASTER_PORT=3200
MASTER_HOST=127.0.0.1
MASTER_PUBLIC_URL=https://$MASTER_DOMAIN
MASTER_ADMIN_PASSWORD=$ADMIN_PASS
MASTER_ADMIN_PATH=$ADMIN_PATH
TRUST_PROXY=1
EOF
chmod 600 "$SUITE_DIR/cloud-master/.env"

cat > /etc/systemd/system/novapass-master.service <<EOF
[Unit]
Description=NovaPass Cloud Master Control & Ed25519 Licensing Server
After=network.target

[Service]
Type=simple
WorkingDirectory=$SUITE_DIR/cloud-master
ExecStart=/usr/bin/node $SUITE_DIR/cloud-master/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now novapass-master

if command -v caddy >/dev/null 2>&1 && [ -f /etc/caddy/Caddyfile ]; then
  if ! grep -q "$MASTER_DOMAIN" /etc/caddy/Caddyfile; then
    cat >> /etc/caddy/Caddyfile <<EOF

$MASTER_DOMAIN {
  encode zstd gzip
  reverse_proxy 127.0.0.1:3200
}
EOF
    systemctl reload caddy || true
  fi
fi

echo "=========================================================="
echo "NovaPass 云控代装与商业授权总控面板已启动！"
echo "总控后台地址: https://${MASTER_DOMAIN}${ADMIN_PATH}"
echo "总控管理员密码: ${ADMIN_PASS}"
echo "配置文件位置: $SUITE_DIR/cloud-master/.env (权限 0600)"
echo "=========================================================="
