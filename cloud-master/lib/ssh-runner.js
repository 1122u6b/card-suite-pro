'use strict';
/**
 * 服务端直连 SSH 远程推送执行器（支持 .pem 私钥免密 sudo 与密码登录，私钥用完即刻覆写销毁）
 * - 严格禁止以 '-' 开头的主机名或用户名，并在目标参数前强制插入 '--' 防止 SSH 选项注入
 * - 默认拦截回环、内网、链路本地与云元数据 SSRF 目标（仅显式设置 ALLOW_LOCAL_SSH=1 时允许本地调试）
 * - sudo 密码与待执行指令全程通过 stdin 管道输入，绝不出现在远程命令行或 ps 进程参数中
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const dns = require('dns').promises;
const { spawn } = require('child_process');

const USER_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,31}$/;
const HOSTNAME_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

function isPrivateIpv4Words(a, b) {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  return false;
}

function parseIpv4Octets(str) {
  const parts = String(str || '').split('.');
  if (parts.length !== 4) return null;
  const nums = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function parseIpv6Words(raw) {
  let s = String(raw || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const pct = s.indexOf('%');
  if (pct !== -1) s = s.slice(0, pct);
  if (!s || net.isIP(s) !== 6) return null;

  const lastColon = s.lastIndexOf(':');
  if (lastColon !== -1 && s.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4Octets(s.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    s = `${s.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - left.length - right.length : 0;
  if ((halves.length === 1 && left.length !== 8) || (halves.length === 2 && fill < 1)) return null;
  const words = [...left, ...Array(fill).fill('0'), ...right].map((w) => parseInt(w, 16));
  if (words.length !== 8 || words.some((w) => !Number.isInteger(w) || w < 0 || w > 0xffff)) return null;
  return words;
}

function isBlockedSshTargetIp(ip) {
  const raw = String(ip || '').trim().replace(/^\[|\]$/g, '');
  if (!raw) return true;
  const cleanNoZone = raw.includes('%') ? raw.slice(0, raw.indexOf('%')) : raw;
  if (raw.includes('%')) return true;
  const ver = net.isIP(cleanNoZone);
  if (ver === 4) {
    const o = parseIpv4Octets(cleanNoZone);
    return !o || isPrivateIpv4Words(o[0], o[1]);
  }
  if (ver === 6) {
    const w = parseIpv6Words(cleanNoZone);
    if (!w) return true;
    const allZero6 = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0;
    // :: and ::1
    if (allZero6 && w[6] === 0 && (w[7] === 0 || w[7] === 1)) return true;
    // ::ffff:0:0/96 IPv4-mapped IPv6 (both dotted and hex forms) and ::/96 IPv4-compatible
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && (w[5] === 0xffff || w[5] === 0)) {
      const a = (w[6] >> 8) & 0xff;
      const b = w[6] & 0xff;
      return isPrivateIpv4Words(a, b);
    }
    // 64:ff9b::/96 NAT64
    if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
      const a = (w[6] >> 8) & 0xff;
      const b = w[6] & 0xff;
      return isPrivateIpv4Words(a, b);
    }
    // 2002::/16 6to4
    if (w[0] === 0x2002) {
      const a = (w[1] >> 8) & 0xff;
      const b = w[1] & 0xff;
      return isPrivateIpv4Words(a, b);
    }
    // fc00::/7 ULA, fe80::/10 link-local, ff00::/8 multicast, 2001:db8::/32 doc
    if ((w[0] & 0xfe00) === 0xfc00) return true;
    if ((w[0] & 0xffc0) === 0xfe80) return true;
    if ((w[0] & 0xff00) === 0xff00) return true;
    if (w[0] === 0x2001 && (w[1] === 0x0db8 || w[1] === 0x0000)) return true;
    return false;
  }
  return true;
}

function validateSshTargetSync(host, username) {
  const rawHost = String(host || '').trim();
  const cleanUser = String(username || 'root').trim();
  if (!rawHost || rawHost.startsWith('-') || !USER_RE.test(cleanUser)) {
    throw new Error('SSH 主机地址或用户名格式不合法');
  }
  const cleanHost = rawHost.replace(/^\[|\]$/g, '');
  if (!cleanHost || cleanHost.startsWith('-') || /[\s\0]/.test(cleanHost)) {
    throw new Error('SSH 主机地址格式不合法');
  }
  const lower = cleanHost.toLowerCase();
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(lower)) {
    throw new Error('SSH 主机地址格式不合法');
  }
  const ipVer = net.isIP(cleanHost);
  if (ipVer === 0 && !HOSTNAME_RE.test(cleanHost)) {
    throw new Error('SSH 主机地址或用户名格式不合法');
  }
  const allowLocal = process.env.ALLOW_LOCAL_SSH === '1';
  if (!allowLocal) {
    if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local') || lower.endsWith('.internal') || lower === 'metadata') {
      throw new Error('安全策略拦截：禁止通过总控 SSH 连接本机回环或内网元数据主机');
    }
    if (ipVer !== 0 && isBlockedSshTargetIp(cleanHost)) {
      throw new Error('安全策略拦截：禁止通过总控 SSH 连接回环、内网或云元数据保护 IP');
    }
  }
  return { cleanHost, cleanUser, ipVer, allowLocal };
}

async function resolveSshTargetHost(host, username) {
  const { cleanHost, cleanUser, ipVer, allowLocal } = validateSshTargetSync(host, username);
  if (ipVer !== 0 || allowLocal) {
    return { cleanHost, connectHost: cleanHost, cleanUser };
  }
  let addrs;
  try {
    addrs = await dns.lookup(cleanHost, { all: true, verbatim: true });
  } catch {
    throw new Error(`SSH 目标域名无法解析：${cleanHost}`);
  }
  if (!Array.isArray(addrs) || !addrs.length) {
    throw new Error(`SSH 目标域名无可用解析记录：${cleanHost}`);
  }
  for (const entry of addrs) {
    if (isBlockedSshTargetIp(entry.address)) {
      throw new Error('安全策略拦截：SSH 目标域名解析至内网或受保护 IP，已阻止连接');
    }
  }
  return { cleanHost, connectHost: addrs[0].address, cleanUser };
}

function buildRemoteExecPlan({ cleanUser, sudoPassword, pairCommand }) {
  const cmdScript = String(pairCommand || '').trim();
  if (!cmdScript || cmdScript.includes('\0')) {
    throw new Error('远程配对执行脚本为空或包含非法字符');
  }
  if (cleanUser === 'root') {
    return {
      remoteCommand: 'bash -s',
      stdinPayload: `${cmdScript}\n`,
    };
  }
  if (sudoPassword) {
    const cleanSudo = String(sudoPassword).replace(/[\r\n\0]/g, '');
    return {
      remoteCommand: "if sudo -n true 2>/dev/null; then tail -n +2 | sudo -n bash -s; else sudo -k -S -p '' bash -s; fi",
      stdinPayload: `${cleanSudo}\n${cmdScript}\n`,
    };
  }
  return {
    remoteCommand: 'sudo -n bash -s',
    stdinPayload: `${cmdScript}\n`,
  };
}

async function runRemotePairViaSsh({ host, port = 22, username = 'root', authType = 'key', privateKey = '', password = '', sudoPassword = '', pairCommand, onLog }) {
  const { cleanHost, connectHost, cleanUser } = await resolveSshTargetHost(host, username);
  const numPort = parseInt(port, 10);
  const cleanPort = String(Number.isInteger(numPort) && numPort >= 1 && numPort <= 65535 ? numPort : 22);
  const plan = buildRemoteExecPlan({ cleanUser, sudoPassword, pairCommand });

  return new Promise((resolve, reject) => {
    let keyFile = '';
    const cleanupKey = () => {
      if (keyFile && fs.existsSync(keyFile)) {
        try { fs.writeFileSync(keyFile, '0'.repeat(4096)); fs.unlinkSync(keyFile); } catch {}
      }
    };

    const sshArgs = [
      '-p', cleanPort,
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ConnectTimeout=12',
      '-o', 'ServerAliveInterval=15',
    ];
    if (connectHost !== cleanHost) {
      sshArgs.push('-o', `HostKeyAlias=${cleanHost}`);
    }

    let cmdBin = 'ssh';
    let cmdArgs = [];
    const env = { ...process.env };

    if (authType === 'key') {
      if (!privateKey || !privateKey.includes('PRIVATE KEY')) {
        return reject(new Error('请粘贴完整的 PEM / OpenSSH 私钥内容'));
      }
      keyFile = path.join(os.tmpdir(), 'np-ssh-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.pem');
      fs.writeFileSync(keyFile, privateKey.trim() + '\n', { mode: 0o600 });
      sshArgs.push('-o', 'BatchMode=yes', '-i', keyFile);
      cmdArgs = [...sshArgs, '--', `${cleanUser}@${connectHost}`, plan.remoteCommand];
    } else {
      if (!password) return reject(new Error('请输入 SSH 登录密码，或直接使用上方「一行配对指令」在云网页终端粘贴执行'));
      cmdBin = 'sshpass';
      env.SSHPASS = String(password);
      cmdArgs = ['-e', 'ssh', ...sshArgs, '--', `${cleanUser}@${connectHost}`, plan.remoteCommand];
    }

    const child = spawn(cmdBin, cmdArgs, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let errTail = '';

    child.stdin.on('error', () => { /* ignore EPIPE if ssh exits early */ });
    child.stdin.end(plan.stdinPayload, 'utf8');

    child.stdout.on('data', (d) => {
      const line = d.toString('utf8').trim();
      if (line && onLog) onLog(line);
    });
    child.stderr.on('data', (d) => {
      const line = d.toString('utf8').trim();
      errTail = (errTail + '\n' + line).slice(-800);
      if (line && onLog) onLog('[ssh] ' + line);
    });
    child.on('error', (err) => {
      cleanupKey();
      if (err.code === 'ENOENT' && cmdBin === 'sshpass') {
        reject(new Error('当前总控机未安装 sshpass（apt install sshpass），请改用 .pem 私钥或直接复制「一行配对指令」到客户网页终端运行'));
      } else {
        reject(err);
      }
    });
    child.on('close', (code) => {
      cleanupKey();
      if (code === 0) resolve({ ok: true });
      else reject(new Error(`远程执行退出码 ${code}：${errTail.trim() || '连接或权限异常'}`));
    });
  });
}

module.exports = {
  runRemotePairViaSsh,
  validateSshTargetSync,
  resolveSshTargetHost,
  isBlockedSshTargetIp,
  buildRemoteExecPlan,
};
