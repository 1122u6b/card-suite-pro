'use strict';
// ZovoCard 开放 API 客户端（写操作带 Idempotency-Key，支持 HTTP 202 待定状态）
const cfg = require('./config');

const ORIGIN = cfg.ZOVO_API_BASE.replace(/\/openapi\/v1$/, '');

class ZovoError extends Error {
  constructor(msg, { status = 0, errorCode = '', body = null, network = false } = {}) {
    super(msg);
    this.name = 'ZovoError';
    this.status = status;
    this.errorCode = errorCode;
    this.body = body;
    this.network = network;
  }
  get uncertain() {
    return this.network || this.status >= 500 || this.status === 409;
  }
}

async function request(method, path, { body, query, idempotencyKey, timeoutMs = 30000, pub = false, headers: extra } = {}) {
  if (!pub && !cfg.ZOVO_APP_SECRET) throw new ZovoError('未配置卡台密钥（.env 里的 ZOVO_APP_SECRET）');
  let url = (pub ? ORIGIN : cfg.ZOVO_API_BASE) + path;
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') qs.set(k, v);
    if ([...qs].length) url += '?' + qs;
  }
  const headers = { Accept: 'application/json', 'User-Agent': 'NovaPass-Station/2.0', ...extra };
  if (!pub) {
    headers['X-API-Key'] = cfg.ZOVO_APP_SECRET;
    if (cfg.ZOVO_APP_ID) headers['X-App-Id'] = cfg.ZOVO_APP_ID;
  }
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

  let res, text;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (e) {
    throw new ZovoError('连接卡台失败：' + (e.message || e), { network: true });
  }
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }

  const code = json && typeof json.code === 'number' ? json.code : res.ok ? 0 : res.status;
  if (!res.ok || code !== 0) {
    const status = res.ok ? code : res.status;
    throw new ZovoError((json && json.msg) || `卡台返回 HTTP ${res.status}`, {
      status,
      errorCode: (json && json.error_code) || '',
      body: json,
    });
  }
  return { status: res.status, msg: json ? json.msg : '', data: json ? json.data : null, pending: res.status === 202 };
}

module.exports = {
  ZovoError,
  request,
  get: (path, query) => request('GET', path, { query }),
};
