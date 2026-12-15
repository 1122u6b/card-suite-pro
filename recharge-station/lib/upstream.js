'use strict';
// Dujiao-Next 官方供货上游协议（HMAC-SHA256 + 防 SSRF 回调白名单 + 自动成本供货价）
const crypto = require('crypto');
const net = require('net');
const dns = require('dns').promises;
const cfg = require('./config');
const { db, save, encrypt, decrypt } = require('./store');
const core = require('./core');
const vault = require('./vault');

const PROTOCOL = '1.0';
const SKEW = 60;
const RETRY = [10, 30, 60, 300, 900];
let firstDelayMs = 3000;
const STOCK = 9999;
const LOW = 20;
const CATS = { gpt: [1, 'chatgpt', 'ChatGPT'], claude: [2, 'claude', 'Claude'], grok: [3, 'grok', 'Grok'], codex: [4, 'codex', 'Codex'], gemini: [5, 'gemini', 'Gemini'], other: [9, 'other', '其他'] };

if (!db.up_orders) db.up_orders = {};
if (!db.up_seq) db.up_seq = 50000;
if (!db.settings.upstream) db.settings.upstream = { ids: {}, skus: {} };
const S = () => db.settings.upstream;
let lastSkew = null;

function apiKey() { return String(S().api_key || cfg.UPSTREAM_API_KEY || '').trim(); }
function apiSecret() { return String(S().api_secret ? decrypt(S().api_secret) : cfg.UPSTREAM_API_SECRET || '').trim(); }
function allowIps() { return Array.isArray(S().allow_ips) && S().allow_ips.length ? S().allow_ips : cfg.UPSTREAM_ALLOW_IPS; }
function allowHosts() { return Array.isArray(S().allow_hosts) && S().allow_hosts.length ? S().allow_hosts : cfg.ALLOWED_CALLBACK_HOSTS; }
const configured = () => !!(apiKey() && apiSecret());

const md5 = (buf) => crypto.createHash('md5').update(buf || Buffer.alloc(0)).digest('hex');
function sign(secret, method, path, ts, body) {
  return crypto.createHmac('sha256', secret).update(`${method}\n${path}\n${ts}\n${md5(body)}`).digest('hex');
}
const safeEq = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
const fail = (status, code, message) => ({ status, body: { ok: false, error_code: code, error_message: message } });
const nowIso = () => new Date().toISOString();
const money = (n) => (Math.round(Number(n || 0) * 100) / 100).toFixed(2);

function idsOf(plan) {
  const s = S();
  if (!Object.hasOwn(s.ids, plan)) { s.ids[plan] = 101 + Object.keys(s.ids).length; save(); }
  const n = s.ids[plan];
  return { product_id: n, sku_id: n * 10 + 1 };
}
function skuConf(plan) { return Object.hasOwn(S().skus, plan) ? S().skus[plan] : {}; }
const autoOn = (plan) => skuConf(plan).auto !== false;
function priceOf(plan) {
  const ap = S().auto_prices || {};
  const a = Object.hasOwn(ap, plan) ? ap[plan] : null;
  if (autoOn(plan) && a && a.cny > 0) return a.cny;
  return Number(skuConf(plan).price) || 0;
}
const isActive = (plan) => !!skuConf(plan).on && !core.isPaused(plan) && priceOf(plan) > 0;
function listed() {
  const plans = core.CATALOG.filter((p) => Object.hasOwn(S().ids, p.key)).map((p) => ({ kind: 'plan', key: p.key, label: p.label, product: p.product }));
  const vaults = vault.items().filter((it) => Object.hasOwn(S().ids, 'vault:' + it.id)).map((it) => ({ kind: 'vault', key: 'vault:' + it.id, vid: it.id, label: it.name, product: it.category }));
  return plans.concat(vaults);
}

let fundsCache = { at: 0, data: null };
async function defaultFunds() {
  const out = { zovo: null, sheerid: null, sheerid_frozen: null, at: nowIso() };
  const zovo = require('./zovo');
  const sheerid = require('./sheerid');
  await Promise.all([
    (async () => { if (cfg.ZOVO_APP_SECRET) out.zovo = +((await zovo.get('/balance')).data || {}).spendable_balance; })().catch(() => {}),
    (async () => { if (sheerid.configured()) { const q = await sheerid.refreshQuotas(); out.sheerid = q.available; out.sheerid_frozen = q.frozen; } })().catch(() => {}),
  ]);
  return out;
}
let fundsFn = defaultFunds;
async function refreshFunds() { fundsCache = { at: Date.now(), data: await fundsFn() }; S().funds = fundsCache.data; save(); return fundsCache.data; }

function capacityOf(plan) {
  const f = S().funds;
  if (core.productOf(plan) === 'gemini') {
    if (core.mode() === 'live' && !core.routeFor(plan).length) return 0;
    return f && f.sheerid != null ? Math.max(0, Math.floor(f.sheerid)) : null;
  }
  const ap = (S().auto_prices || {})[plan];
  if (!f || !ap || !ap.channel_usd) return null;
  let total = 0, known = false;
  for (const ch of core.routeFor(plan)) {
    const cost = ap.channel_usd[ch];
    if (!(cost > 0)) continue;
    if (ch === 'zovo' && f.zovo != null) {
      total += Math.max(0, Math.floor(f.zovo / cost));
      known = true;
    }
  }
  return known ? total : null;
}

function stockOf(p) {
  if (p.kind === 'vault') return vault.remaining(vault.get(p.vid));
  const cap = capacityOf(p.key);
  return cap == null || cap >= LOW ? STOCK : cap;
}

const vaultActive = (it) => !!it.on && vault.priceOf(it) > 0;

function itemOf(p) {
  const { product_id, sku_id } = idsOf(p.key);
  if (p.kind === 'vault') {
    const it = vault.get(p.vid), active = vaultActive(it), price = money(vault.priceOf(it)), stock = vault.remaining(it);
    return {
      id: product_id, slug: 'vault-' + it.id, title: { 'zh-CN': it.name }, description: { 'zh-CN': it.desc || '' }, content: { 'zh-CN': '' },
      images: [], tags: [], price_amount: price, original_price: price, currency: 'CNY',
      fulfillment_type: 'auto', manual_form_schema: null, is_active: active, category_id: (CATS[it.category] || CATS.other)[0],
      skus: [{ id: sku_id, sku_code: 'VAULT-' + it.id, spec_values: { 'zh-CN': it.name }, price_amount: price, stock_status: active && stock > 0 ? 'in_stock' : 'out_of_stock', stock_quantity: active ? stock : 0, is_active: active }],
      updated_at: it.updated_at || nowIso(),
    };
  }
  const c = skuConf(p.key), active = isActive(p.key);
  const price = money(priceOf(p.key));
  const stock = active ? stockOf(p) : 0;
  return {
    id: product_id, slug: p.key.replace(/_/g, '-'), title: { 'zh-CN': p.label }, description: { 'zh-CN': c.desc || '' }, content: { 'zh-CN': '' },
    images: [], tags: [], price_amount: price, original_price: c.original ? money(c.original) : price, currency: 'CNY',
    fulfillment_type: 'auto', manual_form_schema: null, is_active: active, category_id: (CATS[p.product] || CATS.other)[0],
    skus: [{ id: sku_id, sku_code: p.key.toUpperCase(), spec_values: { 'zh-CN': p.label }, price_amount: price, stock_status: stock > 0 ? 'in_stock' : 'out_of_stock', stock_quantity: stock, is_active: active }],
    updated_at: [c.updated_at, ((S().auto_prices || {})[p.key] || {}).changed_at].filter(Boolean).sort().pop() || nowIso(),
  };
}

const GROUPS = {
  gpt: { id: 9001, title: 'ChatGPT', slug: 'chatgpt-plans', cat: 'gpt' },
  codex: { id: 9002, title: 'Codex 点数', slug: 'codex-credits', cat: 'codex' },
  claude: { id: 9003, title: 'Claude', slug: 'claude-plans', cat: 'claude' },
  grok: { id: 9004, title: 'Grok', slug: 'grok-plans', cat: 'grok' },
  gemini: { id: 9005, title: 'Gemini', slug: 'gemini-plans', cat: 'gemini' },
};
const MODES = ['single', 'both', 'grouped'];
const pushMode = () => (MODES.includes(S().mode) ? S().mode : 'grouped');
const groupOf = (p) => (p.kind !== 'plan' ? null : /^credit\d+$/.test(p.key) ? 'codex' : GROUPS[p.product] ? p.product : null);
function gskuOf(plan) {
  const s = S();
  if (!s.gsku) s.gsku = {};
  if (!Object.hasOwn(s.gsku, plan)) { s.gsku[plan] = 900001 + Object.keys(s.gsku).length; save(); }
  return s.gsku[plan];
}
const specName = (p) => (groupOf(p) === 'codex' ? p.label.replace(/^Codex 点数\s*/, '') + ' 点' : p.label.replace(/^(ChatGPT|Claude|Grok|Gemini)\s*/, '') || p.label);
function groupItem(g) {
  const G = GROUPS[g];
  const plans = listed().filter((p) => groupOf(p) === g);
  if (!plans.length) return null;
  const skus = plans.map((p) => {
    const active = isActive(p.key), stock = active ? stockOf(p) : 0;
    return { id: gskuOf(p.key), sku_code: p.key.toUpperCase(), spec_values: { 'zh-CN': specName(p) }, price_amount: money(priceOf(p.key)), stock_status: stock > 0 ? 'in_stock' : 'out_of_stock', stock_quantity: stock, is_active: active };
  });
  const on = skus.filter((x) => x.is_active);
  const price = on.length ? on.map((x) => +x.price_amount).reduce((a, b) => Math.min(a, b)) : 0;
  const stamps = plans.flatMap((p) => [skuConf(p.key).updated_at, ((S().auto_prices || {})[p.key] || {}).changed_at]).filter(Boolean).sort();
  return {
    id: G.id, slug: G.slug, title: { 'zh-CN': G.title }, description: { 'zh-CN': (S().group_desc || {})[g] || '' }, content: { 'zh-CN': '' },
    images: [], tags: [], price_amount: money(price), original_price: money(price), currency: 'CNY',
    fulfillment_type: 'auto', manual_form_schema: null, is_active: on.length > 0, category_id: CATS[G.cat][0],
    skus, updated_at: stamps.pop() || nowIso(),
  };
}
function catalogItems() {
  const mode = pushMode();
  const all = listed();
  const singles = all.filter((p) => p.kind === 'vault' || mode !== 'grouped').map(itemOf);
  const groups = mode === 'single' ? [] : Object.keys(GROUPS).map(groupItem).filter(Boolean);
  return groups.concat(singles);
}
const planBySku = (skuId) => {
  const n = Number(skuId);
  const all = listed();
  return all.find((p) => idsOf(p.key).sku_id === n) || all.find((p) => p.kind === 'plan' && (S().gsku || {})[p.key] === n);
};

const codesOf = (o) => (o.codes_enc ? JSON.parse(decrypt(o.codes_enc)) : o.codes);
function fulfillment(o) {
  if (o.status !== 'delivered') return null;
  return { type: 'auto', status: 'delivered', payload: codesOf(o).join('\n'), delivery_data: null, delivered_at: o.delivered_at };
}
function orderView(o) {
  return {
    ok: true, order_id: o.id, order_no: o.order_no, status: o.status, amount: o.amount, refunded_amount: '0.00', currency: 'CNY', refund_records: [],
    ...(o.status === 'delivered' ? { fulfillment: fulfillment(o) } : {}),
  };
}
function olog(o, msg) {
  const line = `${msg}（卡网单号 ${o.downstream_order_no}${o.trace_id ? `，trace ${o.trace_id}` : ''}）`;
  o.logs.push({ ts: nowIso(), msg: line });
  if (o.logs.length > 50) o.logs.splice(0, o.logs.length - 50);
}
const dnIndex = new Map();
for (const o of Object.values(db.up_orders)) if (o && o.downstream_order_no) dnIndex.set(o.downstream_order_no, o.id);
function byDownstream(dn) {
  const id = dnIndex.get(dn);
  if (id !== undefined && db.up_orders[id]) return db.up_orders[id];
  const found = Object.values(db.up_orders).find((o) => o.downstream_order_no === dn);
  if (found) dnIndex.set(dn, found.id);
  return found;
}

function isPrivateIpv4Words(a, b) {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  return false;
}
function isPrivateIpv4(ip) {
  const parts = String(ip || '').split('.').map(Number);
  if (parts.length !== 4 || parts.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return true;
  return isPrivateIpv4Words(parts[0], parts[1]);
}
function parseCanonicalIpv6(raw) {
  let s = String(raw || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!s || s.includes('%') || net.isIP(s) !== 6) return null;
  const lastColon = s.lastIndexOf(':');
  if (lastColon !== -1 && s.slice(lastColon + 1).includes('.')) {
    const p = s.slice(lastColon + 1).split('.').map(Number);
    if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null;
    const hi = ((p[0] << 8) | p[1]).toString(16);
    const lo = ((p[2] << 8) | p[3]).toString(16);
    s = `${s.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - left.length - right.length : 0;
  if ((halves.length === 1 && left.length !== 8) || (halves.length === 2 && fill < 1)) return null;
  const words = [...left, ...Array(fill).fill('0'), ...right].map((w) => parseInt(w, 16));
  if (words.length !== 8 || words.some((w) => !Number.isInteger(w) || w < 0 || w > 0xffff)) return null;
  return words;
}
function isPrivateHost(rawHost) {
  const h = String(rawHost || '').trim().replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (!h || h.includes('%') || h === 'localhost' || h === 'metadata' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(h)) return true;
  const v = net.isIP(h);
  if (v === 4) return isPrivateIpv4(h);
  if (v === 6) {
    const w = parseCanonicalIpv6(h);
    if (!w) return true;
    const zero6 = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0;
    if (zero6 && w[6] === 0 && (w[7] === 0 || w[7] === 1)) return true;
    // ::ffff:0:0/96 IPv4-mapped IPv6 (both dotted ::ffff:127.0.0.1 and hex ::ffff:7f00:1) & ::/96 IPv4-compatible
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && (w[5] === 0xffff || w[5] === 0)) {
      return isPrivateIpv4Words((w[6] >> 8) & 0xff, w[6] & 0xff);
    }
    // 64:ff9b::/96 NAT64
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
      return isPrivateIpv4Words((w[6] >> 8) & 0xff, w[6] & 0xff);
    }
    // 2002::/16 6to4
    if (w[0] === 0x2002) {
      return isPrivateIpv4Words((w[1] >> 8) & 0xff, w[1] & 0xff);
    }
    if ((w[0] & 0xfe00) === 0xfc00 || (w[0] & 0xffc0) === 0xfe80 || (w[0] & 0xff00) === 0xff00) return true;
    if (w[0] === 0x2001 && (w[1] === 0x0db8 || w[1] === 0x0000)) return true;
    return false;
  }
  return false;
}
function okCallbackUrl(u) {
  try {
    const x = new URL(u);
    if (x.username || x.password) return false;
    const host = x.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const allowed = allowHosts();
    if (allowed.length) {
      if (x.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(host) && allowed.includes(host)) return true;
      if (x.protocol !== 'https:' || !allowed.includes(host)) return false;
      if (net.isIP(host)) return !isPrivateHost(host);
      return !isPrivateHost(host);
    }
    if (x.protocol === 'https:') return !isPrivateHost(host);
    return x.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(host);
  } catch { return false; }
}
async function assertSafeCallbackUrlAsync(u) {
  if (!okCallbackUrl(u)) return false;
  try {
    const x = new URL(u);
    const host = x.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (x.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(host)) return true;
    if (net.isIP(host)) return !isPrivateHost(host);
    const addrs = await dns.lookup(host, { all: true, verbatim: true });
    if (!Array.isArray(addrs) || !addrs.length) return false;
    for (const entry of addrs) {
      if (isPrivateHost(entry.address)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function createOrder(b) {
  const dn = String(b.downstream_order_no || '').trim().slice(0, 100);
  if (!dn) return fail(400, 'bad_request', 'downstream_order_no is required');
  const old = byDownstream(dn);
  if (old) { olog(old, '重复下单请求，返回原订单'); save(); return { status: 200, body: { ok: true, order_id: old.id, order_no: old.order_no, status: old.status === 'delivered' ? 'paid' : old.status, amount: old.amount, currency: 'CNY' } }; }
  const qty = Number(b.quantity ?? 1);
  if (!Number.isInteger(qty) || qty < 1 || qty > 100) return fail(400, 'bad_request', 'quantity must be 1-100');
  if (!b.callback_url || !(await assertSafeCallbackUrlAsync(b.callback_url))) return fail(400, 'bad_request', 'callback_url must be https, match allowed host, and resolve to public IP');
  const p = planBySku(b.sku_id);
  if (p && p.kind === 'vault') return createVaultOrder(b, p, dn, qty);
  if (!p || !isActive(p.key)) return fail(400, 'sku_unavailable', 'sku is unavailable');
  const id = ++db.up_seq;
  const order_no = 'NP-UP-' + id;
  let codes;
  try { ({ codes } = core.generateCdks({ plan: p.key, count: qty, note: `卡网 ${order_no}` })); } catch (e) {
    db.up_seq--;
    return e instanceof core.Biz ? fail(400, 'sku_unavailable', e.message) : fail(500, 'internal_error', 'internal error');
  }
  for (const c of codes) db.cdks[c].up_order = id;
  const t = nowIso();
  const nextAt = new Date(Date.now() + firstDelayMs + 5000).toISOString();
  const o = {
    id, order_no, downstream_order_no: dn, trace_id: String(b.trace_id || '').slice(0, 100), sku_id: Number(b.sku_id), plan: p.key, quantity: qty,
    amount: money(priceOf(p.key) * qty), status: 'delivered', codes, callback_url: String(b.callback_url),
    cb: { status: 'pending', tries: 0, next_at: nextAt, last_error: '', done_at: null }, created_at: t, delivered_at: t, logs: [],
  };
  db.up_orders[id] = o;
  dnIndex.set(dn, id);
  olog(o, `收到采购单：${p.label} × ${qty}，已开 ${qty} 个兑换码`);
  save();
  setTimeout(() => sendCallback(o).catch(() => {}), firstDelayMs).unref();
  return { status: 200, body: { ok: true, order_id: id, order_no, status: 'paid', amount: o.amount, currency: 'CNY' } };
}

function createVaultOrder(b, p, dn, qty) {
  const it = vault.get(p.vid);
  if (!vaultActive(it)) return fail(400, 'sku_unavailable', 'sku is unavailable');
  const id = ++db.up_seq;
  const order_no = 'NP-UP-' + id;
  const got = vault.take(it.id, qty, id);
  if (!got) { db.up_seq--; return fail(409, 'insufficient_stock', 'insufficient stock'); }
  const t = nowIso();
  const nextAt = new Date(Date.now() + firstDelayMs + 5000).toISOString();
  const o = {
    id, order_no, downstream_order_no: dn, trace_id: String(b.trace_id || '').slice(0, 100), sku_id: Number(b.sku_id), plan: p.key, vault_id: it.id, quantity: qty,
    amount: money(got.amount), status: 'delivered', codes: [], codes_enc: encrypt(JSON.stringify(got.keys)), callback_url: String(b.callback_url),
    cb: { status: 'pending', tries: 0, next_at: nextAt, last_error: '', done_at: null }, created_at: t, delivered_at: t, logs: [],
  };
  db.up_orders[id] = o;
  dnIndex.set(dn, id);
  olog(o, `收到采购单：仓库商品「${it.name}」× ${qty}，已从仓库取出 ${qty} 张卡密，剩 ${vault.remaining(it)} 张`);
  save();
  setTimeout(() => sendCallback(o).catch(() => {}), firstDelayMs).unref();
  return { status: 200, body: { ok: true, order_id: id, order_no, status: 'paid', amount: o.amount, currency: 'CNY' } };
}

async function sendCallback(o, { manual = false } = {}) {
  if (!configured() || !o.callback_url || !(await assertSafeCallbackUrlAsync(o.callback_url))) return false;
  if (!manual && o.cb.status === 'ok') return true;
  if (o.cb.sending) return false;
  o.cb.sending = true;
  const body = Buffer.from(JSON.stringify({
    event: o.status === 'canceled' ? 'order.canceled' : 'order.delivered',
    order_id: o.id, order_no: o.order_no, downstream_order_no: o.downstream_order_no, status: o.status,
    fulfillment: fulfillment(o), timestamp: Math.floor(Date.now() / 1000),
  }));
  const urlPath = new URL(o.callback_url).pathname;
  const CANONICAL_CB = '/api/v1/upstream/callback';
  const k = apiKey(), sec = apiSecret();
  const postSigned = async (signPath) => {
    const ts = String(Math.floor(Date.now() / 1000));
    const res = await fetch(o.callback_url, {
      method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', 'Dujiao-Next-Api-Key': k, 'Dujiao-Next-Timestamp': ts, 'Dujiao-Next-Signature': sign(sec, 'POST', signPath, ts, body) },
    });
    const j = await res.json().catch(() => null);
    return { res, j };
  };
  let err = '';
  try {
    let { res, j } = await postSigned(S().canon_cb && urlPath !== CANONICAL_CB ? CANONICAL_CB : urlPath);
    if (res.ok && j && j.ok === false && j.message === 'signature verification failed' && urlPath !== CANONICAL_CB) {
      ({ res, j } = await postSigned(CANONICAL_CB));
      if (res.ok && j && j.ok === true) S().canon_cb = true;
    }
    if (!(res.ok && j && j.ok === true)) err = `HTTP ${res.status} ${j ? j.error_code || j.message || '' : ''}`.trim();
  } catch (e) { err = e.message; }
  o.cb.sending = false;
  o.cb.tries += 1;
  if (!err) {
    o.cb = { ...o.cb, status: 'ok', last_error: '', next_at: null, done_at: nowIso() };
    olog(o, `回调已送达卡网（第 ${o.cb.tries} 次）${manual ? '（手动重发）' : ''}`);
  } else {
    const age = Date.now() - Date.parse(o.created_at);
    const wait = RETRY[o.cb.tries - 1] ?? 3600;
    const giveUp = age + wait * 1000 > 24 * 3600e3;
    o.cb = { ...o.cb, status: giveUp ? 'failed' : 'retrying', last_error: err.slice(0, 200), next_at: giveUp ? null : new Date(Date.now() + wait * 1000).toISOString() };
    olog(o, `回调失败（第 ${o.cb.tries} 次）：${err}${giveUp ? '，已停止自动重试' : `，${wait} 秒后重试`}`);
  }
  save();
  return !err;
}

async function retryDue() {
  const t = Date.now();
  for (const o of Object.values(db.up_orders)) {
    if (['pending', 'retrying'].includes(o.cb.status) && !o.cb.sending && o.cb.next_at && Date.parse(o.cb.next_at) <= t) await sendCallback(o).catch(() => {});
  }
}

async function handle(method, path, query, headers, raw, clientIp = '') {
  const ips = allowIps();
  if (ips.length && !ips.includes(clientIp)) {
    return fail(403, 'ip_not_allowed', 'source ip is not allowed');
  }
  const key = headers['dujiao-next-api-key'], ts = headers['dujiao-next-timestamp'], sig = headers['dujiao-next-signature'];
  if (!key || !ts || !sig) return fail(401, 'missing_auth_headers', 'missing authentication headers');
  if (!/^\d{9,11}$/.test(String(ts))) return fail(401, 'invalid_timestamp', 'invalid timestamp');
  lastSkew = { seconds: Math.round(Date.now() / 1000 - Number(ts)), at: nowIso() };
  if (Math.abs(lastSkew.seconds) > SKEW) return fail(401, 'timestamp_expired', 'timestamp expired');
  if (!configured() || !safeEq(key, apiKey())) return fail(403, 'invalid_api_key', 'api key is invalid or disabled');
  if (!safeEq(sign(apiSecret(), method, path, ts, raw), String(sig).toLowerCase())) return fail(401, 'invalid_signature', 'signature verification failed');

  let b = {};
  if (raw && raw.length) { try { b = JSON.parse(raw.toString('utf8')) || {}; } catch { return fail(400, 'bad_request', 'invalid json'); } }
  const sub = path.slice('/api/v1/upstream'.length);
  let m;
  if (method === 'POST' && sub === '/ping') return { status: 200, body: { ok: true, site_name: cfg.SITE_NAME, protocol_version: PROTOCOL, user_id: 1, balance: '999999.00', currency: 'CNY' } };
  if (method === 'GET' && sub === '/categories') {
    const used = new Set(listed().map((p) => p.product));
    if (pushMode() !== 'single' && listed().some((p) => groupOf(p) === 'codex')) used.add('codex');
    return { status: 200, body: { ok: true, supported: true, categories: Object.entries(CATS).filter(([k]) => used.has(k)).map(([, [id, slug, name]]) => ({ id, parent_id: 0, slug, name: { 'zh-CN': name }, icon: '', sort_order: id })) } };
  }
  if (method === 'GET' && sub === '/products') {
    const page = Math.max(1, parseInt(query.get('page') || '1', 10) || 1), size = Math.min(100, Math.max(1, parseInt(query.get('page_size') || '50', 10) || 50));
    const all = catalogItems();
    return { status: 200, body: { ok: true, total: all.length, includes_inactive: true, items: all.slice((page - 1) * size, page * size) } };
  }
  if (method === 'GET' && (m = sub.match(/^\/products\/(\d+)$/))) {
    const pid = Number(m[1]);
    const g = Object.keys(GROUPS).find((k) => GROUPS[k].id === pid);
    const p = g ? null : listed().find((x) => idsOf(x.key).product_id === pid);
    const item = g ? groupItem(g) : p ? itemOf(p) : null;
    if (!item) return fail(404, 'product_unavailable', 'product not found');
    return { status: 200, body: { ok: true, product: item, item } };
  }
  if (method === 'POST' && sub === '/orders') return await createOrder(b);
  if (method === 'GET' && (m = sub.match(/^\/orders\/(\d+)$/))) {
    const o = Object.hasOwn(db.up_orders, m[1]) ? db.up_orders[m[1]] : null;
    return o ? { status: 200, body: orderView(o) } : fail(404, 'order_not_found', 'order not found');
  }
  if (method === 'POST' && (m = sub.match(/^\/orders\/(\d+)\/cancel$/))) {
    const o = Object.hasOwn(db.up_orders, m[1]) ? db.up_orders[m[1]] : null;
    if (!o) return fail(404, 'order_not_found', 'order not found');
    if (o.status === 'canceled') return { status: 200, body: { ok: true, order_id: o.id, order_no: o.order_no, status: 'canceled' } };
    olog(o, '卡网请求取消，已发货不可取消');
    save();
    return fail(409, 'cancel_not_allowed', 'order already delivered');
  }
  return fail(404, 'not_found', 'not found');
}

const ZOVO_PER_CARD = { grok: 3 };
const zovoPerCard = (plan) => Math.min(3, Math.max(1, +(((S().zovo_per_card || {})[core.productOf(plan)]) ?? ZOVO_PER_CARD[core.productOf(plan)] ?? 1) || 1));

async function defaultCalc() {
  const costs = require('./costs');
  const v = await costs.view({ catalog: core.CATALOG, country: core.country() });
  const sheerid = require('./sheerid');
  return (plan) => {
    if (core.productOf(plan) === 'gemini') {
      const srd = sheerid.totalQuota();
      if (srd.cost_cny > 0) {
        const cny = Math.ceil(srd.cost_cny * 100) / 100;
        const rate = v.usd_cny || 7.2;
        const usd = Math.round((cny / rate) * 100) / 100;
        return { usd, cny, channel: 'sheerid', platform: '学生认证次卡', rate, per_card: 1, channel_usd: { sheerid: usd }, direct_cny: true };
      }
      return null;
    }
    const x = v.plans.find((y) => y.key === plan);
    if (!x || x.renew) return null;
    const plat = v.platforms.find((p) => p.id === 'zovo') || v.platforms[0];
    const usd0 = x.manual != null ? x.manual : x.auto ? x.auto.usd : null;
    if (!plat || usd0 == null) return null;
    const pc = zovoPerCard(plan);
    const c = costs.costOf(plat, usd0, pc, x.zovo_fee, +plat.fx_pct || 0);
    const usd = Math.round(c.total * 100) / 100;
    return { usd, cny: Math.ceil(c.total * v.usd_cny * 100) / 100, channel: 'zovo', platform: plat.name, rate: v.usd_cny, per_card: pc, channel_usd: { zovo: usd } };
  };
}
let calcFactory = defaultCalc;

async function refreshAutoPrices() {
  const plans = core.CATALOG.filter((p) => skuConf(p.key).on);
  if (!plans.length) return;
  const calc = await calcFactory();
  const ap = S().auto_prices || (S().auto_prices = {});
  const t = nowIso();
  for (const p of plans) {
    let r = null;
    try { r = calc(p.key); } catch { r = null; }
    if (!r || !(r.cny > 0)) { if (ap[p.key]) ap[p.key].error = '暂时算不出成本（订阅价没读到），沿用上次的价'; continue; }
    const prev = ap[p.key];
    ap[p.key] = { ...r, at: t, error: '', changed_at: prev && prev.cny === r.cny ? prev.changed_at || t : t };
    if (!autoOn(p.key)) ap[p.key].manual_price = true;
  }
  save();
}

function orderPlanLabel(o) {
  if (Object.hasOwn(core.PLANS, o.plan)) return core.PLANS[o.plan];
  const vid = o.vault_id || (String(o.plan || '').startsWith('vault:') ? String(o.plan).slice(6) : '');
  if (vid && db.vault && db.vault.items && Object.hasOwn(db.vault.items, String(vid))) {
    return db.vault.items[String(vid)].name;
  }
  return o.plan;
}

function adminView() {
  return {
    configured: configured(),
    api_key: apiKey(),
    secret_masked: configured() ? apiSecret().slice(0, 4) + '••••••••' + apiSecret().slice(-4) : '',
    last_skew: lastSkew,
    allow_ips: allowIps(),
    allow_hosts: allowHosts(),
    mode: pushMode(),
    groups: Object.entries(GROUPS).map(([k, g]) => ({ key: k, id: g.id, title: g.title, skus: listed().filter((p) => groupOf(p) === k).length })),
    plans: core.CATALOG.map((p) => {
      const c = skuConf(p.key), ids = Object.hasOwn(S().ids, p.key) ? idsOf(p.key) : null;
      return {
        key: p.key, label: p.label, product: p.product, on: !!c.on, auto: autoOn(p.key),
        auto_price: (S().auto_prices || {})[p.key] || null, effective_price: priceOf(p.key) || null,
        price: c.price ?? '', original: c.original ?? '', paused: core.isPaused(p.key), active: isActive(p.key),
        product_id: ids && ids.product_id, sku_id: ids && ids.sku_id,
        group_id: ids && groupOf({ kind: 'plan', key: p.key, product: p.product }) ? GROUPS[groupOf({ kind: 'plan', key: p.key, product: p.product })].id : null,
        group_sku_id: ids && S().gsku && Object.hasOwn(S().gsku, p.key) ? S().gsku[p.key] : null,
        capacity: c.on ? capacityOf(p.key) : null,
      };
    }),
    funds: S().funds || null,
    low: LOW,
    vault: vault.adminList().map((v) => ({ ...v, listed: Object.hasOwn(S().ids, 'vault:' + v.id), ...(Object.hasOwn(S().ids, 'vault:' + v.id) ? idsOf('vault:' + v.id) : {}) })),
    orders: Object.values(db.up_orders).sort((a, b) => b.id - a.id).slice(0, 100).map((o) => ({
      id: o.id, order_no: o.order_no, downstream_order_no: o.downstream_order_no, trace_id: o.trace_id, plan_label: orderPlanLabel(o), quantity: o.quantity, amount: o.amount,
      status: o.status, created_at: o.created_at, cb: { status: o.cb.status, tries: o.cb.tries, last_error: o.cb.last_error, next_at: o.cb.next_at, done_at: o.cb.done_at },
      codes: o.codes_enc ? codesOf(o).map((c) => ({ code: vault.mask(c), status: 'vault' })) : o.codes.map((c) => ({ code: c, status: (Object.hasOwn(db.cdks, c) ? db.cdks[c].status : null) || 'unknown' })), logs: o.logs.slice(-10),
    })),
  };
}

function setCredentials({ api_key, api_secret, allow_ips, allow_hosts }) {
  if (api_key !== undefined) S().api_key = String(api_key || '').trim();
  if (api_secret !== undefined && String(api_secret).trim()) S().api_secret = encrypt(String(api_secret).trim());
  if (allow_ips !== undefined) S().allow_ips = String(allow_ips || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (allow_hosts !== undefined) S().allow_hosts = String(allow_hosts || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  save();
}

function setMode(mode) {
  if (!MODES.includes(mode)) throw new core.Biz('bad_request', '推送方式不正确');
  S().mode = mode;
  if (mode !== 'single') for (const p of listed()) if (groupOf(p)) gskuOf(p.key);
  save();
}
function setSkus(skus) {
  if (!skus || typeof skus !== 'object' || Array.isArray(skus)) throw new core.Biz('bad_request', '格式错误');
  for (const [plan, v] of Object.entries(skus)) {
    if (!Object.hasOwn(core.PLANS, plan) || !v || typeof v !== 'object') continue;
    const price = v.price === '' || v.price == null ? '' : Number(v.price), original = v.original === '' || v.original == null ? '' : Number(v.original);
    if (price !== '' && !(price >= 0 && price <= 100000)) throw new core.Biz('bad_price', `${core.PLANS[plan]} 的供货价不正确`);
    if (original !== '' && !(original >= 0 && original <= 100000)) throw new core.Biz('bad_price', `${core.PLANS[plan]} 的划线价不正确`);
    const auto = v.auto !== false;
    if (v.on && !auto && !(price > 0)) throw new core.Biz('bad_price', `${core.PLANS[plan]} 关了自动定价，要先填供货价才能上架`);
    const prev = skuConf(plan);
    const changed = prev.on !== !!v.on || prev.price !== price || prev.original !== original || (prev.auto !== false) !== auto;
    S().skus[plan] = { on: !!v.on, auto, price, original, updated_at: changed ? nowIso() : prev.updated_at || nowIso() };
    if (v.on) idsOf(plan);
  }
  save();
}
function vaultSave(b) {
  const id = b.id ? String(b.id) : vault.create(b);
  const it = vault.update(id, b);
  if (it.on || Object.hasOwn(S().ids, 'vault:' + id)) idsOf('vault:' + id);
  save();
  return id;
}
async function resend(id) {
  const k = String(id ?? '');
  const o = Object.hasOwn(db.up_orders, k) ? db.up_orders[k] : null;
  if (!o) throw new core.Biz('not_found', '采购单不存在', 404);
  o.cb.status = 'retrying';
  const ok = await sendCallback(o, { manual: true });
  return { ok, cb: o.cb };
}
function voidCodes(id) {
  const k = String(id ?? '');
  const o = Object.hasOwn(db.up_orders, k) ? db.up_orders[k] : null;
  if (!o) throw new core.Biz('not_found', '采购单不存在', 404);
  let n = 0;
  if (o.codes_enc) throw new core.Biz('vault_order', '仓库卡密已经发给卡网的客户了，没法收回；需要的话请在卡网那边处理退款');
  for (const c of o.codes) { if (Object.hasOwn(db.cdks, c) && db.cdks[c].status === 'unused') { core.disableCdk(c, true); n++; } }
  olog(o, `后台作废了 ${n} 个未使用的兑换码`);
  save();
  return { voided: n };
}

module.exports = {
  handle, sign, configured, retryDue, adminView, setCredentials, setSkus, setMode, resend, voidCodes,
  refreshAutoPrices, refreshFunds, capacityOf, vaultSave, priceOf,
  isPrivateHost, okCallbackUrl, assertSafeCallbackUrlAsync,
  _setFunds: (f) => { fundsFn = f; }, _fundsCache: () => fundsCache, _setCalc: (f) => { calcFactory = f; }, _lastSkew: () => lastSkew, _setFirstDelay: (ms) => { firstDelayMs = ms; },
};
