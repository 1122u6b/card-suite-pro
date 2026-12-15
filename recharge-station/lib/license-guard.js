'use strict';
/**
 * 充值站商业授权守卫（Ed25519 本地公钥验签 + 域名绑定 + 机器指纹 + 云端吊销心跳 + 72h 离线宽限期）
 * - 支持离线验签与严格 72 小时网络抖动宽限期（防止短暂断网影响正常营业，超期未验签自动锁定）
 * - 一旦收到总控端签名吊销指令（revoked: true）或域名/机器指纹篡改，立即锁定业务接口
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cfg = require('./config');
const licCrypto = require('./license-crypto');

const HEARTBEAT_GRACE_MS = 72 * 3600 * 1000; // 72 hours
const HEARTBEAT_MAX_SKEW_MS = 10 * 60 * 1000; // ±10 minutes
const STATE_FILE = path.join(cfg.DATA_DIR, 'license-heartbeat.json');

let cachedDoc = null;
let cachedMtime = 0;
let cachedPubKey = '';

function makeDefaultHeartbeatState() {
  const nowIso = new Date().toISOString();
  return {
    revoked: false,
    revoke_reason: '',
    first_seen_at: nowIso,
    last_ok_at: null,
    last_check_at: null,
    last_error: '',
  };
}

let heartbeatState = makeDefaultHeartbeatState();

function loadPersistedHeartbeat() {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      if (typeof raw.revoked === 'boolean') heartbeatState.revoked = raw.revoked;
      if (typeof raw.revoke_reason === 'string') heartbeatState.revoke_reason = raw.revoke_reason;
      if (typeof raw.first_seen_at === 'string' && Number.isFinite(Date.parse(raw.first_seen_at))) {
        heartbeatState.first_seen_at = raw.first_seen_at;
      }
      if (typeof raw.last_ok_at === 'string' && Number.isFinite(Date.parse(raw.last_ok_at))) {
        heartbeatState.last_ok_at = raw.last_ok_at;
      }
    }
  } catch { /* ignore */ }
}

function persistHeartbeat() {
  try {
    fs.mkdirSync(cfg.DATA_DIR, { recursive: true, mode: 0o700 });
    const tmp = `${STATE_FILE}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({
      revoked: heartbeatState.revoked,
      revoke_reason: heartbeatState.revoke_reason,
      first_seen_at: heartbeatState.first_seen_at,
      last_ok_at: heartbeatState.last_ok_at,
    }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, STATE_FILE);
  } catch { /* ignore */ }
}

loadPersistedHeartbeat();

function normSocketIp(raw) {
  return String(raw || '').trim().replace(/^::ffff:/i, '').toLowerCase();
}

function getTrustedProxySet() {
  return new Set(
    String(process.env.TRUSTED_PROXY_IPS || '')
      .split(',')
      .map((s) => normSocketIp(s))
      .filter(Boolean)
  );
}

function isLoopbackIp(ip) {
  return ip === '127.0.0.1' || ip === '::1';
}

function extractRequestHostInfo(req) {
  if (!req || !req.headers) return { host: '', isLoopbackSocket: false };
  const peer = normSocketIp(req.socket && req.socket.remoteAddress);
  const isLoopbackSocket = isLoopbackIp(peer);
  const trustedProxy = cfg.TRUST_PROXY && (isLoopbackSocket || getTrustedProxySet().has(peer));
  let host = '';
  if (trustedProxy && req.headers['x-forwarded-host']) {
    host = String(req.headers['x-forwarded-host']).split(',')[0].trim();
  } else {
    host = String(req.headers.host || '').trim();
  }
  return { host, isLoopbackSocket };
}

function loadPubKey() {
  if (cfg.LICENSE_PUBKEY_PEM) return cfg.LICENSE_PUBKEY_PEM.replace(/\\n/g, '\n');
  try {
    if (fs.existsSync(cfg.LICENSE_PUBKEY_FILE)) {
      cachedPubKey = fs.readFileSync(cfg.LICENSE_PUBKEY_FILE, 'utf8').trim();
    }
  } catch { /* ignore */ }
  return cachedPubKey;
}

function loadLicenseDoc() {
  try {
    const st = fs.statSync(cfg.LICENSE_FILE);
    if (!cachedDoc || st.mtimeMs !== cachedMtime) {
      cachedDoc = JSON.parse(fs.readFileSync(cfg.LICENSE_FILE, 'utf8'));
      cachedMtime = st.mtimeMs;
    }
    return cachedDoc;
  } catch {
    return null;
  }
}

function evaluateLicense({ req = null, activeSkin, skipDomainCheck = false, nowMs = Date.now() } = {}) {
  const doc = loadLicenseDoc();
  const pubKey = loadPubKey();
  if (!cfg.REQUIRE_LICENSE && !doc) {
    return {
      enforced: false,
      valid: true,
      code: 'unlicensed_dev',
      payload: {
        license_id: 'DEV-LOCAL',
        customer: '本地调试模式',
        redeem_domain: 'localhost',
        shop_domain: 'localhost',
        scope: 'full_suite',
        allowed_skins: ['emerald', 'cobalt', 'celadon', 'bronze'],
        expires_at: null,
      },
      heartbeat: heartbeatState,
    };
  }

  if (heartbeatState.revoked) {
    return {
      enforced: true,
      valid: false,
      code: 'license_revoked',
      reason: heartbeatState.revoke_reason || '商业授权已被总控中心吊销，请联系服务商处理',
      payload: doc && doc.payload ? doc.payload : null,
      heartbeat: heartbeatState,
    };
  }

  const { host, isLoopbackSocket } = extractRequestHostInfo(req);
  const res = licCrypto.verifyLicense(doc, pubKey, {
    expectedRole: 'redeem',
    requestHost: host,
    isLoopbackSocket,
    skipDomainCheck,
    skin: activeSkin,
    nowMs,
  });
  if (!res.valid) {
    return { enforced: true, ...res, heartbeat: heartbeatState };
  }

  // 严格执行 72 小时离线心跳宽限期（当配置了总控心跳地址或存在历史心跳锚点时）
  if (cfg.MASTER_HEARTBEAT_URL || heartbeatState.last_ok_at) {
    const anchorIso = heartbeatState.last_ok_at || heartbeatState.first_seen_at;
    const anchorMs = anchorIso ? Date.parse(anchorIso) : NaN;
    if (!Number.isFinite(anchorMs) || nowMs - anchorMs > HEARTBEAT_GRACE_MS) {
      return {
        enforced: true,
        valid: false,
        code: 'heartbeat_grace_expired',
        reason: '已超过 72 小时离线宽限期未能完成总控授权心跳校验，请检查服务器网络或执行手动同步',
        payload: doc && doc.payload ? doc.payload : null,
        heartbeat: heartbeatState,
      };
    }
  }

  return { enforced: true, ...res, heartbeat: heartbeatState };
}

function checkRequest(req, activeSkin, opts = {}) {
  return evaluateLicense({ req, activeSkin, skipDomainCheck: false, nowMs: opts.nowMs || Date.now() });
}

function checkInstalledLicense(activeSkin, opts = {}) {
  return evaluateLicense({ req: null, activeSkin, skipDomainCheck: true, nowMs: opts.nowMs || Date.now() });
}

async function pingMaster() {
  if (!cfg.MASTER_HEARTBEAT_URL) return;
  const doc = loadLicenseDoc();
  const pubKey = loadPubKey();
  if (!doc || !doc.payload || !doc.payload.license_id) return;
  heartbeatState.last_check_at = new Date().toISOString();
  if (!pubKey) {
    heartbeatState.last_error = '缺少总控 Ed25519 验签公钥（master-public.pem）';
    return;
  }
  try {
    const mhash = licCrypto.computeMachineHash();
    const ts = Date.now();
    const actSec = String(doc.activation_secret || process.env.LICENSE_ACTIVATION_SECRET || '').trim();
    const activation_proof = actSec
      ? crypto.createHmac('sha256', actSec).update(`${doc.payload.license_id}:${mhash}:${ts}`).digest('hex')
      : '';
    const body = {
      license_id: doc.payload.license_id,
      machine_hash: mhash,
      ts,
      activation_proof,
      role: 'redeem',
      version: '2.0.0',
    };
    const res = await fetch(cfg.MASTER_HEARTBEAT_URL + '/api/v1/license/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    const j = await res.json().catch(() => null);
    if (!res.ok) {
      heartbeatState.last_error = (j && typeof j.message === 'string' && j.message) || `心跳请求失败 (HTTP ${res.status})`;
      return;
    }
    if (!j || typeof j !== 'object' || !j.statement || typeof j.statement !== 'object' || typeof j.signature !== 'string' || !j.signature) {
      heartbeatState.last_error = '心跳回包缺少有效的 statement 或 Ed25519 数字签名';
      return;
    }

    const stmtTs = Number(j.statement.ts);
    if (!Number.isFinite(stmtTs) || Math.abs(Date.now() - stmtTs) > HEARTBEAT_MAX_SKEW_MS) {
      heartbeatState.last_error = '心跳回包时间戳无效或偏差超过 10 分钟（拒绝重放包）';
      return;
    }

    if (j.statement.license_id !== doc.payload.license_id) {
      heartbeatState.last_error = '心跳回包 license_id 与本地证书不匹配';
      return;
    }

    let sigOk = false;
    try {
      const msg = Buffer.from(licCrypto.canonicalPayload(j.statement), 'utf8');
      sigOk = crypto.verify(null, msg, pubKey, Buffer.from(String(j.signature), 'base64'));
    } catch (verifyErr) {
      heartbeatState.last_error = '心跳回包签名解析失败：' + verifyErr.message;
      return;
    }
    if (!sigOk) {
      heartbeatState.last_error = '心跳回包 Ed25519 签名校验失败';
      return;
    }

    if (j.statement.revoked === true) {
      heartbeatState.revoked = true;
      heartbeatState.revoke_reason = j.statement.reason || '商业授权已被总控端停用';
      persistHeartbeat();
    } else {
      heartbeatState.revoked = false;
      heartbeatState.revoke_reason = '';
      heartbeatState.last_ok_at = new Date().toISOString();
      heartbeatState.last_error = '';
      persistHeartbeat();
      if (j.updated_license && j.updated_license.payload && j.updated_license.signature) {
        const v2 = licCrypto.verifyLicense(j.updated_license, pubKey, {
          expectedRole: 'redeem',
          skipDomainCheck: true,
        });
        if (v2.valid) {
          try {
            const persisted = actSec ? { ...j.updated_license, activation_secret: actSec } : j.updated_license;
            const tmpLic = `${cfg.LICENSE_FILE}.tmp.${process.pid}`;
            fs.writeFileSync(tmpLic, JSON.stringify(persisted, null, 2), { mode: 0o600 });
            fs.renameSync(tmpLic, cfg.LICENSE_FILE);
            cachedDoc = persisted;
            try { cachedMtime = fs.statSync(cfg.LICENSE_FILE).mtimeMs; } catch {}
          } catch { /* ignore */ }
        }
      }
    }
  } catch (e) {
    heartbeatState.last_error = e.message || String(e);
  }
}

function statusSummary(activeSkin) {
  const r = checkInstalledLicense(activeSkin);
  const p = r.payload || {};
  return {
    enforced: r.enforced,
    valid: r.valid,
    code: r.code,
    reason: r.reason || '',
    license_id: p.license_id || '-',
    customer: p.customer || '-',
    shop_domain: p.shop_domain || '-',
    redeem_domain: p.redeem_domain || '-',
    scope: p.scope || 'full_suite',
    allowed_skins: p.allowed_skins || ['emerald', 'cobalt', 'celadon', 'bronze'],
    machine_bound: !!p.machine_hash,
    machine_hash_short: licCrypto.computeMachineHash().slice(0, 16),
    issued_at: p.issued_at || null,
    expires_at: p.expires_at || null,
    heartbeat: heartbeatState,
  };
}

module.exports = {
  HEARTBEAT_GRACE_MS,
  HEARTBEAT_MAX_SKEW_MS,
  checkRequest,
  checkInstalledLicense,
  pingMaster,
  statusSummary,
  reload: () => { cachedDoc = null; cachedMtime = 0; cachedPubKey = ''; },
  _resetHeartbeat: () => { heartbeatState = makeDefaultHeartbeatState(); },
  _setHeartbeatForTest: (patch) => { heartbeatState = { ...heartbeatState, ...patch }; },
};
