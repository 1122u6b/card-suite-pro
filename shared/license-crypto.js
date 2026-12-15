'use strict';
/**
 * Ed25519 商业授权签名、域名绑定与机器指纹校验模块（零第三方依赖）
 * - 私钥仅保存在总控端（cloud-master），绝不下发到客户服务器
 * - 客户服务器仅保存 Ed25519 公钥与签名后的 license.json
 */
const crypto = require('crypto');
const fs = require('fs');

function sortDeep(val) {
  if (Array.isArray(val)) return val.map(sortDeep);
  if (val && typeof val === 'object') {
    const out = {};
    for (const k of Object.keys(val).sort()) {
      if (val[k] !== undefined) out[k] = sortDeep(val[k]);
    }
    return out;
  }
  return val;
}

function canonicalPayload(payload) {
  return JSON.stringify(sortDeep(payload));
}

function generateMasterKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicKeyDerB64: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
}

function normalizeHost(raw) {
  const s = String(raw || '').trim().toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end > 0) return s.slice(1, end);
  }
  return s.replace(/:\d+$/, '');
}

function domainMatches(pattern, actualHost) {
  const p = normalizeHost(pattern);
  const h = normalizeHost(actualHost);
  if (!p || !h || p === '*') return false;
  if (p === h) return true;
  if (p.startsWith('*.')) {
    const base = p.slice(2);
    if (!base || !base.includes('.')) return false;
    return h === base || h.endsWith('.' + base);
  }
  return false;
}

function isLoopbackHost(host) {
  const h = normalizeHost(host);
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

function computeMachineHash(customSalt = 'novapass-suite-v1') {
  let raw = '';
  for (const p of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
    try {
      const txt = fs.readFileSync(p, 'utf8').trim();
      if (txt) { raw = txt; break; }
    } catch { /* ignore */ }
  }
  if (!raw) {
    const os = require('os');
    raw = [os.hostname(), os.platform(), os.arch(), os.cpus().length].join('|');
  }
  return crypto.createHash('sha256').update(customSalt + ':' + raw).digest('hex');
}

function signLicense(payloadFields, privateKeyPem) {
  const payload = {
    version: 1,
    license_id: String(payloadFields.license_id || 'LIC-' + crypto.randomBytes(6).toString('hex').toUpperCase()),
    customer: String(payloadFields.customer || '').trim(),
    shop_domain: normalizeHost(payloadFields.shop_domain || ''),
    redeem_domain: normalizeHost(payloadFields.redeem_domain || ''),
    scope: payloadFields.scope === 'reskin_only' ? 'reskin_only' : 'full_suite',
    allowed_skins: Array.isArray(payloadFields.allowed_skins) && payloadFields.allowed_skins.length
      ? payloadFields.allowed_skins.map(String)
      : ['emerald', 'cobalt', 'celadon', 'bronze'],
    default_skin: String(payloadFields.default_skin || 'emerald'),
    machine_hash: String(payloadFields.machine_hash || ''),
    issued_at: payloadFields.issued_at || new Date().toISOString(),
    expires_at: payloadFields.expires_at || null,
  };
  const msg = Buffer.from(canonicalPayload(payload), 'utf8');
  const sig = crypto.sign(null, msg, privateKeyPem).toString('base64');
  return { payload, signature: sig };
}

function verifyLicense(licenseDoc, publicKeyPem, opts = {}) {
  if (!licenseDoc || typeof licenseDoc !== 'object' || !licenseDoc.payload || !licenseDoc.signature) {
    return { valid: false, code: 'missing_license', reason: '缺少有效商业授权文件（license.json）' };
  }
  if (!publicKeyPem) {
    return { valid: false, code: 'missing_pubkey', reason: '未配置授权验签公钥' };
  }
  const { payload, signature } = licenseDoc;
  let sigOk = false;
  try {
    const msg = Buffer.from(canonicalPayload(payload), 'utf8');
    sigOk = crypto.verify(null, msg, publicKeyPem, Buffer.from(String(signature), 'base64'));
  } catch (e) {
    return { valid: false, code: 'bad_signature', reason: '授权签名格式异常：' + e.message };
  }
  if (!sigOk) {
    return { valid: false, code: 'invalid_signature', reason: '商业授权签名校验失败（文件被篡改或公钥不匹配）' };
  }

  const now = opts.nowMs || Date.now();
  if (payload.expires_at) {
    const exp = Date.parse(payload.expires_at);
    if (!Number.isFinite(exp) || now > exp) {
      return { valid: false, code: 'license_expired', reason: '商业授权已到期（' + payload.expires_at + '）', payload };
    }
  }

  if (opts.expectedRole) {
    if (opts.expectedRole === 'redeem' && payload.scope !== 'full_suite') {
      return {
        valid: false,
        code: 'scope_not_allowed',
        reason: '当前证书为纯换皮授权（reskin_only），不可用于激活自助充值站后端（需 full_suite 全套授权）',
        payload,
      };
    }

    const boundDomain = normalizeHost(opts.expectedRole === 'shop' ? payload.shop_domain : payload.redeem_domain);
    if (!boundDomain || boundDomain === '*') {
      return {
        valid: false,
        code: 'missing_bound_domain',
        reason: opts.expectedRole === 'shop'
          ? '商业授权未绑定有效的卡网域名（shop_domain）'
          : '商业授权未绑定有效的充值站域名（redeem_domain）',
        payload,
      };
    }

    if (!opts.skipDomainCheck) {
      const reqHost = normalizeHost(opts.requestHost || '');
      const allowTestLoopback = process.env.NODE_ENV === 'test'
        && opts.isLoopbackSocket === true
        && isLoopbackHost(reqHost);
      if (!allowTestLoopback && (!reqHost || !domainMatches(boundDomain, reqHost))) {
        return {
          valid: false,
          code: 'domain_mismatch',
          reason: `当前访问域名 ${reqHost || '(未提供 Host)'} 未获授权（绑定域名：${boundDomain}）`,
          payload,
        };
      }
    }
  }

  if (opts.checkMachine !== false && payload.machine_hash) {
    const actualMachine = opts.machineHash || computeMachineHash();
    if (payload.machine_hash !== actualMachine) {
      return {
        valid: false,
        code: 'machine_mismatch',
        reason: '当前服务器硬件指纹与授权绑定机器不一致，请在总控面板执行「解绑换机」',
        payload,
      };
    }
  }

  if (opts.skin && Array.isArray(payload.allowed_skins) && payload.allowed_skins.length) {
    if (!payload.allowed_skins.includes(opts.skin)) {
      return {
        valid: false,
        code: 'skin_not_allowed',
        reason: `当前授权不包含皮肤「${opts.skin}」`,
        payload,
      };
    }
  }

  return { valid: true, code: 'ok', payload };
}

module.exports = {
  canonicalPayload,
  generateMasterKeyPair,
  normalizeHost,
  domainMatches,
  isLoopbackHost,
  computeMachineHash,
  signLicense,
  verifyLicense,
};
