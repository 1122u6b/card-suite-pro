'use strict';
/**
 * 云控总控端数据存储与 Ed25519 主密钥管理
 * - 首次启动自动生成 Ed25519 非对称密钥对并锁定 0600 权限
 * - 私钥永不离开总控服务器
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const licCrypto = require('../../shared/license-crypto');

const ROOT = path.join(__dirname, '..');
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

const DATA_DIR = process.env.MASTER_DATA_DIR || path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
try { fs.chmodSync(DATA_DIR, 0o700); } catch {}

const KEY_FILE = path.join(DATA_DIR, 'master-ed25519.json');
const DB_FILE = path.join(DATA_DIR, 'master-db.json');

let keys;
try {
  keys = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'));
  if (!keys.publicKeyPem || !keys.privateKeyPem) throw new Error('incomplete keypair');
} catch {
  keys = licCrypto.generateMasterKeyPair();
  fs.writeFileSync(KEY_FILE, JSON.stringify(keys, null, 2), { mode: 0o600 });
  try { fs.chmodSync(KEY_FILE, 0o600); } catch {}
}

let db;
try {
  db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
} catch {
  db = { licenses: {}, tasks: {} };
}
if (!db.licenses) db.licenses = {};
if (!db.tasks) db.tasks = {};

function save() {
  const tmp = DB_FILE + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch {}
  fs.renameSync(tmp, DB_FILE);
}

function issueLicense({ customer, shop_domain, redeem_domain, scope = 'full_suite', allowed_skins, default_skin = 'emerald', expires_days = 0, note = '' }) {
  const days = Number(expires_days) || 0;
  const expires_at = days > 0 ? new Date(Date.now() + days * 86400e3).toISOString() : null;
  const license_id = 'NP-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  const signed = licCrypto.signLicense({
    license_id,
    customer: String(customer || '商业客户').trim(),
    shop_domain: licCrypto.normalizeHost(shop_domain || ''),
    redeem_domain: licCrypto.normalizeHost(redeem_domain || ''),
    scope,
    allowed_skins: Array.isArray(allowed_skins) && allowed_skins.length ? allowed_skins : ['emerald', 'cobalt', 'celadon', 'bronze'],
    default_skin,
    machine_hash: '',
    expires_at,
  }, keys.privateKeyPem);

  const activation_secret = crypto.randomBytes(24).toString('base64url');
  const rec = {
    ...signed.payload,
    note: String(note || '').slice(0, 200),
    revoked: false,
    revoke_reason: '',
    last_heartbeat_at: null,
    last_ip: '',
    activation_secret,
    signed_doc: signed,
  };
  db.licenses[license_id] = rec;
  save();
  return rec;
}

function resignLicense(rec) {
  const signed = licCrypto.signLicense({
    license_id: rec.license_id,
    customer: rec.customer,
    shop_domain: rec.shop_domain,
    redeem_domain: rec.redeem_domain,
    scope: rec.scope,
    allowed_skins: rec.allowed_skins,
    default_skin: rec.default_skin,
    machine_hash: rec.machine_hash || '',
    issued_at: rec.issued_at,
    expires_at: rec.expires_at,
  }, keys.privateKeyPem);
  rec.signed_doc = signed;
  save();
  return rec;
}

function signStatement(statement) {
  const msg = Buffer.from(licCrypto.canonicalPayload(statement), 'utf8');
  const signature = crypto.sign(null, msg, keys.privateKeyPem).toString('base64');
  return { statement, signature };
}

save();

module.exports = {
  ROOT,
  DATA_DIR,
  keys,
  db,
  save,
  issueLicense,
  resignLicense,
  signStatement,
};
