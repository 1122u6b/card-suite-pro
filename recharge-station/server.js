'use strict';
// 服务入口：前台 /api/v2/*、卡网供货 /api/v1/upstream/*、后台 /api/<ADMIN_PATH>/*、卡台回调 /webhook/zovo、动态皮肤 /skin.css
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cfg = require('./lib/config');
const { db, save, keySeparated } = require('./lib/store');
const core = require('./lib/core');
const zovo = require('./lib/zovo');
const channels = require('./lib/channels');
const sheerid = require('./lib/sheerid');
const costs = require('./lib/costs');
const upstream = require('./lib/upstream');
const vault = require('./lib/vault');
const licenseGuard = require('./lib/license-guard');
const { SKINS, getSkin, buildSkinCss } = require('./lib/skins-manifest');

const readJsonSync = (req) => req.__body;
async function vaultCall(fn, req) {
  req.__body = await readJson(req);
  try { return fn(req.__body); } catch (e) { if (e instanceof vault.VaultError) throw new core.Biz('vault', e.message); throw e; }
}

const PUBLIC = path.join(cfg.ROOT, 'public');
const ADMIN_PATH = cfg.ADMIN_PATH;
const ADMIN_API = '/api' + ADMIN_PATH;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function activeEdition() {
  const ed = db.settings.ui_edition || cfg.UI_EDITION;
  return Object.hasOwn(SKINS, ed) ? ed : 'emerald';
}
function activeTheme() {
  return (db.settings.ui_theme || cfg.UI_THEME) === 'dark' ? 'dark' : 'light';
}
function activeShopUrl() {
  return String(db.settings.shop_url || cfg.SHOP_URL || '').trim();
}

const ASSETS = new Map();
function loadAsset(name, transform) {
  let buf = fs.readFileSync(path.join(PUBLIC, name));
  if (transform) buf = Buffer.from(transform(buf.toString('utf8')), 'utf8');
  const fullHash = crypto.createHash('sha256').update(buf).digest('hex');
  return { buf, ver: fullHash.slice(0, 8), etag: '"' + fullHash.slice(0, 24) + '"', type: MIME[path.extname(name)] || 'application/octet-stream' };
}
for (const f of ['style.css', 'front.css', 'icons.js', 'app.js']) ASSETS.set('/' + f, loadAsset(f));
const ADMIN_JS = loadAsset('admin.js');
const verUrl = (p) => `${p}?v=${ASSETS.get(p).ver}`;
const indexAsset = loadAsset('index.html', (s) => s
  .replace('href="/style.css"', `href="${verUrl('/style.css')}"`)
  .replace('href="/front.css"', `href="${verUrl('/front.css')}"`)
  .replace('src="/icons.js"', `src="${verUrl('/icons.js')}"`)
  .replace('src="/app.js"', `src="${verUrl('/app.js')}"`));
ASSETS.set('/index.html', indexAsset);
const inlineMatch = indexAsset.buf.toString('utf8').match(/<script>([\s\S]*?)<\/script>/);
const inlineSha = inlineMatch ? `'sha256-${crypto.createHash('sha256').update(inlineMatch[1], 'utf8').digest('base64')}'` : '';
const CSP_INDEX = `default-src 'self'; script-src 'self'${inlineSha ? ' ' + inlineSha : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`;
const CSP_ADMIN = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const ADMIN_HTML = loadAsset('admin.html', (s) => s
  .replace('href="/style.css"', `href="${verUrl('/style.css')}"`)
  .replace('src="/icons.js"', `src="${verUrl('/icons.js')}"`)
  .replace('src="/admin.js"', `src="${ADMIN_PATH}/admin.js?v=${ADMIN_JS.ver}"`));

const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  ...(cfg.TRUST_PROXY ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
};

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SEC_HEADERS, ...headers });
  res.end(data);
}
function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new core.Biz('too_large', '请求内容过大', 413)); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!ct.startsWith('application/json')) throw new core.Biz('bad_content_type', '请求类型不受支持', 415);
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { throw new core.Biz('bad_json', '请求格式错误'); }
}
const normIp = (s) => String(s || '').trim().replace(/^::ffff:/i, '');
const isLoopback = (ip) => ip === '127.0.0.1' || ip === '::1';
function clientIp(req) {
  const peer = normIp(req.socket && req.socket.remoteAddress);
  if (cfg.TRUST_PROXY && isLoopback(peer)) {
    const xr = normIp(req.headers['x-real-ip']);
    if (xr) return xr;
    const parts = String(req.headers['x-forwarded-for'] || '').split(',').map(normIp).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return peer;
}

const MAX_MAP = 50000;
const buckets = new Map();
const protectedBuckets = new Map();
const bans = new Map();
const strikes = new Map();
function boundSet(map, k, v, max = MAX_MAP, isExpiryVal = false) {
  if (!map.has(k) && map.size >= max) {
    const now = Date.now();
    for (const [ek, ev] of map) {
      const expired = isExpiryVal ? ev <= now : (ev && ev.t && now - ev.t > 10 * 60e3);
      if (expired) map.delete(ek);
      if (map.size < max) break;
    }
    if (map.size >= max) map.delete(map.keys().next().value);
  }
  map.set(k, v);
}
function checkBan(ip, scope) {
  const exp = bans.get(scope + '|' + ip);
  if (exp && exp > Date.now()) throw new core.Biz('rate_limited', '错误次数过多，请稍后再试。', 429);
  if (exp) bans.delete(scope + '|' + ip);
}
function addStrike(ip, scope, count, threshold, windowMs, banMs) {
  const k = scope + '|' + ip;
  const t = Date.now();
  const s = strikes.get(k);
  const next = !s || t - s.t > windowMs ? { t, n: count } : { t: s.t, n: s.n + count };
  if (next.n >= threshold) { strikes.delete(k); boundSet(bans, k, t + banMs, MAX_MAP, true); }
  else boundSet(strikes, k, next, MAX_MAP);
}
function limitKey(k, n, windowMs = 60e3) {
  const t = Date.now();
  const b = buckets.get(k);
  if (!b || t - b.t > windowMs) { boundSet(buckets, k, { t, n: 1 }); return; }
  if (++b.n > n) throw new core.Biz('rate_limited', '操作太频繁了，请稍等一分钟再试。', 429);
}
function limitGlobal(k, n, windowMs = 60e3, msg = '当前请求人数较多，请稍等片刻再试。') {
  const t = Date.now();
  const b = protectedBuckets.get(k);
  if (!b || t - b.t > windowMs) { protectedBuckets.set(k, { t, n: 1, w: windowMs }); return; }
  if (++b.n > n) throw new core.Biz('rate_limited', msg, 429);
}
function limit(req, name, n) {
  const ip = clientIp(req);
  limitKey(name + '|' + ip, n);
  return ip;
}
setInterval(() => {
  const t = Date.now();
  for (const [k, b] of buckets) if (t - b.t > 60e3) buckets.delete(k);
  for (const [k, b] of protectedBuckets) if (t - b.t > (b.w || 60e3)) protectedBuckets.delete(k);
  for (const [k, exp] of bans) if (exp <= t) bans.delete(k);
  for (const [k, s] of strikes) if (t - s.t > 10 * 60e3) strikes.delete(k);
}, 60e3).unref();

const CLIENT_TOK_SECRET = crypto.randomBytes(32);
function safeEq(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
function verifySameOriginHeaders(req) {
  if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') {
    throw new core.Biz('forbidden', '非法跨站请求', 403);
  }
  const host = String(req.headers.host || '').toLowerCase();
  for (const h of [req.headers.origin, req.headers.referer]) {
    if (!h) continue;
    let parsedHost = '';
    try { parsedHost = new URL(h).host.toLowerCase(); } catch {}
    if (!parsedHost || (host && parsedHost !== host)) throw new core.Biz('forbidden', '非法来源请求', 403);
  }
}
function issueClientToken(req) {
  const ts = String(Math.floor(Date.now() / 1000));
  const ua = String(req.headers['user-agent'] || '').slice(0, 200);
  const sig = crypto.createHmac('sha256', CLIENT_TOK_SECRET).update(ts + '|' + ua).digest('base64url').slice(0, 24);
  return ts + '.' + sig;
}
function requireClientGuard(req) {
  verifySameOriginHeaders(req);
  if (!cfg.PUBLIC_GUARD) return;
  const raw = String(req.headers['x-client-token'] || '');
  const dot = raw.indexOf('.');
  if (dot <= 0) throw new core.Biz('forbidden_client', '页面安全校验已过期，请刷新网页后重试。', 403);
  const ts = Number(raw.slice(0, dot));
  const sig = raw.slice(dot + 1);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 7200) throw new core.Biz('forbidden_client', '页面停留时间过长，请刷新网页后重试。', 403);
  const ua = String(req.headers['user-agent'] || '').slice(0, 200);
  const expect = crypto.createHmac('sha256', CLIENT_TOK_SECRET).update(String(ts) + '|' + ua).digest('base64url').slice(0, 24);
  if (!safeEq(sig, expect)) throw new core.Biz('forbidden_client', '非法客户端请求，请刷新网页后重试。', 403);
}

// 商业授权强制校验
function enforceLicense(req) {
  const chk = licenseGuard.checkRequest(req, activeEdition());
  if (!chk.valid) {
    throw new core.Biz('license_invalid', chk.reason || '商业授权未激活或域名未绑定', 403);
  }
  return chk;
}

// 后台会话与敏感操作二次密码确认
const sessions = new Map();
const SESSION_TTL = 12 * 3600e3;
const SESSION_IDLE = 2 * 3600e3;
function requireAdmin(req) {
  if (req.method !== 'GET') verifySameOriginHeaders(req);
  const tok = req.headers['x-admin-token'] || '';
  const sess = sessions.get(tok);
  const now = Date.now();
  if (!sess || sess.exp < now || sess.idleExp < now) {
    if (sess) sessions.delete(tok);
    throw new core.Biz('unauthorized', '登录状态已过期，请重新登录。', 401);
  }
  sess.idleExp = now + SESSION_IDLE;
}
function requireSecondaryConfirm(req) {
  let pw = '';
  try {
    pw = decodeURIComponent(String(req.headers['x-confirm-password'] || ''));
  } catch {
    throw new core.Biz('bad_confirm_password', '确认密码编码格式不合法，请重新输入。', 400);
  }
  if (!pw || !safeEq(pw, cfg.ADMIN_PASSWORD)) {
    throw new core.Biz('confirm_password_required', '敏感操作需验证管理员密码，请重新输入确认密码。', 403);
  }
}
setInterval(() => {
  const t = Date.now();
  for (const [k, s] of sessions) if (!s || s.exp <= t || s.idleExp <= t) sessions.delete(k);
}, 5 * 60e3).unref();

// 前台接口
const pub = {
  'GET /api/v2/site': (req) => {
    const chk = licenseGuard.checkRequest(req, activeEdition());
    const skin = getSkin(activeEdition());
    return {
      site_name: cfg.SITE_NAME,
      shop_url: activeShopUrl(),
      edition: skin.key,
      edition_name: skin.name,
      nav_variant: skin.navVariant,
      default_theme: activeTheme(),
      license_valid: chk.valid,
      license_reason: chk.valid ? '' : chk.reason,
      plans: core.PLANS,
      client_token: issueClientToken(req),
    };
  },
  'GET /api/v2/redeem/maintenance': () => db.settings.maintenance,
  'POST /api/v2/redeem/preview': async (req) => {
    enforceLicense(req);
    const ip = limit(req, 'code', 35);
    checkBan(ip, 'cdk');
    const r = core.preview((await readJson(req)).redeem_code);
    if (r.error_code === 'invalid_redeem_code') addStrike(ip, 'cdk', 1, 50, 5 * 60e3, 10 * 60e3);
    return r;
  },
  'POST /api/v2/redeem/batch-lookup': async (req) => {
    enforceLicense(req);
    const ip = limit(req, 'batch', 15);
    checkBan(ip, 'cdk');
    const list = [...new Set(((await readJson(req)).redeem_codes || []).map(core.normCode).filter(Boolean))];
    if (!list.length) throw new core.Biz('empty', '请每行输入一个兑换码。');
    if (list.length > 100) throw new core.Biz('too_many', '一次最多查询 100 个兑换码。');
    let invalidCnt = 0;
    const items = list.map((code) => {
      const c = core.getCdk(code);
      if (!c) { invalidCnt++; return { redeem_code: code, status: 'invalid' }; }
      return core.cdkPublic(c);
    });
    if (invalidCnt) addStrike(ip, 'cdk', Math.min(invalidCnt, 10), 50, 5 * 60e3, 10 * 60e3);
    return { count: items.length, items };
  },
  'POST /api/v2/redeem/job-lookup': async (req) => {
    enforceLicense(req);
    const ip = limit(req, 'code', 35);
    checkBan(ip, 'cdk');
    try { return core.jobLookup((await readJson(req)).redeem_code); }
    catch (e) { if (e.code === 'invalid_redeem_code') addStrike(ip, 'cdk', 1, 50, 5 * 60e3, 10 * 60e3); throw e; }
  },
  'POST /api/v2/recharge/token-check': async (req) => {
    enforceLicense(req);
    limit(req, 'token', 30);
    const b = await readJson(req);
    const c = b.redeem_code ? core.getCdk(b.redeem_code) : null;
    if (!(c && c.status === 'unused')) {
      requireClientGuard(req);
      limitGlobal('unauth_preflight', 80, 60e3, '当前免费查号人数较多，请稍后再试。');
    }
    return await core.tokenCheck(b.chatgpt_token, b.redeem_code);
  },
  'POST /api/v2/promo/half-price': async (req) => {
    enforceLicense(req);
    limit(req, 'half', 20);
    requireClientGuard(req);
    limitGlobal('unauth_preflight', 80, 60e3, '当前免费查询人数较多，请稍后再试。');
    return await core.halfCheck((await readJson(req)).chatgpt_token);
  },
  'POST /api/v2/recharge/submit': async (req) => {
    enforceLicense(req);
    verifySameOriginHeaders(req);
    limit(req, 'submit', 20);
    return core.submit(await readJson(req));
  },
  'POST /api/v2/recharge/jobs/cancel': async (req) => {
    enforceLicense(req);
    verifySameOriginHeaders(req);
    limit(req, 'cancel', 15);
    const b = await readJson(req);
    return await core.cancelJob(b.job_id, b.lookup_token);
  },
};

const page = (arr, q) => {
  const size = Math.min(200, Math.max(1, parseInt(q.get('page_size') || '50', 10)));
  const p = Math.max(1, parseInt(q.get('page') || '1', 10));
  return { total: arr.length, page: p, page_size: size, list: arr.slice((p - 1) * size, p * size) };
};
const adminJob = (j) => ({
  ...core.jobPublic(j),
  stage: j.stage,
  message: j.message,
  email: j.email,
  redeem_code: j.redeem_code,
  mode: j.mode,
  upstream_id: j.upstream_id,
  detail: j.detail || '',
  channel: j.channel || 'zovo',
  channel_label: channels.NAMES[j.channel || 'zovo'],
  failed_over: j.failed_over ? channels.NAMES[j.failed_over] : '',
  srd_card_name: j.srd_card_id && db.sheerid_cards && db.sheerid_cards[j.srd_card_id] ? db.sheerid_cards[j.srd_card_id].name : '',
  logs: j.logs.slice(-40),
});

const admin = {
  'GET /api/admin/overview': async () => {
    const cdks = Object.values(db.cdks);
    const jobs = Object.values(db.jobs);
    const count = (arr, f) => arr.reduce((m, x) => ((m[x[f]] = (m[x[f]] || 0) + 1), m), {});
    let balance = null, balance_error = '';
    if (cfg.ZOVO_APP_SECRET) {
      try { balance = (await zovo.get('/balance')).data; } catch (e) { balance_error = e.message; }
    } else {
      balance_error = '未配置 ZOVO_APP_SECRET';
    }
    if (sheerid.configured()) { try { await sheerid.refreshQuotas(); } catch {} }
    return {
      site_name: cfg.SITE_NAME,
      mode: core.mode(),
      edition: activeEdition(),
      theme: activeTheme(),
      shop_url: activeShopUrl(),
      skins: Object.values(SKINS).map((s) => ({ key: s.key, name: s.name, badge: s.badge, desc: s.desc, navVariant: s.navVariant })),
      license: licenseGuard.statusSummary(activeEdition()),
      security: {
        key_separated: keySeparated(),
        public_guard: cfg.PUBLIC_GUARD,
        trust_proxy: cfg.TRUST_PROXY,
        webhook_configured: !!cfg.ZOVO_WEBHOOK_SECRET,
      },
      plans: core.PLANS,
      catalog: core.CATALOG,
      cdk: count(cdks, 'status'),
      job: count(jobs, 'status'),
      balance,
      balance_error,
      sheerid: sheerid.totalQuota(),
      settings: {
        maintenance: db.settings.maintenance,
        payment_country: db.settings.payment_country,
        routes: db.settings.routes,
        paused: db.settings.paused,
      },
      countries: core.COUNTRIES,
      webhook_configured: !!cfg.ZOVO_WEBHOOK_SECRET,
    };
  },
  'POST /api/admin/cdks/generate': async (req) => core.generateCdks(await readJson(req)),
  'GET /api/admin/cdks': (req, q) => {
    const st = q.get('status'), kw = core.normCode(q.get('q'));
    let arr = Object.values(db.cdks).map((c) => core.getCdk(c.code));
    if (st) arr = arr.filter((c) => c.status === st);
    if (kw) arr = arr.filter((c) => c.code.includes(kw) || (c.batch || '').includes(kw) || (c.note || '').toUpperCase().includes(kw));
    arr.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    return page(arr, q);
  },
  'POST /api/admin/cdks/disable': async (req) => core.disableCdk((await readJson(req)).redeem_code, true),
  'POST /api/admin/cdks/enable': async (req) => {
    const c = core.getCdk((await readJson(req)).redeem_code);
    if (!c || c.status !== 'disabled') throw new core.Biz('bad_state', '只有已停用的兑换码可以恢复');
    c.status = 'unused'; c.disabled_at = null; save();
    return c;
  },
  'POST /api/admin/cdks/delete': async (req) => {
    const c = core.getCdk((await readJson(req)).redeem_code);
    if (!c) throw new core.Biz('not_found', '兑换码不存在', 404);
    if (['locked', 'redeemed'].includes(c.status)) throw new core.Biz('bad_state', '处理中或已兑换的兑换码不能删除');
    delete db.cdks[c.code]; save();
    return { ok: true };
  },
  'GET /api/admin/jobs': (req, q) => {
    const st = q.get('status'), kw = (q.get('q') || '').trim().toLowerCase();
    let arr = Object.values(db.jobs);
    if (st) arr = arr.filter((j) => j.status === st);
    if (kw) arr = arr.filter((j) => j.id.toLowerCase().includes(kw) || j.redeem_code.toLowerCase().includes(kw) || (j.email || '').toLowerCase().includes(kw));
    arr.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    const r = page(arr, q);
    r.list = r.list.map(adminJob);
    return r;
  },
  'POST /api/admin/jobs/resolve': async (req) => { const b = await readJson(req); return core.resolve(b.job_id, b.result, b.note); },
  'POST /api/admin/jobs/cancel': async (req) => core.adminCancelJob((await readJson(req)).job_id),
  'PUT /api/admin/settings': async (req) => {
    const b = await readJson(req);
    if (b.mode !== undefined || b.ui_edition !== undefined) requireSecondaryConfirm(req);
    if (b.maintenance) db.settings.maintenance = { enabled: !!b.maintenance.enabled, message: String(b.maintenance.message || '').slice(0, 200), updated_at: new Date().toISOString() };
    if (core.COUNTRIES.includes(b.payment_country)) db.settings.payment_country = b.payment_country;
    if (b.mode === 'mock' || b.mode === 'live') db.settings.mode = b.mode;
    if (b.ui_edition && Object.hasOwn(SKINS, b.ui_edition)) {
      const lic = licenseGuard.statusSummary(b.ui_edition);
      if (lic.enforced && !lic.valid) throw new core.Biz('skin_not_allowed', lic.reason, 403);
      db.settings.ui_edition = b.ui_edition;
    }
    if (b.ui_theme === 'light' || b.ui_theme === 'dark') db.settings.ui_theme = b.ui_theme;
    if (b.shop_url !== undefined) db.settings.shop_url = String(b.shop_url || '').trim().slice(0, 200);
    if (b.routes) for (const [prod, opts] of Object.entries(channels.OPTIONS)) {
      const r = b.routes[prod]; if (!r) continue;
      const pick = (v) => (opts.includes(v) ? v : '');
      db.settings.routes[prod] = { primary: pick(r.primary) || opts[0] || 'zovo', backup: pick(r.backup) };
    }
    if (b.paused) for (const prod of Object.keys(channels.OPTIONS)) if (prod in b.paused) db.settings.paused[prod] = !!b.paused[prod];
    if (b.reenable_channel && db.settings.channel_off && Object.hasOwn(db.settings.channel_off, String(b.reenable_channel))) delete db.settings.channel_off[b.reenable_channel];
    save();
    return {
      maintenance: db.settings.maintenance,
      payment_country: db.settings.payment_country,
      mode: core.mode(),
      edition: activeEdition(),
      theme: activeTheme(),
      shop_url: activeShopUrl(),
    };
  },
  'GET /api/admin/events': () => db.events.slice(0, 100),
  'GET /api/admin/stats': () => core.stats(),
  'GET /api/admin/channels': async () => {
    if (sheerid.configured()) { try { await sheerid.refreshQuotas(); } catch {} }
    return {
      routes: db.settings.routes,
      paused: db.settings.paused,
      options: channels.OPTIONS,
      names: channels.NAMES,
      off: db.settings.channel_off || {},
      zovo: { configured: !!cfg.ZOVO_APP_SECRET },
      sheerid: sheerid.totalQuota(),
    };
  },
  'GET /api/admin/sheerid': async (req, q) => {
    if (q.get('refresh') === '1') await sheerid.refreshQuotas({ force: true });
    else await sheerid.refreshQuotas();
    return sheerid.adminView();
  },
  'PUT /api/admin/sheerid/base': async (req) => {
    requireSecondaryConfirm(req);
    const b = await readJson(req);
    try { return { api_base: sheerid.setApiBase(b.api_base) }; } catch (e) { throw new core.Biz('sheerid_base', e.message); }
  },
  'POST /api/admin/sheerid/cards': async (req) => {
    try {
      const r = await sheerid.addCard(await readJson(req));
      upstream.refreshAutoPrices().catch(() => {});
      upstream.refreshFunds().catch(() => {});
      return r;
    } catch (e) { throw new core.Biz('sheerid_card', e.message); }
  },
  'PUT /api/admin/sheerid/cards': async (req) => {
    try {
      const r = await sheerid.updateCard(await readJson(req));
      upstream.refreshAutoPrices().catch(() => {});
      upstream.refreshFunds().catch(() => {});
      return r;
    } catch (e) { throw new core.Biz('sheerid_card', e.message); }
  },
  'DELETE /api/admin/sheerid/cards': async (req) => {
    try {
      const r = sheerid.deleteCard((await readJson(req)).id);
      upstream.refreshAutoPrices().catch(() => {});
      upstream.refreshFunds().catch(() => {});
      return r;
    } catch (e) { throw new core.Biz('sheerid_card', e.message); }
  },
  'GET /api/admin/sheerid/ledger': async (req, q) => {
    try { return await sheerid.cardLedger(q.get('id'), q.get('page')); }
    catch (e) { throw new core.Biz('sheerid_ledger', e.message, 502); }
  },
  'GET /api/admin/costs': async (req, q) => costs.view({ catalog: core.CATALOG, country: core.country(), refresh: q.get('refresh') === '1' }),
  'PUT /api/admin/costs': async (req) => {
    try { costs.setConfig(await readJson(req), core.CATALOG.map((p) => p.key)); return { ok: true }; } catch (e) { throw new core.Biz('bad_cost_config', e.message); }
  },
  'GET /api/admin/upstream': async () => {
    try { await upstream.refreshAutoPrices(); } catch {}
    try { await upstream.refreshFunds(); } catch {}
    return upstream.adminView();
  },
  'PUT /api/admin/upstream/credentials': async (req) => {
    requireSecondaryConfirm(req);
    upstream.setCredentials(await readJson(req));
    return upstream.adminView();
  },
  'POST /api/admin/vault/save': async (req) => vaultCall(() => ({ id: upstream.vaultSave(readJsonSync(req)) }), req),
  'POST /api/admin/vault/import': async (req) => vaultCall((b) => vault.importKeys(String(b.id), b), req),
  'POST /api/admin/vault/void': async (req) => {
    requireSecondaryConfirm(req);
    return vaultCall((b) => vault.voidBatch(String(b.id), String(b.batch || '')), req);
  },
  'PUT /api/admin/upstream/mode': async (req) => { upstream.setMode((await readJson(req)).mode); return upstream.adminView(); },
  'PUT /api/admin/upstream': async (req) => { upstream.setSkus((await readJson(req)).skus); try { await upstream.refreshAutoPrices(); } catch {} return upstream.adminView(); },
  'POST /api/admin/upstream/resend': async (req) => upstream.resend((await readJson(req)).id),
  'POST /api/admin/upstream/void': async (req) => {
    requireSecondaryConfirm(req);
    return upstream.voidCodes((await readJson(req)).id);
  },
  'POST /api/admin/license/sync': async () => {
    licenseGuard.reload();
    await licenseGuard.pingMaster();
    return licenseGuard.statusSummary(activeEdition());
  },
};

const ZOVO_ALLOW = [
  ['GET', /^\/(products|balance|balance-logs|vip|cards|cards\/all-transactions|recharge\/address)$/],
  ['GET', /^\/gpt-direct\/(plans|cdks|cdk-orders|cdk-orders\/\d+|card-rules|card-products|account-orders)$/],
  ['GET', /^\/cards\/\d+(\/(transactions|recharges|fund-flows|openai-payments))?$/],
  ['POST', /^\/cards\/(open|batch-open|recharge|refund|freeze|limits)$/],
  ['POST', /^\/recharge\/submit-tx$/],
  ['PUT', /^\/cards\/\d+\/remark$/],
  ['DELETE', /^\/cards\/\d+$/],
];
async function zovoProxy(req, url, mappedPath) {
  const p = mappedPath.slice('/api/admin/zovo'.length);
  if (!ZOVO_ALLOW.some(([m, re]) => m === req.method && re.test(p))) throw new core.Biz('not_allowed', '不支持的卡台接口', 404);
  const body = req.method === 'GET' || req.method === 'DELETE' ? undefined : await readJson(req);
  try {
    const r = await zovo.request(req.method, p, {
      body,
      query: Object.fromEntries(url.searchParams),
      idempotencyKey: req.method === 'GET' ? undefined : String(req.headers['x-idempotency-key'] || '').replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 80) || undefined,
    });
    return { ok: true, pending: r.pending, msg: r.msg, data: r.data };
  } catch (e) {
    if (e instanceof zovo.ZovoError) throw new core.Biz(e.errorCode || 'zovo_error', e.message + (e.status === 403 && !e.errorCode ? '（请到卡台「开发者」页把本服务器的出口 IP 加入白名单）' : ''), e.status >= 400 && e.status < 600 ? e.status === 401 ? 502 : e.status : 502);
    throw e;
  }
}

const zovoSeen = new Map();
function sendAsset(req, res, asset, extraHeaders = {}, verParam = '') {
  if (asset.etag && req.headers['if-none-match'] === asset.etag) {
    res.writeHead(304, { ETag: asset.etag, ...SEC_HEADERS, ...extraHeaders });
    return res.end();
  }
  const cacheHdr = verParam && verParam === asset.ver ? 'public, max-age=31536000, immutable' : 'no-cache';
  send(res, 200, asset.buf, { 'Content-Type': asset.type, 'Cache-Control': cacheHdr, ETag: asset.etag, ...extraHeaders });
}

async function handle(req, res) {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { throw new core.Biz('bad_url', '请求地址不合法', 400); }
  const p = url.pathname;
  const key = req.method + ' ' + p;

  if (p === '/health' && req.method === 'GET') {
    const lic = licenseGuard.statusSummary(activeEdition());
    return send(res, 200, { ok: true, mode: core.mode(), edition: activeEdition(), license_valid: lic.valid });
  }

  if (p === '/skin.css' && req.method === 'GET') {
    const css = buildSkinCss(activeEdition());
    return send(res, 200, css, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' });
  }

  if (p.startsWith('/api/v1/upstream/')) {
    const lic = licenseGuard.checkInstalledLicense(activeEdition());
    if (!lic.valid) return send(res, 403, { ok: false, error_code: 'license_invalid', error_message: lic.reason });
    const raw = await readBody(req);
    const r = await upstream.handle(req.method, p, url.searchParams, req.headers, raw, clientIp(req));
    return send(res, r.status, r.body);
  }

  if (Object.hasOwn(pub, key)) return send(res, 200, await pub[key](req, url.searchParams));

  const m = p.match(/^\/api\/v2\/recharge\/jobs\/([A-Za-z0-9]+)(\/logs)?$/);
  if (m && req.method === 'GET') {
    enforceLicense(req);
    limit(req, 'job_poll', 120);
    const job = core.getJob(m[1], url.searchParams.get('lookup_token'));
    if (!m[2]) return send(res, 200, core.jobPublic(job));
    return send(res, 200, { items: [] });
  }

  if (req.method === 'POST' && p === ADMIN_API + '/login') {
    verifySameOriginHeaders(req);
    const ip = limit(req, 'login', 8);
    checkBan(ip, 'login');
    const b = await readJson(req);
    if (!cfg.ADMIN_PASSWORD || cfg.ADMIN_PASSWORD.startsWith('change_me')) throw new core.Biz('no_password', '尚未设置安全的管理员密码：请先修改 .env 中的 ADMIN_PASSWORD。', 403);
    if (!safeEq(b.password || '', cfg.ADMIN_PASSWORD)) {
      addStrike(ip, 'login', 1, 5, 10 * 60e3, 30 * 60e3);
      limitGlobal('login_fail_global', 25, 5 * 60e3, '登录尝试过于频繁，请 5 分钟后再试。');
      throw new core.Biz('bad_password', '密码不正确', 401);
    }
    strikes.delete('login|' + ip);
    const tok = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    boundSet(sessions, tok, { exp: now + SESSION_TTL, idleExp: now + SESSION_IDLE }, 50);
    return send(res, 200, { token: tok });
  }
  if (req.method === 'POST' && p === ADMIN_API + '/logout') {
    verifySameOriginHeaders(req);
    const tok = req.headers['x-admin-token'] || '';
    if (tok) sessions.delete(tok);
    return send(res, 200, { ok: true });
  }
  if (p.startsWith(ADMIN_API + '/')) {
    requireAdmin(req);
    const mapped = '/api/admin' + p.slice(ADMIN_API.length);
    if (mapped.startsWith('/api/admin/zovo/')) return send(res, 200, await zovoProxy(req, url, mapped));
    const routeKey = req.method + ' ' + mapped;
    const fn = Object.hasOwn(admin, routeKey) ? admin[routeKey] : null;
    if (fn) return send(res, 200, await fn(req, url.searchParams));
  }

  if (key === 'POST /webhook/zovo') {
    limit(req, 'webhook', 120);
    const raw = await readBody(req, 1024 * 1024);
    if (!cfg.ZOVO_WEBHOOK_SECRET) return send(res, 503, { error: 'webhook secret not configured' });
    const expect = crypto.createHmac('sha256', cfg.ZOVO_WEBHOOK_SECRET).update(raw).digest('hex');
    if (!safeEq(expect, req.headers['x-signature'] || '')) return send(res, 401, { error: 'bad signature' });
    const now = Date.now();
    for (const [k, exp] of zovoSeen) if (exp <= now) zovoSeen.delete(k);
    if (!zovoSeen.has(expect)) {
      boundSet(zovoSeen, expect, now + 15 * 60e3, 10000, true);
      try { core.onWebhook(JSON.parse(raw.toString('utf8'))); } catch (e) { console.error('webhook', e.message); }
    }
    return send(res, 200, { ok: true });
  }

  if (p.startsWith('/api/') || (req.method !== 'GET' && req.method !== 'HEAD')) return send(res, 404, { code: 'not_found', message: '接口不存在' });

  const vParam = url.searchParams.get('v') || '';
  if (p === '/robots.txt') return send(res, 200, 'User-agent: *\nDisallow: /\n', { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400' });
  if (p === '/favicon.ico') { res.writeHead(204, { ...SEC_HEADERS, 'Cache-Control': 'public, max-age=86400' }); return res.end(); }
  if (p === '/' || p === '/index.html' || p === '/2fa' || p === '/2fa/') return sendAsset(req, res, ASSETS.get('/index.html'), { 'Content-Security-Policy': CSP_INDEX });
  if (p === ADMIN_PATH || p === ADMIN_PATH + '/') return send(res, 200, ADMIN_HTML.buf, { 'Content-Type': ADMIN_HTML.type, 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP_ADMIN, 'Referrer-Policy': 'no-referrer' });
  if (p === ADMIN_PATH + '/admin.js' || (ADMIN_PATH === '/admin' && p === '/admin.js')) return sendAsset(req, res, ADMIN_JS, {}, vParam);
  const pubAsset = ASSETS.get(p);
  if (pubAsset) return sendAsset(req, res, pubAsset, {}, vParam);
  return send(res, 404, 'Not Found', { 'Content-Type': 'text/plain; charset=utf-8' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (e instanceof core.Biz) return send(res, e.status, { code: e.code, message: e.message });
    console.error(new Date().toISOString(), req.method, req.url, e);
    send(res, 500, { code: 'internal_error', message: '服务暂时不可用，请稍后重试。' });
  });
});
server.headersTimeout = 70000;
server.requestTimeout = 75000;
server.keepAliveTimeout = 65000;

if (require.main === module) {
  server.listen(cfg.PORT, cfg.HOST, () => {
    console.log(`「${cfg.SITE_NAME}」已启动： http://localhost:${cfg.PORT}   后台： http://localhost:${cfg.PORT}${ADMIN_PATH}   模式：${core.mode()}`);
    core.kick();
  });
  const autoPrice = () => upstream.refreshAutoPrices().catch((e) => console.error('auto price', e.message));
  setTimeout(autoPrice, 15e3).unref();
  setInterval(autoPrice, 10 * 60e3).unref();
  const funds = () => upstream.refreshFunds().catch((e) => console.error('funds', e.message));
  setTimeout(funds, 20e3).unref();
  setInterval(funds, 2 * 60e3).unref();
  setInterval(() => upstream.retryDue().catch((e) => console.error('upstream retry', e.message)), 5000).unref();
  const hb = () => licenseGuard.pingMaster().catch(() => {});
  setTimeout(hb, 5000).unref();
  setInterval(hb, 15 * 60e3).unref();
}
module.exports = server;
