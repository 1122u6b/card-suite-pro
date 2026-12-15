'use strict';
/**
 * 全链路自动化测试与零私人信息残留安全审计套件
 * 覆盖：
 *  1. Ed25519 签名、验签、scope 权限隔离、域名防篡改（含生产禁用 loopback 绕过）、过期拦截、机器指纹绑定
 *  2. SSH 执行器安全校验（禁止前导 '-' 选项注入、内网/元数据 SSRF 拦截、sudo 密码纯 stdin 管道零命令行暴露）
 *  3. 配对装机/换皮脚本检验（Dujiao bootstrap 密码注入、单域名按需生成 Caddy 块、AWK 原地替换防重复块）
 *  4. Cloud Master + Recharge Station 双进程真实联调（含加密凭据落盘、泛域名签发、激活证明防抢注、吊销/恢复、畸形头部防护）
 *  5. 存储层防覆盖保护（损坏 JSON 自动备份 .corrupt.<ts>.bak 并拒绝覆盖）与 SSRF IPv6 映射拦截
 *  6. 全仓（含本测试文件自身）基于 SHA-256 摘要的零明文敏感标识扫描
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const licCrypto = require('../shared/license-crypto');
const { SKINS, buildSkinCss } = require('../shared/skins-manifest');
const sshRunner = require('../cloud-master/lib/ssh-runner');
const scriptsGen = require('../cloud-master/lib/scripts-gen');

const REPO_ROOT = path.join(__dirname, '..');

// 15 个历史私有品牌/IP前缀/卡头/路径/禁配色的离线小写 SHA-256 摘要集合（仓库内零明文保存）
const FORBIDDEN_PRIVATE_SHA256 = new Set([
  '584919d48adb68403fc23f78e086bc4cfca30dc0796855b7c44050de730e9575',
  '564c41935433af72e78e38a3551ee0ed48053d75af6a554d68a28b0ef1cf227b',
  'f3f003e61587dca19851e95319d44af9c7349ace7ceebfbd6f2579d64266e1b2',
  'ed3ab70366088e62f9ededfaa396cea9f687db2ff95acd557e6d078fb00b6dae',
  '7107223247808d98d90552b91046db82fcab8fe2362fbd6318c45b7218298737',
  '195b215a5f9c3d805e847adbc2cde6f541b376d225c17154525985bc184f55fe',
  'f586866db981794b1a1b555f27cdcf8591519ffcccd9c1345c2065ffcbd431a8',
  '7223cc2d0b823f8919e58e8f734bc319ddb34a405c11edc6995d8a05f713df8c',
  '0dee5831776b6305be30d0bcaa812601be5833cf3250beb6206f1f85cf918c78',
  '7e1addc9e61f2707b1651df2e04971748146bf0d098e2509c314d2e20483f459',
  '2aad25e1afbfb2ff1c0589b92fc8e07fbe347d1d55ea59ab38a17f0e2de6b04e',
  '95ca1a43eb7bb2d5758d7adf38764b25e3910889fa74f34b48c315329f8e338c',
  '09e2ce6cfdb47f2ebcb7a8470967791e843666e0a5ee37400ac88f5dd4929d81',
  'ddec4da31fc3f28922bf68309417eb2bdafb4c1b4bc33330ded3e7431882241f',
  '8f4e0ed32528057f0248fcb1deede9c371124fdfed1180a442fbb35f3d1a9881',
]);

function sha256Lower(token) {
  return crypto.createHash('sha256').update(String(token).toLowerCase(), 'utf8').digest('hex');
}

function waitPortReady(url, timeoutMs = 10000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const res = await fetch(url);
        if (res.ok) return resolve();
      } catch { /* retry */ }
      if (Date.now() - start > timeoutMs) return reject(new Error('Timeout waiting for ' + url));
      setTimeout(tick, 150);
    };
    tick();
  });
}

async function testCryptoAndSkins() {
  console.log('▶ [1/6] 测试 Ed25519 非对称商业授权算法、Scope 隔离与四套姊妹皮肤清单...');
  assert.deepStrictEqual(Object.keys(SKINS), ['emerald', 'cobalt', 'celadon', 'bronze']);
  const css = buildSkinCss('cobalt');
  assert(css.includes('--primary: #1d56d8;'));

  const kp = licCrypto.generateMasterKeyPair();
  const doc = licCrypto.signLicense({
    license_id: 'LIC-TEST-01',
    customer: '测试商户',
    shop_domain: 'shop.demo-client.org',
    redeem_domain: 'pay.demo-client.org',
    scope: 'full_suite',
    allowed_skins: ['emerald', 'cobalt'],
    default_skin: 'emerald',
    machine_hash: 'mhash_abc123',
  }, kp.privateKeyPem);

  // 正常域名 + 正常机器指纹 -> 通过
  const ok = licCrypto.verifyLicense(doc, kp.publicKeyPem, {
    expectedRole: 'redeem',
    requestHost: 'pay.demo-client.org',
    machineHash: 'mhash_abc123',
    skin: 'cobalt',
  });
  assert.strictEqual(ok.valid, true);

  // 生产环境禁止使用 Host: 127.0.0.1 / localhost 绕过域名绑定
  const loopbackBypassAttempt = licCrypto.verifyLicense(doc, kp.publicKeyPem, {
    expectedRole: 'redeem',
    requestHost: '127.0.0.1',
    machineHash: 'mhash_abc123',
  });
  assert.strictEqual(loopbackBypassAttempt.valid, false);
  assert.strictEqual(loopbackBypassAttempt.code, 'domain_mismatch');

  // reskin_only 授权严禁用于激活充值站后端 (expectedRole === 'redeem')
  const reskinOnlyDoc = licCrypto.signLicense({
    license_id: 'LIC-RESKIN-01',
    customer: '纯换皮商户',
    shop_domain: 'shop.demo-client.org',
    redeem_domain: 'pay.demo-client.org',
    scope: 'reskin_only',
  }, kp.privateKeyPem);
  const reskinOnRedeem = licCrypto.verifyLicense(reskinOnlyDoc, kp.publicKeyPem, {
    expectedRole: 'redeem',
    requestHost: 'pay.demo-client.org',
  });
  assert.strictEqual(reskinOnRedeem.valid, false);
  assert.strictEqual(reskinOnRedeem.code, 'scope_not_allowed');

  // 缺失绑定域名或 '*' 通配符必须拦截
  const emptyBoundDoc = licCrypto.signLicense({
    license_id: 'LIC-NOBOUND-01',
    customer: '缺省域名测试',
    shop_domain: 'shop.demo-client.org',
    redeem_domain: '',
    scope: 'full_suite',
  }, kp.privateKeyPem);
  const emptyBoundRes = licCrypto.verifyLicense(emptyBoundDoc, kp.publicKeyPem, {
    expectedRole: 'redeem',
    requestHost: 'pay.demo-client.org',
  });
  assert.strictEqual(emptyBoundRes.valid, false);
  assert.strictEqual(emptyBoundRes.code, 'missing_bound_domain');

  // 泛子域名 *.demo-client.org 匹配测试
  const wildDoc = licCrypto.signLicense({
    license_id: 'LIC-WILD-01',
    customer: '泛域名客户',
    shop_domain: '*.demo-client.org',
    redeem_domain: '*.pay-client.org',
    scope: 'full_suite',
  }, kp.privateKeyPem);
  assert.strictEqual(licCrypto.verifyLicense(wildDoc, kp.publicKeyPem, {
    expectedRole: 'shop',
    requestHost: 'mall.demo-client.org',
  }).valid, true);

  // 盗版未授权域名 -> 拦截
  const badDomain = licCrypto.verifyLicense(doc, kp.publicKeyPem, {
    expectedRole: 'redeem',
    requestHost: 'pirate-clone.net',
    machineHash: 'mhash_abc123',
  });
  assert.strictEqual(badDomain.valid, false);
  assert.strictEqual(badDomain.code, 'domain_mismatch');

  // 拷贝到另一台服务器（机器指纹不符）-> 拦截
  const badMachine = licCrypto.verifyLicense(doc, kp.publicKeyPem, {
    expectedRole: 'redeem',
    requestHost: 'pay.demo-client.org',
    machineHash: 'other_server_hash',
  });
  assert.strictEqual(badMachine.valid, false);
  assert.strictEqual(badMachine.code, 'machine_mismatch');

  // 篡改 payload -> 签名校验失败
  const tampered = JSON.parse(JSON.stringify(doc));
  tampered.payload.redeem_domain = '*';
  const badSig = licCrypto.verifyLicense(tampered, kp.publicKeyPem);
  assert.strictEqual(badSig.valid, false);
  assert.strictEqual(badSig.code, 'invalid_signature');
  console.log('  ✓ Ed25519 验签、Scope 隔离、防 loopback 绕过、域名绑定与机器指纹校验全部通过');
}

function testSshRunnerAndCaddyInjector() {
  console.log('▶ [2/6] 测试 SSH 远程执行器防注入/SSRF 与 Caddyfile 原地无损替换...');
  // 禁止前导 '-' 参数注入
  assert.throws(() => sshRunner.validateSshTargetSync('-oProxyCommand=id', 'root'), /不合法/);
  assert.throws(() => sshRunner.validateSshTargetSync('8.8.8.8', '-oProxyCommand=id'), /不合法/);
  // 默认拦截回环、内网、链路本地元数据及 IPv4-mapped IPv6 十六进制写法
  assert.throws(() => sshRunner.validateSshTargetSync('127.0.0.1', 'root'), /安全策略拦截/);
  assert.throws(() => sshRunner.validateSshTargetSync('169.254.169.254', 'root'), /安全策略拦截/);
  assert.throws(() => sshRunner.validateSshTargetSync('::ffff:7f00:1', 'root'), /安全策略拦截/);
  assert.strictEqual(sshRunner.isBlockedSshTargetIp('::ffff:7f00:1'), true);
  assert.strictEqual(sshRunner.isBlockedSshTargetIp('64:ff9b::a9fe:a9fe'), true);
  assert.strictEqual(sshRunner.isBlockedSshTargetIp('0:0:0:0:0:0:0:1'), true);
  assert.strictEqual(sshRunner.isBlockedSshTargetIp('8.8.8.8'), false);

  // 验证 sudoPassword 与脚本决不拼接进远程命令行（彻底杜绝 ps 泄露与 $(...) 展开）
  const secretSudo = 'Sudo$ecret$(whoami)`id`!';
  const plan = sshRunner.buildRemoteExecPlan({
    cleanUser: 'ubuntu',
    sudoPassword: secretSudo,
    pairCommand: 'curl -fsSL https://master.example.com/pair/abc | bash',
  });
  assert(!plan.remoteCommand.includes(secretSudo), 'remoteCommand 绝不能包含 sudoPassword');
  assert(!plan.remoteCommand.includes('pair/abc'), 'remoteCommand 绝不能直接拼接 pairCommand');
  assert(plan.stdinPayload.startsWith(secretSudo + '\n'), 'sudoPassword 必须走 stdin 首行传入');

  // 测试 AWK Caddyfile 原地替换站点块（不重复生成第二个同名站点块，且保留其他站点与单行 tls 指令）
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-awk-test-'));
  try {
    const origCaddy = [
      'other.example.org {',
      '  reverse_proxy 127.0.0.1:9000',
      '}',
      '',
      'shop.client-a.org {',
      '  tls /etc/ssl/shop.crt /etc/ssl/shop.key',
      '  reverse_proxy 127.0.0.1:8080',
      '}',
      '',
    ].join('\n');
    const newBlock = [
      'shop.client-a.org {',
      '  # __PRESERVED_TLS__',
      '  handle {',
      '    root * /opt/novapass/shop-skins/current',
      '  }',
      '}',
    ].join('\n');
    const origFile = path.join(tmpDir, 'Caddyfile');
    const blkFile = path.join(tmpDir, 'block.caddy');
    const awkFile = path.join(tmpDir, 'inject.awk');
    fs.writeFileSync(origFile, origCaddy);
    fs.writeFileSync(blkFile, newBlock);
    fs.writeFileSync(awkFile, scriptsGen.CADDY_INJECT_AWK);

    const out = execFileSync('awk', [
      '-v', 'target_domain=shop.client-a.org',
      '-v', `block_file=${blkFile}`,
      '-f', awkFile,
      origFile,
    ], { encoding: 'utf8' });

    const matches = out.match(/shop\.client-a\.org\s*\{/g) || [];
    assert.strictEqual(matches.length, 1, '已存在的站点块必须原地替换，严禁出现重复站点块');
    assert(out.includes('other.example.org {'), '其他无关站点块必须完整保留');
    assert(out.includes('tls /etc/ssl/shop.crt /etc/ssl/shop.key'), '原有的单行自定义 TLS 证书配置应自动保留');
    assert(out.includes('/opt/novapass/shop-skins/current'), '新静态主题目录已成功注入');

    // 测试单域名脚本（仅有 shop_domain，无 redeem_domain）的 Bash 语法与条件块控制
    const fakeLic = {
      signed_doc: licCrypto.signLicense({
        license_id: 'NP-SINGLE01',
        customer: '单域名测试',
        shop_domain: 'shop-only.example.org',
        redeem_domain: '',
        scope: 'reskin_only',
      }, licCrypto.generateMasterKeyPair().privateKeyPem),
    };
    const reskinSh = scriptsGen.generateProvisionScript({
      masterUrl: 'https://master.example.org',
      task: { id: 'TSK-1', secret: 'sec123', mode: 'reskin', edition: 'emerald', shop_domain: 'shop-only.example.org', redeem_domain: '' },
      licenseRec: fakeLic,
    });
    const freshSingleSh = scriptsGen.generateProvisionScript({
      masterUrl: 'https://master.example.org',
      task: { id: 'TSK-2', secret: 'sec456', mode: 'fresh', edition: 'cobalt', shop_domain: 'shop-only.example.org', redeem_domain: '' },
      licenseRec: fakeLic,
    });
    assert(freshSingleSh.includes('default_admin_password: "$DJ_ADMIN_PASS"'), '新装脚本必须将 $DJ_ADMIN_PASS 注入 Dujiao bootstrap 配置');
    assert(!freshSingleSh.includes('tar -xz -C /opt/dujiao-next || true'), 'Dujiao 核心包下载解压失败必须 fail-fast 禁止 || true');
    fs.writeFileSync(path.join(tmpDir, 'reskin.sh'), reskinSh);
    fs.writeFileSync(path.join(tmpDir, 'fresh-single.sh'), freshSingleSh);
    execFileSync('bash', ['-n', path.join(tmpDir, 'reskin.sh')]);
    execFileSync('bash', ['-n', path.join(tmpDir, 'fresh-single.sh')]);
    execFileSync('bash', ['-n', path.join(REPO_ROOT, 'cloud-master', 'deploy-master.sh')]);
    execFileSync('bash', ['-n', path.join(REPO_ROOT, 'shop-theme', 'build-dist.sh')]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('  ✓ SSH 参数防注入/SSRF/stdin 管道、Caddyfile 原地注入与全部 Bash 脚本语法校验通过');
}

function testStoreCorruptionProtectionAndRechargeHelpers() {
  console.log('▶ [3/6] 测试存储损坏防覆盖保护 (.corrupt.bak)、IPv6 SSRF 拦截与 MOCK_SPEED 边界...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-store-test-'));
  try {
    // 1. 测试 cloud-master/lib/store.js 遇到损坏 master-ed25519.json 绝不覆盖，而是备份并抛错
    const cmData = path.join(tmpDir, 'cm-corrupt');
    fs.mkdirSync(cmData, { recursive: true });
    const badKeyPath = path.join(cmData, 'master-ed25519.json');
    fs.writeFileSync(badKeyPath, '{corrupt-json');
    let cmFailed = false;
    try {
      execFileSync(process.execPath, ['-e', 'require("./cloud-master/lib/store")'], {
        cwd: REPO_ROOT,
        env: { ...process.env, MASTER_DATA_DIR: cmData },
        stdio: 'pipe',
      });
    } catch {
      cmFailed = true;
    }
    assert.strictEqual(cmFailed, true, '损坏的 master-ed25519.json 必须立即抛错拒绝启动覆盖');
    assert.strictEqual(fs.readFileSync(badKeyPath, 'utf8'), '{corrupt-json', '原损坏主密钥文件不得被覆盖');
    assert(fs.readdirSync(cmData).some((f) => f.startsWith('master-ed25519.json.corrupt.') && f.endsWith('.bak')), '必须生成 .corrupt.<ts>.bak 备份');

    // 2. 测试 recharge-station/lib/store.js 遇到损坏 db.json 绝不覆盖，而是备份并抛错
    const rsData = path.join(tmpDir, 'rs-corrupt');
    fs.mkdirSync(rsData, { recursive: true });
    const badDbPath = path.join(rsData, 'db.json');
    fs.writeFileSync(badDbPath, '{broken-db');
    let rsFailed = false;
    try {
      execFileSync(process.execPath, ['-e', 'require("./recharge-station/lib/store")'], {
        cwd: REPO_ROOT,
        env: { ...process.env, DATA_DIR: rsData },
        stdio: 'pipe',
      });
    } catch {
      rsFailed = true;
    }
    assert.strictEqual(rsFailed, true, '损坏的 db.json 必须立即抛错拒绝静默清空');
    assert.strictEqual(fs.readFileSync(badDbPath, 'utf8'), '{broken-db', '原损坏 db.json 不得被覆盖');
    assert(fs.readdirSync(rsData).some((f) => f.startsWith('db.json.corrupt.') && f.endsWith('.bak')), '必须生成 db.json.corrupt.<ts>.bak 备份');

    // 3. 在独立子进程测试 upstream/sheerid 的 ::ffff:7f00:1 SSRF 拦截、MOCK_SPEED=0 防护与 72h 离线宽限期
    const subCheck = `
      const assert = require('assert');
      const upstream = require('./recharge-station/lib/upstream');
      const sheerid = require('./recharge-station/lib/sheerid');
      const direct = require('./recharge-station/lib/direct');
      const cfg = require('./recharge-station/lib/config');
      const licenseGuard = require('./recharge-station/lib/license-guard');
      const licCrypto = require('./recharge-station/lib/license-crypto');
      const fs = require('fs');
      const path = require('path');

      assert.strictEqual(upstream.isPrivateHost('::ffff:7f00:1'), true);
      assert.strictEqual(upstream.isPrivateHost('::ffff:127.0.0.1'), true);
      assert.strictEqual(upstream.isPrivateHost('0:0:0:0:0:0:0:1'), true);
      assert.strictEqual(upstream.isPrivateHost('64:ff9b::7f00:1'), true);
      assert.strictEqual(upstream.isPrivateHost('2002:7f00:1::'), true);
      assert.strictEqual(sheerid.isBlockedPrivateIp('::ffff:7f00:1', { allowLoopback: false }), true);
      assert.strictEqual(sheerid.isBlockedPrivateIp('::ffff:a9fe:a9fe', { allowLoopback: true }), true);

      cfg.MOCK_SPEED = 0;
      assert.strictEqual(direct.pollIntervalMs('mock'), 1200);
      cfg.MOCK_SPEED = NaN;
      assert.strictEqual(direct.pollIntervalMs('mock'), 1200);

      // 验证 72 小时离线宽限期超时锁定
      const kp = licCrypto.generateMasterKeyPair();
      const doc = licCrypto.signLicense({
        license_id: 'LIC-GRACE-01',
        customer: 'GraceTest',
        shop_domain: 'shop.grace.org',
        redeem_domain: 'pay.grace.org',
        scope: 'full_suite',
      }, kp.privateKeyPem);
      fs.writeFileSync(cfg.LICENSE_FILE, JSON.stringify(doc));
      fs.writeFileSync(cfg.LICENSE_PUBKEY_FILE, kp.publicKeyPem);
      cfg.REQUIRE_LICENSE = true;
      cfg.MASTER_HEARTBEAT_URL = 'http://127.0.0.1:9';
      licenseGuard.reload();

      const withinGrace = licenseGuard.checkRequest({ headers: { host: 'pay.grace.org' } }, 'emerald');
      assert.strictEqual(withinGrace.valid, true);

      const expiredAnchor = new Date(Date.now() - 73 * 3600 * 1000).toISOString();
      licenseGuard._setHeartbeatForTest({ first_seen_at: expiredAnchor, last_ok_at: expiredAnchor });
      const pastGrace = licenseGuard.checkRequest({ headers: { host: 'pay.grace.org' } }, 'emerald');
      assert.strictEqual(pastGrace.valid, false);
      assert.strictEqual(pastGrace.code, 'heartbeat_grace_expired');
    `;
    const cleanRsDir = path.join(tmpDir, 'rs-clean');
    fs.mkdirSync(cleanRsDir, { recursive: true });
    execFileSync(process.execPath, ['-e', subCheck], {
      cwd: REPO_ROOT,
      env: { ...process.env, DATA_DIR: cleanRsDir, MOCK_SPEED: '0' },
      stdio: 'pipe',
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('  ✓ 存储损坏备份防覆盖、十六进制 IPv4-mapped IPv6 SSRF 拦截、72h 宽限期与 MOCK_SPEED 保护全部通过');
}

async function testLiveMasterAndRechargeIntegration() {
  console.log('▶ [4/6] 测试 Cloud Master 与 Recharge Station 双进程真实联调...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'np-suite-e2e-'));
  const masterData = path.join(tmpDir, 'master-data');
  const rsData = path.join(tmpDir, 'rs-data');
  fs.mkdirSync(masterData, { recursive: true });
  fs.mkdirSync(rsData, { recursive: true });

  const masterPort = 13200 + Math.floor(Math.random() * 1000);
  const rsPort = 14300 + Math.floor(Math.random() * 1000);
  const masterBase = `http://127.0.0.1:${masterPort}`;
  const rsBase = `http://127.0.0.1:${rsPort}`;

  const masterProc = spawn(process.execPath, [path.join(REPO_ROOT, 'cloud-master', 'server.js')], {
    env: {
      ...process.env,
      MASTER_PORT: String(masterPort),
      MASTER_DATA_DIR: masterData,
      MASTER_PUBLIC_URL: masterBase,
      MASTER_ADMIN_PASSWORD: 'MasterStrongPassword99!',
      MASTER_ADMIN_PATH: '/mc-test',
    },
    stdio: 'pipe',
  });

  let rsProc = null;
  try {
    await waitPortReady(`${masterBase}/health`);

    // 1. 登录 Cloud Master
    const loginRes = await fetch(`${masterBase}/api/master/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'MasterStrongPassword99!' }),
    });
    assert.strictEqual(loginRes.status, 200);
    const { token: masterTok } = await loginRes.json();
    const mHeaders = { 'X-Master-Token': masterTok, 'Content-Type': 'application/json' };

    // 1b. 测试泛域名 *.client-wild.org 授权签发与证书文件导出
    const wildLicRes = await fetch(`${masterBase}/api/master/licenses`, {
      method: 'POST',
      headers: mHeaders,
      body: JSON.stringify({
        customer: '泛域名企业客户',
        shop_domain: '*.client-wild.org',
        redeem_domain: '*.pay-wild.org',
        scope: 'full_suite',
      }),
    });
    assert.strictEqual(wildLicRes.status, 200);
    const wildLic = await wildLicRes.json();
    const wildFilesRes = await fetch(`${masterBase}/api/master/licenses/${wildLic.license_id}/files`, { headers: mHeaders });
    assert.strictEqual(wildFilesRes.status, 200);

    // 2. 创建装机任务（同时自动签发绑定 shop.client-a.org / pay.client-a.org 的 Ed25519 授权）
    const taskRes = await fetch(`${masterBase}/api/master/tasks`, {
      method: 'POST',
      headers: mHeaders,
      body: JSON.stringify({
        customer: 'E2E 测试客户',
        shop_domain: 'shop.client-a.org',
        redeem_domain: 'pay.client-a.org',
        mode: 'fresh',
        edition: 'cobalt',
        delivery: 'pair',
      }),
    });
    assert.strictEqual(taskRes.status, 200);
    const taskInfo = await taskRes.json();
    assert(taskInfo.pair_command.includes('/pair/'));

    // 3. 验证单次配对脚本拉取 + bash -n 语法检查 + 防重放二次拦截
    const pairUrl = taskInfo.pair_command.match(/http:\/\/[^\s]+/)[0];
    const pull1 = await fetch(pairUrl);
    assert.strictEqual(pull1.status, 200);
    const scriptText = await pull1.text();
    const tmpSh = path.join(tmpDir, 'pair-check.sh');
    fs.writeFileSync(tmpSh, scriptText);
    execFileSync('bash', ['-n', tmpSh]);

    const pull2 = await fetch(pairUrl);
    assert.strictEqual(pull2.status, 410, '第二次拉取一次性配对链接必须返回 410 防重放');

    // 3b. 验证装机凭据回传后在 master-db.json 中使用 AES-256-GCM 静态加密，overview 脱敏，详情接口可解密
    const secMatch = scriptText.match(/TASK_SECRET="([^"]+)"/);
    assert(secMatch, '配对脚本内应包含单次任务通讯密钥');
    const repRes = await fetch(`${masterBase}/api/v1/provision/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task_id: taskInfo.task_id,
        secret: secMatch[1],
        status: 'succeeded',
        pct: 100,
        message: '模拟装机回传完成',
        credentials: { shop_admin_pass: 'SuperSecretPass987!', shop_url: 'https://shop.client-a.org' },
      }),
    });
    assert.strictEqual(repRes.status, 200);
    const rawMasterDb = fs.readFileSync(path.join(masterData, 'master-db.json'), 'utf8');
    assert(!rawMasterDb.includes('SuperSecretPass987!'), 'master-db.json 磁盘文件严禁明文保存交付密码');
    const ovRes = await (await fetch(`${masterBase}/api/master/overview`, { headers: mHeaders })).json();
    const ovTask = ovRes.tasks.find((t) => t.id === taskInfo.task_id);
    assert(ovTask && ovTask.credentials.shop_admin_pass.includes('••••'), '/api/master/overview 必须对交付密码进行脱敏掩码');
    const decCredRes = await (await fetch(`${masterBase}/api/master/tasks/${taskInfo.task_id}/credentials`, { headers: mHeaders })).json();
    assert.strictEqual(decCredRes.credentials.shop_admin_pass, 'SuperSecretPass987!');

    // 3c. 验证未持有 activation_secret 的外部攻击者无法抢注绑定心跳 machine_hash
    const unauthHb = await fetch(`${masterBase}/api/v1/license/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ license_id: taskInfo.license_id, machine_hash: 'attacker_fake_machine_99' }),
    });
    assert.strictEqual(unauthHb.status, 403, '无有效 activation_proof 的心跳抢注请求必须返回 403');

    // 4. 下载该授权的 license.json 与 master-public.pem 并启动 Recharge Station
    const filesRes = await fetch(`${masterBase}/api/master/licenses/${taskInfo.license_id}/files?edition=cobalt`, { headers: mHeaders });
    assert.strictEqual(filesRes.status, 200);
    const licFiles = await filesRes.json();
    fs.writeFileSync(path.join(rsData, 'license.json'), licFiles.license_json, { mode: 0o600 });
    fs.writeFileSync(path.join(rsData, 'master-public.pem'), licFiles.master_public_pem, { mode: 0o600 });

    rsProc = spawn(process.execPath, [path.join(REPO_ROOT, 'recharge-station', 'server.js')], {
      env: {
        ...process.env,
        PORT: String(rsPort),
        HOST: '127.0.0.1',
        DATA_DIR: rsData,
        ADMIN_PASSWORD: 'RsAdminPassword88!',
        ADMIN_PATH: '/rs-adm-e2e',
        DATA_ENCRYPT_KEY: 'a'.repeat(64),
        MODE: 'mock',
        UI_EDITION: 'emerald',
        REQUIRE_LICENSE: '1',
        MASTER_HEARTBEAT_URL: masterBase,
      },
      stdio: 'pipe',
    });
    await waitPortReady(`${rsBase}/health`);

    // 5. 登录充值站后台，生成测试兑换码
    const rsLogin = await fetch(`${rsBase}/api/rs-adm-e2e/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'RsAdminPassword88!' }),
    });
    assert.strictEqual(rsLogin.status, 200);
    const { token: rsTok } = await rsLogin.json();

    const genRes = await fetch(`${rsBase}/api/rs-adm-e2e/cdks/generate`, {
      method: 'POST',
      headers: { 'X-Admin-Token': rsTok, 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: 'plus', count: 2, note: 'e2e' }),
    });
    assert.strictEqual(genRes.status, 200);
    const { codes } = await genRes.json();
    assert.strictEqual(codes.length, 2);

    // 6. 测试授权域名放行 vs 未授权域名 / loopback Host 403 拦截
    const postWithHost = (hostHdr, pathUrl, payload, extraHeaders = {}) => new Promise((resolve, reject) => {
      const data = JSON.stringify(payload);
      const req = require('http').request({
        hostname: '127.0.0.1',
        port: rsPort,
        path: pathUrl,
        method: 'POST',
        headers: {
          Host: hostHdr,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
          ...extraHeaders,
        },
      }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
      });
      req.on('error', reject);
      req.write(data);
      req.end();
    });

    const okPrev = await postWithHost('pay.client-a.org', '/api/v2/redeem/preview', { redeem_code: codes[0] });
    assert.strictEqual(okPrev.status, 200);
    assert.strictEqual(okPrev.body.ok, true);
    assert.strictEqual(okPrev.body.plan_label, 'ChatGPT Plus');

    const badHostPrev = await postWithHost('stolen-domain.xyz', '/api/v2/redeem/preview', { redeem_code: codes[0] });
    assert.strictEqual(badHostPrev.status, 403);
    assert.strictEqual(badHostPrev.body.code, 'license_invalid');

    // TRUST_PROXY 未开启时伪造 X-Forwarded-Host 不可绕过域名校验
    const spoofedXfh = await postWithHost('stolen-domain.xyz', '/api/v2/redeem/preview', { redeem_code: codes[0] }, {
      'X-Forwarded-Host': 'pay.client-a.org',
    });
    assert.strictEqual(spoofedXfh.status, 403);

    // 生产模式下 Host: 127.0.0.1 也严禁绕过前台业务接口域名绑定
    const loopbackHostPrev = await postWithHost(`127.0.0.1:${rsPort}`, '/api/v2/redeem/preview', { redeem_code: codes[0] });
    assert.strictEqual(loopbackHostPrev.status, 403);

    // 7. 测试后台敏感操作二次密码确认（含畸形百分号编码返回 400 不崩溃）+ 四套皮肤热切换
    const malformedConfirm = await fetch(`${rsBase}/api/rs-adm-e2e/settings`, {
      method: 'PUT',
      headers: {
        'X-Admin-Token': rsTok,
        'X-Confirm-Password': '%E0%A4%A',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ui_edition: 'bronze' }),
    });
    assert.strictEqual(malformedConfirm.status, 400, '畸形 URL 编码的二次确认密码必须安全返回 400 而非 500');

    const noConfirmSkin = await fetch(`${rsBase}/api/rs-adm-e2e/settings`, {
      method: 'PUT',
      headers: { 'X-Admin-Token': rsTok, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ui_edition: 'bronze' }),
    });
    assert.strictEqual(noConfirmSkin.status, 403, '未传二次确认密码必须拦截敏感修改');

    const okConfirmSkin = await fetch(`${rsBase}/api/rs-adm-e2e/settings`, {
      method: 'PUT',
      headers: {
        'X-Admin-Token': rsTok,
        'X-Confirm-Password': encodeURIComponent('RsAdminPassword88!'),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ui_edition: 'bronze' }),
    });
    assert.strictEqual(okConfirmSkin.status, 200);
    const skinCss = await (await fetch(`${rsBase}/skin.css`)).text();
    assert(skinCss.includes('#8a6421'), '热切换黑金香槟皮肤后 /skin.css 应立即反映新主色');

    // 8. 测试云端心跳自动绑定机器指纹 -> 远程吊销立即锁定 -> 恢复解锁
    const sync1 = await fetch(`${rsBase}/api/rs-adm-e2e/license/sync`, {
      method: 'POST',
      headers: { 'X-Admin-Token': rsTok },
    });
    const sync1Body = await sync1.json();
    assert.strictEqual(sync1Body.valid, true);
    assert.strictEqual(sync1Body.machine_bound, true, '首次携带 activation_proof 心跳后应自动完成机器硬件指纹绑定');

    await fetch(`${masterBase}/api/master/licenses/toggle-revoke`, {
      method: 'POST',
      headers: mHeaders,
      body: JSON.stringify({ license_id: taskInfo.license_id, revoked: true, reason: '欠费停机测试' }),
    });
    await fetch(`${rsBase}/api/rs-adm-e2e/license/sync`, {
      method: 'POST',
      headers: { 'X-Admin-Token': rsTok },
    });
    const revokedPrev = await postWithHost('pay.client-a.org', '/api/v2/redeem/preview', { redeem_code: codes[0] });
    assert.strictEqual(revokedPrev.status, 403, '总控吊销后客户充值站业务接口应立即锁定');

    await fetch(`${masterBase}/api/master/licenses/toggle-revoke`, {
      method: 'POST',
      headers: mHeaders,
      body: JSON.stringify({ license_id: taskInfo.license_id, revoked: false }),
    });
    await fetch(`${rsBase}/api/rs-adm-e2e/license/sync`, {
      method: 'POST',
      headers: { 'X-Admin-Token': rsTok },
    });

    // 9. 测试模拟兑换下单到完成闭环
    const fakeJwtPayload = Buffer.from(JSON.stringify({
      exp: Math.floor(Date.now() / 1000) + 3600,
      'https://api.openai.com/profile': { email: 'buyer@example.com' },
      'https://api.openai.com/auth': { chatgpt_plan_type: 'free' },
    })).toString('base64url');
    const fakeSession = JSON.stringify({
      accessToken: `eyJhbGciOiJub25lIn0.${fakeJwtPayload}.sig`,
      sessionToken: 'sess_tok_' + 'x'.repeat(120),
      user: { email: 'buyer@example.com' },
    });

    const subRes = await postWithHost('pay.client-a.org', '/api/v2/recharge/submit', {
      redeem_code: codes[0],
      chatgpt_token: fakeSession,
    });
    assert.strictEqual(subRes.status, 200);
    const jobCreated = subRes.body;
    assert(jobCreated.job_id && jobCreated.lookup_token);

    let finalStatus = '';
    const getWithHost = (hostHdr, pathUrl) => new Promise((resolve, reject) => {
      const req = require('http').request({
        hostname: '127.0.0.1',
        port: rsPort,
        path: pathUrl,
        method: 'GET',
        headers: { Host: hostHdr },
      }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(raw) }));
      });
      req.on('error', reject);
      req.end();
    });

    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 400));
      const jr = await getWithHost('pay.client-a.org', `/api/v2/recharge/jobs/${jobCreated.job_id}?lookup_token=${encodeURIComponent(jobCreated.lookup_token)}`);
      if (jr.body && jr.body.status === 'succeeded') { finalStatus = 'succeeded'; break; }
    }
    assert.strictEqual(finalStatus, 'succeeded', '模拟升级任务应自动流转至 succeeded');
    console.log('  ✓ Cloud Master 配对防重放、凭据静态加密、心跳激活防抢注、远程吊销/恢复与充值闭环全部通过');
  } finally {
    if (rsProc) rsProc.kill('SIGTERM');
    masterProc.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function testShopThemeDistAndFrontendGuard() {
  console.log('▶ [5/6] 校验预编译卡网主题静态包 (shop-theme/dist) 与前端硬路由守卫...');
  const distIndex = path.join(REPO_ROOT, 'shop-theme', 'dist', 'index.html');
  const distSkin = path.join(REPO_ROOT, 'shop-theme', 'dist', 'suite-skin.js');
  assert(fs.existsSync(distIndex), 'shop-theme/dist/index.html 必须存在');
  assert(fs.existsSync(distSkin), 'shop-theme/dist/suite-skin.js 必须存在');
  const html = fs.readFileSync(distIndex, 'utf8');
  assert(html.includes('/suite-skin.js'), 'dist/index.html 必须引入 /suite-skin.js');

  const appVue = fs.readFileSync(path.join(REPO_ROOT, 'shop-theme', 'src-overrides', 'src', 'App.vue'), 'utf8');
  assert(appVue.includes('v-if="suiteLicenseState.valid"'), 'App.vue 必须使用 v-if="suiteLicenseState.valid" 硬隔离 RouterView');
  const suiteCfgTs = fs.readFileSync(path.join(REPO_ROOT, 'shop-theme', 'src-overrides', 'src', 'utils', 'suiteConfig.ts'), 'utf8');
  assert(suiteCfgTs.includes('DEFAULT_VENDOR_PUBKEY_DER_B64'), 'suiteConfig.ts 必须固化厂商默认验签公钥');
  assert(suiteCfgTs.includes('valid: false'), 'suiteConfig.ts 必须在初始态与异常分支严格 fail-closed');
  console.log('  ✓ shop-theme/dist 静态构建产物与前端硬路由授权守卫校验无误');
}

function extractCandidateTokens(content) {
  const candidates = new Set();
  const lower = content.toLowerCase();

  // 1. ASCII 词元与连字符词元
  for (const m of lower.matchAll(/[a-z0-9]+(?:-[a-z0-9]+)*/g)) {
    const tok = m[0];
    candidates.add(tok);
    if (tok.includes('-')) {
      for (const part of tok.split('-')) if (part) candidates.add(part);
    }
  }

  // 2. 驼峰分词与数字串（捕获 6 位 BIN 前缀）
  for (const m of content.matchAll(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+/g)) {
    const sub = m[0].toLowerCase();
    candidates.add(sub);
    if (/^\d{6,24}$/.test(sub)) {
      for (let i = 0; i <= sub.length - 6; i++) {
        candidates.add(sub.slice(i, i + 6));
      }
    }
  }

  // 3. IPv4 相邻双段前缀（例如 a.b.c.d -> a.b, b.c, c.d）
  for (const m of lower.matchAll(/(\d{1,3})(?=\.(\d{1,3}))/g)) {
    candidates.add(`${m[1]}.${m[2]}`);
  }

  // 4. CSS 6 位十六进制颜色 (#rrggbb)
  for (const m of lower.matchAll(/#[0-9a-f]{6}\b/g)) {
    candidates.add(m[0]);
  }

  // 5. 连续中文 2~4 字滑窗分词
  for (const m of content.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const run = m[0];
    for (let len = 2; len <= 4; len++) {
      for (let i = 0; i <= run.length - len; i++) {
        candidates.add(run.slice(i, i + len));
      }
    }
  }

  return candidates;
}

function testZeroPrivateLeakage() {
  console.log('▶ [6/6] 执行全仓（含测试脚本自身）SHA-256 零明文隐私残留扫描...');
  const FORBIDDEN_CDN = /cloudflare/i;
  const skipDirs = new Set(['.git', 'node_modules', 'data']);
  const safeTokenCache = new Set();
  const hits = [];

  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (/\.(js|ts|vue|html|css|json|sh|md|yml|yaml|example)$/i.test(ent.name)) {
        const content = fs.readFileSync(full, 'utf8');
        const rel = path.relative(REPO_ROOT, full);
        for (const tok of extractCandidateTokens(content)) {
          if (safeTokenCache.has(tok)) continue;
          const digest = sha256Lower(tok);
          if (FORBIDDEN_PRIVATE_SHA256.has(digest)) {
            hits.push(`${rel} -> 命中禁用私有标识摘要 (${digest.slice(0, 12)}…)`);
          } else {
            safeTokenCache.add(tok);
          }
        }
        if (!rel.startsWith('shop-theme/dist/assets/') && path.resolve(full) !== path.resolve(__filename)) {
          const m2 = content.match(FORBIDDEN_CDN);
          if (m2) hits.push(`${rel} -> 命中禁用 CDN 词 "${m2[0]}"`);
        }
      }
    }
  }
  walk(REPO_ROOT);
  if (hits.length) {
    throw new Error('发现未脱敏残留：\n' + hits.join('\n'));
  }
  console.log('  ✓ 全仓（含 tests/run-all-tests.js 自身）扫描 0 敏感词命中（零私人品牌、零服务器 IP、零私有渠道、零禁色）');
}

(async () => {
  await testCryptoAndSkins();
  testSshRunnerAndCaddyInjector();
  testStoreCorruptionProtectionAndRechargeHelpers();
  await testLiveMasterAndRechargeIntegration();
  testShopThemeDistAndFrontendGuard();
  testZeroPrivateLeakage();
  console.log('\n🎉 ALL SUITE TESTS & SECURITY AUDITS PASSED!');
})().catch((err) => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
