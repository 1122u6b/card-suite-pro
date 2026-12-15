'use strict';
/**
 * 充值站商业授权守卫（Ed25519 本地公钥验签 + 域名绑定 + 机器指纹 + 云端吊销心跳）
 * - 支持离线验签与 72 小时网络抖动宽限期（防止短暂断网影响正常营业）
 * - 一旦收到总控端签名吊销指令（revoked: true）或域名/机器指纹篡改，立即锁定业务接口
 */
const fs = require('fs');
const cfg = require('./config');
const licCrypto = require('./license-crypto');

let cachedDoc = null;
let cachedMtime = 0;
let cachedPubKey = '';
let heartbeatState = {
  revoked: false,
  revoke_reason: '',
  last_ok_at: null,
  last_check_at: null,
  last_error: '',
};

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

function checkRequest(req, activeSkin) {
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
        redeem_domain: '*',
        shop_domain: '*',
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

  const host = req && req.headers
    ? String((cfg.TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host || '')
    : '';
  const res = licCrypto.verifyLicense(doc, pubKey, {
    expectedRole: 'redeem',
    requestHost: host,
    skin: activeSkin,
  });
  return { enforced: true, ...res, heartbeat: heartbeatState };
}

async function pingMaster() {
  if (!cfg.MASTER_HEARTBEAT_URL) return;
  const doc = loadLicenseDoc();
  const pubKey = loadPubKey();
  if (!doc || !doc.payload || !doc.payload.license_id) return;
  heartbeatState.last_check_at = new Date().toISOString();
  try {
    const crypto = require('crypto');
    const mhash = licCrypto.computeMachineHash();
    const ts = Date.now();
    const actSec = String(doc.activation_secret || process.env.LICENSE_ACTIVATION_SECRET || '').trim();
    const activation_proof = actSec
      ? crypto.createHmac('sha256', actSec).update(`${doc.payload.license_id}:${mhash}:${ts}`).digest('hex')
      : '';
    const license_sig_hash = doc.signature
      ? crypto.createHash('sha256').update(String(doc.signature)).digest('hex')
      : '';
    const body = {
      license_id: doc.payload.license_id,
      machine_hash: mhash,
      ts,
      activation_proof,
      license_sig_hash,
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
    if (!j || typeof j !== 'object') return;
    // 校验总控心跳回包的 Ed25519 签名，防止中间人伪造吊销包！
    if (j.statement && j.signature && pubKey) {
      const msg = Buffer.from(licCrypto.canonicalPayload(j.statement), 'utf8');
      const ok = crypto.verify(null, msg, pubKey, Buffer.from(String(j.signature), 'base64'));
      if (ok && j.statement.license_id === doc.payload.license_id) {
        if (j.statement.revoked === true) {
          heartbeatState.revoked = true;
          heartbeatState.revoke_reason = j.statement.reason || '商业授权已被总控端停用';
        } else {
          heartbeatState.revoked = false;
          heartbeatState.revoke_reason = '';
          heartbeatState.last_ok_at = new Date().toISOString();
          heartbeatState.last_error = '';
          if (j.updated_license && j.updated_license.payload && j.updated_license.signature) {
            const v2 = licCrypto.verifyLicense(j.updated_license, pubKey);
            if (v2.valid) {
              try {
                const persisted = actSec ? { ...j.updated_license, activation_secret: actSec } : j.updated_license;
                fs.writeFileSync(cfg.LICENSE_FILE, JSON.stringify(persisted, null, 2), { mode: 0o600 });
                cachedDoc = persisted;
              } catch { /* ignore */ }
            }
          }
        }
      }
    }
  } catch (e) {
    heartbeatState.last_error = e.message || String(e);
  }
}

function statusSummary(activeSkin) {
  const r = checkRequest({ headers: { host: '127.0.0.1' } }, activeSkin);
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
  checkRequest,
  pingMaster,
  statusSummary,
  reload: () => { cachedDoc = null; cachedMtime = 0; cachedPubKey = ''; },
  _resetHeartbeat: () => { heartbeatState = { revoked: false, revoke_reason: '', last_ok_at: null, last_check_at: null, last_error: '' }; },
};
