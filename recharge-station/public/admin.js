// 充值站商业版管理后台（零私人通道残留 · 密钥只写脱敏 · 敏感操作二次密码确认 · 四套皮肤热切 · Ed25519 授权状态）
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  let pane = $('#pane');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '-');
  const money = (n) => (n == null ? '-' : '$' + Number(n).toFixed(2));
  const sget = (k) => { try { return sessionStorage.getItem(k) || ''; } catch { return ''; } };
  const sset = (k, v) => { try { v ? sessionStorage.setItem(k, v) : sessionStorage.removeItem(k); } catch {} };
  let token = sget('adm');
  let PLANS = {};
  let CATALOG = [];
  const PNAME = { gpt: 'ChatGPT', claude: 'Claude', grok: 'Grok', gemini: 'Gemini' };
  const ZOVO_PRODS = { gpt: 'ChatGPT', claude: 'Claude', grok: 'Grok' };
  const planOptions = () => Object.entries(PNAME).map(([p, n]) => `<optgroup label="${n}">${CATALOG.filter((c) => c.product === p).map((c) => `<option value="${esc(c.key)}">${esc(c.label)}</option>`).join('')}</optgroup>`).join('');

  const ADMIN_BASE = '/api' + (location.pathname.replace(/\/+$/, '') || '/admin');
  function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 3200); }

  function askConfirmPassword(desc) {
    return new Promise((resolve) => {
      const m = $('#pwModal'), inp = $('#pwModalInput');
      $('#pwModalDesc').textContent = desc || '修改核心配置或执行高危操作前，请再次输入管理员密码确认。';
      inp.value = '';
      m.hidden = false;
      inp.focus();
      const done = (val) => { m.hidden = true; $('#pwModalOk').onclick = null; $('#pwModalCancel').onclick = null; inp.onkeydown = null; resolve(val); };
      $('#pwModalOk').onclick = () => done(inp.value);
      $('#pwModalCancel').onclick = () => done('');
      inp.onkeydown = (e) => { if (e.key === 'Enter') done(inp.value); else if (e.key === 'Escape') done(''); };
    });
  }

  async function api(path, { method = 'GET', body, idem, confirmPw } = {}) {
    const headers = { 'X-Admin-Token': token };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idem) headers['X-Idempotency-Key'] = 'adm-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    if (confirmPw) headers['X-Confirm-Password'] = encodeURIComponent(confirmPw);
    const res = await fetch(ADMIN_BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store' });
    let data = null; try { data = await res.json(); } catch {}
    if (res.status === 401 && path !== '/login') { showLogin(); throw new Error('登录已过期，请重新登录'); }
    if (!res.ok) throw new Error((data && data.message) || '请求失败 ' + res.status);
    return data;
  }
  const zovo = (path, opt = {}) => api('/zovo' + path, { ...opt, idem: opt.method && opt.method !== 'GET' });
  const run = async (fn, okMsg) => { try { const r = await fn(); if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg); return r; } catch (e) { toast(e.message); return null; } };

  const ST = { unused: '未兑换', locked: '处理中', redeemed: '已兑换', disabled: '已停用', expired: '已过期', queued: '排队中', running: '升级中', succeeded: '成功', failed: '失败', manual_review: '待核查', ACTIVE: '正常', FROZEN: '已冻结', CANCELLED: '已注销', DELETED: '已删除' };
  const cls = (s) => (['succeeded', 'unused', 'redeemed', 'ACTIVE'].includes(s) ? 'ok' : ['failed', 'disabled', 'expired', 'DELETED', 'CANCELLED'].includes(s) ? 'bad' : 'warn');
  const tag = (s) => `<span class="tag ${cls(s)}">${esc(ST[s] || s)}</span>`;
  const opts = (o, sel) => Object.entries(o).map(([k, v]) => `<option value="${esc(k)}" ${k === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');

  const I = window.icon;
  document.querySelectorAll('[data-ic]').forEach((el) => el.insertAdjacentHTML('afterbegin', I(el.dataset.ic, el.classList.contains('brand-mark') ? 20 : 17)));
  const root = document.documentElement;
  function paintTheme() {
    const d = root.dataset.theme === 'dark';
    $('#admThemeBtn').innerHTML = I(d ? 'moon' : 'sun', 15) + (d ? '深色' : '浅色');
  }
  const savedAdmTheme = localStorage.getItem('adm_theme');
  if (savedAdmTheme === 'dark' || savedAdmTheme === 'light') root.dataset.theme = savedAdmTheme;
  paintTheme();
  $('#admThemeBtn').onclick = () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('adm_theme', root.dataset.theme); } catch {}
    paintTheme();
  };

  const pct = (v) => (v == null ? '-' : (v * 100).toFixed(1));
  const hhmm = (t) => new Date(t).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
  function tickClock() { $('#clock').innerHTML = I('calendar', 15) + new Date().toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
  tickClock(); setInterval(tickClock, 30e3);

  function setModeAndLic(o) {
    const m = o.mode;
    $('#modeTag').className = 'pill mode-' + m;
    $('#modeTag').innerHTML = I(m === 'live' ? 'zap' : 'info', 15) + (m === 'live' ? '正式模式' : '演示模式');
    const lic = o.license || {};
    $('#licPill').innerHTML = I('shield', 15) + (lic.valid ? `授权有效 · ${esc(lic.license_id)}` : '授权受限');
    $('#licPill').style.color = lic.valid ? 'var(--ok)' : 'var(--bad)';
    $('#sideState').textContent = !lic.valid ? '授权异常' : (m === 'live' ? '正式营业中' : '演示联调模式');
    $('#sideState').className = !lic.valid ? 'warn' : (m === 'live' ? 'ok' : 'warn');
    if (o.edition) root.dataset.edition = o.edition;
  }

  function showLogin() { $('#app').hidden = true; $('#login').hidden = false; $('#pw').focus(); }
  $('#loginBtn').onclick = async () => {
    try { const r = await api('/login', { method: 'POST', body: { password: $('#pw').value } }); token = r.token; sset('adm', token); $('#pw').value = ''; start(); }
    catch (e) { $('#loginMsg').innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
  };
  $('#pw').onkeydown = (e) => { if (e.key === 'Enter') $('#loginBtn').click(); };
  $('#logout').onclick = (e) => {
    e.preventDefault();
    if (token) fetch(ADMIN_BASE + '/logout', { method: 'POST', headers: { 'X-Admin-Token': token } }).catch(() => {});
    token = ''; sset('adm', ''); showLogin();
  };

  const TABS = { home, cdk, jobs, cards, funds, sheerid, cost, shop, set };
  const TITLES = {
    home: ['运营总览', '数据驱动 · 透明运营 · 自动处理'],
    cdk: ['兑换码管理', '批量生成、导出、停用与查询兑换码'],
    jobs: ['订单管理', '查看升级与认证订单、核查异常结果'],
    cards: ['卡台 · 卡片', '开卡、查卡、充值、退款、冻结、删卡'],
    funds: ['卡台 · 资金', 'USDT 余额充值、账户流水、回调日志'],
    sheerid: ['学生认证通道', 'SheerID 学生认证次卡池管理 · 多卡自动无缝接力'],
    cost: ['成本计算', '自动拉取订阅价，实时测算一卡一付 / 一卡三付真实成本'],
    shop: ['卡网对接', '对接 Dujiao-Next 卡网自动进货、现开兑换码与加密卡密仓'],
    set: ['系统设置 & 授权', '四套同源皮肤一键热切换、商业授权证书、运行模式与安全策略'],
  };
  let cur = 'home';
  $('#nav').onclick = (e) => { const b = e.target.closest('button'); if (b) show(b.dataset.t); };
  function show(t) {
    cur = t;
    document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
    $('#pageTitle').textContent = TITLES[t][0]; $('#pageSub').textContent = TITLES[t][1];
    const el = document.createElement('div');
    el.id = 'pane'; el.innerHTML = '<p class="muted">加载中…</p>';
    pane.replaceWith(el); pane = el;
    TABS[t](el).catch((e) => { if (pane === el) el.innerHTML = `<div class="msg err">${esc(e.message)}</div>`; });
  }
  async function start() {
    let o;
    try { o = await api('/overview'); PLANS = o.plans; CATALOG = o.catalog || []; } catch { return; }
    $('#siteName').textContent = o.site_name;
    setModeAndLic(o);
    $('#login').hidden = true; $('#app').hidden = false;
    show(cur);
  }
  setInterval(() => { if (cur === 'home' && !$('#app').hidden && document.visibilityState === 'visible') show('home'); }, 60e3);

  const C1 = '#0d6b4b', C2 = '#d97706';
  function lineChart(rows) {
    const W = 640, H = 260, L = 38, R = 16, T = 14, B = 32;
    const max = Math.max(4, ...rows.map((r) => r.submitted));
    const step = Math.ceil(max / 4);
    const top = step * 4;
    const x = (i) => L + (i * (W - L - R)) / (rows.length - 1);
    const y = (v) => T + (H - T - B) * (1 - v / top);
    const path = (k) => rows.map((r, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(r[k]).toFixed(1)}`).join('');
    const grid = [0, 1, 2, 3, 4].map((g) => `<line x1="${L}" x2="${W - R}" y1="${y(g * step)}" y2="${y(g * step)}"/>`).join('');
    const yl = [0, 1, 2, 3, 4].map((g) => `<text x="${L - 8}" y="${y(g * step) + 4}" text-anchor="end">${g * step}</text>`).join('');
    const xl = rows.map((r, i) => `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${r.date.slice(5)}</text>`).join('');
    const dots = (k, c) => rows.map((r, i) => `<circle cx="${x(i)}" cy="${y(r[k])}" r="4" fill="#fff" stroke="${c}" stroke-width="2"/>`).join('');
    const last = rows.length - 1;
    return `<div class="chart" id="lc">
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="近7天订单趋势">
        <defs><linearGradient id="ga" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C1}" stop-opacity=".18"/><stop offset="1" stop-color="${C1}" stop-opacity="0"/></linearGradient></defs>
        <g class="grid">${grid}</g><g class="axis">${yl}${xl}</g>
        <path d="${path('submitted')}L${x(last)},${y(0)}L${x(0)},${y(0)}Z" fill="url(#ga)"/>
        <path d="${path('submitted')}" fill="none" stroke="${C1}" stroke-width="3.5" stroke-linejoin="round"/>
        <path d="${path('succeeded')}" fill="none" stroke="${C2}" stroke-width="2" stroke-linejoin="round"/>
        ${dots('submitted', C1)}${dots('succeeded', C2)}
        <line id="lcx" y1="${T}" y2="${H - B}" stroke="#9ca3af" stroke-dasharray="3 3" visibility="hidden"/>
        ${rows.map((_, i) => `<rect data-i="${i}" x="${x(i) - (W - L - R) / (rows.length - 1) / 2}" y="${T}" width="${(W - L - R) / (rows.length - 1)}" height="${H - T - B}" fill="transparent"/>`).join('')}
      </svg><div class="tip" hidden></div></div>`;
  }
  function bindLine(scope, rows) {
    const box = scope.querySelector('#lc'); if (!box) return;
    const svg = box.querySelector('svg'), tip = box.querySelector('.tip'), cx = box.querySelector('#lcx');
    svg.addEventListener('mousemove', (e) => {
      const rc = e.target.closest('rect[data-i]'); if (!rc) return;
      const r = rows[+rc.dataset.i];
      const mid = +rc.getAttribute('x') + +rc.getAttribute('width') / 2;
      cx.setAttribute('x1', mid); cx.setAttribute('x2', mid); cx.setAttribute('visibility', 'visible');
      const k = svg.getBoundingClientRect().width / 640;
      tip.hidden = false; tip.style.left = mid * k + 'px'; tip.style.top = '30px';
      tip.innerHTML = `<b>${r.date}</b><div><i style="background:${C1}"></i>提交 ${r.submitted} 单</div><div><i style="background:${C2}"></i>成功 ${r.succeeded} 单</div>${r.failed ? `<div class="muted">失败 ${r.failed} 单</div>` : ''}`;
    });
    svg.addEventListener('mouseleave', () => { tip.hidden = true; cx.setAttribute('visibility', 'hidden'); });
  }
  function donut(parts) {
    const total = parts.reduce((a, p) => a + p.v, 0);
    const R = 62, Cc = 2 * Math.PI * R;
    let off = 0;
    const segs = total ? parts.filter((p) => p.v).map((p) => {
      const len = (p.v / total) * Cc, gap = parts.filter((q) => q.v).length > 1 ? 2 : 0;
      const s = `<circle cx="80" cy="80" r="${R}" fill="none" stroke="${esc(p.c)}" stroke-width="18" stroke-dasharray="${Math.max(len - gap, 0.1)} ${Cc}" stroke-dashoffset="${-off}" transform="rotate(-90 80 80)"></circle>`;
      off += len; return s;
    }).join('') : `<circle cx="80" cy="80" r="${R}" fill="none" stroke="rgba(128,128,128,0.18)" stroke-width="18"/>`;
    return `<div class="donut-wrap"><svg viewBox="0 0 160 160" width="160" height="160" role="img" aria-label="订单状态分布">${segs}
      <text x="80" y="78" text-anchor="middle" font-size="28" font-weight="700" fill="currentColor">${total}</text><text x="80" y="100" text-anchor="middle" font-size="12" fill="#888">全部订单</text></svg>
      <div class="donut-legend">${parts.map((p) => `<div><span class="sw" style="background:${esc(p.c)}"></span><span>${esc(p.n)}</span><b>${p.v}${total ? `<span class="muted small"> (${((p.v / total) * 100).toFixed(1)}%)</span>` : ''}</b></div>`).join('')}</div></div>`;
  }

  // ---------- 1. 运营总览 ----------
  async function home(pane) {
    const [o, s] = await Promise.all([api('/overview'), api('/stats')]);
    setModeAndLic(o);
    $('#sideTime').textContent = '更新于 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const b = o.balance;
    const t = s.today;
    const diff = t.submitted - t.yesterday;
    const unusedTotal = Object.values(s.unused).reduce((a, v) => a + v, 0);
    const low = b && b.spendable_balance < 20;
    const kpi = (tile, ic, label, value, delta) => `<div class="card kpi"><span class="tile ${tile}">${I(ic, 22)}</span><div style="min-width:0"><div class="label">${label}</div><div class="value">${value}</div><div class="delta">${delta}</div></div></div>`;
    const maxPlan = Math.max(1, ...Object.values(s.unused));
    const srd = o.sheerid;
    pane.innerHTML = `
      ${!o.license.valid ? `<div class="msg err" style="margin:0 0 18px">${I('alert', 16)}<span><b>商业授权未就绪：</b>${esc(o.license.reason)}。请前往「系统设置 & 授权」检查授权状态。</span></div>` : ''}
      ${o.mode !== 'live' ? `<div class="msg warn" style="margin:0 0 18px">${I('info', 16)}<span>当前为<b>演示模式</b>：买家提交后仅模拟核销流程，不扣卡台余额。就绪后可在「系统设置 & 授权」切换为正式模式。</span></div>` : ''}
      <div class="kpis">
        ${kpi(low ? 'warn' : '', 'wallet', '卡台可用余额', b ? `<span class="num">$${b.spendable_balance.toFixed(2)}</span>` : '-', b ? (low ? '<b class="down">余额偏低，请及时充值</b>' : `账面 $${b.balance.toFixed(2)}`) : `<span class="muted">${esc(o.balance_error || '未连接')}</span>`)}
        ${srd && srd.configured ? kpi(srd.available != null && srd.available < 10 ? (srd.available === 0 ? 'bad' : 'warn') : 'ok', 'sparkles', '学生认证额度', srd.available != null ? `${srd.available}<small>次</small>` : '-', `冻结 ${srd.frozen || 0} 次 · ${srd.cards_active} 张启用`) : ''}
        ${kpi('violet', 'list', '今日订单', `${t.submitted}<small>单</small>`, `较昨日 <b class="${diff >= 0 ? 'up' : 'down'}">${diff >= 0 ? '↑' : '↓'} ${Math.abs(diff)}</b>`)}
        ${kpi('ok', 'check', '今日成功率', t.success_rate == null ? '-' : `${pct(t.success_rate)}<small>%</small>`, `成功 ${t.succeeded} 单`)}
        ${kpi('orange', 'ticket', '可用兑换码', `${unusedTotal}<small>个</small>`, `${Object.keys(s.unused).length} 个套餐有库存`)}
        ${kpi(s.status.manual_review ? 'bad' : 'ok', 'alert', '待核查订单', `${s.status.manual_review}<small>单</small>`, s.status.manual_review ? '<b class="down">需要人工核对</b>' : '暂无异常')}
      </div>
      <div class="dash">
        <div class="card"><div class="row between"><div class="card-title">订单趋势 <small>（近 7 天）</small></div><div class="legend"><span><i style="background:${C1}"></i>提交订单</span><span><i style="background:${C2}"></i>升级成功</span></div></div>
          <div class="mt">${lineChart(s.trend)}</div></div>
        <div class="card"><div class="card-title">订单状态分布</div><div class="mt">${donut([
          { n: '成功', v: s.status.succeeded, c: '#159664' }, { n: '处理中', v: s.status.running, c: '#2563eb' },
          { n: '待核查', v: s.status.manual_review, c: '#d97706' }, { n: '失败', v: s.status.failed, c: '#dc3e42' }])}</div></div>
        <div class="card"><div class="card-title">兑换码库存 <small>（未兑换）</small></div>
          <div class="bars mt">${Object.entries(s.unused).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `<div><div class="bl"><span>${esc(PLANS[k] || k)}</span><b>${v}</b></div><div class="track"><div class="fill" style="width:${(v / maxPlan) * 100}%"></div></div></div>`).join('') || '<p class="muted small">暂无库存，到「兑换码管理」生成。</p>'}</div></div>
      </div>
      <div class="dash2">
        <div class="card"><div class="row between"><div class="card-title">${I('bell', 18)} 实时提醒</div><button class="btn sec sm" id="toJobs">查看订单</button></div>
          <div class="alerts mt">${[
            ...(low ? [`<div class="alert-item"><span class="tile sm warn">${I('wallet', 17)}</span><div class="t"><b>卡台余额偏低</b><span>可用 $${b.spendable_balance.toFixed(2)}，请及时补充</span></div></div>`] : []),
            ...(s.alerts_extra || []).map((a) => `<div class="alert-item"><span class="tile sm ${esc(a.level)}">${I(a.icon, 17)}</span><div class="t"><b>${esc(a.title)}</b><span>${esc(a.text)}</span></div></div>`),
            ...(o.settings.maintenance.enabled ? [`<div class="alert-item"><span class="tile sm warn">${I('settings', 17)}</span><div class="t"><b>前台维护中</b><span>买家暂时不能提交升级</span></div></div>`] : []),
            ...s.alerts.map((a) => `<div class="alert-item"><span class="tile sm ${a.status === 'manual_review' ? 'warn' : 'bad'}">${I(a.status === 'manual_review' ? 'clock' : 'x', 17)}</span><div class="t"><b>${a.status === 'manual_review' ? '订单待核查' : '升级失败'} · ${esc(a.plan_label)}</b><span>${esc(a.email)} · ${esc(a.detail)}</span></div><time>${hhmm(a.at)}</time></div>`),
          ].join('') || `<div class="alert-item"><span class="tile sm ok">${I('check', 17)}</span><div class="t"><b>一切正常</b><span>暂无需要处理的事项</span></div></div>`}</div></div>
        <div class="card"><div class="card-title">处理链路 <small>（今日 · 全程可视）</small></div>
          <div class="flow-admin mt">${[
            ['ticket', '兑换码核验', t.submitted], ['lock', '凭证预检', t.submitted], ['send', '通道建单', t.created],
            ['card', '支付处理中', s.status.running, true], ['check', '核销成功', t.succeeded],
          ].map(([ic, n, v, hl], i) => `${i ? `<span class="arr">${I('arrow', 18)}</span>` : ''}<div class="stepc${hl ? ' hl' : ''}"><span class="tile">${I(ic, 22)}</span><b>${v}</b><span>${n}</span></div>`).join('')}</div>
          <p class="small muted" style="margin:6px 0 0">「支付处理中」为当前正在处理的订单数，其余为今日累计。</p></div>
      </div>`;
    bindLine(pane, s.trend);
    pane.querySelector('#toJobs').onclick = () => show('jobs');
  }

  // ---------- 2. 兑换码管理 ----------
  async function cdk(pane) {
    pane.innerHTML = `
      <div class="card"><h2>生成兑换码</h2>
        <div class="form">
          <div><label>套餐</label><select id="gPlan">${planOptions()}</select></div>
          <div><label>数量（1–1000）</label><input id="gCount" type="text" value="10"></div>
          <div><label>有效天数（0 = 永久）</label><input id="gDays" type="text" value="0"></div>
          <div><label>备注（选填）</label><input id="gNote" type="text" placeholder="例如：零售批次 A"></div>
          <div><button id="gBtn" class="btn">生成兑换码</button></div>
        </div>
        <div id="gOut" hidden><div class="row between mt"><span class="small muted" id="gInfo"></span><span><button id="gCopy" class="btn sec sm">复制全部</button> <button id="gDl" class="btn sec sm">下载 TXT</button></span></div><pre class="out mono" id="gCodes"></pre></div>
      </div>
      <div class="card"><h2>兑换码列表</h2>
        <div class="row"><select id="fSt" style="width:auto"><option value="">全部状态</option>${opts({ unused: '未兑换', locked: '处理中', redeemed: '已兑换', disabled: '已停用', expired: '已过期' })}</select><input id="fQ" type="text" style="flex:1;min-width:160px" placeholder="搜索兑换码 / 批次 / 备注"><button id="fBtn" class="btn sec">查询</button></div>
        <div class="tablewrap mt" id="cList"></div><div class="row between mt"><span class="small muted" id="cInfo"></span><span><button id="cPrev" class="btn sec sm">上一页</button> <button id="cNext" class="btn sec sm">下一页</button></span></div>
      </div>`;
    let page = 1, last = [];
    $('#gBtn').onclick = async () => {
      const r = await run(() => api('/cdks/generate', { method: 'POST', body: { plan: $('#gPlan').value, count: $('#gCount').value, expire_days: $('#gDays').value, note: $('#gNote').value } }));
      if (!r) return;
      last = r.codes; $('#gOut').hidden = false; $('#gInfo').textContent = `批次 ${r.batch}，共 ${r.codes.length} 个`; $('#gCodes').textContent = r.codes.join('\n'); load();
    };
    $('#gCopy').onclick = () => navigator.clipboard.writeText(last.join('\n')).then(() => toast('已复制'), () => toast('复制失败，请手动复制'));
    $('#gDl').onclick = () => { const url = URL.createObjectURL(new Blob([last.join('\n')], { type: 'text/plain' })); const a = document.createElement('a'); a.href = url; a.download = 'cdk.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
    async function load() {
      const r = await api(`/cdks?page=${page}&page_size=50&status=${$('#fSt').value}&q=${encodeURIComponent($('#fQ').value)}`);
      $('#cInfo').textContent = `共 ${r.total} 个，第 ${r.page} 页`;
      $('#cList').innerHTML = `<table><thead><tr><th>兑换码</th><th>套餐</th><th>状态</th><th>批次</th><th>备注</th><th>创建</th><th>到期</th><th>操作</th></tr></thead><tbody>${r.list.map((c) => `<tr><td class="mono">${esc(c.code)}</td><td>${esc(PLANS[c.plan])}</td><td>${tag(c.status)}</td><td class="mono">${esc(c.batch)}</td><td>${esc(c.note)}</td><td>${esc(fmt(c.created_at))}</td><td>${c.expires_at ? esc(fmt(c.expires_at)) : '永久'}</td><td>${c.status === 'unused' ? `<button class="btn sec sm" data-a="disable" data-c="${esc(c.code)}">停用</button> ` : ''}${c.status === 'disabled' ? `<button class="btn sec sm" data-a="enable" data-c="${esc(c.code)}">恢复</button> ` : ''}${!['locked', 'redeemed'].includes(c.status) ? `<button class="btn sec sm" data-a="delete" data-c="${esc(c.code)}">删除</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">暂无数据</td></tr>'}</tbody></table>`;
    }
    $('#cList').onclick = async (e) => {
      const b = e.target.closest('button[data-a]'); if (!b) return;
      if (b.dataset.a === 'delete' && !confirm('确定删除这个兑换码？')) return;
      if (await run(() => api('/cdks/' + b.dataset.a, { method: 'POST', body: { redeem_code: b.dataset.c } }), '已完成')) load();
    };
    $('#fBtn').onclick = () => { page = 1; load(); };
    $('#cPrev').onclick = () => { if (page > 1) { page--; load(); } };
    $('#cNext').onclick = () => { page++; load(); };
    await load();
  }

  // ---------- 3. 订单管理 ----------
  async function jobs(pane) {
    pane.innerHTML = `<div class="card"><h2>订单管理</h2>
      <div class="row"><select id="jSt" style="width:auto"><option value="">全部状态</option>${opts({ manual_review: '待核查', running: '升级中', queued: '排队中', succeeded: '成功', failed: '失败' })}</select><input id="jQ" type="text" style="flex:1;min-width:160px" placeholder="搜索订单号 / 兑换码 / 邮箱 / 认证号"><button id="jBtn" class="btn sec">查询</button></div>
      <div class="tablewrap mt" id="jList"></div><p class="small muted mt">「待核查」表示网络抖动等不确定状态。请先到对应上游后台确认是否已扣款/已通过，再点击「标记成功」或「标记失败」（标记失败将自动恢复兑换码可用）。</p></div><div id="jDetail"></div>`;
    let list = [];
    async function load() {
      const r = await api(`/jobs?page_size=100&status=${$('#jSt').value}&q=${encodeURIComponent($('#jQ').value)}`);
      list = r.list;
      $('#jList').innerHTML = `<table><thead><tr><th>订单号</th><th>时间</th><th>套餐</th><th>账号 / 认证号</th><th>兑换码</th><th>状态</th><th>通道</th><th>操作</th></tr></thead><tbody>${list.map((j, i) => `<tr><td class="mono">${esc(j.job_id)}</td><td>${esc(fmt(j.created_at))}</td><td>${esc(j.plan_label)}</td><td>${esc(j.product === 'gemini' ? (j.account || j.email) : j.email)}</td><td class="mono">${esc(j.redeem_code)}</td><td>${j.status === 'failed' && j.cancelled ? '<span class="tag warn">已取消</span>' : tag(j.status)}</td><td>${j.mode === 'live' ? esc(j.channel_label) + (j.srd_card_name ? `<br><span class="small muted">${esc(j.srd_card_name)}</span>` : '') : '演示'}</td><td>${j.can_cancel && ['running', 'queued'].includes(j.status) ? `<button class="btn sec sm" data-i="${i}" data-a="cancel">取消排队</button> ` : ''}<button class="btn sec sm" data-i="${i}" data-a="log">日志</button> ${['manual_review', 'queued', 'running'].includes(j.status) ? `<button class="btn sec sm" data-i="${i}" data-a="succeeded">标记成功</button> <button class="btn sec sm" data-i="${i}" data-a="failed">标记失败</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">暂无订单</td></tr>'}</tbody></table>`;
    }
    $('#jList').onclick = async (e) => {
      const b = e.target.closest('button[data-a]'); if (!b) return;
      const j = list[+b.dataset.i];
      if (b.dataset.a === 'cancel') {
        if (!confirm(`确定取消订单 ${j.job_id} 的排队？取消成功后会退回 1 次额度并恢复兑换码。`)) return;
        if (await run(() => api('/jobs/cancel', { method: 'POST', body: { job_id: j.job_id } }), (x) => (x.outcome === 'cancelled' ? '已取消排队，兑换码已恢复' : x.message || '取消申请已提交'))) load();
        return;
      }
      if (b.dataset.a === 'log') {
        const safeRedir = /^https:\/\//i.test(String(j.redirect_url || '').trim()) ? String(j.redirect_url).trim() : '';
        $('#jDetail').innerHTML = `<div class="card"><h2>${esc(j.job_id)} 日志</h2><p class="small muted">上游订单号：${esc(j.upstream_id || '-')}　完整标识：${esc(j.email || '-')}　给买家的提示：${esc(j.message || '-')}</p>${safeRedir ? `<p class="small">领取地址：<a href="${esc(safeRedir)}" target="_blank" rel="noopener noreferrer">${esc(safeRedir)}</a></p>` : ''}<p class="small" style="color:var(--warn)">内部原因（仅后台可见）：${esc(j.detail || '-')}</p><ul class="logs">${j.logs.map((x) => `<li class="lv-${esc(x.level)}"><time>${esc(new Date(x.ts).toLocaleTimeString('zh-CN', { hour12: false }))}</time><div><em>${esc(x.stage)}</em><span>${esc(x.message)}</span></div></li>`).join('')}</ul></div>`;
        return;
      }
      if (!confirm(`确定把订单 ${j.job_id} 标记为${b.dataset.a === 'succeeded' ? '成功（兑换码核销）' : '失败（兑换码恢复可用）'}？`)) return;
      if (await run(() => api('/jobs/resolve', { method: 'POST', body: { job_id: j.job_id, result: b.dataset.a } }), '已处理')) load();
    };
    $('#jBtn').onclick = load;
    await load();
  }

  // ---------- 4. 学生认证通道（通用标准 SheerID 多卡接力） ----------
  async function sheerid(pane, forceRefresh = false) {
    const r = await api('/sheerid' + (forceRefresh ? '?refresh=1' : ''));
    const sm = r.summary || {};
    const cards = r.cards || [];
    const maxAvail = Math.max(100, ...cards.map((c) => Number(c.available) || 0));
    const cardBadge = (c) => {
      if (!c.enabled) return '<span class="tag">已停用</span>';
      if (c.invalid) return '<span class="tag bad">密钥失效</span>';
      if (c.available === 0) return '<span class="tag warn">次数已用完</span>';
      if (c.is_primary) return '<span class="tag ok">当前主力</span>';
      return '<span class="tag ok">备用接力</span>';
    };
    const qMeter = (n) => {
      if (n == null) return '<span class="muted">-</span>';
      const cls2 = n === 0 ? 'empty' : n < 15 ? 'warn' : '';
      const w = n <= 0 ? 0 : Math.max(8, Math.min(100, Math.round((n / maxAvail) * 100)));
      return `<div class="qcell"><div class="qbar ${cls2}"><i style="width:${w}%"></i></div><b class="num">${n} 次</b></div>`;
    };
    const availTile = !sm.configured ? '' : sm.available === 0 ? 'bad' : sm.available < 15 ? 'warn' : 'ok';
    pane.innerHTML = `
      <div class="kpis">
        <div class="card kpi"><span class="tile ${availTile}">${I('sparkles', 22)}</span><div style="min-width:0">
          <div class="label">总可用次数（全部启用卡合计）</div>
          <div class="value">${sm.available != null ? sm.available + '<small>次</small>' : '-'}</div>
          <div class="delta">${!sm.configured ? '配置接口地址并添加次卡密钥即可启用' : sm.available === 0 ? '<b class="down">额度已用尽 · 卡网自动同步售罄</b>' : '<b class="up">库存正常</b> · 卡网自动同步库存'}</div>
        </div></div>
        <div class="card kpi"><span class="tile violet">${I('clock', 22)}</span><div style="min-width:0">
          <div class="label">认证中冻结次数</div>
          <div class="value">${sm.frozen || 0}<small>次</small></div>
          <div class="delta">通过后正式扣除 · 失败或取消自动退回</div>
        </div></div>
        <div class="card kpi"><span class="tile orange">${I('layers', 22)}</span><div style="min-width:0">
          <div class="label">多卡接力池</div>
          <div class="value">${sm.cards_active || 0}<small> / ${sm.cards_total || 0} 张</small></div>
          <div class="delta">${sm.cost_cny ? `当前单次成本 <b>¥${Number(sm.cost_cny).toFixed(2)}</b>` : '填单次进货价可自动同步卡网成本'}</div>
        </div></div>
      </div>

      <div class="card">
        <h2>认证通道网关接口地址（API Base）</h2>
        <div class="row">
          <input id="srdBase" type="text" style="flex:1;min-width:260px" placeholder="例如：https://your-sheerid-gateway.example.com/api/v1" value="${esc(sm.api_base || '')}">
          <button id="srdSaveBase" class="btn sec">保存网关地址</button>
        </div>
        <p class="small muted mt">兼容标准 SheerID 次卡开放协议（GET /quota、POST /submissions、POST /orders/query）。密钥采用 AES-256-GCM 加密落盘，保存后只写不回显。</p>
      </div>

      <div class="card">
        <h2>添加认证次卡密钥（自动验证额度并加入接力池）</h2>
        <div class="srd-form mt">
          <div><label for="srdName">卡片备注</label><input id="srdName" type="text" placeholder="例如：100次卡 批次01"></div>
          <div><label for="srdKey">次卡 API 密钥（只写加密保存）</label>
            <div class="pw-wrap"><input id="srdKey" type="password" autocomplete="off" placeholder="粘贴次卡 API 密钥"><button class="pw-eye" id="srdEye" type="button">${I('eye', 16)}</button></div>
          </div>
          <div><label for="srdCost">单次进货价（元/次，选填）</label><input id="srdCost" type="number" step="0.01" min="0" placeholder="如 3.50"></div>
          <div><button id="srdAdd" class="btn">${I('sparkles', 15)} 添加并核验</button></div>
        </div>
      </div>

      <div class="card">
        <div class="row between"><h2 style="margin:0">认证次卡列表（按顺序自动无缝接力）</h2><button id="srdRef" class="btn sec sm">${I('refresh', 15)} 实时刷新额度</button></div>
        <div class="tablewrap mt"><table><thead><tr><th>卡片备注 / 脱敏密钥</th><th>状态</th><th>可用额度</th><th>单次成本</th><th>在跑 / 同步</th><th>操作</th></tr></thead><tbody id="srdList">
          ${cards.map((c) => `<tr data-id="${esc(c.id)}">
            <td><b>${esc(c.name)}</b>${c.from_env ? ' <span class="small muted">(.env)</span>' : ''}<div class="mono small muted">${esc(c.key_mask)}</div></td>
            <td>${cardBadge(c)}${c.last_error ? `<div class="small" style="color:var(--bad);max-width:220px;white-space:normal">${esc(c.last_error)}</div>` : ''}</td>
            <td><div class="row" style="gap:8px;flex-wrap:nowrap">${qMeter(c.available)}${c.frozen ? `<span class="small muted">（冻结 ${c.frozen}）</span>` : ''}</div></td>
            <td>${c.cost_cny != null ? '¥' + Number(c.cost_cny).toFixed(2) : '<span class="muted">未设</span>'}</td>
            <td class="small"><span class="num">${c.active_jobs || 0} 单</span><div class="muted">${c.quota_at ? esc(hhmm(c.quota_at) + ' 同步') : '-'}</div></td>
            <td style="white-space:nowrap">
              <button class="btn sec sm" data-sa="toggle" data-en="${c.enabled ? '1' : '0'}">${c.enabled ? '停用' : '启用'}</button>
              ${!c.from_env ? '<button class="btn sec sm" data-sa="del">删除</button>' : ''}
            </td>
          </tr>`).join('') || '<tr><td colspan="6" class="muted">暂无次卡。配置网关地址后在上方添加次卡密钥即可接单。</td></tr>'}
        </tbody></table></div>
      </div>`;

    const eye = $('#srdEye'), keyIn = $('#srdKey');
    eye.onclick = () => { const s = keyIn.type === 'password'; keyIn.type = s ? 'text' : 'password'; eye.innerHTML = I(s ? 'eyeOff' : 'eye', 16); };
    $('#srdSaveBase').onclick = async () => {
      const pw = await askConfirmPassword('修改认证通道网关地址需验证管理员密码：');
      if (!pw) return;
      if (await run(() => api('/sheerid/base', { method: 'PUT', confirmPw: pw, body: { api_base: $('#srdBase').value.trim() } }), '网关地址已更新')) sheerid(pane, false);
    };
    $('#srdAdd').onclick = async () => {
      const r2 = await run(() => api('/sheerid/cards', { method: 'POST', body: { api_base: $('#srdBase').value.trim(), name: $('#srdName').value, api_key: $('#srdKey').value, cost_cny: $('#srdCost').value } }), '已添加并核验成功');
      if (r2) sheerid(pane, false);
    };
    $('#srdRef').onclick = () => sheerid(pane, true);
    $('#srdList').onclick = async (e) => {
      const b = e.target.closest('button[data-sa]'); if (!b) return;
      const id = b.closest('tr').dataset.id;
      const card = cards.find((x) => x.id === id);
      if (b.dataset.sa === 'toggle') {
        const nextEn = b.dataset.en !== '1';
        if (await run(() => api('/sheerid/cards', { method: 'PUT', body: { id, enabled: nextEn } }), nextEn ? '已启用' : '已停用')) sheerid(pane, false);
      } else if (b.dataset.sa === 'del') {
        if (!confirm(`确定删除次卡「${card ? card.name : id}」？`)) return;
        if (await run(() => api('/sheerid/cards', { method: 'DELETE', body: { id } }), '已删除')) sheerid(pane, false);
      }
    };
  }

  // ---------- 5. 成本计算 ----------
  function costOf(p, price, perCard, zovoFee, fxPct) {
    const charged = price * (1 + fxPct / 100);
    const fee = (charged * p.fee_pct) / 100;
    const service = p.zovo_fee && zovoFee != null ? zovoFee : p.service_fee;
    const card = p.open_fee / perCard;
    return { price, charged, fx: charged - price, fee, service, card, total: charged + fee + service + card };
  }
  async function cost(pane, refresh) {
    const v = await api('/costs' + (refresh ? '?refresh=1' : ''));
    let plats = v.platforms.map((p) => ({ ...p, products: [...p.products] }));
    const manual = {}; v.plans.forEach((x) => { if (x.manual != null) manual[x.key] = x.manual; });
    const editing = new Set();
    let prod = 'gpt', quick = 20;
    const cny = (n) => '¥' + (n * v.usd_cny).toFixed(2);
    const m2 = (n) => '$' + n.toFixed(2);
    const cOf = (p, price, n, zf) => costOf(p, price, n, zf, +p.fx_pct || 0);
    const priceOf = (x) => (manual[x.key] != null ? manual[x.key] : x.renew ? 0 : x.auto ? x.auto.usd : null);
    const N = [1, 3];
    const MODE = { 1: '一卡一付', 3: '一卡三付' };

    pane.innerHTML = `
      <div class="card"><h2>标准成本计算公式</h2>
        <div style="font-size:15px;font-weight:600;padding:14px 16px;border-radius:12px;background:var(--glass-strong);border:1px solid var(--line);line-height:1.9">
          卡里实扣 = 订阅价 × (1 + 换汇损耗%)<br>每单总成本 = 卡里实扣 + 卡里实扣 × 手续费% + 每单服务费 + 开卡费 ÷ 一张卡付几单</div>
      </div>

      <div class="card"><h2>开卡与直充平台费率</h2><p class="small muted">可自定义各平台开卡费、刷卡手续费与服务费；修改后实时预览下方各套餐真实成本，点击「保存平台」持久化。</p>
        <div class="tablewrap"><table><thead><tr><th>平台名称</th><th>开卡费（$/张）</th><th>手续费（%）</th><th>换汇损耗（%）</th><th>每单服务费（$）</th><th>适用产品线</th><th>备注</th><th></th></tr></thead><tbody id="cPlat"></tbody></table></div>
        <div class="row mt" style="gap:8px;flex-wrap:wrap"><button id="cAdd" class="btn sec">+ 添加平台</button><button id="cSavePlat" class="btn">保存平台</button><button id="cReset" class="btn sec">恢复默认</button></div></div>

      <div class="card"><h2>快速试算</h2>
        <div class="row" style="gap:8px;align-items:center"><span>订阅价 $</span><input id="cQuick" type="number" step="any" min="0" value="${quick}" style="width:140px"></div>
        <div class="tablewrap mt"><table><thead><tr><th>平台</th><th>一卡一付</th><th>一卡三付</th><th>三付比一付每单省</th></tr></thead><tbody id="cQuickBody"></tbody></table></div></div>

      <div class="card"><div class="row between"><h2 style="margin:0">各套餐实时成本</h2><button id="cRef" class="btn sec sm">重新拉取订阅价</button></div>
        <p class="small muted mt">当前美元兑人民币参考汇率：1 USD = ${v.usd_cny} CNY。</p>
        ${v.errors.length ? `<div class="msg warn"><div>部分套餐自动价暂未读到（未配置卡台密钥时属正常现象）：${v.errors.map(esc).join('；')}</div></div>` : ''}
        <div class="row mt" style="gap:6px" id="cTabs">${Object.entries(ZOVO_PRODS).map(([k, n]) => `<button class="btn sm ${k === prod ? '' : 'sec'}" data-p="${k}">${n}</button>`).join('')}</div>
        <div class="tablewrap mt"><table><thead id="cPlanHead"></thead><tbody id="cPlanBody"></tbody></table></div>
        <button id="cSavePrice" class="btn mt" hidden>保存手动修改的订阅价</button></div>`;

    const platRow = (p, i) => `<tr data-i="${i}">
      <td><input data-f="name" value="${esc(p.name)}" style="min-width:140px"></td>
      <td><input data-f="open_fee" type="number" step="any" min="0" value="${p.open_fee}" style="width:90px"></td>
      <td><input data-f="fee_pct" type="number" step="any" min="0" value="${p.fee_pct}" style="width:80px"></td>
      <td><input data-f="fx_pct" type="number" step="any" min="0" value="${p.fx_pct || 0}" style="width:80px"></td>
      <td><input data-f="service_fee" type="number" step="any" min="0" value="${p.service_fee}" style="width:90px"></td>
      <td style="white-space:nowrap">${Object.entries(ZOVO_PRODS).map(([k, n]) => `<label class="check small" style="display:inline-flex;margin:0 8px 0 0"><input type="checkbox" data-prod="${k}" ${p.products.includes(k) ? 'checked' : ''}> ${n}</label>`).join('')}</td>
      <td><input data-f="note" value="${esc(p.note || '')}" style="min-width:160px"></td>
      <td><button class="btn sec sm" data-del="${i}">删除</button></td></tr>`;
    const renderPlat = () => { $('#cPlat').innerHTML = plats.map(platRow).join(''); };
    const renderQuick = () => {
      $('#cQuickBody').innerHTML = plats.map((p) => {
        const [a, b] = N.map((n) => cOf(p, quick, n, null));
        return `<tr><td>${esc(p.name)}</td><td><b>${m2(a.total)}</b> <span class="small muted">${cny(a.total)}</span></td><td><b>${m2(b.total)}</b> <span class="small muted">${cny(b.total)}</span></td><td>${m2(a.total - b.total)}</td></tr>`;
      }).join('');
    };
    const priceCell = (x) => {
      const auto = x.renew ? '$0（续费绑卡）' : x.auto ? `<b>${m2(x.auto.usd)}</b> <span class="small muted">${esc(x.auto.text)}</span>` : '<span class="small muted">未读到</span>';
      if (x.key in manual || editing.has(x.key)) {
        return `<input data-price="${esc(x.key)}" type="number" step="any" min="0" value="${x.key in manual ? manual[x.key] : ''}" placeholder="填美元" style="width:110px"> <button class="btn sec sm" data-auto="${esc(x.key)}">用自动价</button>`;
      }
      return `${auto} <button class="btn sec sm" data-edit="${esc(x.key)}" style="margin-left:4px">手填</button>`;
    };
    const renderPlans = () => {
      const ps = plats.filter((p) => p.products.includes(prod));
      $('#cPlanHead').innerHTML = `<tr><th>套餐</th><th>订阅价（USD）</th>${ps.map((p) => `<th>${esc(p.name)}<br><span class="small muted">一卡一付 / 一卡三付</span></th>`).join('')}</tr>`;
      $('#cPlanBody').innerHTML = v.plans.filter((x) => x.product === prod).map((x) => {
        const price = priceOf(x);
        const costs2 = ps.map((p) => (price == null ? null : N.map((n) => cOf(p, price, n, x.zovo_fee).total)));
        return `<tr><td>${esc(x.label)}</td><td>${priceCell(x)}</td>${costs2.map((c) => (c ? `<td>${N.map((n, j) => `<div>${MODE[n]} <b>${m2(c[j])}</b> <span class="small muted">${cny(c[j])}</span></div>`).join('')}</td>` : '<td class="muted">-</td>')).join('')}</tr>`;
      }).join('');
      const changed = JSON.stringify(manual) !== JSON.stringify(Object.fromEntries(v.plans.filter((x) => x.manual != null).map((x) => [x.key, x.manual])));
      $('#cSavePrice').hidden = !changed;
    };
    renderPlat(); renderQuick(); renderPlans();

    $('#cPlat').addEventListener('input', (e) => {
      const tr = e.target.closest('tr[data-i]'); if (!tr) return;
      const p = plats[+tr.dataset.i];
      if (e.target.dataset.prod) { const k = e.target.dataset.prod; p.products = e.target.checked ? [...new Set([...p.products, k])] : p.products.filter((y) => y !== k); }
      else if (e.target.dataset.f) { const f = e.target.dataset.f; p[f] = f === 'name' || f === 'note' ? e.target.value : Math.max(0, +e.target.value || 0); }
      renderQuick(); renderPlans();
    });
    $('#cPlat').addEventListener('click', (e) => {
      const b = e.target.closest('[data-del]'); if (!b) return;
      if (plats.length <= 1) return toast('至少保留一个平台');
      plats.splice(+b.dataset.del, 1); renderPlat(); renderQuick(); renderPlans();
    });
    $('#cAdd').onclick = () => { plats.push({ id: '', name: '自定义卡台', open_fee: 1.0, fee_pct: 1.0, fx_pct: 0, service_fee: 0, zovo_fee: false, products: ['gpt'], note: '' }); renderPlat(); renderQuick(); renderPlans(); };
    $('#cReset').onclick = () => { plats = v.defaults.map((p) => ({ ...p, products: [...p.products] })); renderPlat(); renderQuick(); renderPlans(); };
    $('#cSavePlat').onclick = () => run(() => api('/costs', { method: 'PUT', body: { platforms: plats } }), '平台配置已保存').then((r) => r && show('cost'));
    $('#cQuick').oninput = (e) => { quick = Math.max(0, +e.target.value || 0); renderQuick(); };
    $('#cTabs').onclick = (e) => { const b = e.target.closest('[data-p]'); if (!b) return; prod = b.dataset.p; $('#cTabs').querySelectorAll('button').forEach((x) => x.classList.toggle('sec', x.dataset.p !== prod)); renderPlans(); };
    $('#cPlanBody').addEventListener('click', (e) => {
      const ed = e.target.closest('[data-edit]'), au = e.target.closest('[data-auto]');
      if (ed) { editing.add(ed.dataset.edit); renderPlans(); }
      if (au) { editing.delete(au.dataset.auto); delete manual[au.dataset.auto]; renderPlans(); }
    });
    $('#cPlanBody').addEventListener('change', (e) => { const k = e.target.dataset.price; if (!k) return; if (e.target.value === '') delete manual[k]; else manual[k] = Math.max(0, +e.target.value || 0); renderPlans(); });
    $('#cSavePrice').onclick = () => run(() => api('/costs', { method: 'PUT', body: { prices: manual } }), '订阅价已保存').then((r) => r && show('cost'));
    $('#cRef').onclick = () => cost(pane, true);
  }

  // ---------- 6. 卡网对接（Dujiao-Next 上游供货 + 卡密仓） ----------
  async function shop(pane) {
    const v = await api('/upstream');
    const CB = { ok: ['ok', '已送达'], pending: ['warn', '发送中'], retrying: ['warn', '重试中'], failed: ['bad', '发送失败'] };
    const VCAT = { gpt: 'ChatGPT', claude: 'Claude', grok: 'Grok', gemini: 'Gemini', other: '其他' };
    const CS = { vault: '仓库卡密', unused: '未使用', locked: '兑换中', redeemed: '已兑换', disabled: '已作废', expired: '已过期' };
    const skew = v.last_skew;
    pane.innerHTML = `
      <div class="card"><h2>Dujiao-Next 卡网连接与防伪白名单</h2>
        <p class="small muted">卡网客户付款后自动向本站发起签名采购单：本站实时生成兑换码或从加密卡密仓取卡，通过 HMAC-SHA256 回调秒发给客户。</p>
        <div class="tablewrap"><table><tbody>
          <tr><td style="width:150px">对接状态</td><td>${v.configured ? `<span class="tag ok">已配置</span> 密钥脱敏：<code class="mono">${esc(v.secret_masked)}</code>` : '<span class="tag warn">尚未配置密钥</span>'}</td></tr>
          <tr><td>上游 BASE URL</td><td><code>${esc(location.origin)}</code> <span class="small muted">填入 Dujiao-Next 后台「商品供货 → 连接管理」</span></td></tr>
          <tr><td>API Key</td><td><code>${esc(v.api_key || '-')}</code></td></tr>
          <tr><td>来源 IP / 回调域名</td><td>来源 IP：${v.allow_ips && v.allow_ips.length ? `<span class="tag ok">已锁死</span> <code>${esc(v.allow_ips.join(', '))}</code>` : '<span class="tag warn">未限制</span>'}　回调域名：${v.allow_hosts && v.allow_hosts.length ? `<span class="tag ok">已锁死</span> <code>${esc(v.allow_hosts.join(', '))}</code>` : '<span class="tag warn">未限制</span>'}</td></tr>
          <tr><td>通道可用资金</td><td>${v.funds ? `ZovoCard <b>${v.funds.zovo == null ? '-' : '$' + Number(v.funds.zovo).toFixed(2)}</b>　学生认证额度 <b>${v.funds.sheerid == null ? '-' : v.funds.sheerid + ' 次'}</b>` : '<span class="muted">等待同步</span>'}</td></tr>
          <tr><td>时钟偏差校验</td><td>${skew ? `${Math.abs(skew.seconds) <= 10 ? '<span class="tag ok">正常</span>' : '<span class="tag warn">偏大</span>'} 相差 ${skew.seconds} 秒` : '<span class="muted">等待卡网首次请求</span>'}</td></tr>
        </tbody></table></div>
        <details style="margin-top:12px"><summary>配置或轮换卡网对接密钥 / IP 白名单（只写加密保存）</summary>
          <div class="form mt">
            <div><label>API Key</label><input id="upKey" type="text" value="${esc(v.api_key || '')}" placeholder="如 np_up_xxxx"></div>
            <div><label>API Secret（留空保持原密钥不变）</label><input id="upSec" type="password" autocomplete="off" placeholder="只写保存，不回显明文"></div>
            <div><label>允许来源 IP（逗号分隔，同机填 127.0.0.1）</label><input id="upIps" type="text" value="${esc((v.allow_ips || []).join(','))}"></div>
            <div><label>允许回调域名（如 shop.example.com）</label><input id="upHosts" type="text" value="${esc((v.allow_hosts || []).join(','))}"></div>
            <div><button id="upSaveCred" class="btn">验证密码并保存</button></div>
          </div>
        </details>
      </div>

      <div class="card"><h2>推送给卡网的商品规格结构</h2>
        <div class="row" style="gap:16px;flex-wrap:wrap;margin:10px 0">
          ${[['grouped', '多规格合并推送（推荐）', '按品牌合并为多规格商品（ChatGPT / Codex / Claude / Grok / Gemini），搭配卡网前台 3D 发牌多规格切换卡片效果最佳'], ['both', '单商品 + 多规格同时推送', '过渡期兼容新老商品映射'], ['single', '每个套餐单独一个商品', '传统单规格列表模式']].map(([k, t, d]) => `<label class="check" style="align-items:flex-start;max-width:340px;margin:0"><input type="radio" name="umode" value="${k}" ${v.mode === k ? 'checked' : ''}> <span><b>${t}</b><br><span class="small muted">${d}</span></span></label>`).join('')}
        </div>
        <button class="btn mt" id="uMode">保存推送方式</button>
      </div>

      <div class="card"><h2>现开兑换码商品上架</h2>
        <div class="row" style="gap:8px;margin:6px 0 10px"><button class="btn sec sm" id="uAll">一键勾选全部套餐</button></div>
        <div class="tablewrap"><table><thead><tr><th>上架</th><th>套餐</th><th>供货价（元）</th><th>划线价</th><th>单品 ID / 多规格 ID</th><th>可开库存</th><th>状态</th></tr></thead><tbody id="uSku">
          ${v.plans.map((p) => `<tr data-k="${esc(p.key)}"><td><input type="checkbox" data-f="on" ${p.on ? 'checked' : ''}></td><td>${esc(p.label)}</td>
            <td style="min-width:220px"><label class="check small" style="display:flex;margin:0 0 6px"><input type="checkbox" data-f="auto" ${p.auto ? 'checked' : ''}> 自动同步真实成本</label>
              <div data-show="auto" ${p.auto ? '' : 'hidden'}>${p.auto_price ? `<b class="num">¥${Number(p.auto_price.cny).toFixed(2)}</b>` : `<span class="small muted">${p.price ? `暂用手填 ¥${esc(p.price)}` : '上架或填手填价兜底'}</span>`}</div>
              <div data-show="manual" ${p.auto ? 'hidden' : ''}><input data-f="price" type="number" step="0.01" min="0" value="${esc(p.price)}" placeholder="手填供货价" style="width:120px"></div></td>
            <td><input data-f="original" type="number" step="0.01" min="0" value="${esc(p.original)}" style="width:100px"></td>
            <td class="mono small">${p.product_id ? `${p.product_id}/${p.sku_id}` : '-'}${p.group_sku_id ? ` · ${p.group_id}/${p.group_sku_id}` : ''}</td>
            <td>${!p.on ? '-' : p.capacity == null ? '<span class="tag ok">充足</span>' : p.capacity === 0 ? '<span class="tag bad">售罄</span>' : `<span class="tag ok">${p.capacity} 单</span>`}</td>
            <td>${p.active ? '<span class="tag ok">在售</span>' : '<span class="tag">未生效</span>'}</td></tr>`).join('')}
        </tbody></table></div>
        <button id="uSave" class="btn mt">保存上架配置</button>
      </div>

      <div class="card"><h2>加密卡密仓库（外部进货卡密集中托管）</h2>
        <div class="tablewrap"><table><thead><tr><th>商品</th><th>剩余 / 已售</th><th>供货价</th><th>上架</th><th>商品 / SKU ID</th><th>操作</th></tr></thead><tbody id="vList">
          ${v.vault.map((x) => `<tr data-vid="${esc(x.id)}"><td><b>${esc(x.name)}</b><div class="small muted">${esc(VCAT[x.category] || x.category)}</div></td>
            <td><b>${x.remaining}</b> <span class="muted">/ ${x.sold}</span></td>
            <td>${x.effective_price ? '¥' + Number(x.effective_price).toFixed(2) : '-'}</td>
            <td><input type="checkbox" data-va="on" ${x.on ? 'checked' : ''}></td>
            <td class="mono">${x.product_id ? `${x.product_id} / ${x.sku_id}` : '-'}</td>
            <td style="white-space:nowrap"><button class="btn sm" data-va="import">导入卡密</button> <button class="btn sec sm" data-va="batches">批次（${x.batches.length}）</button></td></tr>
            <tr hidden data-vpanel="import-${esc(x.id)}"><td colspan="6"><div class="form">
              <div style="grid-column:1/-1"><label>卡密列表（一行一条，AES-256-GCM 加密存储）</label><textarea data-vf="text" rows="5" placeholder="一行一条卡密"></textarea></div>
              <div><label>单张进货成本（元）</label><input data-vf="cost" type="number" step="0.01" min="0" value="10"></div>
              <div><label>备注</label><input data-vf="note" placeholder="进货批次备注"></div>
            </div><button class="btn mt" data-va="doimport">确认加密导入</button></td></tr>
            <tr hidden data-vpanel="batches-${esc(x.id)}"><td colspan="6">${x.batches.length ? `<table><thead><tr><th>批次</th><th>时间</th><th>导入/剩余</th><th>成本</th><th>操作</th></tr></thead><tbody>${x.batches.map((b) => `<tr><td class="mono">${esc(b.id)}</td><td>${esc(fmt(b.at))}</td><td>${b.count} / ${b.left}</td><td>¥${Number(b.cost || 0).toFixed(2)}</td><td>${b.left ? `<button class="btn sec sm" data-va="void" data-batch="${esc(b.id)}">作废剩余 ${b.left} 张</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<span class="muted">暂无批次</span>'}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">暂无仓库商品，可在下方新建。</td></tr>'}
        </tbody></table></div>
        <div class="row mt" id="vNew"><input data-vf="name" placeholder="新建仓库商品名" style="max-width:240px"><select data-vf="category" style="width:auto">${Object.entries(VCAT).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select><input data-vf="desc" placeholder="简短说明（选填）" style="max-width:260px"><button class="btn" data-va="create">新建仓库商品</button></div>
      </div>

      <div class="card"><h2>卡网采购单流水</h2>
        <div class="tablewrap"><table><thead><tr><th>时间</th><th>本站单号</th><th>卡网单号</th><th>套餐</th><th>金额</th><th>发放卡密</th><th>回调状态</th><th>操作</th></tr></thead><tbody id="uOrd">
          ${v.orders.map((o) => {
            const cb = CB[o.cb.status] || ['', o.cb.status];
            return `<tr><td>${esc(fmt(o.created_at))}</td><td class="mono">${esc(o.order_no)}</td><td class="mono">${esc(o.downstream_order_no)}</td><td>${esc(o.plan_label)} × ${o.quantity}</td><td>¥${esc(o.amount)}</td>
              <td>${o.codes.map((c) => `<div class="mono small">${esc(c.code)} <span class="muted">${esc(CS[c.status] || c.status)}</span></div>`).join('')}</td>
              <td><span class="tag ${esc(cb[0])}">${esc(cb[1])}</span></td>
              <td data-id="${o.id}"><button class="btn sec sm" data-a="resend">重发回调</button> ${o.codes.some((c) => c.status === 'unused') ? '<button class="btn sec sm" data-a="void">作废兑换码</button>' : ''}</td></tr>`;
          }).join('') || '<tr><td colspan="8" class="muted">暂无采购单</td></tr>'}
        </tbody></table></div>
      </div>`;

    $('#upSaveCred').onclick = async () => {
      const pw = await askConfirmPassword('保存或轮换卡网对接密钥需要验证管理员密码：');
      if (!pw) return;
      if (await run(() => api('/upstream/credentials', { method: 'PUT', confirmPw: pw, body: { api_key: $('#upKey').value, api_secret: $('#upSec').value, allow_ips: $('#upIps').value, allow_hosts: $('#upHosts').value } }), '对接凭证已加密保存')) show('shop');
    };
    $('#uSku').addEventListener('change', (e) => {
      if (e.target.dataset.f !== 'auto') return;
      const tr = e.target.closest('tr');
      tr.querySelector('[data-show="auto"]').hidden = !e.target.checked;
      tr.querySelector('[data-show="manual"]').hidden = e.target.checked;
    });
    $('#uAll').onclick = () => {
      pane.querySelectorAll('#uSku tr[data-k]').forEach((tr) => {
        if (/renew/.test(tr.dataset.k)) return;
        const cb = tr.querySelector('input[data-f="on"]'); if (cb) cb.checked = true;
      });
      toast('已全部勾选，请点击下方「保存上架配置」生效');
    };
    $('#uMode').onclick = async () => {
      const mode = (pane.querySelector('input[name="umode"]:checked') || {}).value;
      if (await run(() => api('/upstream/mode', { method: 'PUT', body: { mode } }), '推送方式已保存')) show('shop');
    };
    $('#uSave').onclick = async () => {
      const skus = {};
      pane.querySelectorAll('#uSku tr[data-k]').forEach((tr) => {
        const g = (f) => tr.querySelector(`[data-f="${f}"]`);
        skus[tr.dataset.k] = { on: g('on').checked, auto: g('auto').checked, price: g('price').value, original: g('original').value };
      });
      if (await run(() => api('/upstream', { method: 'PUT', body: { skus } }), '上架配置已保存')) show('shop');
    };
    const vf = (rootEl, k) => rootEl.querySelector(`[data-vf="${k}"]`);
    pane.querySelector('#vList').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-va]'); if (!b) return;
      const tr = b.closest('tr[data-vid]') || b.closest('tr[data-vpanel]');
      const id = tr.dataset.vid || tr.dataset.vpanel.split('-').slice(1).join('-');
      const a = b.dataset.va;
      if (['import', 'batches'].includes(a)) { const r = pane.querySelector(`[data-vpanel="${CSS.escape(a + '-' + id)}"]`); if (r) r.hidden = !r.hidden; return; }
      if (a === 'on') { if (await run(() => api('/vault/save', { method: 'POST', body: { id, on: b.checked } }), '状态已更新')) show('shop'); else b.checked = !b.checked; return; }
      const td = b.closest('td');
      if (a === 'doimport') {
        const r = await run(() => api('/vault/import', { method: 'POST', body: { id, text: vf(td, 'text').value, cost: vf(td, 'cost').value, note: vf(td, 'note').value } }), (x) => `成功加密导入 ${x.added} 张`);
        if (r) show('shop');
      } else if (a === 'void') {
        const pw = await askConfirmPassword('作废批次未售卡密不可恢复，请输入管理员密码确认：');
        if (!pw) return;
        if (await run(() => api('/vault/void', { method: 'POST', confirmPw: pw, body: { id, batch: b.dataset.batch } }), (x) => `已作废 ${x.voided} 张`)) show('shop');
      }
    });
    pane.querySelector('#vNew [data-va="create"]').onclick = async () => {
      const rootEl = pane.querySelector('#vNew');
      const name = vf(rootEl, 'name').value.trim();
      if (!name) return toast('请填写商品名称');
      if (await run(() => api('/vault/save', { method: 'POST', body: { name, category: vf(rootEl, 'category').value, desc: vf(rootEl, 'desc').value } }), '已创建仓库商品')) show('shop');
    };
    $('#uOrd').onclick = async (e) => {
      const b = e.target.closest('button[data-a]'); if (!b) return;
      const id = +b.parentElement.dataset.id;
      if (b.dataset.a === 'void') {
        const pw = await askConfirmPassword('作废采购单兑换码需要验证管理员密码：');
        if (!pw) return;
        if (await run(() => api('/upstream/void', { method: 'POST', confirmPw: pw, body: { id } }), (x) => `已作废 ${x.voided} 个兑换码`)) show('shop');
      } else {
        if (await run(() => api('/upstream/resend', { method: 'POST', body: { id } }), (x) => (x.ok ? '回调已送达' : '回调未送达'))) show('shop');
      }
    };
  }

  // ---------- 7. 卡台 · 卡片 ----------
  async function cards(pane) {
    pane.innerHTML = `
      <div class="card"><h2>开卡（ZovoCard）</h2><div id="prodMsg" class="small muted">正在读取可开卡产品…</div>
        <div class="form mt">
          <div style="grid-column:span 2"><label>卡产品</label><select id="oProd"></select></div>
          <div><label>持卡人名</label><input id="oFirst" type="text" value="John"></div>
          <div><label>持卡人姓</label><input id="oLast" type="text" value="Doe"></div>
          <div><label>初始充值（美元）</label><input id="oAmt" type="text" value="10"></div>
          <div><label>数量</label><input id="oCnt" type="text" value="1"></div>
          <div><button id="oBtn" class="btn">开卡</button></div>
        </div><pre class="out mono mt" id="oOut" hidden></pre></div>
      <div class="card"><h2>我的卡片</h2>
        <div class="row"><input id="kQ" type="text" style="flex:1;min-width:160px" placeholder="按卡号 / 备注搜索"><label class="check" style="margin:0"><input type="checkbox" id="kSync"> 实时余额</label><button id="kBtn" class="btn sec">查询</button></div>
        <div class="tablewrap mt" id="kList"></div><div class="row between mt"><span class="small muted" id="kInfo"></span><span><button id="kPrev" class="btn sec sm">上一页</button> <button id="kNext" class="btn sec sm">下一页</button></span></div></div>
      <div id="kDetail"></div>`;
    let prods = [], page = 1;
    run(async () => {
      prods = (await zovo('/products')).data || [];
      $('#oProd').innerHTML = prods.map((p, i) => `<option value="${i}">${esc(p.product_code)} · ${esc(p.network)} · 开卡费 ${money(p.open_fee)}</option>`).join('');
      $('#prodMsg').textContent = `共 ${prods.length} 个可开卡产品。`;
    }).then((r) => { if (r === null) $('#prodMsg').innerHTML = '<span style="color:var(--warn)">尚未配置 ZOVO_APP_SECRET 或出口 IP 未加白名单。</span>'; });
    $('#oBtn').onclick = async () => {
      const p = prods[+$('#oProd').value]; if (!p) return toast('请先选择卡产品');
      const count = parseInt($('#oCnt').value, 10) || 1, amt = Number($('#oAmt').value);
      if (!confirm(`确定开 ${count} 张 ${p.product_code}？预计扣除 ${money((amt + p.open_fee) * count)}`)) return;
      const body = { product_code: p.product_code, first_name: $('#oFirst').value.trim(), last_name: $('#oLast').value.trim(), init_amount: amt };
      const r = await run(() => (count > 1 ? zovo('/cards/batch-open', { method: 'POST', body: { ...body, count } }) : zovo('/cards/open', { method: 'POST', body })), '开卡请求已完成');
      if (r) load();
    };
    async function load() {
      const r = await run(() => zovo(`/cards?page=${page}&page_size=20&q=${encodeURIComponent($('#kQ').value)}${$('#kSync').checked ? '&sync=1' : ''}`));
      if (!r) { $('#kList').innerHTML = '<p class="muted">暂未连接卡台或暂无数据</p>'; return; }
      const d = r.data || { total: 0, list: [] };
      $('#kInfo').textContent = `共 ${d.total} 张，第 ${page} 页`;
      $('#kList').innerHTML = `<table><thead><tr><th>ID</th><th>卡号</th><th>产品</th><th>余额</th><th>状态</th><th>持卡人</th><th>开卡时间</th><th>操作</th></tr></thead><tbody>${(d.list || []).map((c) => `<tr><td>${c.id}</td><td class="mono">${esc(c.card_number)}</td><td>${esc(c.product_code)}</td><td>${money(c.available_amount)}</td><td>${tag(c.status)}</td><td>${esc(c.first_name)} ${esc(c.last_name)}</td><td>${esc(fmt(c.created_at))}</td><td data-id="${c.id}" data-no="${esc(c.card_number)}"><button class="btn sec sm" data-a="detail">详情</button> <button class="btn sec sm" data-a="recharge">充值</button> <button class="btn sec sm" data-a="refund">退款</button></td></tr>`).join('') || '<tr><td colspan="8" class="muted">暂无卡片</td></tr>'}</tbody></table>`;
    }
    $('#kList').onclick = async (e) => {
      const b = e.target.closest('button[data-a]'); if (!b) return;
      const { id, no } = b.parentElement.dataset, a = b.dataset.a, D = $('#kDetail');
      if (a === 'detail') {
        const r = await run(() => zovo('/cards/' + id)); if (!r) return; const c = r.data;
        D.innerHTML = `<div class="card"><h2>卡详情 #${esc(id)}</h2><dl class="kv"><dt>卡号</dt><dd class="mono">${esc(c.card_number)}</dd><dt>有效期</dt><dd class="mono">${esc(c.expire)}</dd><dt>CVV</dt><dd class="mono">${esc(c.cvv)}</dd><dt>余额</dt><dd>${money(c.available_amount)}</dd></dl></div>`;
      } else if (a === 'recharge' || a === 'refund') {
        const v = prompt(a === 'recharge' ? `给卡 ${no} 充值多少美元？` : `从卡 ${no} 退回多少美元？`);
        const amount = Number(v); if (!v || !(amount > 0)) return;
        if (await run(() => zovo('/cards/' + a, { method: 'POST', body: { card_id: +id, amount } }), '已受理')) load();
      }
    };
    $('#kBtn').onclick = () => { page = 1; load(); };
    $('#kPrev').onclick = () => { if (page > 1) { page--; load(); } };
    $('#kNext').onclick = () => { page++; load(); };
    await load();
  }

  // ---------- 8. 卡台 · 资金 ----------
  async function funds(pane) {
    pane.innerHTML = `<div class="card"><h2>卡台余额充值（USDT）</h2>
        <div class="row"><select id="rNet" style="width:auto">${opts({ BSC: 'BSC', ERC20: 'ERC20', XLAYER: 'X Layer' })}</select><button id="rAddr" class="btn sec">获取充值地址</button><code id="rOut" class="mono"></code></div>
        <div class="row mt"><input id="rTx" type="text" style="flex:1;min-width:200px" placeholder="转账后的交易哈希 0x…"><button id="rSub" class="btn sec">提交哈希</button></div></div>
      <div class="card"><h2>账户流水</h2><div class="tablewrap" id="bl"></div></div>
      <div class="card"><h2>最近收到的卡台回调</h2><div class="tablewrap" id="ev"></div></div>`;
    $('#rAddr').onclick = async () => { const r = await run(() => zovo('/recharge/address?coin=USDT&network=' + $('#rNet').value)); if (r) $('#rOut').textContent = r.data.address + '（' + r.data.network + '）'; };
    $('#rSub').onclick = () => run(() => zovo('/recharge/submit-tx', { method: 'POST', body: { network: $('#rNet').value, tx_hash: $('#rTx').value.trim() } }), '已提交');
    const r = await run(() => zovo('/balance-logs?page=1&page_size=50'));
    $('#bl').innerHTML = r ? `<table><thead><tr><th>时间</th><th>类型</th><th>金额</th><th>变动后</th><th>备注</th></tr></thead><tbody>${((r.data || {}).list || []).map((x) => `<tr><td>${esc(fmt(x.created_at))}</td><td>${esc(x.type)}</td><td>${esc(x.amount)}</td><td>${esc(x.after)}</td><td>${esc(x.remark)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">暂无流水</td></tr>'}</tbody></table>` : '<p class="muted">暂未连接卡台</p>';
    const ev = await api('/events');
    $('#ev').innerHTML = `<table><thead><tr><th>时间</th><th>类型</th><th>内容</th></tr></thead><tbody>${ev.map((x) => `<tr><td>${esc(fmt(x.ts))}</td><td>${esc(x.type)}</td><td class="mono" style="white-space:normal;word-break:break-all">${esc(x.body)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">暂无回调记录</td></tr>'}</tbody></table>`;
  }

  // ---------- 9. 系统设置 & 皮肤与商业授权 ----------
  async function set(pane) {
    const o = await api('/overview'), s = o.settings, lic = o.license || {}, sec = o.security || {};
    const SWATCH = {
      emerald: 'linear-gradient(135deg,#0b3f2d 0%,#146c4e 52%,#0a2e22 100%)',
      cobalt: 'linear-gradient(135deg,#0f296b 0%,#1e54cf 52%,#0b1c48 100%)',
      celadon: 'linear-gradient(135deg,#184943 0%,#2c7a71 52%,#133834 100%)',
      bronze: 'linear-gradient(135deg,#211d17 0%,#574321 52%,#171410 100%)',
    };
    pane.innerHTML = `
      <div class="card">
        <div class="row between"><h2 style="margin:0">Ed25519 商业授权证书状态</h2><button id="licSyncBtn" class="btn sec sm">${I('refresh', 14)} 立即同步云端授权</button></div>
        <div class="tablewrap mt"><table><tbody>
          <tr><td style="width:160px">授权状态</td><td>${lic.valid ? '<span class="tag ok">已激活有效</span>' : `<span class="tag bad">受限</span> <span class="small" style="color:var(--bad)">${esc(lic.reason)}</span>`}</td></tr>
          <tr><td>授权证书编号</td><td class="mono">${esc(lic.license_id)}（客户：${esc(lic.customer)}）</td></tr>
          <tr><td>绑定域名</td><td>充值站：<code class="mono">${esc(lic.redeem_domain)}</code>　卡网商城：<code class="mono">${esc(lic.shop_domain)}</code></td></tr>
          <tr><td>机器硬件指纹</td><td>${lic.machine_bound ? '<span class="tag ok">已绑定硬件</span>' : '<span class="tag">待首次心跳绑定</span>'} 本机指纹前缀：<code class="mono">${esc(lic.machine_hash_short)}…</code></td></tr>
          <tr><td>到期时间</td><td>${lic.expires_at ? esc(fmt(lic.expires_at)) : '永久商业授权'}</td></tr>
          <tr><td>安全基线自检</td><td>主密钥分离：${sec.key_separated ? '<span class="tag ok">已分离 (.env)</span>' : '<span class="tag warn">建议配置 DATA_ENCRYPT_KEY</span>'}　同源防刷令牌：${sec.public_guard ? '<span class="tag ok">已开启</span>' : '<span class="tag warn">关闭</span>'}</td></tr>
        </tbody></table></div>
      </div>

      <div class="card">
        <h2>前台同源皮肤一键热切换（零停机 · 不改任何功能模块）</h2>
        <p class="small muted">选择任意已获授权的鎏金防伪卡票皮肤，前台配色与导航骨架即刻无感切换。</p>
        <div class="skin-cards mt" id="skinGrid">
          ${(o.skins || []).map((sk) => {
            const allowed = (lic.allowed_skins || []).includes(sk.key);
            return `<button type="button" class="skin-card ${sk.key === o.edition ? 'on' : ''}" data-skin="${esc(sk.key)}" ${allowed ? '' : 'disabled'}>
              <div class="skin-swatch" style="background:${SWATCH[sk.key] || SWATCH.emerald}"></div>
              <b><span>${esc(sk.name)}</span><span class="tag ${sk.key === o.edition ? 'ok' : ''}">${sk.key === o.edition ? '当前使用' : esc(sk.badge)}</span></b>
              <span>${esc(sk.desc)}</span>
            </button>`;
          }).join('')}
        </div>
        <div class="row mt">
          <div style="flex:1;min-width:240px"><label>右上角「← 发卡商城」跳转链接（选填）</label><input id="sShopUrl" type="text" placeholder="https://shop.example.com" value="${esc(o.shop_url || '')}"></div>
          <div style="align-self:flex-end"><button id="sShopBtn" class="btn sec">保存商城链接</button></div>
        </div>
      </div>

      <div class="card"><h2>运行模式（敏感操作需密码确认）</h2>
        <div class="row"><select id="sMode" style="width:auto">${opts({ mock: '演示模式（不扣款，模拟核销）', live: '正式模式（真实调用卡台与学生认证通道）' }, o.mode)}</select><button id="sModeBtn" class="btn">验证密码并保存</button></div>
      </div>

      <div class="card"><h2>产品线暂停与维护开关</h2>
        <div class="row" style="gap:18px;margin-bottom:14px">
          ${Object.entries(PNAME).map(([k, n]) => `<label class="check" style="margin:0"><input type="checkbox" data-pause="${k}" ${(s.paused || {})[k] ? 'checked' : ''}> 暂停 ${n}</label>`).join('')}
          <button id="sPauseBtn" class="btn sec sm">保存产品线开关</button>
        </div>
        <label class="check"><input type="checkbox" id="sMt" ${s.maintenance.enabled ? 'checked' : ''}> 开启全站维护横幅（暂停前台提交）</label>
        <div class="row mt"><input id="sMtMsg" type="text" style="flex:1" placeholder="维护提示语" value="${esc(s.maintenance.message)}"><button id="sMtBtn" class="btn sec">保存维护设置</button></div>
      </div>

      <div class="card"><h2>付款地区</h2>
        <div class="row"><select id="sCty" style="width:auto">${o.countries.map((c) => `<option value="${esc(c)}" ${c === s.payment_country ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select><button id="sCtyBtn" class="btn sec">保存地区</button></div>
      </div>`;

    $('#licSyncBtn').onclick = async () => {
      if (await run(() => api('/license/sync', { method: 'POST' }), '授权状态已刷新')) show('set');
    };
    $('#skinGrid').onclick = async (e) => {
      const card = e.target.closest('.skin-card');
      if (!card || card.disabled || card.dataset.skin === o.edition) return;
      const pw = await askConfirmPassword(`切换前台与后台皮肤为「${card.querySelector('b span').textContent}」，请输入管理员密码确认：`);
      if (!pw) return;
      const r = await run(() => api('/settings', { method: 'PUT', confirmPw: pw, body: { ui_edition: card.dataset.skin } }), '皮肤热切换已完成！刷新前台即可查看');
      if (r) {
        const link = document.querySelector('link[href^="/skin.css"]');
        if (link) link.href = '/skin.css?t=' + Date.now();
        root.dataset.edition = card.dataset.skin;
        show('set');
      }
    };
    $('#sShopBtn').onclick = () => run(() => api('/settings', { method: 'PUT', body: { shop_url: $('#sShopUrl').value } }), '商城跳转链接已保存');
    $('#sModeBtn').onclick = async () => {
      const m = $('#sMode').value;
      const pw = await askConfirmPassword(`切换运行模式为「${m === 'live' ? '正式模式' : '演示模式'}」，请输入管理员密码确认：`);
      if (!pw) return;
      const r = await run(() => api('/settings', { method: 'PUT', confirmPw: pw, body: { mode: m } }), '运行模式已切换');
      if (r) show('set');
    };
    $('#sPauseBtn').onclick = () => {
      const paused = {};
      pane.querySelectorAll('[data-pause]').forEach((el) => { paused[el.dataset.pause] = el.checked; });
      run(() => api('/settings', { method: 'PUT', body: { paused } }), '产品线开关已保存');
    };
    $('#sMtBtn').onclick = () => run(() => api('/settings', { method: 'PUT', body: { maintenance: { enabled: $('#sMt').checked, message: $('#sMtMsg').value } } }), '维护设置已保存');
    $('#sCtyBtn').onclick = () => run(() => api('/settings', { method: 'PUT', body: { payment_country: $('#sCty').value } }), '付款地区已保存');
  }

  token ? start().then(() => { if ($('#app').hidden) showLogin(); }) : showLogin();
})();
