'use strict';
/**
 * 标准 SheerID 学生认证多卡轮换通道（零私人品牌信息）
 * - 支持后台配置认证网关 API Base 与多张次卡密钥无缝排队接力
 * - 单卡串行提交幂等锁 + 断线重确认 + 5 秒合并批量查单 + 排队取消自动退回额度
 */
const crypto = require('crypto');
const cfg = require('./config');
const { db, save, encrypt, decrypt } = require('./store');
const { StepError } = require('./direct');

let sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pollWait = null;

if (!db.sheerid_cards) db.sheerid_cards = {};

class SrdError extends Error {
  constructor(message, { status = 0, code = '', body = null, network = false, malformed = false, retryAfterMs = 0 } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
    this.network = network;
    this.malformed = malformed;
    this.retryAfterMs = retryAfterMs;
  }
}

const nowIso = () => new Date().toISOString();
const normApiKey = (raw) => String(raw || '').trim().replace(/^Bearer\s+/i, '').trim();
const keyHash = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');
const maskKey = (k) => {
  const s = String(k || '').trim();
  if (s.length <= 8) return s.slice(0, 2) + '****';
  return s.slice(0, 4) + '••••' + s.slice(-4);
};

const dns = require('dns').promises;
const net = require('net');

function isPrivateIpv4Pair(a, b, allowLoopback) {
  if (a === 127) return !allowLoopback;
  if (a === 0 || a === 10 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  return false;
}

function parseIpv6Canonical(raw) {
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

function isBlockedPrivateIp(ip, { allowLoopback = false } = {}) {
  const h = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h.includes('%')) return true;
  const ver = net.isIP(h);
  if (ver === 4) {
    const p = h.split('.').map(Number);
    if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return true;
    return isPrivateIpv4Pair(p[0], p[1], allowLoopback);
  }
  if (ver === 6) {
    const w = parseIpv6Canonical(h);
    if (!w) return true;
    const zero6 = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0;
    if (zero6 && w[6] === 0 && w[7] === 1) return !allowLoopback;
    if (zero6 && w[6] === 0 && w[7] === 0) return true;
    // ::ffff:0:0/96 IPv4-mapped IPv6 (both dotted ::ffff:127.0.0.1 and hex ::ffff:7f00:1) & ::/96 IPv4-compatible
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && (w[5] === 0xffff || w[5] === 0)) {
      return isPrivateIpv4Pair((w[6] >> 8) & 0xff, w[6] & 0xff, allowLoopback);
    }
    // 64:ff9b::/96 NAT64
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
      return isPrivateIpv4Pair((w[6] >> 8) & 0xff, w[6] & 0xff, allowLoopback);
    }
    // 2002::/16 6to4
    if (w[0] === 0x2002) {
      return isPrivateIpv4Pair((w[1] >> 8) & 0xff, w[1] & 0xff, allowLoopback);
    }
    if ((w[0] & 0xfe00) === 0xfc00 || (w[0] & 0xffc0) === 0xfe80 || (w[0] & 0xff00) === 0xff00) return true;
    if (w[0] === 0x2001 && (w[1] === 0x0db8 || w[1] === 0x0000)) return true;
    return false;
  }
  return true;
}

function validateSafeApiBaseSync(rawUrl) {
  const clean = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  let u;
  try { u = new URL(clean); } catch {
    throw new Error('认证通道接口地址需为完整的 http(s):// 地址');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('认证通道接口地址仅支持 http(s):// 协议');
  }
  if (u.username || u.password) {
    throw new Error('认证通道接口地址禁止包含内嵌账号密码');
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLive = String((db.settings && db.settings.mode) || cfg.MODE || 'mock') === 'live';
  const allowLoopback = !isLive;
  if (isLive && u.protocol !== 'https:') {
    throw new Error('正式模式下认证通道接口必须使用 https:// 协议');
  }
  if (!host || host === 'metadata.google.internal' || host === 'metadata' || host.endsWith('.internal') || host.endsWith('.local') || /^(?:0x[0-9a-f]+|\d+)$/i.test(host)) {
    throw new Error('认证通道接口地址命中内网/元数据保护规则，已拦截');
  }
  if (host === 'localhost') {
    if (!allowLoopback) throw new Error('正式模式禁止将认证通道指向本机回环地址');
  } else if (net.isIP(host)) {
    if (isBlockedPrivateIp(host, { allowLoopback })) {
      throw new Error('认证通道接口地址禁止指向受保护内网或链路本地 IP');
    }
  }
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

async function assertSafeOutboundBaseAsync(baseUrl) {
  const clean = validateSafeApiBaseSync(baseUrl);
  if (!clean) throw new SrdError('请先填写学生认证通道接口地址（API Base）', { status: 400, code: 'missing_api_base' });
  const u = new URL(clean);
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLive = String((db.settings && db.settings.mode) || cfg.MODE || 'mock') === 'live';
  const allowLoopback = !isLive;
  if (!net.isIP(host) && host !== 'localhost') {
    const addrs = await dns.lookup(host, { all: true, verbatim: true });
    if (!Array.isArray(addrs) || !addrs.length) {
      throw new SrdError('认证通道域名无法解析', { status: 502, network: true });
    }
    for (const entry of addrs) {
      if (isBlockedPrivateIp(entry.address, { allowLoopback })) {
        throw new SrdError('认证通道域名解析至内网或受保护 IP，已触发 SSRF 拦截', { status: 403, code: 'ssrf_blocked' });
      }
    }
  }
  return clean;
}

function apiBase() {
  const b = String((db.settings && db.settings.sheerid_api_base) || cfg.SHEERID_API_BASE || '').trim().replace(/\/+$/, '');
  return b;
}

function setApiBase(url) {
  const clean = validateSafeApiBaseSync(url);
  const prev = apiBase();
  let prevOrigin = '';
  let nextOrigin = '';
  try { prevOrigin = prev ? new URL(prev).origin : ''; } catch {}
  try { nextOrigin = clean ? new URL(clean).origin : ''; } catch {}
  // 切换接口域名时自动停用旧域名下已保存的次卡密钥，防止后台密钥被重定向泄漏到新域名
  if (prevOrigin && nextOrigin && prevOrigin !== nextOrigin && db.sheerid_cards) {
    for (const c of Object.values(db.sheerid_cards)) {
      if (!c) continue;
      if (!c.from_env) {
        c.key_enc = '';
        c.invalid = true;
      }
      c.enabled = false;
      c.last_error = '接口域名已变更，请重新录入对应平台的次卡密钥（防跨域名泄漏保护）';
    }
  }
  db.settings.sheerid_api_base = clean;
  save();
  return clean;
}

function syncEnvCard() {
  const k = normApiKey(cfg.SHEERID_API_KEY);
  if (!k) {
    if (db.sheerid_cards.env && db.sheerid_cards.env.from_env) delete db.sheerid_cards.env;
    return;
  }
  const h = keyHash(k);
  const cur = db.sheerid_cards.env;
  if (!cur || cur.key_hash !== h) {
    db.sheerid_cards.env = {
      id: 'env',
      from_env: true,
      name: (cur && cur.name) || '默认次卡（.env）',
      key_enc: encrypt(k),
      key_hash: h,
      key_mask: maskKey(k),
      cost_cny: cur && cur.cost_cny != null ? cur.cost_cny : null,
      enabled: cur ? cur.enabled !== false : true,
      invalid: false,
      available: cur ? cur.available ?? null : null,
      frozen: cur ? cur.frozen ?? null : null,
      quota_at: cur ? cur.quota_at || null : null,
      last_error: '',
      created_at: (cur && cur.created_at) || '2026-01-01T00:00:00.000Z',
    };
    save();
  }
}

function allCards() {
  syncEnvCard();
  return Object.values(db.sheerid_cards).filter(Boolean).sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
}

function keyOf(card) {
  if (!card) return '';
  if (card.from_env && cfg.SHEERID_API_KEY) return normApiKey(cfg.SHEERID_API_KEY);
  return decrypt(card.key_enc);
}

function usableCards() {
  return allCards().filter((c) => c.enabled !== false && !c.invalid && (c.available == null || c.available > 0));
}

function configured() {
  return !!apiBase() && allCards().some((c) => c.enabled !== false && !c.invalid);
}

function disabledReason() {
  const off = (db.settings.channel_off || {}).sheerid;
  if (off) return off.reason;
  const list = allCards().filter((c) => c.enabled !== false);
  if (list.length && list.every((c) => c.invalid)) return '所有学生认证次卡密钥均已失效（401），请到「学生认证通道」页更换新卡密钥';
  return null;
}

function parseRetryAfter(res) {
  if (!res || !res.headers) return 0;
  const raw = res.headers.get('retry-after');
  if (!raw) return 0;
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) return Math.min(60, Math.max(1, Math.ceil(sec))) * 1000;
  return 0;
}

async function request(apiKey, method, path, body, { timeoutMs = 20000 } = {}) {
  const base = await assertSafeOutboundBaseAsync(apiBase());
  if (!apiKey) throw new SrdError('未配置学生认证次卡密钥', { status: 401, code: 'invalid_api_key' });
  let res, text;
  try {
    res = await fetch(base + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + apiKey,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (e) {
    throw new SrdError('连接认证通道超时或断线：' + (e.message || e), { network: true });
  }
  const retryAfterMs = parseRetryAfter(res);
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  if (!res.ok) {
    const code = json && typeof json.code === 'string' ? json.code : '';
    const msg = (json && typeof json.message === 'string' && json.message) || `HTTP ${res.status}`;
    throw new SrdError(msg, { status: res.status, code, body: json, retryAfterMs });
  }
  if (!json || typeof json !== 'object') {
    throw new SrdError('认证通道返回了无法解析的响应', { status: res.status, malformed: true, network: true });
  }
  return json;
}

async function cardRequest(card, method, path, body, opts) {
  try {
    const r = await request(keyOf(card), method, path, body, opts);
    if (card.last_error) { card.last_error = ''; save(); }
    return r;
  } catch (e) {
    if (e instanceof SrdError && (e.status === 401 || e.code === 'invalid_api_key')) {
      card.invalid = true;
      card.last_error = '密钥无效或已停用：' + e.message;
      save();
    }
    throw e;
  }
}

let lastQuotaSweepAt = 0;

async function refreshCardQuota(card) {
  const q = await cardRequest(card, 'GET', '/quota');
  if (typeof q.available !== 'number' || typeof q.frozen !== 'number') {
    throw new SrdError('额度响应缺少 available/frozen 字段', { malformed: true });
  }
  card.available = Math.max(0, Math.floor(q.available));
  card.frozen = Math.max(0, Math.floor(q.frozen));
  card.invalid = false;
  card.last_error = '';
  card.quota_at = nowIso();
  save();
  return { available: card.available, frozen: card.frozen };
}

async function refreshQuotas({ force = false } = {}) {
  if (!apiBase()) return totalQuota();
  const now = Date.now();
  if (!force && now - lastQuotaSweepAt < 55e3) return totalQuota();
  lastQuotaSweepAt = now;
  const list = allCards().filter((c) => c.enabled !== false && !c.invalid);
  for (const c of list) {
    try { await refreshCardQuota(c); } catch (e) { c.last_error = e.message; save(); }
  }
  return totalQuota();
}

function totalQuota() {
  const all = allCards();
  const active = all.filter((c) => c.enabled !== false && !c.invalid);
  let available = 0, frozen = 0, known = false;
  const costs = [];
  for (const c of active) {
    if (typeof c.available === 'number') { available += c.available; known = true; }
    if (typeof c.frozen === 'number') frozen += c.frozen;
    if (c.cost_cny > 0 && (c.available == null || c.available > 0)) costs.push(Number(c.cost_cny));
  }
  if (!costs.length) for (const c of active) if (c.cost_cny > 0) costs.push(Number(c.cost_cny));
  const primary = usableCards()[0] || null;
  return {
    api_base: apiBase(),
    configured: !!apiBase() && active.length > 0,
    available: known ? available : null,
    frozen,
    cards_total: all.length,
    cards_active: active.length,
    cards_invalid: all.filter((c) => c.enabled !== false && c.invalid).length,
    primary_card_id: primary ? primary.id : null,
    cost_cny: costs.length ? costs[0] : null,
  };
}

function publicCard(c, primaryId) {
  const activeJobs = Object.values(db.jobs || {}).filter((j) => j && j.srd_card_id === c.id && ['queued', 'running', 'manual_review'].includes(j.status)).length;
  return {
    id: c.id,
    from_env: !!c.from_env,
    name: c.name || '未命名次卡',
    key_mask: c.key_mask || '****',
    cost_cny: c.cost_cny != null ? Number(c.cost_cny) : null,
    enabled: c.enabled !== false,
    invalid: !!c.invalid,
    is_primary: c.id === primaryId,
    available: c.available ?? null,
    frozen: c.frozen ?? null,
    quota_at: c.quota_at || null,
    last_error: c.last_error || '',
    active_jobs: activeJobs,
    created_at: c.created_at,
  };
}

function adminView() {
  const tot = totalQuota();
  return {
    summary: tot,
    cards: allCards().map((c) => publicCard(c, tot.primary_card_id)),
  };
}

async function addCard({ name, api_key, cost_cny, api_base }) {
  if (api_base !== undefined && String(api_base).trim()) {
    const nextBase = validateSafeApiBaseSync(api_base);
    const curBase = apiBase();
    if (curBase) {
      let curOrigin = '';
      let nextOrigin = '';
      try { curOrigin = new URL(curBase).origin; } catch {}
      try { nextOrigin = new URL(nextBase).origin; } catch {}
      if (curOrigin && nextOrigin && curOrigin !== nextOrigin) {
        throw new Error('接口域名已存在，如需更换认证平台域名请先通过「保存接口地址」（二次密码确认）修改');
      }
    }
    setApiBase(nextBase);
  }
  const key = normApiKey(api_key);
  if (!key || key.length < 8 || key.length > 512 || /\s/.test(key)) throw new Error('请粘贴完整的认证次卡 API 密钥（不含空格）');
  const h = keyHash(key);
  const dup = allCards().find((c) => c.key_hash === h);
  if (dup) throw new Error(`这张卡的密钥已经添加过了（${dup.name}），无需重复添加`);
  let cost = null;
  if (cost_cny !== '' && cost_cny !== null && cost_cny !== undefined) {
    cost = Math.round(Number(cost_cny) * 100) / 100;
    if (!Number.isFinite(cost) || cost < 0 || cost > 10000) throw new Error('单次进货价请填 0–10000 之间的数字');
  }
  let q;
  try { q = await request(key, 'GET', '/quota'); } catch (e) { throw new Error('密钥验证失败：' + e.message); }
  if (typeof q.available !== 'number') throw new Error('密钥验证异常：未返回可用次数');
  const id = 'srd_' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
  const card = {
    id,
    from_env: false,
    name: String(name || '').trim().slice(0, 50) || `认证次卡 ${Object.keys(db.sheerid_cards).length + 1}`,
    key_enc: encrypt(key),
    key_hash: h,
    key_mask: maskKey(key),
    cost_cny: cost,
    enabled: true,
    invalid: false,
    available: Math.max(0, Math.floor(q.available)),
    frozen: Math.max(0, Math.floor(q.frozen || 0)),
    quota_at: nowIso(),
    last_error: '',
    created_at: nowIso(),
  };
  db.sheerid_cards[id] = card;
  save();
  return publicCard(card, (usableCards()[0] || {}).id);
}

async function updateCard({ id, name, enabled, cost_cny, api_key }) {
  syncEnvCard();
  const cid = String(id || '');
  const c = cid && Object.hasOwn(db.sheerid_cards, cid) ? db.sheerid_cards[cid] : null;
  if (!c) throw new Error('卡片不存在');
  if (name !== undefined) c.name = String(name || '').trim().slice(0, 50) || c.name;
  if (cost_cny !== undefined) {
    if (cost_cny === '' || cost_cny === null) c.cost_cny = null;
    else {
      const n = Math.round(Number(cost_cny) * 100) / 100;
      if (!Number.isFinite(n) || n < 0 || n > 10000) throw new Error('单次进货价请填 0–10000 之间的数字');
      c.cost_cny = n;
    }
  }
  if (api_key !== undefined && normApiKey(api_key)) {
    if (c.from_env) throw new Error('这张卡来自 .env，请直接在页面新增卡片，或修改 .env 中的 SHEERID_API_KEY');
    const key = normApiKey(api_key);
    if (key.length < 8 || key.length > 512 || /\s/.test(key)) throw new Error('API 密钥格式不正确');
    const h = keyHash(key);
    const dup = allCards().find((x) => x.id !== c.id && x.key_hash === h);
    if (dup) throw new Error(`该密钥已存在于「${dup.name}」`);
    const q = await request(key, 'GET', '/quota');
    c.key_enc = encrypt(key);
    c.key_hash = h;
    c.key_mask = maskKey(key);
    c.available = Math.max(0, Math.floor(q.available || 0));
    c.frozen = Math.max(0, Math.floor(q.frozen || 0));
    c.invalid = false;
    c.last_error = '';
    c.quota_at = nowIso();
  }
  if (enabled !== undefined) {
    c.enabled = !!enabled;
    if (c.enabled && c.invalid && !api_key) await refreshCardQuota(c);
  }
  save();
  return publicCard(c, (usableCards()[0] || {}).id);
}

function deleteCard(id) {
  syncEnvCard();
  const cid = String(id || '');
  const c = cid && Object.hasOwn(db.sheerid_cards, cid) ? db.sheerid_cards[cid] : null;
  if (!c) throw new Error('卡片不存在');
  if (c.from_env) throw new Error('默认卡片来自 .env 环境变量，如不使用请点「停用」即可');
  const busy = Object.values(db.jobs || {}).filter((j) => j && j.srd_card_id === cid && ['queued', 'running', 'manual_review'].includes(j.status));
  if (busy.length) throw new Error(`这张卡还有 ${busy.length} 笔未结束的订单，请先点「停用」，等订单处理完再删除`);
  delete db.sheerid_cards[cid];
  save();
  return { ok: true };
}

async function cardLedger(id, page = 1) {
  syncEnvCard();
  const cid = String(id || '');
  const c = cid && Object.hasOwn(db.sheerid_cards, cid) ? db.sheerid_cards[cid] : null;
  if (!c) throw new Error('卡片不存在');
  const p = Math.max(1, Math.min(1000000, parseInt(page, 10) || 1));
  return await cardRequest(c, 'GET', `/ledger?page=${encodeURIComponent(p)}`);
}

const submitLocks = new Map();
const lastSubmitAt = new Map();

function withCardLock(cardId, fn) {
  const prev = submitLocks.get(cardId) || Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    const gap = 600 - (Date.now() - (lastSubmitAt.get(cardId) || 0));
    if (gap > 0) await sleep(gap);
    try { return await fn(); } finally { lastSubmitAt.set(cardId, Date.now()); }
  });
  submitLocks.set(cardId, run);
  run.finally(() => { if (submitLocks.get(cardId) === run) submitLocks.delete(cardId); }).catch(() => {});
  return run;
}

const waitMs = () => (pollWait != null ? pollWait : 5000);

function rejectUserMsg(code, reason) {
  const clean = String(reason || '').replace(/\s*本次未接单.*$/, '').trim();
  const map = {
    invalid_link: '认证链接格式不正确，请复制 https://services.sheerid.com/verify/... 开头的完整认证链接。',
    link_conflict: '这条认证链接已有正在处理或已完成的任务，请勿重复提交，或重新生成一条新的认证链接。',
    not_form_state: clean ? `${clean}（请重新打开学生优惠页面获取一条处于初始填表状态的新链接）` : '该链接当前不是初始填表状态，请重新获取一条新的认证链接后再提交。',
    link_invalid: clean || '该认证链接已失效，请重新打开认证页面获取最新链接。',
    verification_limit: clean || '该认证链接已达到验证次数上限，请更换账号或重新获取新的认证链接。',
    status_check_failed: '上游暂时无法确认该链接状态，请稍等一分钟后再试（兑换码未扣除）。',
    check_expired: '链接状态检查超时，请重新提交试一次（兑换码未扣除）。',
  };
  return map[code] || (clean ? `${clean}（本次未扣除兑换码）` : '该认证链接暂不符合接单条件，本次未扣除兑换码，请更换有效链接后重试。');
}

function parseSubReceipt(res) {
  if (!res || typeof res !== 'object') return { malformed: true };
  const hasOrders = Array.isArray(res.orders);
  const hasFailures = Array.isArray(res.failures);
  if (!hasOrders && !hasFailures) return { malformed: true };
  if (hasOrders && res.orders[0] && typeof res.orders[0] === 'string') {
    return { accepted: true, orderId: res.orders[0] };
  }
  if (hasFailures && res.failures.length > 0) {
    const f = res.failures[0] || {};
    return { accepted: false, code: String(f.code || 'rejected'), reason: String(f.reason || '') };
  }
  return { malformed: true };
}

async function confirmSubmission(card, subKey) {
  for (let i = 0; i < 24; i++) {
    if (i > 0) await sleep(waitMs());
    let r;
    try {
      r = await cardRequest(card, 'GET', '/submissions/' + encodeURIComponent(subKey));
    } catch (e) {
      if (e instanceof SrdError && (e.status === 401 || e.code === 'invalid_api_key')) throw e;
      if (e instanceof SrdError && e.retryAfterMs > 0) await sleep(e.retryAfterMs);
      continue;
    }
    if (r.status === 'checking') continue;
    if (r.status === 'done') {
      const parsed = parseSubReceipt(r.result);
      if (!parsed.malformed) return { state: 'done', parsed };
      continue;
    }
    if (r.status === 'missing') return { state: 'missing' };
    if (r.status === 'error') {
      const err = r.error || {};
      return { state: 'error', message: String(err.message || '上次提交检查已中断，未创建任务'), status: Number(err.status || 0) };
    }
  }
  throw new StepError(`认证通道提交确认超时（key=${subKey}），请核对是否已接单`, { review: true, code: 'confirm_timeout' });
}

async function submitWithCard(card, url, job, ctx) {
  return await withCardLock(card.id, async () => {
    if (!job.srd_sub_key || job.srd_card_id !== card.id) {
      job.srd_card_id = card.id;
      job.srd_sub_key = crypto.randomUUID();
      job.srd_sub_sent = false;
      ctx.save();
    }

    const applyParsed = (parsed) => {
      if (parsed.accepted) {
        if (typeof card.available === 'number' && card.available > 0) card.available -= 1;
        card.frozen = (card.frozen || 0) + 1;
        ctx.save();
        return { orderId: parsed.orderId };
      }
      job.srd_sub_key = null;
      job.srd_sub_sent = false;
      ctx.save();
      throw new StepError(`认证通道未接单 [${parsed.code}]：${parsed.reason || '不符合接单条件'}`, {
        code: parsed.code,
        userMessage: rejectUserMsg(parsed.code, parsed.reason),
      });
    };

    if (job.srd_sub_sent) {
      ctx.log('checkout', 'warn', '正在确认上次提交请求的处理结果。');
      const c = await confirmSubmission(card, job.srd_sub_key);
      if (c.state === 'done') return applyParsed(c.parsed);
      if (c.state === 'error') {
        job.srd_sub_key = null; job.srd_sub_sent = false; ctx.save();
        throw new StepError('认证提交中断：' + c.message, { code: 'submission_interrupted', userMessage: '上游检查链接时暂时中断，本次未扣除兑换码，请重新提交一次。' });
      }
    }

    for (let attempt = 1; attempt <= 3; attempt++) {
      job.srd_sub_sent = true;
      ctx.save();
      try {
        const res = await cardRequest(card, 'POST', '/submissions', { key: job.srd_sub_key, links: url }, { timeoutMs: 70000 });
        const parsed = parseSubReceipt(res);
        if (!parsed.malformed) return applyParsed(parsed);
      } catch (e) {
        if (e instanceof StepError) throw e;
        if (!(e instanceof SrdError)) throw e;
        if (e.status === 401 || e.code === 'invalid_api_key') {
          job.srd_card_id = null; job.srd_sub_key = null; job.srd_sub_sent = false; ctx.save();
          return { switchCard: true, reason: `次卡「${card.name}」密钥失效` };
        }
        if (e.status === 409 && e.code === 'insufficient_quota') {
          card.available = 0; ctx.save();
          const c = await confirmSubmission(card, job.srd_sub_key);
          if (c.state === 'done') return applyParsed(c.parsed);
          job.srd_card_id = null; job.srd_sub_key = null; job.srd_sub_sent = false; ctx.save();
          return { switchCard: true, reason: `次卡「${card.name}」可用额度已用完` };
        }
        if (e.status === 409 && e.code === 'service_paused') {
          job.srd_sub_key = null; job.srd_sub_sent = false; ctx.save();
          throw new StepError('认证通道暂停新提交：' + e.message, { code: 'service_paused', userMessage: '上游认证服务临时维护暂停接单，本次未扣除兑换码，请稍后再试。' });
        }
        if (e.status === 400 || e.status === 422 || e.status === 403 || (e.status === 409 && e.code === 'invalid_retry')) {
          job.srd_sub_key = null; job.srd_sub_sent = false; ctx.save();
          throw new StepError(`认证通道拒绝提交 [${e.code || e.status}]：${e.message}`, { code: e.code || 'bad_request', userMessage: '该认证链接不符合提交要求，本次未扣除兑换码，请更换新的认证链接后重试。' });
        }
        if (e.status === 409 && e.code === 'request_mismatch') {
          throw new StepError('认证请求标识冲突：' + e.message, { review: true, code: 'request_mismatch' });
        }
        if (e.retryAfterMs > 0) await sleep(e.retryAfterMs);
      }

      const c = await confirmSubmission(card, job.srd_sub_key);
      if (c.state === 'done') return applyParsed(c.parsed);
      if (c.state === 'error') {
        job.srd_sub_key = null; job.srd_sub_sent = false; ctx.save();
        throw new StepError('认证提交检查失败：' + c.message, { code: 'submission_error', userMessage: '上游检查链接时中断，本次未扣除兑换码，请稍后重新提交。' });
      }
    }
    throw new StepError(`认证通道多次重传仍未确认接单（key=${job.srd_sub_key}）`, { review: true, code: 'submit_uncertain' });
  });
}

const batchCache = new Map();

async function queryOrderBatched(card, orderId) {
  let st = batchCache.get(card.id);
  if (!st) { st = { at: 0, byId: new Map(), notFound: new Set(), inflight: null }; batchCache.set(card.id, st); }
  const ttl = pollWait != null ? Math.min(pollWait, 50) : 4200;
  if (Date.now() - st.at < ttl && (st.byId.has(orderId) || st.notFound.has(orderId))) {
    return st.byId.get(orderId) || null;
  }
  if (st.inflight) {
    await st.inflight.catch(() => {});
    if (Date.now() - st.at < ttl && (st.byId.has(orderId) || st.notFound.has(orderId))) {
      return st.byId.get(orderId) || null;
    }
  }
  const peerIds = Object.values(db.jobs || {})
    .filter((j) => j && j.srd_card_id === card.id && j.upstream_id && ['queued', 'running'].includes(j.status))
    .map((j) => String(j.upstream_id));
  const ids = [...new Set([String(orderId), ...peerIds])].filter((x) => x && x.length <= 100).slice(0, 50);

  const p = (async () => {
    const r = await cardRequest(card, 'POST', '/orders/query', { ids });
    const byId = new Map();
    for (const it of r.items || []) if (it && it.id) byId.set(String(it.id), it);
    const nf = new Set((r.not_found || []).map(String));
    st.at = Date.now();
    st.byId = byId;
    st.notFound = nf;
  })();
  st.inflight = p;
  try { await p; } finally { if (st.inflight === p) st.inflight = null; }
  return st.byId.get(orderId) || null;
}

async function cancelJob(job, { finish, log, save: saveDb }) {
  if (!['queued', 'running'].includes(job.status) || !job.upstream_id) {
    throw new Error('该订单当前状态无法取消');
  }
  syncEnvCard();
  const card = db.sheerid_cards[job.srd_card_id] || allCards()[0];
  if (!card) throw new Error('找不到该订单所属的认证次卡');

  if (!job.srd_cancel_key) {
    const cur = await cardRequest(card, 'GET', '/orders/' + encodeURIComponent(job.upstream_id));
    job.can_cancel = !!cur.can_cancel;
    saveDb();
    if (cur.status === 'succeeded') {
      const rurl = typeof cur.redirect_url === 'string' && /^https:\/\//i.test(cur.redirect_url.trim()) ? cur.redirect_url.trim() : '';
      if (rurl) job.redirect_url = rurl;
      finish(job, 'succeeded', cur.reason || '认证已通过');
      return { ok: true, outcome: 'already_succeeded' };
    }
    if (cur.status === 'failed') {
      job.cancelled = !!cur.cancelled;
      finish(job, 'failed', cur.reason || '认证未通过', cur.cancelled ? '订单已取消，兑换码已恢复可用。' : '认证未通过，兑换码已恢复可用。');
      return { ok: true, outcome: 'already_failed' };
    }
    if (!cur.can_cancel) throw new Error('订单已进入认证处理阶段，当前已无法取消，请等待认证结果');
    job.srd_cancel_key = crypto.randomUUID();
    saveDb();
  }

  const ckey = job.srd_cancel_key;
  const oid = job.upstream_id;
  log(job, 'cancel', 'info', '正在向认证通道申请取消排队。');

  const postCancel = async () => {
    try {
      await cardRequest(card, 'POST', `/orders/${encodeURIComponent(oid)}/cancel`, { key: ckey });
    } catch (e) {
      if (e instanceof SrdError && (e.status === 409 || e.network || e.status >= 500 || e.status === 429)) return;
      throw e;
    }
  };

  await postCancel();
  let reposted = false;
  for (let i = 0; i < 6; i++) {
    if (i > 0) await sleep(Math.min(waitMs(), 3000));
    let r;
    try { r = await cardRequest(card, 'GET', `/orders/${encodeURIComponent(oid)}/cancel/${encodeURIComponent(ckey)}`); } catch { continue; }
    if (r.status === 'pending' || r.status === 'running') continue;
    if (r.status === 'missing' && !reposted) { reposted = true; await postCancel(); continue; }
    if (r.status === 'done') {
      const out = r.result || {};
      if (out.outcome === 'cancelled') {
        job.cancelled = true;
        job.can_cancel = false;
        if (card.frozen > 0) card.frozen = Math.max(0, card.frozen - 1);
        if (typeof card.available === 'number') card.available += 1;
        finish(job, 'failed', '取消成功：' + (out.message || '已返还 1 次额度'), '已取消排队，兑换码已自动恢复为未兑换状态。');
        return { ok: true, outcome: 'cancelled' };
      }
      job.can_cancel = false;
      job.srd_cancel_key = null;
      saveDb();
      throw new Error((out && out.message) || '任务已开始处理，无法取消，请继续等待结果');
    }
    if (r.status === 'error') {
      job.srd_cancel_key = null;
      saveDb();
      throw new Error((r.result && r.result.message) || '暂时无法确认取消状态，请稍后再试');
    }
  }
  return { ok: true, outcome: 'pending', message: '取消申请已提交，正在等待通道确认，确认后兑换码将自动退回。' };
}

const channel = {
  name: 'sheerid',
  label: 'SheerID 学生认证通道',
  configured,
  disabled: disabledReason,
  supports: (plan) => plan === 'gemini_student',

  async create(job, credential, ctx) {
    const url = credential && credential.url ? String(credential.url).trim() : '';
    if (!url) throw new StepError('缺少 SheerID 认证链接', { userMessage: '请粘贴完整的 SheerID 认证链接。' });

    if (job.srd_card_id && job.srd_sub_key) {
      syncEnvCard();
      const bound = db.sheerid_cards[job.srd_card_id];
      if (bound && !bound.invalid) {
        const r = await submitWithCard(bound, url, job, ctx);
        if (r && r.orderId) return r;
      }
    }

    const tried = new Set();
    for (;;) {
      const candidates = usableCards().filter((c) => !tried.has(c.id));
      if (!candidates.length && tried.size === 0) await refreshQuotas({ force: true });
      const next = usableCards().filter((c) => !tried.has(c.id))[0];
      if (!next) {
        throw new StepError('所有启用认证次卡均无可用额度', {
          code: 'insufficient_quota',
          failover: true,
          userMessage: '当前学生认证通道次数暂时用完，本次未扣除兑换码，请联系卖家补充后再提交。',
        });
      }
      tried.add(next.id);
      ctx.log('account', 'info', `正在通过认证通道（${next.name}）检查认证链接状态。`);
      const r = await submitWithCard(next, url, job, ctx);
      if (r && r.switchCard) {
        ctx.log('retry', 'warn', `${r.reason}，自动尝试下一张备用次卡。`);
        continue;
      }
      return r;
    }
  },

  async poll(job) {
    syncEnvCard();
    const card = db.sheerid_cards[job.srd_card_id] || allCards()[0];
    if (!card) throw new Error('找不到订单所属的认证次卡：' + (job.srd_card_id || '未记录'));

    const o = await queryOrderBatched(card, String(job.upstream_id));
    if (!o) throw new Error(`订单 ${job.upstream_id} 暂不可见（not_found），保留原状态等待复查`);
    const prevCancel = !!job.can_cancel;
    job.srd_status = o.status;
    job.can_cancel = !!o.can_cancel;
    job.cancelled = !!o.cancelled;
    if (prevCancel !== job.can_cancel) save();

    if (o.status === 'queued') return { state: 'pending', status: 'queued', stage: 'srd_queued' };
    if (o.status === 'sending') return { state: 'pending', status: 'running', stage: 'srd_sending' };
    if (o.status === 'processing') return { state: 'pending', status: 'running', stage: 'srd_processing' };

    if (o.status === 'succeeded') {
      job.can_cancel = false;
      const rurl = typeof o.redirect_url === 'string' && /^https:\/\//i.test(o.redirect_url.trim()) ? o.redirect_url.trim() : '';
      if (card.frozen > 0) { card.frozen = Math.max(0, card.frozen - 1); save(); }
      return {
        state: 'succeeded',
        status: 'succeeded',
        stage: 'completed',
        message: o.reason || '学生认证已通过',
        redirect_url: rurl,
      };
    }

    if (o.status === 'failed') {
      job.can_cancel = false;
      if (card.frozen > 0) card.frozen = Math.max(0, card.frozen - 1);
      if (typeof card.available === 'number') card.available += 1;
      save();
      const cancelled = o.cancelled === true;
      return {
        state: 'failed',
        status: 'failed',
        stage: 'failed',
        cancelled,
        message: (cancelled ? '已取消：' : '认证未通过：') + (o.reason || o.failure_code || ''),
        userMessage: cancelled
          ? '已取消排队，兑换码已自动恢复为未兑换状态。'
          : '本次学生认证未通过，兑换码已自动恢复为未兑换，请更换新的认证链接重新提交。',
      };
    }

    return {
      state: 'review',
      status: String(o.status || 'unknown'),
      stage: 'manual',
      message: `认证通道返回未知状态「${o.status}」${o.reason ? '：' + o.reason : ''}`,
    };
  },
};

module.exports = {
  channel,
  SrdError,
  apiBase,
  setApiBase,
  configured,
  totalQuota,
  refreshQuotas,
  refreshCardQuota,
  adminView,
  addCard,
  updateCard,
  deleteCard,
  cardLedger,
  cancelJob,
  allCards,
  isBlockedPrivateIp,
  _setSleep: (f) => { sleep = f; },
  _setPollWait: (ms) => { pollWait = ms; },
  _clearBatchCache: () => batchCache.clear(),
};
