'use strict';
// 直充执行器（按 ZovoCard CDK 兑换链路实现幂等发码、预检、建单与状态轮询）
const zovo = require('./zovo');
const cfg = require('./config');

let sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class StepError extends Error {
  constructor(message, { review = false, code = '', userMessage = '', failover = false } = {}) {
    super(message);
    this.review = review;
    this.failover = failover;
    this.code = code;
    this.userMessage = userMessage;
  }
}

const USER_MSG = {
  GPT_SESSION_INVALID: 'ChatGPT Token 无效或已过期。请重新打开 Token 页面复制最新内容，然后尽快提交。',
  SESSION_REQUIRED: 'ChatGPT Token 无效或已过期。请重新打开 Token 页面复制最新内容，然后尽快提交。',
  GPT_SESSION_EXPIRED: '账号登录信息已失效，请重新登录 ChatGPT 获取最新 Token 后重试。',
  GPT_SESSION_FORMAT_INVALID: 'Token 内容不完整，请在 Token 页面全选后重新复制。',
  GPT_ACCESS_TOKEN_UNSUPPORTED: '请粘贴 Token 页面的全部内容，而不是只复制其中的 accessToken。',
  GPT_PLAN_ALREADY_ACTIVE: '这个账号已经是当前方案，本次无需重复升级。',
  PRECHECK_REJECTED: '当前账号暂时无法完成本次升级，请换号或稍后重试。',
  GPT_CREDIT_REQUIRES_SUBSCRIPTION: '该账号需要先有生效中的订阅才能使用此兑换码。',
  GPT_RENEW_TARGET_NOT_PRO: '当前账号方案与目标不匹配，本次未继续处理。',
  GPT_RENEW_SUBSCRIPTION_EXPIRED: '当前账号方案与目标不匹配，本次未继续处理。',
  GPT_PRICE_UNCONFIRMED: '当前服务繁忙，暂时无法完成本次升级，请稍后重试。',
  CLAUDE_SESSION_INVALID: 'Claude 登录凭证无效或已过期，请重新登录 claude.ai 后复制最新的 sessionKey。',
  DIRECT_PRODUCT_DISABLED: '该产品暂时停售，请稍后再试或联系卖家。',
  GPT_PREFLIGHT_RATE_LIMITED: '提交太频繁了，请稍等一分钟再试。',
  half_price_ineligible: '这个账号没有半价资格，本次未产生任何扣款，请换号重试。',
};
const userMsg = (code) => USER_MSG[code] || '本次升级暂时未完成，请稍后重试。';

async function step(fn, { reviewIfUncertain = false } = {}) {
  let last;
  for (let i = 1; i <= 3; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      if (!(e instanceof zovo.ZovoError)) throw e;
      if (e.errorCode === 'IDEMPOTENCY_CONFLICT') throw new StepError(e.message, { review: true, code: e.errorCode });
      if (!e.uncertain && e.status !== 429) {
        throw new StepError(`${e.message}${e.errorCode ? ' [' + e.errorCode + ']' : ''}`, { code: e.errorCode, userMessage: userMsg(e.errorCode) });
      }
      if (i < 3) await sleep(3000 * i);
    }
  }
  throw new StepError(last.message, { review: reviewIfUncertain, code: last.errorCode, userMessage: '当前服务繁忙，暂时无法完成本次升级，请稍后重试。' });
}

const order = (data) => (data && data.order) || data || {};
const TERMINAL_FAIL = ['declined', 'failed_precharge', 'cancelled'];

function region(country) {
  const cur = { PH: 'PHP', US: 'USD', JP: 'JPY', CL: 'CLP', EG: 'EGP' }[country];
  return cur ? { payment_country: country, payment_currency: cur } : {};
}

const live = {
  async check(credential, plan, country, product = 'gpt') {
    const p = plan ? plan.replace(/^(claude|grok)_/, '') : undefined;
    const body = { credential, plan: p, product, ...region(product === 'gpt' ? country : 'US') };
    const r = await zovo.request('POST', '/gpt-direct/preflight', { body });
    const d = r.data || {};
    return { email: d.email || '', plan: String(d.currentPlan || 'unknown').toLowerCase(), blocking_reason: d.blocking_reason || '', quote_error: d.quote_error || '', promotions: d.promotions || {} };
  },

  async create(job, credential, ctx) {
    const device = { 'X-Redemption-Device': job.id };
    if (!ctx.cdk.upstream) {
      const r = await step(() => zovo.request('POST', '/gpt-direct/cdks', {
        idempotencyKey: 'issue-' + ctx.cdk.code,
        body: { plan: job.plan, count: 1, funding_confirmed: true, ...region(ctx.product && ctx.product !== 'gpt' ? 'US' : ctx.country) },
      }));
      const it = ((r.data || {}).issued || [])[0];
      if (!it || !it.code) throw new StepError('卡台发码未返回 CDK', { review: true });
      ctx.cdk.upstream = { id: it.id, code: it.code };
      ctx.save();
    }

    if (!job.rt || !job.pf) {
      ctx.log('account', 'info', '正在检查账号状态。');
      const pv = await step(() => zovo.request('POST', '/api/v1/cdk/preview', { pub: true, headers: device, body: { code: ctx.cdk.upstream.code } }));
      const rt = (pv.data || {}).redemption_token;
      if (!rt) throw new StepError('卡台预览未返回兑换会话');
      const pf = await step(() => zovo.request('POST', '/api/v1/cdk/preflight', { pub: true, headers: device, body: { redemption_token: rt, credential }, timeoutMs: 60000 }));
      const d = pf.data || {};
      if (d.blocking_reason || d.quote_error) throw new StepError('预检未通过：' + (d.blocking_reason || d.quote_error), { userMessage: '当前账号暂时无法完成本次升级，请换号或稍后重试。' });
      if (!d.preflight_token && ctx.product !== 'grok') throw new StepError('卡台预检未返回令牌');
      job.rt = rt; job.pt = d.preflight_token || null; job.pf = true;
      ctx.save();
      ctx.log('account', 'info', `账号状态已读取完成${d.email ? '：' + d.email : ''}。`);
    }

    ctx.log('checkout', 'info', '正在创建升级订单。');
    const rd = await step(() => zovo.request('POST', '/gpt-direct/cdks/redeem', {
      headers: device,
      body: { redemption_token: job.rt, client_request_id: job.id, ...(job.pt ? { preflight_token: job.pt } : { credential }) },
      timeoutMs: 60000,
    }), { reviewIfUncertain: true });
    const o = order(rd.data);
    const orderId = o.order_id || o.id;
    if (!orderId) throw new StepError('卡台已受理但未返回订单号', { review: true });
    return { orderId: String(orderId) };
  },

  async poll(job) {
    const r = await zovo.request('GET', '/gpt-direct/cdk-orders/' + encodeURIComponent(job.upstream_id));
    return interpret(order(r.data), (r.data && r.data.events) || []);
  },
};

function interpret(o, events = []) {
  const status = String(o.status || '').toLowerCase();
  const base = { status, stage: o.stage || '', events };
  if (status === 'completed') return { ...base, state: 'succeeded', message: o.message || '' };
  if (TERMINAL_FAIL.includes(status)) {
    const released = String(o.cdk_status || '').toLowerCase() === 'unused';
    return { ...base, state: released ? 'failed' : 'review', message: `${o.message || o.public_message || '卡台订单 ' + status}${released ? '' : `（卡台 CDK 状态：${o.cdk_status || '未知'}）`}` };
  }
  return { ...base, state: 'pending' };
}

const mock = {
  async create(job) {
    return { orderId: 'MOCK-' + job.id };
  },
  async poll(job) {
    job._mock = (job._mock || 0) + 1;
    if (job.plan === 'gemini_student') {
      const stages = ['srd_queued', 'srd_sending', 'srd_processing'];
      if (job._mock <= stages.length) return { state: 'pending', status: job._mock === 1 ? 'queued' : 'running', stage: stages[job._mock - 1], events: [] };
      return { state: 'succeeded', message: '（演示模式）学生认证已模拟通过', redirect_url: 'https://one.google.com/ai-student', events: [] };
    }
    const stages = ['funding_pending', 'dispatching', 'running', 'pending'];
    if (job._mock <= stages.length) return { state: 'pending', status: 'running', stage: stages[job._mock - 1], events: [] };
    return { state: 'succeeded', message: '（演示模式）未真实扣款', events: [] };
  },
};

module.exports = {
  live, mock, StepError, interpret, userMsg,
  sleep: (ms) => sleep(ms),
  _setSleep: (f) => { sleep = f; },
  pollIntervalMs: (mode) => {
    if (mode === 'live') return 5000;
    const speed = Number(cfg.MOCK_SPEED);
    const safeSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1;
    return Math.max(10, Math.round(1200 / safeSpeed));
  },
};
