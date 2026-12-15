(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '-');
  let token = sessionStorage.getItem('np_master_tok') || '';
  let curTab = 'provision';
  let state = null;
  let lastPair = null;

  const SWATCH = {
    emerald: 'linear-gradient(135deg,#0b3f2d 0%,#146c4e 52%,#0a2e22 100%)',
    cobalt: 'linear-gradient(135deg,#0f296b 0%,#1e54cf 52%,#0b1c48 100%)',
    celadon: 'linear-gradient(135deg,#184943 0%,#2c7a71 52%,#133834 100%)',
    bronze: 'linear-gradient(135deg,#211d17 0%,#574321 52%,#171410 100%)',
  };

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { el.hidden = true; }, 2800);
  }

  async function api(path, { method = 'GET', body } = {}) {
    const headers = { 'X-Master-Token': token };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch('/api/master' + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== '/login') {
      showLogin();
      throw new Error('请重新登录');
    }
    if (!res.ok) throw new Error(data.message || '请求失败');
    return data;
  }

  function showLogin() {
    $('#appView').hidden = true;
    $('#loginView').hidden = false;
    $('#pw').focus();
  }

  $('#loginBtn').onclick = async () => {
    try {
      const r = await api('/login', { method: 'POST', body: { password: $('#pw').value } });
      token = r.token;
      sessionStorage.setItem('np_master_tok', token);
      $('#pw').value = '';
      $('#loginErr').textContent = '';
      await loadAndRender();
    } catch (e) {
      $('#loginErr').textContent = e.message;
    }
  };
  $('#pw').onkeydown = (e) => { if (e.key === 'Enter') $('#loginBtn').click(); };
  $('#logoutBtn').onclick = () => {
    api('/logout', { method: 'POST' }).catch(() => {});
    token = '';
    sessionStorage.removeItem('np_master_tok');
    showLogin();
  };

  $('#tabs').onclick = (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    curTab = b.dataset.tab;
    document.querySelectorAll('#tabs .tab').forEach((x) => x.classList.toggle('on', x.dataset.tab === curTab));
    render();
  };

  async function loadAndRender() {
    state = await api('/overview');
    $('#loginView').hidden = true;
    $('#appView').hidden = false;
    render();
  }

  function render() {
    if (!state) return;
    const pane = $('#mainPane');
    if (curTab === 'provision') renderProvision(pane);
    else renderLicenses(pane);
  }

  function renderProvision(pane) {
    let mode = 'reskin';
    let edition = 'emerald';
    let delivery = 'pair';

    pane.innerHTML = `
      <div class="card">
        <h2>1. 选择装机交付模式与目标皮肤（源码零落地 · 跑完自动 shred -u 自毁）</h2>
        <p class="sub">不论选择哪种模式，核心打包文件只在装机窗口期内凭单次动态令牌流式拉取，执行完毕自动粉碎临时脚本。</p>

        <div class="mode-grid" id="modeBox">
          <button type="button" class="mode-box on" data-m="reskin">
            <b>✨ 存量老站无损纯换皮热部署（0 停机 · 推荐老客户）</b>
            <span>不动客户原有 Dujiao-Next 数据库、订单、支付插件与 46 页原生后台；自动备份生成 <code>novapass-rollback</code> 一键回滚快照，原子级热切换卡网与充值站前台皮肤。</span>
          </button>
          <button type="button" class="mode-box" data-m="fresh">
            <b>🚀 空服务器全新四件套防扫整站装机（不套 CDN 原生四层加固）</b>
            <span>一键配齐 2GB Swap + 内核 BBR/SYN 防护 + Caddy 纯 IP 证书隐藏护盾 + 官方 Dujiao-Next v1.6.1 + 商业版充值站 + 同机回环 HMAC 自动对接。</span>
          </button>
        </div>

        <label>选择要部署的金属防伪通行证同源皮肤</label>
        <div class="skins" id="skinBox">
          ${state.skins.map((s) => `
            <button type="button" class="skin-item ${s.key === edition ? 'on' : ''}" data-sk="${esc(s.key)}">
              <div class="swatch" style="background:${SWATCH[s.key] || SWATCH.emerald}"></div>
              <div style="display:flex;justify-content:space-between;align-items:center"><b>${esc(s.name)}</b><span class="tag">${esc(s.badge)}</span></div>
              <div style="font-size:12px;color:var(--muted);margin-top:4px;white-space:normal">${esc(s.desc)}</div>
            </button>
          `).join('')}
        </div>

        <div class="form">
          <div><label>关联商业授权（选填，留空则自动按域名新签授权）</label>
            <select id="pLic"><option value="">+ 自动签发新域名绑定授权证书</option>
              ${state.licenses.filter((l) => !l.revoked).map((l) => `<option value="${esc(l.license_id)}" data-shop="${esc(l.shop_domain)}" data-redeem="${esc(l.redeem_domain)}">${esc(l.license_id)} · ${esc(l.customer)} (${esc(l.shop_domain || l.redeem_domain)})</option>`).join('')}
            </select>
          </div>
          <div><label>客户名称 / 备注</label><input id="pCust" placeholder="例如：香港客户 A"></div>
          <div><label>卡网域名（shop_domain）</label><input id="pShop" placeholder="shop.customer.com"></div>
          <div><label>充值站域名（redeem_domain）</label><input id="pRedeem" placeholder="pay.customer.com"></div>
          <div><label>易支付网关回调允许 IP（选填，防假回调）</label><input id="pEpayIps" placeholder="逗号分隔网关出口 IP"></div>
        </div>

        <div style="margin-top:18px;padding-top:16px;border-top:1px solid var(--line)">
          <label>选择执行通道</label>
          <div style="display:flex;gap:12px;margin-bottom:14px;flex-wrap:wrap">
            <button type="button" class="tab on" data-dlv="pair">⚡ 生成 15 分钟一次性网页终端配对指令（兼容腾讯云/阿里云/AWS 免密登录）</button>
            <button type="button" class="tab" data-dlv="ssh">🔑 面板直连 SSH 私钥(.pem) / 密码远程推送</button>
          </div>

          <div id="sshFields" hidden class="form" style="margin-bottom:14px">
            <div><label>目标服务器 IP</label><input id="sHost" placeholder="例如 43.134.x.x"></div>
            <div><label>SSH 端口</label><input id="sPort" value="22"></div>
            <div><label>登录用户名（支持 root / ubuntu / debian）</label><input id="sUser" value="root"></div>
            <div><label>认证方式</label><select id="sAuth"><option value="key">PEM / OpenSSH 私钥</option><option value="password">SSH 密码</option></select></div>
            <div id="sKeyWrap" style="grid-column:1/-1"><label>粘贴 .pem 私钥内容（仅驻留内存临时执行，完事自动销毁）</label><textarea id="sKey" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"></textarea></div>
            <div id="sPwWrap" hidden><label>SSH 登录密码</label><input id="sPw" type="password"></div>
            <div><label>非 root 用户的 sudo 密码（免密 sudo 可留空）</label><input id="sSudo" type="password" placeholder="免密 sudo 留空即可"></div>
          </div>

          <button id="createTaskBtn" class="btn">立即签发授权并生成云控装机任务</button>
        </div>

        <div id="pairOut" ${lastPair ? '' : 'hidden'} class="pair-box">
          ${lastPair ? renderPairBanner(lastPair) : ''}
        </div>
      </div>

      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
          <h2 style="margin:0">2. 实时装机 / 换皮任务监控与交付凭据</h2>
          <button class="btn sec sm" id="refTasks">刷新进度</button>
        </div>
        <div style="overflow-x:auto">
          <table>
            <thead><tr><th>任务号</th><th>模式 / 皮肤</th><th>绑定域名</th><th>实时进度</th><th>最新状态日志</th><th>交付结果 / 单次指令</th></tr></thead>
            <tbody>
              ${state.tasks.map((t) => {
                const lastLog = (t.logs && t.logs[t.logs.length - 1]) ? t.logs[t.logs.length - 1].msg : '-';
                const stCls = t.status === 'succeeded' ? 'ok' : t.status === 'failed' ? 'bad' : 'warn';
                return `<tr>
                  <td class="mono">${esc(t.id)}<div style="font-size:11px;color:var(--muted)">${esc(fmt(t.created_at))}</div></td>
                  <td><span class="tag">${t.mode === 'reskin' ? '老站纯换皮' : '全新整站装机'}</span> <span class="tag ok">${esc(t.edition)}</span></td>
                  <td class="mono" style="font-size:12px">${esc(t.shop_domain || '-')}<br>${esc(t.redeem_domain || '-')}</td>
                  <td><span class="pbar"><i style="width:${t.pct || 0}%"></i></span><span class="tag ${stCls}">${t.pct || 0}% · ${esc(t.status)}</span></td>
                  <td style="max-width:320px;white-space:normal;font-size:12.5px">${esc(lastLog)}</td>
                  <td>
                    ${t.credentials ? `<button class="btn sm" data-cred="${esc(t.id)}">查看交付账密</button>` : ''}
                    ${t.pair_command ? `<button class="btn sec sm" data-copycmd="${esc(t.pair_command)}">复制配对指令</button>` : ''}
                  </td>
                </tr>`;
              }).join('') || '<tr><td colspan="6" style="color:var(--muted)">暂无装机任务</td></tr>'}
            </tbody>
          </table>
        </div>
        <div id="credBox" style="margin-top:14px"></div>
      </div>
    `;

    $('#modeBox').onclick = (e) => {
      const b = e.target.closest('[data-m]');
      if (!b) return;
      mode = b.dataset.m;
      pane.querySelectorAll('#modeBox .mode-box').forEach((x) => x.classList.toggle('on', x.dataset.m === mode));
    };
    $('#skinBox').onclick = (e) => {
      const b = e.target.closest('[data-sk]');
      if (!b) return;
      edition = b.dataset.sk;
      pane.querySelectorAll('#skinBox .skin-item').forEach((x) => x.classList.toggle('on', x.dataset.sk === edition));
    };
    $('#pLic').onchange = (e) => {
      const opt = e.target.selectedOptions[0];
      if (opt && opt.value) {
        $('#pShop').value = opt.dataset.shop || '';
        $('#pRedeem').value = opt.dataset.redeem || '';
      }
    };
    pane.querySelectorAll('[data-dlv]').forEach((b) => {
      b.onclick = () => {
        delivery = b.dataset.dlv;
        pane.querySelectorAll('[data-dlv]').forEach((x) => x.classList.toggle('on', x.dataset.dlv === delivery));
        $('#sshFields').hidden = delivery !== 'ssh';
      };
    });
    $('#sAuth').onchange = (e) => {
      const isKey = e.target.value === 'key';
      $('#sKeyWrap').hidden = !isKey;
      $('#sPwWrap').hidden = isKey;
    };

    $('#createTaskBtn').onclick = async () => {
      try {
        const body = {
          license_id: $('#pLic').value,
          customer: $('#pCust').value,
          shop_domain: $('#pShop').value,
          redeem_domain: $('#pRedeem').value,
          epay_allow_ips: $('#pEpayIps').value,
          mode,
          edition,
          delivery,
          ssh_host: $('#sHost').value,
          ssh_port: $('#sPort').value,
          ssh_user: $('#sUser').value,
          ssh_auth_type: $('#sAuth').value,
          ssh_private_key: $('#sKey').value,
          ssh_password: $('#sPw').value,
          ssh_sudo_password: $('#sSudo').value,
        };
        const r = await api('/tasks', { method: 'POST', body });
        lastPair = r;
        toast(delivery === 'ssh' ? '已启动 SSH 云控推送执行！' : '已生成 15 分钟一次性配对指令！');
        await loadAndRender();
      } catch (e) {
        toast(e.message);
      }
    };

    $('#refTasks').onclick = () => loadAndRender();
    pane.onclick = async (e) => {
      const cp = e.target.closest('[data-copycmd]');
      if (cp) {
        await navigator.clipboard.writeText(cp.dataset.copycmd);
        toast('已复制一次性配对指令');
        return;
      }
      const cr = e.target.closest('[data-cred]');
      if (cr) {
        try {
          const r = await api(`/tasks/${encodeURIComponent(cr.dataset.cred)}/credentials`);
          if (r && r.credentials) {
            $('#credBox').innerHTML = `<div class="pair-box"><b>任务 ${esc(cr.dataset.cred)} 交付凭据（静态加密解密读取 · 请妥善发给客户）</b><pre class="mono" style="margin:8px 0 0;white-space:pre-wrap;word-break:break-all;font-size:12.5px">${esc(JSON.stringify(r.credentials, null, 2))}</pre></div>`;
          }
        } catch (err) {
          toast(err.message);
        }
      }
    };
  }

  function renderPairBanner(p) {
    return `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
        <b>⚡ 一次性网页终端配对指令已就绪（授权号：<span class="mono">${esc(p.license_id)}</span>）</b>
        <span class="tag warn">15 分钟内单次有效 · 拉取即销毁 · 执行完自动 shred 自毁</span>
      </div>
      <div class="pair-cmd">
        <code class="mono" style="font-size:13px;color:#4ade80">${esc(p.pair_command)}</code>
        <button class="btn sm" data-copycmd="${esc(p.pair_command)}">一键复制</button>
      </div>
      <div style="font-size:12px;color:var(--ink-2);margin-top:8px">使用方法：打开客户腾讯云 OrcaTerm / 阿里云 Workbench / AWS 网页终端，粘贴上面这一行回车即可全自动完成部署。</div>
    `;
  }

  function renderLicenses(pane) {
    pane.innerHTML = `
      <div class="card">
        <h2>签发新的 Ed25519 商业授权证书（域名 + 硬件机器指纹双重绑定）</h2>
        <p class="sub">私钥仅加密保存在当前总控机（0600），客户服务器只保存公钥与签名后的 <code>license.json</code>，篡改域名或拷贝到未授权新机器会自动锁定。</p>
        <div class="form">
          <div><label>客户名称</label><input id="lCust" placeholder="例如：星海数卡"></div>
          <div><label>绑定卡网域名（支持 *.example.com）</label><input id="lShop" placeholder="shop.example.com"></div>
          <div><label>绑定充值站域名</label><input id="lRedeem" placeholder="pay.example.com"></div>
          <div><label>授权范围</label><select id="lScope"><option value="full_suite">全套整站授权</option><option value="reskin_only">存量换皮授权</option></select></div>
          <div><label>默认皮肤</label><select id="lSkin">${state.skins.map((s) => `<option value="${esc(s.key)}">${esc(s.name)}</option>`).join('')}</select></div>
          <div><label>有效天数（0 = 永久）</label><input id="lDays" type="number" min="0" value="0"></div>
          <div><button id="issueBtn" class="btn">签发 Ed25519 授权</button></div>
        </div>
      </div>

      <div class="card">
        <h2>已签发商业授权列表（支持远程一键吊销 &amp; 迁移服务器一键解绑换机）</h2>
        <div style="overflow-x:auto">
          <table>
            <thead><tr><th>授权编号 / 客户</th><th>绑定域名（卡网 / 充值站）</th><th>硬件指纹绑定</th><th>状态 / 最近心跳</th><th>到期</th><th>操作</th></tr></thead>
            <tbody id="licBody">
              ${state.licenses.map((l) => `
                <tr>
                  <td><b class="mono">${esc(l.license_id)}</b><div style="font-size:12px;color:var(--ink-2)">${esc(l.customer)}</div></td>
                  <td class="mono" style="font-size:12.5px">商城：${esc(l.shop_domain || '-')}<br>充值：${esc(l.redeem_domain || '-')}</td>
                  <td>${l.machine_hash ? `<span class="tag ok">已锁机器</span> <code class="mono" style="font-size:11px">${esc(l.machine_hash.slice(0, 12))}…</code>` : '<span class="tag warn">待首次心跳绑定</span>'}</td>
                  <td>${l.revoked ? '<span class="tag bad">已吊销</span>' : '<span class="tag ok">正常生效</span>'}<div style="font-size:11.5px;color:var(--muted)">${l.last_heartbeat_at ? `${esc(fmt(l.last_heartbeat_at))} (${esc(l.last_ip)})` : '尚无心跳'}</div></td>
                  <td>${l.expires_at ? esc(fmt(l.expires_at)) : '永久'}</td>
                  <td>
                    <button class="btn sec sm" data-dl="${esc(l.license_id)}">证书文件</button>
                    ${l.machine_hash ? `<button class="btn sec sm" data-unbind="${esc(l.license_id)}">解绑换机</button>` : ''}
                    <button class="btn ${l.revoked ? 'sm' : 'danger sm'}" data-rev="${esc(l.license_id)}" data-cur="${l.revoked ? '1' : '0'}">${l.revoked ? '恢复授权' : '远程吊销'}</button>
                  </td>
                </tr>
              `).join('') || '<tr><td colspan="6" style="color:var(--muted)">暂无授权记录</td></tr>'}
            </tbody>
          </table>
        </div>
        <div id="licFilesBox" style="margin-top:16px"></div>
      </div>
    `;

    $('#issueBtn').onclick = async () => {
      try {
        await api('/licenses', {
          method: 'POST',
          body: {
            customer: $('#lCust').value,
            shop_domain: $('#lShop').value,
            redeem_domain: $('#lRedeem').value,
            scope: $('#lScope').value,
            default_skin: $('#lSkin').value,
            expires_days: $('#lDays').value,
          },
        });
        toast('Ed25519 授权证书签发成功');
        await loadAndRender();
      } catch (e) {
        toast(e.message);
      }
    };

    $('#licBody').onclick = async (e) => {
      const rev = e.target.closest('[data-rev]');
      if (rev) {
        const nextRev = rev.dataset.cur !== '1';
        if (nextRev && !confirm('确定远程吊销该客户的商业授权？客户站点下次心跳将立即锁定停用。')) return;
        await api('/licenses/toggle-revoke', { method: 'POST', body: { license_id: rev.dataset.rev, revoked: nextRev } });
        toast(nextRev ? '已吊销授权' : '已恢复授权');
        await loadAndRender();
        return;
      }
      const unb = e.target.closest('[data-unbind]');
      if (unb) {
        if (!confirm('确定清空该授权绑定的旧服务器硬件指纹？清空后允许客户在新服务器上重新绑定一次。')) return;
        await api('/licenses/unbind-machine', { method: 'POST', body: { license_id: unb.dataset.unbind } });
        toast('已解绑旧机器指纹并重新签发证书');
        await loadAndRender();
        return;
      }
      const dl = e.target.closest('[data-dl]');
      if (dl) {
        const files = await api(`/licenses/${encodeURIComponent(dl.dataset.dl)}/files`);
        $('#licFilesBox').innerHTML = `
          <div class="pair-box">
            <b>授权 ${esc(dl.dataset.dl)} 签名证书与前端配置文件</b>
            <div class="grid2" style="margin-top:10px">
              <div><label>recharge-station/data/license.json</label><textarea readonly>${esc(files.license_json)}</textarea></div>
              <div><label>shop-theme/suite-skin.js（卡网前端签名配置）</label><textarea readonly>${esc(files.suite_skin_js)}</textarea></div>
            </div>
          </div>
        `;
      }
    };
  }

  setInterval(() => {
    if (token && !$('#appView').hidden && curTab === 'provision' && document.visibilityState === 'visible') {
      api('/overview').then((s) => {
        const runningBefore = state && state.tasks.some((t) => t.status === 'running' || t.status === 'pending');
        state = s;
        if (runningBefore) render();
      }).catch(() => {});
    }
  }, 5000);

  token ? loadAndRender().catch(showLogin) : showLogin();
})();
