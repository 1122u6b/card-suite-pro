// 充值站前台核心逻辑（原生 JS · 真实 API 驱动 · 鎏金防伪通行证 3D 视差融合版）
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const view = $('#view');
  const I = window.icon;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TOKEN_URL = 'https://chatgpt.com/api/auth/session';
  const GEMINI_STU_URL = 'https://one.google.com/ai-student';
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };

  const S = {
    code: '', preview: null, token: '', check: null, job: store.get('job'),
    timer: null, maint: { enabled: false }, licInvalid: false, masked: false,
    site: '自助升级中心', editionName: '翡翠鎏金', clientToken: '',
  };

  async function api(path, body, retried = false) {
    let res;
    try {
      const headers = {};
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        if (S.clientToken) headers['X-Client-Token'] = S.clientToken;
      }
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const tid = ctrl ? setTimeout(() => ctrl.abort(), 35000) : 0;
      try {
        res = await fetch('/api/v2' + path, body === undefined ? { cache: 'no-store', signal: ctrl && ctrl.signal } : { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl && ctrl.signal });
      } finally { if (tid) clearTimeout(tid); }
    } catch { throw new Error('网络连接失败，请切换代理节点或关闭代理后重试。'); }
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok) {
      if (!retried && data && data.code === 'forbidden_client' && path !== '/site') {
        try { const s = await api('/site'); if (s && s.client_token) { S.clientToken = s.client_token; return await api(path, body, true); } } catch {}
      }
      const e = new Error((data && data.message) || '服务暂时不可用，请稍后重试。'); e.code = data && data.code; e.status = res.status; throw e;
    }
    return data;
  }

  function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 2600); }
  const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '-');
  const msg = (type, text) => `<div class="msg ${type}">${I({ ok: 'check', err: 'x', warn: 'alert' }[type] || 'info', 16)}<span>${esc(text)}</span></div>`;
  const STATUS = { queued: '排队中', running: '升级中', succeeded: '升级成功', failed: '升级未完成', manual_review: '结果待核查', unused: '未兑换', locked: '处理中', redeemed: '已兑换', disabled: '已停用', expired: '已过期', invalid: '无效' };
  const tone = (s) => (['succeeded', 'unused', 'redeemed'].includes(s) ? 'ok' : ['failed', 'disabled', 'expired', 'invalid'].includes(s) ? 'bad' : ['running', 'queued', 'locked'].includes(s) ? 'run' : 'warn');

  document.querySelectorAll('[data-ic]').forEach((el) => el.insertAdjacentHTML('afterbegin', I(el.dataset.ic, 16)));
  $('#year').textContent = new Date().getFullYear();
  const root = document.documentElement;
  function paintTheme() {
    const d = root.dataset.theme === 'dark';
    $('#themeBtn').innerHTML = I(d ? 'moon' : 'sun', 15) + '<span>' + (d ? '深色' : '浅色') + '</span>';
  }
  $('#themeBtn').onclick = () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('theme', root.dataset.theme); } catch {}
    paintTheme();
  };
  paintTheme();

  $('#toolDock').addEventListener('click', (e) => {
    const b = e.target.closest('[data-go]');
    if (b) go(b.dataset.go);
  });

  const is2faPath = () => location.pathname.replace(/\/+$/, '') === '/2fa';
  const routeOf = (h) => ({ '#lookup': 'lookup', '#subscription': 'subscription', '#half': 'half', '#2fa': '2fa', '#token': 'token', '#progress': 'progress' }[h] || (is2faPath() && !h ? '2fa' : 'redeem'));
  const hashOf = (name) => (name === 'redeem' ? '#upgrade' : '#' + name);
  const go = (name) => {
    const h = hashOf(name);
    if (is2faPath() && name !== '2fa') { try { history.replaceState(null, '', '/' + h); } catch {} render(); return; }
    if (location.hash === h) render(); else location.hash = h;
  };

  const STEPS = ['验证兑换码', '准备 Token', '升级处理中', '查询兑换码'];
  const STEPS_GEM = ['验证兑换码', '粘贴认证链接', '认证处理中', '查询兑换码'];

  function render() {
    clearInterval(S.timer);
    let r = routeOf(location.hash);
    if (r === 'token' && !(S.preview && S.preview.ok)) r = 'redeem';
    if (r === 'progress' && !S.job) r = 'redeem';
    if (hashOf(r) !== location.hash && location.hash) { try { history.replaceState(null, '', hashOf(r)); } catch {} }
    const step = { redeem: 1, token: 2, progress: 3, lookup: 4 }[r] || 0;
    const st = $('#stepper');
    st.hidden = !step;
    const isGemFlow = (S.preview && S.preview.product === 'gemini') || (!S.preview && S.job && S.job.product === 'gemini');
    st.innerHTML = (isGemFlow ? STEPS_GEM : STEPS).map((t, i) => {
      const n = i + 1;
      const can = n === 1 || n === 4 || (n === 3 && S.job) || (n === 2 && S.preview && S.preview.ok);
      return `<button type="button" data-step="${n}" class="${n === step ? 'on' : n < step ? 'done' : ''} ${can && n !== step ? 'go' : ''}"><span class="sn">0${n}</span><span class="st">${t}</span></button>`;
    }).join('');
    const menuKey = { token: 'redeem', progress: 'redeem' }[r] || r;
    document.querySelectorAll('#toolDock .dock-item').forEach((b) => b.classList.toggle('on', b.dataset.go === menuKey));
    ({ redeem: vRedeem, token: vToken, progress: vProgress, lookup: vLookup, subscription: vSub, half: vHalf, '2fa': v2fa }[r])();
    window.scrollTo(0, 0);
  }
  $('#stepper').addEventListener('click', (e) => {
    const b = e.target.closest('button.go');
    if (b) go({ 1: 'redeem', 2: 'token', 3: 'progress', 4: 'lookup' }[b.dataset.step]);
  });
  const heading = (eyebrow, title, sub, right) => `<div class="ph"><div><div class="eyebrow">${esc(eyebrow)}</div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div>${right || ''}</div>`;

  // ---------- 1. 验证兑换码 + 3D 金属防伪纹章通行证 ----------
  function cardHtml() {
    const tail = (S.code.replace(/[^A-Za-z0-9]/g, '').slice(-4) || '0000').toUpperCase().padStart(4, '0');
    const p = S.preview;
    const title = p && p.ok ? p.plan_label : '待核验卡密通行证';
    const badge = p && p.ok ? 'VERIFIED PASS' : 'READY TO REDEEM';
    return `<div class="card-stage" id="stage"><div class="foil-pass-card" id="payCard" role="img" aria-label="升级通行证卡片">
      <div class="shine"></div>
      <div class="fp-top"><div class="fp-chip"></div><span class="fp-pill"><i></i><span id="cardBadge">${esc(badge)}</span></span></div>
      <div class="fp-mid"><small>SELECTED ENTITLEMENT</small><strong id="cardPlan">${esc(title)}</strong></div>
      <div class="fp-perf"><span class="fp-serial">CDK •••• <span id="cardTail">${esc(tail)}</span></span><span class="fp-meta">AUTO UPGRADE<br>${esc(S.editionName)}</span></div>
    </div></div>`;
  }
  function bindCard() {
    const stage = $('#stage'), card = $('#payCard');
    if (!stage || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const hero = stage.closest('.hero');
    hero.addEventListener('mousemove', (e) => {
      const r = stage.getBoundingClientRect();
      const x = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (r.width / 1.2)));
      const y = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / (r.height / 1.2)));
      card.style.transform = `rotateX(${7 - y * 8}deg) rotateY(${-12 + x * 14}deg) rotateZ(-3deg)`;
      card.style.setProperty('--sx', `${50 + x * 40}%`); card.style.setProperty('--sy', `${30 + y * 30}%`);
    });
    hero.addEventListener('mouseleave', () => { card.style.transform = ''; });
  }
  function vRedeem() {
    view.innerHTML = `<section class="page">
      <div class="hero">
        <div>
          <div class="eyebrow">Instant Fulfillment Pass</div>
          <h1>先确认套餐，<br>再连接你的账号。</h1>
          <p>系统先读取兑换码对应的方案，再进入账号验证。处理过程会被全程保留，你可以随时使用兑换码回来查询进度。</p>
        </div>
        ${cardHtml()}
      </div>
      <div class="hr"></div>
      <div class="redeem-grid">
        <div>
          <label class="flabel" for="code">兑换码</label>
          <div class="uline"><input id="code" type="${S.masked ? 'password' : 'text'}" autocomplete="off" spellcheck="false" placeholder="请输入兑换码（CDK-XXXX-XXXX…）" value="${esc(S.code)}"><button class="eye" id="eye" type="button" aria-label="显示或隐藏兑换码">${I(S.masked ? 'eyeOff' : 'eye', 17)}</button></div>
          <div class="plan-row">
            <div class="plan-reveal" id="planBox"><span>升级套餐</span><strong>输入兑换码后会自动识别升级套餐</strong></div>
            <button id="next" class="primary" disabled>继续，验证账号 ${I('arrow', 17)}</button>
          </div>
          <p class="under-note" id="underNote">下一步，获取并验证账号 Token。</p>
          <div id="rMsg"></div>
          <div class="safe">${I('shield', 15)}账号凭证仅用于本次开通，完成后自动销毁原始密文</div>
        </div>
        <div class="side-note"><ul>
          <li>订单会保留每个确认节点。遇到网络波动时，先查询原订单，绝不会重复扣费。</li>
          <li>Plus 半价兑换码仅适用于有官方半价资格的账号，可先在顶部「Plus 半价」查询资格。</li>
          ${S.job ? '<li>检测到你有一笔进行中或近期订单，点击上方「03 升级处理中」可随时查看进度。</li>' : '<li>支持 ChatGPT、Claude、Grok 订阅直充与 Gemini 学生资格自动认证。</li>'}
        </ul></div>
      </div>
      <section class="faq">
        <div><div class="eyebrow">使用说明</div><h2>常见说明</h2><p class="small muted">兑换前先看这里，遇到状态不确定时优先查询原订单。</p></div>
        <div>
          <details><summary>需要我的账号密码吗？</summary><p>不需要。系统只使用你在当前账号 Token 页面复制的临时内容完成本次验证，不要求提供账号密码。</p></details>
          <details><summary>多久能看到处理结果？</summary><p>提交后页面会自动查询原订单状态。处理时间会受队列和上游响应影响，也可以随时使用兑换码查询进度。</p></details>
          <details><summary>失败了怎么办？</summary><p>先查询原订单，确认当前状态后再决定是否继续。明确失败时兑换码会自动退回；若提示 Token 过期或内容不完整，请重新打开 Token 页面并复制完整内容。</p></details>
          <details><summary>半价兑换码怎么用？</summary><p>半价兑换码只适用于有官方 Plus 半价资格的账号。提交前可在「Plus 半价」页查询；没有资格的账号会在提交前被拦下，不会扣款。</p></details>
          <details><summary>Claude / Grok 怎么获取登录凭证？</summary><p>输入 Claude 或 Grok 兑换码后，下一步页面有一步一图的教程：用电脑浏览器登录对应网站，按 F12，在 Application → Cookies 里复制 sessionKey（Claude）或 sso（Grok）的值即可。</p></details>
          <details><summary>Claude 账号被封了怎么办？</summary><p>Claude 只质保订阅开通成功，不保账号封禁。封号由 Anthropic 风控决定，与本站充值无关，封号后不退不换。充值前请确认账号已完成 KYC，并考虑清楚再下单。</p></details>
          <details><summary>Token 应该怎么保管？</summary><p>Token 只应在本人设备上使用，不要转发给他人。如果怀疑泄露，及时在 ChatGPT 账号设置中退出所有设备并重新登录。</p></details>
        </div>
      </section></section>`;
    bindCard();
    const input = $('#code'), next = $('#next');
    let seq = 0;
    const show = () => {
      const p = S.preview, box = $('#planBox'), isGem = p && p.product === 'gemini';
      box.className = 'plan-reveal' + (p ? (p.ok ? ' ready' : ' bad') : '');
      box.innerHTML = `<span>${isGem ? '认证项目' : '升级套餐'}</span><strong>${esc(p ? (p.ok ? p.plan_label : '兑换码暂时不可用') : '输入兑换码后会自动识别升级套餐')}</strong>${p && p.ok ? '<small class="ok-tip">✓ 兑换码核验有效</small>' : ''}`;
      next.innerHTML = `${isGem ? '继续，粘贴认证链接' : '继续，验证账号'} ${I('arrow', 17)}`;
      const un = $('#underNote');
      if (un) un.textContent = isGem ? '下一步，复制并粘贴 SheerID 学生认证链接。' : '下一步，获取并验证账号 Token。';
      const stBtns = $('#stepper') && $('#stepper').querySelectorAll('.st');
      if (stBtns && stBtns.length === 4) { stBtns[1].textContent = isGem ? '粘贴认证链接' : '准备 Token'; stBtns[2].textContent = isGem ? '认证处理中' : '升级处理中'; }
      $('#rMsg').innerHTML = p && !p.ok ? msg('err', p.message)
        : p && p.product === 'claude' ? `<div class="mt">${claudeRules(false)}</div>${msg('warn', '下一步需要用电脑浏览器获取 Claude 登录凭证，页面上有一步一图的教程。')}`
        : p && p.product === 'grok' ? msg('warn', '下一步需要用电脑浏览器获取 Grok 登录凭证，页面上有一步一图的教程。')
        : isGem ? msg('info', '下一步只需粘贴 SheerID 学生认证链接（services.sheerid.com 开头），无需提供 Google 账号密码。') : '';
      next.disabled = !(p && p.ok) || S.maint.enabled || S.licInvalid;
      const tail = $('#cardTail'), planEl = $('#cardPlan'), badgeEl = $('#cardBadge');
      if (tail) tail.textContent = (S.code.replace(/[^A-Za-z0-9]/g, '').slice(-4) || '0000').toUpperCase().padStart(4, '0');
      if (planEl) planEl.textContent = p && p.ok ? p.plan_label : (p ? '兑换码不可用' : '待核验卡密通行证');
      if (badgeEl) badgeEl.textContent = p && p.ok ? 'VERIFIED PASS' : 'READY TO REDEEM';
      if (p && p.ok) { const c = $('#payCard'); c.classList.remove('pop'); void c.offsetWidth; c.classList.add('pop'); }
    };
    const check = async () => {
      const code = input.value.trim();
      S.code = code; S.preview = null; show();
      if (code.length < 8) return;
      const my = ++seq;
      try { const p = await api('/redeem/preview', { redeem_code: code }); if (my === seq) { S.preview = p; show(); } }
      catch (e) { if (my === seq) $('#rMsg').innerHTML = msg('err', e.message); }
    };
    let t; input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(check, 420); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(t); if (!next.disabled) next.click(); else check(); } });
    $('#eye').onclick = () => { S.masked = !S.masked; input.type = S.masked ? 'password' : 'text'; $('#eye').innerHTML = I(S.masked ? 'eyeOff' : 'eye', 17); };
    next.onclick = () => go('token');
    // 支持卡网订单页带 ?cdk=CDK-XXXX 跳转自动预填核验
    const urlCdk = new URLSearchParams(location.search).get('cdk');
    if (urlCdk && !S.code) { S.code = urlCdk.trim(); input.value = S.code; }
    if (S.code && !S.preview) check(); else show();
  }

  const CRED = {
    gpt: { name: 'ChatGPT', what: 'Token', url: TOKEN_URL, open: '打开 Token 页面', placeholder: '请将 Token 粘贴到这里（chatgpt.com/api/auth/session 页面的全部内容）' },
    claude: { name: 'Claude', what: 'sessionKey', url: 'https://claude.ai', open: '打开 claude.ai', placeholder: '粘贴 sessionKey 的值，形如 sk-ant-sid01-……' },
    grok: { name: 'Grok', what: 'sso', url: 'https://grok.com', open: '打开 grok.com', placeholder: '粘贴 sso 的值，形如 eyJ……（也可以粘贴含 sso= 的整段 Cookie）' },
    gemini: { name: 'Gemini', what: '认证链接', url: GEMINI_STU_URL, open: '打开学生优惠页', placeholder: '粘贴完整认证链接：https://services.sheerid.com/verify/xxxxxxxx/?verificationId=xxxxxxxx' },
  };
  const CLAUDE_RULES = [
    ['shield', '必须先完成 KYC 再充值', '请确认这个 Claude 账号已经通过 KYC 身份验证，再提交充值。未完成验证的账号可能无法开通或开通后受限。'],
    ['alert', '只质保订阅，不保封号', 'Claude 只质保订阅开通成功，不保账号封禁。封号由 Anthropic 风控决定，与本站充值无关，封号后不退不换，请考虑清楚再下单。'],
  ];
  const claudeRules = (withAck) => `<div class="rules">
      <div class="rules-head">${I('alert', 18)}<b>Claude 充值须知</b><span>下单前请务必阅读</span></div>
      ${CLAUDE_RULES.map(([, t, d], i) => `<div class="rule"><span class="rule-no">${i + 1}</span><div><b>${t}</b><p>${d}</p></div></div>`).join('')}
      ${withAck ? '<label class="rule-ack"><input type="checkbox" id="ack"> 我已确认账号完成 KYC，并清楚封号与本站充值无关</label>' : ''}
    </div>`;

  const GUIDE = {
    claude: { host: 'claude.ai', cookie: 'sessionKey', sample: 'sk-ant-sid01-Xb3k…', prefix: 'sk-ant-', others: [['anthropic-device-id', '7c1e0b2a-…'], ['lastActiveOrg', '4f9d…'], ['cf_clearance', 'q8Zp…']] },
    grok: { host: 'grok.com', cookie: 'sso', sample: 'eyJhbGciOiJIUzI1…', prefix: 'eyJ', others: [['cf_clearance', 'Jd2k…'], ['sso-rw', 'eyJhbGciOiJIUz…'], ['x-userid', '1a2b3c…']] },
  };
  function cookieGuide(product) {
    const g = GUIDE[product], name = CRED[product].name;
    const rows = [g.others[0], [g.cookie, g.sample, true], ...g.others.slice(1)];
    return `<section class="guide-hero" id="guide">
      <div class="guide-top">
        <span class="badge-new">${I('sparkles', 14)} 新手必看</span>
        <h2>跟着 4 步拿到 ${name} 登录凭证</h2>
        <p>大约 2 分钟。需要用 <b>电脑上的 Chrome 或 Edge 浏览器</b>，手机做不了这一步。</p>
      </div>
      <ol class="gsteps">
        <li class="gstep">
          <div class="gnum">1</div><h3>打开 ${g.host} 并登录</h3>
          <p>点下面按钮打开网站，登录<b>要开通的那个账号</b>。</p>
          <div class="ill ill-browser"><div class="ib-bar"><i></i><i></i><i></i><span>${I('lock', 11)} ${g.host}</span></div><div class="ib-body"><span class="ib-avatar"></span><span class="ib-line"></span><span class="ib-line s"></span><em>已登录 ✓</em></div></div>
          <button class="primary sm" type="button" data-open="https://${g.host}">${I('external', 14)} 打开 ${g.host}</button>
        </li>
        <li class="gstep">
          <div class="gnum">2</div><h3>按键盘 F12</h3>
          <p>在 ${g.host} 页面上按 <b>F12</b>，页面右边或下面会弹出「开发者工具」。</p>
          <div class="ill ill-keys"><span class="key big">F12</span><small>按不出来？试试</small><div><span class="key">Ctrl</span>+<span class="key">Shift</span>+<span class="key">I</span></div><small>苹果电脑：<span class="key">⌥ Option</span>+<span class="key">⌘ Cmd</span>+<span class="key">I</span></small></div>
        </li>
        <li class="gstep">
          <div class="gnum">3</div><h3>点 Application → Cookies</h3>
          <p>点开发者工具顶部的 <b>Application</b>（中文叫「<b>应用</b>」），再点左边 <b>Cookies</b> 下面的 <b>https://${g.host}</b>。</p>
          <div class="ill ill-dt"><div class="dt-tabs"><span>Elements</span><span>Console</span><span class="hl">Application</span><span>»</span></div>
            <div class="dt-side"><span>Storage</span><span class="in">▸ Local storage</span><span class="in">▸ Session storage</span><span class="in">▾ Cookies</span><span class="in2 hl">https://${g.host}</span></div></div>
          <p class="gtip">找不到 Application？点顶部最右边的 <b>»</b> 箭头就能看到。</p>
        </li>
        <li class="gstep">
          <div class="gnum">4</div><h3>复制 ${g.cookie} 的值</h3>
          <p>在右边列表的 Name 一列找到 <b>${g.cookie}</b>，<b>双击</b>它右边 Value 一格，按 <b>Ctrl+A</b> 全选、<b>Ctrl+C</b> 复制。</p>
          <div class="ill ill-table"><div class="tb-filter">${I('search', 11)} <span>${g.cookie}</span></div><div class="tb-row th"><span>Name</span><span>Value</span></div>
            ${rows.map(([n, v, hl]) => `<div class="tb-row${hl ? ' hl' : ''}"><span>${n}</span><span>${v}</span></div>`).join('')}</div>
          <p class="gtip">列表太长？在上方 <b>Filter</b> 框里输入 <b>${g.cookie}</b>。复制出来的内容应该是 <b>${g.prefix}</b> 开头。${product === 'grok' ? '注意是 <b>sso</b>，不是 sso-rw。' : ''}</p>
        </li>
      </ol>
      <div class="guide-done">${I('check', 16)}复制好以后，粘贴到下面的输入框，系统会自动检查是否正确。</div>
    </section>`;
  }

  function tokenSteps() {
    return `<ol class="steps-list">
      <li><span>01</span><div><strong>登录你的 ChatGPT 账号</strong><p>使用你要升级（或查询）的账号登录 ChatGPT。</p></div></li>
      <li><span>02</span><div><strong>打开当前账号的 Token 页面</strong><p>请使用已经登录目标账号的浏览器，点击右侧「打开 Token 页面」按钮一键跳转；也可以复制下面的地址。</p>
        <div class="code-link"><code>${TOKEN_URL}</code><button class="icon-btn" type="button" data-copy aria-label="复制 Token 页面地址">${I('copy', 16)}</button></div></div></li>
      <li><span>03</span><div><strong>全选复制并粘贴 Token</strong><p>在新打开的页面按 Ctrl+A 全选、Ctrl+C 复制，再回到右侧输入框粘贴即可。</p></div></li>
    </ol>
    <div class="foot-tip">${I('clock', 15)}Token 有效期较短，提示无效时重新打开页面复制最新内容即可。</div>`;
  }
  function geminiSteps() {
    return `<ol class="steps-list">
      <li><span>01</span><div><strong>打开 Gemini 学生优惠活动页</strong><p>在浏览器登录你自己的 Google 账号（需切到美国等活动支持地区节点），点击页面上的 <b>Verify eligibility（验证学生资格）</b>。</p>
        <div class="code-link"><code>${GEMINI_STU_URL}</code><button class="icon-btn" type="button" data-copy="${GEMINI_STU_URL}" aria-label="复制活动页地址">${I('copy', 16)}</button></div></div></li>
      <li><span>02</span><div><strong>复制跳转后的 SheerID 完整链接</strong><p>跳转到填表页面后，<b>不要自己填表提交</b>，直接复制浏览器地址栏里的完整网址：</p>
        <div class="ill-sheerid" aria-hidden="true">
          <div class="sh-bar"><span class="sh-dots"><i></i><i></i><i></i></span><span class="sh-url">${I('lock', 12)}<span>https://<b>services.sheerid.com/verify/…</b>/?verificationId=…</span></span><span class="sh-tag">复制整条</span></div>
          <div class="sh-body"><span class="sh-form-mock"><i class="sh-pill"></i><i class="sh-pill w"></i><i class="sh-pill"></i></span><span class="sh-dont">勿在网页上点提交</span></div>
        </div></div></li>
      <li><span>03</span><div><strong>粘贴链接，开始自动认证</strong><p>把链接粘贴到右侧输入框点「开始认证」。如果链接不对或未通过，<b>兑换码会自动退回</b>，换新链接就能重新提交。</p></div></li>
    </ol>
    <div class="foot-tip">${I('shield', 15)}无需提供你的 Google 账号密码，全程只通过官方认证链接自动过审。</div>`;
  }
  function bindTokenHelpers(scope) {
    scope.querySelectorAll('[data-copy]').forEach((b) => (b.onclick = async () => { const u = b.dataset.copy || TOKEN_URL; try { await navigator.clipboard.writeText(u); toast('已复制页面地址'); } catch { toast('复制失败，请手动复制页面地址。'); } }));
    scope.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => {
      const rawUrl = b.dataset.open || TOKEN_URL;
      if (!/^https:\/\//i.test(rawUrl)) return;
      if (!window.open(rawUrl, '_blank', 'noopener,noreferrer')) toast('浏览器阻止了新窗口，请允许弹窗后再点击。');
      else toast(b.dataset.open ? '页面已打开，请按左侧步骤操作。' : 'Token 页面已打开，请全选复制页面内容，再回来粘贴。');
    }));
  }

  function vToken() {
    const product = S.preview.product || 'gpt';
    const isGemini = product === 'gemini';
    const twoCol = product === 'gpt' || isGemini;
    const cred = CRED[product] || CRED.gpt;
    const isHalf = /^plus_half/.test(S.preview.plan);
    const isGrokHalf = product === 'grok' && /_half$/.test(S.preview.plan);
    const btnLabel = isGemini ? '开始认证' : '开始升级';
    view.innerHTML = `<section class="page">
      ${heading('Step 2 / 4', product === 'gpt' ? '获取并验证 Token' : isGemini ? '粘贴 SheerID 学生认证链接' : `获取 ${cred.name} 登录凭证`, `按照下面步骤操作，系统将自动为你处理 · 当前方案：${S.preview.plan_label}`, '<div class="big-no">02</div>')}
      ${product === 'claude' ? `<div class="mt2">${claudeRules(false)}</div>` : ''}
      ${twoCol ? '' : cookieGuide(product)}
      <div class="${twoCol ? 'two-col' : 'paste-wrap'}">
        ${product === 'gpt' ? `<div>${tokenSteps()}</div>` : isGemini ? `<div>${geminiSteps()}</div>` : ''}
        <div>
          <div class="paste-head"><div><b>粘贴 ${cred.what}</b><p>${product === 'gpt' ? '点击右侧跳转按钮后，在新页面全选复制内容，再粘贴到下面的输入框。' : isGemini ? '复制浏览器地址栏里 services.sheerid.com 开头的完整链接粘贴到这里。' : `按上面的教程复制 ${cred.what} 的值，粘贴到下面的输入框。`}</p></div>${twoCol ? `<button class="primary sm" type="button" data-open="${isGemini ? GEMINI_STU_URL : ''}">${I('external', 15)} ${cred.open}</button>` : `<a class="ghost-btn" href="#guide">${I('info', 15)} 回看教程</a>`}</div>
          <textarea id="tok" class="paste" spellcheck="false" placeholder="${esc(cred.placeholder)}"></textarea>
          <p class="paste-note">${isGemini ? '请确保链接处于初始填表状态（未手动提交过）。认证未通过不会扣除兑换码。' : `${cred.what} 只用于本次开通。处理结束后系统会清理原始密文，仅保留脱敏记录。`}</p>
          ${isHalf ? msg('warn', '这是 Plus 半价兑换码，只适用于有官方半价资格的账号。粘贴后会自动检查资格，没有资格的账号无法提交。') : ''}
          ${isGrokHalf ? msg('warn', '这是 Grok 半价兑换码，只在账号有官方首月半价优惠时才能开通；没有优惠时会在扣款前失败并退回兑换码，不会按原价扣款。') : ''}
          ${product === 'claude' ? '<label class="rule-ack solo"><input type="checkbox" id="ack"> 我已确认账号完成 KYC，并清楚 Claude 只质保订阅、封号与本站充值无关</label>' : ''}
          <label class="force" id="forceRow" hidden><input type="checkbox" id="force"> ${isGemini ? '这条认证链接之前已经通过过了，我确认仍要再次提交。' : '这个账号当前已经满足目标方案，我确认仍要继续提交升级。'}</label>
          <div class="act-row">
            <button class="ghost-btn" id="back" type="button">${I('back', 16)} 返回</button>
            <button class="ghost-btn" id="clear" type="button">${I('trash', 16)} 清除 ${cred.what}</button>
            <button class="primary sm" id="start" type="button" disabled>${I('sparkles', 15)} ${btnLabel}</button>
          </div>
          <div class="detect" id="detect"><div><b>${isGemini ? '链接格式检测' : '账号状态检测'}</b><span>${isGemini ? '粘贴认证链接后会自动检查链接格式是否完整，避免贴成短链或漏掉参数。' : `粘贴 ${cred.what} 后会先检测账号状态，避免凭证过期或账号已开通却重复提交。`}</span></div><button class="link-btn" id="recheck" type="button">${I('refresh', 16)} 检查</button></div>
          <div id="tMsg"></div>
        </div>
      </div></section>`;
    bindTokenHelpers(view);
    const tok = $('#tok'), start = $('#start'), force = $('#force'), det = $('#detect'), ack = $('#ack');
    tok.value = S.token;
    let seq = 0;
    const detect = (cls, title, text) => { det.className = 'detect ' + cls; det.querySelector('b').textContent = title; det.querySelector('span').textContent = text; };
    const refresh = () => { start.disabled = !S.check || S.check.half_ineligible || (S.check.already_subscribed && !force.checked) || (ack && !ack.checked) || S.maint.enabled || S.licInvalid; };
    if (ack) ack.onchange = refresh;
    const check = async () => {
      S.token = tok.value.trim(); S.check = null; $('#forceRow').hidden = true; $('#tMsg').innerHTML = ''; refresh();
      if (!S.token) return detect('', isGemini ? '链接格式检测' : '账号状态检测', isGemini ? '粘贴认证链接后会自动检查链接格式是否完整，避免贴成短链或漏掉参数。' : `粘贴 ${cred.what} 后会先检测账号状态，避免凭证过期或账号已开通却重复提交。`);
      const my = ++seq;
      detect('', '正在检测', isGemini ? '正在校验 SheerID 认证链接格式…' : `正在检查 ${cred.what} 是否有效，以及账号当前套餐状态。`);
      try {
        const c = await api('/recharge/token-check', { chatgpt_token: S.token, redeem_code: S.code });
        if (my !== seq) return;
        S.check = c;
        if (c.half_ineligible) detect('bad', '没有半价资格', c.warning);
        else if (c.already_subscribed) detect('warn', isGemini ? '该链接已认证通过过' : '账号已满足目标方案', isGemini ? `已识别 ${c.email || '认证链接'}，本站记录显示此前已通过认证。如仍要重提，请先勾选确认。` : `已识别 ${c.email || '账号'}，当前方案：${c.plan_label}。如仍要继续，请先勾选确认。`);
        else if (isGemini) detect('ok', '认证链接格式正确', `已识别 ${c.email || '认证链接'}，点击上方「开始认证」即可自动提交`);
        else detect('ok', '账号状态正常', c.email ? `已识别 ${c.email}，当前方案：${c.plan_label}` : `${c.verified ? '登录凭证有效' : '凭证格式正确'}（${c.plan_label}）`);
        if (c.warning && !c.half_ineligible) $('#tMsg').innerHTML = msg('warn', c.warning);
        $('#forceRow').hidden = !c.already_subscribed;
      } catch (e) { if (my === seq) detect('bad', isGemini ? '链接检查未通过' : 'Token 检查失败', e.message); }
      refresh();
    };
    let t; tok.addEventListener('input', () => { clearTimeout(t); t = setTimeout(check, 400); });
    $('#recheck').onclick = check;
    force.onchange = refresh;
    $('#back').onclick = () => go('redeem');
    $('#clear').onclick = () => { tok.value = ''; check(); };
    start.onclick = async () => {
      start.disabled = true; start.textContent = '提交中…';
      try {
        const r = await api('/recharge/submit', { redeem_code: S.code, chatgpt_token: S.token, force: force.checked, ack: !!(ack && ack.checked) });
        S.job = r; store.set('job', r);
        S.token = ''; S.check = null; S.preview = null; S.code = '';
        go('progress');
      } catch (e) {
        $('#tMsg').innerHTML = msg('err', e.message);
        start.innerHTML = `${I('sparkles', 15)} ${btnLabel}`; refresh();
      }
    };
    if (S.token) check();
  }

  function vProgress() {
    view.innerHTML = `<section class="page">
      <div class="ph"><div><div class="eyebrow">Step 3 / 4</div><h1 id="pTitle">正在查询订单进度</h1><p id="pSub">页面会持续更新，刷新不会创建新订单。</p></div><div class="big-no"><span class="status-mark run" id="pMark"></span></div></div>
      <div class="two-col">
        <div class="flow run" id="flow">
          <div class="orb" aria-hidden="true">
            <svg viewBox="0 0 120 120"><circle class="orb-track" cx="60" cy="60" r="52"/><circle class="orb-bar" id="orbBar" cx="60" cy="60" r="52" pathLength="100"/><circle class="orb-spin" cx="60" cy="60" r="52" pathLength="100"/></svg>
            <div class="orb-in"><span class="orb-ic" id="orbIc">${I('send', 26)}</span><b id="orbPct">0%</b></div>
          </div>
          <p class="flow-now" id="flowNow" role="status" aria-live="polite">正在连接订单…</p>
          <ol class="flow-steps" id="flowSteps"></ol>
        </div>
        <div>
          <div class="detail-card glass">
            <div class="detail-foil-head"><h3 id="dHead">订单核销凭证</h3><span>FULFILLMENT RECEIPT</span></div>
            <div class="detail-body">
              <dl class="kvl" id="kv"></dl>
              <div id="pRedirect" hidden></div>
              <p class="note" id="pNote">关闭页面不会中断处理，稍后可用兑换码查询结果。</p>
              <div class="act-row" style="justify-content:flex-start;flex-wrap:wrap;gap:10px">
                <button class="ghost-btn" id="cancelJob" type="button" hidden>${I('x', 15)} 取消排队（退回兑换码）</button>
                <button class="primary sm" id="again" type="button" hidden>${I('refresh', 15)} 继续使用其他兑换码</button>
              </div>
              <div id="pActMsg"></div>
            </div>
          </div>
        </div>
      </div></section>`;
    const q = `?lookup_token=${encodeURIComponent(S.job.lookup_token)}`;
    let done = false, fails = 0, lastRedir = '';
    const STEPS_UP = [
      ['send', '已提交', '订单已受理，正在排队', '订单已受理'], ['user', '验证账号', '正在确认账号信息', '账号已确认'], ['lock', '安全支付', '正在通过安全通道完成支付', '支付已完成'],
      ['sparkles', '开通会员', '正在为账号开通会员', '会员已开通'], ['check', '升级完成', '会员已开通', '可以开始使用了'],
    ];
    const STEPS_GEMINI = [
      ['send', '已提交', '认证任务已受理，正在排队', '任务已受理'], ['search', '检查链接', '正在确认 SheerID 链接状态', '链接状态正常'], ['sparkles', '提交资料', '正在自动提交学生认证资料', '资料已提交'],
      ['clock', '等待审核', '正在等待 SheerID 官方审核结果', '官方审核通过'], ['check', '认证通过', '学生身份验证已通过', '可以前往领取优惠了'],
    ];
    const TARGET = [8, 26, 52, 80, 100];
    let pct = 0, goal = 0, cap = 0, phase = 0, anim = 0;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const paint = () => { $('#orbBar').style.strokeDashoffset = String(100 - pct); $('#orbPct').textContent = Math.round(pct) + '%'; };
    const loop = () => {
      if (goal < cap) goal = Math.min(cap, goal + 0.06);
      pct += (goal - pct) * 0.08;
      if (Math.abs(goal - pct) < 0.05) pct = goal;
      paint();
      if (!done || pct !== goal) anim = requestAnimationFrame(loop); else anim = 0;
    };
    const flow = (j) => {
      const box = $('#flow'); if (!box) return;
      const isGem = j.product === 'gemini';
      const STEPS_CUR = isGem ? STEPS_GEMINI : STEPS_UP;
      const end = j.status === 'succeeded', bad = j.status === 'failed', hold = j.status === 'manual_review';
      phase = end ? 4 : Math.max(phase, Math.min(3, j.phase || 0));
      box.className = 'flow ' + (end ? 'ok' : bad ? 'bad' : hold ? 'hold' : 'run');
      goal = Math.max(goal, TARGET[phase]); cap = end ? 100 : bad || hold ? goal : TARGET[phase + 1] - 4;
      if (end) goal = 100;
      if (reduce) { pct = goal; paint(); } else if (!anim) anim = requestAnimationFrame(loop);
      const key = [j.status, phase, isGem ? 1 : 0, !!j.cancelled].join('|');
      if (box.dataset.k === key) return;
      box.dataset.k = key;
      $('#orbIc').innerHTML = I(end ? 'check' : bad ? 'x' : hold ? 'clock' : STEPS_CUR[phase][0], 26);
      const nowTxt = end ? (isGem ? '学生认证已通过！' : '升级成功，会员已开通')
        : bad ? (j.cancelled ? '已取消排队，兑换码已退回' : isGem ? '本次认证未通过，兑换码已退回' : '本次升级未完成，未产生扣款')
        : hold ? '结果核查中，请勿重复提交'
        : STEPS_CUR[phase][2] + '…';
      $('#flowNow').textContent = nowTxt;
      $('#flowSteps').innerHTML = STEPS_CUR.map(([ic, t, sub, fin], i) => {
        const st = i < phase || end ? 'done' : i === phase ? (bad ? 'fail' : hold ? 'wait' : 'cur') : 'todo';
        const mark = st === 'done' ? I('check', 14) : st === 'fail' ? I('x', 14) : st === 'wait' ? I('clock', 14) : I(ic, 14);
        const text = st === 'fail' ? (j.cancelled ? '已取消，兑换码已退回' : '未完成，兑换码已退回') : st === 'wait' ? '正在核查结果' : st === 'done' ? fin : sub;
        return `<li class="${st}" style="--i:${i}"><span class="fs-dot">${mark}</span><div><b>${t}</b><small>${st === 'todo' ? '等待中' : text}</small></div></li>`;
      }).join('');
    };
    const HEADS_UP = {
      queued: ['等待处理', '订单已受理，正在排队。'], running: ['正在升级中', '系统正在为你的账号完成升级，请稍候。'],
      succeeded: ['升级成功', '账号订阅升级已确认成功。如暂未显示，请在 ChatGPT 中退出后重新登录。'], failed: ['本次升级未完成', ''],
      manual_review: ['升级结果待核查', '付款与升级结果正在核查，兑换码保持锁定。请勿重复提交或再次付款，请联系卖家并等待核查结果。'],
    };
    const HEADS_GEM = {
      queued: ['排队等待认证', '认证任务已受理，正在排队处理。'], running: ['正在自动认证', '系统正在向 SheerID 提交资料并等待审核结果，请稍候。'],
      succeeded: ['学生认证已通过', 'SheerID 学生身份验证已通过！请返回 Google 学生优惠页面刷新领取会员。'], failed: ['本次认证未完成', ''],
      manual_review: ['认证结果待核查', '当前认证状态正在人工核对，兑换码保持锁定，请勿重复提交并联系卖家确认。'],
    };
    const tick = async () => {
      if (done) return;
      try {
        const j = await api(`/recharge/jobs/${encodeURIComponent(String(S.job.job_id || ''))}${q}`);
        fails = 0;
        const isGem = j.product === 'gemini';
        const HEADS = isGem ? HEADS_GEM : HEADS_UP;
        const h = HEADS[j.status] || [j.status, ''];
        $('#dHead').textContent = isGem ? '认证核销凭证' : '升级核销凭证';
        $('#pTitle').textContent = j.status === 'failed' && j.cancelled ? '已取消排队' : h[0];
        $('#pSub').textContent = j.status === 'failed' ? (j.message || '请稍后重试。') + (j.message && j.message.includes('兑换码') ? '' : ' 兑换码已退回，可重新提交。') : h[1];
        const mk = $('#pMark');
        const set = (cls, ic) => { mk.className = 'status-mark ' + cls; mk.innerHTML = I(ic, 24); };
        if (j.status === 'succeeded') set('ok', 'check'); else if (j.status === 'failed') set('bad', 'x'); else if (j.status === 'manual_review') set('warn', 'clock');
        const stText = j.status === 'failed' && j.cancelled ? '已取消' : isGem && j.status === 'succeeded' ? '认证成功' : isGem && j.status === 'running' ? '认证中' : (STATUS[j.status] || j.status);
        $('#kv').innerHTML = `<div><dt>当前状态</dt><dd><span class="tagx ${tone(j.status)}">${esc(stText)}</span></dd></div><div><dt>${isGem ? '认证项目' : '升级套餐'}</dt><dd>${esc(j.plan_label)}</dd></div><div><dt>${isGem ? '认证标识' : '升级账号'}</dt><dd>${esc(j.account || '-')}</dd></div><div><dt>订单号</dt><dd class="mono">${esc(j.job_id)}</dd></div><div><dt>提交时间</dt><dd>${esc(fmt(j.created_at))}</dd></div>`;
        const cbtn = $('#cancelJob');
        if (cbtn) cbtn.hidden = !(j.can_cancel && ['queued', 'running'].includes(j.status));
        const rbox = $('#pRedirect');
        if (rbox) {
          const rurl = j.status === 'succeeded' && /^https:\/\//i.test(String(j.redirect_url || '').trim()) ? String(j.redirect_url).trim() : '';
          if (rurl && rurl !== lastRedir) {
            lastRedir = rurl;
            rbox.hidden = false;
            rbox.innerHTML = `<div class="claim-card"><div class="claim-head"><span class="claim-ic">${I('sparkles', 18)}</span><div><b>已生成官方优惠领取入口</b><p>点击下方按钮前往完成 Google 学生优惠绑定，或复制链接到已登录该 Google 账号的浏览器打开。</p></div></div><div class="claim-actions"><a class="primary sm" href="${esc(rurl)}" target="_blank" rel="noopener noreferrer">${I('external', 15)} 前往领取优惠</a><button class="ghost-btn" type="button" id="copyRedir">${I('copy', 15)} 复制领取链接</button></div></div>`;
            const cp = $('#copyRedir');
            if (cp) cp.onclick = async () => { try { await navigator.clipboard.writeText(rurl); toast('已复制领取链接'); } catch { toast('复制失败，请长按上方按钮复制链接'); } };
          } else if (!rurl) rbox.hidden = true;
        }
        flow(j);
        if (['succeeded', 'failed'].includes(j.status)) {
          done = true; clearInterval(S.timer); $('#again').hidden = false;
          if (cbtn) cbtn.hidden = true;
          $('#pNote').textContent = isGem ? '本次认证处理已结束。如需使用其他兑换码，点击下方按钮即可开始下一笔。' : '本次处理已结束。还要为其他账号充值？点击下方按钮即可开始下一笔。';
        }
      } catch (e) {
        if (e.status === 404) { done = true; store.set('job', null); S.job = null; $('#pTitle').textContent = '订单不存在'; $('#pSub').textContent = '请使用兑换码重新查询。'; }
        else if (++fails > 2) $('#pSub').textContent = '暂时无法读取进度，系统会继续查询原订单。请勿重复提交或再次付款。';
      }
    };
    $('#cancelJob').onclick = async () => {
      if (!confirm('确定要取消当前排队的认证任务吗？确认取消后兑换码会自动恢复为未兑换状态。')) return;
      const b = $('#cancelJob'); b.disabled = true; b.textContent = '正在申请取消…'; $('#pActMsg').innerHTML = '';
      try {
        const r = await api('/recharge/jobs/cancel', { job_id: S.job.job_id, lookup_token: S.job.lookup_token });
        toast(r.outcome === 'cancelled' ? '已取消排队，兑换码已恢复可用' : (r.message || '已提交取消申请'));
        await tick();
      } catch (e) {
        $('#pActMsg').innerHTML = `<div class="mt">${msg('warn', e.message)}</div>`;
        await tick();
      } finally {
        b.disabled = false; b.innerHTML = `${I('x', 15)} 取消排队（退回兑换码）`;
      }
    };
    $('#again').onclick = () => { store.set('job', null); S.job = null; go('redeem'); };
    tick(); S.timer = setInterval(() => { if (!$('#flow')) { cancelAnimationFrame(anim); return; } tick(); }, 2500);
  }

  function vLookup() {
    view.innerHTML = `<section class="page">
      ${heading('Step 4 / 4', '批量兑换码查询', '支持多条兑换码批量查询，每行输入一个', `<div class="big-ic">${I('search', 40)}</div>`)}
      <div class="lookup-grid">
        <div>
          <label class="flabel" for="codes">兑换码列表</label>
          <textarea id="codes" class="paste" style="min-height:300px" spellcheck="false" placeholder="请输入兑换码，每行一个&#10;例如：&#10;CDK-XXXX-XXXX-XXXX-XXXX&#10;CDK-XXXX-XXXX-XXXX-XXXX"></textarea>
          <div class="count-row"><span id="cnt">已输入 0 条</span><button class="btn-soft" id="q" type="button">${I('search', 16)} 查询状态</button></div>
          <div id="lMsg"></div>
        </div>
        <div>
          <div class="res-head"><div><small>查询结果</small><b id="resTitle">等待查询</b></div>${I('fileSearch', 20)}</div>
          <div id="res"><div class="empty">${I('search', 26)}<div>输入兑换码后，这里会显示对应方案和状态</div></div></div>
        </div>
      </div>
      <div class="bottom-row">
        <button class="ghost-btn" type="button" id="backUp">${I('back', 16)} 返回升级</button>
        <div class="single"><input id="one" type="text" placeholder="查询单条升级进度"><button class="arrow-link" id="q1" type="button">查询进度 ${I('arrow', 16)}</button></div>
      </div></section>`;
    const lines = () => $('#codes').value.split(/\n/).map((s) => s.trim()).filter(Boolean);
    $('#codes').oninput = () => ($('#cnt').textContent = `已输入 ${lines().length} 条`);
    $('#backUp').onclick = () => go('redeem');
    const err = (m) => ($('#lMsg').innerHTML = m ? msg('err', m) : '');
    $('#q').onclick = async () => {
      err('');
      const list = lines();
      if (!list.length) return err('请每行输入一个兑换码。');
      if (list.length > 100) return err('一次最多查询 100 个兑换码。');
      try {
        const r = await api('/redeem/batch-lookup', { redeem_codes: list });
        const n = (f) => r.items.filter(f).length;
        $('#resTitle').textContent = `共 ${r.count} 条结果`;
        $('#res').innerHTML = `<div class="res-sum"><div><b>${r.count}</b><span>查询总数</span></div><div><b>${n((x) => x.status === 'unused')}</b><span>可用</span></div><div><b>${n((x) => x.status === 'redeemed')}</b><span>已使用</span></div><div><b>${n((x) => !['unused', 'redeemed'].includes(x.status))}</b><span>不可用</span></div></div>
          <div class="res-list">${r.items.map((x) => `<div class="res-item"><code>${esc(x.redeem_code)}</code><span class="tagx ${tone(x.status)}">${esc(STATUS[x.status] || x.status)}</span><span>${esc(x.plan_label || '-')}</span><span>${esc(x.account || '')}</span></div>`).join('')}</div>`;
      } catch (e) { err(e.message); }
    };
    $('#q1').onclick = async () => {
      err('');
      try { const r = await api('/redeem/job-lookup', { redeem_code: $('#one').value }); S.job = r; store.set('job', r); go('progress'); }
      catch (e) { err(e.message); }
    };
  }

  function queryPage({ eyebrow, title, sub, icon, btn, btnIcon, onQuery }) {
    view.innerHTML = `<section class="page">
      ${heading(eyebrow, title, sub, `<div class="big-ic">${I(icon, 40)}</div>`)}
      <div class="center-card glass">
        <div class="paste-head"><label for="qtok"><b>ChatGPT Token</b></label><button class="primary sm" type="button" data-open>${I('external', 15)} 打开 Token 页面</button></div>
        <textarea id="qtok" class="paste" spellcheck="false" placeholder="粘贴当前账号的 Token（chatgpt.com/api/auth/session 页面的全部内容）"></textarea>
        <p class="paste-note">Token 只用于本次查询，查询结束后不会保存在浏览器中。</p>
        <div class="act-row" style="justify-content:flex-end;gap:22px">
          <button class="ghost-btn" type="button" id="backUp">${I('back', 16)} 返回卡密兑换</button>
          <button class="primary sm" type="button" id="qBtn" disabled>${I(btnIcon, 15)} ${btn}</button>
        </div>
      </div>
      <div id="qRes"></div></section>`;
    bindTokenHelpers(view);
    const ta = $('#qtok'), b = $('#qBtn');
    ta.oninput = () => (b.disabled = !ta.value.trim() || S.licInvalid);
    $('#backUp').onclick = () => go('redeem');
    b.onclick = async () => {
      b.disabled = true; const old = b.innerHTML; b.textContent = '查询中…';
      try { $('#qRes').innerHTML = await onQuery(ta.value); ta.value = ''; }
      catch (e) { $('#qRes').innerHTML = `<div class="result-card glass">${msg('err', e.message)}</div>`; }
      b.innerHTML = old; b.disabled = !ta.value.trim() || S.licInvalid;
    };
  }
  function vSub() {
    queryPage({
      eyebrow: 'Account Status', title: '订阅查询', sub: '使用当前账号 Token 查询订阅状态，不创建订单，也不会发起充值。', icon: 'badge', btn: '查询订阅', btnIcon: 'badge',
      onQuery: async (t) => {
        const c = await api('/recharge/token-check', { chatgpt_token: t });
        return `<div class="result-card glass"><div class="verdict"><span class="status-mark ok">${I('check', 22)}</span><div><b>已识别账号</b><span>${esc(c.email || '-')}</span></div></div>
          <dl class="kvl" style="margin-top:14px"><div><dt>当前套餐</dt><dd>${esc(c.plan_label)}</dd></div><div><dt>登录有效至</dt><dd>${esc(fmt(c.expires_at))}</dd></div></dl>
          <p class="note">刚升级完成的账号，请重新打开 Token 页面复制最新内容再查。</p></div>`;
      },
    });
  }
  function vHalf() {
    queryPage({
      eyebrow: 'Plus Half Price', title: 'Plus 半价资格', sub: '粘贴账号 Token，查询是否有官方 Plus 半价活动资格。只读查询，不创建订单、不扣除兑换码。', icon: 'percent', btn: '查询半价资格', btnIcon: 'percent',
      onQuery: async (t) => {
        const r = await api('/promo/half-price', { chatgpt_token: t });
        const cls = r.eligible === true ? 'ok' : r.eligible === false ? 'bad' : 'warn';
        const title = r.eligible === true ? '账号具备 Plus 半价资格' : r.already ? '账号已是付费套餐' : r.eligible === false ? '当前账号没有半价资格' : '暂时无法确认资格';
        const price = r.eligible === true && r.amount ? `<div class="price">${esc(r.amount.toFixed(2))} ${esc(r.currency)}${r.list_amount ? `<s>原价 ${esc(r.list_amount.toFixed(2))} ${esc(r.currency)}</s>` : ''}</div><p class="note" style="margin-top:6px">半价参考价${r.discount_percent ? ` · 官方折扣 ${esc(r.discount_percent)}%` : ''}，实际扣款以 ChatGPT 官方结算为准。</p>` : '';
        return `<div class="result-card glass"><div class="verdict"><span class="status-mark ${cls}">${I(cls === 'ok' ? 'check' : cls === 'bad' ? 'x' : 'clock', 22)}</span><div><b>${esc(title)}</b><span>${esc(r.email || '')}${r.plan_label ? ' · 当前方案：' + esc(r.plan_label) : ''}</span></div></div>
          ${price}<p class="note">${esc(r.message || '')}</p>
          ${r.eligible === true ? `<div class="act-row" style="justify-content:flex-start"><button class="primary sm" type="button" data-go-upgrade>${I('arrow', 15)} 去使用半价兑换码</button></div>` : ''}</div>`;
      },
    });
  }

  // RFC 6238 TOTP 本地生成
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  function parseBase32Secret(raw) {
    let s = String(raw || '').trim();
    if (!s) return { empty: true };
    if (/^otpauth:\/\//i.test(s)) {
      try { s = new URL(s).searchParams.get('secret') || ''; } catch {}
    } else if (s.includes('----')) {
      const parts = s.split('----').map((x) => x.trim()).filter(Boolean);
      if (parts.length >= 3) s = parts[parts.length - 1];
    }
    const clean = s.replace(/[\s-]+/g, '').replace(/=+$/g, '').toUpperCase();
    if (!clean) return { empty: true };
    if (/^\d{6}$/.test(clean)) return { err: '你粘贴的是 6 位临时验证码，请粘贴设置身份验证器时那串 32 位字母数字密钥。' };
    if (!/^[A-Z2-7]+$/.test(clean)) return { err: '密钥包含无效字符（Base32 密钥仅包含字母 A–Z 和数字 2–7）。' };
    if (clean.length < 16) return { err: `密钥长度过短（当前 ${clean.length} 位，谷歌 2FA 密钥通常为 32 位）。` };
    const out = [];
    let bits = 0, count = 0;
    for (let i = 0; i < clean.length; i++) {
      bits = (bits << 5) | B32.indexOf(clean[i]);
      count += 5;
      if (count >= 8) { count -= 8; out.push((bits >>> count) & 0xff); }
    }
    return { clean, bytes: new Uint8Array(out) };
  }
  async function calcTotp(keyBytes, nowMs = Date.now()) {
    const counter = Math.floor(nowMs / 1000 / 30);
    const buf = new Uint8Array(8);
    const hi = Math.floor(counter / 0x100000000), lo = counter >>> 0;
    buf[0] = (hi >>> 24) & 0xff; buf[1] = (hi >>> 16) & 0xff; buf[2] = (hi >>> 8) & 0xff; buf[3] = hi & 0xff;
    buf[4] = (lo >>> 24) & 0xff; buf[5] = (lo >>> 16) & 0xff; buf[6] = (lo >>> 8) & 0xff; buf[7] = lo & 0xff;
    const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, buf));
    const off = mac[mac.length - 1] & 0x0f;
    const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
    return String(bin % 1000000).padStart(6, '0');
  }
  function v2fa() {
    view.innerHTML = `<section class="page">
      ${heading('Two-Factor Auth', '2FA 验证码生成', '粘贴谷歌身份验证器的 32 位 2FA 密钥（有无空格均可），实时算出 6 位动态验证码。全程在你的浏览器本地计算，密钥绝不上传。', `<div class="big-ic">${I('key', 40)}</div>`)}
      <div class="center-card glass">
        <div class="paste-head"><label for="totpSec"><b>2FA 密钥（Base32）</b></label><button class="ghost-btn" type="button" id="totpClear" hidden>${I('trash', 14)} 清空</button></div>
        <input id="totpSec" class="totp-input" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="粘贴 32 位密钥，例如：abcd efgh ijkl mnop qrst uvwx yz23 4567" />
        <div id="totpErr"></div>
        <div id="totpStage" class="totp-stage" hidden>
          <div class="totp-main">
            <div>
              <span class="flabel" style="color:var(--text-2)">当前 6 位验证码（点击可复制）</span>
              <div class="totp-digits" id="totpCode" title="点击复制 6 位验证码">--- ---</div>
            </div>
            <div class="totp-right">
              <span class="totp-ttl">剩余 <b id="totpLeft">30</b> 秒</span>
              <button class="primary sm" type="button" id="totpCopy">${I('copy', 15)} 复制验证码</button>
            </div>
          </div>
          <div class="totp-bar"><i id="totpBar" style="width:100%"></i></div>
          <p class="totp-hint" id="totpHint"></p>
        </div>
        <p class="paste-note">${I('shield', 14)} 安全说明：验证码在浏览器本地通过 WebCrypto 标准算法生成，不会向服务器发送任何请求。每 30 秒自动刷新一次。</p>
        <div class="act-row" style="justify-content:space-between">
          <button class="ghost-btn" type="button" id="backUp">${I('back', 16)} 返回卡密兑换</button>
          <button class="ghost-btn" type="button" id="copyCleanSec" hidden>${I('copy', 15)} 复制无空格密钥</button>
        </div>
      </div></section>`;
    const inp = $('#totpSec'), stage = $('#totpStage'), errEl = $('#totpErr'), codeEl = $('#totpCode'), leftEl = $('#totpLeft'), barEl = $('#totpBar'), hintEl = $('#totpHint'), clrBtn = $('#totpClear'), cleanBtn = $('#copyCleanSec');
    let curKey = null, curClean = '', curCode = '', lastStep = -1, seq = 0;
    const copyCode = async () => { if (!curCode) return; try { await navigator.clipboard.writeText(curCode); toast('已复制 6 位验证码：' + curCode); } catch { toast('复制失败，请手动选中复制。'); } };
    $('#totpCopy').onclick = copyCode; codeEl.onclick = copyCode;
    cleanBtn.onclick = async () => { if (!curClean) return; try { await navigator.clipboard.writeText(curClean); toast('已复制整理后的 2FA 密钥'); } catch { toast('复制失败，请手动复制。'); } };
    $('#backUp').onclick = () => go('redeem');
    clrBtn.onclick = () => { inp.value = ''; refreshInput(); inp.focus(); };
    const tick = async () => {
      if (!curKey) return;
      const now = Date.now(), rem = 30 - (Math.floor(now / 1000) % 30), step = Math.floor(now / 1000 / 30);
      leftEl.textContent = String(rem); barEl.style.width = `${Math.max(4, (rem / 30) * 100).toFixed(1)}%`;
      const expiring = rem <= 5; stage.classList.toggle('expiring', expiring);
      hintEl.innerHTML = expiring ? `${I('clock', 14)} 即将刷新，建议等几秒出新验证码后再填回页面` : `${I('check', 14)} 已识别 ${curClean.length} 位密钥，直接把上方 6 位数字填回即可`;
      if (step !== lastStep) {
        const my = ++seq;
        try { const c = await calcTotp(curKey, now); if (my === seq && curKey) { lastStep = step; curCode = c; codeEl.textContent = c.slice(0, 3) + ' ' + c.slice(3); } }
        catch { if (my === seq) errEl.innerHTML = `<div style="margin-top:12px">${msg('err', '当前浏览器环境不支持本地加密计算，请使用新版 Chrome / Edge / Safari 打开（需 HTTPS）。')}</div>`; }
      }
    };
    const refreshInput = () => {
      const p = parseBase32Secret(inp.value);
      clrBtn.hidden = !inp.value;
      if (p.empty) { curKey = null; curClean = ''; curCode = ''; lastStep = -1; errEl.innerHTML = ''; stage.hidden = true; cleanBtn.hidden = true; return; }
      if (p.err) { curKey = null; curClean = ''; curCode = ''; lastStep = -1; stage.hidden = true; cleanBtn.hidden = true; errEl.innerHTML = `<div style="margin-top:12px">${msg('err', p.err)}</div>`; return; }
      errEl.innerHTML = ''; curKey = p.bytes; curClean = p.clean; lastStep = -1; stage.hidden = false; cleanBtn.hidden = false; tick();
    };
    inp.oninput = refreshInput;
    clearInterval(S.timer); S.timer = setInterval(tick, 500);
    setTimeout(() => inp.focus(), 50);
  }

  view.addEventListener('click', (e) => { if (e.target.closest('[data-go-upgrade]')) go('redeem'); });

  async function maint() {
    try { S.maint = await api('/redeem/maintenance'); } catch { return; }
    const el = $('#maint'); el.hidden = !S.maint.enabled; el.textContent = S.maint.message || '系统维护中，请稍后使用。';
    $('#sysDot').classList.toggle('off', !!S.maint.enabled || S.licInvalid);
    $('#sysTxt').textContent = S.licInvalid ? '授权受限' : (S.maint.enabled ? '维护中' : '在线');
  }
  api('/site').then((s) => {
    S.site = s.site_name; S.clientToken = s.client_token || '';
    S.editionName = s.edition_name || '翡翠鎏金';
    document.title = s.site_name;
    if (s.edition) root.dataset.edition = s.edition;
    if (s.nav_variant) root.dataset.navVariant = s.nav_variant;
    if (!localStorage.getItem('theme') && s.default_theme) { root.dataset.theme = s.default_theme; paintTheme(); }
    $('#wmName').innerHTML = `${esc(s.site_name)}<i></i>`; $('#siteName2').textContent = s.site_name;
    if (s.shop_url && /^https?:\/\//i.test(s.shop_url)) {
      const sl = $('#shopLink'); sl.href = s.shop_url; sl.hidden = false;
    }
    if (s.license_valid === false) {
      S.licInvalid = true;
      const lb = $('#licBanner'); lb.hidden = false; lb.textContent = '商业授权受限：' + (s.license_reason || '请联系管理员激活域名授权');
      $('#sysDot').classList.add('off'); $('#sysTxt').textContent = '授权受限';
    }
    const planEl = $('#cardPlan');
    if (planEl && !S.preview) render();
  }).catch(() => {});
  maint(); setInterval(maint, 15000);
  window.addEventListener('hashchange', render);
  if (S.job && !location.hash && !is2faPath()) location.hash = '#progress';
  render();
})();
