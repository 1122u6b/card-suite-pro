'use strict';
/**
 * NovaPass 服务端云控代装与 Ed25519 商业授权总控中心 (cloud-master)
 * - 默认严格绑定 127.0.0.1，仅信任 TRUST_PROXY=1 且来自本机回环反代的转发头
 * - 源码与打包器常驻在站长自有服务器，客户服务器零源码残留
 * - 支持「一行限时配对指令（兼容腾讯云/阿里云/AWS 免密网页终端）」与「SSH 私钥/密码直推」双通道
 * - 支持「存量老站无损纯换皮（0 停机 · 保留全部功能模块 · 一键回滚）」与「空机四件套全栈防扫装机」
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./lib/store');
const packager = require('./lib/packager');
const scriptsGen = require('./lib/scripts-gen');
const sshRunner = require('./lib/ssh-runner');
const { SKINS } = require('../shared/skins-manifest');

const PORT = parseInt(process.env.MASTER_PORT || '3200', 10);
const HOST = process.env.MASTER_HOST || '127.0.0.1';
const ADMIN_PASSWORD = process.env.MASTER_ADMIN_PASSWORD || '';
const ADMIN_PATH = ('/' + String(process.env.MASTER_ADMIN_PATH || '/master-console').trim().replace(/^\/+|\/+$/g, ''));
const PUBLIC_DIR = path.join(__dirname, 'public');

const sessions = new Map();
const loginFails = new Map();
const SESSION_TTL = 12 * 3600e3;
const MAX_SESSIONS = 500;
const MAX_LOGIN_FAILS = 4000;
const LOGIN_WINDOW_MS = 15 * 60e3;
const LOGIN_MAX_FAILS = 8;
const CONCRETE_DOMAIN_RE = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;
const WILDCARD_DOMAIN_RE = /^(?:\*\.)?(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;
const SAFE_HOST_HDR_RE = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/;

function safeEq(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

function normIp(raw) {
  return String(raw || '').trim().replace(/^::ffff:/i, '');
}

function isLoopbackPeer(ip) {
  const clean = normIp(ip).toLowerCase();
  return clean === '127.0.0.1' || clean === '::1';
}

function isTrustedProxyReq(req) {
  const peer = normIp(req && req.socket && req.socket.remoteAddress);
  return process.env.TRUST_PROXY === '1' && isLoopbackPeer(peer);
}

function clientIp(req) {
  const peer = normIp((req && req.socket && req.socket.remoteAddress) || '127.0.0.1');
  if (isTrustedProxyReq(req)) {
    const xr = normIp(req.headers['x-real-ip']);
    if (xr) return xr;
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(normIp).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return peer || '127.0.0.1';
}

function pruneSessions(now = Date.now()) {
  for (const [k, exp] of sessions) {
    if (exp < now) sessions.delete(k);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (!oldest) break;
    sessions.delete(oldest);
  }
}

function pruneLoginFails(now = Date.now()) {
  for (const [k, rec] of loginFails) {
    if (!rec || now - rec.start > LOGIN_WINDOW_MS) loginFails.delete(k);
  }
  while (loginFails.size >= MAX_LOGIN_FAILS) {
    const oldest = loginFails.keys().next().value;
    if (oldest === undefined) break;
    loginFails.delete(oldest);
  }
}

function checkLoginLimit(ip) {
  const now = Date.now();
  const rec = loginFails.get(ip);
  if (!rec) return true;
  if (now - rec.start > LOGIN_WINDOW_MS) {
    loginFails.delete(ip);
    return true;
  }
  return rec.count < LOGIN_MAX_FAILS;
}

function recordLoginFail(ip) {
  const now = Date.now();
  const rec = loginFails.get(ip);
  if (!rec || now - rec.start > LOGIN_WINDOW_MS) {
    if (!loginFails.has(ip) && loginFails.size >= MAX_LOGIN_FAILS) {
      pruneLoginFails(now);
    }
    loginFails.set(ip, { start: now, count: 1 });
  } else {
    rec.count += 1;
  }
}

function validateDomainInput(raw, fieldLabel, { allowWildcard = true } = {}) {
  const s = String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!s) return '';
  const re = allowWildcard ? WILDCARD_DOMAIN_RE : CONCRETE_DOMAIN_RE;
  if (!re.test(s)) {
    const hint = allowWildcard ? '如 shop.example.com 或 *.example.com' : '装机任务需填具体域名，如 shop.example.com';
    const e = new Error(`${fieldLabel}域名格式不合法（${hint}）`);
    e.status = 400;
    throw e;
  }
  return s;
}

function validatePortInput(raw, fallback = '8080') {
  const s = String(raw || fallback).trim();
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) {
    const e = new Error('后端监听端口必须在 1024~65535 之间');
    e.status = 400;
    throw e;
  }
  return String(n);
}

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  });
  res.end(data);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        const err = new Error('请求体过大');
        err.status = 413;
        reject(err);
        req.destroy();
      } else {
        chunks.push(c);
      }
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    const err = new Error('JSON 请求体格式错误');
    err.status = 400;
    throw err;
  }
}

function inferMasterUrl(req) {
  if (process.env.MASTER_PUBLIC_URL) return process.env.MASTER_PUBLIC_URL.replace(/\/+$/, '');
  const proto = isTrustedProxyReq(req) && req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  const rawHost = String(req.headers.host || '').trim();
  const host = SAFE_HOST_HDR_RE.test(rawHost) ? rawHost : `127.0.0.1:${PORT}`;
  return `${proto}://${host}`;
}

function requireAdmin(req) {
  const tok = String(req.headers['x-master-token'] || '');
  const exp = sessions.get(tok);
  if (!tok || !exp || exp < Date.now()) {
    if (exp) sessions.delete(tok);
    const e = new Error('总控登录已过期，请重新登录');
    e.status = 401;
    throw e;
  }
  const method = String(req.method || 'GET').toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const origin = String(req.headers.origin || '').trim();
    const host = String(req.headers.host || '').trim().toLowerCase();
    if (origin && host) {
      let originHost = '';
      try { originHost = new URL(origin).host.toLowerCase(); } catch {}
      if (originHost !== host) {
        const e = new Error('跨站请求来源校验未通过');
        e.status = 403;
        throw e;
      }
    }
  }
}

function appendTaskLog(task, msg) {
  task.logs.push({ ts: new Date().toISOString(), msg: String(msg).slice(0, 500) });
  if (task.logs.length > 100) task.logs.splice(0, task.logs.length - 100);
  task.updated_at = new Date().toISOString();
}

function getTaskDecryptedCredentials(task) {
  if (!task) return null;
  if (task.credentials_enc) {
    try { return store.decryptCredentials(task.credentials_enc); } catch { return null; }
  }
  if (task.credentials && typeof task.credentials === 'object') return task.credentials;
  return null;
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  let m;

  if (p === '/health' && req.method === 'GET') {
    return send(res, 200, { ok: true, service: 'novapass-cloud-master' });
  }

  // 1) 一次性限时配对脚本拉取端点：curl -fsSL https://master/pair/<token> | sudo bash
  if (req.method === 'GET' && (m = p.match(/^\/pair\/([A-Za-z0-9_-]{16,80})$/))) {
    const tok = m[1];
    const task = Object.values(store.db.tasks).find((t) => t && safeEq(t.pair_token, tok));
    if (!task) return send(res, 404, 'echo "配对令牌不存在或已失效" >&2; exit 1\n', { 'Content-Type': 'text/plain; charset=utf-8' });
    if (task.pair_used) return send(res, 410, 'echo "该一次性配对指令已被使用，请回总控面板重新生成" >&2; exit 1\n', { 'Content-Type': 'text/plain; charset=utf-8' });
    if (Date.parse(task.pair_expires_at) < Date.now()) {
      return send(res, 410, 'echo "该配对指令已超过 15 分钟有效期，请回总控面板重新生成" >&2; exit 1\n', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    const lic = store.db.licenses[task.license_id];
    if (!lic || lic.revoked) {
      return send(res, 403, 'echo "关联商业授权不存在或已停用" >&2; exit 1\n', { 'Content-Type': 'text/plain; charset=utf-8' });
    }

    task.pair_used = true;
    task.status = 'running';
    task.pct = 4;
    appendTaskLog(task, '目标服务器已拉取一次性配对脚本（令牌已立即销毁防重放）');
    store.save();

    const innerScript = scriptsGen.generateProvisionScript({
      masterUrl: task.master_url || inferMasterUrl(req),
      task,
      licenseRec: lic,
    });
    const safeInner = String(innerScript).replace(/__NOVAPASS_PAYLOAD_EOF__/g, '__NOVAPASS_PAYLOAD_ESC__');
    // 包装一层落地临时文件执行器，使管道模式 curl | sudo bash 也能完整触发文件级 shred -u 自毁
    const wrapper = `#!/usr/bin/env bash
set -euo pipefail
NP_TMP="$(mktemp /tmp/.np-exec.XXXXXX.sh)"
chmod 700 "$NP_TMP"
cat > "$NP_TMP" <<'__NOVAPASS_PAYLOAD_EOF__'
${safeInner}
__NOVAPASS_PAYLOAD_EOF__
bash "$NP_TMP"
`;
    return send(res, 200, wrapper, { 'Content-Type': 'text/x-shellscript; charset=utf-8' });
  }

  // 2) 受控编译包下载端点（仅限正在执行的有效任务凭 task.secret 拉取）
  if (req.method === 'GET' && (m = p.match(/^\/api\/v1\/provision\/bundle\/([A-Za-z0-9_-]+)\/(shop-theme|recharge-station)$/))) {
    const [, taskId, target] = m;
    const secret = url.searchParams.get('secret') || '';
    const task = store.db.tasks[taskId];
    if (!task || !safeEq(task.secret, secret)) return send(res, 403, { ok: false, message: 'invalid task secret' });
    if (Date.now() - Date.parse(task.created_at) > 45 * 60e3) return send(res, 410, { ok: false, message: 'task bundle window expired' });
    const buf = target === 'shop-theme' ? packager.buildShopThemeBundle() : packager.buildRechargeBundle();
    return send(res, 200, buf, { 'Content-Type': 'application/gzip' });
  }

  // 3) 装机进度与凭据回传端点（敏感交付账密静态 AES-256-GCM 加密存储）
  if (req.method === 'POST' && p === '/api/v1/provision/report') {
    const b = await readJson(req);
    const task = store.db.tasks[String(b.task_id || '')];
    if (!task || !safeEq(task.secret, String(b.secret || ''))) return send(res, 403, { ok: false });
    if (typeof b.pct === 'number') task.pct = Math.max(0, Math.min(100, Math.round(b.pct)));
    if (['running', 'succeeded', 'failed'].includes(b.status)) task.status = b.status;
    if (b.message) appendTaskLog(task, b.message);
    if (b.credentials && typeof b.credentials === 'object' && !Array.isArray(b.credentials)) {
      task.credentials_enc = store.encryptCredentials(b.credentials);
      delete task.credentials;
    }
    store.save();
    return send(res, 200, { ok: true });
  }

  // 4) 客户站点商业授权心跳验签与受控首次机器指纹绑定端点
  if (req.method === 'POST' && p === '/api/v1/license/heartbeat') {
    const b = await readJson(req);
    const lid = String(b.license_id || '').trim();
    const mhash = String(b.machine_hash || '').trim();
    if (!lid || !/^[A-Za-z0-9._:-]{8,128}$/.test(mhash)) {
      return send(res, 400, { ok: false, message: 'license_id and valid machine_hash are required' });
    }
    const rec = Object.hasOwn(store.db.licenses, lid) ? store.db.licenses[lid] : null;
    if (!rec) {
      const signed = store.signStatement({ license_id: lid, revoked: true, reason: '商业授权编号不存在', ts: Date.now() });
      return send(res, 200, signed);
    }

    // 所有心跳（包括首次机器绑定与后续续跳）均强制校验私有 activation_secret HMAC 证明，防止抢注劫持或伪造心跳IP
    const reqTs = Number(b.ts || 0);
    const tsValid = Number.isFinite(reqTs) && Math.abs(Date.now() - reqTs) <= 5 * 60e3;
    let proofOk = false;
    if (rec.activation_secret && tsValid && typeof b.activation_proof === 'string' && b.activation_proof.length === 64) {
      const expected = crypto.createHmac('sha256', rec.activation_secret).update(`${lid}:${mhash}:${reqTs}`).digest('hex');
      proofOk = safeEq(b.activation_proof, expected);
    }
    if (!proofOk) {
      return send(res, 403, { ok: false, message: 'missing or invalid license activation proof' });
    }

    rec.last_heartbeat_at = new Date().toISOString();
    rec.last_ip = clientIp(req);

    if (rec.revoked) {
      store.save();
      return send(res, 200, store.signStatement({ license_id: lid, revoked: true, reason: rec.revoke_reason || '商业授权已被停用', ts: Date.now() }));
    }
    if (rec.expires_at && Date.parse(rec.expires_at) < Date.now()) {
      store.save();
      return send(res, 200, store.signStatement({ license_id: lid, revoked: true, reason: '商业授权已到期', ts: Date.now() }));
    }

    let updated_license = null;
    if (!rec.machine_hash) {
      // 仅当 machine_hash 未绑定时允许一次性写入绑定
      rec.machine_hash = mhash;
      store.resignLicense(rec);
      updated_license = rec.signed_doc;
    } else if (rec.machine_hash !== mhash) {
      store.save();
      return send(res, 200, store.signStatement({
        license_id: lid,
        revoked: true,
        reason: '该授权已绑定其他服务器硬件指纹，迁移服务器请联系管理员解绑换机',
        ts: Date.now(),
      }));
    }

    store.save();
    const okSigned = store.signStatement({ license_id: lid, revoked: false, reason: '', ts: Date.now() });
    return send(res, 200, { ...okSigned, ...(updated_license ? { updated_license } : {}) });
  }

  // 5) 总控管理后台 API
  if (req.method === 'POST' && p === '/api/master/login') {
    const ip = clientIp(req);
    if (!checkLoginLimit(ip)) {
      return send(res, 429, { message: '登录尝试过于频繁，请 15 分钟后再试' });
    }
    const b = await readJson(req);
    if (!ADMIN_PASSWORD || ADMIN_PASSWORD.startsWith('change_me')) {
      return send(res, 403, { message: '请先在 .env 中设置强密码 MASTER_ADMIN_PASSWORD' });
    }
    if (!safeEq(b.password || '', ADMIN_PASSWORD)) {
      recordLoginFail(ip);
      return send(res, 401, { message: '总控密码错误' });
    }
    loginFails.delete(ip);
    pruneSessions();
    const tok = crypto.randomBytes(24).toString('base64url');
    sessions.set(tok, Date.now() + SESSION_TTL);
    return send(res, 200, { token: tok });
  }

  if (p.startsWith('/api/master/')) {
    requireAdmin(req);

    if (req.method === 'POST' && p === '/api/master/logout') {
      sessions.delete(String(req.headers['x-master-token'] || ''));
      return send(res, 200, { ok: true });
    }

    if (req.method === 'GET' && p === '/api/master/overview') {
      return send(res, 200, {
        master_url: inferMasterUrl(req),
        public_key_pem: store.keys.publicKeyPem,
        skins: Object.values(SKINS).map((s) => ({ key: s.key, name: s.name, badge: s.badge, desc: s.desc, navVariant: s.navVariant })),
        licenses: Object.values(store.db.licenses).sort((a, b) => (a.issued_at < b.issued_at ? 1 : -1)).map((l) => ({
          ...l,
          activation_secret: undefined,
        })),
        tasks: Object.values(store.db.tasks).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, 50).map((t) => {
          const rawCreds = getTaskDecryptedCredentials(t);
          return {
            ...t,
            secret: undefined,
            credentials_enc: undefined,
            has_credentials: !!rawCreds,
            credentials: rawCreds ? store.maskCredentials(rawCreds) : null,
            pair_command: !t.pair_used && Date.parse(t.pair_expires_at) > Date.now()
              ? `curl -fsSL ${t.master_url || inferMasterUrl(req)}/pair/${t.pair_token} | sudo bash`
              : '',
          };
        }),
      });
    }

    if (req.method === 'GET' && (m = p.match(/^\/api\/master\/tasks\/([A-Za-z0-9_-]+)\/credentials$/))) {
      const task = Object.hasOwn(store.db.tasks, m[1]) ? store.db.tasks[m[1]] : null;
      if (!task) return send(res, 404, { message: '装机任务不存在' });
      const creds = getTaskDecryptedCredentials(task);
      if (!creds) return send(res, 404, { message: '该任务尚无回传交付凭据' });
      return send(res, 200, { task_id: task.id, credentials: creds });
    }

    if (req.method === 'POST' && p === '/api/master/licenses') {
      const b = await readJson(req);
      const cleanShop = validateDomainInput(b.shop_domain, '卡网', { allowWildcard: true });
      const cleanRedeem = validateDomainInput(b.redeem_domain, '充值站', { allowWildcard: true });
      if (!cleanShop && !cleanRedeem) {
        return send(res, 400, { message: '请至少填写卡网域名或充值站域名之一' });
      }
      if (b.scope !== 'reskin_only' && !cleanRedeem && !cleanShop) {
        return send(res, 400, { message: '全套授权请填写绑定域名' });
      }
      const rec = store.issueLicense({ ...b, shop_domain: cleanShop, redeem_domain: cleanRedeem });
      return send(res, 200, { ...rec, activation_secret: undefined });
    }

    if (req.method === 'POST' && p === '/api/master/licenses/toggle-revoke') {
      const b = await readJson(req);
      const rec = store.db.licenses[String(b.license_id || '')];
      if (!rec) return send(res, 404, { message: '授权不存在' });
      rec.revoked = !!b.revoked;
      rec.revoke_reason = rec.revoked ? String(b.reason || '管理员在总控后台手动吊销').slice(0, 120) : '';
      store.save();
      return send(res, 200, { ...rec, activation_secret: undefined });
    }

    if (req.method === 'POST' && p === '/api/master/licenses/unbind-machine') {
      const b = await readJson(req);
      const rec = store.db.licenses[String(b.license_id || '')];
      if (!rec) return send(res, 404, { message: '授权不存在' });
      rec.machine_hash = '';
      store.resignLicense(rec);
      return send(res, 200, { ...rec, activation_secret: undefined });
    }

    if (req.method === 'GET' && (m = p.match(/^\/api\/master\/licenses\/([A-Za-z0-9_-]+)\/files$/))) {
      const rec = store.db.licenses[m[1]];
      if (!rec) return send(res, 404, { message: '授权不存在' });
      const rawEd = url.searchParams.get('edition') || rec.default_skin || 'emerald';
      const edition = Object.hasOwn(SKINS, rawEd) ? rawEd : 'emerald';
      const serverLicenseDoc = {
        ...rec.signed_doc,
        ...(rec.activation_secret ? { activation_secret: rec.activation_secret } : {}),
      };
      return send(res, 200, {
        license_json: JSON.stringify(serverLicenseDoc, null, 2),
        master_public_pem: store.keys.publicKeyPem,
        suite_skin_js: scriptsGen.buildSuiteSkinJs({
          edition,
          redeemDomain: rec.redeem_domain,
          licenseDoc: rec.signed_doc,
        }),
      });
    }

    if (req.method === 'POST' && p === '/api/master/tasks') {
      const b = await readJson(req);
      const inShopDomain = b.shop_domain ? validateDomainInput(b.shop_domain, '卡网', { allowWildcard: false }) : '';
      const inRedeemDomain = b.redeem_domain ? validateDomainInput(b.redeem_domain, '充值站', { allowWildcard: false }) : '';
      const cleanDjPort = validatePortInput(b.dj_port, '8080');
      let lic = b.license_id ? store.db.licenses[String(b.license_id)] : null;
      if (!lic) {
        if (!inShopDomain && !inRedeemDomain) return send(res, 400, { message: '请选择已有授权或填写要绑定的域名' });
        lic = store.issueLicense({
          customer: b.customer || '代装客户',
          shop_domain: inShopDomain,
          redeem_domain: inRedeemDomain,
          scope: b.mode === 'reskin' ? 'reskin_only' : 'full_suite',
          default_skin: Object.hasOwn(SKINS, b.edition) ? b.edition : 'emerald',
          expires_days: b.expires_days || 0,
        });
      }
      if (lic.revoked) return send(res, 400, { message: '该授权已被吊销，请先恢复授权' });

      const resolvedShop = inShopDomain || (lic.shop_domain && !lic.shop_domain.startsWith('*.') ? lic.shop_domain : '');
      const resolvedRedeem = inRedeemDomain || (lic.redeem_domain && !lic.redeem_domain.startsWith('*.') ? lic.redeem_domain : '');
      if (!resolvedShop && !resolvedRedeem) {
        return send(res, 400, { message: '泛域名授权在装机时请填写本次要部署的具体子域名（如 shop.example.com）' });
      }

      if (b.delivery === 'ssh' && b.ssh_host) {
        try {
          sshRunner.validateSshTargetSync(b.ssh_host, b.ssh_user || 'root');
        } catch (sshErr) {
          return send(res, 400, { message: sshErr.message });
        }
      }

      const id = 'TSK-' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString('hex').toUpperCase();
      const pair_token = crypto.randomBytes(24).toString('base64url');
      const secret = crypto.randomBytes(24).toString('base64url');
      const edition = Object.hasOwn(SKINS, b.edition) ? b.edition : (lic.default_skin || 'emerald');
      const mode = b.mode === 'reskin' ? 'reskin' : 'fresh';
      const nowIso = new Date().toISOString();
      const masterUrl = inferMasterUrl(req);
      const task = {
        id,
        pair_token,
        pair_expires_at: new Date(Date.now() + 15 * 60e3).toISOString(),
        pair_used: false,
        secret,
        master_url: masterUrl,
        license_id: lic.license_id,
        customer: lic.customer,
        mode,
        edition,
        shop_domain: resolvedShop,
        redeem_domain: resolvedRedeem,
        epay_allow_ips: String(b.epay_allow_ips || '').trim(),
        dj_port: cleanDjPort,
        status: 'pending',
        pct: 0,
        logs: [{ ts: nowIso, msg: `已创建${mode === 'reskin' ? '「存量老站无损纯换皮」' : '「空服务器全新四件套装机」'}任务，等待目标服务器连接` }],
        credentials_enc: null,
        created_at: nowIso,
        updated_at: nowIso,
      };
      store.db.tasks[id] = task;
      store.save();

      const pairCommand = `curl -fsSL ${masterUrl}/pair/${pair_token} | sudo bash`;

      // 若填写了 SSH 直连信息，立即在后台异步发起远程推送
      if (b.delivery === 'ssh' && b.ssh_host) {
        appendTaskLog(task, `正在通过 SSH 连接 ${b.ssh_user || 'root'}@${b.ssh_host}:${b.ssh_port || 22} 推送执行…`);
        store.save();
        sshRunner.runRemotePairViaSsh({
          host: b.ssh_host,
          port: b.ssh_port || 22,
          username: b.ssh_user || 'root',
          authType: b.ssh_auth_type === 'password' ? 'password' : 'key',
          privateKey: b.ssh_private_key || '',
          password: b.ssh_password || '',
          sudoPassword: b.ssh_sudo_password || '',
          pairCommand,
          onLog: (line) => { appendTaskLog(task, line); store.save(); },
        }).catch((err) => {
          if (task.status !== 'succeeded') {
            task.status = 'failed';
            appendTaskLog(task, 'SSH 推送中断：' + err.message);
            store.save();
          }
        });
      }

      return send(res, 200, {
        task_id: id,
        license_id: lic.license_id,
        pair_command: pairCommand,
        pair_expires_at: task.pair_expires_at,
      });
    }
  }

  // 静态总控面板入口（仅放行配置的隐藏路径）
  if (req.method === 'GET' && (p === ADMIN_PATH || p === ADMIN_PATH + '/')) {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    return send(res, 200, html, { 'Content-Type': 'text/html; charset=utf-8' });
  }
  if (req.method === 'GET' && p === '/master-assets/app.js') {
    const js = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
    return send(res, 200, js, { 'Content-Type': 'text/javascript; charset=utf-8' });
  }

  return send(res, 404, 'Not Found', { 'Content-Type': 'text/plain; charset=utf-8' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    const status = e.status || 500;
    send(res, status, { message: e.message || '内部错误' });
  });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`[NovaPass Cloud Master] 已启动 -> http://${HOST}:${PORT}${ADMIN_PATH}`);
  });
}

module.exports = server;
