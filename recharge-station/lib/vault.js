'use strict';
// 加密卡密仓库：支持任意第三方卡密集中存储、FIFO 先进先出供货与成本核算
const crypto = require('crypto');
const { db, save, encrypt, decrypt } = require('./store');

const CATEGORIES = ['gpt', 'claude', 'grok', 'gemini', 'other'];
if (!db.vault) db.vault = { seq: 0, items: {} };
const V = () => db.vault;
const nowIso = () => new Date().toISOString();
const hashOf = (k) => crypto.createHash('sha256').update(k).digest('hex');
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

class VaultError extends Error {}

function get(id) {
  const k = String(id || '');
  const it = Object.hasOwn(V().items, k) ? V().items[k] : null;
  if (!it) throw new VaultError('仓库商品不存在');
  return it;
}
const unsold = (it) => it.keys.filter((k) => !k.sold);
const remaining = (it) => unsold(it).length;
function nextCost(it) {
  const k = unsold(it)[0];
  return k && k.cost > 0 ? k.cost : 0;
}
function priceOf(it) {
  if (it.price_mode === 'manual') return Number(it.price) || 0;
  return nextCost(it) || Number(it.price) || 0;
}

function create({ name, category = 'other', desc = '' }) {
  name = String(name || '').trim().slice(0, 60);
  if (!name) throw new VaultError('请填商品名称');
  if (!CATEGORIES.includes(category)) category = 'other';
  const id = String(++V().seq);
  V().items[id] = { id, name, category, desc: String(desc || '').slice(0, 200), on: false, price_mode: 'cost', price: 0, keys: [], batches: [], created_at: nowIso(), updated_at: nowIso() };
  save();
  return id;
}

function update(id, b) {
  const it = get(id);
  if (b.name !== undefined) { const n = String(b.name).trim().slice(0, 60); if (!n) throw new VaultError('商品名称不能为空'); it.name = n; }
  if (b.category !== undefined && CATEGORIES.includes(b.category)) it.category = b.category;
  if (b.desc !== undefined) it.desc = String(b.desc).slice(0, 200);
  if (b.price_mode !== undefined) it.price_mode = b.price_mode === 'manual' ? 'manual' : 'cost';
  if (b.price !== undefined) { const p = Number(b.price); if (!(p >= 0 && p <= 100000)) throw new VaultError('供货价不正确'); it.price = round2(p); }
  if (b.on !== undefined) {
    if (b.on && !(priceOf(it) > 0)) throw new VaultError('还没有进货价，先导入卡密时填进货价，或者改成手填供货价');
    it.on = !!b.on;
  }
  it.updated_at = nowIso();
  save();
  return it;
}

let hashCache = null;
function allHashes() {
  if (!hashCache) {
    hashCache = new Set();
    for (const x of Object.values(V().items)) for (const k of x.keys) hashCache.add(k.h);
  }
  return hashCache;
}
function importKeys(id, { text, cost, note = '' }) {
  const it = get(id);
  const c = cost === '' || cost == null ? 0 : Number(cost);
  if (!(c >= 0 && c <= 100000)) throw new VaultError('进货价不正确');
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim());
  if (lines.length > 20000) throw new VaultError('单次最多导入 20000 行');
  for (const line of lines) {
    if (line && line.length > 2000) throw new VaultError('有一行太长（超过 2000 个字），请检查格式');
  }
  const seen = allHashes();
  const batch = 'B' + Date.now().toString(36).toUpperCase();
  let added = 0, dup = 0, empty = 0;
  for (const line of lines) {
    if (!line) { empty++; continue; }
    const h = hashOf(line);
    if (seen.has(h)) { dup++; continue; }
    seen.add(h);
    it.keys.push({ h, enc: encrypt(line), cost: round2(c), batch, at: nowIso(), sold: null });
    added++;
  }
  if (added) {
    it.batches.push({ id: batch, at: nowIso(), count: added, cost: round2(c), note: String(note).slice(0, 100) });
    it.updated_at = nowIso();
  }
  save();
  return { added, dup, empty, batch: added ? batch : null, remaining: remaining(it) };
}

function voidBatch(id, batch) {
  const it = get(id);
  const before = it.keys.length;
  it.keys = it.keys.filter((k) => k.sold || k.batch !== batch);
  const n = before - it.keys.length;
  if (n) hashCache = null;
  it.updated_at = nowIso();
  save();
  return { voided: n, remaining: remaining(it) };
}

function take(id, qty, orderId) {
  const it = get(id);
  const pick = unsold(it).slice(0, qty);
  if (pick.length < qty) return null;
  const t = nowIso();
  for (const k of pick) k.sold = { order: orderId, at: t };
  it.updated_at = t;
  save();
  const amount = it.price_mode === 'manual' ? round2((Number(it.price) || 0) * qty) : round2(pick.reduce((s, k) => s + (k.cost || 0), 0));
  return { keys: pick.map((k) => decrypt(k.enc)), amount };
}

const mask = (s) => (s.length <= 8 ? s.slice(0, 2) + '****' : s.slice(0, 4) + '****' + s.slice(-4));

function adminList() {
  return Object.values(V().items).sort((a, b) => Number(a.id) - Number(b.id)).map((it) => {
    const sold = it.keys.filter((k) => k.sold).length;
    return {
      id: it.id, name: it.name, category: it.category, desc: it.desc, on: it.on, price_mode: it.price_mode, price: it.price,
      effective_price: priceOf(it), next_cost: nextCost(it), remaining: remaining(it), sold, total: it.keys.length,
      batches: it.batches.slice().reverse().map((b) => ({ ...b, left: it.keys.filter((k) => k.batch === b.id && !k.sold).length })),
    };
  });
}

module.exports = { VaultError, CATEGORIES, get, create, update, importKeys, voidBatch, take, remaining, priceOf, adminList, mask, items: () => Object.values(V().items) };
