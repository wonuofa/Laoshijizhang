/* ============================================================
   setup.js — 初始化设置
   起点 → 每月进账 → 每月固定 → 完成，四步。
   只在没做过的时候自动弹一次；跳过也算做过，设置里随时能重来。
   ============================================================ */
const Setup = (() => {
  const $ = UI.$;
  const KONB = 'onboarded';
  const N = 5;

  let st = null;
  let onImport = null;

  function num(v) {
    const n = Number(String(v == null ? '' : v).replace(/[^\d.\-]/g, ''));
    return isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }
  function hasData() { return liveRecords().length > 0; }
  function blank() {
    return {
      step: 0,
      date: todayISO(),
      cash: '',
      fund: '',
      inc: [{ name: '生活费', amount: '', day: '1' },
            { name: '工资', amount: '', day: '20' }],
      fix: [{ name: '房租', amount: '', day: '21' }]
    };
  }

  /* ---------- 三个「填一行」的小表单 ---------- */
  function rows(kind, hint) {
    const arr = st[kind];
    if (!arr.length) return `<div class="empty" style="padding:16px 0">${hint}</div>`;
    return arr.map((r, i) => `
      <div class="su-row">
        <div class="su-row-top">
          <input class="su-name" data-kind="${kind}" data-i="${i}" data-k="name"
                 value="${UI.esc(r.name)}" placeholder="叫什么">
          <button class="su-del" data-kind="${kind}" data-del="${i}" aria-label="删掉">×</button>
        </div>
        <div class="su-two">
          <label class="su-mini"><span>金额</span>
            <input data-kind="${kind}" data-i="${i}" data-k="amount"
                   inputmode="decimal" value="${UI.esc(r.amount)}" placeholder="0"></label>
          <label class="su-mini"><span>每月</span>
            <input data-kind="${kind}" data-i="${i}" data-k="day"
                   inputmode="numeric" value="${UI.esc(r.day)}" placeholder="1"></label>
        </div>
      </div>`).join('');
  }

  /* ---------- 四步正文 ---------- */
  function bodyStart() {
    if (hasData()) {
      const op = S.opening || {};
      return `
        <div class="su-title">这台设备已经有账了</div>
        <p class="su-p">起点是 <b>${op.date || '—'}</b>，那天现金 <b>${money(op.cash || 0)}</b>、
          基金 <b>${money(op.fund || 0)}</b>。现在显示 <b>${money(cashNow())}</b>，
          就是从这个数一笔一笔加减出来的。</p>
        <div class="su-note">已经有 ${liveRecords().length} 条记录，起点不用动。
          接下来只把每个月固定进出的几笔设一下。</div>
        <p class="su-hint">下面两屏只问两件事：每个月会进来什么、每个月固定要掏什么。
          填完预算页就能算出这个月还剩多少能花。</p>
        <p class="su-hint">起点想改的话，设置 →「起点」。改完整条现金曲线会跟着平移。</p>`;
    }
    return `
      <div class="su-title">先定个起点</div>
      <p class="su-p">手里的钱不是从零开始的。先告诉我今天账上有多少，
        之后每一笔都在这上面加减。</p>
      <div class="field"><label>日期</label>
        <input data-k="date" type="date" value="${st.date}"></div>
      <div class="two">
        <div class="field"><label>现金 / 余额</label>
          <input data-k="cash" inputmode="decimal" value="${UI.esc(st.cash)}" placeholder="0"></div>
        <div class="field"><label>基金、理财</label>
          <input data-k="fund" inputmode="decimal" value="${UI.esc(st.fund)}" placeholder="0"></div>
      </div>
      <p class="su-hint">没有理财就留空。填错了整条曲线会整体偏移，设置里能改。</p>
      <button class="su-link" id="suImport">我是换手机，先导入备份 ›</button>`;
  }

  function bodyIncome() {
    return `
      <div class="su-title">每个月会进来什么</div>
      <p class="su-p">生活费、工资、补助——按月到的就填在这。不知道具体数额就先留空，
        以后在预算页补也一样。</p>
      ${rows('inc', '还没加。不设也能记。')}
      <button class="btn ghost" data-add="inc">＋ 再加一条</button>
      <p class="su-hint">它会看账本里备注有没有这几个字。叫「生活费」，备注写了「生活费」
        的那笔收入就会自己认上；认不出就手动点确认。</p>`;
  }

  function bodyFixed() {
    return `
      <div class="su-title">每个月固定要掏的</div>
      <p class="su-p">房租、话费这种，一个月一次跑不掉。填了它，预算里会先替你留出来，
        不会误以为那笔钱能花。</p>
      ${rows('fix', '还没加。不设也能记。')}
      <button class="btn ghost" data-add="fix">＋ 再加一条</button>
      <p class="su-hint">这里只认你按「记一次扣款」，不会自己去账本里抓。
        想让它自动跟着某个分类走，去预算页点「改」。</p>`;
  }

  /* 配置完了不等于会用了 —— 这一屏专门讲「每天怎么记」 */
  function bodyHowto() {
    return `
      <div class="su-title">怎么记账</div>
      <p class="su-p">上面那些是「一个月一次」的事。日常只有三个动作：</p>

      <div class="su-flow">
        <div class="su-f"><b>① 输金额</b><span>键盘直接打字，小数点不用管</span></div>
        <div class="su-f"><b>② 选分类</b><span>吃喝 / 玩乐 / 交通……花在哪就点哪</span></div>
        <div class="su-f"><b>③ 记一笔</b><span>完事。余额当天就变了</span></div>
      </div>

      <p class="su-p" style="margin-top:14px">还有三个容易忽略的：</p>
      <div class="su-flow">
        <div class="su-f"><b>付款方式</b><span>银行卡 / 微信 / 支付宝 / 花呗。选花呗会让你定几号还，这笔不扣现金、只记欠款</span></div>
        <div class="su-f"><b>算到哪个活动</b><span>比如这笔是滑雪花的钱，归属过去，活动钱包会自己算剩多少</span></div>
        <div class="su-f"><b>待确认</b><span>银行短信、微信支付宝的支付通知会自动出现在顶部，改个备注选个分类就行</span></div>
      </div>

      <div class="su-note">不想手动记？设置 →「自动记账」，读通知栏，花完钱自己就冒出来了。</div>`;
  }

  function bodyDone() {
    const incs = st.inc.filter((r) => r.name.trim() && num(r.amount) > 0);
    const fixs = st.fix.filter((r) => r.name.trim() && num(r.amount) > 0);
    const incSum = incs.reduce((s, r) => s + num(r.amount), 0);
    const fixSum = fixs.reduce((s, r) => s + num(r.amount), 0);
    const opLine = hasData()
      ? `沿用原来的起点`
      : `${st.date} · 现金 ${money(num(st.cash))}`;
    return `
      <div class="su-title">可以开始了</div>
      <p class="su-p">下面是你刚设的。以后随时能在预算页改，不用一次想全。</p>
      <div class="su-sum">
        <div><span>起点</span><b>${opLine}</b></div>
        <div><span>每月进账</span><b>${incs.length ? incs.length + ' 项 · ' + money(incSum) : '还没设'}</b></div>
        <div><span>每月固定</span><b>${fixs.length ? fixs.length + ' 项 · ' + money(fixSum) : '还没设'}</b></div>
      </div>
      <p class="su-hint">第一笔随便记，记错了点那一条就能改或删。
        分类不够用的话，记账页的分类后面有个「＋ 分类」。</p>
      ${!hasData() ? `<p class="su-hint">换手机的话，去设置 →「导入同步包」，那个会连起点一起带过来。</p>` : ''}`;
  }

  const BODIES = [bodyStart, bodyIncome, bodyFixed, bodyHowto, bodyDone];

  /* ---------- 渲染 ---------- */
  function render() {
    $('#suStep').textContent = `${st.step + 1} / ${N}`;
    $('#suSkip').hidden = st.step === N - 1;
    $('#suBody').innerHTML = BODIES[st.step]();
    $('#suBody').scrollTop = 0;

    const last = st.step === N - 1;
    $('#suFoot').innerHTML =
      (last ? '<button class="btn" id="suDone">开始记账</button>'
            : '<button class="btn" id="suNext">下一步</button>') +
      (st.step > 0 ? '<button class="btn ghost" id="suPrev">上一步</button>' : '');

    const nx = $('#suNext'), pr = $('#suPrev'), dn = $('#suDone');
    if (nx) nx.onclick = () => { st.step = Math.min(N - 1, st.step + 1); render(); };
    if (pr) pr.onclick = () => { st.step = Math.max(0, st.step - 1); render(); };
    if (dn) dn.onclick = finish;

    const im = $('#suImport');
    if (im) im.onclick = () => { close(); UI.switchView('settings'); if (onImport) setTimeout(onImport, 260); };
  }

  /* ---------- 只绑一次 ---------- */
  function ensureBind() {
    if (ensureBind.on) return;
    ensureBind.on = true;
    const root = $('#setup');

    root.addEventListener('input', (e) => {
      const el = e.target;
      const k = el.dataset.k;
      if (!k) return;
      if (k === 'date') { st.date = el.value; return; }
      if (k === 'cash') { st.cash = el.value; return; }
      if (k === 'fund') { st.fund = el.value; return; }
      const arr = st[el.dataset.kind];
      const i = Number(el.dataset.i);
      if (arr && arr[i]) arr[i][k] = el.value;
    });

    root.addEventListener('click', (e) => {
      const del = e.target.closest('[data-del]');
      if (del) {
        st[del.dataset.kind].splice(Number(del.dataset.del), 1);
        render();
        return;
      }
      const add = e.target.closest('[data-add]');
      if (add) {
        st[add.dataset.add].push({ name: '', amount: '', day: '' });
        render();
      }
    });

    $('#suSkip').onclick = finish;
  }

  /* ---------- 落库 ---------- */
  async function save() {
    if (!hasData()) {
      await setOpening({ date: st.date || todayISO(), cash: num(st.cash), fund: num(st.fund) });
    }
    const b = S.budget;
    let n = 0;
    for (const r of st.inc) {
      const nm = String(r.name || '').trim();
      const amt = num(r.amount);
      if (!nm || amt <= 0) continue;
      b.iseq = (Number(b.iseq) || 1) + 1;
      b.income.push({
        id: 'i' + String(b.iseq).padStart(3, '0'),
        name: nm,
        amount: amt,
        day: Math.min(28, Math.max(1, Number(r.day) || 1)),
        mode: 'auto',
        match: suggestMatch(nm),
        created: Math.floor(Date.now() / 1000)
      });
      n++;
    }
    for (const r of st.fix) {
      const nm = String(r.name || '').trim();
      const amt = num(r.amount);
      if (!nm || amt <= 0) continue;
      b.pools.push({
        id: newFixedId(),
        kind: 'fixed',
        name: nm,
        amount: amt,
        mode: 'manual',
        listen: [],
        day: Math.min(28, Math.max(1, Number(r.day) || 1)),
        archived: false,
        created: Math.floor(Date.now() / 1000)
      });
      n++;
    }
    await saveBudget();
    return n;
  }

  async function finish() {
    let n = 0;
    try {
      n = await save();
    } catch (e) {
      UI.toast('保存失败：' + e.message, true);
      return;
    }
    await DB.kvSet(KONB, nowISO());
    close();
    UI.renderAll();
    UI.toast(n ? '设好了，记第一笔试试' : '好了，随时能在预算页加');
  }

  function close() {
    $('#setup').hidden = true;
    st = null;
    if (S.view === 'ledger') setTimeout(() => { const a = $('#amt'); if (a) a.focus(); }, 60);
  }

  function open(opts) {
    onImport = (opts && opts.onImport) || null;
    st = blank();
    ensureBind();
    $('#setup').hidden = false;
    render();
    return st;
  }

  // 没做过就自动弹（升级上来的也算一次）
  async function maybeOpen(opts) {
    try {
      if (await DB.kvGet(KONB)) return false;
    } catch (e) { return false; }
    open(opts);
    return true;
  }

  return { open, close, maybeOpen };
})();
