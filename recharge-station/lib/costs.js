'use strict';
// 商业标准版成本核算引擎（仅预置 ZovoCard 标准费率，零私人协议价与私有卡池）
const { db, save } = require('./store');
const fx = require('./fx');
const zovo = require('./zovo');

const PRODUCTS = ['gpt', 'claude', 'grok'];
const DEFAULT_PLATFORMS = [
  {
    id: 'zovo',
    name: 'ZovoCard',
    open_fee: 1.5,
    fee_pct: 0,
    fx_pct: 0,
    fx_auto: false,
    service_fee: 0.15,
    zovo_fee: true,
    products: ['gpt', 'claude', 'grok'],
    note: '服务费按卡台每个套餐标准收取',
  },
];

function config() {
  const c = db.settings.cost_config || {};
  const platforms = (c.platforms || DEFAULT_PLATFORMS).map((p) => {
    const d = DEFAULT_PLATFORMS.find((x) => x.id === p.id) || {};
    return { fx_pct: d.fx_pct ?? 0, fx_auto: false, ...p };
  });
  return { platforms, prices: c.prices || {}, usd_cny: c.usd_cny || 0 };
}

const num = (v, label, max) => {
  const n = Number(v);
  if (v === '' || v === null || v === undefined || !Number.isFinite(n) || n < 0 || n > max) {
    throw new Error(`「${label}」要填 0 到 ${max} 之间的数字`);
  }
  return Math.round(n * 10000) / 10000;
};

function setConfig(input, catalogKeys) {
  const c = config();
  if (input.platforms !== undefined) {
    if (!Array.isArray(input.platforms) || !input.platforms.length || input.platforms.length > 20) {
      throw new Error('平台至少 1 个、最多 20 个');
    }
    const seen = new Set();
    c.platforms = input.platforms.map((p, i) => {
      const name = String(p.name || '').trim().slice(0, 30);
      if (!name) throw new Error(`第 ${i + 1} 个平台没填名字`);
      let id = String(p.id || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 30) || 'p' + Date.now().toString(36) + i;
      while (seen.has(id)) id += 'x';
      seen.add(id);
      const products = (Array.isArray(p.products) ? p.products : []).filter((x) => PRODUCTS.includes(x));
      return {
        id,
        name,
        open_fee: num(p.open_fee, name + ' 开卡费', 1000),
        fee_pct: num(p.fee_pct, name + ' 手续费', 100),
        service_fee: num(p.service_fee, name + ' 每单服务费', 1000),
        fx_pct: num(p.fx_pct ?? 0, name + ' 换汇损耗', 20),
        fx_auto: false,
        zovo_fee: !!p.zovo_fee,
        products: products.length ? products : PRODUCTS.slice(),
        note: String(p.note || '').slice(0, 60),
      };
    });
  }
  if (input.prices !== undefined) {
    const out = {};
    for (const [k, v] of Object.entries(input.prices || {})) {
      if (!catalogKeys.includes(k) || v === null || v === '') continue;
      out[k] = num(v, k + ' 订阅价', 100000);
    }
    c.prices = out;
  }
  if (input.usd_cny !== undefined) c.usd_cny = input.usd_cny === '' || +input.usd_cny === 0 ? 0 : num(input.usd_cny, '美元兑人民币', 100);
  db.settings.cost_config = c;
  save();
  return config();
}

function costOf(p, price, perCard, zovoFee, fxPct = p.fx_pct || 0) {
  const charged = price * (1 + fxPct / 100);
  const fee = (charged * p.fee_pct) / 100;
  const service = p.zovo_fee && zovoFee != null ? zovoFee : p.service_fee;
  const card = p.open_fee / perCard;
  return { price, charged, fx: charged - price, fee, service, card, total: charged + fee + service + card };
}

let cache = null;
async function autoPrices(catalog, country, refresh) {
  if (!refresh && cache && Date.now() - cache.at < 10 * 60e3) return cache.data;
  const out = {};
  const errors = [];
  await Promise.all(PRODUCTS.map(async (prod) => {
    try {
      const d = (await zovo.get('/gpt-direct/plans', { product: prod })).data || {};
      const plans = d.plans || {};
      for (const x of d.registry || []) {
        const key = x.acc_plan_key || x.key;
        const fees = [(plans[key] || {}).serviceFeeUsdMinor, x.service_fee_usd_minor].map(Number).filter((n) => Number.isFinite(n) && n > 0);
        const zf = fees.length ? Math.max(...fees) / 100 : null;
        if (!x.checkout_amount_minor) { out[key] = { zovo_fee: zf }; continue; }
        const amt = x.checkout_amount_minor / 100, cur = x.checkout_currency || 'USD';
        out[key] = { usd: await fx.toUsd(amt, cur), text: `${amt} ${cur}`, source: 'ZovoCard 实时定价', zovo_fee: zf };
      }
    } catch (e) { errors.push(`ZovoCard（${prod}）：${e.message}`); }
  }));
  for (const v of Object.values(out)) if (v.usd != null) v.usd = Math.round(v.usd * 100) / 100;
  cache = { at: Date.now(), data: { prices: out, errors, at: new Date().toISOString() } };
  return cache.data;
}

async function view({ catalog, country, refresh = false }) {
  const c = config();
  const auto = await autoPrices(catalog, country, refresh);
  const rates = await fx.rates();
  return {
    at: auto.at,
    errors: auto.errors,
    usd_cny: c.usd_cny || Math.round((rates.CNY || 7.2) * 10000) / 10000,
    usd_cny_manual: c.usd_cny || 0,
    platforms: c.platforms,
    defaults: DEFAULT_PLATFORMS,
    plans: catalog.map((p) => {
      const a = auto.prices[p.key] || {};
      return {
        product: p.product,
        key: p.key,
        label: p.label,
        auto: a.usd != null ? { usd: a.usd, text: a.text, source: a.source } : null,
        manual: c.prices[p.key] ?? null,
        zovo_fee: a.zovo_fee ?? null,
        renew: /_renew$/.test(p.key),
      };
    }),
  };
}

module.exports = { view, config, setConfig, costOf, DEFAULT_PLATFORMS, PRODUCTS, _reset: () => { cache = null; } };
