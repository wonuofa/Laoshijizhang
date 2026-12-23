'use strict';

/* ============================================================
   工具
   ============================================================ */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

const FMT2 = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const FMT0 = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 });

const fmt2 = v => (v === null || v === undefined || isNaN(v)) ? '—' : FMT2.format(v);
const fmt0 = v => (v === null || v === undefined || isNaN(v)) ? '—' : FMT0.format(v);
const money = (v, signed) => {
  if (v === null || v === undefined || isNaN(v)) return '—';
  const s = v < 0 ? '−' : (signed && v > 0 ? '+' : '');
  return s + '¥' + FMT2.format(Math.abs(v));
};

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function mdOf(iso) { return iso ? iso.slice(5).replace('-', '/') : ''; }
function daysBetween(a, b) {
  return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000);
}

let toastTimer = null;
function toast(msg, isErr) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 2600);
}

async function api(path, body) {
  const r = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin'
  });
  if (r.status === 401) { showLogin(); throw new Error('需要口令'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(j.message || j.error || ('请求失败 ' + r.status));
    e.code = j.error;
    throw e;
  }
  return j;
}

/* ============================================================
   状态
   ============================================================ */
const S = {
  st: null,
  cat: localStorage.getItem('ledger.cat') || '吃喝',
  queue: JSON.parse(localStorage.getItem('ledger.queue') || '[]'),
  showAll: false,
  editingRow: null
};

const CATS = ['吃喝', '玩乐', '交通', '房租水电', '创作', '其他', '收入'];

/* ============================================================
   登录
   ============================================================ */
function showLogin() {
  $('#login').hidden = false;
  $('#app').hidden = true;
  setTimeout(() => $('#pin').focus(), 60);
}

async function doLogin() {
  const pin = $('#pin').value.trim();
  if (!pin) return;
  $('#loginMsg').textContent = '';
  try {
    await api('/api/login', { pin });
    $('#login').hidden = true;
    $('#app').hidden = false;
    $('#pin').value = '';
    await load();
    switchView(localStorage.getItem('ledger.view') === 'budget' ? 'budget' : 'ledger');
    if (!$('#viewLedger').hidden) focusAmount();
  } catch (e) {
    $('#loginMsg').textContent = e.message;
    $('#pin').select();
  }
}

/* ============================================================
   输入
   ============================================================ */
function buildCats() {
  const box = $('#cats');
  box.innerHTML = '';
  CATS.forEach(c => {
    const b = document.createElement('button');
    b.className = 'cat' + (c === S.cat ? ' on' : '');
    b.dataset.cat = c;
    b.textContent = c;
    b.onclick = () => selectCat(c);
    box.appendChild(b);
  });
}

function selectCat(c) {
  S.cat = c;
  localStorage.setItem('ledger.cat', c);
  $$('.cat').forEach(b => b.classList.toggle('on', b.dataset.cat === c));
  updateSign();
  focusAmount();
}

function focusAmount() {
  const el = $('#fAmt');
  el.focus();
  el.select();
}

function updateSign() {
  const v = parseFloat($('#fAmt').value);
  const hint = $('#signHint');
  if (!isFinite(v) || v === 0) { hint.textContent = ''; hint.className = 'sign'; return; }
  const inc = S.cat === '收入';
  const signed = inc ? Math.abs(v) : -Math.abs(v);
  hint.textContent = (inc ? '+' : '−') + '¥' + FMT2.format(Math.abs(v)) + ' ' + S.cat;
  hint.className = 'sign ' + (inc ? 'in' : 'out');
  void signed;
}

function addToQueue() {
  const raw = $('#fAmt').value.trim();
  if (!raw) { focusAmount(); return; }
  const v = parseFloat(raw.replace(/[¥,\s]/g, ''));
  if (!isFinite(v) || v === 0) { toast('金额不对', true); focusAmount(); return; }

  const inc = S.cat === '收入';
  const item = {
    date: $('#fDate').value || todayISO(),
    text: $('#fNote').value.trim(),
    amount: inc ? Math.abs(v) : -Math.abs(v),
    cat: S.cat
  };
  S.queue.push(item);
  persistQueue();

  $('#fAmt').value = '';
  $('#fNote').value = '';
  $('#signHint').textContent = '';
  renderQueue();
  focusAmount();
}

function persistQueue() {
  localStorage.setItem('ledger.queue', JSON.stringify(S.queue));
}

function renderQueue() {
  const box = $('#queueBox');
  const list = $('#qList');
  if (!S.queue.length) { box.hidden = true; return; }
  box.hidden = false;

  const outSum = S.queue.filter(x => x.amount < 0).reduce((a, b) => a + b.amount, 0);
  const inSum = S.queue.filter(x => x.amount > 0).reduce((a, b) => a + b.amount, 0);
  $('#qCount').textContent = S.queue.length;
  $('#qSum').textContent = (outSum ? ' 支出 ' + money(outSum) : '') + (inSum ? ' 收入 ' + money(inSum) : '');

  list.innerHTML = '';
  S.queue.forEach((q, i) => {
    const li = document.createElement('li');
    li.className = 'qitem';
    li.innerHTML =
      `<span class="d">${mdOf(q.date)}</span>` +
      `<span class="t">${esc(q.text) || '<span style="color:#c3c9d1">无备注</span>'}</span>` +
      `<span class="c">${q.cat}</span>` +
      `<span class="a ${q.amount < 0 ? 'out' : 'in'}">${money(q.amount)}</span>` +
      `<button class="x" title="移除">×</button>`;
    li.querySelector('.x').onclick = () => {
      S.queue.splice(i, 1);
      persistQueue();
      renderQueue();
    };
    list.appendChild(li);
  });
}

function esc(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function saveQueue() {
  if (!S.queue.length) return;
  const btn = $('#btnSave');
  btn.disabled = true;
  btn.textContent = '正在写入 Excel…';
  try {
    const ops = S.queue.map(q => ({ type: 'add', ...q }));
    const res = await api('/api/save', { ops });
    S.queue = [];
    persistQueue();
    renderQueue();
    applyState(res.state);
    toast('已写入 ' + (res.state.save_summary || ''));
  } catch (e) {
    toast(e.message || '保存失败', true);
  } finally {
    btn.disabled = false;
    btn.textContent = '全部存进 Excel';
  }
}

/* ============================================================
   图表
   ============================================================ */
class Chart {
  constructor(canvas, tipEl, kind) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d');
    this.tip = tipEl;
    this.kind = kind || 'line';
    this.opt = null;
    this.hover = -1;
    this.layout = null;
    this.bindEvents();
    const ro = new ResizeObserver(() => this.draw());
    ro.observe(canvas.parentElement);
  }

  bindEvents() {
    const move = (clientX) => {
      if (!this.opt || !this.layout) return;
      const rect = this.c.getBoundingClientRect();
      const x = clientX - rect.left;
      const { pad, W, n } = this.layout;
      if (n <= 1) return;
      const step = (W - pad.l - pad.r) / (n - 1);
      let i = Math.round((x - pad.l) / step);
      i = Math.max(0, Math.min(n - 1, i));
      if (i !== this.hover) { this.hover = i; this.draw(); }
      this.showTip(i);
    };
    this.c.addEventListener('mousemove', e => move(e.clientX));
    this.c.addEventListener('mouseleave', () => {
      this.hover = -1;
      this.tip.style.opacity = 0;
      this.draw();
    });
    this.c.addEventListener('touchstart', e => { if (e.touches[0]) move(e.touches[0].clientX); }, { passive: true });
    this.c.addEventListener('touchmove', e => { if (e.touches[0]) move(e.touches[0].clientX); }, { passive: true });
  }

  showTip(i) {
    const o = this.opt;
    const rect = this.c.getBoundingClientRect();
    const { pad, W } = this.layout;
    const step = o.labels.length > 1 ? (W - pad.l - pad.r) / (o.labels.length - 1) : 0;
    const x = pad.l + i * step;

    let html = `<b>${o.labels[i]}</b>`;
    o.series.forEach(s => {
      const v = s.data[i];
      html += `<div style="display:flex;gap:10px;justify-content:space-between">
        <span style="opacity:.72">${s.name}</span>
        <span>${s.money ? money(v) : fmt0(v)}</span></div>`;
    });
    this.tip.innerHTML = html;
    this.tip.style.opacity = 1;
    const tw = this.tip.offsetWidth;
    let left = x;
    if (left < tw / 2 + 4) left = tw / 2 + 4;
    if (left > rect.width - tw / 2 - 4) left = rect.width - tw / 2 - 4;
    this.tip.style.left = left + 'px';
    this.tip.style.top = (pad.t + 6) + 'px';
  }

  setData(opt) {
    this.opt = opt;
    this.hover = -1;
    this.draw();
  }

  draw() {
    if (!this.opt) return;
    const ctx = this.ctx;
    const rect = this.c.getBoundingClientRect();
    const W = Math.max(120, rect.width);
    const H = Math.max(80, rect.height);
    const dpr = window.devicePixelRatio || 1;
    if (this.c.width !== Math.round(W * dpr)) {
      this.c.width = Math.round(W * dpr);
      this.c.height = Math.round(H * dpr);
    } else if (this.c.height !== Math.round(H * dpr)) {
      this.c.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const o = this.opt;
    const n = o.labels.length;

    /* 超过 cap 的柱子封顶，并在柱顶直接写出真实金额；
       o.mark 只是一条虚线参考线，不参与截断。
       整张图套一层错位的双框（o.frame），只做装饰，不承载任何数据。 */
    const cap = o.cap || Infinity;
    const mark = isFinite(o.mark) ? o.mark : null;
    const hasOver = o.series.some(s => s.data.some(v => isFinite(v) && v > cap));
    const frame = o.frame !== false;
    /* 有封顶柱时顶部要留出写金额的地方，否则数字会被画布切掉 */
    const topPad = hasOver ? 26 : 17;
    const pad = { l: 46, r: 14, t: frame ? topPad : topPad - 7, b: 22 };
    const barTop = pad.t;
    this.layout = { pad, W, n, barTop, cap };

    if (frame) this.drawFrame(ctx, W, H);

    let vals = [];
    o.series.forEach(s => s.data.forEach(v => { if (isFinite(v)) vals.push(v); }));
    if (!vals.length) return;
    let vmax = Math.max(...vals), vmin = Math.min(...vals);
    let span = vmax - vmin;
    if (span <= 0) span = Math.max(Math.abs(vmax), 1) * 0.2;
    if (o.zeroBase) {
      vmin = 0;
      vmax += span * 0.08;
    } else {
      vmin -= span * 0.08;
      vmax += span * 0.08;
      if (vmin < 0 && vmin > -span * 0.3) vmin = 0;
    }
    if (hasOver) { vmin = 0; vmax = cap; }

    const X = i => pad.l + (n <= 1 ? 0 : i * (W - pad.l - pad.r) / (n - 1));
    const Y = v => barTop + (H - barTop - pad.b) * (1 - (v - vmin) / (vmax - vmin));

    /* 网格 + Y 轴刻度。封顶时分成 5 格，让 300 参考线正好压在刻度上，
       免得 375 和 300 两条线挤在一起各标各的。 */
    ctx.font = '10px -apple-system,"PingFang SC",sans-serif';
    ctx.fillStyle = '#a6aeb9';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const steps = (mark !== null && hasOver) ? 5 : 4;
    for (let i = 0; i <= steps; i++) {
      const v = vmin + (vmax - vmin) * i / steps;
      const y = Y(v);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(W - pad.r, y);
      const isCap = hasOver && i === steps;
      const isMark = mark !== null && Math.abs(v - mark) < 1;
      ctx.strokeStyle = isCap ? '#f0c9c9' : (Math.abs(v) < 1e-9 ? '#dfe3e8' : '#f0f2f5');
      ctx.lineWidth = 1;
      if (isCap) ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = isCap ? '#b91c1c' : (isMark ? 'rgba(185,28,28,.8)' : '#a6aeb9');
      ctx.fillText(isCap ? FMT0.format(v) + '+' : FMT0.format(v), pad.l - 7, y);
    }

    /* X 轴标签 */
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const maxLbl = W < 360 ? 3 : (W < 520 ? 4 : 6);
    const stride = Math.max(1, Math.ceil(n / maxLbl));
    for (let i = 0; i < n; i += stride) {
      ctx.fillStyle = '#a6aeb9';
      ctx.fillText(o.labels[i], X(i), H - pad.b + 6);
    }

    /* 参考线：只提醒"这天过了 300"，柱子照常画，不截断 */
    if (mark !== null && mark > vmin && mark < vmax) {
      const my = Y(mark);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pad.l, my);
      ctx.lineTo(W - pad.r, my);
      ctx.strokeStyle = 'rgba(185,28,28,.38)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      /* 正好落在刻度上就不再重复标字，Y 轴已经写了 */
      const k = (mark - vmin) / (vmax - vmin) * steps;
      if (Math.abs(k - Math.round(k)) > 0.02) {
        ctx.font = '600 9px -apple-system,"PingFang SC",sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        const mtxt = FMT0.format(mark);
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = '#fff';
        ctx.strokeText(mtxt, W - pad.r - 1, my - 1);
        ctx.fillStyle = 'rgba(185,28,28,.85)';
        ctx.fillText(mtxt, W - pad.r - 1, my - 1);
      }
      ctx.restore();
    }

    if (this.kind === 'bar') this.drawBars(ctx, X, Y, W, H, pad, vmin, vmax, cap);
    else this.drawLines(ctx, X, Y, W, H, pad, vmin);

    /* hover 竖线 */
    if (this.hover >= 0 && this.hover < n) {
      const x = X(this.hover);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, H - pad.b);
      ctx.strokeStyle = 'rgba(21,24,29,.18)';
      ctx.lineWidth = 1;
      ctx.stroke();
      o.series.forEach(s => {
        const v = s.data[this.hover];
        if (!isFinite(v)) return;
        ctx.beginPath();
        ctx.arc(x, Y(Math.min(v, cap)), 3.2, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = s.color;
        ctx.stroke();
      });
    }
  }

  /* ------------------------------------------------------------
     错位的两层外框。纯装饰：只负责让这块图看起来是"框在一张纸上"，
     不承载任何数据，也就不可能挡住图例或柱子。
     ------------------------------------------------------------ */
  drawFrame(ctx, W, H) {
    ctx.save();
    ctx.lineJoin = 'round';
    [
      [7.5, 'rgba(180,196,213,.55)', 1.5],   // 偏移出去的那层，淡一点
      [2.5, 'rgba(160,178,197,.75)', 1.4]    // 正的那层
    ].forEach(([m, c, lw]) => {
      ctx.beginPath();
      roundRect(ctx, m, m, W - m * 2, H - m * 2, 7);
      ctx.strokeStyle = c;
      ctx.lineWidth = lw;
      ctx.stroke();
    });
    ctx.restore();
  }

  drawLines(ctx, X, Y, W, H, pad, vmin) {
    const o = this.opt;
    const base = H - pad.b;
    o.series.forEach(s => {
      if (s.fill) {
        const g = ctx.createLinearGradient(0, pad.t, 0, base);
        g.addColorStop(0, hexA(s.color, 0.16));
        g.addColorStop(1, hexA(s.color, 0.01));
        ctx.beginPath();
        ctx.moveTo(X(0), Y(s.data[0]));
        s.data.forEach((v, i) => ctx.lineTo(X(i), Y(v)));
        ctx.lineTo(X(o.labels.length - 1), base);
        ctx.lineTo(X(0), base);
        ctx.closePath();
        ctx.fillStyle = g;
        ctx.fill();
      }
      ctx.beginPath();
      s.data.forEach((v, i) => {
        const x = X(i), y = Y(v);
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      });
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width || 1.9;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      if (s.dash) ctx.setLineDash(s.dash); else ctx.setLineDash([]);
      ctx.stroke();
      ctx.setLineDash([]);
    });
  }

  drawBars(ctx, X, Y, W, H, pad, vmin, vmax, cap) {
    const o = this.opt;
    const n = o.labels.length;
    const step = n > 1 ? (W - pad.l - pad.r) / (n - 1) : 0;
    const bw = Math.max(2.5, Math.min(14, step * 0.62));
    const base = Y(Math.max(0, vmin));
    const overs = [];
    o.series.forEach(s => {
      s.data.forEach((v, i) => {
        if (!isFinite(v)) return;
        const x = X(i);
        const over = isFinite(cap) && v > cap;
        const y = Y(over ? cap : v);        // 超限的柱子封在 500，多的不画
        let h = base - y;
        if (v !== 0 && Math.abs(h) < 2.4) h = h < 0 ? -2.4 : 2.4;
        const col = s.colorFn ? s.colorFn(v, i) : s.color;
        ctx.beginPath();
        ctx.fillStyle = col;
        roundRect(ctx, x - bw / 2, Math.min(y, base), bw, Math.abs(h) || 1, Math.min(3, bw / 2));
        ctx.fill();

        if (over) overs.push({ x: x, y: y, v: v });
      });
    });
    this.drawOverLabels(ctx, overs, W, pad);
  }

  /* 封顶柱顶上的真实金额。相邻两根挤在一起就往右让开一点，
     始终只占一行，不会叠到画布外面去。 */
  drawOverLabels(ctx, items, W, pad) {
    if (!items.length) return;
    items.sort((a, b) => a.x - b.x);
    ctx.save();
    ctx.font = '600 9.5px -apple-system,"PingFang SC",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    let prevRight = -1e9;
    items.forEach(it => {
      const txt = FMT0.format(it.v);
      const tw = ctx.measureText(txt).width;
      let tx = it.x;
      if (tx - tw / 2 < prevRight + 3) tx = prevRight + 4 + tw / 2;   // 让位
      tx = Math.min(tx, W - pad.r - tw / 2);
      tx = Math.max(tx, pad.l + tw / 2);
      const ty = it.y - 4;
      ctx.lineWidth = 2.8;
      ctx.strokeStyle = '#fff';
      ctx.strokeText(txt, tx, ty);
      ctx.fillStyle = '#b91c1c';
      ctx.fillText(txt, tx, ty);
      prevRight = tx + tw / 2;
    });
    ctx.restore();
  }
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function hexA(hex, a) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

let C1 = null, C2 = null, C3 = null;

function initCharts() {
  C1 = new Chart($('#c1'), $('#t1'), 'line');
  C2 = new Chart($('#c2'), $('#t2'), 'line');
  C3 = new Chart($('#c3'), $('#t3'), 'bar');
}

/* ============================================================
   渲染
   ============================================================ */
function applyState(st) {
  S.st = st;

  /* 顶栏 + KPI */
  $('#hCash').textContent = fmt2(st.cash);
  $('#hTotal').textContent = fmt0(st.total);

  $('#kCash').textContent = fmt2(st.cash);
  $('#kTotal').textContent = fmt2(st.total);
  $('#kMOut').textContent = money(st.this_month.out);
  $('#kMNet').textContent = money(st.this_month.net, true);
  $('#kMNet').className = st.this_month.net < 0 ? 'neg' : (st.this_month.net > 0 ? 'pos' : '');

  const baseCash = st.base_cash || 0;
  $('#kCashSub').textContent = '基准起 ' + fmt0(baseCash);
  $('#kTotalSub').textContent = st.fund == null ? '未设基金，只算现金'
    : (st.fund === 0 ? '基金 0 · 已赎回' : '基金 ' + fmt2(st.fund));
  const dOut = st.this_month.out - st.last_month.out;
  $('#kMOutSub').textContent = st.this_month.out > 0 && st.last_month.out
    ? (dOut >= 0 ? '比上月多 ' : '比上月少 ') + fmt0(Math.abs(dOut))
    : (st.last_month.out ? '上月 ' + fmt0(st.last_month.out) : '上月无记录');
  $('#kMNetSub').textContent = '收入 ' + fmt0(st.this_month.in);

  /* 分类条 */
  const cats = st.this_month.cats;
  const total = cats.reduce((a, b) => a + Math.abs(b), 0);
  if (total <= 0) {
    $('#catBars').innerHTML = '<div class="muted" style="padding:8px 0">本月还没有支出</div>';
  } else {
    const rows = st.cats.map((c, i) => ({ c, v: Math.abs(cats[i]) }))
      .sort((a, b) => b.v - a.v);
    $('#catBars').innerHTML = rows.map(r => {
      const pct = r.v / total * 100;
      return `<div class="cb">
        <span class="n">${r.c}</span>
        <span class="bar"><span style="width:${pct.toFixed(1)}%"></span></span>
        <span class="v">${fmt0(r.v)}<small>${pct.toFixed(0)}%</small></span>
      </div>`;
    }).join('');
  }
  $('#monthTag').textContent = st.month;

  /* 图 1：资产状况 */
  C1.setData({
    labels: st.series.dates.map(mdOf),
    series: [
      { name: '现金', color: '#0e7490', data: st.series.cash, fill: true },
      { name: '总资产', color: '#1d4ed8', data: st.series.total },
      { name: '基金', color: '#a16207', data: st.series.fund, dash: [4, 3], width: 1.4 }
    ],
    money: true
  });

  /* 图 2：累计收支 */
  C2.setData({
    labels: st.series.dates.map(mdOf),
    series: [
      { name: '累计收入', color: '#059669', data: st.series.cum_in, fill: true },
      { name: '累计支出', color: '#dc2626', data: st.series.cum_exp }
    ],
    money: true,
    zeroBase: true
  });

  /* 图 3：每日支出（500 封顶，300 是虚线参考） */
  const tail = 30;
  const dLabels = st.series.dates.slice(-tail).map(mdOf);
  const dVals = st.series.daily.slice(-tail);
  C3.setData({
    labels: dLabels,
    series: [{
      name: '支出', color: '#0f766e', data: dVals,
      colorFn: (v) => v > 300 ? '#b91c1c' : (v > 150 ? '#d97706' : '#0f766e')
    }],
    zeroBase: true,
    cap: 500,
    mark: 300
  });

  /* 最近记录 */
  renderRecords(st.detail);

  /* 日期提示 */
  const lastD = st.last_detail_date;
  if (lastD) {
    const gap = daysBetween(lastD, todayISO());
    $('#lastHint').textContent = gap <= 0 ? '今天已记过' : `上次记账 ${mdOf(lastD)}（${gap} 天前）`;
    $('#chipLast').dataset.date = lastD;
  } else {
    $('#lastHint').textContent = '';
  }

  $('#metaLine').textContent = `${st.xlsx} · 共 ${st.days} 天 · 明细 ${st.detail.length} 笔`;
  if (st.lan) {
    $('#lanList').innerHTML = st.lan.map(u => `<code>${u}</code>`).join('');
  }

  /* 账本一变，预算那边的现金和本月已花都会变 */
  if (BG.d && !$('#viewBudget').hidden) loadBudget().catch(() => {});
}

function renderRecords(detail) {
  const box = $('#recList');
  const limit = S.showAll ? detail.length : (window.innerWidth < 760 ? 10 : 18);
  const list = detail.slice(-limit).reverse();
  const failure = [];

  box.innerHTML = list.map(x => {
    const cls = x.amount < 0 ? '' : 'style="color:#059669"';
    return `<div class="rec" data-row="${x.row}" data-date="${x.date}" data-amt="${x.amount}">
      <span class="rd">${mdOf(x.date)}</span>
      <span class="rt">${esc(x.text) || '<span style="color:#c9cfd6">—</span>'}<em>${x.cat}</em></span>
      <span class="ra" ${cls}>${money(x.amount)}</span>
      <span class="racts">
        <button class="ed" title="修改">✎</button>
        <button class="del" title="删除">🗑</button>
      </span>
    </div>`;
  }).join('');

  $$('.rec', box).forEach(row => {
    const r = parseInt(row.dataset.row, 10);
    row.querySelector('.ed').onclick = () => openEdit(r, row);
    row.querySelector('.del').onclick = () => delRecord(r);
  });
  void failure;
}

function findRec(row) {
  return S.st.detail.find(x => x.row === row);
}

function openEdit(row, rowEl) {
  if (S.editingRow) return;
  const rec = findRec(row);
  if (!rec) return;
  S.editingRow = row;

  const form = document.createElement('div');
  form.className = 'rec-edit';
  form.innerHTML = `
    <input type="date" class="e-date" value="${rec.date}">
    <input type="text" class="e-amt" inputmode="decimal" value="${Math.abs(rec.amount)}">
    <input type="text" class="e-text full" placeholder="备注" value="${esc(rec.text)}">
    <select class="e-cat full">
      ${CATS.map(c => `<option ${c === rec.cat ? 'selected' : ''}>${c}</option>`).join('')}
    </select>
    <div class="acts">
      <button class="ok">保存</button>
      <button class="no">取消</button>
    </div>`;
  rowEl.after(form);

  const close = () => { form.remove(); S.editingRow = null; };
  form.querySelector('.no').onclick = close;
  form.querySelector('.ok').onclick = async () => {
    const v = parseFloat(form.querySelector('.e-amt').value);
    if (!isFinite(v) || v === 0) { toast('金额不对', true); return; }
    const cat = form.querySelector('.e-cat').value;
    const signed = cat === '收入' ? Math.abs(v) : -Math.abs(v);
    const ops = [{
      type: 'edit', row,
      date: form.querySelector('.e-date').value,
      text: form.querySelector('.e-text').value.trim(),
      amount: signed, cat,
      expect: expectOf(rec)
    }];
    try {
      const res = await api('/api/save', { ops });
      close();
      applyState(res.state);
      toast('已修改');
    } catch (e) {
      toast(e.message, true);
      if (e.code === 'stale') { close(); load().catch(() => {}); }
    }
  };
  form.querySelector('.e-amt').focus();
}

function expectOf(rec) {
  return { date: rec.date, amount: rec.amount, text: rec.text };
}

async function delRecord(row) {
  const rec = findRec(row);
  if (!rec) return;
  if (!confirm(`删除这一笔？\n${rec.date}  ${rec.text || '无备注'}  ${money(rec.amount)}  ${rec.cat}`)) return;
  try {
    const res = await api('/api/save', { ops: [{ type: 'del', row, expect: expectOf(rec) }] });
    applyState(res.state);
    toast('已删除');
  } catch (e) {
    toast(e.message, true);
    if (e.code === 'stale') load().catch(() => {});
  }
}

/* ============================================================
   设置抽屉
   ============================================================ */
async function openDrawer() {
  $('#drawer').hidden = false;
  const fv = (S.st && S.st.fund != null) ? S.st.fund : null;
  $('#setFundVal').textContent = fv == null ? '—' : fmt2(fv);
  const fd = S.st && S.st.fund_date;
  $('#setFundNote').textContent = fv == null
    ? '还没设过，总资产暂时只算现金。'
    : (fv === 0 ? '现在是 0（已赎回）。' : '写进总览 K 列，只影响总资产，不影响现金。')
      + (fd ? ' 上次改于 ' + fd + '。' : '');
  try {
    const list = await api('/api/backups');
    $('#backupList').innerHTML = list.slice(0, 12).map(b =>
      `<div><span>${b.time}</span><span>${b.size} KB</span></div>`).join('') || '<div class="muted">还没有备份</div>';
  } catch (e) { /* ignore */ }

  try {
    const t = await api('/api/tunnel');
    updateTunnelBtn(t);
  } catch (e) { /* ignore */ }
}

function updateTunnelBtn(t) {
  const b = $('#btnTunnel');
  const msg = $('#tunnelMsg');
  if (t.on && t.ready && t.url) {
    b.textContent = '关闭外网隧道';
    b.classList.add('on');
    msg.innerHTML = `<a href="${t.url}" target="_blank" style="color:#0f766e;word-break:break-all">${t.url}</a><br><span class="muted" style="font-size:11px">手机可直接用这个地址，需输入口令</span>`;
  } else if (t.on) {
    b.textContent = '关闭外网隧道';
    b.classList.add('on');
    msg.textContent = '正在注册域名…';
  } else {
    b.textContent = '开启外网隧道';
    b.classList.remove('on');
    msg.textContent = t.error || (t.installed === false ? '未安装 cloudflared' : '');
  }
}

function openFundSheet() {
  $('#fundSheet').hidden = false;
  const v = (S.st && S.st.fund != null) ? S.st.fund : '';
  $('#fsValue').value = (v === '' || v === null) ? '' : String(v);
  const d = S.st && S.st.fund_date;
  $('#fsNote').textContent = d
    ? `上次手动改于 ${d}。赎回就填 0，不要留空。`
    : '还没手动填过，现在取的是账本 K 列。赎回就填 0。';
  setTimeout(() => {
    const el = $('#fsValue');
    el.focus();
    el.select();
  }, 60);
}

function closeFundSheet() {
  $('#fundSheet').hidden = true;
}

async function submitFund() {
  const raw = $('#fsValue').value.trim();
  if (raw === '') { toast('填个数字，赎回就填 0', true); return; }
  const v = parseFloat(raw);
  if (!isFinite(v) || v < 0) { toast('填 0 或正数', true); return; }
  try {
    const res = await api('/api/fund', { date: todayISO(), value: v });
    applyState(res.state);
    closeFundSheet();
    toast(v === 0 ? '已记成 0（赎回/清空）' : '基金市值已更新');
  } catch (e) { toast(e.message, true); }
}

async function toggleTunnel() {
  const st = await api('/api/tunnel');
  const want = !st.on;
  $('#tunnelMsg').textContent = want ? '正在建立隧道…' : '';
  try {
    const r = await api('/api/tunnel', { on: want });
    updateTunnelBtn(r);
    if (want && r.url) toast('隧道已开启');
    if (want && !r.url) toast(r.error || '隧道开启失败', true);
  } catch (e) { toast(e.message, true); }
}

/* ============================================================
   加载与绑定
   ============================================================ */
async function load() {
  const st = await api('/api/state?f=1');
  applyState(st);
}

function bind() {
  $('#loginBtn').onclick = doLogin;
  $('#pin').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });

  $$('.tab').forEach(b => { b.onclick = () => switchView(b.dataset.view); });
  bindBudget();

  $('#btnAdd').onclick = addToQueue;
  $('#fAmt').addEventListener('input', updateSign);
  $('#fAmt').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); addToQueue(); }
  });
  $('#fNote').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); addToQueue(); }
  });

  $$('.chip[data-day]').forEach(b => {
    b.onclick = () => {
      const d = new Date();
      d.setDate(d.getDate() - parseInt(b.dataset.day, 10));
      $('#fDate').value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      markChips();
    };
  });
  $('#chipLast').onclick = () => {
    const d = $('#chipLast').dataset.date;
    if (d) { $('#fDate').value = d; markChips(); }
  };

  $('#btnClearQ').onclick = () => {
    if (!S.queue.length) return;
    if (!confirm('清空待保存的 ' + S.queue.length + ' 笔？')) return;
    S.queue = [];
    persistQueue();
    renderQueue();
  };
  $('#btnSave').onclick = saveQueue;

  $('#btnMore').onclick = () => {
    S.showAll = !S.showAll;
    $('#btnMore').textContent = S.showAll ? '只看最近' : '显示全部';
    if (S.st) renderRecords(S.st.detail);
  };

  $('#btnCfg').onclick = openDrawer;
  $('#btnCloseCfg').onclick = () => { $('#drawer').hidden = true; };
  $('#drawer').addEventListener('click', e => {
    if (e.target.id === 'drawer') $('#drawer').hidden = true;
  });
  $('#btnFundOpen').onclick = openFundSheet;
  $('#fsOk').onclick = submitFund;
  $('#fsClose').onclick = closeFundSheet;
  $('#kpiTotalCard').onclick = openFundSheet;
  $('#fsValue').addEventListener('keydown', e => { if (e.key === 'Enter') submitFund(); });
  $('#fsZero').onclick = () => { $('#fsValue').value = '0'; $('#fsValue').focus(); };
  $('#fsSame').onclick = () => {
    const arr = (S.st && S.st.series && S.st.series.fund) || [];
    let v = '';
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i]) { v = String(Math.round(arr[i] * 100) / 100); break; }
    }
    $('#fsValue').value = v;
    $('#fsValue').focus();
  };
  $('#fundSheet').addEventListener('click', e => {
    if (e.target.id === 'fundSheet') closeFundSheet();
  });
  $('#btnTunnel').onclick = toggleTunnel;

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      $('#drawer').hidden = true;
      $('#fundSheet').hidden = true;
      if (S.editingRow) { const f = $('.rec-edit'); if (f) { f.remove(); S.editingRow = null; } }
    }
  });
}

function markChips() {
  const cur = $('#fDate').value;
  const t = todayISO();
  const y = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  $$('.chip[data-day]').forEach(b => {
    const v = b.dataset.day === '0' ? t : y;
    b.classList.toggle('on', cur === v);
  });
  const lastD = $('#chipLast').dataset.date;
  $('#chipLast').classList.toggle('on', !!lastD && cur === lastD);
}

/* ============================================================
   预算（小钱包）
   ============================================================ */
const BG = { d: null, edit: null, kind: 'event' };

const y0 = v => (v === null || v === undefined || isNaN(v)) ? '—' : '¥' + FMT0.format(Math.round(v));

async function loadBudget() {
  const d = await api('/api/budget');
  BG.d = d;
  renderBudget();
}

function renderBudget() {
  const d = BG.d;
  if (!d) return;
  const s = d.summary;
  const pools = d.pools || [];
  const fixed = pools.filter(p => p.kind !== 'event');
  const evs = pools.filter(p => p.kind === 'event');
  const base = fixed.find(p => p.kind === 'base');
  const rent = fixed.find(p => p.kind === 'rent');

  $('#bgMonth').textContent = d.month;
  $('#bgAvail').textContent = y0(s.avail);
  $('#bgAvailSub').textContent = '现金 ＋ 还会到账';
  $('#bgLock').textContent = y0(s.committed);
  $('#bgLeft').textContent = y0(s.left);
  $('#bgLeft').className = s.left < 0 ? 'neg' : (s.left > 0 ? 'pos' : '');
  $('#bgLeftSub').textContent = s.left < 0 ? '超了 ' + fmt0(-s.left) : '还能往钱包里放';

  /* 分段条 */
  const segs = [];
  if (base) segs.push({ v: base.remain, c: '#0f766e', t: '吃饭' });
  if (rent) segs.push({ v: rent.remain, c: '#1d4ed8', t: '房租' });
  segs.push({ v: s.events_funded, c: '#c2410c', t: '活动' });
  if (s.left > 0) segs.push({ v: s.left, c: '#dfe3e8', t: '未分配' });
  const tot = Math.max(s.avail, segs.reduce((a, b) => a + b.v, 0), 1);
  let html = segs.filter(x => x.v > 0).map(x =>
    `<i style="width:${(x.v / tot * 100).toFixed(2)}%;background:${x.c}" title="${x.t} ${fmt0(x.v)}"></i>`).join('');
  if (s.left < 0) {
    html += `<i class="over" style="width:${Math.min(100, -s.left / tot * 100).toFixed(2)}%" title="超出可用"></i>`;
  }
  $('#bgStack').innerHTML = html;

  /* 还会到账 */
  const inc = s.incoming || { value: 0, items: [], manual: null };
  const detail = (inc.items || []).map(i =>
    `${i.once ? mdOf(i.date) : i.day + ' 号'} ${esc(i.name)} ${fmt0(i.amount)}`).join('、');
  $('#bgInc').innerHTML =
    `现金 ${fmt0(s.cash)} <span style="color:#c9cfd6">＋</span> 还会到账 <b>${fmt0(inc.value)}</b>` +
    (detail ? `<span>（${detail}）</span>` : '') +
    (inc.manual !== null ? '<span>· 手填</span>' : '') +
    ' <button id="bgIncEdit">改</button>';

  /* 固定支出 */
  $('#bgFixed').innerHTML = fixed.map(p => envHTML(p, 0)).join('') ||
    '<div class="env-empty">还没设固定支出</div>';

  /* 活动钱包 */
  $('#bgEvents').innerHTML = evs.map((p, i) => envHTML(p, i + 1)).join('') ||
    `<div class="env-empty">还没有活动钱包。<br>出去玩、看演出、买车票，先在这儿占个坑，<br>钱就不会被日常悄悄吃掉。</div>`;

  /* 存储分布 */
  const by = {};
  evs.forEach(p => { by[p.store] = (by[p.store] || 0) + p.funded; });
  const rows = (d.stores || []).map(k => ({ k, v: by[k] || 0 })).filter(x => x.v > 0);
  const maxv = Math.max(...rows.map(x => x.v), 1);
  $('#bgStores').innerHTML = rows.length
    ? rows.map(x => `<div class="store"><span class="n">${x.k}</span>
        <span class="bar"><span style="width:${(x.v / maxv * 100).toFixed(0)}%"></span></span>
        <span class="v">${fmt0(x.v)}</span></div>`).join('')
    : '<div class="env-empty" style="padding:8px 0">还没有预留的钱。<br>存进活动钱包后，这里会告诉你该放在哪个 App。</div>';

  /* 已完成 */
  const done = d.archived || [];
  $('#cardDone').hidden = !done.length;
  $('#bgDoneN').textContent = done.length ? done.length + ' 个' : '';
  $('#bgDone').innerHTML = done.map(p =>
    `<button data-restore="${p.id}" title="点一下恢复">${esc(p.name)} · ${fmt0(p.amount)}</button>`).join('');
  $$('#bgDone button').forEach(b => {
    b.onclick = () => budgetOp({ action: 'restore', id: b.dataset.restore });
  });
}

function envHTML(p, no) {
  const isEvent = p.kind === 'event';
  /* 固定支出看「还剩多少」（进度条越满越安全），活动看「存了多少」 */
  const pct = isEvent
    ? Math.max(0, Math.min(100, p.progress || 0))
    : Math.max(0, Math.min(100, 100 - (p.progress || 0)));
  const cls = p.over ? 'bad'
    : (isEvent
      ? ((p.days_left !== null && p.days_left !== undefined && p.days_left <= 3 && p.funded < p.amount) ? 'warn' : '')
      : (pct <= 20 ? 'warn' : ''));
  const tag = p.kind === 'base' ? '<span class="env-tag lock">最优先</span>'
    : p.kind === 'rent' ? '<span class="env-tag lock">手动扣</span>'
      : (p.approx ? '<span class="env-tag">大概</span>' : '<span class="env-tag">精确</span>');

  let val, meta;
  if (isEvent) {
    val = `${y0(p.funded)}<s>/ ${fmt0(p.amount)}</s>`;
    const bits = [];
    if (p.date) bits.push(mdOf(p.date));
    if (p.days_left !== null && p.days_left !== undefined) {
      bits.push(p.days_left > 0 ? `还有 ${p.days_left} 天`
        : (p.days_left === 0 ? '就是今天' : `已过 ${-p.days_left} 天`));
    }
    bits.push(`<span class="sep">·</span>${p.store}`);
    if (p.suggest > 0) bits.push(`<span class="hint-add">可再放 ${fmt0(p.suggest)}</span>`);
    if (p.spent > 0) bits.push(`<span class="sep">·</span>当天花了 ${fmt0(p.spent)}`);
    meta = bits.join(' ');
  } else if (p.kind === 'rent') {
    val = `${y0(p.remain)}<s>/ ${fmt0(p.amount)}</s>`;
    const bits = [];
    if ((p.paid || 0) > 0) {
      const rec = p.paid_items || [];
      const last = rec[rec.length - 1];
      bits.push(`本月已扣 <b style="color:#0f766e">${fmt0(p.paid)}</b>` +
        (last && last.date ? `（${mdOf(last.date)}）` : ''));
    } else {
      bits.push('本月<b style="color:#b45309">还没扣</b>');
    }
    if (p.day) {
      const left = nextDayOf(p.day);
      bits.push(`${p.day} 号交租` + (left === 0 ? '（今天）' : (left > 0 ? `（${left} 天后）` : '')));
    }
    bits.push(p.store);
    meta = bits.join(' <span class="sep">·</span> ') +
      (p.over ? ' <span class="sep">·</span><b style="color:#dc2626">已超预算</b>' : '');
  } else {
    val = `${y0(p.remain)}<s>/ ${fmt0(p.amount)}</s>`;
    const bits = [`已花 ${fmt0(p.spent)}`, `${p.store}`];
    if (p.kind === 'rent' && p.day) {
      const left = nextDayOf(p.day);
      bits.push(`每月 ${p.day} 号扣${left === 0 ? '（今天）' : `（${left} 天后）`}`);
    }
    meta = bits.join(` <span class="sep">·</span> `) +
      (p.over ? ' <span class="sep">·</span><b style="color:#dc2626">已超预算</b>' : '');
  }

  const ops = isEvent
    ? `<button class="pri" data-act="fund">存钱</button>
       <button data-act="edit">编辑</button>
       <button class="ghost" data-act="done">完成</button>`
    : (p.kind === 'rent'
      ? `<button class="pri" data-act="rentpay">${(p.paid || 0) > 0 ? '再记一笔' : '记扣款'}</button>` +
        ((p.paid || 0) > 0 ? '<button class="ghost" data-act="rentundo">撤销</button>' : '') +
        `<button data-act="edit">改预算</button>`
      : `<button class="pri" data-act="edit">改预算</button>`);

  return `<div class="env ${isEvent ? '' : 'fixed'}" data-id="${p.id}">
    <div class="env-hd">
      <span class="env-no">${isEvent ? no : (p.kind === 'base' ? '基' : '租')}</span>
      <span class="env-nm">${esc(p.name)}</span>
      ${tag}
      <span class="env-val">${val}</span>
    </div>
    <div class="env-bar"><span class="${cls}" style="width:${pct}%"></span></div>
    <div class="env-meta">${meta}</div>
    <div class="env-ops">${ops}</div>
    ${isEvent ? `<div class="env-fund" hidden>
      <input inputmode="decimal" placeholder="放多少进去">
      <button class="ok" data-act="fund-ok">存入</button>
      <button data-act="fund-all">存满</button>
      <button data-act="fund-no">×</button>
    </div>` : ''}
  </div>`;
}

async function budgetOp(body) {
  try {
    const r = await api('/api/budget', body);
    BG.d = r.budget;
    renderBudget();
    if (!$('#incomeSheet').hidden) renderIncomeSheet();
    if (r.budget.msg) toast(r.budget.msg);
    return true;
  } catch (e) {
    toast(e.message || '操作失败', true);
    return false;
  }
}

/* ---------------- 导出给 AI ----------------
   服务端同时写一份 ledger/预算快照.md，这里再触发一次下载，
   手机端也能直接拿到文件丢给 AI。 */
async function exportBudget() {
  const btn = $('#bgExport');
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = '导出中';
  try {
    const r = await api('/api/budget/export');
    const blob = new Blob([r.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '预算快照_' + ((BG.d && BG.d.today) || todayISO()) + '.md';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    console.log('预算快照已写入：', r.path);
    toast('已导出，本地也有份：ledger/预算快照.md');
  } catch (e) {
    toast(e.message || '导出失败', true);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

/* ---------------- 收入计划 ---------------- */
function openIncomeSheet() {
  $('#incomeSheet').hidden = false;
  renderIncomeSheet();
}

function renderIncomeSheet() {
  const inc = (BG.d && BG.d.summary.incoming) || { all: [], manual: null };
  const rows = inc.all || [];
  $('#isList').innerHTML = rows.length ? rows.map(it => `
    <div class="inc-row${it.done ? ' done' : ''}">
      <span class="nm">${esc(it.name)}</span>
      <span class="dt">${it.once ? mdOf(it.date) : '每月 ' + it.day + ' 号'}</span>
      <span class="am">${fmt0(it.amount)}</span>
      <span class="st">${it.done ? '已到' : '未到'}</span>
      <button class="x" data-inc-del="${it.id}">×</button>
    </div>`).join('') : '<div class="env-empty" style="padding:6px 0 10px">还没有收入项</div>';

  $$('#isList [data-inc-del]').forEach(b => {
    b.onclick = () => budgetOp({ action: 'income-del', id: b.dataset.incDel });
  });
  $('#isManual').value = (inc.manual === null || inc.manual === undefined) ? '' : inc.manual;
}

function nextPri() {
  const evs = (BG.d && BG.d.pools || []).filter(p => p.kind === 'event');
  return (evs.reduce((a, b) => Math.max(a, b.priority || 0), 0) || 0) + 1;
}

/* 离下一个「几号」还有几天（今天算 0） */
function nextDayOf(day) {
  const t = new Date();
  const base = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  let d = new Date(base.getFullYear(), base.getMonth(), day);
  if (d < base) d = new Date(base.getFullYear(), base.getMonth() + 1, day);
  return Math.round((d - base) / 86400000);
}

function openSheet(p, kind) {
  BG.edit = p || null;
  BG.kind = p ? p.kind : (kind || 'event');
  const k = BG.kind;
  const isNew = !p;

  $('#psTitle').textContent = isNew ? '新活动钱包'
    : (k === 'event' ? '编辑活动' : (k === 'base' ? '吃饭和生活' : '房租'));
  $('#psName').value = p ? p.name : '';
  $('#psAmount').value = p ? p.amount : '';
  $('#psPri').value = p ? p.priority : nextPri();
  $('#psDate').value = (p && p.date) ? p.date : todayISO();
  $('#psApprox').checked = !!(p && p.approx);
  $('#psDay').value = p ? (p.day || 20) : 20;
  $('#psNote').value = p ? (p.note || '') : '';
  $('#psStore').innerHTML = (BG.d.stores || [])
    .map(s => `<option ${p && s === p.store ? 'selected' : ''}>${s}</option>`).join('');

  $('#psDateRow').hidden = k !== 'event';
  $('#psDateRow').style.display = k !== 'event' ? 'none' : 'grid';
  $('#psPriBox').hidden = k !== 'event';
  $('#psDayRow').hidden = k !== 'rent';
  $('#psDel').hidden = isNew || k !== 'event';

  const ref = (BG.d && BG.d.ref) || {};
  const box = $('#psRef');
  if (k === 'base' && ref.days) {
    box.hidden = false;
    box.innerHTML = `账本近 ${ref.days} 天日均 ${fmt2(ref.daily)} 元，一个月约 ` +
      `<a href="#" id="psRefUse" style="color:#0f766e">${fmt0(ref.month)}</a>` +
      `（只算吃喝/交通/创作，房租单列）`;
  } else if (k === 'rent') {
    box.hidden = false;
    box.textContent = '房租记在账本「房租水电」里，这里只要填每月多少、几号扣。';
  } else {
    box.hidden = true;
  }

  $('#poolSheet').hidden = false;
  setTimeout(() => $('#psName').focus(), 80);
}

async function submitSheet() {
  const k = BG.kind, isNew = !BG.edit;
  const amount = parseFloat($('#psAmount').value);
  if (!isFinite(amount) || amount <= 0) return toast('金额要大于 0', true);

  const body = {
    action: isNew ? 'add' : 'edit', kind: k, amount,
    name: $('#psName').value.trim() || (k === 'event' ? '活动' : ''),
    store: $('#psStore').value, note: $('#psNote').value.trim()
  };
  if (BG.edit) body.id = BG.edit.id;
  if (k === 'event') {
    body.date = $('#psDate').value || todayISO();
    body.approx = $('#psApprox').checked;
    body.priority = parseInt($('#psPri').value, 10) || 0;
  }
  if (k === 'rent') body.day = parseInt($('#psDay').value, 10) || 20;

  try {
    const r = await api('/api/budget', body);
    BG.d = r.budget;
    renderBudget();
    $('#poolSheet').hidden = true;
    toast(r.budget.msg || '已保存');
  } catch (e) {
    toast(e.message, true);
  }
}

function bindBudget() {
  $('#bgAdd').onclick = () => openSheet(null, 'event');
  $('#bgAuto').onclick = () => {
    if (BG.d && BG.d.summary.left <= 0) return toast('现在没有可分配的钱');
    budgetOp({ action: 'auto' });
  };
  $('#bgExport').onclick = exportBudget;

  ['#bgFixed', '#bgEvents'].forEach(sel => {
    $(sel).addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const env = btn.closest('.env');
      if (!env) return;
      const id = env.dataset.id;
      const p = (BG.d && BG.d.pools || []).find(x => x.id === id);
      if (!p) return;
      const act = btn.dataset.act;

      if (act === 'edit') return openSheet(p);
      if (act === 'rentpay') {
        const d = todayISO();
        return budgetOp({ action: 'rent-pay', date: d, amount: p.amount });
      }
      if (act === 'rentundo') {
        if (!confirm('撤销本月最近一笔房租扣款？')) return;
        return budgetOp({ action: 'rent-undo' });
      }
      if (act === 'done') {
        if (confirm(`「${p.name}」结束了吗？归档后不再占预算，随时能恢复。`)) {
          budgetOp({ action: 'archive', id });
        }
        return;
      }
      if (act === 'fund') {
        const f = env.querySelector('.env-fund');
        f.hidden = !f.hidden;
        if (!f.hidden) {
          const inp = f.querySelector('input');
          inp.value = p.remain > 0 ? p.remain : '';
          inp.focus();
          inp.select();
        }
        return;
      }
      if (act === 'fund-no') { env.querySelector('.env-fund').hidden = true; return; }
      if (act === 'fund-all') return budgetOp({ action: 'fund', id, set: p.amount });
      if (act === 'fund-ok') {
        const inp = env.querySelector('.env-fund input');
        const v = parseFloat(inp.value);
        if (!isFinite(v) || v === 0) return toast('填个金额', true);
        return budgetOp({ action: 'fund', id, delta: v });
      }
    });
  });

  $('#bgInc').addEventListener('click', e => {
    if (e.target.id === 'bgIncEdit') openIncomeSheet();
  });

  $('#isClose').onclick = () => { $('#incomeSheet').hidden = true; };
  $('#incomeSheet').addEventListener('click', e => {
    if (e.target.id === 'incomeSheet') $('#incomeSheet').hidden = true;
  });
  $('#isAdd').onclick = () => {
    const name = $('#isName').value.trim();
    const amt = parseFloat($('#isAmount').value);
    if (!name) return toast('写个名称', true);
    if (!isFinite(amt) || amt <= 0) return toast('填个金额', true);
    budgetOp({
      action: 'income-add', name, amount: amt,
      day: parseInt($('#isDay').value, 10) || 1,
      date: $('#isDate').value || ''
    }).then(ok => {
      if (!ok) return;
      $('#isName').value = ''; $('#isAmount').value = '';
      $('#isDay').value = ''; $('#isDate').value = '';
    });
  };
  $('#isManualOk').onclick = () => {
    const raw = $('#isManual').value.trim();
    budgetOp({ action: 'income', value: raw === '' ? null : (parseFloat(raw) || 0) });
  };

  $('#psRef').addEventListener('click', e => {
    if (e.target.id !== 'psRefUse') return;
    e.preventDefault();
    $('#psAmount').value = BG.d.ref.month;
  });
  $('#psOk').onclick = submitSheet;
  $('#psClose').onclick = () => { $('#poolSheet').hidden = true; };
  $('#poolSheet').addEventListener('click', e => {
    if (e.target.id === 'poolSheet') $('#poolSheet').hidden = true;
  });
  $('#psDel').onclick = async () => {
    if (!BG.edit) return;
    if (!confirm(`删除「${BG.edit.name}」？`)) return;
    try {
      const r = await api('/api/budget', { action: 'del', id: BG.edit.id });
      BG.d = r.budget;
      renderBudget();
      $('#poolSheet').hidden = true;
      toast('已删除');
    } catch (e) { toast(e.message, true); }
  };
  $('#psAmount').addEventListener('keydown', e => { if (e.key === 'Enter') submitSheet(); });
  $('#psName').addEventListener('keydown', e => { if (e.key === 'Enter') submitSheet(); });
}

function switchView(v) {
  const isBudget = v === 'budget';
  $('#viewLedger').hidden = isBudget;
  $('#viewBudget').hidden = !isBudget;
  $$('.tab').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  localStorage.setItem('ledger.view', v);
  if (isBudget) {
    loadBudget().catch(e => toast(e.message, true));
  } else if (S.st) {
    C1.draw(); C2.draw(); C3.draw();
  }
}

/* ============================================================
   启动
   ============================================================ */
(async function boot() {
  buildCats();
  bind();
  initCharts();
  renderQueue();
  $('#fDate').value = todayISO();
  markChips();

  try {
    await api('/api/state');
    $('#login').hidden = true;
    $('#app').hidden = false;
    await load();
    switchView(localStorage.getItem('ledger.view') === 'budget' ? 'budget' : 'ledger');
    if ($('#viewLedger').hidden === false) focusAmount();
  } catch (e) {
    showLogin();
  }
})();
