/* ============================================================
   ui.js — 渲染
   ============================================================ */
const UI = (() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  // 活动卡片里「明细」的展开状态（按活动 id）。预算页每次重绘会重写 innerHTML，
  // 状态放 DOM 上会丢，所以记在这里。
  const evOpen = new Set();
  function toggleEvList(id) {
    if (evOpen.has(id)) evOpen.delete(id); else evOpen.add(id);
  }
  // 固定支出卡的明细折叠状态（同上：renderBudget 每次重写 DOM）
  const fxOpen = new Set();
  function toggleFxList(id) {
    if (fxOpen.has(id)) fxOpen.delete(id); else fxOpen.add(id);
  }
  // 债务对象卡片的明细折叠状态
  const debtOpen = new Set();
  function toggleDebtList(id) {
    if (debtOpen.has(id)) debtOpen.delete(id); else debtOpen.add(id);
  }

  let toastT = 0;
  function toast(msg, err) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.toggle('err', !!err);
    el.classList.add('on');
    clearTimeout(toastT);
    toastT = setTimeout(() => el.classList.remove('on'), 1900);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function dayLabel(iso) {
    const t = todayISO();
    if (iso === t) return '今天';
    const y = new Date(); y.setDate(y.getDate() - 1);
    if (iso === todayISO(y)) return '昨天';
    const d = new Date(iso + 'T00:00:00');
    const w = '日一二三四五六'[d.getDay()];
    return `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))} 周${w}`;
  }

  function ymLabel(ym) {
    return `${ym.slice(0, 4)} 年 ${Number(ym.slice(5, 7))} 月`;
  }

  /* ---------- 顶部 KPI ---------- */
  function renderKPI() {
    const cash = cashNow();
    const locked = lockedByEvents();
    const free = r2(cash - locked);
    const fund = fundNow();
    const owe = oweLeft();
    const owed = owedLeft();
    // 净资产：现金 + 基金 − 欠别人的 + 别人欠我的
    const total = r2(cash + fund - owe + owed);
    const exp = monthExpense(S.month);
    const inc = monthAgg(S.month)['收入'];

    // 主数字是「能自由花的」；总现金和锁定额放副标题，不让人迷糊
    $('#vCash').textContent = money(free);
    $('#vTotal').textContent = money(total);
    $('#sCash').textContent = locked > 0
      ? `总 ${money(cash)} · 活动锁 ${money(locked)}`
      : `基金 ${money(fund)}`;
    const credit = creditDue();
    const debtBits = [];
    if (credit > 0) debtBits.push(`花呗 ${money(credit)}`);
    if (owe > 0) debtBits.push(`欠 ${money(owe)}`);
    if (owed > 0) debtBits.push(`应收 ${money(owed)}`);
    $('#sTotal').textContent = debtBits.length ? debtBits.join(' · ') : `本月 ${signed(Math.round((inc + exp) * 100) / 100)}`;
    $('#kpiCash').classList.toggle('neg', free < 0);
    $('#kpiTotal').classList.toggle('neg', total < 0);
    $('#mLabel').textContent = ymLabel(S.month);
  }

  /* ---------- 炒股模式（伪） ---------- */
  // 调背景参数时临时开一下外观，好让人看见效果（不改 S.mode）
  let previewBg = false;

  /** 本次启动是否已经自动播过 K 线。
   *  只存在内存里 —— 重开 App 就重置，所以是「每次进入 App 播一次」，
   *  而不是「每次切到图表页播一次」。手动点播放不算自动播，但播过就记下，
   *  免得刚手动看完、切走再切回来又被自动播一遍。 */
  let animAutoPlayed = false;
  function setPreviewBg(on) { previewBg = !!on; applyMode(); }

  /** 切换外观：body 加 class，导航靠 CSS order 换位置 */
  function applyMode() {
    const stock = S.mode === 'stock' || previewBg;
    document.body.classList.toggle('mode-stock', stock);
    applyBg();
  }

  /** 背景图的位置/大小/透明度。用户能自己调的，全部走 inline style */
  function applyBg() {
    const el = $('#appBg');
    if (!el) return;
    const custom = S.bgSrc === 'custom' && S.bgImage;
    if (custom) el.style.backgroundImage = 'url("' + S.bgImage + '")';
    else el.style.backgroundImage = '';                       // 空 = 用 CSS 里的内置图
    el.style.backgroundSize = (Number(S.bgSize) || 72) + 'vw';
    el.style.backgroundPosition = (Number(S.bgX) ?? 100) + '% ' + (Number(S.bgY) ?? 100) + '%';
    el.style.opacity = String(Math.max(0, Math.min(100, Number(S.bgOpacity) ?? 22)) / 100);

    // 只在「行情」页露出来。明细和预算页上面压一张角色图，
    // 读数字会分心 —— 那两页是干活的，不是看的。
    // 调背景参数时（在设置页）临时开，不然调的时候看不见效果。
    const stock = S.mode === 'stock' || previewBg;
    el.style.display = (stock && (S.view === 'charts' || previewBg)) ? 'block' : 'none';
  }

  /**
   * 置顶台：K 线和资产状况放一起，进页面自动播一遍。
   * 只在炒股模式 + 图表页时显示，普通模式完全不占地方。
   */
  function renderStockTop(playNow) {
    const box = $('#stockTop');
    if (!box) return;
    const stock = S.mode === 'stock';
    const onCharts = !$('#view-charts').hidden;
    if (!stock || !onCharts) { box.hidden = true; return; }
    box.hidden = false;

    const candles = monthCandles(S.month);
    const last = candles.filter((c) => c.n > 0).slice(-1)[0] || { c: 0 };
    const v = $('#stVal');
    if (v) {
      const pos = last.c >= 0;
      v.textContent = (pos ? '+' : '') + money(last.c);
      v.className = 'st-val ' + (pos ? 'up' : 'down');
    }
    // 资产状况只取当月，跟 K 线保持同一个范围。
    // 用全量的话，动画一停就会被重画成「到今天为止」，和 K 线对不上。
    const finAll = finSeries();
    const finM = finAll.filter((p) => p.date.slice(0, 7) === S.month);
    const lastM = finM[finM.length - 1] || finAll[finAll.length - 1] || { net: 0 };
    const nEl = $('#stNet');
    if (nEl) {
      nEl.textContent = money(lastM.net);
      nEl.className = 'st-val ' + (lastM.net >= 0 ? 'up' : 'down');
    }

    const ck = $('#cKlineBig');
    const cc = $('#cCashBig');
    if (ck) CH.kline(ck, candles);
    paintTalk($('#stTalk'), candles);
    if (cc && finM.length >= 2) CH.finState(cc, finM);
    else if (cc && finAll.length >= 2) CH.finState(cc, finAll.slice(-2));

    if (playNow && !KLAnim.running()) {
      // 等一帧再播，不然画布还没拿到宽度
      requestAnimationFrame(() => startStockPlay());
    }
  }

  /**
   * 停下正在播的动画，并把按钮还原。
   *
   * KLAnim.stop() 只是取消动画帧，**不会走 play 的结束回调** ——
   * 所以中途被打断时按钮会一直停在「播放中…」，而且 disabled，
   * 再回到行情页就点不动了。停的时候必须一起还原。
   */
  function stopPlay() {
    if (KLAnim.running()) KLAnim.stop();
    const btn = $('#btnStPlay');
    if (btn) { btn.textContent = '▶ 播放'; btn.disabled = false; }
  }

  /** 把 klTalk 返回的三段画成 HTML：形态名 / 数据 / 人话 */
  function paintTalk(el, candles) {
    if (!el) return;
    const t = CH.klTalk(candles, S.month);
    el.innerHTML = t
      ? `<span class="kl-tag">${esc(t.tag)}</span>`
        + `<span class="kl-desc">${esc(t.desc)}</span>`
        + `<span class="kl-line">${esc(t.line)}</span>`
      : '';
  }

  function startStockPlay() {
    animAutoPlayed = true;
    const ck = $('#cKlineBig');
    const cc = $('#cCashBig');
    if (!ck) return;
    const btn = $('#btnStPlay');
    if (btn) { btn.textContent = '播放中…'; btn.disabled = true; }
    // 动画没画完就点评等于剧透，先空着，播完 renderStockTop 会补回来
    const stt0 = $('#stTalk'); if (stt0) stt0.innerHTML = '';
    KLAnim.play([{ canvas: ck, kind: 'kline' }, { canvas: cc, kind: 'cash' }],
      (k, total, candles) => {
        const lastDay = candles.filter((c) => c.n > 0).slice(-1)[0] || { c: 0 };
        const v = $('#stVal');
        if (v) {
          const pos = lastDay.c >= 0;
          v.textContent = (pos ? '+' : '') + money(lastDay.c);
          v.className = 'st-val ' + (pos ? 'up' : 'down');
        }
      },
      () => {
        if (btn) { btn.textContent = '▶ 播放'; btn.disabled = false; }
        renderStockTop(false);
      });
  }

  /* ---------- 分类 chips ---------- */
  function renderChips() {
    // 末尾那个「＋」不是分类，是入口：用户自己加分类
    $('#chips').innerHTML = CATS.map((c) =>
      `<button class="chip" data-cat="${c}" aria-pressed="${c === (S.cat || '吃喝')}">${c}</button>`
    ).join('') + '<button class="chip add" data-act="cat-manage" aria-label="管理分类">＋ 分类</button>';
    renderPay();
    renderCreditDue();
    renderRepay();
    renderRefund();
    renderPools();
  }

  /* ---------- 归属活动 ----------
     只在有未归档活动时出现；默认「不归属」，从钱包点「花一笔」进来才预选。
     活动多了会占掉两行、把「记一笔」按钮往下推，所以只露前 4 个。 */
  /* 付款方式：花呗那档不动现金，只增欠款 */
  function renderPay() {
    const box = $('#payChips');
    if (!box) return;
    const cur = S.payWith || '银行卡';
    box.innerHTML = PAY_WAYS.map((w) =>
      `<button class="chip" data-pay="${w}" aria-pressed="${cur === w}">${w}</button>`
    ).join('');
  }

  /* 选了「花呗」时出现：让他定每月几号还，并预告这笔的到期日 */
  function renderCreditDue() {
    const row = $('#creditRow');
    if (!row) return;
    if ((S.payWith || '银行卡') !== CREDIT_PAY || (S.cat || '') === REPAY_CAT) { row.hidden = true; return; }
    row.hidden = false;
    const day = creditDueDay();
    const due = nextCreditDue(todayISO());
    $('#creditChips').innerHTML =
      `<input id="creditDayIn" type="number" min="1" max="28" value="${day}"
         style="width:56px;padding:5px 8px;border:1px solid var(--txt3);border-radius:8px;
         background:var(--card);color:var(--txt);font-size:12.5px;text-align:center">
       <span class="sm" style="color:var(--txt3);margin-left:2px">号 · 这笔 ${due.slice(5)} 前要还</span>`;
  }

  /* 选了「还欠款」时出现：列出所有欠款（花呗 + 借入），选一个 */
  function renderRepay() {
    const row = $('#repayRow');
    if (!row) return;
    if ((S.cat || '') !== REPAY_CAT) { row.hidden = true; return; }
    row.hidden = false;

    const list = debtTargets();
    if (S.repayTarget && !list.some((x) => x.id === S.repayTarget)) S.repayTarget = '';
    // 只欠一笔的时候直接替他选好
    if (!S.repayTarget && list.filter((x) => x.left > 0).length === 1) {
      S.repayTarget = list.find((x) => x.left > 0).id;
    }
    if (!S.repayTarget) S.repayTarget = 'credit';

    $('#repayChips').innerHTML = list.map((t) => {
      const lbl = t.left > 0 ? `${esc(t.name)} ${money(t.left)}` : esc(t.name);
      return `<button class="chip" data-repay="${t.id}" aria-pressed="${S.repayTarget === t.id}">${lbl}</button>`;
    }).join('') || '<span class="sm" style="color:var(--txt3)">没有欠款</span>';
  }

  /* 选「退款」时出现：从最近 60 天的支出里挑一笔，退的钱就冲减那一笔的分类 */
  function renderRefund() {
    const row = $('#refundRow');
    if (!row) return;
    if ((S.cat || '') !== REFUND_CAT) { row.hidden = true; return; }
    row.hidden = false;

    const from = new Date();
    from.setDate(from.getDate() - 60);
    const fromISO = from.toISOString().slice(0, 10);
    const cands = liveRecords()
      .filter((r) => r.amount < 0 && r.cat !== '负债' && !r.aggregate && r.date >= fromISO)
      .slice(-30)
      .reverse();

    if (S.refundOf && !cands.some((r) => r.id === S.refundOf)) S.refundOf = '';

    const lbl = (r) => `${r.date.slice(5)} ${r.text || '无备注'} ${money2(-r.amount)}`;
    const MAX = 4;
    let shown = cands.slice(0, MAX);
    const picked = cands.find((r) => r.id === S.refundOf);
    if (picked && !shown.some((r) => r.id === picked.id)) shown = [picked].concat(shown.slice(0, MAX - 1));

    $('#refundChips').innerHTML =
      `<button class="chip" data-refund="" aria-pressed="${!S.refundOf}">不指定</button>` +
      shown.map((r) =>
        `<button class="chip" data-refund="${r.id}" aria-pressed="${S.refundOf === r.id}"
           style="max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(lbl(r))}</button>`
      ).join('') +
      (cands.length > MAX ? '<button class="chip add" data-refund="__more">更多…</button>' : '');
  }

  function renderPools() {
    const row = $('#poolRow');
    const evs = liveEvents();
    if (!evs.length) { row.hidden = true; return; }
    if (S.pool && !evs.some((e) => e.id === S.pool)) S.pool = '';   // 活动删了，选择也跟着失效
    row.hidden = false;

    const MAX = 4;
    let shown = evs.slice(0, MAX);
    // 已选中的那个必须在场，否则用户看不到自己选了什么
    const picked = evs.find((e) => e.id === S.pool);
    if (picked && !shown.some((e) => e.id === picked.id)) shown = [picked].concat(shown.slice(0, MAX - 1));

    $('#poolChips').innerHTML =
      `<button class="chip" data-pool="" aria-pressed="${!S.pool}">不算</button>` +
      shown.map((e) =>
        `<button class="chip" data-pool="${e.id}" aria-pressed="${S.pool === e.id}">${esc(e.name)}</button>`
      ).join('') +
      (evs.length > MAX ? '<button class="chip add" data-pool="__more">更多…</button>' : '');
  }

  /* ---------- 记账列表 ---------- */
  async function renderSmsBanner() {
    const box = $('#smsBanner');
    if (!box) return;
    const list = await Sms.pending();
    if (!list.length) { box.hidden = true; return; }
    box.hidden = false;
    const sum = list.reduce((x, r) => x + (r.dir === 'out' ? r.amount : 0), 0);
    $('#smsBannerTxt').textContent = `自动认出 ${list.length} 笔待确认（支出 ${money(sum)}）`;
  }

  function renderDays() {
    renderSmsBanner();
    const days = dayList(S.month);
    const box = $('#dayList');
    if (!liveAll().length) {
      box.innerHTML = `
        <div class="card" style="padding:18px 16px 16px">
          <div style="font-size:15px;font-weight:600;margin-bottom:6px">这台设备还没有数据</div>
          <div style="font-size:12.5px;color:var(--txt3);line-height:1.75;margin-bottom:14px">
            记录只存在本机浏览器里。如果你在别的地方记过，导一份备份进来就能接着用；
            不想导也可以直接在下面记第一笔。
          </div>
          <button class="btn ghost" data-act="go-import">导入备份 / 同步包</button>
        </div>`;
      return;
    }
    if (!days.length) {
      box.innerHTML = '<div class="empty">这个月还没有记录</div>';
      return;
    }
    box.innerHTML = days.map((d) => {
      const out = -(d.items.filter((r) => r.cat !== '收入' && r.cat !== '负债' && r.cat !== '还欠款' && r.amount < 0)
        .reduce((s, x) => s + x.amount, 0));
      return `<div class="day">
        <div class="day-h"><b>${dayLabel(d.date)}</b><span class="sum">${out > 0 ? '支出 ' + money2(out) : '—'}</span></div>
        <div class="rows">${d.items.map(rowHTML).join('')}</div>
      </div>`;
    }).join('');
  }

  function rowHTML(r) {
    // 退款也是「钱进来了」的颜色，但它不是收入，单独标出来
    const isRefund = r.cat === REFUND_CAT;
    const isInc = r.cat === '收入' || isRefund;
    const tag = r.aggregate ? '<span style="color:var(--txt3)"> · 汇总</span>' : '';
    const pn = poolName(r.pool);
    const poolTag = pn ? ` · <span style="color:var(--accent)">${esc(pn)}</span>` : '';
    const creditTag = r.payWith ? ` · <span style="color:var(--amber)">${esc(r.payWith)}</span>` : '';
    const repayTag = (r.cat === '负债')
      ? ` · <span style="color:var(--txt3)">不计支出</span>` : '';
    let dueTag = '';
    if (r.payWith === CREDIT_PAY && r.creditDueDate) {
      const late = r.creditDueDate < todayISO();
      dueTag = ` · <span style="color:${late ? 'var(--red)' : 'var(--txt3)'}">${esc(r.creditDueDate.slice(5))} 前还</span>`;
    }
    let backTag = '';
    if (isRefund && r.refundOf) {
      const src = S.records.find((x) => x.id === r.refundOf);
      if (src) backTag = ` · <span style="color:var(--txt3)">退的是 ${esc(src.date.slice(5))} ${esc(src.text || '那笔')}</span>`;
    }
    return `<div class="row" data-id="${r.id}">
      <span class="dot ${isInc ? 'inc' : ''}"></span>
      <div class="mid">
        <div class="t">${esc(r.text) || '<span style="color:var(--txt3)">无备注</span>'}</div>
        <div class="m">${catLabel(r.cat)}${tag}${poolTag}${creditTag}${backTag}${repayTag}${dueTag}</div>
      </div>
      <div class="amt ${isInc ? 'inc' : ''}">${r.amount < 0 ? '−' + money2(r.amount) : '+' + money2(r.amount)}</div>
    </div>`;
  }

  /* ---------- 图表 ---------- */
  function renderCharts() {
    // 折叠起来的卡片不画：display:none 时父元素宽度是 0，画出来就是一条竖线
    const viz = (id) => {
      const cv = $(id);
      if (!cv) return null;
      const card = cv.closest('.card');
      if (card && card.classList.contains('closed')) return null;
      return cv;
    };

    const fin = finSeries();
    const cc = viz('#cCash');
    if (cc) CH.finState(cc, fin);
    const lastFin = fin[fin.length - 1] || { cash: 0, owe: 0, owed: 0, net: 0 };
    $('#chCashNote').textContent = money(lastFin.net);
    $('#finBox').innerHTML = `
      <div><div class="k">净资产</div><div class="v" style="color:${lastFin.net < 0 ? 'var(--red)' : 'var(--accent)'}">${money(lastFin.net)}</div></div>
      <div><div class="k">现金</div><div class="v">${money(lastFin.cash)}</div></div>
      <div><div class="k">欠款</div><div class="v" style="color:${lastFin.owe > 0 ? 'var(--red)' : 'inherit'}">${lastFin.owe > 0 ? money(lastFin.owe) : '无'}</div></div>
      <div><div class="k">应收</div><div class="v" style="color:${lastFin.owed > 0 ? '#2563eb' : 'inherit'}">${lastFin.owed > 0 ? money(lastFin.owed) : '无'}</div></div>`;

    const daysInMonth = new Date(Number(S.month.slice(0, 4)), Number(S.month.slice(5, 7)), 0).getDate();
    const arr = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const a = dayAgg(`${S.month}-${pad2(d)}`);
      arr.push({ d, v: expSum(a) });
    }
    const cd = viz('#cDay');
    if (cd) CH.daily(cd, arr, 300);
    const tot = arr.reduce((x, y) => x + y.v, 0);
    $('#chDayNote').textContent = tot ? '合计 ' + money(tot) : '暂无';

    // 分类条：不按 EXPENSE_CATS 遍历，直接看这个月账本里真实出现过的分类，
    // 这样自定义分类、甚至已经删掉的分类都能显示出来。
    const a = monthAgg(S.month);
    const rows = Object.keys(a)
      .filter((c) => c !== '收入' && a[c] < 0)
      .map((c) => ({ c: catLabel(c), v: -a[c] }))
      .sort((x, y) => y.v - x.v);
    const max = rows.length ? rows[0].v : 1;
    const sum = rows.reduce((x, y) => x + y.v, 0);
    $('#chCatNote').textContent = sum ? '共 ' + money(sum) : '';
    $('#catBars').innerHTML = rows.length ? rows.map((r) => `
      <div style="margin-bottom:11px">
        <div style="display:flex;font-size:13px;margin-bottom:4px">
          <span>${r.c}</span>
          <span style="margin-left:auto;color:var(--txt2)">${money(r.v)} · ${Math.round(r.v / sum * 100)}%</span>
        </div>
        <div class="bar"><i style="width:${Math.max(3, r.v / max * 100)}%"></i></div>
      </div>`).join('') : '<div class="empty">本月还没有支出</div>';

    /* ---- 月度收支 ---- */
    const ms = monthlySeries(6).filter((x) => !x.empty);
    const mv = viz('#cMv');
    if (mv) CH.monthly(mv, ms);
    if (ms.length) {
      const ti = ms.reduce((x, m) => x + m.inc, 0), te = ms.reduce((x, m) => x + m.exp, 0);
      $('#chMvNote').textContent = `净 ${signed(Math.round(ti - te))}`;
    } else $('#chMvNote').textContent = '暂无';

    /* ---- 累计结余 ---- */
    const cumPts = cumSeries();
    const cump = viz('#cCum');
    if (cump) CH.cum(cump, cumPts);
    const lastP = cumPts[cumPts.length - 1];
    $('#chCumNote').textContent = lastP ? `净值 ${signed(lastP.net)}` : '';
    $('#cumSub').textContent = lastP
      ? `累计收入 ${money(lastP.inc)} · 累计支出 ${money(lastP.exp)}`
      : '';

    /* ---- 本月日历 ---- */
    const cells = arr.map((x) => ({ d: x.d, v: x.v }));
    const ch = viz('#cHeat');
    if (ch) CH.heat(ch, cells, S.month);
    const maxDay = arr.reduce((m, x) => (x.v > m.v ? x : m), { d: 0, v: 0 });
    $('#chHeatNote').textContent = maxDay.v > 0 ? `最高 ${maxDay.d} 日 ${money(maxDay.v)}` : '';

    /* ---- 分类趋势 ---- */
    const cs = catSeries(6);
    const cst = viz('#cStack');
    if (cst) CH.stack(cst, cs.ms, cs.cats, cs.data);
    $('#chStackNote').textContent = cs.ms.length ? `近 ${cs.ms.length} 个月` : '';
    $('#stkLegend').innerHTML = cs.cats.map((c, i) =>
      `<i style="color:${CH.PAL[i % CH.PAL.length]}">${esc(c === '其他合并' ? '其余' : catLabel(c))}</i>`).join('');

    /* ---- 单笔金额分布 ---- */
    const hh = amountHistogram();
    const ch2 = viz('#cHist');
    if (ch2) CH.hist(ch2, hh.bins);
    $('#chHistNote').textContent = hh.n ? `${hh.n} 笔逐笔记录` : '暂无';
    const big = hh.bins.slice(3).reduce((x, b) => x + b.n, 0);
    const bigSum = hh.bins.slice(3).reduce((x, b) => x + b.sum, 0);
    $('#histSub').textContent = hh.n
      ? `100 以上 ${big} 笔，占金额 ${Math.round(bigSum / (hh.sum || 1) * 100)}%`
      : '';

    /* ---- 全年日历热力 ---- */
    const dmap = dailyExpenseMap();
    const recsAll = liveAll();
    const first = recsAll.length ? recsAll[0].date : '';
    const last = recsAll.length ? recsAll[recsAll.length - 1].date : '';
    const cy = viz('#cYear');
    if (cy) CH.yearHeat(cy, dmap, first, last);
    const activeDays = Object.keys(dmap).length;
    $('#chYearNote').textContent = recsAll.length ? `${activeDays} 天有支出` : '暂无';

    /* ---- 周几平均 ---- */
    const wk = weekdaySpend();
    const cw = viz('#cWeek');
    if (cw) CH.weekday(cw, wk);
    const wkMax = wk.reduce((m, r) => (r.avg > m.avg ? r : m), { lb: '', avg: 0 });
    $('#chWeekNote').textContent = wkMax.lb ? `${wkMax.lb} 最高` : '暂无';

    /* ---- 本月 K 线 ---- */
    const candles = monthCandles(S.month);
    const ckl = viz('#cKl');
    if (ckl) CH.kline(ckl, candles);
    const lastC = candles[candles.length - 1];
    const upDays = candles.filter((c) => c.n > 0 && c.c >= c.o).length;
    const dnDays = candles.filter((c) => c.n > 0 && c.c < c.o).length;
    $('#chKlNote').textContent = lastC
      ? `${signed(Math.round(lastC.c))} · ${upDays} 涨 ${dnDays} 跌`
      : '暂无';
    paintTalk($('#klTalk'), candles);

    /* ---- 本月最大五笔 ---- */
    const tops = topRecords(S.month, 5);
    $('#chTopNote').textContent = tops.length ? '' : '暂无';
    $('#topList').innerHTML = tops.length ? tops.map((r) => `
      <div style="display:flex;align-items:baseline;gap:8px;padding:9px 0;border-top:1px solid var(--line2)">
        <span style="font-size:11.5px;color:var(--txt3);width:38px;flex:none">${r.date.slice(5).replace('-', '/')}</span>
        <span style="flex:1;min-width:0;font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.text || catLabel(r.cat))}</span>
        <span style="font-size:13px;color:var(--red);margin-left:auto">−${money(-r.amount)}</span>
      </div>`).join('') : '<div class="empty">本月还没有逐笔记录</div>';

    /* ---- 本月 vs 上月同期 ---- */
    const cmp = compareMonths();
    const ccm = viz('#cCmp');
    if (ccm) CH.compare2(ccm, cmp.cur, cmp.prev);
    const d = cmp.diff;
    $('#chCmpNote').textContent = `比${cmp.prev.label}同期 ${d >= 0 ? '多' : '少'} ${money(Math.abs(d))}`;

    /* ---- 钱都给了谁 ---- */
    const nf = noteFrequency(10);
    const nfSum = nf.reduce((x, r) => x + r.sum, 0);
    $('#chNoteNote').textContent = nf.length ? `前 10 名 ${money(nfSum)}` : '暂无';
    const nfMax = nf.length ? nf[0].sum : 1;
    $('#noteRank').innerHTML = nf.length ? nf.map((r, i) => `
      <div style="margin-bottom:11px">
        <div style="display:flex;font-size:13px;margin-bottom:4px;gap:8px">
          <span style="color:var(--txt3);width:16px;flex:none">${i + 1}</span>
          <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.text)}</span>
          <span style="margin-left:auto;color:var(--txt2);flex:none">${money(r.sum)} · ${r.n} 次</span>
        </div>
        <div class="bar"><i style="width:${Math.max(3, r.sum / nfMax * 100)}%"></i></div>
      </div>`).join('') : '<div class="empty">还没有带备注的支出</div>';

    /* ---- 日常 vs 非日常 ---- */
    const dvRows = dailyVsOther(6);
    const cdv = viz('#cDv');
    if (cdv) CH.stack2(cdv, dvRows);
    const dvSum = dvRows.reduce((x, r) => x + r.daily, 0);
    const dvAll = dvRows.reduce((x, r) => x + r.total, 0);
    $('#chDvNote').textContent = dvAll ? `日常占 ${Math.round(dvSum / dvAll * 100)}%` : '暂无';

    /* ---- 哪天花得最狠 ---- */
    const tds = topDays(10);
    $('#chDaysNote').textContent = tds.length ? `最高 ${money(tds[0].v)}` : '暂无';
    $('#topDays').innerHTML = tds.length ? tds.map((r, i) => `
      <div style="display:flex;align-items:baseline;gap:8px;padding:8px 0;border-top:1px solid var(--line2)">
        <span style="font-size:11.5px;color:var(--txt3);width:16px;flex:none">${i + 1}</span>
        <span style="font-size:13.5px">${r.date.slice(5).replace('-', '/')}</span>
        <span style="margin-left:auto;font-size:13px;color:var(--red)">${money(r.v)}</span>
      </div>`).join('') : '<div class="empty">暂无</div>';

    /* ---- 没花钱的日子 ---- */
    const st = noSpendStreak();
    if (st && st.total) {
      $('#chStreakNote').textContent = `最长 ${st.best} 天`;
      $('#streakBox').innerHTML = `
        <div style="display:flex;gap:28px;padding:4px 0 10px">
          <div><div style="font-size:11.5px;color:var(--txt3)">最长连击</div>
            <div style="font-size:26px;font-weight:600;line-height:1.2">${st.best}<span style="font-size:12px;color:var(--txt3);font-weight:400"> 天</span></div>
            <div style="font-size:11.5px;color:var(--txt3)">${st.bestEnd ? st.bestEnd.slice(5).replace('-', '/') + ' 收尾' : ''}</div></div>
          <div><div style="font-size:11.5px;color:var(--txt3)">当前连击</div>
            <div style="font-size:26px;font-weight:600;line-height:1.2;color:${st.cur > 0 ? 'var(--accent)' : 'inherit'}">${st.cur}<span style="font-size:12px;color:var(--txt3);font-weight:400"> 天</span></div>
            <div style="font-size:11.5px;color:var(--txt3)">${st.cur > 0 ? '还在继续' : '今天花了'}</div></div>
        </div>
        <div style="font-size:11.5px;color:var(--txt3);line-height:1.6">
          统计区间 ${st.total} 天里，有 ${st.total - Object.keys(dailyExpenseMap()).length} 天一分没花。`
        + `</div>`;
    } else {
      $('#chStreakNote').textContent = '暂无';
      $('#streakBox').innerHTML = '<div class="empty">暂无</div>';
    }

    /* ---- 这笔钱够坐多远 ---- */
    let monthSpend = 0;
    {
      const a = monthAgg(S.month);
      for (const c in a) if (c !== '收入' && a[c] < 0) monthSpend += -a[c];
    }
    const hsr = hsrCompare(monthSpend);
    $('#chHsrNote').textContent = `${Math.round(hsr.km).toLocaleString('zh-CN')} 公里`;
    const hsrRow = (c) => `
        <div style="margin-bottom:9px">
          <div style="display:flex;font-size:12.5px;margin-bottom:4px;gap:8px">
            <span style="width:56px;flex:none">${c.name}</span>
            <span style="color:var(--txt3);flex:none">${c.km.toLocaleString('zh-CN')} km</span>
            <span style="margin-left:auto;color:${c.reach ? 'var(--txt2)' : 'var(--txt3)'}">${c.reach ? `够 ${c.times.toFixed(1)} 趟` : `还差 ${Math.round(c.km - hsr.km).toLocaleString('zh-CN')} km`}</span>
          </div>
          <div class="bar"><i style="width:${Math.max(3, Math.min(100, hsr.km / c.km * 100))}%;${c.reach ? '' : 'opacity:.35'}"></i></div>
        </div>`;
    $('#hsrBox').innerHTML = `
      <div style="display:flex;align-items:baseline;gap:8px;padding:2px 0 4px">
        <span style="font-size:11.5px;color:var(--txt3)">本月花了</span>
        <span style="font-size:19px;font-weight:600">${money(monthSpend)}</span>
        <span style="font-size:11.5px;color:var(--txt3);margin-left:auto">按高铁二等座 0.42 元/公里</span>
      </div>
      <div style="font-size:13px;padding:2px 0 12px">
        够坐 <b>${Math.round(hsr.km).toLocaleString('zh-CN')}</b> 公里
      </div>
      <div style="font-size:11.5px;color:var(--txt3);padding-bottom:6px">国内</div>
      ${hsr.cn.map(hsrRow).join('')}
      ${hsr.intl.length ? `<div style="font-size:11.5px;color:var(--txt3);padding:6px 0">出了国</div>${hsr.intl.map(hsrRow).join('')}` : ''}
      <div style="font-size:11px;color:var(--txt3);padding-top:2px;line-height:1.6">
        距离是北京出发的直线距离，不是铁路里程；票价只是把这笔钱换算成一个能感知的长度。
      </div>`;

    /* ---- 还能撑几天 ---- */
    const rw = runway();
    $('#chRunNote').textContent = rw.days ? `${Math.round(rw.days)} 天` : '暂无';
    $('#runBox').innerHTML = `
      <div style="display:flex;gap:26px;padding:4px 0 10px">
        <div><div style="font-size:11.5px;color:var(--txt3)">手上有</div>
          <div style="font-size:26px;font-weight:600;line-height:1.2">${money(rw.cash)}</div></div>
        <div><div style="font-size:11.5px;color:var(--txt3)">按最近 30 天日均</div>
          <div style="font-size:26px;font-weight:600;line-height:1.2;color:${rw.days < 15 ? 'var(--red)' : 'var(--accent)'}">${Math.round(rw.days)}<span style="font-size:12px;color:var(--txt3);font-weight:400"> 天</span></div></div>
      </div>
      <div style="font-size:11.5px;color:var(--txt3);line-height:1.6">
        日均 ${money(rw.daily)}（最近 30 天共花 ${money(rw.spend)}）。只算现金，不含基金和还没到的钱。
      </div>`;

    /* ---- 钱从哪来 ---- */
    const inc = incomeSources();
    $('#chIncNote').textContent = inc.total ? `共 ${money(inc.total)}` : '暂无';
    const incRows = [
      { lb: '家庭给的', v: inc.family, c: 'var(--accent)' },
      { lb: '自己挣的', v: inc.labor, c: 'var(--blue)' },
      { lb: '其他', v: inc.other, c: 'var(--txt3)' },
    ];
    $('#incBox').innerHTML = inc.total ? incRows.map((r) => `
      <div style="margin-bottom:11px">
        <div style="display:flex;font-size:13px;margin-bottom:4px">
          <span>${r.lb}</span>
          <span style="margin-left:auto;color:var(--txt2)">${money(r.v)} · ${Math.round(r.v / inc.total * 100)}%</span>
        </div>
        <div class="bar"><i style="width:${Math.max(2, r.v / inc.total * 100)}%;background:${r.c}"></i></div>
      </div>`).join('') + `<div style="font-size:11.5px;color:var(--txt3);line-height:1.6;padding-top:2px">
        家庭 = 生活费 / 饭补 / 压岁钱；自己挣的 = 工资 / 外拍 / 劳务。退款和变现都算在「其他」里。
      </div>` : '<div class="empty">还没有收入记录</div>';

    /* ---- 哪一类哪个月爆了 ---- */
    const mx = catMatrix(6);
    const cmx = viz('#cMx');
    if (cmx) CH.matrix(cmx, mx);
    $('#chMxNote').textContent = mx.ms.length ? `${mx.ms.length} 个月 · ${mx.cats.length} 类` : '暂无';

    /* ---- 每一笔长什么样 ---- */
    const sc = scatterPoints();
    const cdot = viz('#cDot');
    if (cdot) CH.scatter(cdot, sc);
    $('#chScNote').textContent = sc.pts.length ? `${sc.pts.length} 笔` : '暂无';

    /* ---- 越花越快还是越花越慢 ---- */
    const maPts = dailyMovingAvg();
    const cma = viz('#cMa');
    if (cma) CH.ma(cma, maPts);
    const lastMa = maPts.length ? maPts[maPts.length - 1].avg : 0;
    $('#chMaNote').textContent = maPts.length ? `现在 ${money(lastMa)}/天` : '暂无';

    /* ---- 哪些能砍，哪些砍不动 ---- */
    const vol = catVolatility(6);
    const volMax = vol.length ? Math.max(...vol.map((v) => v.avg)) : 1;
    $('#chVolNote').textContent = vol.length ? `${vol.length} 类` : '暂无';
    $('#volBox').innerHTML = vol.length ? vol.map((r) => `
      <div style="margin-bottom:11px">
        <div style="display:flex;font-size:12.5px;margin-bottom:4px;gap:8px">
          <span style="flex:1;min-width:0">${esc(catLabel(r.cat))}</span>
          <span style="color:var(--txt3);flex:none">月均 ${money(r.avg)}</span>
          <span style="margin-left:auto;flex:none;color:${r.ratio > 1.8 ? 'var(--amber)' : 'var(--txt3)'}">最高 ${r.ratio.toFixed(1)}×</span>
        </div>
        <div class="bar"><i style="width:${Math.max(3, r.avg / volMax * 100)}%"></i></div>
      </div>`).join('') + `<div style="font-size:11.5px;color:var(--txt3);line-height:1.6;padding-top:2px">
        「最高几倍」= 花得最多的那个月 ÷ 月均。超过 1.8 倍标黄，说明这类能砍；接近 1 倍的是刚性支出。
      </div>` : '<div class="empty">暂无</div>';

    /* ---- 买得更多还是更贵 ---- */
    const md = medSeries(6);
    const cmd = viz('#cMd');
    if (cmd) CH.dual(cmd, md);
    const lastMd = md[md.length - 1];
    $('#chMdNote').textContent = lastMd ? `中位 ${money(lastMd.med)} · ${lastMd.count} 笔` : '暂无';

    /* ---- 靠大额撑还是靠日常堆 ---- */
    const bg = bigShare(6);
    const cbg = viz('#cBig');
    if (cbg) CH.barPct(cbg, bg);
    const avgBg = bg.length ? bg.reduce((x, r) => x + r.pct, 0) / bg.length : 0;
    $('#chBgNote').textContent = bg.length ? `平均 ${Math.round(avgBg)}%` : '暂无';

    /* ---- 应急的钱 ---- */
    const rs = reserve();
    $('#chRsNote').textContent = rs.months ? `${rs.months.toFixed(1)} 个月` : '暂无';
    $('#rsBox').innerHTML = `
      <div style="display:flex;gap:26px;padding:2px 0 10px">
        <div><div style="font-size:11.5px;color:var(--txt3)">现在能撑</div>
          <div style="font-size:26px;font-weight:600;line-height:1.2;color:${rs.months < 3 ? 'var(--red)' : 'var(--accent)'}">${rs.months.toFixed(1)}<span style="font-size:12px;color:var(--txt3);font-weight:400"> 个月</span></div></div>
        <div><div style="font-size:11.5px;color:var(--txt3)">3 个月安全垫需要</div>
          <div style="font-size:26px;font-weight:600;line-height:1.2">${money(rs.target)}</div></div>
      </div>
      <div style="font-size:12px;color:${rs.gap > 0 ? 'var(--amber)' : 'var(--accent)'};padding-bottom:6px">
        ${rs.gap > 0 ? `还差 ${money(rs.gap)}` : '够了'}
      </div>
      <div style="font-size:11.5px;color:var(--txt3);line-height:1.6">
        按最近 30 天日均 ${money(rs.monthly / 30)} 折算成月（${money(rs.monthly)}）。只算现金，不算基金和还没到的钱。
      </div>`;

    /* ---- 到账后几天开始花 ---- */
    const lgs = paydayLag();
    $('#chLgNote').textContent = lgs.length ? `平均 ${Math.round(lgs.reduce((x, r) => x + r.lag, 0) / lgs.length)} 天` : '暂无';
    $('#lgBox').innerHTML = lgs.length ? lgs.map((r) => `
      <div style="display:flex;align-items:baseline;gap:8px;padding:8px 0;border-top:1px solid var(--line2)">
        <span style="font-size:13px;width:34px;flex:none">${r.label}</span>
        <span style="font-size:11.5px;color:var(--txt3);flex:1;min-width:0">${r.inDate.slice(5)} 进 → ${r.outDate.slice(5)} 出</span>
        <span style="font-size:13px;color:${r.lag <= 1 ? 'var(--red)' : 'var(--txt2)'};margin-left:auto">${r.lag === 0 ? '当天就花' : r.lag + ' 天'}</span>
      </div>`).join('') + `<div style="font-size:11.5px;color:var(--txt3);line-height:1.6;padding-top:4px">
        从每月第一笔收入，到之后第一笔支出之间隔了几天。天数越短，说明钱在手里留不住。
      </div>` : '<div class="empty">暂无</div>';

    /* ---- 几号花掉一半 ---- */
    const hf = halfDay(6);
    $('#chHfNote').textContent = hf.length ? `最早 ${Math.min(...hf.map((r) => r.day))} 号` : '暂无';
    const hfMax = 31;
    $('#hfBox').innerHTML = hf.length ? hf.map((r) => `
      <div style="margin-bottom:10px">
        <div style="display:flex;font-size:12.5px;margin-bottom:4px;gap:8px">
          <span style="width:34px;flex:none">${r.label}</span>
          <span style="color:var(--txt3)">${r.day} 号过半</span>
          <span style="margin-left:auto;color:var(--txt2)">${money(r.total)}</span>
        </div>
        <div class="bar"><i style="width:${r.day / hfMax * 100}%;background:${r.day <= 15 ? 'var(--red)' : 'var(--accent)'}"></i></div>
      </div>`).join('') + `<div style="font-size:11.5px;color:var(--txt3);line-height:1.6;padding-top:2px">
        条越短说明越早花完一半，15 号前标红。
      </div>` : '<div class="empty">暂无</div>';

    /* ---- 哪次出门最贵 ---- */
    const ed = eventDaily();
    const edMax = ed.length ? ed[0].perDay : 1;
    $('#chEdNote').textContent = ed.length ? `最贵 ${money(ed[0].perDay)}/天` : '暂无';
    $('#edBox').innerHTML = ed.length ? ed.map((r) => `
      <div style="margin-bottom:11px">
        <div style="display:flex;font-size:12.5px;margin-bottom:4px;gap:8px">
          <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.name)}</span>
          <span style="color:var(--txt3);flex:none">${r.spent > 0 ? money(r.spent) : '—'} / ${r.days || '?'} 天</span>
          <span style="margin-left:auto;color:var(--txt2);flex:none">${money(r.perDay)}/天</span>
        </div>
        <div class="bar"><i style="width:${Math.max(3, r.perDay / edMax * 100)}%"></i></div>
      </div>`).join('') + `<div style="font-size:11.5px;color:var(--txt3);line-height:1.6;padding-top:2px">
        「天」是打活动标签的记录跨了几天。总额高的不一定日均高。
      </div>` : '<div class="empty" style="line-height:1.8">还没有账目归属到活动<br><span style="font-size:12px;color:var(--txt3)">记账时在「算到」里选一个活动</span></div>';

    /* ---- 我总在重复买什么 ---- */
    const ct = noteCount(10);
    const ctMax = ct.length ? ct[0].n : 1;
    $('#chCtNote').textContent = ct.length ? `最常 ${ct[0].n} 次` : '暂无';
    $('#ctBox').innerHTML = ct.length ? ct.map((r, i) => `
      <div style="margin-bottom:10px">
        <div style="display:flex;font-size:12.5px;margin-bottom:4px;gap:8px">
          <span style="color:var(--txt3);width:16px;flex:none">${i + 1}</span>
          <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.text)}</span>
          <span style="margin-left:auto;color:var(--txt2);flex:none">${r.n} 次 · ${money(r.sum)}</span>
        </div>
        <div class="bar"><i style="width:${Math.max(3, r.n / ctMax * 100)}%"></i></div>
      </div>`).join('') + `<div style="font-size:11.5px;color:var(--txt3);line-height:1.6;padding-top:2px">
        按次数排，不是按金额。这里第一名通常不是最花钱的，是最消耗你的。
      </div>` : '<div class="empty">还没有带备注的支出</div>';

    /* ---- 哪个月周末最疯 ---- */
    const wm = weekMonth(6);
    const cwm = viz('#cWm');
    if (cwm) CH.wmonth(cwm, wm);
    $('#chWmNote').textContent = wm.ms.length ? `${wm.ms.length} 个月` : '暂无';

    /* ---- 活动花费排行（HTML，和分类条同一个样式）---- */
    const evs = eventSpendAll();
    const evSum = evs.reduce((x, e) => x + e.spent, 0);
    $('#chEvNote').textContent = evSum ? '合计 ' + money(evSum) : '';
    const evMax = evs.length ? evs[0].spent : 1;
    $('#evRank').innerHTML = evs.length ? evs.map((e) => `
      <div style="margin-bottom:11px">
        <div style="display:flex;font-size:13px;margin-bottom:4px">
          <span>${esc(e.name)}${e.archived ? ' <span style="color:var(--txt3);font-size:11px">已归档</span>' : ''}</span>
          <span style="margin-left:auto;color:var(--txt2)">${money(e.spent)} · ${Math.round(e.spent / evSum * 100)}%</span>
        </div>
        <div class="bar"><i style="width:${Math.max(3, e.spent / evMax * 100)}%"></i></div>
      </div>`).join('') : '<div class="empty" style="line-height:1.8">还没有账目归属到活动<br><span style="font-size:12px;color:var(--txt3)">记账时在「算到」里选一个活动，这里就会有数</span></div>';
  }

  /* ---------- 预算 ---------- */
  function renderBudget() {
    const b = budgetState();
    const t = T();
    const pro = S.terms === 'pro';
    // 四个数字：通俗模式把它们拆成「现金 / 未到账 / 已分配 / 能自由花」，
    // 专业模式沿用「可用 / 已锁定 / 可分配 / 还会到账」。只换说法，算法不变。
    const cells = pro
      ? [
        { lb: t.cash, v: money(b.available) },
        { lb: t.incoming, v: money(b.incoming) },
        { lb: t.locked, v: money(b.locked) },
        { lb: t.free, v: minus(b.free), cls: b.free < 0 ? 'r' : 'g' },
      ]
      : [
        { lb: t.cash, v: money(r2(b.cash - b.lockedEv)) },
        { lb: t.incoming, v: money(b.incoming) },
        { lb: t.locked, v: money(b.locked) },
        { lb: t.free, v: minus(b.free), cls: b.free < 0 ? 'r' : 'g' },
      ];
    $('#bgNums').innerHTML = cells.map((c) =>
      `<div class="bg-num"><div class="lb">${esc(c.lb)}</div>
        <div class="v ${c.cls || ''}">${c.v}</div></div>`).join('');

    // 把加减关系直接写出来，比在任何地方定义「可分配」都管用
    $('#bgEq').innerHTML = pro
      ? `可用 ${money(b.available)} − 已锁定 ${money(b.locked)} = <b>${minus(b.free)}</b>`
      : `${money(r2(b.cash - b.lockedEv))} + ${money(b.incoming)} − ${money(b.locked)} = <b>${minus(b.free)}</b>`;

    // 「未来活动还要占」只算还没锁住的「还差」——
    // 已存余额早就从现金里扣掉了（lockedEv），再加回来就是重复计算。
    const restAll = Math.round(((b.evNeed || 0) - (b.evNeedMonth || 0)) * 100) / 100;
    const nothing = !b.fixedRows.length && !b.evRows.length && !b.income.length;
    if (nothing) {
      // 空状态：说清楚这个数为什么不准，给一个动作。不铺排、不劝。
      $('#bgAllPlan').innerHTML =
        `<div class="bg-empty">
          固定支出和活动都还没填，「${esc(t.locked)}」是 0 —— 「${esc(t.free)}」偏高。
          <button class="mini pri" data-act="go-fixed" style="margin-top:8px">填固定支出</button>
        </div>`;
    } else {
      $('#bgAllPlan').innerHTML = restAll > 0
        ? `另有未来的活动还要占 <b style="color:var(--txt2)">${money(restAll)}</b>（不算在这个月）`
        : '';
    }

    // 固定支出：每一条都是用户自己建的，自动的跟账本、手动的靠自己记
    $('#bgFixed').innerHTML = b.fixedRows.length ? b.fixedRows.map((p) => {
      const isAuto = p.mode === 'auto';
      // 真实百分比，不封顶：85% 以上琥珀、100% 满格变红、130% 以上变紫
      const realPct = Number(p.pct) || 0;
      const pctTxt = realPct > 100
        ? String(Math.round(realPct * 10) / 10)
        : String(Math.round(realPct));
      const cls = realPct >= 130 ? 'purple' : realPct >= 100 ? 'over' : realPct > 85 ? 'warn' : '';
      const barW = Math.min(100, realPct);
      const listenTxt = isAuto
        ? ((p.listen || []).includes('*')
            ? '全部支出'
            : (p.listen || []).map((c) => catLabel(c)).join(' · ') || '还没选监听分类')
        : (p.day ? `每月 ${p.day} 号` : '手动记');
      // 有起止年月的当作「有期限的债务」，按时间算倒计时
      let debtBar = '';
      if (p.debtStart && p.debtEnd) {
        const a = new Date(p.debtStart + '-01T00:00:00');
        const b = new Date(p.debtEnd + '-01T00:00:00');
        const now = new Date(todayISO().slice(0, 7) + '-01T00:00:00');
        const totalM = Math.max(1, Math.round((b - a) / 2592000000));
        const leftM = Math.max(0, Math.round((b - now) / 2592000000));
        const donePct = Math.max(0, Math.min(100, 100 - leftM / totalM * 100));
        debtBar = `
          <div class="sm" style="margin-top:4px;color:var(--txt3)">债务 · ${esc(p.debtStart)} → ${esc(p.debtEnd)}，还剩 ${leftM} 个月</div>
          <div class="bar"><i style="width:${donePct}%;background:var(--blue)"></i></div>`;
      }
      const acts = isAuto
        ? `<button class="mini" data-act="fx-edit" data-id="${p.id}">改</button>`
        : `<button class="mini pri" data-act="fx-pay" data-id="${p.id}">${pro ? '记一次扣款' : '这笔我付了'}</button>
           ${p.pays.length ? `<button class="mini" data-act="fx-undo" data-id="${p.id}">撤销</button>` : ''}
           <button class="mini" data-act="fx-edit" data-id="${p.id}">改</button>`;

      // 超支时把「还剩 0」换成真实的「超 X」，看得出来超了多少
      const over = p.spent - p.amount;
      const leftTxt = over > 0.005
        ? `<span style="color:var(--red)">超 ${money(over)}</span>`
        : `<span>还剩 ${money(p.left)}</span>`;

      // 这张卡下面的每一笔：自动=按监听分类命中的账本记录（只看和「移出」，不能点进编辑）；
      // 手动=本月记下的扣款条目（能删）。折叠里最多滚 190px 高，不整屏摊开。
      const skipIds = Array.isArray(p.skip) ? p.skip : [];
      const myRecs = isAuto
        ? liveRecords().filter((r) => r.date.slice(0, 7) === S.month
            && r.amount < 0 && listenHit(p, r) && !skipIds.includes(r.id))
            .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
        : [];
      const myPays = isAuto ? [] : (p.pays || []);
      const fxCount = isAuto ? myRecs.length : myPays.length;
      const fxListOpen = fxOpen.has(p.id);
      const fxRowsHtml = isAuto
        ? (myRecs.length
            ? myRecs.map((r) => `<div class="ev-rec fx-rec">
                <span class="d">${r.date.slice(5)}</span>
                <span class="t">${esc(r.text) || esc(r.cat)}</span>
                <span class="a">−${money(Math.abs(r.amount))}</span>
                <button class="fx-del" data-act="fx-del-rec" data-id="${r.id}" data-pool="${p.id}">移出</button>
              </div>`).join('')
            : '<div class="ev-empty">这个分类本月还没有记账</div>')
        : (myPays.length
            ? myPays.map((x, i) => `<div class="ev-rec fx-rec">
                <span class="d">${String(x.date || '').slice(5)}</span>
                <span class="t">${esc(x.note) || '已扣一笔'}</span>
                <span class="a">−${money(Math.abs(x.amount))}</span>
                <button class="fx-del" data-act="fx-del-pay" data-id="${p.id}" data-i="${i}">删</button>
              </div>`).join('')
            : '<div class="ev-empty">本月还没有扣款记录</div>');
      const skipLine = isAuto && skipIds.length
        ? `<div class="ev-empty fx-skip-line">已从本预算排除 ${skipIds.length} 笔（账还在账本里）
            <button class="fx-restore" data-act="fx-restore" data-id="${p.id}">全部恢复</button></div>`
        : '';
      const fxFold = `<button class="fx-fold ev-fold" data-act="fx-list" data-id="${p.id}" aria-expanded="${fxListOpen}">
          <span>明细 ${fxCount} 笔</span>
          <svg class="arw" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 6l4.5 4.5L12.5 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>` + (fxListOpen
          ? `<div class="ev-list fx-list">${fxRowsHtml}${skipLine}</div>`
          : '');
      return `<div class="pitem">
        <div class="top-row"><span class="nm">${esc(p.name)}</span>
          <span class="tag ${isAuto ? '' : 'gray'}">${isAuto ? '自动' : '手动'}</span>
          <span class="pct">${pctTxt}%</span></div>
        <div class="sm">
          <span>预算 ${money(p.amount)}</span>
          <span>${isAuto ? '已花' : '已扣'} ${money(p.spent)}</span>
          ${leftTxt}
        </div>
        <div class="bar"><i class="${cls}" style="width:${barW}%"></i></div>
        <div class="sm" style="margin-top:6px">
          <span style="color:var(--txt3)">${isAuto ? t.listenAuto : '扣款日'}：${esc(listenTxt)}</span>
        </div>${debtBar}
        ${fxFold}
        <div class="acts">${acts}</div>
      </div>`;
    }).join('') : '<div class="empty">还没设置固定支出</div>';

    // 活动钱包：进行中的在上，已结束的灰着排后面
    const evCard = (e, off) => {
      let cd = '';
      if (e.date) {
        const dd = Math.ceil((new Date(e.date + 'T00:00:00') - new Date(todayISO() + 'T00:00:00')) / 86400000);
        cd = dd >= 0 ? `${dd} 天后` : `已过 ${-dd} 天`;
      }
      const goal = e.exact ? `目标 ${money(e.hi)}` : `大概 ${money(e.lo)}–${money(e.hi)}`;
      // 两条进度条：一条看「攒到哪了」，一条看「还剩多少能花」
      const pct = e.pct;                                   // 已存 / 目标（不封顶）
      const balPct = e.balPct;                             // 余额 / 目标（不封顶）
      const pctTxt = pct > 100 ? String(Math.round(pct * 10) / 10) : String(Math.round(pct));
      const pctCls = pct >= 130 ? 'purple' : pct > 100 ? 'over' : '';
      const balTxt = balPct > 100 ? String(Math.round(balPct * 10) / 10) : String(Math.round(balPct));
      // 花超了（已存 − 已花 + 已回 < 0）：主数字改成「超 X」，不能再写「还剩 −X」
      const over = e.balance < -0.005;
      const storeTag = e.store ? `<span class="tag gray">${esc(e.store)}</span>` : '';

      // 这个活动下面的每一笔（花出去的 + 退回来的），点一行能进去改
      const myRecs = liveRecords().filter((r) => r.pool === e.id)
        .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
      const listOpen = evOpen.has(e.id);
      const fold = `<button class="ev-fold" data-act="ev-list" data-id="${e.id}" aria-expanded="${listOpen}">
          <span>明细 ${myRecs.length} 笔${e.back > 0 ? '（含退回）' : ''}</span>
          <svg class="arw" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 6l4.5 4.5L12.5 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>` + (listOpen
          ? `<div class="ev-list">
              ${myRecs.length ? myRecs.map((r) => `<div class="ev-rec" data-act="ev-rec" data-id="${r.id}">
                <span class="d">${r.date.slice(5)}</span>
                <span class="t">${esc(r.text) || esc(r.cat)}</span>
                <span class="a${r.amount > 0 ? ' pos' : ''}">${r.amount > 0 ? '+' : '−'}${money(Math.abs(r.amount))}</span>
              </div>`).join('') : '<div class="ev-empty">还没有记过这一项</div>'}
            </div>`
          : '');
      if (off) {
        // 已结束：不显示进度条和「还差多少」，那些只对进行中的有意义
        return `<div class="pitem off">
          <div class="top-row"><span class="nm">${esc(e.name)}</span>
            <span class="tag gray">已结束</span>
            <span class="pct">${e.date ? cd : ''}</span></div>
          <div class="pitem-main">
            <b>${minus(e.balance)}</b><span class="unit">还剩</span><span class="goal">${goal}</span>
          </div>
          <div class="sm">
            <span>已存 ${money(e.funded)}</span>
            <span>已花 ${money(e.spent)}</span>
            ${e.back > 0 ? `<span>已回 ${money(e.back)}</span>` : ''}
          </div>
          ${fold}
          <div class="acts">
            <button class="mini" data-act="ev-restore" data-id="${e.id}">恢复</button>
            <button class="mini" data-act="ev-del" data-id="${e.id}">删</button>
          </div>
        </div>`;
      }

      return `<div class="pitem">
        <div class="top-row"><span class="nm">${esc(e.name)}</span>${storeTag}
          ${e.done ? '<span class="tag">已完成</span>' : (e.exact ? '' : '<span class="tag gray">大概</span>')}
          <span class="pct">${e.date ? cd : ''}</span></div>

        <div class="pitem-main">
          ${over
            ? `<b style="color:var(--red)">超 ${money(-e.balance)}</b>`
            : `<b>${minus(e.balance)}</b><span class="unit">还剩</span>`}
          <span class="goal">${goal}</span>
        </div>
        <div class="sm">
          <span>已存 ${money(e.funded)}</span>
          <span>已花 ${money(e.spent)}</span>
          ${e.back > 0 ? `<span>已回 ${money(e.back)}</span>` : ''}
          ${e.need > 0
            ? `<span style="color:var(--amber)">${t.short} ${money(e.need)}</span>`
            : over
              ? `<span style="color:var(--red)">已花超过已存</span>`
              : `<span style="color:var(--accent)">${t.enough}</span>`}
        </div>

        ${fold}

        <div class="bar-row">
          <span class="bl">已存</span>
          <div class="bar"><i class="${pctCls}" style="width:${Math.min(100, Math.round(pct))}%"></i>
            ${!e.exact ? `<u class="lo" style="left:${Math.round(e.loPct)}%"></u>` : ''}</div>
          <span class="bv">${pctTxt}%</span>
        </div>
        <div class="bar-row">
          <span class="bl">还剩</span>
          <div class="bar alt"><i class="${e.balance < 0 ? 'over' : ''}" style="width:${Math.min(100, Math.round(balPct))}%"></i></div>
          <span class="bv">${balTxt}%</span>
        </div>

        <div class="acts">
          <button class="mini" data-act="ev-fund" data-id="${e.id}">存一笔</button>
          <button class="mini pri" data-act="ev-pay" data-id="${e.id}">花一笔</button>
          <button class="mini" data-act="ev-edit" data-id="${e.id}">修改</button>
          <button class="mini" data-act="ev-archive" data-id="${e.id}">结束</button>
        </div>
      </div>`;
    };

    $('#bgEvents').innerHTML = (b.evRows.length || (b.evDone && b.evDone.length))
      ? b.evRows.map((e) => evCard(e, false)).join('') +
        (b.evDone || []).map((e) => evCard(e, true)).join('')
      : '<div class="empty">还没有活动</div>';

    // 收入
    $('#bgIncome').innerHTML = b.income.length ? b.income.map((it) => {
      const tag = it.arrived
        ? `<span class="tag">已到账${it.src ? '·' + it.src : ''}</span>`
        : '<span class="tag gray">未到账</span>';
      const listenTxt = it.mode === 'auto'
        ? (it.match ? `${t.listenIncome}「${esc(it.match)}」` : (pro ? '监听全部收入记录' : '所有收入都算'))
        : '自己确认';
      return `<div class="pitem">
        <div class="top-row"><span class="nm">${esc(it.name)}</span>${tag}
          <span class="pct">${it.when}</span></div>
        <div class="sm">
          <span>${money(it.amount)}</span>
          <span>${it.date ? '一次性 ' + it.date : '每月固定'}</span>
          ${it.arrived ? `<span>实收 ${money(it.got)}</span>` : ''}
          ${it.overdue ? `<span style="color:var(--red)">${t.overdue}</span>` : ''}
        </div>
        <div class="sm" style="margin-top:4px">
          <span style="color:var(--txt3)">${listenTxt}</span>
          ${it.mode === 'auto' && it.hits ? `<span style="color:var(--txt3)">${t.hit} ${it.hits} 笔</span>` : ''}
        </div>
        <div class="acts">
          ${!it.arrived ? `<button class="mini pri" data-act="inc-ok" data-id="${it.id}">确认到账</button>` : ''}
          ${it.arrived && it.manual ? `<button class="mini" data-act="inc-undo" data-id="${it.id}">撤销</button>` : ''}
          <button class="mini" data-act="inc-edit" data-id="${it.id}">改</button>
          <button class="mini" data-act="inc-del" data-id="${it.id}">删</button>
        </div>
      </div>`;
    }).join('') : '<div class="empty">还没填收入</div>';

    // 债务：按对象（对方）归纳，一个对象一张卡；明细就是它下面的借出/收回/借入/还款流水
    const rows = contactRows({ includeSettled: S.debtAutoArchive === false });
    const owe = oweLeft(), owed = owedLeft();
    const credit = creditDue();
    const bits = [];
    if (credit > 0) bits.push('花呗 ' + money(credit) + '（' + creditDueDay() + '号还）');
    if (owe > 0) bits.push('欠 ' + money(owe));
    if (owed > 0) bits.push('应收 ' + money(owed));
    $('#bgDebtNote').textContent = bits.join(' · ');

    // 活动里锁着的钱：顶部现金已经扣了，这里说明一句，免得两边数字对不上发懵
    const evNote = $('#bgEvLock');
    if (evNote) {
      const lk = (typeof lockedByEvents === 'function') ? lockedByEvents() : 0;
      evNote.textContent = lk > 0
        ? `活动钱包里锁了 ${money(lk)} · 这笔不在上面的计算里，但钱还在账上`
        : '';
      evNote.hidden = !(lk > 0);
    }
    // 花呗不在这里出现 —— 它是记账时的一个付款方式，去明细里看
    $('#bgDebts').innerHTML = (rows.length ? rows.map((c) => {
      const open = debtOpen.has(c.id);
      const due = c.dueDate ? debtSpanText({ dueDate: c.dueDate }) : '';
      const overdue = due.indexOf('逾期') === 0;
      const badge = c.owed > 0 ? (c.owe > 0 ? '往来' : '借出') : (c.owe > 0 ? '我欠' : '已结清');
      const badgeColor = c.owed > 0 && !(c.owe > 0) ? '#2563eb' : (c.owe > 0 ? 'var(--red)' : 'var(--txt3)');
      const recs = c.recs.slice().reverse();
      const detail = recs.map((r) => {
        const k = r.debtKind || (r.debtDir === 'owed' ? (r.amount < 0 ? '借出' : '收回') : (r.amount > 0 ? '借入' : '还款'));
        const pos = r.amount > 0;
        return `<div class="dbt-rec">
          <span class="d">${esc(String(r.date || '').slice(5))}</span>
          <span class="t">${esc(k)}${r.debtNote ? ' · ' + esc(r.debtNote) : ''}${r.debtDue ? ' · 约定 ' + esc(r.debtDue) : ''}</span>
          <span class="a${pos ? ' pos' : ''}">${pos ? '+' : '−'}${money(Math.abs(r.amount))}</span>
          <button class="mini" data-act="debtop-edit" data-id="${r.id}" data-cid="${c.id}">改</button>
          <button class="mini" data-act="debtop-del" data-id="${r.id}" data-cid="${c.id}">删</button>
        </div>`;
      }).join('');
      const fold = `<button class="ev-fold" data-act="debt-list" data-id="${c.id}" aria-expanded="${open}">
          <span>明细 ${c.recs.length} 笔</span>
          <svg class="arw" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 6l4.5 4.5L12.5 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>` + (open
          ? `<div class="ev-list debt-list">${detail || '<div class="ev-empty">还没有记过这一项</div>'}</div>`
          : '');
      return `<div class="debt-card">
        <button type="button" class="dc-top" data-act="debt-open" data-id="${c.id}" aria-label="查看 ${esc(c.name)} 的明细">
          <span class="dc-dir" style="background:${badgeColor}">${badge}</span>
          <span class="dc-name">${esc(c.name)}</span>
          ${due ? `<span class="dc-due${overdue ? ' over' : ''}">${esc(due)}</span>` : ''}
          <span class="dc-more">详情 ›</span>
        </button>
        <div class="dc-num">
          ${c.owed > 0 ? `<b style="color:#2563eb">${money(c.owed)}</b><span class="dc-unit">待收</span>` : ''}
          ${c.owe > 0 ? `<b style="color:var(--red)">${money(c.owe)}</b><span class="dc-unit">待还</span>` : ''}
          ${c.done ? `<b style="color:var(--txt3)">0</b><span class="dc-unit">已结清</span>` : ''}
        </div>
        ${c.note ? `<div class="dc-note">${esc(c.note)}</div>` : ''}
        ${fold}
        <div class="acts">
          <button class="mini" data-act="debt-new" data-id="${c.id}" data-kind="借出">借出</button>
          <button class="mini" data-act="debt-new" data-id="${c.id}" data-kind="借入">借入</button>
          ${c.owed > 0 ? `<button class="mini pri" data-act="debt-repay" data-id="${c.id}" data-kind="收回">收回一笔</button>` : ''}
          ${c.owe > 0 ? `<button class="mini pri" data-act="debt-repay" data-id="${c.id}" data-kind="还款">还一笔</button>` : ''}
          <button class="mini" data-act="debt-edit" data-id="${c.id}">修改</button>
        </div>
      </div>`;
    }).join('') : (credit > 0 ? '' : '<div class="empty" style="line-height:1.8">没有借款<br><span style="font-size:12px">借了钱、借出去钱、或用花呗付过，都会出现在这里</span></div>'));
  }

  /* ---------- 设置 ---------- */
  function renderSettings() {
    const fund = fundNow();
    $('#setFundD').textContent = `当前 ${money(fund)} · ${S.fund.length ? S.fund[S.fund.length - 1].date : '期初'}`;
    const statD = $('#setStatD');
    if (statD) {
      statD.textContent = S.statOn === false
        ? '已关闭'
        : (S.devId ? '开 · 编号 ' + S.devId : '开');
    }

    const lookD = $('#setLookD');
    if (lookD) {
      const ms = Number(S.animMs) || 120;
      lookD.textContent = (ms / 1000).toFixed(2) + ' 秒/笔 · ' + (S.animLoop !== false ? '循环' : '播一次')
        + ' · 透明 ' + (Number(S.bgOpacity) ?? 22) + '%';
    }

    const logD = $('#setLogD');
    if (logD) logD.textContent = S.logCrash ? '上次崩溃过，点开看' : '看崩溃记录';

    const smsD = $('#setSmsD');
    if (smsD) {
      const on = S.smsOn === true;
      smsD.innerHTML = on
        ? '<span style="color:var(--accent)">开 · 只读银行短信</span>'
        : '关';
    }

    const upD = $('#setUpdateD');
    if (upD) {
      const v = Update.localVersion();
      if (Update.hasNew()) upD.innerHTML = `<span style="color:var(--red)">有新版 ${Update.info.latest}</span>`;
      else upD.textContent = '当前 ' + v + (Update.checked ? ' · 已是最新' : '');
    }

    const tmD = $('#setTermsD');
    if (tmD) tmD.textContent = TERMS[S.terms].name;
    const daD = $('#setDebtArchiveD');
    if (daD) daD.textContent = S.debtAutoArchive !== false ? '开 · 结清后从列表收起' : '关 · 已结清也留着';
    const ddD = $('#setDebtAutoDelD');
    if (ddD) ddD.textContent = S.debtAutoDelete === true ? '开 · 结清后删掉明细' : '关 · 保留明细';
    const op = S.opening || {};
    const opD = $('#setOpeningD');
    if (opD) opD.textContent = `${op.date || '—'} · 现金 ${money(op.cash || 0)} · 基金 ${money(op.fund || 0)}`;
    const n = liveAll().length;
    const agg = liveAll().filter((r) => r.aggregate).length;
    $('#setStats').innerHTML = `
      <div class="pitem"><div style="font-size:13px;color:var(--txt2);line-height:1.85">
        记录 <b>${n}</b> 条（逐笔 ${n - agg} / 日汇总 ${agg}）<br>
        覆盖 ${S.records.length ? S.records[0].date : '—'} → ${S.records.length ? S.records[S.records.length - 1].date : '—'}<br>
        已删除 <b>${S.records.length - n}</b> 条（墓碑保留，可同步）
      </div></div>`;
    const seeded = S.opening && S.opening.date;
    $('#verLine').textContent = `数据起始 ${seeded || '—'} · schema 1`;

    // 这台设备：地址 + 备份时间 + 换地址的提醒
    const bk = S.lastBackup || '';
    const days = bk ? Math.floor((Date.now() - new Date(bk).getTime()) / 86400000) : -1;
    let bkTxt, bkColor;
    if (!bk) { bkTxt = '还没导出过'; bkColor = 'var(--red)'; }
    else if (days <= 0) { bkTxt = '今天导过'; bkColor = 'var(--accent)'; }
    else { bkTxt = days + ' 天前（' + bk.slice(0, 10) + '）'; bkColor = days > 14 ? 'var(--red)' : 'var(--txt2)'; }
    const whereLabel = S.native ? '本地应用（不联网）' : esc(location.host);
    $('#setThisDev').innerHTML = `
      <div class="pitem"><div style="font-size:12.5px;color:var(--txt2);line-height:1.95">
        本机地址 <b>${whereLabel}</b><br>
        上次备份 <b style="color:${bkColor}">${bkTxt}</b>
      </div></div>
      <div class="pitem" style="border-top:1px solid var(--line)">
        <div style="font-size:11.5px;color:var(--txt3);line-height:1.75">
          ${S.native
            ? '记录只存在这台手机的 app 里，不在任何服务器上，也不需要联网。'
            : location.protocol === 'https:'
              ? '记录只存在这台设备的浏览器里，不在任何服务器上。这个地址是固定的，换 WiFi 也不会变。'
              : `记录只存在这台设备里。换 WiFi、或电脑的局域网 IP 变了，地址就跟着变，
                 浏览器会当成一台新设备 —— 本地记录不会跟过去。`}
          <b style="color:var(--txt2)">换手机、清浏览器数据之前，先导一份备份。</b>
        </div>
      </div>
      ${S.native ? `<div class="pitem" style="border-top:1px solid var(--line)">
        <div style="font-size:11.5px;color:var(--txt3);line-height:1.75">
          导出时会弹出系统分享，选「微信」发给文件传输助手、
          或者存到手机都行。建议每月导一次。
        </div>
      </div>` : ''}
      ${(S.secure || S.native) ? '' : `<div class="pitem" style="border-top:1px solid var(--line)">
        <div style="font-size:11.5px;color:var(--txt3);line-height:1.75">
          当前是 http 局域网地址，浏览器不允许离线缓存，
          加到主屏幕只是个快捷方式（会带地址栏）。记账功能都正常。
        </div>
      </div>`}
      ${!S.native && S.secure && !S.standalone ? `<div class="pitem" style="border-top:1px solid var(--line)">
        <div style="font-size:11.5px;color:var(--txt2);line-height:1.8">
          <b>还没装成 app。</b>点浏览器右上角菜单 →「添加到主屏幕」，
          之后图标点开就是全屏的，不用打开浏览器，断网也能记。
        </div>
      </div>` : ''}
      ${!S.native && S.secure && S.standalone ? `<div class="pitem" style="border-top:1px solid var(--line)">
        <div style="font-size:11.5px;color:var(--txt3);line-height:1.75">
          已经是独立 app 方式打开了，不依赖电脑，断网也能记。
          存储${S.persisted ? '已被浏览器标记为持久' : '没被标记持久（空间紧张时可能被清理，记得定期备份）'}。
        </div>
      </div>` : ''}`;
  }

  /* ---------- 视图切换 ---------- */
  function renderAll() {
    applyMode();
    renderKPI();
    renderChips();
    if (S.view === 'ledger') renderDays();
    if (S.view === 'charts') { renderCharts(); renderStockTop(false); }
    if (S.view === 'budget') renderBudget();
    if (S.view === 'settings') renderSettings();
  }

  function switchView(v) {
    S.view = v;
    $$('.nav button').forEach((b) => b.setAttribute('aria-current', b.dataset.v === v ? 'true' : 'false'));
    ['ledger', 'charts', 'budget', 'settings'].forEach((k) => {
      $('#view-' + k).hidden = k !== v;
    });
    const brand = $('#brand');
    if (brand) {
      brand.textContent = { ledger: '记账', charts: S.mode === 'stock' ? '行情' : '图表',
                            budget: '预算', settings: '设置' }[v] || '记账';
    }
    window.scrollTo({ top: 0 });
    renderAll();
    // 炒股模式下进图表页自动播一次 —— 整个 App 生命周期只播一遍
    if (v === 'charts' && S.mode === 'stock') {
      if (!animAutoPlayed) {
        setTimeout(() => {
          // 这 120ms 里可能已经切走或手动播了，两个都放过
          if (S.view !== 'charts' || animAutoPlayed || KLAnim.running()) return;
          renderStockTop(true);
        }, 120);
      }
    } else {
      // 离开行情页：停掉动画，顺便还原按钮 ——
      // 不然下次回来会卡在「播放中…」，点不动。
      stopPlay();
    }
  }

  /* ---------- 抽屉 ---------- */
  /**
   * opts.half = true 时只占下半屏、且不加遮罩 —— 用于「一边看一边调」的
   * 参数面板（背景图大小/位置/透明度），上半屏要能看见真实效果。
   */
  function openSheet(html, opts) {
    const half = !!(opts && opts.half);
    $('#sheetIn').innerHTML = `<div class="sheet-grab"></div>${html}`;
    $('#sheet').classList.toggle('half', half);
    $('#sheet').hidden = false;
  }
  function closeSheet() { $('#sheet').hidden = true; }

  return {
    $, $$, toast, esc, dayLabel, ymLabel,
    renderKPI, renderChips, renderDays, renderCharts, renderBudget,
    renderSettings, renderAll, switchView, openSheet, closeSheet, rowHTML, renderSmsBanner, renderRefund, renderPay, renderRepay, renderCreditDue,
           applyMode, applyBg, setPreviewBg, renderStockTop, startStockPlay, stopPlay, toggleEvList, toggleFxList,
           toggleDebtList
  };
})();
