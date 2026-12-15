'use strict';
/**
 * 受控动态打包分发器（仅持有一次性有效装机任务密钥的进程可拉取构建产物）
 * - 使用带进程号与随机熵的独立临时文件打包后原子级 rename，彻底消除并发拉取竞争
 * - 自动排除 .env* / data / node_modules / .git，仅下发纯净运行文件与编译后静态包
 */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const SUITE_ROOT = path.join(__dirname, '..', '..');
const CACHE_DIR = path.join(__dirname, '..', 'data', 'bundles');
fs.mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
try { fs.chmodSync(CACHE_DIR, 0o700); } catch {}

function buildAtomicTarball(prefix, finalName, tarArgs) {
  const rand = crypto.randomBytes(4).toString('hex');
  const tmp = path.join(CACHE_DIR, `${prefix}.${process.pid}.${Date.now()}.${rand}.tar.gz`);
  const out = path.join(CACHE_DIR, finalName);
  try {
    execFileSync('tar', ['-czf', tmp, ...tarArgs]);
    try { fs.chmodSync(tmp, 0o600); } catch {}
    const buf = fs.readFileSync(tmp);
    fs.renameSync(tmp, out);
    return buf;
  } finally {
    if (fs.existsSync(tmp)) {
      try { fs.unlinkSync(tmp); } catch {}
    }
  }
}

function buildRechargeBundle() {
  const srcDir = path.join(SUITE_ROOT, 'recharge-station');
  return buildAtomicTarball('recharge-station', 'recharge-station.tar.gz', [
    '--exclude=./data',
    '--exclude=./data/*',
    '--exclude=./.env',
    '--exclude=./.env.*',
    '--exclude=.env*',
    '--exclude=./node_modules',
    '--exclude=./.git',
    '-C', srcDir,
    '.',
  ]);
}

function buildShopThemeBundle() {
  const distDir = path.join(SUITE_ROOT, 'shop-theme', 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('shop-theme/dist 尚未构建，请先运行 bash shop-theme/build-dist.sh');
  }
  return buildAtomicTarball('shop-theme-dist', 'shop-theme-dist.tar.gz', [
    '--exclude=./suite-skin.js',
    '--exclude=./.env',
    '--exclude=./.env.*',
    '--exclude=.env*',
    '--exclude=./.git',
    '-C', distDir,
    '.',
  ]);
}

module.exports = {
  buildRechargeBundle,
  buildShopThemeBundle,
};
