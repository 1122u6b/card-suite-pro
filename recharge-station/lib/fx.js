'use strict';
// 实时外币汇率换算（每 6 小时缓存一次，失败时回退保守汇率）
const cfg = require('./config');

const FALLBACK = { USD: 1, CNY: 7.25, PHP: 55, EGP: 45, CLP: 850, JPY: 135, SGD: 1.2 };
const SANITY = { USD: [1, 1], CNY: [5, 10], PHP: [35, 90], EGP: [20, 100], CLP: [500, 1600], JPY: [80, 250], SGD: [1, 2] };
let cache = { at: 0, rates: null };

async function rates() {
  if (cache.rates && Date.now() - cache.at < 6 * 3600e3) return cache.rates;
  try {
    const res = await fetch(cfg.FX_API, { redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (res.ok) {
      const j = await res.json();
      if (j && j.rates && typeof j.rates === 'object') {
        const clean = { ...FALLBACK };
        for (const [k, v] of Object.entries(j.rates)) {
          const n = Number(v);
          if (!Number.isFinite(n) || n <= 0) continue;
          const b = Object.hasOwn(SANITY, k) ? SANITY[k] : null;
          if (b && (n < b[0] || n > b[1])) continue;
          clean[k] = n;
        }
        if (j.rates.PHP >= SANITY.PHP[0] && j.rates.PHP <= SANITY.PHP[1]) {
          cache = { at: Date.now(), rates: clean };
        }
      }
    }
  } catch { /* fallback */ }
  return cache.rates || FALLBACK;
}

async function toUsd(amount, currency) {
  currency = String(currency || 'USD').toUpperCase();
  if (currency === 'USD') return amount;
  const tbl = await rates();
  const r = (Object.hasOwn(tbl, currency) ? tbl[currency] : 0) || (Object.hasOwn(FALLBACK, currency) ? FALLBACK[currency] : 0);
  if (!(Number.isFinite(r) && r > 0)) throw new Error('不支持的币种：' + currency);
  return amount / r;
}

module.exports = { toUsd, rates, _set: (r) => { cache = { at: Date.now(), rates: r }; } };
