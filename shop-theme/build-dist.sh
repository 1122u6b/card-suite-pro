#!/usr/bin/env bash
# 基于官方 Dujiao-Next v1.6.1 源码构建 NovaPass Foil-Pass 四套姊妹卡网前台静态包 (shop-theme/dist)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DJ_SRC="${DJ_SRC:-/tmp/dj_src}"
WORK_DIR="/tmp/novapass_shop_build"

if [ ! -d "$DJ_SRC/frontend/user" ]; then
  echo "[build] Downloading official dujiao-next v1.6.1 source..."
  mkdir -p "$DJ_SRC"
  curl -fsSL https://github.com/dujiao-next/dujiao-next/archive/refs/tags/v1.6.1.tar.gz | tar -xz -C "$DJ_SRC" --strip-components=1
fi

rm -rf "$WORK_DIR"
cp -R "$DJ_SRC/frontend/user" "$WORK_DIR"
cp -R "$SCRIPT_DIR/src-overrides/"* "$WORK_DIR/"

# 注入四套同源金属防伪卡面 CSS 变量与票据样式到 style.css 末尾，并把主按钮色指向各皮肤主题色
cat >> "$WORK_DIR/src/style.css" <<'EOF'

/* ================= NovaPass Suite 四套同源姊妹皮肤令牌与防伪金属卡面 ================= */
:root,
html[data-edition="emerald"] {
  --ui-bg-page: #f6f8f6;
  --ui-bg-elevated: #ffffff;
  --ui-bg-soft: #eef3ef;
  --ui-bg-muted: #e6ede8;
  --ui-text-primary: #111915;
  --ui-text-secondary: #38463e;
  --ui-text-muted: #6b7a71;
  --ui-accent: #0d6b4b;
  --ui-accent-hover: #0a563c;
  --ui-accent-soft: rgba(13, 107, 75, 0.12);
  --ui-text-on-accent: #ffffff;
  --suite-foil-grad: linear-gradient(135deg, #0b3f2d 0%, #146c4e 52%, #0a2e22 100%);
}
html[data-edition="emerald"].dark {
  --ui-bg-page: #0b100e;
  --ui-bg-elevated: #141d19;
  --ui-bg-soft: #1a2621;
  --ui-bg-muted: #16201c;
  --ui-text-primary: #edf3ef;
  --ui-text-secondary: #b9c8bf;
  --ui-text-muted: #7d8e84;
  --ui-accent: #24b47e;
  --ui-accent-hover: #34c991;
  --ui-accent-soft: rgba(36, 180, 126, 0.18);
  --ui-text-on-accent: #06130e;
  --suite-foil-grad: linear-gradient(135deg, #104d37 0%, #1c8862 52%, #0b3325 100%);
}

html[data-edition="cobalt"] {
  --ui-bg-page: #f5f7fb;
  --ui-bg-elevated: #ffffff;
  --ui-bg-soft: #edf1f8;
  --ui-bg-muted: #e5ebf5;
  --ui-text-primary: #0f1624;
  --ui-text-secondary: #374258;
  --ui-text-muted: #68758d;
  --ui-accent: #1d56d8;
  --ui-accent-hover: #1746b3;
  --ui-accent-soft: rgba(29, 86, 216, 0.12);
  --ui-text-on-accent: #ffffff;
  --suite-foil-grad: linear-gradient(135deg, #0f296b 0%, #1e54cf 52%, #0b1c48 100%);
}
html[data-edition="cobalt"].dark {
  --ui-bg-page: #0a0e17;
  --ui-bg-elevated: #141c2c;
  --ui-bg-soft: #1b253a;
  --ui-bg-muted: #161f31;
  --ui-text-primary: #eef2fa;
  --ui-text-secondary: #b6c2d9;
  --ui-text-muted: #7b89a3;
  --ui-accent: #4d84ff;
  --ui-accent-hover: #6b9aff;
  --ui-accent-soft: rgba(77, 132, 255, 0.18);
  --ui-text-on-accent: #071024;
  --suite-foil-grad: linear-gradient(135deg, #14358a 0%, #2b67ec 52%, #0e2258 100%);
}

html[data-edition="celadon"] {
  --ui-bg-page: #f7f8f6;
  --ui-bg-elevated: #ffffff;
  --ui-bg-soft: #eff2ee;
  --ui-bg-muted: #e7ece6;
  --ui-text-primary: #161c1a;
  --ui-text-secondary: #414d49;
  --ui-text-muted: #707d78;
  --ui-accent: #256d65;
  --ui-accent-hover: #1d5750;
  --ui-accent-soft: rgba(37, 109, 101, 0.12);
  --ui-text-on-accent: #ffffff;
  --suite-foil-grad: linear-gradient(135deg, #184943 0%, #2c7a71 52%, #133834 100%);
}
html[data-edition="celadon"].dark {
  --ui-bg-page: #0d1110;
  --ui-bg-elevated: #17201e;
  --ui-bg-soft: #1e2a27;
  --ui-bg-muted: #192421;
  --ui-text-primary: #edf2f0;
  --ui-text-secondary: #bac7c3;
  --ui-text-muted: #80908b;
  --ui-accent: #42b3a6;
  --ui-accent-hover: #5bc4b8;
  --ui-accent-soft: rgba(66, 179, 166, 0.18);
  --ui-text-on-accent: #061412;
  --suite-foil-grad: linear-gradient(135deg, #1d5750 0%, #359388 52%, #143d38 100%);
}

html[data-edition="bronze"] {
  --ui-bg-page: #f8f7f4;
  --ui-bg-elevated: #ffffff;
  --ui-bg-soft: #f1eee8;
  --ui-bg-muted: #eae5dc;
  --ui-text-primary: #191714;
  --ui-text-secondary: #47423a;
  --ui-text-muted: #7a7367;
  --ui-accent: #8a6421;
  --ui-accent-hover: #705019;
  --ui-accent-soft: rgba(138, 100, 33, 0.12);
  --ui-text-on-accent: #ffffff;
  --suite-foil-grad: linear-gradient(135deg, #211d17 0%, #574321 52%, #171410 100%);
}
html[data-edition="bronze"].dark {
  --ui-bg-page: #0d0c0a;
  --ui-bg-elevated: #1b1814;
  --ui-bg-soft: #24201a;
  --ui-bg-muted: #1e1b16;
  --ui-text-primary: #f4f0e8;
  --ui-text-secondary: #c9c0b1;
  --ui-text-muted: #8d8476;
  --ui-accent: #dfb25b;
  --ui-accent-hover: #e8c276;
  --ui-accent-soft: rgba(223, 178, 91, 0.18);
  --ui-text-on-accent: #171208;
  --suite-foil-grad: linear-gradient(135deg, #2b2419 0%, #7a5c29 52%, #1a1610 100%);
}

body:not(.vault-tokens):not(.atelier-tokens) [data-slot='button'].bg-primary {
  --ui-accent: var(--color-primary);
  background-color: var(--ui-accent) !important;
  color: var(--ui-text-on-accent) !important;
}

.foil-pass-surface {
  background: var(--suite-foil-grad);
  isolation: isolate;
}
.foil-pass-surface::before {
  content: "";
  position: absolute;
  inset: 0;
  background: repeating-linear-gradient(115deg, rgba(255, 255, 255, 0.035) 0 1px, transparent 1px 5px);
  pointer-events: none;
  z-index: 0;
}
.foil-pass-surface::after {
  content: "";
  position: absolute;
  right: -42px;
  top: -42px;
  width: 190px;
  height: 190px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.18);
  box-shadow: inset 0 0 0 18px rgba(255, 255, 255, 0.045), inset 0 0 0 38px rgba(255, 255, 255, 0.03), inset 0 0 0 58px rgba(255, 255, 255, 0.02);
  pointer-events: none;
  z-index: 0;
}

.suite-gold-chip {
  display: inline-block;
  width: 34px;
  height: 24px;
  border-radius: 6px;
  background: linear-gradient(135deg, #f3dfaa 0%, #c9a458 100%);
  box-shadow: inset 0 0 0 1px rgba(90, 65, 20, 0.38);
  position: relative;
  flex-shrink: 0;
}
.suite-gold-chip::after {
  content: "";
  position: absolute;
  inset: 6px 8px;
  border: 1px solid rgba(90, 65, 20, 0.42);
  border-radius: 2px;
}

.suite-logo-badge {
  display: inline-grid;
  place-items: center;
  height: 24px;
  padding: 0 7px;
  border-radius: 7px;
  background: var(--ui-accent);
  color: var(--ui-text-on-accent);
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.05em;
}

.suite-redeem-pill {
  background: var(--ui-accent-soft);
  color: var(--ui-accent);
  border: 1px solid color-mix(in srgb, var(--ui-accent) 28%, transparent);
  transition: all 0.18s ease;
}
.suite-redeem-pill:hover {
  background: var(--ui-accent);
  color: var(--ui-text-on-accent);
}
EOF

# 在 OrderDetail.vue 与 GuestOrderDetail.vue 的发货卡密下方无损挂载一键跳转自助充值站组件
node -e '
const fs = require("fs");
for (const name of ["OrderDetail.vue", "GuestOrderDetail.vue"]) {
  const f = process.argv[1] + "/src/views/" + name;
  let s = fs.readFileSync(f, "utf8");
  if (!s.includes("CdkFulfillmentTicket")) {
    s = s.replace(
      "import { useLocalized } from",
      "import CdkFulfillmentTicket from \"../components/CdkFulfillmentTicket.vue\"\nimport { useLocalized } from"
    );
    s = s.replace(
      "{{ order.fulfillment.payload }}\n          </div>",
      "{{ order.fulfillment.payload }}\n          </div>\n          <CdkFulfillmentTicket v-if=\"order.fulfillment.status === \x27delivered\x27\" :payload=\"order.fulfillment.payload\" :lines=\"fulfillmentDeliveryLines(order.fulfillment)\" />"
    );
    fs.writeFileSync(f, s);
  }
}
' "$WORK_DIR"

echo "[build] Installing dependencies & building shop-theme/dist..."
MASTER_KEY_JSON="$SCRIPT_DIR/../cloud-master/data/master-ed25519.json"
if [ -z "${VITE_SUITE_VENDOR_PUBKEY_B64:-}" ] && [ -f "$MASTER_KEY_JSON" ]; then
  VITE_SUITE_VENDOR_PUBKEY_B64="$(node -e 'try{const k=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(k.publicKeyDerB64)process.stdout.write(k.publicKeyDerB64);}catch{}' "$MASTER_KEY_JSON")"
  export VITE_SUITE_VENDOR_PUBKEY_B64
fi
cd "$WORK_DIR"
pnpm install --frozen-lockfile --prefer-offline || pnpm install
pnpm run build

rm -rf "$SCRIPT_DIR/dist"
cp -R "$WORK_DIR/dist" "$SCRIPT_DIR/dist"
echo "[build] Successfully built shop-theme/dist!"
