'use strict';
// 读取 .env 配置（不依赖任何第三方库）
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

function normAdminPath(raw) {
  const s = '/' + String(raw || '/admin').trim().replace(/^\/+|\/+$/g, '');
  if (!/^\/[A-Za-z0-9_-]{3,64}$/.test(s) || /^\/(api|webhook)(\/|$)/i.test(s)) return '/admin';
  return s;
}
const parseList = (raw, lower = false) =>
  String(raw || '')
    .split(',')
    .map((s) => (lower ? s.trim().toLowerCase() : s.trim()))
    .filter(Boolean);

const env = process.env;
const DATA_DIR = env.DATA_DIR || path.join(ROOT, 'data');

module.exports = {
  ROOT,
  DATA_DIR,
  SITE_NAME: env.SITE_NAME || '自助升级中心',
  SHOP_URL: (env.SHOP_URL || '').trim(),
  UI_EDITION: ['emerald', 'cobalt', 'celadon', 'bronze'].includes(env.UI_EDITION) ? env.UI_EDITION : 'emerald',
  UI_THEME: env.UI_THEME === 'dark' ? 'dark' : 'light',
  PORT: parseInt(env.PORT || '3000', 10),
  HOST: env.HOST || undefined,
  ADMIN_PASSWORD: env.ADMIN_PASSWORD || '',
  ADMIN_PATH: normAdminPath(env.ADMIN_PATH),
  DATA_ENCRYPT_KEY: /^[0-9a-fA-F]{64}$/.test((env.DATA_ENCRYPT_KEY || '').trim()) ? env.DATA_ENCRYPT_KEY.trim().toLowerCase() : '',
  ZOVO_API_BASE: (env.ZOVO_API_BASE || 'https://zovocard.com/openapi/v1').replace(/\/+$/, ''),
  ZOVO_APP_ID: env.ZOVO_APP_ID || '',
  ZOVO_APP_SECRET: env.ZOVO_APP_SECRET || '',
  ZOVO_WEBHOOK_SECRET: env.ZOVO_WEBHOOK_SECRET || '',
  SHEERID_API_BASE: (env.SHEERID_API_BASE || '').replace(/\/+$/, ''),
  SHEERID_API_KEY: env.SHEERID_API_KEY || '',
  UPSTREAM_API_KEY: env.UPSTREAM_API_KEY || '',
  UPSTREAM_API_SECRET: env.UPSTREAM_API_SECRET || '',
  UPSTREAM_ALLOW_IPS: parseList(env.UPSTREAM_ALLOW_IPS),
  ALLOWED_CALLBACK_HOSTS: parseList(env.ALLOWED_CALLBACK_HOSTS, true),
  FX_API: env.FX_API || 'https://open.er-api.com/v6/latest/USD',
  MODE: env.MODE === 'live' ? 'live' : 'mock',
  TRUST_PROXY: env.TRUST_PROXY === '1',
  PUBLIC_GUARD: env.PUBLIC_GUARD !== '0',
  MOCK_SPEED: (() => { const v = parseFloat(env.MOCK_SPEED || '1'); return Number.isFinite(v) && v > 0 ? v : 1; })(),
  REQUIRE_LICENSE: env.REQUIRE_LICENSE === '1',
  LICENSE_FILE: env.LICENSE_FILE ? path.resolve(ROOT, env.LICENSE_FILE) : path.join(DATA_DIR, 'license.json'),
  LICENSE_PUBKEY_FILE: env.LICENSE_PUBKEY_FILE ? path.resolve(ROOT, env.LICENSE_PUBKEY_FILE) : path.join(DATA_DIR, 'master-public.pem'),
  LICENSE_PUBKEY_PEM: env.LICENSE_PUBKEY_PEM || '',
  MASTER_HEARTBEAT_URL: (env.MASTER_HEARTBEAT_URL || '').replace(/\/+$/, ''),
  normAdminPath,
};
