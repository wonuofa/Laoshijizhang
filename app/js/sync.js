/* ============================================================
   sync.js — 同步包 / 备份 / 导出
   合并规则：同 id 取 updated_at 晚的一方；删除是墓碑，同样参与比较
   ============================================================ */

const SYNC_KIND = 'ledger-sync';
const SCHEMA = 1;

async function deviceId() {
  let d = await DB.kvGet('device');
  if (!d) {
    const arr = crypto.getRandomValues(new Uint8Array(4));
    d = 'dev-' + Array.from(arr).map((b) => b.toString(16).padStart(2, '0')).join('');
    await DB.kvSet('device', d);
  }
  return d;
}

async function packUp(kind) {
  const dev = await deviceId();
  return {
    kind: kind || SYNC_KIND,
    schema: SCHEMA,
    device: dev,
    exported_at: nowISO(),
    opening: S.opening,
    records: S.records.slice(),
    fund: S.fund.slice(),
    budget: S.budget,
    cats: (S.customCats || []).slice(),
    debtContacts: (S.debtContacts || []).slice(),
    debtPrefs: { autoArchive: S.debtAutoArchive !== false, autoDelete: S.debtAutoDelete === true }
  };
}

function downloadBlob(name, text, mime) {
  const blob = new Blob([text], { type: mime || 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 800);
}

/* 导出：浏览器里走 a[download]；安卓壳里 a[download] 是静默失效的，
   必须用 Filesystem 写文件再唤起系统分享（微信/邮箱/存到手机）。 */
async function saveFile(name, text, mime) {
  if (isNative()) {
    const FS = nativePlugin('Filesystem');
    const SH = nativePlugin('Share');
    if (FS) {
      let uri = '';
      try {
        const res = await FS.writeFile({
          path: name,
          data: text,
          directory: 'DOCUMENTS',
          encoding: 'utf8'
        });
        uri = res.uri || (res.path || '');
      } catch (e) {
        UI.toast('导出失败：' + (e.message || e), true);
        return;
      }
      if (SH) {
        try {
          await SH.share({ title: name, dialogTitle: '保存或发送这份备份', files: [uri] });
        } catch (e) {
          // 用户点了取消，不算错误
        }
      } else {
        UI.toast('已保存：' + uri);
      }
      return;
    }
  }
  downloadBlob(name, text, mime);
}

async function exportSync() {
  const dev = await deviceId();
  const doc = await packUp();
  await saveFile(`记账同步_${dev}_${todayISO().replace(/-/g, '')}.json`, JSON.stringify(doc));
  S.lastBackup = nowISO();
  await DB.kvSet('lastBackup', S.lastBackup);
}

async function exportBackup() {
  const doc = await packUp('ledger-backup');
  const t = new Date();
  const stamp = `${t.getFullYear()}${pad2(t.getMonth() + 1)}${pad2(t.getDate())}_${pad2(t.getHours())}${pad2(t.getMinutes())}`;
  await saveFile(`记账备份_${stamp}.json`, JSON.stringify(doc));
  S.lastBackup = nowISO();
  await DB.kvSet('lastBackup', S.lastBackup);
}

/* ---------- 导入 ---------- */
function parsePack(text) {
  let doc;
  try { doc = JSON.parse(text); } catch (e) { throw new Error('不是合法的 JSON 文件'); }
  if (!doc || !Array.isArray(doc.records)) throw new Error('这个文件里没有 records 字段');
  if (doc.kind && doc.kind !== SYNC_KIND && doc.kind !== 'ledger-backup') {
    throw new Error('不认识的文件类型：' + doc.kind);
  }
  return doc;
}

function previewImport(doc) {
  const mine = new Map(S.records.map((r) => [r.id, r]));
  let add = 0, newer = 0, same = 0, older = 0;
  for (const r of doc.records) {
    if (!r || !r.id) continue;
    const cur = mine.get(r.id);
    if (!cur) { add++; continue; }
    const a = cur.updated_at || '';
    const b = r.updated_at || '';
    if (b > a) newer++;
    else if (b === a) same++;
    else older++;
  }
  return {
    add, newer, same, older,
    total: doc.records.length,
    from: doc.device || '未知设备',
    at: doc.exported_at || ''
  };
}

async function applyImport(doc) {
  const mine = new Map(S.records.map((r) => [r.id, r]));
  // 本地是不是一个空库（新装设备）——决定期初要不要无条件采纳
  const isEmpty = S.records.filter((r) => !r.deleted).length === 0;
  const toWrite = [];
  for (const r of doc.records) {
    if (!r || !r.id) continue;
    const cur = mine.get(r.id);
    if (!cur || (r.updated_at || '') > (cur.updated_at || '')) {
      const rec = {
        id: r.id,
        date: r.date,
        text: r.text || '',
        amount: Math.round(Number(r.amount) * 100) / 100,
        cat: r.cat || '其他',
        pool: r.pool || '',
        aggregate: !!r.aggregate,
        deleted: !!r.deleted,
        created_at: r.created_at || nowISO(),
        updated_at: r.updated_at || nowISO()
      };
      // 这些是功能字段，备份/同步时必须原样带过来
      for (const k of ['debtDir', 'debtKind', 'debtContactId', 'debtDue', 'debtNote',
                       'refundOf', 'payWith', 'creditDueDate', 'creditRepay']) {
        if (r[k] !== undefined && r[k] !== '') rec[k] = r[k];
      }
      toWrite.push(rec);
    }
  }
  if (toWrite.length) await DB.bulkPut('records', toWrite);

  // 债务对象：按 id + updated_at 合并（新覆盖旧）
  if (Array.isArray(doc.debtContacts) && doc.debtContacts.length) {
    const curContacts = new Map((await DB.all('debtContacts')).map((c) => [c.id, c]));
    const cw = [];
    for (const c of doc.debtContacts) {
      if (!c || !c.id) continue;
      const oldC = curContacts.get(c.id);
      if (!oldC || (c.updated_at || 0) > (oldC.updated_at || 0)) cw.push(c);
    }
    if (cw.length) await DB.bulkPut('debtContacts', cw);
  }
  if (doc.debtPrefs) {
    if (typeof doc.debtPrefs.autoArchive === 'boolean') await DB.kvSet('debtAutoArchive', doc.debtPrefs.autoArchive);
    if (typeof doc.debtPrefs.autoDelete === 'boolean') await DB.kvSet('debtAutoDelete', doc.debtPrefs.autoDelete);
  }
  // 旧备份里可能只有负债流水、没有对象关联：让 loadAll 里的迁移再跑一次
  if (doc.records.some((r) => r && r.cat === '负债' && r.debtDir && !r.debtContactId)) {
    await DB.kvSet('debtModelV2', 0);
  }

  const fundMap = new Map(S.fund.map((f) => [f.date, f]));
  const fundAdd = [];
  for (const f of (doc.fund || [])) {
    if (f && f.date && !fundMap.has(f.date)) fundAdd.push(f);
  }
  if (fundAdd.length) await DB.bulkPut('fund', fundAdd);

  // 自定义分类：并集，不覆盖（两边各自加过的话都留着）
  if (Array.isArray(doc.cats) && doc.cats.length) {
    const merged = (S.customCats || []).slice();
    for (const c of doc.cats) if (c && !merged.includes(c)) merged.push(c);
    applyCats(merged);
    await DB.kvSet('cats', S.customCats);
  }

  // 预算 / 期初：文件比本地新才覆盖
  const localStamp = (await DB.kvGet('budgetStamp')) || '';
  if (doc.budget && (doc.exported_at || '') > localStamp) {
    S.budget = doc.budget;
    await DB.kvSet('budget', doc.budget);
    await DB.kvSet('budgetStamp', doc.exported_at || '');
  }
  if (doc.opening) {
    const o = doc.opening;
    const cur = S.opening || {};
    // 空库：无条件采纳（新装机器的本地期初只是「今天、余额 0」的占位）
    // 非空库：只有文件的期初更早（覆盖更长历史）才换，避免把现金链打断
    if (isEmpty || ((o.date || '') < (cur.date || '') && !cur.cash)) {
      S.opening = o;
      await DB.kvSet('opening', o);
    }
  }
  return toWrite.length;
}

/* ---------- CSV（Excel 直接双击打开）---------- */
function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

async function exportCSV() {
  const head = ['日期', '详情', '金额', '分类', '归属活动', '类型', '备注'];
  const rows = liveRecords()
    .slice()
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((r) => [
      r.date,
      r.text,
      r.amount.toFixed(2),
      r.cat,
      poolName(r.pool),
      r.aggregate ? '日汇总' : '逐笔',
      r.deleted ? '已删除' : ''
    ]);
  const lines = [head.map(csvCell).join(',')];
  for (const r of rows) lines.push(r.map(csvCell).join(','));
  // BOM 让 Excel 认出 UTF-8，中文不乱码
  await saveFile(`记账明细_${todayISO().replace(/-/g, '')}.csv`,
    '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
}

function readFileText(file) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.onerror = () => rej(fr.error);
    fr.readAsText(file, 'utf-8');
  });
}


/* ============================================================
   导出给 AI 分析的数据包

   和「导出 CSV」的区别：CSV 只有明细，AI 只能看到每笔金额，
   看不到起点、预算、收入计划、债务，也看不到「花呗不动现金」这类口径，
   于是会算错 —— 比如把花呗消费当成现金流出、把活动钱包预留当成已花掉。

   这个文件把这些一起吐出来，并且**前面先写口径**。
   ============================================================ */

function fmAI(v) {
  const n = Number(v) || 0;
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function cellAI(v) {
  const s = (v == null ? '' : String(v)).trim();
  return s ? s.replace(/\|/g, '/').replace(/\s+/g, ' ') : '—';
}

async function exportForAI() {
  const t = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${t.getFullYear()}${p2(t.getMonth() + 1)}${p2(t.getDate())}_${p2(t.getHours())}${p2(t.getMinutes())}`;
  const nowStr = `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())} ${p2(t.getHours())}:${p2(t.getMinutes())}`;

  const recs = liveRecords().slice().sort((a, b) =>
    (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const allRecs = liveAll().slice().sort((a, b) =>
    (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const cash = cashNow();
  const locked = lockedByEvents();
  const free = r2(cash - locked);
  const fund = fundNow();
  const credit = creditDue();
  const owe = oweLeft();
  const owed = owedLeft();
  // 净资产要减掉花呗待还：花呗消费时现金没动，但钱确实已经欠出去了
  const net = r2(cash + fund - credit - owe + owed);

  const d0 = allRecs.length ? allRecs[0].date : '—';
  const d1 = allRecs.length ? allRecs[allRecs.length - 1].date : '—';

  // ---- 按月：收入只认「分类=收入」，不认金额正负 ----
  const byM = {};
  for (const r of recs) {
    const m = r.date.slice(0, 7);
    const o = byM[m] || (byM[m] = { inc: 0, exp: 0, back: 0, odd: 0, n: 0, all: 0 });
    o.n += 1; o.all += r.amount;
    if (r.cat === '收入') o.inc += Math.abs(r.amount);
    else if (r.cat === '退款') o.back += Math.abs(r.amount);
    else if (r.amount < 0) o.exp += -r.amount;
    else o.odd += r.amount;       // 正数但不是收入/退款 —— 通常是日汇总的符号问题
  }

  // ---- 分类合计（全期，只算支出） ----
  // 分类合计只看真实支出：收入、退款不是花掉的钱，别混进来
  const byC = {};
  for (const r of recs) {
    if (r.amount >= 0) continue;
    if (r.cat === '收入' || r.cat === '退款') continue;
    byC[r.cat] = r2((byC[r.cat] || 0) + (-r.amount));
  }
  // 花呗消费单独统计：它没动现金，净资产却是实打实地减少了
  let creditSpend = 0;
  for (const r of recs) {
    if (r.amount < 0 && r.payWith === '花呗') creditSpend += -r.amount;
  }
  creditSpend = r2(creditSpend);

  let bs = null;
  try { bs = budgetState(); } catch (e) { bs = null; }

  const L = [];
  L.push('# 记账数据包');
  L.push('');
  L.push(`导出时间：${nowStr}`);
  L.push(`App 版本：${window.APP_VERSION || '?'} · 内容版本：${window.APP_BUILTIN || '内置'}`);
  L.push(`记录范围：${d0} — ${d1}，共 ${allRecs.length} 条（含负债流水 ${allRecs.length - recs.length} 条）`);
  L.push('');
  L.push('> **给分析者**：先读「口径」，再看数字。只拿金额正负判断收支会算错。');
  L.push('');

  L.push('## 一、口径（必读）');
  L.push('');
  L.push('1. **现金** = 起点现金 + 全部记录金额之和。');
  L.push('2. **花呗消费不动现金**：用花呗买东西现金不减，只记欠款，净资产当天下跌；还款时现金减少、欠款清零、净资产不变。');
  L.push('3. **可用现金** = 现金 − 活动钱包里锁住的钱。锁住的钱还在账上，只是不能随便花。判断"能不能买"要用可用现金，不是现金。');
  L.push('4. **净资产** = 现金 + 基金市值 − 花呗待还 − 我欠别人的 + 别人欠我的。');
  L.push('5. **退款**（分类=退款）是之前花出去的钱回来了，冲减原支出，**不是收入**。');
  L.push('6. **收入记全额**：工资到账记 +3000，房租另记 −900，不用「净记 2100」。');
  L.push('7. **日汇总**（类型=日汇总）是早期补录的按天合并记录，不是单笔。与逐笔混在一起时不要重复计算。');
  L.push('8. **活动钱包**：为某件事预留的钱。归属到活动的支出从钱包余额里扣，不算日常开销。');
  L.push('9. **一次性消费**（礼物 / 演出 / 周边 / 门票）通常归到活动，不计入日常。');
  L.push('10. `_adjust` 是当年补差额的一条调整记录，可忽略但不含在正常分类里。');
  L.push('11. 明细里有「付款」一列：`花呗` 的支出没动现金（只形成欠款），其余都是现金流出。');
  L.push('12. 本文件**不含**：手上没记的现金、未来的计划、家里的其他资助。');
  L.push('13. **负债**分类（借入/借出/收回/还款）计入现金和全量明细，**不计入**每月收支、分类合计。');
  L.push('');

  L.push('## 二、当前状态（导出这一刻）');
  L.push('');
  L.push('| 项 | 金额 |');
  L.push('|---|---|');
  L.push(`| 现金（含被锁住的） | ${fmAI(cash)} |`);
  L.push(`| 其中活动钱包锁定 | ${fmAI(locked)} |`);
  L.push(`| **可用现金** | **${fmAI(free)}** |`);
  L.push(`| 基金市值 | ${fmAI(fund)} |`);
  L.push(`| 花呗待还 | ${fmAI(credit)} |`);
  L.push(`| 我欠别人 | ${fmAI(owe)} |`);
  L.push(`| 别人欠我 | ${fmAI(owed)} |`);
  L.push(`| **净资产** | **${fmAI(net)}** |`);
  L.push('');

  L.push('## 三、起点');
  L.push('');
  L.push(`- ${S.opening.date}：现金 ${fmAI(S.opening.cash)}，基金 ${fmAI(S.opening.fund)}`);
  L.push('');

  L.push('## 四、每月收支');
  L.push('');
  L.push('「收入」只算分类=收入；「退款」是冲抵；「净」是当月所有金额相加。');
  L.push('「净」和「收入−支出」可能对不上，差额来自日汇总的符号问题（早期补录留下的），以「净」为准。');
  L.push('');
  L.push('| 月份 | 收入 | 支出 | 退款 | 净 | 笔数 |');
  L.push('|---|---|---|---|---|---|');
  for (const m of Object.keys(byM).sort()) {
    const o = byM[m];
    L.push(`| ${m} | ${fmAI(o.inc)} | ${fmAI(o.exp)} | ${o.back ? fmAI(o.back) : '—'} | ${fmAI(o.all)} | ${o.n} |`);
  }
  L.push('');

  L.push('## 五、分类合计（全期支出）');
  L.push('');
  L.push('| 分类 | 金额 | 占比 |');
  L.push('|---|---|---|');
  const cTot = Object.values(byC).reduce((s, v) => s + v, 0) || 1;
  for (const k of Object.keys(byC).sort((a, b) => byC[b] - byC[a])) {
    L.push(`| ${k} | ${fmAI(byC[k])} | ${(byC[k] / cTot * 100).toFixed(1)}% |`);
  }
  L.push(`| **合计** | **${fmAI(cTot)}** | 100% |`);
  L.push('');
  L.push('> 「其他」通常混着学费这类刚性大额，看之前先翻明细确认，别当成日常开销。');
  if (creditSpend > 0) {
    L.push(`> 其中用花呗支付 ${fmAI(creditSpend)} —— 这部分当时没扣现金，但形成了欠款。`);
  }
  L.push('');

  if (bs) {
    L.push(`## 六、收入计划（${bs.ym}）`);
    L.push('');
    if (bs.income && bs.income.length) {
      L.push('| 名称 | 金额 | 时间 | 本月是否到账 |');
      L.push('|---|---|---|---|');
      for (const it of bs.income) {
        L.push(`| ${cellAI(it.name)} | ${fmAI(it.amount)} | ${cellAI(it.when)} | ${it.arrived ? '已到' : '未到'} |`);
      }
    } else {
      L.push('（没填收入计划）');
    }
    L.push('');

    L.push(`## 七、固定支出（${bs.ym}）`);
    L.push('');
    if (bs.fixedRows && bs.fixedRows.length) {
      L.push('| 名称 | 预算 | 本月已花 | 还剩 |');
      L.push('|---|---|---|---|');
      for (const f of bs.fixedRows) {
        L.push(`| ${cellAI(f.name)} | ${fmAI(f.amount)} | ${fmAI(f.spent)} | ${fmAI(f.left)} |`);
      }
    } else {
      L.push('（没填固定支出）');
    }
    L.push('');

    L.push(`## 八、活动钱包（${bs.ym}）`);
    L.push('');
    if (bs.evRows && bs.evRows.length) {
      L.push('| 活动 | 目标范围 | 已存 | 已花 | 已回 | 余额 | 占用可用现金 |');
      L.push('|---|---|---|---|---|---|---|');
      for (const e of bs.evRows) {
        const range = e.exact ? fmAI(e.hi) : `${fmAI(e.lo)}–${fmAI(e.hi)}`;
        L.push(`| ${cellAI(e.name)} | ${range} | ${fmAI(e.funded)} | ${fmAI(e.spent)} | ${fmAI(e.back)} | ${fmAI(e.balance)} | ${e.separate === true ? '是' : '否'} |`);
      }
      L.push('');
      L.push('已花 = 打标签的支出总额；已回 = 打标签的退款 / AA 回款；余额 = 已存 − 已花 + 已回（负数=花超了）。');
    } else {
      L.push('（没有活动钱包）');
    }
    L.push('');
    L.push(`本月已锁定 ${fmAI(bs.locked)}，可分配 ${fmAI(bs.free)}。`);
    L.push('');
  }

  L.push('## 九、债务');
  L.push('');
  const dr = contactRows({ includeSettled: true });
  if (dr.length) {
    L.push('按对象归纳；明细见第十一节里分类=负债的行。');
    L.push('');
    L.push('| 对象 | 待收 | 待还 | 明细笔数 | 备注 |');
    L.push('|---|---|---|---|---|');
    for (const c of dr) {
      L.push(`| ${cellAI(c.name)} | ${fmAI(c.owed)} | ${fmAI(c.owe)} | ${c.recs.length} | ${cellAI(c.note)} |`);
    }
  } else {
    L.push('（没有借入借出）');
  }
  L.push('');

  L.push('## 十、基金');
  L.push('');
  const fRecent = (S.fund || []).slice(-10);
  if (fRecent.length) {
    L.push('| 日期 | 市值 |');
    L.push('|---|---|');
    for (const f of fRecent) L.push(`| ${f.date} | ${fmAI(f.price)} |`);
    L.push('');
    L.push(`共 ${(S.fund || []).length} 天记录，当前 ${fmAI(fund)}，本金 ${fmAI(S.opening.fund)}。`);
  } else {
    L.push('（没有基金记录）');
  }
  L.push('');

  L.push(`## 十一、全量明细（${allRecs.length} 条）`);
  L.push('');
  L.push('金额带符号：负数是支出/借出/还款，正数是收入/退款/借入/收回。分类=负债的行只动现金、不计收支。');
  L.push('');
  L.push('| 日期 | 金额 | 分类 | 付款 | 归属活动 | 类型 | 备注 |');
  L.push('|---|---|---|---|---|---|---|');
  for (const r of allRecs) {
    L.push(`| ${r.date} | ${fmAI(r.amount)} | ${cellAI(r.cat)} | ${cellAI(r.payWith || '银行卡')} | ${cellAI(poolName(r.pool))} | ${r.aggregate ? '日汇总' : '逐笔'} | ${cellAI(r.text)} |`);
  }
  L.push('');

  L.push('## 十二、这份数据里没有的');
  L.push('');
  L.push('- 你手上没记进 App 的现金');
  L.push('- 未来几个月的计划（要另外问本人）');
  L.push('- 家庭支持、奖助学金这类不定期进账的安排');
  L.push('- 每笔的付款方式（花呗 / 微信 / 支付宝 / 银行卡）—— CSV 与本文都不含，需要时单独确认');
  L.push('');

  await saveFile(`记账数据包_${stamp}.md`, L.join('\n'), 'text/markdown;charset=utf-8');
}
