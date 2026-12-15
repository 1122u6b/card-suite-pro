'use strict';
// 原子化持久化存储：AES-256-GCM 主密钥分离 + 0600 临时文件 rename 防损坏 + 损坏自动备份拒绝覆盖
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cfg = require('./config');

const FILE = path.join(cfg.DATA_DIR, 'db.json');
fs.mkdirSync(cfg.DATA_DIR, { recursive: true, mode: 0o700 });
try { fs.chmodSync(cfg.DATA_DIR, 0o700); } catch {}

const DEFAULTS = {
  cdks: {},
  jobs: {},
  events: [],
  settings: {
    maintenance: { enabled: false, message: '', updated_at: null },
    payment_country: 'PH',
    mode: null,
    ui_edition: null,
    ui_theme: null,
    shop_url: '',
  },
  secret: null,
};

function encryptWith(hexKey, text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(hexKey, 'hex'), iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
function decryptWith(hexKey, blob) {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(hexKey, 'hex'), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

let db;
if (!fs.existsSync(FILE)) {
  db = JSON.parse(JSON.stringify(DEFAULTS));
} else {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('db.json root must be a JSON object');
    }
    db = { ...DEFAULTS, ...parsed };
    db.settings = { ...DEFAULTS.settings, ...(parsed.settings || {}) };
  } catch (err) {
    const bak = `${FILE}.corrupt.${Date.now()}.bak`;
    try {
      fs.copyFileSync(FILE, bak);
      fs.chmodSync(bak, 0o600);
    } catch { /* best-effort backup */ }
    throw new Error(`[recharge-station/store] db.json 损坏或无法解析，已备份至 ${bak} 并中止启动以防数据丢失：${err.message || err}`);
  }
}

let masterHex = cfg.DATA_ENCRYPT_KEY;
if (masterHex) {
  const oldHex = db.secret && /^[0-9a-fA-F]{64}$/.test(db.secret) ? db.secret.toLowerCase() : '';
  if (oldHex && oldHex !== masterHex) {
    const reenc = (blob) => (blob ? encryptWith(masterHex, decryptWith(oldHex, blob)) : blob);
    for (const j of Object.values(db.jobs || {})) if (j && j.token_enc) j.token_enc = reenc(j.token_enc);
    for (const it of Object.values((db.vault && db.vault.items) || {})) {
      for (const k of (it && it.keys) || []) if (k && k.enc) k.enc = reenc(k.enc);
    }
    for (const o of Object.values(db.up_orders || {})) if (o && o.codes_enc) o.codes_enc = reenc(o.codes_enc);
    for (const sc of Object.values(db.sheerid_cards || {})) if (sc && sc.key_enc) sc.key_enc = reenc(sc.key_enc);
  }
  delete db.secret;
} else {
  if (!db.secret) db.secret = crypto.randomBytes(32).toString('hex');
  masterHex = db.secret;
}

let timer = null;
let writing = Promise.resolve();
let dirty = false;

function flushSync() {
  dirty = false;
  const tmp = `${FILE}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch {}
  fs.renameSync(tmp, FILE);
}

function flushAsync() {
  timer = null;
  dirty = true;
  writing = writing.then(async () => {
    if (!dirty) return;
    dirty = false;
    const data = JSON.stringify(db);
    const tmp = `${FILE}.tmp.${process.pid}.${Date.now()}`;
    await fs.promises.writeFile(tmp, data, { mode: 0o600 });
    try { await fs.promises.chmod(tmp, 0o600); } catch {}
    await fs.promises.rename(tmp, FILE);
  }).catch((e) => console.error('[store] flush error:', e.message));
}

function save() {
  dirty = true;
  if (!timer) timer = setTimeout(flushAsync, 200);
}
function saveNow() {
  if (timer) { clearTimeout(timer); timer = null; }
  flushSync();
}
process.on('exit', () => { if (timer || dirty) { if (timer) clearTimeout(timer); try { flushSync(); } catch {} } });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));

const encrypt = (text) => encryptWith(masterHex, text);
const decrypt = (blob) => decryptWith(masterHex, blob);

flushSync();
module.exports = { db, save, saveNow, encrypt, decrypt, keySeparated: () => !!cfg.DATA_ENCRYPT_KEY };
