'use strict';
/**
 * 云控总控端数据存储与 Ed25519 主密钥管理
 * - 首次启动自动生成 Ed25519 非对称密钥对并锁定 0600 权限
 * - 发现既有文件损坏时自动备份为 .corrupt.<ts>.bak 并立即抛出致命错误，绝不静默覆盖主密钥或授权数据库
 * - 私钥永不离开总控服务器；装机回传的交付账密在落盘前使用 AES-256-GCM 静态加密存储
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

function backupCorruptAndThrow(filePath, label, err) {
  const bak = `${filePath}.corrupt.${Date.now()}.bak`;
  try {
    fs.copyFileSync(filePath, bak);
    fs.chmodSync(bak, 0o600);
  } catch { /* best-effort backup */ }
  throw new Error(`[cloud-master/store] ${label} 损坏或格式非法，已备份至 ${bak} 并中止启动以防覆盖：${err.message || err}`);
}

let keys;
if (!fs.existsSync(KEY_FILE)) {
  keys = licCrypto.generateMasterKeyPair();
  const tmpKey = `${KEY_FILE}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpKey, JSON.stringify(keys, null, 2), { mode: 0o600 });
  try { fs.chmodSync(tmpKey, 0o600); } catch {}
  fs.renameSync(tmpKey, KEY_FILE);
} else {
  try {
    keys = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'));
    if (!keys || typeof keys !== 'object' || !keys.publicKeyPem || !keys.privateKeyPem) {
      throw new Error('incomplete Ed25519 keypair fields');
    }
    if (!keys.publicKeyDerB64) {
      const pubObj = crypto.createPublicKey(keys.publicKeyPem);
      keys.publicKeyDerB64 = pubObj.export({ type: 'spki', format: 'der' }).toString('base64');
    }
  } catch (err) {
    backupCorruptAndThrow(KEY_FILE, 'master-ed25519.json', err);
  }
}

const CRED_KEY = (() => {
  const envHex = String(process.env.MASTER_ENCRYPT_KEY || '').trim();
  if (/^[0-9a-fA-F]{64}$/.test(envHex)) return Buffer.from(envHex, 'hex');
  return crypto.createHash('sha256').update('novapass-master-cred-v1:' + keys.privateKeyPem).digest();
})();

function encryptCredentials(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', CRED_KEY, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

function decryptCredentials(blob) {
  if (!blob || typeof blob !== 'string') return null;
  const parts = blob.split('.');
  if (parts.length !== 3) return null;
  const [iv, tag, enc] = parts.map((s) => Buffer.from(s, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', CRED_KEY, iv);
  decipher.setAuthTag(tag);
  const json = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  return JSON.parse(json);
}

function maskCredentials(creds) {
  if (!creds || typeof creds !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(creds)) {
    if (/(pass|secret|key|token)/i.test(k) && typeof v === 'string' && v.length > 0) {
      out[k] = v.length > 6 ? `${v.slice(0, 2)}••••••••${v.slice(-2)}` : '••••••••';
    } else {
      out[k] = v;
    }
  }
  return out;
}

let db;
let dbExisted = fs.existsSync(DB_FILE);
if (!dbExisted) {
  db = { licenses: {}, tasks: {} };
} else {
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('master-db root must be a JSON object');
    }
    db = parsed;
  } catch (err) {
    backupCorruptAndThrow(DB_FILE, 'master-db.json', err);
  }
}
if (!db.licenses || typeof db.licenses !== 'object') db.licenses = {};
if (!db.tasks || typeof db.tasks !== 'object') db.tasks = {};

let migrated = false;
for (const lic of Object.values(db.licenses)) {
  if (lic && typeof lic === 'object' && !lic.activation_secret) {
    lic.activation_secret = crypto.randomBytes(24).toString('base64url');
    migrated = true;
  }
}
for (const task of Object.values(db.tasks)) {
  if (task && typeof task === 'object' && task.credentials && !task.credentials_enc) {
    task.credentials_enc = encryptCredentials(task.credentials);
    delete task.credentials;
    migrated = true;
  }
}

function save() {
  const tmp = `${DB_FILE}.tmp.${process.pid}.${Date.now()}`;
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
  if (!rec.activation_secret) {
    rec.activation_secret = crypto.randomBytes(24).toString('base64url');
  }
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

if (!dbExisted || migrated) {
  save();
}

module.exports = {
  ROOT,
  DATA_DIR,
  keys,
  db,
  save,
  issueLicense,
  resignLicense,
  signStatement,
  encryptCredentials,
  decryptCredentials,
  maskCredentials,
};
