'use strict';
// 商业版核心业务引擎：兑换码、Token/Cookie/SheerID 解析、订单队列与异步状态机
const crypto = require('crypto');
const { db, save, encrypt, decrypt } = require('./store');
const cfg = require('./config');
const direct = require('./direct');
const channels = require('./channels');
const sheerid = require('./sheerid');

const CATALOG = [
  ['gpt', 'go', 'ChatGPT Go'],
  ['gpt', 'plus', 'ChatGPT Plus'],
  ['gpt', 'plus_half', 'ChatGPT Plus 半价'],
  ['gpt', 'pro_5x', 'ChatGPT Pro 5x'],
  ['gpt', 'pro_20x', 'ChatGPT Pro 20x'],
  ['gpt', 'pro_20x_renew', 'ChatGPT Pro 20x 续费（绑卡）'],
  ['gpt', 'pro_50x', 'ChatGPT Pro 50x'],
  ['gpt', 'credit250', 'Codex 点数 250'],
  ['gpt', 'credit500', 'Codex 点数 500'],
  ['gpt', 'credit1000', 'Codex 点数 1000'],
  ['gpt', 'credit2500', 'Codex 点数 2500'],
  ['gpt', 'credit5000', 'Codex 点数 5000'],
  ['gpt', 'credit25000', 'Codex 点数 25000'],
  ['claude', 'claude_pro', 'Claude Pro'],
  ['claude', 'claude_max_5x', 'Claude Max 5x'],
  ['claude', 'claude_max_20x', 'Claude Max 20x'],
  ['grok', 'grok_plus_monthly', 'Grok Plus 月付'],
  ['grok', 'grok_plus_yearly', 'Grok Plus 年付'],
  ['grok', 'grok_premium_monthly', 'Grok Premium 月付'],
  ['grok', 'grok_premium_yearly', 'Grok Premium 年付'],
  ['grok', 'grok_premium_monthly_half', 'Grok Premium 月付 半价'],
  ['grok', 'grok_super_monthly', 'Grok Super 月付'],
  ['grok', 'grok_super_yearly', 'Grok Super 年付'],
  ['grok', 'grok_super_monthly_half', 'Grok Super 月付 半价'],
  ['grok', 'grok_ultra_monthly', 'Grok Ultra 月付'],
  ['grok', 'grok_ultra_yearly', 'Grok Ultra 年付'],
  ['grok', 'grok_ultra_monthly_half', 'Grok Ultra 月付 半价'],
  ['gemini', 'gemini_student', 'Gemini学生认证'],
].map(([product, key, label]) => ({ product, key, label }));

const PLANS = Object.fromEntries(CATALOG.map((p) => [p.key, p.label]));
const PRODUCT_OF = Object.fromEntries(CATALOG.map((p) => [p.key, p.product]));
const productOf = (plan) => PRODUCT_OF[plan] || 'gpt';
const PRODUCT_NAMES = { gpt: 'ChatGPT', claude: 'Claude', grok: 'Grok', gemini: 'Gemini' };
const COUNTRIES = ['PH', 'US', 'JP', 'CL', 'EG'];

if (!db.settings.routes) {
  db.settings.routes = {
    gpt: { primary: 'zovo', backup: '' },
    grok: { primary: 'zovo', backup: '' },
    claude: { primary: 'zovo', backup: '' },
    gemini: { primary: 'sheerid', backup: '' },
  };
}
if (!db.settings.routes.gemini || db.settings.routes.gemini.primary !== 'sheerid') {
  db.settings.routes.gemini = { primary: 'sheerid', backup: '' };
}
if (!db.settings.paused) db.settings.paused = { claude: false };

const isPaused = (plan) => !!db.settings.paused[productOf(plan)];
const PAUSE_MSG = (plan) => `${PRODUCT_NAMES[productOf(plan)]} 暂停服务，请联系卖家。`;

function routeFor(plan) {
  const prod = productOf(plan);
  const r = db.settings.routes[prod] || {};
  const list = [r.primary, r.backup].filter(Boolean).filter((n, i, a) => a.indexOf(n) === i);
  const isReady = (n) => {
    const ch = channels.get(n);
    return ch.name === n && ch.supports(plan) && ch.configured() && !ch.disabled();
  };
  const ok = list.filter(isReady);
  if (ok.length) return ok;
  if (prod === 'gemini') return mode() !== 'live' ? ['sheerid'] : [];
  if (mode() !== 'live') return ['zovo'];
  const primaryCh = r.primary ? channels.get(r.primary) : null;
  if ((!primaryCh || !primaryCh.supports(plan)) && isReady('zovo')) return ['zovo'];
  return [];
}

const country = () => (COUNTRIES.includes(db.settings.payment_country) ? db.settings.payment_country : 'PH');
const now = () => new Date().toISOString();
const mode = () => db.settings.mode || cfg.MODE;

class Biz extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() {
  const bytes = crypto.randomBytes(16);
  let s = '';
  for (let i = 0; i < 16; i++) s += ALPHABET[bytes[i] % 32];
  return 'CDK-' + s.match(/.{4}/g).join('-');
}
const normCode = (c) => String(c || '').trim().toUpperCase().replace(/\s+/g, '');

function generateCdks({ plan, count, note = '', expire_days = 0 }) {
  if (!plan || !Object.hasOwn(PLANS, plan)) throw new Biz('invalid_plan', '套餐不存在');
  if (isPaused(plan)) throw new Biz('product_paused', `${PRODUCT_NAMES[productOf(plan)]} 已在「系统设置」里暂停，不能生成兑换码。`);
  count = Math.floor(Number(count));
  if (!(count >= 1 && count <= 1000)) throw new Biz('invalid_count', '数量需在 1–1000 之间');
  const batch = 'B' + Date.now().toString(36).toUpperCase();
  const days = Number(expire_days) || 0;
  const expires_at = days > 0 ? new Date(Date.now() + days * 86400e3).toISOString() : null;
  const codes = [];
  while (codes.length < count) {
    const code = newCode();
    if (Object.hasOwn(db.cdks, code)) continue;
    db.cdks[code] = { code, plan, status: 'unused', batch, note: String(note).slice(0, 100), created_at: now(), expires_at, job_id: null };
    codes.push(code);
  }
  save();
  return { batch, codes };
}

function getCdk(code) {
  const k = normCode(code);
  const c = k && Object.hasOwn(db.cdks, k) ? db.cdks[k] : null;
  if (!c) return null;
  if (c.status === 'unused' && c.expires_at && c.expires_at < now()) {
    c.status = 'expired';
    save();
  }
  return c;
}

function cdkPublic(c) {
  const job = c.job_id && Object.hasOwn(db.jobs, c.job_id) ? db.jobs[c.job_id] : null;
  return {
    redeem_code: c.code,
    plan: c.plan,
    plan_label: PLANS[c.plan],
    product: productOf(c.plan),
    status: c.status,
    expires_at: c.expires_at,
    redeemed_at: c.redeemed_at || null,
    disabled_at: c.disabled_at || null,
    job_status: job ? job.status : null,
    account: job ? job.email_masked : null,
  };
}

function preview(code) {
  const c = getCdk(code);
  if (!c) return { ok: false, error_code: 'invalid_redeem_code', message: '兑换码不正确，请粘贴完整兑换码，检查有没有少复制一段或多空格。' };
  if (isPaused(c.plan) && c.status === 'unused') return { ok: false, error_code: 'product_paused', message: PAUSE_MSG(c.plan), ...cdkPublic(c) };
  const msg = {
    locked: '这个兑换码正在处理中，请稍后再查看。',
    redeemed: '这个兑换码已经使用过了。',
    disabled: '这个兑换码暂时不可用，请联系卖家确认。',
    expired: '这个兑换码已经过期，请联系卖家更换。',
  }[c.status];
  return { ok: c.status === 'unused', error_code: msg ? 'redeem_code_' + c.status : undefined, message: msg || '', ...cdkPublic(c) };
}

function disableCdk(code, byAdmin = false) {
  const c = getCdk(code);
  if (!c) throw new Biz('invalid_redeem_code', '兑换码不正确。');
  if (c.status !== 'unused') throw new Biz('not_unused', '只有未使用的兑换码可以停用。');
  c.status = 'disabled';
  c.disabled_at = now();
  c.disabled_by = byAdmin ? 'admin' : 'user';
  save();
  return cdkPublic(c);
}

function jwtClaims(tok) {
  const parts = String(tok || '').replace(/^Bearer\s+/i, '').split('.');
  if (parts.length !== 3) return null;
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
}
function slim(session, fallbackEmail = '') {
  const out = { ...session };
  if (!out.accessToken && session.access_token) out.accessToken = session.access_token;
  if (!out.sessionToken && session.session_token) out.sessionToken = session.session_token;
  if (fallbackEmail && (!out.user || typeof out.user !== 'object' || !out.user.email)) {
    out.user = { ...(out.user && typeof out.user === 'object' ? out.user : {}), email: fallbackEmail };
  }
  if (JSON.stringify(out).length > 95000) {
    const keep = new Set(['user', 'expires', 'account', 'accessToken', 'sessionToken', 'authProvider', 'statsigContext', 'clientContext', 'deviceId', 'oaiDeviceId']);
    for (const k of Object.keys(out)) {
      if (!keep.has(k) && JSON.stringify(out[k]).length > 4096) delete out[k];
    }
  }
  return out;
}
function extractJsonObject(raw) {
  if (raw.startsWith('{')) return raw;
  const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) {
    const sub = raw.slice(start, end + 1);
    try {
      const p = JSON.parse(sub);
      if (p && typeof p === 'object' && !Array.isArray(p) && (p.sessionToken || p.session_token || p.accessToken || p.access_token || p.user)) return sub;
    } catch {}
  }
  return raw;
}
function parseToken(raw) {
  raw = extractJsonObject(String(raw || '').replace(/^\uFEFF/, '').trim());
  if (!raw) throw new Biz('token_missing', '请先粘贴 ChatGPT Token。');
  if (raw.length > 600000) throw new Biz('token_invalid', 'Token 内容过长，请重新复制。');

  if (raw.startsWith('{')) {
    let session;
    try { session = JSON.parse(raw); } catch {
      throw new Biz('token_invalid', 'Token 内容不完整，请在 Token 页面按 Ctrl+A 全选后重新复制。');
    }
    if (!session || typeof session !== 'object' || Array.isArray(session)) {
      throw new Biz('token_invalid', 'Token 内容格式不正确，请在 Token 页面全选复制完整 JSON。');
    }
    const access = String(session.accessToken || session.access_token || '').trim();
    const hasSession = !!(String(session.sessionToken || session.session_token || '').trim());
    if (!access && !hasSession) throw new Biz('token_invalid', '没有找到登录信息，请确认已登录 ChatGPT 后重新打开 Token 页面复制。');
    const claims = jwtClaims(access) || {};
    if (!hasSession && claims.exp && claims.exp * 1000 < Date.now()) {
      throw new Biz('token_expired', 'ChatGPT Token 已过期。请重新打开 Token 页面复制最新内容，然后尽快提交。');
    }
    const jwtEmail = (claims['https://api.openai.com/profile'] || {}).email || '';
    const sessEmail = (session.user && session.user.email) || '';
    if (jwtEmail && sessEmail && jwtEmail.toLowerCase() !== sessEmail.toLowerCase()) {
      throw new Biz('token_email_mismatch', 'Token 内容里的邮箱和实际识别到的账号不一致。请重新复制最新内容，避免充错账号。');
    }
    const finalEmail = jwtEmail || sessEmail;
    return {
      credential: { mode: 'session', session: JSON.stringify(slim(session, finalEmail)) },
      full: !!(access && hasSession),
      email: finalEmail,
      plan: String((session.account && session.account.planType) || (claims['https://api.openai.com/auth'] || {}).chatgpt_plan_type || 'unknown').toLowerCase(),
      expires_at: session.expires || (claims.exp ? new Date(claims.exp * 1000).toISOString() : null),
    };
  }

  const claims = jwtClaims(raw);
  if (claims) {
    if (claims.exp && claims.exp * 1000 < Date.now()) throw new Biz('token_expired', 'ChatGPT Token 已过期。请重新打开 Token 页面复制最新内容。');
    return {
      credential: { mode: 'access_token', accessToken: raw.replace(/^Bearer\s+/i, '') },
      full: false,
      email: (claims['https://api.openai.com/profile'] || {}).email || '',
      plan: String((claims['https://api.openai.com/auth'] || {}).chatgpt_plan_type || 'unknown').toLowerCase(),
      expires_at: claims.exp ? new Date(claims.exp * 1000).toISOString() : null,
    };
  }
  if (/^[A-Za-z0-9_\-.]{200,}$/.test(raw)) return { credential: { mode: 'session_cookie', session: raw }, full: false, email: '', plan: 'unknown', expires_at: null };
  throw new Biz('token_invalid', 'ChatGPT Token 无效。请重新打开 Token 页面，全选复制全部内容后粘贴。');
}
const NEED_FULL = '请粘贴 Token 页面的全部内容（按 Ctrl+A 全选再复制），需同时包含 accessToken 和 sessionToken。';

function parseSheerId(raw) {
  raw = String(raw || '').trim();
  if (!raw) throw new Biz('token_missing', '请先粘贴 SheerID 学生认证链接。');
  if (/[\r\n]/.test(raw) || (raw.match(/https?:\/\//gi) || []).length > 1) {
    throw new Biz('token_invalid', '每次只能提交一条认证链接，请勿一次粘贴多条。');
  }
  if (raw.length > 4096) throw new Biz('token_invalid', '认证链接过长（最多 4096 字符），请只复制完整认证网址。');
  if (/^[0-9a-fA-F]{24}$/.test(raw)) {
    throw new Biz('token_invalid', '不要只粘贴 24 位认证编号，请复制浏览器地址栏里 https://services.sheerid.com/verify/... 开头的完整链接。');
  }
  let u;
  try { u = new URL(raw); } catch {
    throw new Biz('token_invalid', '认证链接格式不正确，请粘贴 https://services.sheerid.com/verify/.../?verificationId=... 开头的完整网址。');
  }
  if (u.protocol !== 'https:' || u.host.toLowerCase() !== 'services.sheerid.com' || u.username || u.password) {
    throw new Biz('token_invalid', '这不是 SheerID 认证链接。请先在 Gemini 学生优惠页点击「Verify eligibility（验证资格）」，跳转到 services.sheerid.com 后再复制地址栏的完整链接（不支持短链接）。');
  }
  const pm = u.pathname.match(/^\/verify\/([0-9a-fA-F]{24})\/?$/);
  const vid = u.searchParams.get('verificationId') || '';
  if (!pm || !/^[0-9a-fA-F]{24}$/.test(vid)) {
    throw new Biz('token_invalid', '链接缺少 24 位项目标识或 verificationId 参数。请复制浏览器地址栏里的完整链接，确认没有少复制后半段。');
  }
  if (!u.pathname.endsWith('/')) u.pathname = `/verify/${pm[1]}/`;
  const cleanUrl = u.toString();
  return {
    full: true,
    email: 'vid:' + vid.toLowerCase(),
    plan: 'sheerid',
    expires_at: null,
    credential: { mode: 'sheerid', url: cleanUrl, vid: vid.toLowerCase() },
  };
}

function parseCredential(raw, product) {
  if (product === 'gpt') return parseToken(raw);
  if (product === 'gemini') return parseSheerId(raw);
  raw = String(raw || '').trim();
  const name = PRODUCT_NAMES[product];
  if (!raw) throw new Biz('token_missing', `请先粘贴 ${name} 登录凭证。`);
  if (raw.length > 30000) throw new Biz('token_invalid', '内容过长，请只复制要求的那一项。');
  const base = { full: true, email: '', plan: 'unknown', expires_at: null };
  if (product === 'claude') {
    const m = raw.match(/sk-ant-[A-Za-z0-9_\-]{20,}/);
    if (!m) throw new Biz('token_invalid', '没有找到 Claude 的 sessionKey。请复制 claude.ai Cookie 里 sessionKey 的值（sk-ant- 开头）。');
    return { ...base, credential: { mode: 'session', session: m[0] } };
  }
  const oneLine = raw.replace(/\s*\n\s*/g, ' ');
  if (/(^|[;\s])sso=[^;\s]+/.test(oneLine)) return { ...base, credential: { mode: 'session', session: oneLine } };
  if (/^eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+$/.test(raw)) return { ...base, credential: { mode: 'session', session: raw } };
  throw new Biz('token_invalid', '没有找到 Grok 的 sso。请复制 grok.com Cookie 里名为 sso 的值（eyJ 开头），不要复制 cf_clearance 或 x-userid。');
}

const planLabel = (p) => ({ free: '免费版', go: 'ChatGPT Go', plus: 'ChatGPT Plus', pro: 'ChatGPT Pro', promax: 'ChatGPT Pro', team: 'Team', sheerid: 'SheerID 认证链接', unknown: '未知' }[p] || p);
function maskEmail(e) {
  if (!e) return '';
  if (e.startsWith('vid:')) return '认证号 ' + e.slice(4, 16);
  const [u = '', d = ''] = String(e).split('@');
  if (!u) return '*@' + d;
  return (u.length <= 2 ? u[0] + '*' : u.slice(0, 2) + '***' + u.slice(-1)) + '@' + d;
}
function alreadySatisfied(current, target) {
  if (productOf(target) !== 'gpt') return false;
  if (['plus', 'go', 'plus_half'].includes(target)) return ['plus', 'pro', 'promax'].includes(current) || (target === 'go' && current === 'go');
  return false;
}

async function tokenCheck(raw, code) {
  const c = code ? getCdk(code) : null;
  const product = c ? productOf(c.plan) : 'gpt';
  const t = parseCredential(raw, product);
  if (product === 'gemini') {
    const busy = Object.values(db.jobs).find((j) => j.email && j.email === t.email && ['queued', 'running'].includes(j.status));
    if (busy) throw new Biz('account_busy', '这条认证链接正在处理中，请勿重复提交，可用原兑换码查询进度。', 409);
    const doneBefore = Object.values(db.jobs).some((j) => j.email && j.email === t.email && j.status === 'succeeded');
    return {
      ok: true,
      email: maskEmail(t.email),
      plan: 'sheerid',
      plan_label: 'SheerID 认证链接',
      product: 'gemini',
      expires_at: null,
      verified: true,
      already_subscribed: doneBefore,
    };
  }
  const out = { ok: true, email: t.email, plan: t.plan, expires_at: t.expires_at, verified: false };
  if (mode() === 'live') {
    if (!t.full) throw new Biz('token_need_full', NEED_FULL);
    if (channels.get('zovo').configured()) {
      try {
        const r = await direct.live.check(t.credential, c ? c.plan : undefined, country(), product);
        out.email = r.email || out.email;
        out.plan = r.plan !== 'unknown' ? r.plan : out.plan;
        out.verified = true;
        const half = (r.promotions || {}).plus_half;
        if (c && c.plan === 'plus_half' && half && half.eligible === false) {
          out.half_ineligible = true;
          out.warning = '这个账号没有 Plus 半价资格，无法使用半价兑换码。请换一个有半价资格的账号（可先在「Plus 半价」页查询）。';
        } else if (c && product === 'grok' && /_half$/.test(c.plan)) {
          const base = c.plan.replace(/^grok_/, '').replace(/_half$/, '');
          const pr = (r.promotions || {})[base] || (r.promotions || {})[c.plan.replace(/^grok_/, '')];
          if (pr && pr.eligible === false) {
            out.half_ineligible = true;
            out.warning = '这个 Grok 账号当前没有首月半价优惠，无法使用半价兑换码。请换号或改用普通档兑换码。';
          }
        } else if (c && (r.blocking_reason || r.quote_error)) {
          out.warning = '这个账号当前可能无法完成本次升级，提交后如未成功兑换码会自动恢复。';
        }
      } catch (e) {
        if (e.errorCode === 'GPT_PLAN_ALREADY_ACTIVE') out.force_already = true;
        else if (e.status >= 400 && e.status < 500 && e.status !== 429 && e.status !== 401 && e.status !== 403 && e.status !== 409) {
          throw new Biz('token_rejected', direct.userMsg(e.errorCode));
        }
      }
    }
  }
  out.plan_label = product !== 'gpt' && out.plan === 'unknown' ? `${PRODUCT_NAMES[product]} 账号` : planLabel(out.plan);
  out.product = product;
  out.already_subscribed = !!out.force_already || (c ? alreadySatisfied(out.plan, c.plan) : false);
  delete out.force_already;
  return out;
}

async function halfCheck(raw) {
  const t = parseToken(raw);
  const out = { email: t.email, plan: t.plan, plan_label: planLabel(t.plan), eligible: null, demo: false };
  if (mode() !== 'live') {
    return { ...out, demo: true, eligible: true, discount_percent: 50, amount: 491.07, list_amount: 982.14, currency: 'PHP', message: '（演示模式）这是示例结果，切换正式模式后才会查询真实资格。' };
  }
  if (!t.full) throw new Biz('token_need_full', NEED_FULL);
  let r;
  try { r = await direct.live.check(t.credential, 'plus_half', country(), 'gpt'); } catch (e) {
    if (e.errorCode === 'GPT_PLAN_ALREADY_ACTIVE') return { ...out, eligible: false, already: true, message: '这个账号已经是 Plus 或更高套餐，不需要再开通。' };
    if (e.status >= 400 && e.status < 500 && ![401, 403, 409, 429].includes(e.status)) throw new Biz('token_rejected', direct.userMsg(e.errorCode));
    throw new Biz('busy', '资格查询暂时不可用，请稍后重试。', 503);
  }
  const p = (r.promotions || {}).plus_half || {};
  const minor = (v) => (typeof v === 'number' ? Math.round(v) / 100 : null);
  return {
    ...out,
    email: r.email || out.email,
    plan: r.plan !== 'unknown' ? r.plan : out.plan,
    plan_label: planLabel(r.plan !== 'unknown' ? r.plan : out.plan),
    eligible: p.eligible === true ? true : p.eligible === false ? false : null,
    discount_percent: p.discount_percent || null,
    amount: minor(p.amount_minor),
    list_amount: minor(p.list_amount_minor),
    currency: p.currency || '',
    message: p.eligible === true ? '官方返回：这个账号可以使用 Plus 半价活动。'
      : p.eligible === false ? '官方返回：这个账号当前没有可用的 Plus 半价活动。'
      : '官方这次没有给出结论，请稍后再查一次。',
  };
}

function stats() {
  const day = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  const days = [];
  for (let i = 6; i >= 0; i--) days.push(new Date(Date.now() - i * 86400e3).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }));
  const trend = Object.fromEntries(days.map((d) => [d, { date: d, submitted: 0, succeeded: 0, failed: 0 }]));
  const jobs = Object.values(db.jobs);
  const status = { succeeded: 0, failed: 0, running: 0, manual_review: 0 };
  for (const j of jobs) {
    const t = trend[day(j.created_at)];
    if (t) { t.submitted++; if (j.status === 'succeeded') t.succeeded++; if (j.status === 'failed') t.failed++; }
    if (j.status in status) status[j.status]++; else status.running++;
  }
  const today = trend[days[6]], yest = trend[days[5]];
  const todayJobs = jobs.filter((j) => day(j.created_at) === days[6]);
  const unused = {};
  for (const c of Object.values(db.cdks)) if (getCdk(c.code).status === 'unused') unused[c.plan] = (unused[c.plan] || 0) + 1;
  const alerts = jobs.filter((j) => j.status === 'manual_review' || (j.status === 'failed' && Date.now() - new Date(j.updated_at) < 3 * 86400e3))
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1)).slice(0, 6)
    .map((j) => ({ job_id: j.id, status: j.status, plan_label: PLANS[j.plan], email: j.email_masked, at: j.updated_at, detail: j.detail || j.message || '' }));
  const alerts_extra = [];
  for (const [n, v] of Object.entries(db.settings.channel_off || {})) alerts_extra.push({ level: 'bad', icon: 'alert', title: `${channels.NAMES[n] || n} 通道已自动停用`, text: v.reason + '。处理好后到「系统设置」恢复' });
  for (const [p, v] of Object.entries(db.settings.paused || {})) if (v) alerts_extra.push({ level: 'warn', icon: 'ban', title: `${PRODUCT_NAMES[p]} 已暂停`, text: '买家兑换会提示联系卖家；到「系统设置」可恢复' });
  const srd = sheerid.totalQuota();
  if (srd.cards_invalid > 0) alerts_extra.push({ level: 'bad', icon: 'alert', title: `${srd.cards_invalid} 张学生认证次卡密钥失效`, text: '请到「学生认证通道」页更换或停用失效卡片' });
  if (srd.configured && srd.available !== null && srd.available < 10) {
    alerts_extra.push({ level: srd.available === 0 ? 'bad' : 'warn', icon: 'sparkles', title: `学生认证次数${srd.available === 0 ? '已用完' : '偏低'}`, text: `当前剩余 ${srd.available} 次，可到「学生认证通道」页提前添加新卡密钥备用` });
  }
  const done = today.succeeded + today.failed;
  return {
    trend: days.map((d) => trend[d]),
    today: { submitted: today.submitted, yesterday: yest.submitted, succeeded: today.succeeded, success_rate: done ? today.succeeded / done : null, created: todayJobs.filter((j) => j.upstream_id).length },
    status,
    unused,
    alerts,
    alerts_extra,
  };
}

function log(job, stage, level, message) {
  job.logs.push({ id: job.logs.length + 1, ts: now(), stage, level, message });
  if (job.logs.length > 300) job.logs.splice(0, job.logs.length - 300);
  job.stage = stage;
  job.updated_at = now();
  save();
}

function submit({ redeem_code, chatgpt_token, force, ack }) {
  if (db.settings.maintenance.enabled) throw new Biz('maintenance', db.settings.maintenance.message || '系统维护中，请稍后使用。', 503);
  const c = getCdk(redeem_code);
  if (!c) throw new Biz('invalid_redeem_code', '兑换码不正确，请粘贴完整兑换码。');
  if (c.status !== 'unused') throw new Biz('redeem_code_' + c.status, '这个兑换码正在处理、已经使用或暂时不可用。', 409);
  const prod = productOf(c.plan);
  if (prod === 'claude' && ack !== true) throw new Biz('ack_required', '请先阅读并勾选 Claude 充值须知（需完成 KYC；只质保订阅、不保封号）。');
  if (isPaused(c.plan)) throw new Biz('product_paused', PAUSE_MSG(c.plan), 409);
  const t = parseCredential(chatgpt_token, prod);
  if (mode() === 'live' && !t.full) throw new Biz('token_need_full', NEED_FULL);
  if (alreadySatisfied(t.plan, c.plan) && !force) {
    throw new Biz('already_subscribed', '检测到这个账号当前已经满足目标方案，如仍要继续升级，请先勾选确认。', 409);
  }
  if (prod === 'gemini' && !force && Object.values(db.jobs).some((j) => j.email && j.email === t.email && j.status === 'succeeded')) {
    throw new Biz('already_subscribed', '这条认证链接之前已经认证通过了，如仍要继续提交，请先勾选确认。', 409);
  }
  const normEmail = t.email ? t.email.toLowerCase() : '';
  const busy = normEmail && Object.values(db.jobs).find((j) => j.email && j.email.toLowerCase() === normEmail && ['queued', 'running'].includes(j.status));
  if (busy) throw new Biz('account_busy', prod === 'gemini' ? '这条认证链接已有任务正在处理，请等待当前任务结束后再提交。' : '这个账号已有升级任务正在处理，请等待当前任务结束后再提交。', 409);

  const routes = routeFor(c.plan);
  if (mode() === 'live' && !routes.length) throw new Biz('channel_unavailable', '这个套餐暂时无法开通，请稍后再试或联系卖家。兑换码没有被使用。', 409);
  const id = 'J' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(3).toString('hex').toUpperCase();
  const job = {
    id,
    lookup_token: crypto.randomBytes(18).toString('base64url'),
    redeem_code: c.code,
    plan: c.plan,
    email: t.email,
    email_masked: maskEmail(t.email),
    status: 'queued',
    stage: 'queue',
    mode: mode(),
    channel: routes[0] || (prod === 'gemini' ? 'sheerid' : 'zovo'),
    message: '',
    token_enc: encrypt(JSON.stringify(t.credential)),
    upstream_id: null,
    attempts: 0,
    logs: [],
    created_at: now(),
    updated_at: now(),
    finished_at: null,
  };
  db.jobs[id] = job;
  c.status = 'locked';
  c.job_id = id;
  log(job, 'queue', 'info', prod === 'gemini' ? '已提交学生认证，兑换码已锁定，正在排队。' : '已提交升级，兑换码已锁定，正在排队。');
  kick();
  return { job_id: id, lookup_token: job.lookup_token };
}

const PHASE = { queue: 0, claim: 1, account: 1, srd_queued: 1, checkout: 2, card: 2, retry: 2, verify: 2, reconcile: 2, manual: 2, cancel: 2, srd_sending: 2, srd_processing: 3, plus_paid: 3, completed: 3, finalize: 3 };
function phaseOf(j) {
  if (j.status === 'succeeded') return 4;
  if (j.status === 'queued') return 0;
  if (['failed', 'manual_review'].includes(j.status) && typeof j.fail_phase === 'number') return j.fail_phase;
  return PHASE[j.stage] ?? 2;
}
function jobPublic(j) {
  return {
    job_id: j.id,
    status: j.status,
    phase: phaseOf(j),
    verifying: false,
    can_cancel: !!(j.can_cancel && ['queued', 'running'].includes(j.status)),
    cancelled: !!j.cancelled,
    redirect_url: j.status === 'succeeded' && j.redirect_url ? j.redirect_url : '',
    product: productOf(j.plan),
    plan: j.plan,
    plan_label: PLANS[j.plan],
    account: j.email_masked,
    message: ['failed', 'manual_review'].includes(j.status) ? j.message : '',
    created_at: j.created_at,
    updated_at: j.updated_at,
    finished_at: j.finished_at,
  };
}
function safeTokenEq(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
function getJob(id, lookupToken) {
  const j = id && Object.hasOwn(db.jobs, id) ? db.jobs[id] : null;
  if (!j || !lookupToken || !safeTokenEq(j.lookup_token, lookupToken)) throw new Biz('not_found', '订单不存在。', 404);
  return j;
}
function jobLookup(code) {
  const c = getCdk(code);
  if (!c) throw new Biz('invalid_redeem_code', '兑换码不正确。', 404);
  if (!c.job_id || !Object.hasOwn(db.jobs, c.job_id)) throw new Biz('no_job', '这个兑换码还没有提交升级。', 404);
  const j = db.jobs[c.job_id];
  return { job_id: j.id, lookup_token: j.lookup_token };
}

function finish(job, result, message, userMessage) {
  if (['succeeded', 'failed'].includes(job.status)) return;
  if (result !== 'succeeded' && typeof job.fail_phase !== 'number') {
    job.fail_phase = Math.max(1, PHASE[job.stage] ?? 2);
  }
  const ch = job.mode === 'live' && channels.get(job.channel || 'zovo');
  if (ch && ch.finalize) { try { ch.finalize(job, result); } catch (e) { console.error('finalize', e.message); } }
  if (result !== 'manual_review') { job.can_cancel = false; }
  const c = Object.hasOwn(db.cdks, job.redeem_code) ? db.cdks[job.redeem_code] : null;
  const defaultFailMsg = productOf(job.plan) === 'gemini' ? '本次认证未完成，未扣除兑换码，请检查链接后重试。' : '本次升级未完成，未产生扣款，请稍后重试。';
  job.status = result;
  job.message = userMessage || (result === 'succeeded' ? (message || '') : result === 'failed' ? defaultFailMsg : '处理结果待核查，兑换码保持锁定，请勿重复提交并联系卖家确认。');
  job.detail = message || userMessage || '';
  if (result === 'succeeded') {
    if (c) { c.status = 'redeemed'; c.redeemed_at = now(); }
    log(job, 'finalize', 'success', '已完成。' + (message || ''));
  } else if (result === 'failed') {
    if (c && c.status === 'locked') c.status = 'unused';
    log(job, 'finalize', 'error', '未完成：' + (job.detail || job.message) + ' 兑换码已恢复为未兑换。');
  } else {
    log(job, 'manual', 'warn', '结果待核查：' + (job.detail || '请后台核实') + '，兑换码保持锁定。');
  }
  if (result !== 'manual_review') {
    job.token_enc = null;
    job.rt = job.pt = job.pf = null;
    job.finished_at = now();
  }
  save();
}

function resolve(id, result, note) {
  const j = id && Object.hasOwn(db.jobs, id) ? db.jobs[id] : null;
  if (!j) throw new Biz('not_found', '订单不存在', 404);
  if (!['manual_review', 'queued', 'running'].includes(j.status)) throw new Biz('bad_state', '该订单已有最终结果');
  if (!['succeeded', 'failed'].includes(result)) throw new Biz('bad_result', '结果只能是成功或失败');
  j.status = 'manual_review';
  const msg = '管理员已核查：' + (note || (result === 'succeeded' ? '确认到账' : '确认未扣款'));
  finish(j, result, msg, result === 'failed' ? '经核查本次未扣款，兑换码已恢复可用。' : '');
  return jobPublic(j);
}

async function doCancelJob(j) {
  if (j.channel !== 'sheerid') throw new Biz('unsupported', '该通道订单不支持自助取消');
  if (!['queued', 'running'].includes(j.status)) throw new Biz('bad_state', '该订单已结束或不可取消');
  if (j.mode !== 'live') {
    j.cancelled = true;
    finish(j, 'failed', '（演示模式）已取消排队', '已取消排队，兑换码已自动恢复为未兑换状态。');
    return { ok: true, outcome: 'cancelled', job: jobPublic(j) };
  }
  try {
    const r = await sheerid.cancelJob(j, { finish, log, save });
    return { ...r, job: jobPublic(j) };
  } catch (e) {
    throw new Biz('cancel_failed', e.message || '暂时无法取消该订单', 409);
  }
}
async function cancelJob(id, lookupToken) { return await doCancelJob(getJob(id, lookupToken)); }
async function adminCancelJob(id) {
  const j = id && Object.hasOwn(db.jobs, id) ? db.jobs[id] : null;
  if (!j) throw new Biz('not_found', '订单不存在', 404);
  return await doCancelJob(j);
}

const running = new Set();
const CONCURRENCY = 3;
function kick() {
  setImmediate(() => {
    for (const j of Object.values(db.jobs)) {
      if (running.size >= CONCURRENCY) break;
      if (['queued', 'running'].includes(j.status) && !running.has(j.id)) {
        running.add(j.id);
        runJob(j).catch((e) => finish(j, 'manual_review', '内部错误：' + e.message)).finally(() => { running.delete(j.id); kick(); });
      }
    }
  });
}

async function runJob(job) {
  const chan = () => (job.mode === 'live' ? channels.get(job.channel || 'zovo') : direct.mock);
  let exec = chan();
  const interval = direct.pollIntervalMs(job.mode);
  const makeCtx = () => ({ cdk: db.cdks[job.redeem_code], product: productOf(job.plan), log: (st, lv, m) => log(job, st, lv, m), save, country: country() });

  if (!job.upstream_id) {
    let credential;
    try { credential = JSON.parse(decrypt(job.token_enc)); } catch {
      return finish(job, 'failed', '提交信息读取失败，请重新获取 Token 后重试。', '提交信息读取失败，请重新获取 Token 后重试。');
    }
    job.status = 'running';
    log(job, 'claim', 'info', '已接单，正在准备处理' + (job.mode === 'mock' ? '（演示模式）' : '') + '。');
    for (;;) {
      try {
        const r = await exec.create(job, credential, makeCtx());
        job.upstream_id = r.orderId;
        log(job, 'checkout', 'info', '订单创建成功，等待处理结果。');
        break;
      } catch (e) {
        if (!(e instanceof direct.StepError)) throw e;
        if (e.review) return finish(job, 'manual_review', e.message);
        const next = job.mode === 'live' && e.failover && !job.failed_over ? routeFor(job.plan).find((n) => n !== job.channel) : null;
        if (next) {
          log(job, 'retry', 'warn', `${channels.NAMES[job.channel]} 暂时不能处理（${e.message}），改走 ${channels.NAMES[next]}。`);
          job.failed_over = job.channel; job.channel = next; exec = chan(); save();
          continue;
        }
        return finish(job, 'failed', e.message, e.userMessage);
      }
    }
  }

  const deadline = Date.now() + 60 * 60e3;
  let last = '';
  let errors = 0;
  while (Date.now() < deadline) {
    await direct.sleep(interval);
    if (!['queued', 'running'].includes(job.status)) return;
    let r;
    try { r = await exec.poll(job, makeCtx()); errors = 0; } catch (e) {
      if (++errors >= 40) return finish(job, 'manual_review', '多次查询订单状态失败：' + e.message);
      continue;
    }
    if (r.state === 'succeeded') {
      if (r.redirect_url) job.redirect_url = r.redirect_url;
      return finish(job, 'succeeded', r.message);
    }
    if (r.state === 'failed') {
      if (r.cancelled) job.cancelled = true;
      return finish(job, 'failed', r.message, r.userMessage || '本次升级未完成，未产生扣款，请稍后重试。');
    }
    if (r.state === 'review') return finish(job, 'manual_review', r.message);
    const key = r.status + '/' + r.stage;
    if (key !== last) {
      last = key;
      log(job, r.stage || r.status, 'info', '处理中：' + (STAGES[r.stage] || STAGES[r.status] || r.stage || r.status));
    }
  }
  finish(job, 'manual_review', '等待结果超时');
}

const STAGES = {
  queued: '排队中', awaiting_card: '准备支付卡片', cdk_accepted: '订单已受理', funding_pending: '准备支付资金', dispatching: '分配处理节点',
  running: '正在处理支付', requires_action: '银行验证', verify: '银行安全验证', reconcile: '核对支付结果', retry: '换卡重试', processing: '正在处理支付', submitted: '已提交', pending: '等待支付结果', plus_paid: '支付成功，确认套餐状态', completed: '已完成',
  srd_queued: '排队等待认证', srd_sending: '提交认证资料', srd_processing: '等待官方审核', cancel: '正在取消排队',
};

const seenEventIds = new Set();
function onWebhook(evt) {
  if (!evt || typeof evt !== 'object') return;
  if (evt.timestamp !== undefined && evt.timestamp !== null) {
    const rawTs = Number(evt.timestamp);
    const tsMs = rawTs > 1e12 ? rawTs : rawTs * 1000;
    if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 15 * 60e3) return;
  }
  const eid = evt.event_id || evt.id ? String(evt.event_id || evt.id) : '';
  if (eid) {
    if (seenEventIds.has(eid)) return;
    if (seenEventIds.size >= 5000) seenEventIds.delete(seenEventIds.values().next().value);
    seenEventIds.add(eid);
  }
  db.events.unshift({ ts: now(), type: evt.type || evt.event || '', body: JSON.stringify(evt).slice(0, 2000) });
  db.events.length = Math.min(db.events.length, 200);
  save();
  const type = String(evt.type || '');
  if (!['gpt_direct.completed', 'gpt_direct.failed', 'gpt_direct.cancelled'].includes(type)) return;
  const job = Object.values(db.jobs).find((j) => (evt.order_id && j.upstream_id === String(evt.order_id)) || (evt.client_request_id && j.id === evt.client_request_id));
  if (!job || job.mode !== 'live' || !['queued', 'running', 'manual_review'].includes(job.status)) return;
  const r = direct.interpret(evt);
  if (r.state === 'succeeded') finish(job, 'succeeded', '卡台回调确认完成');
  else if (r.state === 'failed') finish(job, 'failed', r.message, '本次升级未完成，未产生扣款，请稍后重试。');
  else if (r.state === 'review' && job.status !== 'manual_review') finish(job, 'manual_review', r.message);
}

module.exports = {
  PLANS, CATALOG, productOf, routeFor, isPaused, COUNTRIES, country, Biz, mode, normCode, generateCdks, getCdk, cdkPublic, preview, disableCdk,
  parseToken, tokenCheck, halfCheck, stats, planLabel, submit, jobPublic, getJob, jobLookup, resolve, cancelJob, adminCancelJob, onWebhook, kick,
};
