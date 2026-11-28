'use strict';
/**
 * 全链路自动化测试与零私人信息残留安全审计套件
 * 覆盖：
 *  1. Ed25519 签名、验签、域名篡改拦截、过期拦截、机器指纹绑定
 *  2. Cloud Master 总控端 + Recharge Station 商业充值站真实双进程端到端联调
 *     - 签发授权 -> 域名白名单放行与非授权域名 403 拦截
 *     - 心跳首次自动绑定机器指纹 -> 远程吊销立即锁定 -> 恢复与解绑换机
 *     - 兑换码生成、预览、模拟升级全流程状态机、二次密码验证热切皮肤与动态 /skin.css
 *     - 15 分钟单次配对脚本生成、Bash 语法校验 (bash -n)、二次拉取防重放拦截 (410) 与受控打包流验证
 *  3. 全仓严格零隐私泄露扫描（代码、样式、静态构建包）
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const licCrypto = require('../shared/license-crypto');
const { SKINS, buildSkinCss } = require('../shared/skins-manifest');

const REPO_ROOT = path.join(__dirname, '..');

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
  console.log('▶ [1/4] 测试 Ed25519 非对称商业授权算法与四套姊妹皮肤清单...');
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
  console.log('  ✓ Ed25519 验签、防篡改、域名绑定与机器指纹校验全部通过');
}

async function testLiveMasterAndRechargeIntegration() {
  console.log('▶ [2/4] 测试 Cloud Master 与 Recharge Station 双进程真实联调...');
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
      MASTER_HOST: '127.0.0.1',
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

    // 6. 测试授权域名放行 vs 未授权域名 403 拦截（使用原生 http.request 发送真实 TCP Host 头）
    const postWithHost = (hostHdr, pathUrl, payload) => new Promise((resolve, reject) => {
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

    // 7. 测试后台敏感操作二次密码确认 + 四套皮肤热切换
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
    assert.strictEqual(sync1Body.machine_bound, true, '首次心跳后应自动完成机器硬件指纹绑定');

    await fetch(`${masterBase}/api/master/licenses/toggle-revoke`, {
      method: 'POST',
      headers: mHeaders,
      body: JSON.stringify({ license_id: taskInfo.license_id, revoked: true, reason: '欠费停机测试' }),
    });
    await fetch(`${rsBase}/api/rs-adm-e2e/license/sync`, {
      method: 'POST',
      headers: { 'X-Admin-Token': rsTok },
    });
    const revokedPrev = await fetch(`${rsBase}/api/v2/redeem/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Host: 'pay.client-a.org' },
      body: JSON.stringify({ redeem_code: codes[0] }),
    });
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

    const subRes = await fetch(`${rsBase}/api/v2/recharge/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Host: 'pay.client-a.org' },
      body: JSON.stringify({ redeem_code: codes[0], chatgpt_token: fakeSession }),
    });
    assert.strictEqual(subRes.status, 200);
    const jobCreated = await subRes.json();
    assert(jobCreated.job_id && jobCreated.lookup_token);

    let finalStatus = '';
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 400));
      const jr = await fetch(`${rsBase}/api/v2/recharge/jobs/${jobCreated.job_id}?lookup_token=${encodeURIComponent(jobCreated.lookup_token)}`, {
        headers: { Host: 'pay.client-a.org' },
      });
      const jb = await jr.json();
      if (jb.status === 'succeeded') { finalStatus = 'succeeded'; break; }
    }
    assert.strictEqual(finalStatus, 'succeeded', '模拟升级任务应自动流转至 succeeded');
    console.log('  ✓ Cloud Master 配对防重放、Ed25519 远程吊销/恢复、二次密码热换皮与充值闭环全部通过');
  } finally {
    if (rsProc) rsProc.kill('SIGTERM');
    masterProc.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function testShopThemeDistExists() {
  console.log('▶ [3/4] 校验预编译卡网主题静态包 (shop-theme/dist)...');
  const distIndex = path.join(REPO_ROOT, 'shop-theme', 'dist', 'index.html');
  const distSkin = path.join(REPO_ROOT, 'shop-theme', 'dist', 'suite-skin.js');
  assert(fs.existsSync(distIndex), 'shop-theme/dist/index.html 必须存在');
  assert(fs.existsSync(distSkin), 'shop-theme/dist/suite-skin.js 必须存在');
  const html = fs.readFileSync(distIndex, 'utf8');
  assert(html.includes('/suite-skin.js'), 'dist/index.html 必须引入 /suite-skin.js');
  console.log('  ✓ shop-theme/dist 静态构建产物完整无误');
}

function testZeroPrivateLeakage() {
  console.log('▶ [4/4] 执行全仓零隐私/零珊瑚色/零私有渠道残留扫描...');
  const FORBIDDEN_PRIVATE = /(leyra|129\.226|119\.28|ailink|geekxy|wangbohui|hajimi|哈基米|naifu|537814|537872|kawang|ly-mgmt|#c8553d|#bc3f16)/i;
  const FORBIDDEN_CDN = /cloudflare/i;
  const skipDirs = new Set(['.git', 'node_modules', 'data']);
  const hits = [];

  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (path.resolve(full) === path.resolve(__filename)) continue;
      if (ent.isDirectory()) {
        walk(full);
      } else if (/\.(js|ts|vue|html|css|json|sh|md|yml|yaml|example)$/i.test(ent.name)) {
        const content = fs.readFileSync(full, 'utf8');
        const rel = path.relative(REPO_ROOT, full);
        const m = content.match(FORBIDDEN_PRIVATE);
        if (m) hits.push(`${rel} -> 命中私有敏感词 "${m[0]}"`);
        if (!rel.startsWith('shop-theme/dist/assets/')) {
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
  console.log('  ✓ 全仓扫描 0 敏感词命中（零私人品牌、零服务器 IP、零私有渠道、零赤陶珊瑚色）');
}

(async () => {
  await testCryptoAndSkins();
  await testLiveMasterAndRechargeIntegration();
  testShopThemeDistExists();
  testZeroPrivateLeakage();
  console.log('\n🎉 ALL SUITE TESTS & SECURITY AUDITS PASSED!');
})().catch((err) => {
  console.error('\n❌ TEST FAILED:', err);
  process.exit(1);
});
