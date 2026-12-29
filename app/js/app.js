/* ============================================================
   app.js — 启动、事件、抽屉
   ============================================================ */
(() => {
  const $ = UI.$;
  const $$ = UI.$$;
  let sign = -1;          // -1 支出 / +1 收入

  /* ---------- 数字解析 ---------- */
  // 保留前导负号（编辑抽屉里要能填 -20），中间/末尾的符号与其它字符一律丢掉
  function parseAmt(s) {
    let t = String(s || '').replace(/[^\d.\-]/g, '');
    const neg = t.startsWith('-');
    t = t.replace(/-/g, '');
    if (!t || t === '.') return NaN;
    const v = Number(t);
    if (!isFinite(v)) return NaN;
    return Math.round((neg ? -v : v) * 100) / 100;
  }

  function setSign(s) {
    sign = s;
    $('#signOut').setAttribute('aria-pressed', s < 0 ? 'true' : 'false');
    $('#signIn').setAttribute('aria-pressed', s > 0 ? 'true' : 'false');
    // 收到钱有两个分类：「收入」和「退款」。切正号时不能一律改成收入，
    // 否则点「退款」会立刻被冲成「收入」。
    const inMode = s > 0;
    if (inMode) {
      if (S.cat !== '收入' && S.cat !== REFUND_CAT) S.cat = '收入';
    } else if (S.cat === '收入' || S.cat === REFUND_CAT) {
      S.cat = '吃喝';
    }
    // 还欠款：现金减少（算支出方向），但记录本身不进支出
    const cur = S.cat || '吃喝';
    document.querySelectorAll('.chip[data-cat]').forEach((c) =>
      c.setAttribute('aria-pressed', c.dataset.cat === cur ? 'true' : 'false'));
  }

  /* ---------- 记一笔 ---------- */
  /* 记账页上的日期栏。默认今天，改了就用改的 —— 补前几天的账不用记完再去明细里翻。 */
  /** 日期说人话：今天 / 昨天 / 12月8日 周二 —— 比 2026-12-08 好认 */
  function dateLabel(iso) {
    if (!iso) return '今天';
    const d = new Date(iso + 'T00:00:00');
    if (isNaN(d)) return '今天';
    const now = new Date();
    const t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dd = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const gap = Math.round((t0 - dd) / 86400000);
    if (gap === 0) return '今天';
    if (gap === 1) return '昨天';
    const wk = '日一二三四五六'[dd.getDay()];
    if (dd.getFullYear() === t0.getFullYear()) return `${dd.getMonth() + 1}月${dd.getDate()}日 周${wk}`;
    return `${dd.getFullYear()}年${dd.getMonth() + 1}月${dd.getDate()}日`;
  }

  /** 把日期栏的显示跟 input 的值对齐；不是今天时染个色 */
  function paintDate() {
    const el = $('#inDate');
    const txt = $('#dateTxt');
    const chip = $('#dateChip');
    if (!el) return;
    const v = String(el.value || '');
    if (txt) txt.textContent = dateLabel(v);
    if (chip) chip.classList.toggle('is-back', !!v && v !== todayISO());
  }

  function setDateToday() {
    const el = $('#inDate');
    if (el) el.value = todayISO();
    paintDate();
  }
  function pickedDate() {
    const el = $('#inDate');
    const v = el ? String(el.value || '') : '';
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : todayISO();
  }

  async function doAdd() {
    const v = parseAmt($('#amt').value);
    if (!isFinite(v) || v <= 0) { UI.toast('金额不对', true); $('#amt').focus(); return; }
    const cat = S.cat || '吃喝';

    // 还欠款：不动支出，只减欠款 + 减现金
    if (cat === '还欠款') {
      const targets = debtTargets();
      const t = targets.find((x) => x.id === (S.repayTarget || 'credit')) || targets[0];
      if (!t) { UI.toast('没有欠款可还'); return; }
      await repayDebt(t, v, pickedDate(), $('#note').value);
      $('#amt').value = '';
      $('#note').value = '';
      setDateToday();
      await loadAll();
      UI.renderAll();
      UI.toast('已还 ' + t.name + ' ' + money(v));
      $('#amt').focus();
      return;
    }

    // 主输入框按「收入/支出」按钮决定符号，用户输的绝对值
    const amount = (cat === '收入' || cat === '退款' || sign > 0) ? Math.abs(v) : -Math.abs(v);
    // 用花呗的话，先把「每月几号还」记下来，以后不用再问
    if ((S.payWith || '') === CREDIT_PAY) {
      const dayIn = $('#creditDayIn');
      const d = dayIn ? Number(dayIn.value) : NaN;
      if (d >= 1 && d <= 28 && d !== creditDueDay()) {
        S.creditDueDay = d;
        await DB.kvSet('creditDueDay', d);
      }
    }
    await addRecord({
      date: pickedDate(), text: $('#note').value, amount, cat,
      pool: S.pool || '',
      refundOf: cat === '退款' ? (S.refundOf || '') : '',
      payWith: S.payWith || '银行卡',
    });
    if (cat === '退款') S.refundOf = '';
    $('#amt').value = '';
    $('#note').value = '';
    setDateToday();          // 记完回到今天，下一笔默认还是当天
    UI.renderAll();
    UI.toast(amount < 0 ? '记了 −' + money(amount) : '记了 +' + money(amount));
    $('#amt').focus();
  }

  /* ---------- 编辑抽屉 ---------- */
  function openEdit(id) {
    const r = S.records.find((x) => x.id === id);
    if (!r) return;
    if (r.cat === '负债' && r.debtContactId) { openDebtOpSheet(r.debtContactId, r.debtKind || '借出', r); return; }
    UI.openSheet(`
      <h3>编辑</h3>
      <div class="field"><label>金额</label>
        <input id="eAmt" type="text" inputmode="decimal" value="${r.amount}"></div>
      <div class="field"><label>分类</label>
        <select id="eCat">${CATS.map((c) => `<option ${c === r.cat ? 'selected' : ''}>${c}</option>`).join('')}${
          CATS.includes(r.cat) ? '' : `<option selected>${r.cat}</option>`}</select></div>
      <div class="field"><label>备注</label>
        <input id="eText" type="text" value="${UI.esc(r.text)}"></div>
      <div class="field"><label>算到哪个活动</label>
        <select id="ePool"><option value="">不归属</option>${
          liveEvents().map((e) => `<option value="${e.id}" ${r.pool === e.id ? 'selected' : ''}>${UI.esc(e.name)}</option>`).join('')
        }${r.pool && !liveEvents().some((e) => e.id === r.pool)
            ? `<option value="${r.pool}" selected>${UI.esc(poolName(r.pool))}（已归档）</option>` : ''}</select></div>
      <div class="field"><label>日期</label>
        <input id="eDate" type="date" value="${r.date}"></div>
      ${r.aggregate ? '<div style="font-size:12px;color:var(--txt3);margin:-4px 0 10px">这条是当年的日汇总记录，不是逐笔，改它会改变历史</div>' : ''}
      <button class="btn" id="eSave">保存</button>
      <button class="btn danger" id="eDel" style="margin-top:9px">删除这一条</button>
      <button class="btn ghost" id="eClose" style="margin-top:9px">取消</button>
    `);
    $('#eSave').onclick = async () => {
      const v = parseAmt($('#eAmt').value);
      if (!isFinite(v) || v === 0) { UI.toast('金额不对', true); return; }
      await updateRecord(id, {
        amount: v,
        cat: $('#eCat').value,
        text: $('#eText').value.trim(),
        pool: $('#ePool').value || '',
        date: $('#eDate').value || r.date
      });
      UI.closeSheet(); UI.renderAll(); UI.toast('已保存');
    };
    $('#eDel').onclick = async () => {
      if (!confirm('删掉这一条？\n（只是标记删除，同步到另一端也会消失）')) return;
      await deleteRecord(id);
      UI.closeSheet(); UI.renderAll(); UI.toast('已删除');
    };
    $('#eClose').onclick = UI.closeSheet;
  }

  /* ---------- 预算抽屉 ---------- */
  function openEventSheet(e) {
    const it = e || { name: '', hi: '', lo: '', date: '', store: '微信零钱', note: '' };
    const isRange = it.hi != null && it.lo != null && Number(it.hi) > Number(it.lo);
    let mode = isRange ? 'range' : 'exact';

    UI.openSheet(`
      <h3>${e ? '修改活动钱包' : '新建活动钱包'}</h3>
      <div class="field"><label>名称</label>
        <input id="vName" value="${UI.esc(it.name)}" placeholder="比如：延庆滑雪"></div>

      <div class="field"><label>预算怎么定</label>
        <div class="seg" id="vMode">
          <button data-mode="exact" aria-pressed="${mode === 'exact'}">一个数</button>
          <button data-mode="range" aria-pressed="${mode === 'range'}">大概的范围</button>
        </div>
      </div>

      <div id="vExact" ${mode === 'range' ? 'hidden' : ''}>
        <div class="field"><label>预算金额</label>
          <input id="vAmt" type="text" inputmode="decimal" value="${it.hi == null ? '' : it.hi}"></div>
      </div>

      <div id="vRange" ${mode === 'exact' ? 'hidden' : ''}>
        <div class="two">
          <div class="field"><label>至少</label>
            <input id="vLo" type="text" inputmode="decimal" value="${it.lo == null ? '' : it.lo}"></div>
          <div class="field"><label>最多</label>
            <input id="vHi" type="text" inputmode="decimal" value="${it.hi == null ? '' : it.hi}"></div>
        </div>
        <div style="font-size:11.5px;color:var(--txt3);margin:-4px 0 12px;line-height:1.65">
          存钱的目标按「至少」算——够了就不催你；「最多」只是心里那条上限。
        </div>
      </div>

      <div class="two">
        <div class="field"><label>日期（可不填）</label>
          <input id="vDate" type="date" value="${it.date || ''}"></div>
        <div class="field"><label>钱存在哪</label>
          <select id="vStore">${['微信零钱', '支付宝', '银行卡', '现金', '其他'].map((s) => `<option ${s === it.store ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
      </div>

      <div class="field">
        <label>这笔钱要不要从现金里划走</label>
        <div class="seg" id="vSep">
          <button data-sep="1" aria-pressed="${it.separate !== false}">分开算</button>
          <button data-sep="0" aria-pressed="${it.separate === false}">还在一起</button>
        </div>
        <div style="font-size:11.5px;color:var(--txt3);margin-top:8px;line-height:1.65">
          「分开算」= 顶部现金只显示扣掉这钱包余额之后的部分。钱还在你账上，只是不能随便花。
        </div>
      </div>

      ${e ? `
      <div class="two">
        <div class="field"><label>已存（直接改这个数）</label>
          <input id="vFunded" type="text" inputmode="decimal" value="${r2(e.funded || 0)}"></div>
        <div class="field"><label>已花（改成对的总额）</label>
          <input id="vSpent" type="text" inputmode="decimal" value="${r2((evRowsOf(e.id) || {}).net || 0)}"></div>
      </div>
      <div style="font-size:11.5px;color:var(--txt3);margin:-4px 0 12px;line-height:1.65">
        改「已存」只是改预留标记（可用现金跟着变）；改「已花」会按差额补一条调整记录（多了补支出、少了补退款）。
      </div>
      ` : ''}
      <button class="btn" id="vSave">保存</button>
      <button class="btn ghost" id="vClose" style="margin-top:9px">取消</button>
    `);

    let sep = it.separate !== false;   // 新建默认「分开算」
    $('#vSep').addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-sep]');
      if (!b) return;
      sep = b.dataset.sep === '1';
      $('#vSep').querySelectorAll('button').forEach((x) =>
        x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
    });

    $('#vMode').addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-mode]');
      if (!b) return;
      mode = b.dataset.mode;
      $('#vMode').querySelectorAll('button').forEach((x) =>
        x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      $('#vExact').hidden = mode === 'range';
      $('#vRange').hidden = mode === 'exact';
      // 切换时把已经填的数带过去，别让用户重打一遍
      if (mode === 'range' && !$('#vLo').value) {
        $('#vLo').value = $('#vAmt').value;
        $('#vHi').value = $('#vAmt').value;
      }
      if (mode === 'exact' && !$('#vAmt').value) $('#vAmt').value = $('#vHi').value;
    });

    $('#vSave').onclick = async () => {
      const nm = $('#vName').value.trim();
      if (!nm) { UI.toast('写个名字', true); return; }
      let lo, hi;
      if (mode === 'range') {
        lo = parseAmt($('#vLo').value);
        hi = parseAmt($('#vHi').value);
        if (!isFinite(lo) || !isFinite(hi) || lo <= 0 || hi <= 0) { UI.toast('两个数都得填', true); return; }
        if (hi < lo) { const t = lo; lo = hi; hi = t; }
      } else {
        hi = parseAmt($('#vAmt').value);
        if (!isFinite(hi) || hi <= 0) { UI.toast('金额不对', true); return; }
        lo = hi;
      }
      const payload = {
        name: nm, type: mode, lo, hi, amount: hi, approx: mode === 'range',
        date: $('#vDate').value || '', store: $('#vStore').value,
        separate: sep === true,
      };
      if (e) {
        Object.assign(e, payload);
        // 这弹窗是唯一的修改入口：已存 / 已花都在这里改。
        // 已存：只动预留标记，不产生账本记录。
        const fv = parseAmt($('#vFunded').value);
        if (isFinite(fv) && fv >= 0) e.funded = r2(fv);
        // 已花：填「对的总额」，差额补一条调整记录——多了补支出、少了补退款。
        const sv = parseAmt($('#vSpent').value);
        if (isFinite(sv) && sv >= 0) {
          const curNet = (evRowsOf(e.id) || {}).net || 0;
          const diff = r2(sv - curNet);
          if (Math.abs(diff) >= 0.005) {
            await addRecord({
              date: todayISO(),
              text: '已花调整 · ' + nm,
              amount: -diff,
              cat: diff > 0 ? '其他' : '退款',
              pool: e.id
            });
          }
        }
      }
      else {
        S.budget.seq = (S.budget.seq || 1) + 1;
        S.budget.pools.push({
          id: 'p' + String(S.budget.seq).padStart(3, '0'),
          kind: 'event', funded: 0, priority: 10, day: 1, separate: true,
          note: '', archived: false, created: Math.floor(Date.now() / 1000), ...payload
        });
      }
      await saveBudget(); UI.closeSheet(); UI.renderAll(); UI.toast('已保存');
    };
    $('#vClose').onclick = UI.closeSheet;
  }

  function openIncomeSheet(it) {
    const e = it || null;
    let mode = e && e.mode === 'manual' ? 'manual' : 'auto';
    const kw = e ? String(e.match == null ? matchFor(e) : e.match) : '';
    UI.openSheet(`
      <h3>${e ? '改收入' : '添加收入'}</h3>
      <div class="field"><label>名称</label>
        <input id="iName" value="${e ? UI.esc(e.name) : ''}" placeholder="生活费 / 工资 / 尾款"></div>
      <div class="two">
        <div class="field"><label>金额</label>
          <input id="iAmt" type="text" inputmode="decimal" value="${e ? e.amount : ''}"></div>
        <div class="field"><label>每月几号</label>
          <input id="iDay" type="number" min="1" max="31" value="${e ? (e.day || 1) : 1}"></div>
      </div>
      <div class="field"><label>或具体日期（填了就是一次性）</label>
        <input id="iDate" type="date" value="${e && e.date ? e.date : ''}"></div>
      <div class="field"><label>到账怎么算</label>
        <div class="seg" id="iMode">
          <button data-mode="auto" aria-pressed="${mode === 'auto'}">自动 · 看账本</button>
          <button data-mode="manual" aria-pressed="${mode === 'manual'}">手动 · 自己确认</button>
        </div>
      </div>
      <div id="iListen" ${mode === 'manual' ? 'hidden' : ''}>
        <div class="field"><label>监听备注里的关键词（留空 = 任何收入记录）</label>
          <input id="iMatch" value="${UI.esc(kw)}" placeholder="生活费"></div>
        <div id="iHint" style="font-size:11.5px;color:var(--txt3);margin:-4px 0 12px;line-height:1.65"></div>
      </div>
      <button class="btn" id="iSave">保存</button>
      ${e ? '<button class="btn danger" id="iDel" style="margin-top:9px">删掉这一项</button>' : ''}
      <button class="btn ghost" id="iClose" style="margin-top:9px">取消</button>
    `);
    $('#iMode').addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-mode]');
      if (!b) return;
      mode = b.dataset.mode;
      $('#iMode').querySelectorAll('button').forEach((x) =>
        x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      $('#iListen').hidden = mode === 'manual';
    });

    // 边填边试：这个关键词在账本里到底认不认得出来
    function refreshHint() {
      const hint = $('#iHint');
      if (!hint) return;
      const k = $('#iMatch').value.trim();
      const dv = $('#iDate').value;
      const tgt = dv ? dv.slice(0, 7) : S.month;
      let n = 0, sum = 0;
      for (const r of liveRecords()) {
        if (r.amount <= 0) continue;
        if (r.date.slice(0, 7) !== tgt) continue;
        if (k && !String(r.text || '').includes(k)) continue;
        n++; sum += r.amount;
      }
      const label = tgt === S.month ? '这个月' : tgt.slice(5).replace('-', '') + ' 月';
      hint.innerHTML = n
        ? `<span style="color:var(--accent)">${label}账本里有 ${n} 笔${k ? '备注含「' + UI.esc(k) + '」' : ''}的收入，合计 ${money(sum)}</span>`
        : `<span>${label}账本里还没找到${k ? '备注含「' + UI.esc(k) + '」' : ''}的收入记录。`
          + `找不到也没事，到时候按「确认到账」就行。</span>`;
    }
    $('#iMatch').addEventListener('input', refreshHint);
    $('#iDate').addEventListener('change', refreshHint);
    refreshHint();
    $('#iSave').onclick = async () => {
      const nm = $('#iName').value.trim();
      const amt = parseAmt($('#iAmt').value);
      if (!nm) { UI.toast('写个名字', true); return; }
      if (!isFinite(amt) || amt <= 0) { UI.toast('金额不对', true); return; }
      const payload = {
        name: nm, amount: amt,
        day: Number($('#iDay').value) || 1,
        date: $('#iDate').value || '',
        mode,
        match: mode === 'auto' ? $('#iMatch').value.trim() : ''
      };
      if (e) Object.assign(e, payload);
      else {
        S.budget.iseq = (S.budget.iseq || 1) + 1;
        S.budget.income.push({ id: 'i' + String(S.budget.iseq).padStart(3, '0'), ...payload });
      }
      await saveBudget(); UI.closeSheet(); UI.renderBudget(); UI.toast('已保存');
    };
    if (e) {
      $('#iDel').onclick = async () => {
        if (!confirm(`删掉收入项「${e.name}」？`)) return;
        S.budget.income = S.budget.income.filter((x) => x.id !== e.id);
        await saveBudget(); UI.closeSheet(); UI.renderBudget(); UI.toast('已删除');
      };
    }
    $('#iClose').onclick = UI.closeSheet;
  }

  function openFundSheet() {
    const cur = fundNow();
    const last = S.fund.length ? S.fund[S.fund.length - 1].date : todayISO();
    UI.openSheet(`
      <h3>基金市值</h3>
      <div class="field"><label>今天的市值（全部赎回就填 0）</label>
        <input id="fAmt" type="text" inputmode="decimal" value="${cur}"></div>
      <div class="field"><label>日期</label><input id="fDate" type="date" value="${todayISO()}"></div>
      <button class="btn" id="fSave">保存</button>
      <button class="btn ghost" id="fClose" style="margin-top:9px">取消</button>
    `);
    $('#fSave').onclick = async () => {
      const v = parseAmt($('#fAmt').value);
      if (!isFinite(v) || v < 0) { UI.toast('金额不对', true); return; }
      await setFund($('#fDate').value || todayISO(), v);
      UI.closeSheet(); UI.renderAll(); UI.toast('基金市值已更新');
    };
    $('#fClose').onclick = UI.closeSheet;
  }

  function openRentSheet() {
    // 老版本写死「房租」的抽屉。现在固定支出都是可自定义的条目了，
    // 统一走 openPaySheet(id)，这里只留个转发，防止旧代码引用报错。
    const rent = S.budget.pools.find((p) => p.kind === 'fixed' && p.mode === 'manual');
    if (rent) openPaySheet(rent.id);
  }

  /* ---------- 起点 ---------- */
  function openOpeningSheet() {
    const o = S.opening || { date: todayISO(), cash: 0, fund: 0 };
    const first = S.records.length ? S.records[0].date : '';
    UI.openSheet(`
      <h3>起点</h3>
      <p style="font-size:12.5px;color:var(--txt3);line-height:1.7;margin:-6px 0 12px">
        现金曲线从这里开始算。有记录之后再改，等于把整条线整体平移，
        历史每一笔的余额都会跟着变。
        ${first ? `第一条记录是 <b>${first}</b>，日期最好在它前一天。` : ''}
      </p>
      <div class="field"><label>日期</label>
        <input id="oDate" type="date" value="${o.date || todayISO()}"></div>
      <div class="two">
        <div class="field"><label>现金</label>
          <input id="oCash" type="text" inputmode="decimal" value="${o.cash || 0}"></div>
        <div class="field"><label>基金</label>
          <input id="oFund" type="text" inputmode="decimal" value="${o.fund || 0}"></div>
      </div>
      <button class="btn" id="oSave">保存</button>
      <button class="btn ghost" id="oClose" style="margin-top:9px">取消</button>
    `);
    $('#oSave').onclick = async () => {
      const rawC = $('#oCash').value.trim();
      const rawF = $('#oFund').value.trim();
      const cv = rawC ? parseAmt(rawC) : 0;
      const fv = rawF ? parseAmt(rawF) : 0;
      if (!isFinite(cv) || !isFinite(fv)) { UI.toast('数字不对', true); return; }
      await setOpening({ date: $('#oDate').value || o.date, cash: cv, fund: fv });
      UI.closeSheet(); UI.renderAll(); UI.toast('起点已更新');
    };
    $('#oClose').onclick = UI.closeSheet;
  }

  /* ---------- 固定支出：新增 / 编辑 ---------- */
  function openFixedSheet(p) {
    const it = p || { name: '', amount: '', mode: 'auto', listen: [], day: 1 };
    let mode = it.mode === 'manual' ? 'manual' : 'auto';
    const picked = new Set(it.listen || []);

    UI.openSheet(`
      <h3>${p ? '改固定支出' : '添加固定支出'}</h3>
      <div class="field"><label>名称</label>
        <input id="fxName" value="${UI.esc(it.name)}" placeholder="房租 / 吃饭 / 话费 / 会员"></div>
      <div class="two">
        <div class="field"><label>每月预算</label>
          <input id="fxAmt" type="text" inputmode="decimal" value="${it.amount === undefined ? '' : it.amount}"></div>
        <div class="field"><label>每月几号</label>
          <input id="fxDay" type="number" min="1" max="31" value="${it.day || 1}"></div>
      </div>
      <div class="field"><label>「已花」怎么算</label>
        <div class="seg" id="fxMode">
          <button data-mode="auto" aria-pressed="${mode === 'auto'}">自动 · 跟账本</button>
          <button data-mode="manual" aria-pressed="${mode === 'manual'}">手动 · 自己记</button>
        </div>
      </div>
      <div id="fxListen" ${mode === 'manual' ? 'hidden' : ''}>
        <div class="field"><label>监听哪些分类（可多选）</label>
          <div class="chips" id="fxCats">${EXPENSE_CATS.map((c) =>
            `<button class="chip" data-cat="${c}" aria-pressed="${picked.has(c)}">${c}</button>`).join('')}</div>
        </div>
        <div style="font-size:11.5px;color:var(--txt3);margin:-2px 0 12px;line-height:1.65">
          账本里这些分类的支出，会自动算进这条预算的「已花」。一个字都不用多记。
        </div>
      </div>
      <div class="field" style="margin-top:2px">
        <label>这是一笔有期限的债务吗（比如房贷）</label>
        <div class="seg" id="fxDebt">
          <button data-debt="0" aria-pressed="${!it.debtStart}">不是</button>
          <button data-debt="1" aria-pressed="${!!it.debtStart}">是</button>
        </div>
      </div>
      <div id="fxDebtBox" ${it.debtStart ? '' : 'hidden'}>
        <div class="two">
          <div class="field"><label>开始</label>
            <input id="fxDebtStart" type="month" value="${it.debtStart || ''}"></div>
          <div class="field"><label>还清</label>
            <input id="fxDebtEnd" type="month" value="${it.debtEnd || ''}"></div>
        </div>
        <div style="font-size:11.5px;color:var(--txt3);margin:-2px 0 12px;line-height:1.65">
          填了起止年月，这条卡片下面会多一条「还剩几个月」的进度条。按时间算，不按金额。
        </div>
      </div>
      <button class="btn" id="fxSave">保存</button>
      ${p ? '<button class="btn danger" id="fxDel" style="margin-top:9px">删除这条</button>' : ''}
      <button class="btn ghost" id="fxClose" style="margin-top:9px">取消</button>
    `);

    $('#fxMode').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-mode]');
      if (!b) return;
      mode = b.dataset.mode;
      $('#fxMode').querySelectorAll('button').forEach((x) =>
        x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      $('#fxListen').hidden = mode === 'manual';
    });
    $('#fxDebt').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-debt]');
      if (!b) return;
      const on = b.dataset.debt === '1';
      $('#fxDebt').querySelectorAll('button').forEach((x) =>
        x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      $('#fxDebtBox').hidden = !on;
    });
    $('#fxCats').addEventListener('click', (e) => {
      const b = e.target.closest('.chip');
      if (!b) return;
      b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
    });

    $('#fxSave').onclick = async () => {
      const nm = $('#fxName').value.trim();
      const amt = parseAmt($('#fxAmt').value);
      if (!nm) { UI.toast('写个名字', true); return; }
      if (!isFinite(amt) || amt <= 0) { UI.toast('金额不对', true); return; }
      const listen = Array.from($('#fxCats').querySelectorAll('.chip'))
        .filter((b) => b.getAttribute('aria-pressed') === 'true')
        .map((b) => b.dataset.cat);
      if (mode === 'auto' && !listen.length) { UI.toast('自动扣款至少要选一个分类', true); return; }
      const isDebt = $('#fxDebt').querySelector('[data-debt="1"]').getAttribute('aria-pressed') === 'true';
      const payload = {
        name: nm, amount: amt, mode,
        listen: mode === 'auto' ? listen : [],
        day: Number($('#fxDay').value) || 1,
        debtStart: isDebt ? ($('#fxDebtStart').value || '') : '',
        debtEnd: isDebt ? ($('#fxDebtEnd').value || '') : '',
      };
      if (p) Object.assign(p, payload);
      else {
        S.budget.pools.push({
          id: newFixedId(), kind: 'fixed', archived: false,
          created: Math.floor(Date.now() / 1000), ...payload
        });
      }
      await saveBudget(); UI.closeSheet(); UI.renderBudget(); UI.toast('已保存');
    };
    if (p) {
      $('#fxDel').onclick = async () => {
        if (!confirm(`删掉「${p.name}」这条固定支出？\n已经记过的扣款也跟着不再显示。`)) return;
        p.archived = true;
        await saveBudget(); UI.closeSheet(); UI.renderBudget(); UI.toast('已删除');
      };
    }
    $('#fxClose').onclick = UI.closeSheet;
  }

  /* ---------- 固定支出：手动记一次扣款 ---------- */
  function openPaySheet(id) {
    const p = S.budget.pools.find((x) => x.id === id);
    if (!p) return;
    const rows = fxRows(S.month).find((x) => x.id === id);
    const dflt = rows && rows.left > 0 ? rows.left : Number(p.amount) || 0;
    UI.openSheet(`
      <h3>记一次「${UI.esc(p.name)}」扣款</h3>
      <div class="field"><label>金额</label>
        <input id="pyAmt" type="text" inputmode="decimal" value="${dflt}"></div>
      <div class="field"><label>日期</label>
        <input id="pyDate" type="date" value="${todayISO()}"></div>
      <div style="font-size:12px;color:var(--txt3);margin:-4px 0 12px;line-height:1.7">
        预算 ${money(p.amount)}，本月已扣 ${money(rows ? rows.spent : 0)}。<br>
        这里只是标记「这笔钱交出去了」，不会往账本里加记录——想同时记账，去记账页记一笔。
      </div>
      <button class="btn" id="pySave">确认已扣</button>
      <button class="btn ghost" id="pyClose" style="margin-top:9px">取消</button>
    `);
    $('#pySave').onclick = async () => {
      const v = parseAmt($('#pyAmt').value);
      if (!isFinite(v) || v <= 0) { UI.toast('金额不对', true); return; }
      const m = ensureMonth(S.month);
      if (!m.pays[p.id]) m.pays[p.id] = [];
      m.pays[p.id].push({ id: 'pay' + Date.now(), date: $('#pyDate').value || todayISO(), amount: v, note: '' });
      await saveBudget(); UI.closeSheet(); UI.renderBudget(); UI.toast('已记下');
    };
    $('#pyClose').onclick = UI.closeSheet;
  }

  /* ---------- 归属活动：活动多时的全量选择 ---------- */
  function openPoolPicker() {
    const evs = liveEvents();
    UI.openSheet(`
      <h3>这笔算到哪个活动</h3>
      <div class="catrow" data-pick="">
        <span class="cn">不算</span>
        <span class="cc">${S.pool ? '' : '当前'}</span>
      </div>
      ${evs.map((e) => {
        const r = evRows(S.month).find((x) => x.id === e.id);
        return `<div class="catrow" data-pick="${e.id}">
          <span class="cn">${UI.esc(e.name)}</span>
          <span class="cc">${e.date ? e.date.slice(5).replace('-', '/') : '没定日期'} · 余 ${money(r ? r.balance : 0)}</span>
        </div>`;
      }).join('')}
      <button class="btn ghost" id="ppClose" style="margin-top:12px">取消</button>
    `);
    $('#sheetIn').querySelectorAll('[data-pick]').forEach((row) => {
      row.onclick = () => {
        S.pool = row.dataset.pick || '';
        UI.closeSheet();
        UI.renderChips();
      };
    });
    $('#ppClose').onclick = UI.closeSheet;
  }

  /* ---------- 自定义分类 ---------- */
  function openCatSheet() {
    const list = S.customCats || [];
    UI.openSheet(`
      <h3>分类</h3>
      <div style="font-size:11.5px;color:var(--txt3);line-height:1.7;margin:-4px 0 10px">
        内置那 6 个删不掉。下面是你自己加的；删掉之后以前用它的账照旧显示，只是以后选不到了。
      </div>
      <div id="catList">${list.length ? list.map((c) => `
        <div class="catrow">
          <span class="cn">${UI.esc(c)}</span>
          <span class="cc">${catUsage(c)} 笔</span>
          <button class="mini" data-del="${UI.esc(c)}">删</button>
        </div>`).join('') : '<div class="empty" style="padding:8px 0">还没有自定义分类</div>'}
      </div>
      <div class="field" style="margin-top:12px"><label>新增一个</label>
        <input id="catNew" placeholder="比如：宠物 / 健身 / 订阅 / 送礼" maxlength="8"></div>
      <button class="btn" id="catAdd">加进去</button>
      <button class="btn ghost" id="catClose" style="margin-top:9px">完成</button>
    `);
    $('#catAdd').onclick = async () => {
      try {
        const n = await addCat($('#catNew').value);
        S.cat = n;
        UI.renderChips();
        UI.toast('加了「' + n + '」');
        openCatSheet();
      } catch (e) { UI.toast(e.message || '加不了', true); }
    };
    $('#catList').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-del]');
      if (!b) return;
      const name = b.dataset.del;
      const n = catUsage(name);
      if (!confirm(`删掉分类「${name}」？${n ? `\n已经用它记过 ${n} 笔，那些账不会变。` : ''}`)) return;
      await delCat(name);
      if (S.cat === name) S.cat = '吃喝';
      UI.renderChips();
      UI.renderBudget();
      openCatSheet();
      UI.toast('已删除');
    });
    $('#catClose').onclick = UI.closeSheet;
  }

  /* 从钱包直接花一笔：既是钱包支出，也真的进账本（现金才对得上） */
  /** 存一笔：往这个活动里加钱（累加）。要「改成某个数」去「修改」里改。 */
  function openFundEventSheet(id) {
    const e = S.budget.pools.find((p) => p.id === id);
    if (!e) return;
    const row = evRowsOf(id);
    const left = row ? row.need : 0;
    UI.openSheet(`
      <h3>往「${UI.esc(e.name)}」存一笔</h3>
      <div class="field"><label>这一笔存多少</label>
        <input id="pAmt" type="text" inputmode="decimal" value="${left > 0 ? left : ''}"></div>
      <div style="font-size:12px;color:var(--txt3);margin:-4px 0 12px;line-height:1.7">
        已存 ${money(row ? row.funded : 0)} / ${row && !row.exact ? '大概 ' + money(row.lo) + '–' + money(row.hi) : '目标 ' + money(row ? row.hi : 0)}
        ${left > 0 ? `，还差 ${money(left)}` : '，已经够了'}<br>
        这里只是标记「这笔钱我留出来了」，不会改动账本和现金。
      </div>
      <button class="btn" id="pSave">存下</button>
      <button class="btn ghost" id="pClose" style="margin-top:9px">取消</button>
    `);
    $('#pSave').onclick = async () => {
      const v = parseAmt($('#pAmt').value);
      if (!isFinite(v) || v <= 0) { UI.toast('金额不对', true); return; }
      e.funded = r2(Number(e.funded || 0) + v);
      await saveBudget(); UI.closeSheet(); UI.renderBudget(); UI.toast('已存 ' + money(v));
    };
    $('#pClose').onclick = UI.closeSheet;
  }

  function openEventPaySheet(id) {
    const e = S.budget.pools.find((p) => p.id === id);
    if (!e) return;
    const row = evRowsOf(id);
    const cat = S.cat && S.cat !== '收入' ? S.cat : '玩乐';
    UI.openSheet(`
      <h3>从「${UI.esc(e.name)}」花一笔</h3>
      <div class="field"><label>金额</label>
        <input id="qAmt" type="text" inputmode="decimal"></div>
      <div class="field"><label>花在哪（还是照常分类，不影响吃喝统计）</label>
        <select id="qCat">${EXPENSE_CATS.map((c) => `<option ${c === cat ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
      <div class="field"><label>备注</label>
        <input id="qText" placeholder="门票 / 高铁 / 住宿" ></div>
      <div class="field"><label>日期</label>
        <input id="qDate" type="date" value="${todayISO()}"></div>
      <div style="font-size:12px;color:var(--txt3);margin:-4px 0 12px;line-height:1.7">
        会记成一笔账本支出，并打上「${UI.esc(e.name)}」标签。
        现在已存 ${money(row ? row.funded : 0)}、已花 ${money(row ? row.net : 0)}，
        余额 ${money(row ? row.balance : 0)}。
      </div>
      <button class="btn" id="qSave">记下并扣钱包</button>
      <button class="btn ghost" id="qClose" style="margin-top:9px">取消</button>
    `);
    $('#qSave').onclick = async () => {
      const v = parseAmt($('#qAmt').value);
      if (!isFinite(v) || v <= 0) { UI.toast('金额不对', true); return; }
      await addRecord({
        date: $('#qDate').value || todayISO(),
        text: $('#qText').value,
        amount: -v,
        cat: $('#qCat').value,
        pool: id
      });
      UI.closeSheet(); UI.renderAll(); UI.toast('已记 −' + money(v));
    };
    $('#qClose').onclick = UI.closeSheet;
  }

  function evRowsOf(id) {
    return evRows(S.month).find((x) => x.id === id) || null;
  }

  /* ---------- 绑定 ---------- */
  function bind() {
    $('#signOut').onclick = () => setSign(-1);
    $('#signIn').onclick = () => setSign(1);
    $('#btnAdd').onclick = doAdd;

    // 日期栏：默认今天。想补前几天的账，直接在这里改，不用记完再去明细里翻。
    setDateToday();
    // 用系统日历选完，把显示更新一下（change 和 input 都要听：
    // 桌面会边选边发 input，安卓只在确认时发 change）
    const dEl = $('#inDate');
    if (dEl) { dEl.addEventListener('change', paintDate); dEl.addEventListener('input', paintDate); }
    // 从后台切回来时，如果还停在今天之前的日子，顺手拉回今天 ——
    // 不然挂了一夜，第二天记的账会写到昨天去
    document.addEventListener('visibilitychange', () => {
      const el = $('#inDate');
      if (!document.hidden && el && el.value && el.value < todayISO()) setDateToday();
    });
    $('#amt').addEventListener('keydown', (e) => { if (e.key === 'Enter') doAdd(); });
    $('#note').addEventListener('keydown', (e) => { if (e.key === 'Enter') doAdd(); });

    $('#chips').addEventListener('click', (e) => {
      const b = e.target.closest('.chip');
      if (!b) return;
      if (b.dataset.act === 'cat-manage') { openCatSheet(); return; }
      S.cat = b.dataset.cat;
      if (S.cat !== '退款') S.refundOf = '';
      if (S.cat !== '还欠款') S.repayTarget = '';
      $$('#chips .chip[data-cat]').forEach((c) => c.setAttribute('aria-pressed', c === b ? 'true' : 'false'));
      // 退款和还欠款都是「进钱/不动收支」，但方向不同：退款是正、还款是负
      setSign(S.cat === '收入' || S.cat === '退款' ? 1 : -1);
      UI.renderRepay();
      UI.renderRefund();
    });

    $('#payChips').addEventListener('click', (e) => {
      const b = e.target.closest('.chip');
      if (!b) return;
      S.payWith = b.dataset.pay;
      $$('#payChips .chip').forEach((c) => c.setAttribute('aria-pressed', c === b ? 'true' : 'false'));
      UI.renderCreditDue();
    });

    $('#repayChips').addEventListener('click', (e) => {
      const b = e.target.closest('.chip');
      if (!b) return;
      S.repayTarget = b.dataset.repay || '';
      $$('#repayChips .chip').forEach((c) => c.setAttribute('aria-pressed', c === b ? 'true' : 'false'));
    });

    $('#refundChips').addEventListener('click', (e) => {
      const b = e.target.closest('.chip');
      if (!b) return;
      if (b.dataset.refund === '__more') { openRefundPicker(); return; }
      S.refundOf = b.dataset.refund || '';
      $$('#refundChips .chip').forEach((c) => c.setAttribute('aria-pressed', c === b ? 'true' : 'false'));
    });

    $('#poolChips').addEventListener('click', (e) => {
      const b = e.target.closest('.chip');
      if (!b) return;
      if (b.dataset.pool === '__more') { openPoolPicker(); return; }
      S.pool = b.dataset.pool || '';
      $$('#poolChips .chip').forEach((c) => c.setAttribute('aria-pressed', c === b ? 'true' : 'false'));
    });

    $('#dayList').addEventListener('click', (e) => {
      if (e.target.closest('[data-act="go-import"]')) { pickImport(); return; }
      const row = e.target.closest('.row');
      if (row) openEdit(row.dataset.id);
    });

    $('#mPrev').onclick = () => shiftMonth(-1);
    $('#mNext').onclick = () => shiftMonth(1);

    $$('.nav button').forEach((b) => { b.onclick = () => UI.switchView(b.dataset.v); });

    // 图表分组与排序
    applyChartLayout();
    $('#btnArrange').onclick = () => setArranging(!arranging);

    // 图表卡片折叠：整行标题可点，状态记到 kv，重开 App 保持
    applyFolds();
    $('#view-charts').addEventListener('click', (e) => {
      // 播放按钮要在这里拦：K 线卡是动态挂进分组的，
      // bind() 跑的时候按钮还不在 DOM 里，直接绑会绑到 null 上（静默失效）。
      const playBtn = e.target.closest('#btnKlPlay');
      if (playBtn) { toggleKlPlay(); return; }
      if (e.target.closest('#btnStPlay')) {
        if (KLAnim.running()) { UI.stopPlay(); UI.renderStockTop(false); }
        else UI.startStockPlay();
        return;
      }
      if (arrangeClick(e)) return;
      if (arranging) return;
      const h = e.target.closest('.card-h');
      if (!h) return;
      const card = h.parentElement;
      if (!card || !card.classList.contains('fold')) return;
      const closed = card.classList.toggle('closed');
      const key = card.dataset.fold;
      if (key) { S.folds[key] = !closed; DB.kvSet('folds', S.folds); }
      if (!closed) UI.renderCharts();
    });

    $('#kpiTotal').onclick = openFundSheet;
    $('#kpiCash').onclick = openFundSheet;

    // 预算 · 固定支出
    $('#bgFixed').addEventListener('click', async (e) => {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const { act, id } = el.dataset;
      // 明细折叠区里的三个动作，先处理掉
      if (act === 'fx-list') { UI.toggleFxList(id); UI.renderBudget(); return; }
      if (act === 'fx-del-rec') {
        // 只解除这笔和「这张预算卡」的关联 —— **不删账目**。
        // 账还在账本里、现金不变，只是不再算进这张卡的已花。
        const rr = liveRecords().find((r) => r.id === id);
        const p = S.budget.pools.find((x) => x.id === el.dataset.pool);
        if (!rr || !p) return;
        if (!confirm(`把「${rr.text || rr.cat}」这笔 ${money(Math.abs(rr.amount))} 从「${p.name}」里移出？\n\n账目还是留在账本里、不会删；只是不再算进这张预算。`)) return;
        p.skip = Array.isArray(p.skip) ? p.skip : [];
        if (!p.skip.includes(id)) p.skip.push(id);
        await saveBudget(); UI.renderBudget();
        UI.toast('已从本预算移除，账目还在');
        return;
      }
      if (act === 'fx-restore') {
        const p = S.budget.pools.find((x) => x.id === id);
        if (!p || !Array.isArray(p.skip) || !p.skip.length) return;
        p.skip = [];
        await saveBudget(); UI.renderBudget();
        UI.toast('已恢复全部');
        return;
      }
      if (act === 'fx-del-pay') {
        const m = ensureMonth(S.month);
        const arr = (m.pays && m.pays[id]) || [];
        const k = Number(el.dataset.i);
        if (!arr[k]) return;
        if (!confirm(`删掉这笔 ${money(Math.abs(arr[k].amount))} 的扣款记录？`)) return;
        arr.splice(k, 1);
        await saveBudget(); UI.renderBudget(); UI.toast('已删掉');
        return;
      }
      if (act === 'fx-edit') {
        const p = S.budget.pools.find((x) => x.id === id);
        if (p) openFixedSheet(p);
      }
      if (act === 'fx-pay') openPaySheet(id);
      if (act === 'fx-undo') {
        const m = ensureMonth(S.month);
        const arr = (m.pays && m.pays[id]) || [];
        if (!arr.length) return;
        if (!confirm('撤销本月最后一次扣款记录？')) return;
        arr.pop();
        await saveBudget(); UI.renderBudget(); UI.toast('已撤销');
      }
    });
    $('#btnAddFixed').onclick = () => openFixedSheet(null);
    $('#btnAddDebt').onclick = () => openDebtOpSheet(null, '借出', null);
    $('#btnDebtQuick').onclick = () => {
      const rows = contactRows({ includeSettled: S.debtAutoArchive === false });
      if (!rows.length) { openDebtOpSheet(null, '借出', null); return; }
      UI.openSheet(`
        <h3>借钱 / 还钱</h3>
        <button class="btn" id="dqNew">＋ 新的借款 / 借出</button>
        <div style="font-size:11.5px;color:var(--txt3);margin:14px 0 4px">按对象 · 还没结清的</div>
        ${rows.map((c) => {
          const bits = [];
          if (c.owed > 0) bits.push(`<span style="color:#2563eb">待收 ${money(c.owed)}</span>`);
          if (c.owe > 0) bits.push(`<span style="color:var(--red)">待还 ${money(c.owe)}</span>`);
          if (c.done) bits.push('<span style="color:var(--txt3)">已结清</span>');
          return `<div class="dq-row" data-contact="${c.id}">
            <span class="dq-nm">${UI.esc(c.name)}</span>
            <span class="dq-am">${bits.join(' · ')}</span>
            <span class="dq-act">查看</span>
          </div>`;
        }).join('')}
        <label class="dq-opt"><input type="checkbox" id="dqAutoDel" ${S.debtAutoDelete === true ? 'checked' : ''}> 结清后自动删除条目（明细也不留）</label>
        <button class="btn ghost" id="dqClose" style="margin-top:12px">取消</button>
      `);
      $('#dqNew').onclick = () => openDebtOpSheet(null, '借出', null);
      $('#dqClose').onclick = UI.closeSheet;
      $$('#sheetIn [data-contact]').forEach((el) => {
        el.onclick = () => openDebtContactSheet(el.dataset.contact);
      });
      const cb = $('#dqAutoDel');
      if (cb) cb.onchange = async () => {
        S.debtAutoDelete = cb.checked === true;
        await DB.kvSet('debtAutoDelete', S.debtAutoDelete);
        UI.toast(S.debtAutoDelete ? '已开启：结清后自动删除条目' : '已关闭：结清后保留明细');
      };
    };
    $('#bgDebts').addEventListener('click', async (e) => {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const { act, id } = el.dataset;
      if (act === 'debt-list') { UI.toggleDebtList(id); UI.renderBudget(); return; }
      if (act === 'debt-open') { openDebtContactSheet(id); return; }
      if (act === 'debt-new') { openDebtOpSheet(id, el.dataset.kind || '借出', null); return; }
      if (act === 'debt-repay') { openDebtSettleSheet(id, el.dataset.kind || '收回'); return; }
      if (act === 'debt-edit') { openDebtContactEditSheet(id); return; }
      if (act === 'debtop-edit') {
        const r = S.records.find((x) => x.id === id);
        if (r) openDebtOpSheet(r.debtContactId || el.dataset.cid, r.debtKind || '借出', r);
        return;
      }
      if (act === 'debtop-del') {
        const r = S.records.find((x) => x.id === id);
        if (!r) return;
        if (!confirm('删除这笔「' + (r.text || '负债') + '」？\n\n现金和对象余额会一起改回来。')) return;
        await deleteRecord(id);
        await settleContactIfNeeded(r.debtContactId || '');
        await loadAll();
        UI.renderAll();
        UI.toast('已删除');
      }
    });
    // 空状态里那个「填固定支出」按钮
    $('#bgAllPlan').addEventListener('click', (e) => {
      if (e.target.closest('[data-act="go-fixed"]')) openFixedSheet(null);
    });
    $('#bgEvents').addEventListener('click', async (e) => {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const { act, id } = el.dataset;
      // 这三件事不走 pool 查找：ev-rec 的 id 是记录，不是活动
      if (act === 'ev-list') { UI.toggleEvList(id); UI.renderBudget(); return; }
      if (act === 'ev-rec') { openEdit(id); return; }
      const p = S.budget.pools.find((x) => x.id === id);
      if (act === 'ev-fund') openFundEventSheet(id);
      if (act === 'ev-pay') openEventPaySheet(id);
      if (act === 'ev-edit') openEventSheet(p);
      if (act === 'ev-archive') {
        // 结束 = 归档。数据全留着，只是不再占现金、不再出现在「算到」的选择里。
        const row = evRows(S.month, true).find((x) => x.id === p.id);
        const bal = row ? row.balance : 0;
        const extra = bal > 0
          ? `\n\n活动里还剩 ${bal.toFixed(2)} 元，结束之后这笔钱会回到可用现金。`
          : '';
        if (!confirm(`结束「${p.name}」？\n\n明细都保留，活动会移到列表底部、灰着显示。随时可以恢复。${extra}`)) return;
        p.archived = true;
        await saveBudget(); UI.renderBudget(); UI.toast('已结束，可在列表底部恢复');
      }
      if (act === 'ev-restore') {
        p.archived = false;
        await saveBudget(); UI.renderBudget(); UI.toast('已恢复');
      }
      if (act === 'ev-del') {
        // 删除 = 连明细一起删。
        // 这两件事必须一起做 —— 以前只把活动标成归档，明细还挂在半空，
        // 归属栏里只剩一个名字，看不出它属于谁。
        const rs = liveRecords().filter((r) => r.pool === p.id);
        const sum = rs.reduce((a, r) => a + Math.abs(r.amount), 0);
        const msg = rs.length
          ? `删掉「${p.name}」？\n\n它下面的 ${rs.length} 笔明细会一起删掉，共 ${sum.toFixed(2)} 元。删了找不回来。`
          : `删掉「${p.name}」？`;
        if (!confirm(msg)) return;
        for (const r of rs) await deleteRecord(r.id);
        // 月份里的「已完成」标记也一并清掉，不然会留个指向不存在活动的 id
        for (const m of Object.values(S.budget.months || {})) {
          if (Array.isArray(m.eventDone)) m.eventDone = m.eventDone.filter((x) => x !== p.id);
        }
        S.budget.pools = S.budget.pools.filter((x) => x.id !== p.id);
        await saveBudget(); UI.renderBudget();
        UI.toast(rs.length ? `已删掉活动 + ${rs.length} 笔明细` : '已删掉活动');
      }
    });
    $('#bgIncome').addEventListener('click', async (e) => {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const { act, id } = el.dataset;
      const it = S.budget.income.find((x) => x.id === id);
      if (act === 'inc-ok') {
        if (!it) return;
        // 一次性收入记在它自己那个月，循环收入记在当前查看的月份
        const tgt = it.date ? it.date.slice(0, 7) : S.month;
        const m = ensureMonth(tgt);
        const amt = Number(it.amount) || 0;
        // 手动确认要真的落到账本里：不然现金不动，只有预算页「看见」这笔钱
        let recId = '';
        if (amt > 0) {
          const rec = await addRecord({
            date: todayISO(),
            text: it.name,
            amount: Math.abs(amt),
            cat: '收入'
          });
          recId = rec.id;
        }
        m.incomeDone[id] = { date: todayISO(), amount: amt, recId };
        await saveBudget(); UI.renderAll();
        UI.toast(amt > 0 ? '已记到账 ' + money(amt) + '，账本也记了一笔' : '已记到账');
      }
      if (act === 'inc-undo') {
        if (!it) return;
        const tgt = it.date ? it.date.slice(0, 7) : S.month;
        const m = ensureMonth(tgt);
        const done = m.incomeDone[id];
        if (!done) return;
        if (!confirm('撤销「已到账」？' + (done.recId ? '\n账本里那笔记录也会一起删掉。' : ''))) return;
        if (done.recId) await deleteRecord(done.recId);
        delete m.incomeDone[id];
        await saveBudget(); UI.renderAll(); UI.toast('已撤销');
      }
      if (act === 'inc-edit') openIncomeSheet(it);
      if (act === 'inc-del') {
        if (!it) return;
        if (!confirm(`删掉收入项「${it.name}」？`)) return;
        S.budget.income = S.budget.income.filter((x) => x.id !== id);
        await saveBudget(); UI.renderBudget(); UI.toast('已删除');
      }
    });
    $('#btnAddEvent').onclick = () => openEventSheet(null);
    $('#btnAddIncome').onclick = () => openIncomeSheet(null);

    // 设置
    $('#setFund').onclick = openFundSheet;
    $('#setOpening').onclick = openOpeningSheet;
    $('#setTerms').onclick = openTermsSheet;
    $('#setUpdate').onclick = openUpdateSheet;
    $('#setSms').onclick = openSmsSettings;
    $('#setLog').onclick = openLogSheet;
    const fbEl = $('#setFeedback');
    if (fbEl) fbEl.onclick = openFeedbackSheet;
    const stEl = $('#setStat');
    if (stEl) {
      stEl.onclick = async () => {
        const on = S.statOn === false;
        S.statOn = on;
        await DB.kvSet('statOn', on);
        UI.renderSettings();
        if (on) { S.lastPing = ''; await DB.kvSet('lastPing', ''); pingStat(); }
        UI.toast(on ? '已开启匿名统计' : '已关闭');
      };
    }

    const daEl = $('#setDebtArchive');
    if (daEl) {
      daEl.onclick = async () => {
        S.debtAutoArchive = S.debtAutoArchive === false;
        await DB.kvSet('debtAutoArchive', S.debtAutoArchive);
        UI.renderSettings(); UI.renderAll();
        UI.toast(S.debtAutoArchive ? '已开启：结清后自动隐藏' : '已关闭：已结清也保留显示');
      };
    }
    const ddEl = $('#setDebtAutoDel');
    if (ddEl) {
      ddEl.onclick = async () => {
        S.debtAutoDelete = S.debtAutoDelete !== true;
        await DB.kvSet('debtAutoDelete', S.debtAutoDelete);
        UI.renderSettings();
        UI.toast(S.debtAutoDelete ? '已开启：结清后自动删除条目' : '已关闭：结清后保留明细');
      };
    }
    const lkEl = $('#setLook');
    if (lkEl) lkEl.onclick = openLookSheet;

    const mEl = $('#setMode');
    if (mEl) {
      const paintMode = () => {
        const d = $('#setModeD');
        if (d) d.textContent = S.mode === 'stock' ? '炒股模式 · 已开' : '普通';
      };
      paintMode();
      mEl.onclick = () => {
        UI.openSheet(`
          <h3>显示模式</h3>
          <div class="sm" style="color:var(--txt3);line-height:1.7;margin:-4px 0 12px">
            炒股模式只是换个看法：K 线和资产状况放首页、自动播一遍，
            其余图表照旧折叠在下面。数据、口径、统计方式全都一样。
          </div>
          <div class="dq-row" data-mode="normal">
            <span class="dq-nm">普通</span>
            <span class="dq-act">${S.mode !== 'stock' ? '当前' : ''}</span>
          </div>
          <div class="dq-row" data-mode="stock">
            <span class="dq-nm">炒股模式（伪）</span>
            <span class="dq-act">${S.mode === 'stock' ? '当前' : ''}</span>
          </div>
          <button class="btn ghost" id="modeCancel" style="margin-top:10px">取消</button>
        `);
        $('#modeCancel').onclick = UI.closeSheet;
        $$('#sheetIn [data-mode]').forEach((el) => {
          el.onclick = async () => {
            UI.closeSheet();
            await setMode(el.dataset.mode);
            paintMode();
          };
        });
      };
    }
    $('#smsOpen').onclick = openSmsSheet;
    $('#setSetup').onclick = () => {
      if (!confirm('重新过一遍初始化设置？\n不会动已有的记录，只是再问一遍起点和每月固定收支。')) return;
      Setup.open({ onImport: pickImport });
    };
    $('#setExportSync').onclick = async () => { await exportSync(); UI.toast('同步包已生成'); };
    $('#setExportCsv').onclick = async () => { await exportCSV(); UI.toast('CSV 已导出'); };
    const aiEl = $('#setExportAI');
    if (aiEl) aiEl.onclick = async () => { await exportForAI(); UI.toast('数据包已导出'); };
    $('#setBackup').onclick = async () => { await exportBackup(); UI.toast('备份已导出'); };
    $('#setImport').onclick = pickImport;
    $('#setWipe').onclick = async () => {
      if (!confirm('清空本机全部数据？\n清完会重新从内置数据加载。')) return;
      if (!confirm('再确认一次：这个操作不可撤销。')) return;
      await DB.wipe();
      location.reload();
    };

    // 抽屉遮罩
    $('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') UI.closeSheet(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') UI.closeSheet(); });

    // 拖拽/下拉刷新抑制
    document.addEventListener('touchmove', (e) => {
      if (e.touches.length > 1) e.preventDefault();
    }, { passive: false });
  }

  /* ---------- 短信自动记账 ---------- */
  let smsDiag = null;
  async function refreshSms() {
    S.smsOn = await Sms.isOn();
    if (!S.smsOn || !Sms.available()) { smsDiag = null; return 0; }
    const r = await Sms.pullVerbose();
    smsDiag = r;
    if (r.added > 0) { UI.renderSmsBanner(); UI.toast(`自动认出 ${r.added} 笔`); }
    return r.added || 0;
  }

  // App 在前台时每 20 秒看一次，不然短信来了没反应
  let smsTimer = null;
  function startSmsWatch() {
    if (smsTimer) return;
    smsTimer = setInterval(async () => {
      if (document.hidden || !S.smsOn) return;
      const n = await refreshSms();
      if (n > 0) UI.renderAll();
    }, 20000);
  }

  function openSmsSheet() {
    Sms.pending().then((list) => {
      if (!list.length) { UI.toast('没有待确认的'); return; }
      const cats = CATS.filter((c) => c !== '收入');
      UI.openSheet(`
        <h3>待确认</h3>
        <div class="sm" style="color:var(--txt3);margin:-4px 0 10px;line-height:1.6">
          金额和日期已经填好了，改一下备注、选个分类就记下。
        </div>
        <div id="smsList" style="max-height:58vh;overflow:auto">
          ${list.map((r) => `
            <div class="sms-item" data-id="${r.id}">
              <div class="sms-top">
                ${r.source ? `<span class="sms-src">${UI.esc(r.source)}</span>` : ''}
                <span class="sms-amt" style="color:${r.dir === 'out' ? 'var(--red)' : 'var(--accent)'}">${r.dir === 'out' ? '−' : '+'}${money2(r.amount)}</span>
                <span class="sms-meta">${UI.esc(r.date)}${r.card ? ' · ' + UI.esc(r.card) : ''}</span>
              </div>
              ${r.dir === 'out' ? `
              <div class="sms-pay">
                <span class="sms-pay-lb">用</span>
                ${PAY_WAYS.map((w) => `<button class="chip sms-pay-chip" data-id="${r.id}" data-pay="${w}"
                   aria-pressed="${(r.payWith || '银行卡') === w}">${w}</button>`).join('')}
              </div>` : ''}
              <input class="sms-note-input" data-id="${r.id}" value=""
                     placeholder="＋ 点这里写备注（商户名、买了什么）">
              <div class="sms-cats">
                ${r.dir === 'in'
                  ? `<button class="chip" data-cat="收入">记入收入</button>
                     <button class="chip" data-cat="退款">退款</button>`
                  : cats.filter((c) => c !== '退款' && c !== '还欠款').map((c) => `<button class="chip" data-cat="${c}">${c}</button>`).join('')}
                ${r.dir === 'out' ? '<button class="chip" data-cat="还欠款" style="color:var(--amber)">还欠款</button>' : ''}
                <button class="chip" data-skip="1" style="opacity:.55">不算</button>
              </div>
            </div>`).join('')}
        </div>
        <button class="btn ghost" id="smsClose" style="margin-top:10px">关闭</button>
      `);
      $('#smsClose').onclick = UI.closeSheet;
      $('#smsList').addEventListener('click', async (e) => {
        // 先处理付款方式的切换，它不触发确认
        const payChip = e.target.closest('.sms-pay-chip');
        if (payChip) {
          const pid = payChip.dataset.id;
          const it = list.find((x) => x.id === pid);
          if (it) {
            it.payWith = payChip.dataset.pay;
            const box = payChip.parentElement;
            box.querySelectorAll('.sms-pay-chip').forEach((c) =>
              c.setAttribute('aria-pressed', c === payChip ? 'true' : 'false'));
          }
          return;
        }
        const chip = e.target.closest('.chip');
        if (!chip) return;
        const wrap = chip.closest('.sms-item');
        const id = wrap.dataset.id;
        const row = list.find((x) => x.id === id);
        if (!row) return;
        const noteEl = wrap.querySelector('.sms-note-input');
        const note = noteEl ? noteEl.value : '';
        const pay = row.payWith || '银行卡';
        wrap.style.opacity = '.4';
        if (chip.dataset.skip) { await Sms.remove(id); }
        else if (chip.dataset.cat === '退款') {
          pickRefundFor(row, note, pay);
          return;
        }
        else if (chip.dataset.cat === '还欠款') {
          pickRepayFor(row, note);
          return;
        }
        else { await Sms.confirm(row, chip.dataset.cat, '', note, pay); }
        wrap.remove();
        await loadAll();
        UI.renderAll();
        if (!$('#smsList').children.length) { UI.closeSheet(); UI.toast('都处理完了'); }
      });
    });
  }

  async function openSmsSettings() {
    const hasNotify = Sms.notifyAvailable();
    // 开关状态和系统授权是两回事，必须分开查 —— 否则会显示「已开启」但其实拿不到通知
    const notifyOk = hasNotify ? await Sms.notifyAccess() : false;
    const on = S.smsOn === true;

    const diagHtml = () => {
      if (!smsDiag) return '';
      return `<div class="sms-diag">${smsDiag.steps.map((x) => `<div>${UI.esc(x)}</div>`).join('')}${
        (smsDiag.bankItems || []).length
          ? `<div style="margin-top:6px">搜到的银行类：<br>${smsDiag.bankItems.map((x) => UI.esc(x)).join('<br>')}</div>`
          : ''
      }</div>`;
    };

    // ① 系统没给通知使用权：先解决这个
    const paintGuide = () => {
      UI.openSheet(`
        <h3>还差一步：通知使用权</h3>
        <div class="sm" style="color:var(--txt2);line-height:1.8;font-size:12.5px;margin-bottom:14px">
          App 要读通知栏，得在系统里手动给它开权限 —— 这个没有弹窗，只能自己去勾。
        </div>
        <div class="sms-steps">
          <div><b>1</b> 点下面的「去开启」</div>
          <div><b>2</b> 在列表里找到「老实记账很枯燥吧」</div>
          <div><b>3</b> 把右边的开关打开</div>
          <div><b>4</b> 返回这里，点「我已经开好了」</div>
        </div>
        <button class="btn" id="autoGo" style="margin-top:14px">去开启</button>
        <button class="btn ghost" id="autoDone" style="margin-top:9px">我已经开好了</button>
        <button class="btn ghost" id="autoCancel" style="margin-top:9px">取消</button>
      `);
      $('#autoCancel').onclick = UI.closeSheet;
      $('#autoGo').onclick = async () => {
        const ok = await Sms.openNotifySettings();
        if (!ok) UI.toast('打不开，请手动到「设置 → 通知与控制中心 → 通知使用权」');
      };
      $('#autoDone').onclick = async () => {
        const ok = await Sms.notifyAccess();
        if (!ok) { UI.toast('系统里还没勾上，找到「老实记账很枯燥吧」打开它'); return; }
        await Sms.setOn(true);
        S.smsOn = true;
        UI.closeSheet();
        const n = await refreshSms();
        UI.renderAll();
        UI.toast(n > 0 ? `已开启，认出 ${n} 笔` : '已开启，等下一笔消费');
      };
    };

    // ② 系统给了权限，但开关没开
    const paintReady = () => {
      UI.openSheet(`
        <h3>自动记账</h3>
        <div class="sm" style="color:var(--accent);line-height:1.8;font-size:12.5px;margin-bottom:10px">
          通知使用权已就绪。
        </div>
        <div class="sm" style="color:var(--txt2);line-height:1.8;font-size:12.5px;margin-bottom:14px">
          打开后，银行短信弹出来的那条通知、以及银行 App 自己的到账提醒，
          会被认出「花了多少、哪张卡、什么时间」，放进待确认。
          <br><br>
          · 不会自动入账 —— 通知里没有商户名，分类得你确认<br>
          · 只认跟钱有关的通知，微信聊天不会被读<br>
          · 微信零钱 / 支付宝余额 / 花呗不产生银行通知，认不到
        </div>
        <button class="btn" id="autoOn">打开自动记账</button>
        <button class="btn ghost" id="autoCancel" style="margin-top:9px">取消</button>
      `);
      $('#autoCancel').onclick = UI.closeSheet;
      $('#autoOn').onclick = async () => {
        await Sms.setOn(true);
        S.smsOn = true;
        UI.closeSheet();
        const n = await refreshSms();
        UI.renderAll();
        UI.toast(n > 0 ? `已开启，认出 ${n} 笔` : '已开启，等下一笔消费');
      };
    };

    // ③ 都好了
    const paintOn = () => {
      UI.openSheet(`
        <h3>自动记账</h3>
        <div class="sm" style="color:var(--txt2);line-height:1.8;font-size:12.5px;margin-bottom:8px">
          已开启。银行通知进来后会出现在记账页顶部的待确认里。
        </div>
        <div class="sm" style="color:var(--txt3);line-height:1.8;font-size:12px;margin-bottom:12px">
          · 不会自动入账，分类要你点一下<br>
          · 微信零钱 / 支付宝余额 / 花呗不产生银行通知，认不到<br>
          · 如果短信库读不全，去系统权限里把「通知类短信」也打开
        </div>
        <div id="smsDiagBox">${diagHtml()}</div>
        <button class="btn ghost" id="autoRefresh">检查一次并看诊断</button>
        <button class="btn danger" id="autoOff" style="margin-top:9px">关闭自动记账</button>
        <button class="btn ghost" id="autoCancel2" style="margin-top:9px">关闭</button>
      `);
      $('#autoCancel2').onclick = UI.closeSheet;
      if (!smsDiag) {
        refreshSms().then(() => {
          const box = $('#smsDiagBox');
          if (box) box.innerHTML = diagHtml();
        }).catch(() => {});
      }
      $('#autoRefresh').onclick = async () => {
        $('#autoRefresh').disabled = true;
        smsDiag = null;
        const n = await refreshSms();
        UI.renderAll();
        $('#smsDiagBox').innerHTML = diagHtml();
        $('#autoRefresh').disabled = false;
        if (n > 0) UI.toast(`认出 ${n} 笔`);
      };
      $('#autoOff').onclick = async () => {
        await Sms.setOn(false);
        S.smsOn = false;
        UI.closeSheet(); UI.renderAll();
        UI.toast('已关闭');
      };
    };

    if (!notifyOk) paintGuide();
    else if (!on) paintReady();
    else paintOn();
  }

  /* ---------- 本月 K 线播放 ---------- */
  function toggleKlPlay() {
    const btn = $('#btnKlPlay');
    if (KLAnim.running()) {
      KLAnim.stop();
      if (btn) { btn.textContent = '▶'; btn.classList.remove('on'); }
      return;
    }
    const cv = $('#cKl');
    if (!cv) return;
    // 折叠着就先展开，不然画在隐藏的画布上，看不到
    const card = cv.closest('.card');
    if (card && card.classList.contains('closed')) {
      card.classList.remove('closed');
      if (card.dataset.fold) { S.folds[card.dataset.fold] = true; DB.kvSet('folds', S.folds); }
      UI.renderCharts();
    }
    if (btn) { btn.textContent = '■'; btn.classList.add('on'); }
    const note = $('#chKlNote');
    const res = KLAnim.play([{ canvas: cv, kind: 'kline' }],
      (k, total) => { if (note) note.textContent = k + ' / ' + total + ' 笔'; },
      (round, finished) => {
        if (finished) {                       // 不循环时收尾
          if (btn) { btn.textContent = '▶'; btn.classList.remove('on'); }
          UI.renderAll();
        }
      });
    if (!res.ok) {
      UI.toast(res.msg || '这个月还没有记录');
      if (btn) { btn.textContent = '▶'; btn.classList.remove('on'); }
    }
  }

  /* ---------- 炒股模式说明（首次进入弹一次） ---------- */
  function openStockGuide() {
    UI.openSheet(`
      <h3>这是你的「行情」</h3>
      <div class="sm" style="color:var(--txt3);line-height:1.75;margin:-4px 0 12px">
        炒股模式只是换个看法 —— 把你的收支画成 K 线。数据、记账方式一点没变。
      </div>

      <svg viewBox="0 0 320 128" style="width:100%;height:auto;margin:2px 0 6px">
        <!-- 第一根：涨 -->
        <line x1="58" y1="22" x2="58" y2="96" stroke="#dc2626" stroke-width="1.6"/>
        <rect x="48" y="38" width="20" height="40" fill="#dc2626"/>
        <!-- 第二根：跌 -->
        <line x1="130" y1="40" x2="130" y2="112" stroke="#0f766e" stroke-width="1.6"/>
        <rect x="120" y="54" width="20" height="44" fill="#0f766e"/>
        <!-- 第三根：涨 -->
        <line x1="202" y1="14" x2="202" y2="78" stroke="#dc2626" stroke-width="1.6"/>
        <rect x="192" y="30" width="20" height="34" fill="#dc2626"/>

        <!-- 标注 -->
        <line x1="140" y1="76" x2="170" y2="76" stroke="#a89f96" stroke-width="1" stroke-dasharray="3 3"/>
        <text x="176" y="79" font-size="9.5" fill="#8a8179">粗的 = 当天净变化</text>
        <line x1="135" y1="40" x2="170" y2="30" stroke="#a89f96" stroke-width="1" stroke-dasharray="3 3"/>
        <text x="176" y="32" font-size="9.5" fill="#8a8179">细线 = 当天最高 / 最低</text>

        <text x="30" y="120" font-size="10" fill="#dc2626">涨</text>
        <text x="102" y="120" font-size="10" fill="#0f766e">跌</text>
        <text x="174" y="120" font-size="10" fill="#dc2626">涨</text>
        <text x="4" y="14" font-size="9.5" fill="#a89f96">一天一根</text>
      </svg>

      <div class="su-flow" style="margin-top:4px">
        <div class="su-f"><b>红 = 涨</b><span>这天的收入比支出多，余额往上走</span></div>
        <div class="su-f"><b>绿 = 跌</b><span>这天花得比进的多，余额往下掉</span></div>
        <div class="su-f"><b>一根 = 一天</b><span>横轴是日期，越往右越近</span></div>
        <div class="su-f"><b>▶ 播放</b><span>按每笔记录的时间顺序，一笔一笔重画一遍，能看清钱是怎么一点点花掉的</span></div>
      </div>

      <div class="sm" style="color:var(--txt3);line-height:1.7;margin:10px 0 0">
        播放速度和背景图都在「设置 → 背景与播放」里调。<br>
        下面那些卡片是原来的图表，点标题就能展开。
      </div>

      <button class="btn" id="sgDone" style="margin-top:14px">知道了</button>
    `);
    $('#sgDone').onclick = async () => {
      try { await DB.kvSet('stockGuide', true); } catch (e) {}
      UI.closeSheet();
    };
  }

  /* ---------- 背景与播放设置 ---------- */
  function openLookSheet() {
    // 半屏面板 + 先跳到图表页：上半屏得能看见真实效果，不然全是盲调
    const backTo = S.view;
    // 背景只在炒股模式下显示，先临时开一下外观（不改 S.mode，关掉就还原）
    UI.setPreviewBg(true);
    UI.switchView('charts');
    UI.stopPlay();

    const cur = () => ({
      ms: Number(S.animMs) || 150,
      loop: S.animLoop !== false,
      src: S.bgSrc === 'custom',
      size: Number(S.bgSize) ?? 78,
      x: Number(S.bgX) ?? 100,
      y: Number(S.bgY) ?? 82,
      op: Number(S.bgOpacity) ?? 26,
    });

    const row = (id, label, min, max, val, unit) => `
      <div class="lk-row">
        <span class="lk-lb">${label}</span>
        <input id="${id}" type="range" min="${min}" max="${max}" step="1" value="${val}">
        <span class="lk-vl" id="${id}V">${val}${unit}</span>
      </div>`;

    const paint = () => {
      const c = cur();
      const est = KLAnim.estimate();
      const setT = (id, t) => { const e = $('#' + id + 'V'); if (e) e.textContent = t; };
      setT('lkSpeed', (c.ms / 1000).toFixed(2) + ' 秒/笔');
      setT('lkSize', c.size + '%');
      setT('lkX', c.x + '%');
      setT('lkY', c.y + '%');
      setT('lkOp', c.op + '%');
      const s1 = $('#lkSum');
      if (s1) s1.textContent = `本月 ${est.n} 笔，一轮约 ${(c.ms * est.n / 1000).toFixed(1)} 秒`
        + (c.loop ? ' · 播完循环' : ' · 只播一次');
    };

    UI.openSheet(`
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
        <h3 style="margin:0;flex:1">背景与播放</h3>
        <button class="mini" id="lkFold">收起看效果</button>
      </div>
      <div class="sm" id="lkSum" style="color:var(--txt3);margin:6px 0 10px"></div>

      <div class="lk-row">
        <span class="lk-lb">背景图</span>
        <div class="seg" id="lkSrc" style="flex:1">
          <button data-src="" aria-pressed="${!cur().src}">内置</button>
          <button data-src="custom" aria-pressed="${cur().src}">自己选</button>
        </div>
      </div>
      <input id="lkFile" type="file" accept="image/*" style="display:none">

      ${row('lkSize', '大小', 20, 140, cur().size, '%')}
      ${row('lkX', '左右', 0, 100, cur().x, '%')}
      ${row('lkY', '上下', 0, 100, cur().y, '%')}
      ${row('lkOp', '透明', 0, 100, cur().op, '%')}

      <div class="lk-row" style="margin-top:6px">
        <span class="lk-lb">播放</span>
        <div class="seg" id="lkLoop" style="flex:1">
          <button data-loop="1" aria-pressed="${cur().loop}">循环</button>
          <button data-loop="0" aria-pressed="${!cur().loop}">播一次</button>
        </div>
      </div>
      ${row('lkSpeed', '速度', 40, 500, cur().ms, ' ms')}

      <div class="acts" style="margin-top:12px">
        <button class="btn pri" id="lkDone">好了</button>
        <button class="btn ghost" id="lkReset">默认</button>
      </div>
    `, { half: true });

    paint();

    const saveLook = () => DB.kvSet('look', {
      animMs: S.animMs, animLoop: S.animLoop, bgSrc: S.bgSrc, bgImage: S.bgImage,
      bgSize: S.bgSize, bgX: S.bgX, bgY: S.bgY, bgOpacity: S.bgOpacity,
    });

    // 拖的时候立刻改，松手才落盘（避免每帧写一次 IndexedDB）
    const bind = (id, key) => {
      const el = $('#' + id);
      if (!el) return;
      el.oninput = (e) => { S[key] = Number(e.target.value); UI.applyBg(); paint(); };
      el.onchange = () => saveLook();
    };
    bind('lkSize', 'bgSize');
    bind('lkX', 'bgX');
    bind('lkY', 'bgY');
    bind('lkOp', 'bgOpacity');
    bind('lkSpeed', 'animMs');

    $('#lkSrc').onclick = (e) => {
      const b = e.target.closest('button[data-src]'); if (!b) return;
      if (b.dataset.src === 'custom' && !S.bgImage) { $('#lkFile').click(); return; }
      S.bgSrc = b.dataset.src;
      $$('#lkSrc button').forEach((x) => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      UI.applyBg(); saveLook();
    };
    $('#lkFile').onchange = (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) pickBgImage(f, () => {
        $$('#lkSrc button').forEach((x) => x.setAttribute('aria-pressed', x.dataset.src === 'custom' ? 'true' : 'false'));
      });
    };
    $('#lkLoop').onclick = (e) => {
      const b = e.target.closest('button[data-loop]'); if (!b) return;
      S.animLoop = b.dataset.loop === '1';
      $$('#lkLoop button').forEach((x) => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      paint(); saveLook();
    };

    const close = () => {
      UI.setPreviewBg(false);
      UI.closeSheet();
      UI.switchView(backTo);
    };
    // 面板可以收起来，好让整屏露出背景看效果
    let folded = false;
    $('#lkFold').onclick = () => {
      folded = !folded;
      $('#sheetIn').classList.toggle('folded', folded);
      $('#lkFold').textContent = folded ? '继续调' : '收起看效果';
    };

    $('#lkDone').onclick = close;
    $('#lkReset').onclick = async () => {
      S.animMs = 150; S.animLoop = true; S.bgSrc = ''; S.bgSize = 78;
      S.bgX = 100; S.bgY = 82; S.bgOpacity = 26;
      await saveLook(); UI.applyBg();
      UI.closeSheet(); close();
      UI.toast('已恢复默认');
    };
  }

  /** 读用户选的图 → 缩到 720 宽 → 存 dataURL */
  function pickBgImage(file, onDone) {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = async () => {
        const w = Math.min(720, img.width);
        const h = Math.round(img.height * w / img.width);
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        cv.getContext('2d').drawImage(img, 0, 0, w, h);
        // 压成 jpeg 省空间，背景图带透明也没用（会跟页面混色）
        const data = cv.toDataURL('image/jpeg', 0.82);
        S.bgImage = data; S.bgSrc = 'custom';
        UI.applyBg();
        await DB.kvSet('look', {
          animMs: S.animMs, animLoop: S.animLoop, bgSrc: S.bgSrc, bgImage: S.bgImage,
          bgSize: S.bgSize, bgX: S.bgX, bgY: S.bgY, bgOpacity: S.bgOpacity,
        });
        if (onDone) onDone();
        UI.toast('背景已换 · ' + Math.round(data.length / 1024) + 'KB');
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  /* ---------- 炒股模式 ---------- */
  async function setMode(mode) {
    S.mode = mode;
    await DB.kvSet('mode', mode);
    UI.applyMode();
    if (mode === 'stock') {
      UI.switchView('charts');
      // 第一次进来给一份看图说明；弹了就不再 toast，免得压住内容
      let seen = false;
      try { seen = !!(await DB.kvGet('stockGuide')); } catch (e) {}
      if (!seen) setTimeout(() => openStockGuide(), 450);
      else UI.toast('炒股模式已开 · 图表放首页');
    } else {
      UI.switchView('ledger');
      UI.toast('已切回普通');
    }
  }

  /** 按段比较版本号，供启动时判断内容包是否过期（不依赖 Update 模块） */
  function cmpVerSafe(a, b) {
    const pa = String(a || '0').split('.').map((x) => parseInt(x, 10) || 0);
    const pb = String(b || '0').split('.').map((x) => parseInt(x, 10) || 0);
    const n = Math.max(pa.length, pb.length);
    for (let i = 0; i < n; i++) {
      const d = (pa[i] || 0) - (pb[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }

  /* ---------- 匿名使用统计 ---------- */
  const STAT_URL = 'https://YOUR_BUCKET.cos.ap-beijing.myqcloud.com/stat.gif';

  function randHex(n) {
    const a = new Uint8Array(Math.ceil(n / 2));
    (window.crypto || window.msCrypto).getRandomValues(a);
    return Array.from(a).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, n);
  }

  /**
   * 每天最多上报一次：随机编号 + 版本 + 机型。
   * 没有账目、没有位置、没有账号。关掉开关就完全不上报。
   *
   * 为什么用 GIF：COS 是静态存储，请求一个不存在的文件会 404，
   * 但这次访问会进 COS 的访问日志，统计就是数日志里出现了几个不同的 d。
   */
  async function pingStat(force) {
    try { await pingStatInner(force); }
    catch (e) { Log.write('统计', '出错：' + ((e && e.message) || e)); }
  }

  /**
   * 现在跑的内容版本。
   *
   * 装了热更包 → 是那个包的版本（1.3.6.2）
   * 跑 APK 自带的网页 → 是打包时写进来的 APP_BUILTIN（1.3.6.1）
   *
   * 为什么要单独算：App 版本（APK 的 versionName）和内容版本是两回事，
   * 热更不改 APK，所以只看 App 版本永远看不出「这个人停在第几次热更」。
   */
  async function contentVersion() {
    try {
      const cur = await Update.currentBundle();
      const v = cur && cur.version ? String(cur.version) : '';
      // 插件在「跑内置」时可能报 APK 版本，那个不是内容版本，排除掉
      if (v && v !== 'builtin' && v !== 'default' && v !== Update.localVersion()) return v;
    } catch (e) {}
    return window.APP_BUILTIN || '';
  }

  async function pingStatInner(force) {
    // 自动化测试环境不上报：会污染统计，还会给测试塞一堆预期外的 404
    if (navigator.webdriver) { Log.write('统计', '跳过：自动化环境'); return; }
    if (S.statOn === false) { Log.write('统计', '跳过：开关已关'); return; }
    const today = todayISO();
    if (!force && S.lastPing === today) { Log.write('统计', '跳过：今天已发过'); return; }
    try {
      if (!S.devId) {
        S.devId = randHex(8);
        await DB.kvSet('devId', S.devId);
      }
      S.lastPing = today;
      await DB.kvSet('lastPing', today);
      const cv = await contentVersion();
      // 测试环境在 URL 上挂一个 test=1，服务端一眼就能剔掉，
      // 不用再靠「上报间隔」去猜 —— 那种猜法会误伤重装当天的人。
      //   ① 自动化脚本里设 window.__LEDGER_TEST__ = true
      //   ② 或者在地址后面加 ?test=1
      const isTest = !!(window.__LEDGER_TEST__ || /[?&]test=1/.test(location.search));
      const u = STAT_URL
        + '?d=' + encodeURIComponent(S.devId)
        + '&v=' + encodeURIComponent(Update.localVersion())
        + '&c=' + encodeURIComponent(cv || '-')
        + '&t=' + today
        + (isTest ? '&test=1' : '');
      // 用 <img> 而不是 fetch：WebView 里跨域 fetch 有时会被拦，
      // 图片加载走的是资源通道，不受 CORS 限制，也最容易穿过各种策略。
      // 文件本来就不存在，onerror 是预期结果 —— 请求已经发出去了。
      Log.write('统计', '发起 ' + u.replace('https://', ''));
      await new Promise((resolve) => {
        const img = new Image();
        let done = false;
        const fin = (ok) => {
          if (done) return;
          done = true;
          Log.write('统计', ok ? '已上报 ' + S.devId : '请求发出（404 属正常）' + S.devId);
          resolve();
        };
        img.onload = () => fin(true);
        img.onerror = () => fin(false);
        setTimeout(() => fin(false), 6000);
        img.src = u;
      });
    } catch (e) {}
  }

  /** 首次弹的告知窗。点「不参与」就关掉统计。 */
  /**
   * 网页版进来先敲一下：账只在这个浏览器里。
   *
   * APK 版不用弹 —— 数据在 App 私有目录，卸载才没，边界清楚。
   * 网页版不一样：清一次浏览数据、换个浏览器、重装系统，账就没了，
   * 而且没有任何提示。所以每次进来都提醒一次，直到当天确认过。
   */
  let bkWatch = false;   // 是否已经在盯着 #sheet 的关闭

  async function maybeBackupNotice(retry) {
    if (navigator.webdriver) return;
    if (isNative()) return;                    // 只有网页版需要
    // 还在初始化引导里就再等等 —— 那时候叠一个弹窗上去会挡住用户的第一次操作。
    // 注意不能直接 return：定时器只跑一次，用户点完「跳过」就再没人来叫它了。
    const su = document.getElementById('setup');
    if (su && !su.hidden) {
      const n0 = retry || 0;
      if (n0 < 60) setTimeout(() => { try { maybeBackupNotice(n0 + 1); } catch (e) {} }, 2000);
      return;
    }
    // 别的弹窗还开着就等它关 —— 所有弹窗共用 #sheet 这一个容器，
    // 后开的会把先开的顶掉（匿名统计比它早弹 500 毫秒，就会互相盖）。
    //
    // 这里不能用定时轮询：用户可能把统计弹窗晾在那儿几分钟才点，
    // 轮询次数一过就永远错过了。改成盯着 #sheet 的 hidden，一关就回来。
    const sh = document.getElementById('sheet');
    if (sh && !sh.hidden) {
      if (!bkWatch) {
        bkWatch = true;
        const ob = new MutationObserver(() => {
          if (!sh.hidden) return;
          ob.disconnect(); bkWatch = false;
          try { maybeBackupNotice(0); } catch (e) {}
        });
        ob.observe(sh, { attributes: true, attributeFilter: ['hidden'] });
        // 兜底：60 秒还没等到就放弃，别留个观察者挂着
        setTimeout(() => { if (bkWatch) { ob.disconnect(); bkWatch = false; } }, 60000);
      }
      return;
    }
    const today = todayISO();
    try {
      if (await DB.kvGet('backupAck') === today) return;   // 今天已经确认过
    } catch (e) {}

    UI.openSheet(`
      <h3>数据只在这台设备上</h3>
      <div class="sm" style="color:var(--txt3);line-height:1.8;margin:-2px 0 14px">
        你的账存在这个浏览器里，不在云端，也不在别的设备上。<br>
        清一次浏览数据、换个浏览器、重装系统 —— <b>就没了，找不回来</b>。
      </div>
      <div class="su-flow">
        <div class="su-f"><b>什么时候会丢</b><span>
          浏览器设置里清「Cookie 及其他网站数据」、用无痕模式、换电脑、重装系统。
          <br><span style="color:var(--txt3)">只清「缓存的图片和文件」是安全的，账不会动。</span></span></div>
        <div class="su-f"><b>怎么才算安全</b><span>
          每隔几天导一份备份，发到微信收藏或者自己的邮箱。
          <b>那份文件才是真正保得住的东西</b> —— 浏览器里的这份只是副本。</span></div>
        <div class="su-f"><b>换设备也一样</b><span>
          备份文件在新设备上「导入同步包」，账就回来了。两边的账也能合并，不会重复。</span></div>
      </div>
      <button class="btn" id="bkGo" style="margin-top:14px">现在导一份备份</button>
      <button class="btn ghost" id="bkAck" style="margin-top:8px">今天已经导过了</button>
    `);

    const ack = async () => {
      try { await DB.kvSet('backupAck', today); } catch (e) {}
      UI.closeSheet();
    };
    $('#bkAck').onclick = ack;
    $('#bkGo').onclick = async () => {
      const b = $('#bkGo');
      b.disabled = true; b.textContent = '正在导出…';
      try {
        await exportBackup();
        try { await DB.kvSet('backupAck', today); } catch (e) {}
        UI.closeSheet();
        UI.toast('备份已导出，发到微信收藏或邮箱存着');
      } catch (e) {
        b.disabled = false; b.textContent = '现在导一份备份';
        UI.toast('导出失败：' + ((e && e.message) || e));
      }
    };
  }

  function maybeStatNotice() {
    // 自动化测试环境不弹：它会盖住页面，挡住其它用例的点击
    if (navigator.webdriver) return;
    if (S.statNoticeShown) return;
    DB.kvGet('statNotice').then((v) => {
      if (v) { S.statNoticeShown = true; return; }
      UI.openSheet(`
        <h3>关于匿名统计</h3>
        <div class="sm" style="color:var(--txt3);line-height:1.75;margin:-4px 0 14px">
          这个 App 一直是不联网的。但从这个版本起，想加一个<b>极简的匿名统计</b>，
          好知道大概有多少人在用、用的是哪个版本。
        </div>

        <div class="su-flow">
          <div class="su-f"><b>随机编号</b><span>每台设备首启生成一个 8 位编号，比如
            <code>a3f9c2e1</code>。不是手机号、不是设备序列号，跟你本人没有关联</span></div>
          <div class="su-f"><b>每天一次</b><span>只上报三样：这个编号、App 版本、机型。
            没有账目、没有位置、没有任何其他内容</span></div>
          <div class="su-f"><b>随时可关</b><span>设置 →「匿名统计」，关掉就完全停了</span></div>
        </div>

        <div class="sm" style="color:var(--txt3);line-height:1.7;margin:12px 0 0">
          你的账目永远不会离开这台手机 —— 这一点没变。
        </div>

        <button class="btn" id="snOk" style="margin-top:14px">知道了</button>
        <button class="btn ghost" id="snNo" style="margin-top:9px">不参与</button>
      `);
      const done = async (on) => {
        S.statNoticeShown = true;
        await DB.kvSet('statNotice', true);
        if (!on) {
          S.statOn = false;
          await DB.kvSet('statOn', false);
        } else {
          pingStat();
        }
        UI.closeSheet();
        UI.renderSettings();
        if (!on) UI.toast('已关闭，不会上报任何东西');
      };
      $('#snOk').onclick = () => done(true);
      $('#snNo').onclick = () => done(false);
    }).catch(() => {});
  }

  /* ---------- 有新版本时的顶部提示 ---------- */
  /**
   * 启动后静默查一次更新，有能装的东西就在顶部滑出一条。
   * 不弹全屏抽屉 —— 那会把正在记的账打断。
   * 一天最多提示一次；点「以后再说」当天不再出现。
   */
  async function maybeUpdateNotice() {
    try {
      if (navigator.webdriver) return;
      const today = todayISO();
      if (S.updateNoticeDay === today) return;
      if (!Update.canHot() && !Update.canInstall()) return;   // 网页版不提示

      await Update.check();
      const st = await Update.bundleState();
      const apkNew = Update.hasNew();
      const hotOk = st && st.outdated && Update.canHot();
      const apkOk = apkNew && Update.canInstall();
      if (!hotOk && !apkOk) return;

      showUpdateBar(hotOk ? st.remote : null, apkOk ? (Update.info && Update.info.latest) : null);
    } catch (e) { /* 查不到就当没有 */ }
  }

  function showUpdateBar(hotVer, apkVer) {
    const old = document.getElementById('updBar');
    if (old) old.remove();

    const what = hotVer && apkVer ? `内容 ${hotVer} · App ${apkVer}`
      : hotVer ? `内容包 ${hotVer}` : `App ${apkVer}`;
    const bar = document.createElement('div');
    bar.id = 'updBar';
    bar.innerHTML = `
      <div class="ub-txt"><b>有新版本</b><span>${UI.esc(what)}</span></div>
      <button class="ub-go" id="ubGo">更新</button>
      <button class="ub-x" id="ubX" aria-label="以后再说">×</button>`;
    document.body.appendChild(bar);

    const close = async () => {
      bar.classList.add('out');
      setTimeout(() => bar.remove(), 220);
      S.updateNoticeDay = todayISO();
      await DB.kvSet('updateNoticeDay', S.updateNoticeDay);
    };
    document.getElementById('ubX').onclick = close;
    document.getElementById('ubGo').onclick = () => { close(); openUpdateSheet(); };
  }

  /* ---------- 反馈问题（带日志发邮件） ---------- */
  /** 从 UA 里抠出「Android 16 · 23116PN5BC」这种可读信息 */
  function devInfo() {
    const ua = navigator.userAgent || '';
    const av = (ua.match(/Android ([\d.]+)/) || [])[1];
    const m = ua.match(/Android[^;]*;\s*([^;)]+?)(?:\s+Build\/|\s*\))/);
    const model = m ? m[1].trim() : '';
    const parts = [];
    if (av) parts.push('Android ' + av);
    if (model && !/^Linux$/.test(model)) parts.push(model);
    return parts.join(' · ') || '未知';
  }

  function openFeedbackSheet() {
    const info = {
      app: (window.APP_VERSION || '?'),
      content: (Update.info && Update.info.bundleVersion) || '内置',
      ua: navigator.userAgent,
    };
    UI.openSheet(`
      <h3>反馈问题</h3>
      <div class="sm" style="color:var(--txt3);line-height:1.7;margin:-4px 0 12px">
        写一句遇到的问题，点发送。会自动附上版本信息和最近的日志 ——
        <b>不含你的账目内容</b>。
      </div>
      <div class="field"><label>遇到什么问题</label>
        <textarea id="fbText" rows="3" placeholder="比如：点播放没反应 / 某笔金额算错了 / 闪退"
          style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--txt3);
          border-radius:11px;background:var(--card);color:var(--txt);font:14px/1.6 inherit;resize:vertical"></textarea>
      </div>
      <div class="sm" style="color:var(--txt3);margin:2px 0 10px;line-height:1.6">
        收件人：feedback@example.com<br>
        <span id="fbLen">日志 0 字</span>
      </div>
      <button class="btn" id="fbSend">用邮件发送</button>
      <div class="acts" style="margin-top:9px">
        <button class="btn ghost" id="fbCopy">复制全部</button>
        <button class="btn ghost" id="fbClose">关闭</button>
      </div>
      <div class="sm" id="fbTip" style="color:var(--txt3);margin-top:10px;line-height:1.6"></div>
    `);
    $('#fbClose').onclick = UI.closeSheet;

    /**
     * 日志压缩：把「启动」记录压到最近几条，异常类全部保留。
     * 300 行启动记录对排查毫无用处，还会把真正的错误挤掉、把邮件挤爆。
     */
    const compactLogs = (raw) => {
      const lines = String(raw || '').split('\n').filter((x) => x.trim());
      const isStart = (l) => l.includes('[启动]');
      const isBad = (l) => /\[(崩溃|热更新失败|网页错误|未处理)\]/.test(l);
      const bad = lines.filter(isBad);
      const starts = lines.filter(isStart);
      const other = lines.filter((l) => !isStart(l) && !isBad(l));
      const out = [];
      if (bad.length) {
        out.push('【异常 ' + bad.length + ' 条】');
        out.push(...bad.slice(-30));
      }
      if (other.length) {
        out.push('【其他】');
        out.push(...other.slice(-20));
      }
      if (starts.length) {
        out.push('【最近启动 ' + Math.min(5, starts.length) + ' 条，共 ' + starts.length + ' 次】');
        out.push(...starts.slice(-5));
      }
      return out.join('\n') || '（没有日志）';
    };

    const buildText = async () => {
      const logs = compactLogs(await Log.read());
      const note = ($('#fbText').value || '').trim();
      const head = [
        '【记账 App 问题反馈】',
        note ? '问题：' + note : '（没写具体问题）',
        '',
        '--- 环境 ---',
        'App 版本：v' + info.app,
        '内容版本：' + info.content,
        '系统：' + devInfo(),
        '时间：' + new Date().toLocaleString('zh-CN'),
        '',
        '--- 日志 ---',
      ].join('\n');
      return { head, logs: logs || '（没有日志）' };
    };

    (async () => {
      const { logs } = await buildText();
      const el = $('#fbLen');
      if (el) el.textContent = '日志 ' + logs.length + ' 字';
    })();

    $('#fbSend').onclick = async () => {
      const { head, logs } = await buildText();
      // mailto 有长度上限（各家客户端不同），保守留 1600 字给正文
      const MAX = 1600;
      let body = head + '\n' + logs;
      let trunc = false;
      if (body.length > MAX) {
        // 按行切，不从字符中间截 —— 半行日志等于没有
        const lines = logs.split('\n');
        const budget = MAX - head.length - 80;
        const kept = [];
        let used = 0;
        for (let i = lines.length - 1; i >= 0; i--) {
          if (used + lines[i].length + 1 > budget) break;
          kept.unshift(lines[i]);
          used += lines[i].length + 1;
        }
        body = head + '\n（日志过长，只带最近 ' + kept.length + ' 行；完整日志已复制到剪贴板）\n\n'
          + kept.join('\n');
        trunc = true;
      }
      const url = 'mailto:feedback@example.com'
        + '?subject=' + encodeURIComponent('记账 App 反馈 v' + info.app)
        + '&body=' + encodeURIComponent(body);
      if (trunc) {
        try { await navigator.clipboard.writeText(head + '\n' + logs); } catch (e) {}
      }
      try {
        window.location.href = url;
        const tip = $('#fbTip');
        if (tip) tip.textContent = trunc
          ? '日志较长，邮件里只放了最近一段；完整日志已复制，可以粘贴补充。'
          : '已打开邮件 App，检查一下内容再点发送。';
      } catch (e) {
        const tip = $('#fbTip');
        if (tip) tip.textContent = '打不开邮件 App。点「复制全部」，自己发到 feedback@example.com 也行。';
      }
    };

    $('#fbCopy').onclick = async () => {
      const { head, logs } = await buildText();
      try {
        await navigator.clipboard.writeText(head + '\n' + logs);
        UI.toast('已复制，发到 feedback@example.com');
      } catch (e) {
        UI.toast('复制失败，试试长按选中');
      }
    };
  }

  /* ---------- 日志 ---------- */
  async function openLogSheet() {
    const text = await Log.read();
    const crashed = await Log.lastWasCrash();
    const body = text.trim()
      ? text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      : '（还没有记录。App 每次启动都会写一行，崩溃会写完整堆栈。）';
    UI.openSheet(`
      <h3>日志</h3>
      ${crashed ? `<div class="sm" style="color:var(--red);margin:-4px 0 8px">上次是崩溃退出的，记录在下面。</div>` : ''}
      <div class="sm" style="color:var(--txt3);margin:-4px 0 10px;line-height:1.6">
        最近 300 行。闪退由原生记录，网页报错也会写进来。
      </div>
      <pre id="logBox" style="max-height:50vh;overflow:auto;font-size:10.5px;line-height:1.7;
        background:var(--line2);border-radius:10px;padding:10px;margin:0;white-space:pre-wrap;
        word-break:break-all;color:var(--txt2)">${body}</pre>
      <button class="btn" id="logShare" style="margin-top:12px">分享 / 复制全部</button>
      <div class="acts" style="margin-top:9px">
        <button class="btn ghost" id="logClear">清空</button>
        <button class="btn ghost" id="logClose">关闭</button>
      </div>
    `);
    $('#logClose').onclick = UI.closeSheet;
    $('#logShare').onclick = async () => {
      const r = await Log.share();
      UI.toast(r.msg || (r.ok ? '已分享' : '失败'));
    };
    $('#logClear').onclick = async () => {
      await Log.clear();
      UI.closeSheet();
      UI.toast('日志已清空');
    };
  }

  /* ---------- 待确认：把这笔认成还款 ---------- */
  function pickRepayFor(item, note) {
    const list = debtTargets();
    if (!list.length) { UI.toast('没有欠款'); return; }
    UI.openSheet(`
      <h3>这笔是还哪一笔</h3>
      <div class="sm" style="color:var(--txt3);margin:-4px 0 10px;line-height:1.6">
        ${money2(item.amount)} 会被记成还款 —— 现金减少、欠款减少，<b>不计入支出</b>。
      </div>
      <div id="repayList">
        ${list.map((t) => `
          <div class="dq-row" data-target="${t.id}">
            <span class="dq-nm">${UI.esc(t.name)}</span>
            <span class="dq-am">${t.left > 0 ? '欠 ' + money(t.left) : '没欠'}</span>
            <span class="dq-act">${t.kind === 'credit' ? '先用后还' : '借款'}</span>
          </div>`).join('')}
      </div>
      <button class="btn ghost" id="repayCancel" style="margin-top:10px">取消</button>
    `);
    $('#repayCancel').onclick = UI.closeSheet;
    $$('#repayList [data-target]').forEach((el) => {
      el.onclick = async () => {
        const t = list.find((x) => x.id === el.dataset.target);
        if (!t) return;
        if (note) {
          await repayDebt(t, item.amount, item.date, note);
        } else {
          await repayDebt(t, item.amount, item.date, '');
        }
        await Sms.remove(item.id);
        UI.closeSheet();
        await loadAll();
        UI.renderAll();
        UI.toast('已记为还款');
      };
    });
  }

  /* ---------- 还花呗 ---------- */
  function openCreditRepay() {
    const due = creditDue();
    const tgt = debtTargets().find((x) => x.kind === 'credit') || { id: 'credit', name: CREDIT_PAY, kind: 'credit', left: due };
    UI.openSheet(`
      <h3>还花呗</h3>
      <div class="sm" style="color:var(--txt3);margin:-4px 0 10px">现在欠 ${money(due)}</div>
      <div class="frow"><label>还多少</label><input id="crAmt" type="number" inputmode="decimal" value="${due || ''}"></div>
      <div class="frow"><label>日期</label><input id="crDate" type="date" value="${todayISO()}"></div>
      <div class="acts">
        <button class="btn pri" id="crSave">记下</button>
        <button class="btn ghost" id="crCancel">取消</button>
      </div>
      <div class="sm" style="color:var(--txt3);line-height:1.6;margin-top:10px">
        这笔会从现金里扣，但不计入本月支出 —— 钱早就花掉了，只是现在才付。
      </div>
    `);
    $('#crCancel').onclick = UI.closeSheet;
    $('#crSave').onclick = async () => {
      const amt = Number($('#crAmt').value);
      if (!(amt > 0)) { UI.toast('金额要大于 0'); return; }
      await repayDebt(tgt, amt, $('#crDate').value || todayISO(), '');
      UI.closeSheet();
      await loadAll();
      UI.renderAll();
      UI.toast('已记还款');
    };
  }

  /* ---------- 退款：挑原单 ---------- */
  // 待确认里点「退款」→ 先挑退的是哪一笔，再入账
  function pickRefundFor(item, note, pay) {
    const from = new Date(item.at || Date.now());
    from.setDate(from.getDate() - 60);
    const fromISO = from.toISOString().slice(0, 10);
    const rows = liveRecords()
      .filter((r) => r.amount < 0 && r.cat !== '负债' && !r.aggregate && r.date >= fromISO)
      .slice(-60)
      .reverse();
    UI.openSheet(`
      <h3>这笔退款退的是哪一笔</h3>
      <div class="sm" style="color:var(--txt3);margin:-4px 0 10px;line-height:1.6">
        选的这笔会因为这 ${money2(item.amount)} 的回来而减少。不选就只冲「其他」。
      </div>
      <div id="refundList" style="max-height:52vh;overflow:auto">
        ${rows.length ? rows.map((r) => `
          <div class="dq-row" data-pick="${r.id}">
            <span class="dq-nm">${UI.esc(r.date.slice(5))}　${UI.esc(r.text || '无备注')}</span>
            <span class="dq-am" style="color:var(--red)">−${money2(-r.amount)}</span>
            <span class="dq-act">${UI.esc(r.cat)}</span>
          </div>`).join('') : '<div class="empty">最近 60 天没有支出</div>'}
      </div>
      <button class="btn ghost" id="refundSkip" style="margin-top:10px">不指定，直接记</button>
      <button class="btn ghost" id="refundCancel" style="margin-top:9px">取消</button>
    `);
    $('#refundCancel').onclick = UI.closeSheet;
    const done = async (refundOf) => {
      UI.closeSheet();
      await Sms.confirm(item, '退款', refundOf, note, pay);
      await loadAll();
      UI.renderAll();
      UI.toast('已记退款');
    };
    $('#refundSkip').onclick = () => done('');
    $$('#refundList [data-pick]').forEach((el) => {
      el.onclick = () => done(el.dataset.pick);
    });
  }

  function openRefundPicker() {
    const from = new Date();
    from.setDate(from.getDate() - 60);
    const fromISO = from.toISOString().slice(0, 10);
    const rows = liveRecords()
      .filter((r) => r.amount < 0 && r.cat !== '负债' && !r.aggregate && r.date >= fromISO)
      .slice(-60)
      .reverse();
    if (!rows.length) { UI.toast('最近 60 天没有支出'); return; }
    UI.openSheet(`
      <h3>退的是哪一笔</h3>
      <div class="sm" style="color:var(--txt3);margin:-4px 0 10px;line-height:1.6">
        选中的话，这笔退款会冲减那一笔的分类，而不是算成收入。
      </div>
      <div id="refundList" style="max-height:56vh;overflow:auto">
        ${rows.map((r) => `
          <div class="dq-row" data-pick="${r.id}">
            <span class="dq-nm">${UI.esc(r.date.slice(5))}　${UI.esc(r.text || '无备注')}</span>
            <span class="dq-am" style="color:var(--red)">−${money2(-r.amount)}</span>
            <span class="dq-act">${UI.esc(r.cat)}</span>
          </div>`).join('')}
      </div>
      <button class="btn ghost" id="refundCancel" style="margin-top:10px">取消</button>
    `);
    $('#refundCancel').onclick = UI.closeSheet;
    $$('#refundList [data-pick]').forEach((el) => {
      el.onclick = () => {
        S.refundOf = el.dataset.pick;
        UI.closeSheet();
        UI.renderRefund();
      };
    });
  }

  /* ---------- 版本与更新 ---------- */
  function noteList(notes) {
    if (!notes || !notes.length) return '<div class="empty">还没有更新记录</div>';
    return notes.map((n) => {
      const isApp = n.type === 'app';
      const tag = isApp
        ? '<span class="upd-tag app">App</span>'
        : '<span class="upd-tag bundle">内容</span>';
      return `
      <div class="upd-note">
        <div class="upd-h"><b>v${UI.esc(n.v)}</b>${tag}<span>${UI.esc(n.date || '')}</span></div>
        ${(n.items || []).map((t) => `<div class="upd-li">${UI.esc(t)}</div>`).join('')}
      </div>`;
    }).join('');
  }

  async function openUpdateSheet() {
    const cur = Update.localVersion();
    UI.openSheet(`
      <h3>版本与更新</h3>
      <div class="upd-top">
        <div class="upd-main">
          <div class="k">当前版本</div>
          <div class="v" id="updFull">${UI.esc(cur)}${
            Update.isBeta() ? ' <span class="upd-beta">内测</span>' : ''}</div>
          <div class="s" id="updSub">读取中…</div>
        </div>
      </div>
      <div id="updAction" style="margin:12px 0 4px"></div>
      <div class="upd-sec">更新记录</div>
      <div id="updNotes" style="max-height:44vh;overflow:auto">加载中…</div>
      <div class="upd-sec">插件原始状态</div>
      <pre id="updRaw" style="font-size:10px;line-height:1.6;color:var(--txt3);background:var(--line2);
        border-radius:8px;padding:8px;margin:0;white-space:pre-wrap;word-break:break-all">—</pre>
      <button class="btn ghost" id="updClose" style="margin-top:12px">关闭</button>
    `);
    $('#updClose').onclick = UI.closeSheet;

    const paint = async () => {
      $('#updNotes').innerHTML = noteList(Update.info && Update.info.notes);

      // 两条线分开看：App 版本（装出来的）和 内容版本（热更换的）
      const st = await Update.bundleState();
      const apkNew = Update.hasNew();

      // 一个大数字：有内容包就显示四段，没有就显示 App 三段
      const hasBundle = st && st.kind !== 'web' && st.name && st.name !== '内置';
      const bundleVer = hasBundle ? st.name : '';
      const full = st && st.waitingRestart ? st.remote : (bundleVer || cur);
      const hotNo = hasBundle && /^\d+\.\d+\.\d+\.(\d+)$/.test(bundleVer)
        ? Number(bundleVer.split('.')[3]) : 0;

      const fEl = $('#updFull');
      if (fEl) {
        fEl.textContent = st && st.waitingRestart ? full + '（待重启）' : full;
        fEl.style.color = (apkNew || (st && st.outdated)) ? 'var(--amber)' : 'var(--accent)';
      }
      const sEl = $('#updSub');
      if (sEl) {
        const bits = ['App ' + cur];
        if (hasBundle) bits.push(hotNo > 0 ? '内容第 ' + hotNo + ' 次' : '内容 ' + bundleVer);
        else bits.push('内置内容');
        if (st && st.waitingRestart) bits.push('重启后生效');
        sEl.textContent = bits.join(' · ');
      }

      const box = $('#updAction');
      if (!Update.info) {
        box.innerHTML = `<button class="btn" id="updRetry">重新检查</button>
          <div class="sm" style="color:var(--txt3);margin-top:8px">${UI.esc(Update.lastError || '还没检查过')}</div>`;
      } else if (apkNew) {
        // App 版本落后 —— 先装包，这是最彻底、也最少折腾的一条路。
        //
        // 以前这个分支排在「热更新」后面，于是出现：内容落后 + App 也落后时，
        // 先让你热更一次（把给新版 App 准备的内容套在旧壳上），
        // 装完 APK 才真正带上它，然后可能又提示一次 —— 来回三次才好。
        if (Update.canInstall()) {
          const bv = Update.info.bundleVersion;
          box.innerHTML = `<div class="sm" style="color:var(--amber);line-height:1.75;margin-bottom:10px">
              <b>App 有新版本 v${UI.esc(Update.info.latest)}</b><br>
              装完自带最新内容${bv ? '（' + UI.esc(bv) + '）' : ''}，不需要再单独热更新。</div>
            <button class="btn" id="updGo">更新到 v${UI.esc(Update.info.latest)}</button>
            <div class="sm" id="updPct" style="color:var(--txt3);margin-top:8px">约 ${(Update.info.apkSize / 1048576).toFixed(1)} MB · 下载完直接安装</div>`;
        } else {
          box.innerHTML = `<div class="sm" style="color:var(--txt3);line-height:1.6">网页版不能直接装。下载地址：<br>
            <span style="word-break:break-all;color:var(--txt2)">${UI.esc(Update.info.apkUrl)}</span></div>`;
        }
      } else if (st.waitingRestart) {
        // 已经下载好了，只差重启
        box.innerHTML = `<div class="sm" style="color:var(--amber);line-height:1.7;margin-bottom:10px">
            v${UI.esc(st.remote)} 已经下载好了。<br><b>完全关掉 App 再打开</b>，就会用上新的。</div>
          <button class="btn ghost" id="updRecheck">重新检查</button>`;
      } else if (st.outdated) {
        // 内容落后 → 热更新，跟 APK 版本无关
        box.innerHTML = `<button class="btn" id="updHot">热更新到 v${UI.esc(st.remote)}</button>
          <div class="sm" id="updHotMsg" style="color:var(--txt3);margin-top:8px">只换网页那一层，下载后重启生效</div>`;
        const hb = $('#updHot');
        hb.onclick = async () => {
          hb.disabled = true;
          const res = await Update.hotUpdate((m) => { hb.textContent = m; });
          const msg = $('#updHotMsg');
          if (msg) msg.textContent = res.ok ? res.msg : res.msg + ' · 详细原因见「设置 → 日志」';
          hb.disabled = false;
          if (!res.ok) { hb.textContent = '重试'; UI.toast(res.msg); return; }
          // 下好了就直接重启，别让用户自己去杀进程
          hb.textContent = '已下载，正在重启…';
          const ok = await Update.reloadNow();
          if (!ok) {
            hb.textContent = '已下载，请手动完全关闭再打开';
            UI.toast('重启失败，请手动关掉 App 再打开');
          }
          paint();
        };
      } else {
        box.innerHTML = '<div class="sm" style="color:var(--txt3)">内容已经是最新</div>';
      }

      // 把插件的原始返回抖出来，不然只能靠猜
      try {
        const rawEl = $('#updRaw');
        if (rawEl) {
          const P = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorUpdater;
          if (!P) rawEl.textContent = '插件不存在';
          else {
            let cur = null, nxt = null;
            try { cur = await P.current(); } catch (e) { cur = 'ERR:' + (e && e.message); }
            try { nxt = await P.next(); } catch (e) { nxt = 'ERR:' + (e && e.message); }
            const verOf = (o) => {
              if (!o || typeof o !== 'object') return null;
              const b = o.bundle || o;
              return b.version || o.version || null;
            };
            rawEl.textContent = '先看这三行就够：'
              + '\n生效的包 = ' + (verOf(cur) || '内置')
              + '\n待重启的 = ' + (verOf(nxt) || '无')
              + '\n线上最新 = ' + ((Update.info && Update.info.bundleVersion) || '—')
              + '\n\n[原始] current = ' + JSON.stringify(cur)
              + '\n[原始] next    = ' + JSON.stringify(nxt);
          }
        }
      } catch (e) {}

      const r = $('#updRetry'); if (r) r.onclick = async () => { r.disabled = true; await Update.check(); await paint(); UI.renderSettings(); };
      const rc = $('#updRecheck'); if (rc) rc.onclick = async () => { rc.disabled = true; await Update.check(); await paint(); UI.renderSettings(); };
      const rl = $('#updReload'); if (rl) rl.onclick = async () => {
        rl.disabled = true; rl.textContent = '正在重启…';
        const ok = await Update.reloadNow();
        if (!ok) { rl.disabled = false; rl.textContent = '重启失败，手动关掉再开'; }
      };
      const g = $('#updGo'); if (g) g.onclick = async () => {
        g.disabled = true;
        g.textContent = '下载中 0%';
        const res = await Update.install((pct) => {
          const el = $('#updPct');
          if (el) el.textContent = '下载中 ' + pct + '%';
          g.textContent = '下载中 ' + pct + '%';
        });
        if (!res.ok) {
          g.disabled = false;
          g.textContent = '重试';
          UI.toast(res.msg || '下载失败');
        }
      };
    };

    await Update.check().catch(() => {});
    await paint();
  }

  /* ---------- 债务：对象 + 操作流水 ---------- */
  const DEBT_META = {
    '借出': { dir: 'owed', sign: -1, hint: '钱出去了，别人欠我' },
    '借入': { dir: 'owe', sign: 1, hint: '钱进来了，我欠别人' },
    '收回': { dir: 'owed', sign: 1, hint: '别人还我，现金回来' },
    '还款': { dir: 'owe', sign: -1, hint: '我还钱，现金出去' },
  };
  function debtKindOf(r) {
    if (r.debtKind && DEBT_META[r.debtKind]) return r.debtKind;
    if (r.debtDir === 'owed') return r.amount < 0 ? '借出' : '收回';
    return r.amount > 0 ? '借入' : '还款';
  }

  /** 小图标（债务弹窗用，统一描边，不依赖字体） */
  const DSH_X = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
  const DSH_OUT = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 11L11 5M6.2 5H11v4.8"/></svg>';
  const DSH_IN = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11 5L5 11M9.8 11H5V6.2"/></svg>';
  function debtInitial(name) {
    const t = String(name || '').trim();
    return t ? Array.from(t)[0] : '?';
  }
  function debtDirCls(kind) { return DEBT_META[kind] && DEBT_META[kind].dir === 'owe' ? 'owe' : 'owed'; }

  /** 新建 / 修改一笔借款或借出（借出↔借入、收回↔还款之间可以改方向） */
  function openDebtOpSheet(cid, kind, rec) {
    const editing = !!rec;
    const c0 = cid ? debtContactById(cid) : null;
    if (editing) {
      if (!rec.debtContactId) { UI.toast('这笔历史流水还没关联对象'); return; }
      kind = debtKindOf(rec);
    }
    const contact = c0 || (editing ? debtContactById(rec.debtContactId) : null);
    let curKind = kind || '借出';
    const others = debtContactsAll().filter((x) => !contact || x.id !== contact.id);
    const pair = ['借出', '借入'];
    const settlePair = ['收回', '还款'];
    const isPrincipal = () => curKind === '借出' || curKind === '借入';
    const paint = () => {
      $$('#sheetIn [data-k]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.k === curKind ? 'true' : 'false'));
      const h = $('#dKindHint'); if (h) h.textContent = DEBT_META[curKind].hint;
      const av = $('#dAv'); if (av) av.className = 'dsh-av ' + debtDirCls(curKind);
      const seg = $('#dKindSeg');
      if (seg) {
        const ks = isPrincipal() ? pair : settlePair;
        if (seg.dataset.ks !== ks.join(',')) {
          seg.dataset.ks = ks.join(',');
          seg.innerHTML = ks.map((k) => `<button type="button" data-k="${k}">${k}</button>`).join('');
          $$('#sheetIn [data-k]').forEach((b) => { b.onclick = () => { curKind = b.dataset.k; paint(); syncDue(); }; });
        }
      }
    };
    const syncDue = () => {
      const principal = isPrincipal();
      const row = $('#dDueRow'); if (row) row.hidden = !principal;
      const dates = $('#dDates'); if (dates) dates.classList.toggle('single', !principal);
    };
    const principalAtStart = curKind === '借出' || curKind === '借入';
    UI.openSheet(`
      <div class="dsh-form">
        <div class="dsh-head">
          <span class="dsh-av ${debtDirCls(curKind)}" id="dAv">${UI.esc(contact ? debtInitial(contact.name) : '新')}</span>
          <div class="dsh-tt">
            <div class="dsh-name">${editing ? '改这笔' : '记一笔'}${contact ? ' · ' + UI.esc(contact.name) : ''}</div>
            <div class="dsh-sub">${editing ? '改完账本和现金一起变' : (contact ? '选方向和金额，记完就生效' : '先填对方，同名会归到一个对象')}</div>
          </div>
          <button class="dsh-x" id="dCancel" aria-label="关闭">${DSH_X}</button>
        </div>
        ${!editing && !contact ? `
          <div class="field"><label>对方（对象）</label>
            <input id="dName" list="dContactList" placeholder="比如：李 / 萧" autocomplete="off">
            <datalist id="dContactList">${others.map((x) => `<option value="${UI.esc(x.name)}"></option>`).join('')}</datalist>
            ${others.length ? `<div class="dsh-picks">${others.map((x) => `<button class="chip" type="button" data-pick="${UI.esc(x.name)}" aria-pressed="false">${UI.esc(x.name)}</button>`).join('')}</div>` : ''}
          </div>` : ''}
        <div class="field"><label>方向</label>
          <div class="seg" id="dKindSeg" data-ks="${(principalAtStart ? pair : settlePair).join(',')}">
            ${(principalAtStart ? pair : settlePair).map((k) => `<button type="button" data-k="${k}" aria-pressed="${k === curKind}">${k}</button>`).join('')}
          </div>
          <div class="dsh-hint" id="dKindHint">${DEBT_META[curKind].hint}</div>
        </div>
        <div class="field"><label>金额</label>
          <div class="dsh-amt"><b>¥</b><input id="dAmt" type="number" inputmode="decimal" value="${editing ? r2(Math.abs(rec.amount)) : ''}" placeholder="0"></div>
        </div>
        <div class="two" id="dDates">
          <div class="field"><label>日期</label><input id="dStart" type="date" value="${editing ? rec.date : todayISO()}"></div>
          <div class="field" id="dDueRow"><label>约定还清</label><input id="dDue" type="date" value="${editing ? (rec.debtDue || '') : ''}"></div>
        </div>
        <div class="field"><label>备注（可不填）</label><input id="dNote" value="${editing ? UI.esc(rec.debtNote || '') : ''}" placeholder="为什么借 / 怎么还"></div>
        <button class="btn" id="dSave">${editing ? '保存' : '记下'}</button>
      </div>
    `);
    const syncPicks = () => {
      const v = (($('#dName') && $('#dName').value) || '').trim();
      $$('#sheetIn [data-pick]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.pick === v ? 'true' : 'false'));
    };
    const bindKind = () => {
      $$('#sheetIn [data-k]').forEach((b) => {
        b.onclick = () => { curKind = b.dataset.k; paint(); syncDue(); };
      });
    };
    bindKind();
    paint(); syncDue();
    $$('#sheetIn [data-pick]').forEach((b) => {
      b.onclick = () => {
        const inp = $('#dName'); if (inp) inp.value = b.dataset.pick;
        syncPicks();
        const av = $('#dAv'); if (av) av.textContent = debtInitial(b.dataset.pick);
      };
    });
    const nmInp = $('#dName');
    if (nmInp) nmInp.addEventListener('input', () => {
      syncPicks();
      const av = $('#dAv'); if (av) av.textContent = debtInitial(nmInp.value || '新');
    });
    $('#dCancel').onclick = UI.closeSheet;
    $('#dSave').onclick = async () => {
      let c = contact;
      if (!editing && !c) {
        const nm = (($('#dName') && $('#dName').value) || '').trim();
        if (!nm) { UI.toast('写个对方的名字', true); return; }
        c = await ensureDebtContact(nm);
        if (!c) { UI.toast('名字不对', true); return; }
      }
      if (!c) { UI.toast('对象不存在', true); return; }
      const amt = parseAmt($('#dAmt').value);
      if (!isFinite(amt) || !(amt > 0)) { UI.toast('金额要大于 0', true); return; }
      const meta = DEBT_META[curKind];
      // 收回 / 还款不能超过可收 / 可还（编辑时把原记录先加回去）
      if (curKind === '收回' || curKind === '还款') {
        const t = contactTotals(c.id);
        const base = curKind === '收回' ? t.owed : t.owe;
        const oldSame = editing && (rec.debtKind || debtKindOf(rec)) === curKind ? Math.abs(rec.amount) : 0;
        const max = r2(base + oldSame);
        if (amt > max + 0.005) { UI.toast(`最多${curKind} ${money(max)}`, true); return; }
      }
      const date = $('#dStart').value || todayISO();
      const due = (curKind === '借出' || curKind === '借入') ? ($('#dDue').value || '') : '';
      const note = ($('#dNote').value || '').trim();
      const text = note ? `${curKind} · ${c.name} · ${note}` : `${curKind} · ${c.name}`;
      if (editing) {
        await updateRecord(rec.id, {
          amount: meta.sign * amt, date, text,
          debtDir: meta.dir, debtKind: curKind, debtContactId: c.id,
          debtDue: due, debtNote: note,
        });
        if (S.debtAutoDelete) await settleContactIfNeeded(c.id);
      } else {
        await addDebtOp({ contactId: c.id, kind: curKind, amount: amt, date, dueDate: due, note });
        if (S.debtAutoDelete) await settleContactIfNeeded(c.id);
      }
      UI.closeSheet();
      await loadAll();
      UI.renderAll();
      UI.toast(editing ? '已保存' : '已记下');
    };
  }

  /** 收回一笔 / 还一笔（对象层面） */
  function openDebtSettleSheet(cid, kind) {
    const c = debtContactById(cid);
    if (!c) return;
    const t = contactTotals(cid);
    const left = r2(kind === '收回' ? t.owed : t.owe);
    if (!(left > 0)) { UI.toast('这笔已经结清了'); return; }
    const isIn = kind === '收回';
    const cls = isIn ? 'owed' : 'owe';
    UI.openSheet(`
      <div class="dsh-form">
        <div class="dsh-head">
          <span class="dsh-av ${cls}">${UI.esc(debtInitial(c.name))}</span>
          <div class="dsh-tt">
            <div class="dsh-name">${kind}一笔 · ${UI.esc(c.name)}</div>
            <div class="dsh-sub">${isIn ? '对方还你，现金回来' : '你还对方，现金出去'}</div>
          </div>
          <button class="dsh-x" id="rCancel" aria-label="关闭">${DSH_X}</button>
        </div>
        <div class="dsh-hero ${cls}">
          <div class="dsh-hlb">${isIn ? '这次收回' : '这次还'} <span>最多 ${money(left)}</span></div>
          <div class="dsh-amt"><b>¥</b><input id="rAmt" type="number" inputmode="decimal" value="${left}" placeholder="0"></div>
        </div>
        <div class="dsh-prev" id="rPrev"></div>
        <div class="field"><label>日期</label><input id="rDate" type="date" value="${todayISO()}"></div>
        <div class="field"><label>备注（可不填）</label><input id="rNote" placeholder="比如：微信还了一半"></div>
        <button class="btn" id="rSave">${isIn ? '记下收回' : '记下还款'}</button>
        <div class="dsh-foot-note">会记一笔账本流水，只动现金，不计入本月收支</div>
      </div>
    `);
    const upd = () => {
      const el = $('#rPrev'); if (!el) return;
      const v = parseAmt($('#rAmt').value);
      if (!isFinite(v) || !(v > 0)) { el.textContent = ''; return; }
      const rem = r2(left - v);
      if (rem > 0.005) el.innerHTML = `之后还剩 <b>${money(rem)}</b>`;
      else if (rem >= -0.005) el.innerHTML = '刚好结清 · 对象会从列表收起';
      else el.innerHTML = `<span style="color:var(--red)">超过可${kind}的 ${money(left)}</span>`;
    };
    $('#rAmt').addEventListener('input', upd);
    upd();
    $('#rCancel').onclick = UI.closeSheet;
    $('#rSave').onclick = async () => {
      const amt = parseAmt($('#rAmt').value);
      if (!isFinite(amt) || !(amt > 0)) { UI.toast('金额要大于 0'); return; }
      if (amt > left + 0.005) { UI.toast(`最多${kind} ${money(left)}`); return; }
      const date = $('#rDate').value || todayISO();
      const note = ($('#rNote').value || '').trim();
      await addDebtOp({ contactId: cid, kind, amount: amt, date, note });
      const removed = await settleContactIfNeeded(cid);
      UI.closeSheet();
      await loadAll();
      UI.renderAll();
      UI.toast(removed ? '已结清，并自动删除条目' : (kind === '收回' ? '已记收回' : '已记还款'));
    };
  }

  /** 从预算页卡片 / 首页「借钱还钱」点进一个对象：看余额、明细、直接操作 */
  function openDebtContactSheet(cid) {
    const c = contactRows({ includeSettled: true }).find((x) => x.id === cid);
    if (!c) return;
    const recs = c.recs.slice().reverse();
    const both = c.owed > 0 && c.owe > 0;
    const heroCls = both ? 'both' : (c.owed > 0 ? 'owed' : (c.owe > 0 ? 'owe' : 'done'));
    const avCls = both ? '' : (c.owed > 0 ? 'owed' : (c.owe > 0 ? 'owe' : ''));
    let hero = '';
    if (both) {
      hero = `<div><div class="dsh-hlb">待收 <span>别人欠我</span></div><div class="dsh-hv owed">${money(c.owed)}</div></div>
        <div><div class="dsh-hlb">待还 <span>我欠别人</span></div><div class="dsh-hv owe">${money(c.owe)}</div></div>`;
    } else if (c.owed > 0) {
      hero = `<div class="dsh-hlb">待收 <span>别人欠我</span></div><div class="dsh-hv owed">${money(c.owed)}</div>`;
    } else if (c.owe > 0) {
      hero = `<div class="dsh-hlb">待还 <span>我欠别人</span></div><div class="dsh-hv owe">${money(c.owe)}</div>`;
    } else {
      hero = `<div class="dsh-hlb">已结清</div><div class="dsh-hv">${money(0)}</div>`;
    }
    if (c.note) hero += `<div class="dsh-note">${UI.esc(c.note)}</div>`;
    const pri = [];
    if (c.owed > 0) pri.push(`<button class="dsh-b pri" data-dact="settle" data-kind="收回">收回一笔</button>`);
    if (c.owe > 0) pri.push(`<button class="dsh-b pri" data-dact="settle" data-kind="还款">还一笔</button>`);
    const btns = `<div class="dsh-btns">
        ${pri.length ? `<div class="dsh-acts">${pri.join('')}</div>` : ''}
        <div class="dsh-acts">
          <button class="dsh-b" data-dact="new" data-kind="借出">＋ 借出一笔</button>
          <button class="dsh-b" data-dact="new" data-kind="借入">＋ 借入一笔</button>
        </div>
      </div>`;
    const detail = recs.map((r) => {
      const k = debtKindOf(r);
      const pos = r.amount > 0;
      const bits = [String(r.date || '').slice(5)];
      if (r.debtNote) bits.push(r.debtNote);
      if (r.debtDue) bits.push('约定 ' + r.debtDue);
      return `<div class="dsh-item">
        <span class="dsh-ico ${pos ? 'in' : 'out'}">${pos ? DSH_IN : DSH_OUT}</span>
        <div class="dsh-im">
          <div class="dsh-it">${UI.esc(k)}</div>
          <div class="dsh-ib">${UI.esc(bits.join(' · '))}</div>
        </div>
        <span class="dsh-ia${pos ? ' in' : ''}">${pos ? '+' : '−'}${money(Math.abs(r.amount))}</span>
        <button class="dsh-op" data-dact="op-edit" data-id="${r.id}">改</button>
        <button class="dsh-op del" data-dact="op-del" data-id="${r.id}">删</button>
      </div>`;
    }).join('');
    UI.openSheet(`
      <div class="dsh">
        <div class="dsh-head">
          <span class="dsh-av ${avCls}">${UI.esc(debtInitial(c.name))}</span>
          <div class="dsh-tt">
            <div class="dsh-name">${UI.esc(c.name)}</div>
            <div class="dsh-sub">${c.recs.length} 笔明细${c.done ? ' · 已结清' : ''}</div>
          </div>
          <button class="dsh-x" id="dcClose" aria-label="关闭">${DSH_X}</button>
        </div>
        <div class="dsh-hero ${heroCls}">${hero}</div>
        ${btns}
        <div class="dsh-sec"><b>明细</b><span class="dsh-n">${c.recs.length} 笔</span></div>
        <div class="dsh-list">${detail || '<div class="ev-empty">还没有记过这一项</div>'}</div>
        <button class="dsh-link" data-dact="edit">修改名字 / 备注</button>
      </div>
    `);
    $('#dcClose').onclick = UI.closeSheet;
    $$('#sheetIn [data-dact]').forEach((el) => {
      el.onclick = () => {
        const a = el.dataset.dact;
        if (a === 'new') openDebtOpSheet(cid, el.dataset.kind || '借出', null);
        if (a === 'settle') openDebtSettleSheet(cid, el.dataset.kind || '收回');
        if (a === 'edit') openDebtContactEditSheet(cid);
        if (a === 'op-edit') {
          const r = S.records.find((x) => x.id === el.dataset.id);
          if (r) openDebtOpSheet(cid, debtKindOf(r), r);
        }
        if (a === 'op-del') {
          const id = el.dataset.id;
          const r = S.records.find((x) => x.id === id);
          if (!r) return;
          if (!confirm('删除这笔「' + (r.text || '负债') + '」？\n\n现金和对象余额会一起改回来。')) return;
          deleteRecord(id).then(async () => {
            await settleContactIfNeeded(cid);
            await loadAll(); UI.renderAll();
            if (debtContactById(cid)) openDebtContactSheet(cid); else UI.closeSheet();
            UI.toast('已删除');
          });
        }
      };
    });
  }

  /** 修改对象名字 / 备注 / 删除对象（连同名下明细） */
  function openDebtContactEditSheet(cid) {
    const c = debtContactById(cid);
    if (!c) return;
    const n = contactDebtRecords(cid).length;
    UI.openSheet(`
      <div class="dsh-form">
        <div class="dsh-head">
          <span class="dsh-av">${UI.esc(debtInitial(c.name))}</span>
          <div class="dsh-tt">
            <div class="dsh-name">修改对象</div>
            <div class="dsh-sub">${n} 笔明细 · 改名会同步到每笔流水</div>
          </div>
          <button class="dsh-x" id="cCancel" aria-label="关闭">${DSH_X}</button>
        </div>
        <div class="field"><label>对方名字</label><input id="cName" value="${UI.esc(c.name)}" placeholder="比如：李 / 萧"></div>
        <div class="field"><label>备注（可不填）</label><input id="cNote" value="${UI.esc(c.note || '')}" placeholder="比如：大学同学 / 之前借过"></div>
        <button class="btn" id="cSave">保存</button>
        <button class="dsh-danger" id="cDel">删除对象和名下 ${n} 笔明细</button>
        <div class="dsh-foot-note">删除会连同这个对象下的借款 / 还款流水一起删除，现金会按实际记录恢复。</div>
      </div>
    `);
    $('#cCancel').onclick = UI.closeSheet;
    $('#cSave').onclick = async () => {
      const nm = ($('#cName').value || '').trim();
      if (!nm) { UI.toast('名字不能为空', true); return; }
      const dup = debtContactsAll().find((x) => x.id !== c.id && x.name === nm);
      if (dup) { UI.toast('已经有同名对象了', true); return; }
      const patchC = { ...c, name: nm, note: ($('#cNote').value || '').trim(), updated_at: Date.now() };
      await DB.put('debtContacts', patchC);
      // 流水的标题也一起改名
      const recs = contactDebtRecords(cid);
      for (const r of recs) {
        const k = debtKindOf(r);
        const text = r.debtNote ? `${k} · ${nm} · ${r.debtNote}` : `${k} · ${nm}`;
        await updateRecord(r.id, { text });
      }
      UI.closeSheet();
      await loadAll(); UI.renderAll(); UI.toast('已保存');
    };
    $('#cDel').onclick = async () => {
      if (!confirm(`删除对象「${c.name}」和名下 ${n} 笔明细？\n\n对应流水会一起删除，现金和余额会恢复。`)) return;
      const recs = contactDebtRecords(cid);
      for (const r of recs) await deleteRecord(r.id);
      await DB.put('debtContacts', { ...c, deleted: true, updated_at: Date.now() });
      UI.closeSheet();
      await loadAll(); UI.renderAll(); UI.toast('已删除');
    };
  }

  /* ---------- 图表分组与排序 ---------- */
  const CHART_GROUPS = [
    { id: 'top4', name: '常用', keys: ['cash', 'mv', 'day', 'ev'] },
    { id: 'now', name: '现在', keys: ['runway', 'kline', 'cat', 'cmp', 'top', 'days', 'half', 'lag', 'streak', 'hsr'] },
    { id: 'struct', name: '看结构', keys: ['stack', 'dv', 'note', 'matrix', 'vol', 'hist', 'scatter', 'week', 'median', 'big', 'count', 'evday'] },
    { id: 'long', name: '看长期', keys: ['cum', 'year', 'ma', 'income', 'heat', 'reserve', 'wmonth'] },
  ];

  function groupBox(id) { return $(`.chart-group[data-group="${id}"] .chart-group-b`); }

  /* 把池子里的卡片按「存的顺序 + 组默认顺序」搬进对应分组 */
  function applyChartLayout() {
    const pool = $('#chartPool');
    if (!pool) return;
    const cards = {};
    $$('#chartPool > .card.fold').forEach((c) => { cards[c.dataset.fold] = c; });
    const hidden = new Set(S.chartHidden || []);
    CHART_GROUPS.forEach((g) => {
      const box = groupBox(g.id);
      if (!box) return;
      const saved = ((S.chartOrder || {})[g.id] || []).filter((k) => cards[k]);
      const rest = g.keys.filter((k) => !saved.includes(k) && cards[k]);
      for (const k of saved.concat(rest)) {
        const c = cards[k];
        c.style.display = hidden.has(k) ? 'none' : '';
        box.appendChild(c);
      }
    });
  }

  function saveChartLayout() {
    const order = {};
    CHART_GROUPS.forEach((g) => {
      const box = groupBox(g.id);
      if (box) order[g.id] = [...box.children].map((c) => c.dataset.fold);
    });
    S.chartOrder = order;
    DB.kvSet('chartLayout', { order, hidden: S.chartHidden || [] });
  }

  let arranging = false;
  function setArranging(on) {
    arranging = on;
    $('#view-charts').classList.toggle('arranging', on);
    $('#btnArrange').textContent = on ? '完成' : '排序';
    $('#chartsHint').textContent = on
      ? '用 ↑ ↓ 挪位置，「隐」掉不看的。排完点「完成」'
      : `${$$('#chartPool .card.fold').length} 张。点标题展开，点「排序」调顺序`;
    $$('#view-charts .arrange-btns').forEach((e) => e.remove());
    if (on) buildArrangeBtns();
    UI.renderCharts();
  }

  function buildArrangeBtns() {
    const hidden = new Set(S.chartHidden || []);
    CHART_GROUPS.forEach((g) => {
      const box = groupBox(g.id);
      if (!box) return;
      const all = [...box.children];
      all.forEach((c, i) => {
        if (c.querySelector('.arrange-btns')) return;
        const wrap = document.createElement('span');
        wrap.className = 'arrange-btns';
        const up = all.slice(0, i).some((x) => x.style.display !== 'none');
        const dn = all.slice(i + 1).some((x) => x.style.display !== 'none');
        wrap.innerHTML =
          `<button class="mini" data-mv="-1"${up ? '' : ' disabled'}>↑</button>` +
          `<button class="mini" data-mv="1"${dn ? '' : ' disabled'}>↓</button>` +
          `<button class="mini" data-hide="1">${hidden.has(c.dataset.fold) ? '显' : '隐'}</button>`;
        c.querySelector('.card-h').appendChild(wrap);
      });
    });
  }

  function arrangeClick(e) {
    const mvBtn = e.target.closest('[data-mv]');
    const hideBtn = e.target.closest('[data-hide]');
    if (!mvBtn && !hideBtn) return false;
    e.preventDefault();
    e.stopPropagation();
    const card = e.target.closest('.card.fold');
    if (!card) return true;
    const key = card.dataset.fold;

    if (hideBtn) {
      S.chartHidden = S.chartHidden || [];
      const i = S.chartHidden.indexOf(key);
      if (i < 0) S.chartHidden.push(key); else S.chartHidden.splice(i, 1);
      card.style.display = i < 0 ? 'none' : '';
      saveChartLayout();
      UI.renderCharts();
      $$('#view-charts .arrange-btns').forEach((x) => x.remove());
      buildArrangeBtns();
      return true;
    }

    const box = card.parentElement;
    const all = [...box.children];
    const vi = all.indexOf(card);
    const dir = Number(mvBtn.dataset.mv);
    let k = vi + dir;
    // 跳过被隐藏的卡
    while (k >= 0 && k < all.length && all[k].style.display === 'none') k += dir;
    if (k < 0 || k >= all.length) return true;
    if (dir < 0) box.insertBefore(card, all[k]);
    else box.insertBefore(all[k], card);
    saveChartLayout();
    UI.renderCharts();
    $$('#view-charts .arrange-btns').forEach((x) => x.remove());
    buildArrangeBtns();
    return true;
  }

  /* ---------- 预算用词 ---------- */
  function openTermsSheet() {
    const cur = S.terms;
    const opt = (k, name, sample) => `
      <div class="pitem" data-terms="${k}" style="cursor:pointer">
        <div class="top-row"><span class="nm">${name}</span>
          <span class="pct" style="color:var(--accent)">${cur === k ? '当前' : ''}</span></div>
        <div class="sm">${sample}</div>
      </div>`;
    UI.openSheet(`
      <h3>预算用词</h3>
      ${opt('plain', '通俗', '手上有 / 还会进账 / 已分配 / 能自由花')}
      ${opt('pro', '专业', '可用 / 本月还会到账 / 本月已锁定 / 可分配')}
      <button class="btn ghost" id="tmClose" style="margin-top:12px">关闭</button>
    `);
    $$('#sheetIn [data-terms]').forEach((el) => {
      el.onclick = async () => {
        S.terms = el.dataset.terms;
        await DB.kvSet('terms', S.terms);
        UI.closeSheet(); UI.renderAll();
        UI.toast('已切到' + TERMS[S.terms].name);
      };
    });
    $('#tmClose').onclick = UI.closeSheet;
  }

  /* ---------- 图表折叠 ---------- */
  // HTML 里给的是默认状态（老的三张展开、新的五张收起），
  // 只要 kv 里存过这个 key，就用存的。
  function applyFolds() {
    $$('#view-charts .card.fold').forEach((c) => {
      const k = c.dataset.fold;
      if (!k) return;
      if (Object.prototype.hasOwnProperty.call(S.folds, k)) {
        c.classList.toggle('closed', !S.folds[k]);
      }
    });
  }

  function shiftMonth(d) {
    const [y, m] = S.month.split('-').map(Number);
    const t = new Date(y, m - 1 + d, 1);
    S.month = `${t.getFullYear()}-${pad2(t.getMonth() + 1)}`;
    UI.renderAll();
  }

  function pickImport() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.json,application/json';
    inp.onchange = async () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      try {
        const text = await readFileText(f);
        const doc = parsePack(text);
        const p = previewImport(doc);
        UI.openSheet(`
          <h3>确认导入</h3>
          <div style="font-size:13.5px;line-height:1.9;color:var(--txt2)">
            来自 <b style="color:var(--txt)">${UI.esc(p.from)}</b><br>
            文件里共 ${p.total} 条 · 导出时间 ${UI.esc(p.at.slice(0, 16).replace('T', ' '))}<br>
            <span style="color:var(--accent)">新增 ${p.add}</span> ·
            更新 ${p.newer} ·
            重复 ${p.same} ·
            更旧的忽略 ${p.older}
          </div>
          <button class="btn" id="imOk">合并进来</button>
          <button class="btn ghost" id="imNo" style="margin-top:9px">取消</button>
        `);
        $('#imOk').onclick = async () => {
          const n = await applyImport(doc);
          await loadAll();
          UI.closeSheet(); UI.renderAll(); UI.toast(`已合并 ${n} 条`);
        };
        $('#imNo').onclick = UI.closeSheet;
      } catch (err) {
        UI.toast(err.message || '导入失败', true);
      }
    };
    inp.click();
  }

  /* ---------- 启动 ---------- */
  (async function boot() {
    try {
      await loadAll();
    } catch (e) {
      document.body.innerHTML = `<div style="padding:40px 20px;font:14px/1.7 system-ui;color:#888">
        加载失败：${UI.esc(e.message)}<br><br>换个浏览器或重新打开试试。</div>`;
      return;
    }
    S.cat = '吃喝';
    bind();
    setSign(-1);
    // 显示模式必须在切视图之前读回来。
    // 以前这行在读 kv 的流程里（靠后），那时已经按默认的 normal 切过视图了，
    // 结果炒股模式冷启动落在「记账」页，要手点「行情」才见到 K 线。
    try { const md0 = await DB.kvGet('mode'); if (md0 === 'stock') S.mode = 'stock'; } catch (e) {}
    UI.applyMode();
    // 炒股模式默认停在图表页（K 线在首页）
    UI.switchView(S.mode === 'stock' ? 'charts' : 'ledger');

    // 第一次用（从老版本升上来也算一次）：走一遍初始化设置。
    // 不弹的话，用户永远不知道有「起点」和「每月固定收支」这回事。
    let wizard = false;
    try {
      wizard = await Setup.maybeOpen({ onImport: pickImport });
    } catch (e) {
      // 别静默吞掉：引导起不来时至少要能看到原因
      wizard = false;
      window.__bootErr = String((e && e.stack) || e);
      console.error('引导打不开：', e);
    }
    if (!wizard) $('#amt').focus();
    // 渲染出错时别让界面空着 —— 直接在顶部显示原因，好排查
    window.addEventListener('error', (ev) => {
      try {
        const msg = (ev && ev.message) || '未知错误';
        let bar = document.getElementById('errBar');
        if (!bar) {
          bar = document.createElement('div');
          bar.id = 'errBar';
          bar.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:9999;'
            + 'background:#b91c1c;color:#fff;font-size:11px;line-height:1.5;padding:6px 10px;'
            + 'word-break:break-all;font-family:ui-monospace,monospace';
          document.body.appendChild(bar);
        }
        bar.textContent = '出错了：' + msg + '（点这里复制）';
        bar.onclick = () => { try { navigator.clipboard.writeText(msg); UI.toast('已复制'); } catch (e) {} };
      } catch (e) {}
    });

    // 有新版本就在顶部提示一条（延迟 4 秒，别抢首屏）
    setTimeout(() => { try { maybeUpdateNotice(); } catch (e) {} }, 4000);

    // 第一次装这个版本：告知匿名统计
    setTimeout(() => { try { maybeStatNotice(); } catch (e) {} }, 900);

    // 网页版每次进来敲一次：账只在这个浏览器里
    setTimeout(() => { try { maybeBackupNotice(0); } catch (e) {} }, 2200);

    // 给自动化测试一个确定的就绪信号：不要把「等页面」当成等固定毫秒
    window.__booted = true;

    // 热更新：index.html 里已经尽早报到过一次，这里再补一次（幂等）。
    // 双保险：万一前面那次 Capacitor 还没注入。
    try {
      const U = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorUpdater;
      if (U && U.notifyAppReady) U.notifyAppReady().catch(() => {});
    } catch (e) {}

    // 记一条插件对「现在跑的是哪个包」的原始回报。
    // 热更新排查全靠它 —— 之前那次「反复提示更新」就是因为插件报的是
    // APK 的 versionName（1.3.4）而不是 'builtin'，从界面上看不出来。
    try {
      const P0 = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorUpdater;
      if (P0) {
        let c0 = null, n0 = null;
        try { c0 = await P0.current(); } catch (e) { c0 = 'ERR'; }
        try { n0 = await P0.next(); } catch (e) { n0 = 'ERR'; }
        const cv = (c0 && c0.bundle && c0.bundle.version) || (c0 && c0.version) || '?';
        const nv = (n0 && n0.version) || '-';
        Log.write('热更', `包=${cv} · 原生=${(c0 && c0.native) || '?'} · 待重启=${nv} · 内置标记=${window.APP_BUILTIN || '-'}`);
      }
    } catch (e) {}

    // 装上新 APK 后，旧热更包可能盖住新代码。
    // ⚠️ 这里只**记录**，不自动 reset —— reset 会让 CapacitorUpdater 重新加载
    // WebView，形成「加载→检查→重置→再加载」的循环，页面会疯狂抽搐。
    // 交给用户自己在版本面板里决定。
    try {
      const st0 = await Update.bundleState();
      if (st0 && st0.kind === 'bundle' && st0.version && cmpVerSafe(st0.version, window.APP_VERSION) < 0) {
        Log.write('热更新', `内容包 ${st0.version} 比 App ${window.APP_VERSION} 旧，建议在版本面板里重置`);
      }
    } catch (e) {}

    // 真实 APK 版本：热更包会把 window.APP_VERSION 顶成「打包那天的版本」，
    // 所以从原生层取一次，后面所有版本判断都用它
    try {
      if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorUpdater) {
        const cur0 = await Update.currentBundleRaw();
        if (cur0 && cur0.native) window.APP_NATIVE = String(cur0.native);
      }
    } catch (e) {}

    // 匿名统计：读开关和编号，一天一次静默上报
    try {
      const so = await DB.kvGet('statOn');
      if (so === false) S.statOn = false;
      const dv = await DB.kvGet('devId'); if (dv) S.devId = dv;
      const lp = await DB.kvGet('lastPing'); if (lp) S.lastPing = lp;
    } catch (e) {}
    if (S.statOn !== false) setTimeout(() => pingStat(), 8000);

    // 播放与背景设置
    try {
      const lk = await DB.kvGet('look');
      if (lk && typeof lk === 'object') {
        if (lk.animMs) S.animMs = Number(lk.animMs);
        if (typeof lk.animLoop === 'boolean') S.animLoop = lk.animLoop;
        if (lk.bgSrc) S.bgSrc = lk.bgSrc;
        if (lk.bgImage) S.bgImage = lk.bgImage;
        if (lk.bgSize != null) S.bgSize = Number(lk.bgSize);
        if (lk.bgX != null) S.bgX = Number(lk.bgX);
        if (lk.bgY != null) S.bgY = Number(lk.bgY);
        if (lk.bgOpacity != null) S.bgOpacity = Number(lk.bgOpacity);
      }
    } catch (e) {}

    // 显示模式已在切视图前读过，这里只重新应用一次（背景设置刚载入）
    UI.applyMode();

    // 花呗还款日
    try { const cd = await DB.kvGet('creditDueDay'); if (cd) S.creditDueDay = Number(cd); } catch (e) {}

    // 上次是不是崩着退出的？设置里会标出来
    Log.lastWasCrash().then((v) => { if (v) { S.logCrash = true; UI.renderSettings(); } }).catch(() => {});

    // 短信：启动时拉一次，之后每次回到前台再拉
    refreshSms().then(() => { if (S.view === 'ledger') UI.renderSmsBanner(); }).catch(() => {});
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        refreshSms().then(() => UI.renderSmsBanner()).catch(() => {});
        if (S.smsOn) startSmsWatch();
      }
    });
    setTimeout(() => { if (S.smsOn) startSmsWatch(); }, 3000);

    // 后台静默检查更新。连不上就算了，绝不能卡住任何东西
    Update.check().then(() => {
      if (S.view === 'settings') UI.renderSettings();
    }).catch(() => {});

    // 浏览器只允许在「安全上下文」（localhost 或 https）里注册 SW。
    // 手机用局域网 IP 打开时不是安全上下文，注册会报错——直接跳过，
    // 功能不受影响（数据在 IndexedDB 里，不依赖 SW）。
    // 安卓原生壳里资源全在本地，不需要 Service Worker（Capacitor 也不支持）
    S.native = isNative();
    S.secure = !!window.isSecureContext;
    if (S.native) {
      S.standalone = true;
    } else if (S.secure && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }

    // 现在是手机单机跑了，数据只有这一份。请浏览器别在空间紧张时清掉它。
    // （装到主屏幕之后 Chrome 一般会直接给，没给也不影响使用）
    try {
      if (navigator.storage && navigator.storage.persist) {
        S.persisted = await navigator.storage.persist();
      }
    } catch (e) { S.persisted = null; }
    if (!S.native) {
      S.standalone = !!(window.matchMedia &&
        window.matchMedia('(display-mode: standalone)').matches);
    }

    // 隔太久没备份就提一句（引导开着的时候别提，会盖在按钮上）
    if (S.records.length && !wizard) {
      const today = todayISO();
      const lastHint = await DB.kvGet('backupHintDate');
      const bk = S.lastBackup || '';
      const days = bk ? Math.floor((Date.now() - new Date(bk).getTime()) / 86400000) : 999;
      if (lastHint !== today && days >= 10) {
        await DB.kvSet('backupHintDate', today);
        setTimeout(() => UI.toast(bk ? `已经 ${days} 天没备份了，去设置里导一份` : '还没备份过，去设置里导一份', true), 900);
      }
    }
  })();
})();
