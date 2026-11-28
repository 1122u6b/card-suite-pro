'use strict';
/**
 * 受控动态打包分发器（仅持有一次性有效装机任务密钥的进程可拉取构建产物）
 * - 自动排除 .env / data / node_modules / .git，仅下发纯净运行文件与编译后静态包
 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const SUITE_ROOT = path.join(__dirname, '..', '..');
const CACHE_DIR = path.join(__dirname, '..', 'data', 'bundles');
fs.mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });

function buildRechargeBundle() {
  const srcDir = path.join(SUITE_ROOT, 'recharge-station');
  const out = path.join(CACHE_DIR, 'recharge-station.tar.gz');
  execFileSync('tar', [
    '-czf', out,
    '--exclude=./data',
    '--exclude=./.env',
    '--exclude=./node_modules',
    '--exclude=./.git',
    '-C', srcDir,
    '.',
  ]);
  return fs.readFileSync(out);
}

function buildShopThemeBundle() {
  const distDir = path.join(SUITE_ROOT, 'shop-theme', 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('shop-theme/dist 尚未构建，请先运行 bash shop-theme/build-dist.sh');
  }
  const out = path.join(CACHE_DIR, 'shop-theme-dist.tar.gz');
  execFileSync('tar', [
    '-czf', out,
    '--exclude=./suite-skin.js',
    '-C', distDir,
    '.',
  ]);
  return fs.readFileSync(out);
}

module.exports = {
  buildRechargeBundle,
  buildShopThemeBundle,
};
