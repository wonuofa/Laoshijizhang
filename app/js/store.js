/* ============================================================
   store.js — 业务层：加载、增删改、统计、预算
   ============================================================ */
/* 分类：6 个内置支出类 + 用户自己加的 + 收入。
   注意 CATS / EXPENSE_CATS 是 let，不是 const——用户随时能加分类，
   所有引用它们的地方读到的都是最新值（同一份全局变量）。 */
const DEBT_CAT = '负债';   // 借入/借出/偿还，影响现金但不进收支统计
const CREDIT_PAY = '花呗';   // 用花呗/小额贷付：算支出，但现金不动，欠款增加
const PAY_WAYS = ['银行卡', '微信', '支付宝', CREDIT_PAY];
const REFUND_CAT = '退款';   // 钱回来了，但不是收入 —— 要冲减当初那笔支出
const REPAY_CAT = '还欠款';  // 还花呗 / 还借款：动现金，但不进支出
const BASE_CATS = ['吃喝', '玩乐', '交通', '房租水电', '创作', '其他'];
let CATS = BASE_CATS.concat([REFUND_CAT, REPAY_CAT, '收入']);
let EXPENSE_CATS = CATS.filter((c) => c !== '收入' && c !== REFUND_CAT && c !== REPAY_CAT);

function applyCats(custom) {
  const list = (custom || []).filter((c) =>
    c && c !== '收入' && c !== REFUND_CAT && c !== REPAY_CAT && !BASE_CATS.includes(c));
  S.customCats = list;
  CATS = BASE_CATS.concat(list, [REFUND_CAT, REPAY_CAT, '收入']);
  EXPENSE_CATS = CATS.filter((c) => c !== '收入' && c !== REFUND_CAT && c !== REPAY_CAT);
}

/* 预算页的两套用词。只换显示文字，不动任何计算口径。
   plain（默认）：说人话；pro：保留记账/财务的习惯叫法。 */
const TERMS = {
  plain: {
    name: '通俗',
    cash: '手上有', incoming: '还会进账', locked: '已分配', free: '能自由花',
    listenAuto: '跟着这些分类走', listenIncome: '备注里有这几个字就算',
    hit: '对上', overdue: '还没到', short: '还缺', enough: '够了',
    route: '算到',
  },
  pro: {
    name: '专业',
    cash: '可用', incoming: '本月还会到账', locked: '本月已锁定', free: '可分配',
    listenAuto: '监听', listenIncome: '监听备注含',
    hit: '命中', overdue: '该到了', short: '还差', enough: '够了',
    route: '归属',
  },
};
function T() { return TERMS[S.terms] || TERMS.plain; }

const S = {
  records: [],
  fund: [],
  budget: null,
  opening: null,
  customCats: [],
  folds: {},          // 图表卡片展开状态 {key:true}
  terms: 'plain',     // 预算页用词：plain / pro
  chartOrder: {},     // 图表组内顺序 {group:[key]}
  chartHidden: [],    // 被隐藏的图表 key
  debts: [],          // 旧模型：借入 / 借出（迁移后不再使用）
  debtContacts: [],   // 债务对象（按对方归纳，像钱包）
  debtAutoArchive: true,  // 结清后自动隐藏/归档
  debtAutoDelete: false,  // 结清后自动删除条目（默认关）
  smsOn: false,       // 短信自动记账开关
  refundOf: '',       // 这笔退款冲的是哪一笔支出
  repayTarget: '',    // 这笔是还哪个欠款（花呗 或 某个借款 id）
  payWith: '银行卡',   // 这次付款用什么：银行卡 / 微信 / 支付宝 / 花呗
  mode: 'normal',     // normal | stock（炒股模式，伪）
  // 播放参数
  animMs: 150,        // 每笔多少毫秒（越大越慢）
  animLoop: true,     // 播完从头再来
  // 背景图（炒股模式）
  bgSrc: '',          // '' = 用内置图；'custom' = 用户上传，图存在 bgImage
  bgImage: '',        // 用户上传的 dataURL
  bgSize: 78,         // 宽度占屏百分比
  bgX: 100,           // 水平锚点 0=左 50=中 100=右
  bgY: 82,            // 垂直锚点
  bgOpacity: 26,      // 透明度 %
  // 匿名统计
  statOn: true,       // 默认开；公告里给了「不参与」，关掉就不再上报
  devId: '',          // 随机 8 位，首启生成，跟任何账号/硬件无关
  lastPing: '',       // 上次上报的日期（一天最多一次）
  updateNoticeDay: '', // 上次弹更新提示的日期
  creditDueDay: 20,   // 花呗每月几号还
  loaded: false,
  view: 'ledger',
  month: null,
  editing: null,
  pool: '',
  lastBackup: '',
  secure: false,
  persisted: null,
  standalone: false,
  native: false
};

/* 是否跑在安卓原生壳里（Capacitor）。浏览器打开时为 false。 */
function isNative() {
  return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
}
function nativePlugin(name) {
  return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins[name]) || null;
}

/* ---------- 工具 ---------- */
function pad2(n) { return String(n).padStart(2, '0'); }
function todayISO(d) {
  const t = d || new Date();
  return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`;
}
function monthOf(iso) { return iso.slice(0, 7); }
function nowISO() {
  const t = new Date();
  const off = -t.getTimezoneOffset();
  const s = `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}T` +
    `${pad2(t.getHours())}:${pad2(t.getMinutes())}:${pad2(t.getSeconds())}`;
  const sg = off >= 0 ? '+' : '-';
  return `${s}${sg}${pad2(Math.floor(Math.abs(off) / 60))}:${pad2(Math.abs(off) % 60)}`;
}
function uid() {
  const r = crypto.getRandomValues(new Uint8Array(6));
  const hex = Array.from(r).map((b) => b.toString(16).padStart(2, '0')).join('');
  return `r-${Date.now().toString(36)}${hex}`;
}
function money(n) {
  const v = Math.abs(n);
  return v.toLocaleString('zh-CN', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
}
// 账目金额：始终两位小数，右对齐才齐
function money2(n) {
  return Math.abs(n).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function signed(n) { return (n < 0 ? '−' : '+') + money(n); }
// 带符号但不带正号，负数用真正的减号
function minus(n) { return (n < 0 ? '−' : '') + money(n); }

/* ---------- 加载 / 首次种子 ----------
   种子只在「本机完全没数据」时拉一次。
   如果这个站点没带种子（比如公开部署的版本），就按空库启动，
   等用户自己导入备份——不能因此白屏。                        */
async function seedIfEmpty() {
  const cnt = (await DB.all('records')).length;
  if (cnt > 0) return false;
  // ⚠️ 空记录 ≠ 空设备。用户可能已经把起点和预算设好了，只是还没记第一笔。
  // 所以只要 kv 里已经有起点或做过初始化，就一律不再覆盖。
  const inited = await DB.kvGet('onboarded');
  const curOpen = await DB.kvGet('opening');
  if (inited || curOpen) return false;

  let doc = null;
  // 单文件版没有这个文件（也不可能有：fetch 在 file:// 下一定被 CORS 拦），
  // 直接跳过，免得每次首启控制台都报一条红字。
  if (!(typeof window !== 'undefined' && window.APP_SINGLE)) {
    try {
      const r = await fetch('data/ledger.json', { cache: 'no-store' });
      if (r.ok) doc = await r.json();
    } catch (e) { /* 离线 / 没这个文件，都按空库处理 */ }
  }

  if (!doc || !Array.isArray(doc.records)) {
    const empty = { pools: [], income: [], months: {}, seq: 1, iseq: 1 };
    await DB.kvSet('opening', doc && doc.opening ? doc.opening : { date: todayISO(), cash: 0, fund: 0 });
    await DB.kvSet('budget', doc && doc.budget ? doc.budget : empty);
    return false;
  }
  await DB.bulkPut('records', doc.records);
  if (doc.fund && doc.fund.length) await DB.bulkPut('fund', doc.fund);
  await DB.kvSet('opening', doc.opening || { date: todayISO(), cash: 0, fund: 0 });
  await DB.kvSet('budget', doc.budget || { pools: [], income: [], months: {}, seq: 1, iseq: 1 });
  await DB.kvSet('seeded', doc.generated_at || nowISO());
  return true;
}

async function loadAll() {
  await seedIfEmpty();
  const [debts, debtContacts] = await Promise.all([DB.all('debts'), DB.all('debtContacts')]);
  S.debts = debts || [];
  S.debtContacts = debtContacts || [];
  const [recs, fund, opening, budget, lastBackup, cats, folds, terms, layout, debtAutoArchive, debtAutoDelete] = await Promise.all([
    DB.all('records'), DB.all('fund'), DB.kvGet('opening'), DB.kvGet('budget'),
    DB.kvGet('lastBackup'), DB.kvGet('cats'), DB.kvGet('folds'), DB.kvGet('terms'),
    DB.kvGet('chartLayout'), DB.kvGet('debtAutoArchive'), DB.kvGet('debtAutoDelete')
  ]);
  S.debtAutoArchive = debtAutoArchive !== false;
  S.debtAutoDelete = debtAutoDelete === true;
  if (layout) { S.chartOrder = layout.order || {}; S.chartHidden = layout.hidden || []; }
  S.folds = folds || {};
  S.terms = terms === 'pro' ? 'pro' : 'plain';
  S.records = recs.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id < b.id ? -1 : 1)));
  S.fund = fund.sort((a, b) => (a.date < b.date ? -1 : 1));
  S.opening = opening || { date: todayISO(), cash: 0, fund: 0 };
  S.budget = budget || { pools: [], income: [], months: {}, seq: 1, iseq: 1 };
  if (!S.budget.months) S.budget.months = {};
  applyCats(cats || []);
  S.lastBackup = lastBackup || '';
  S.month = monthOf(todayISO());
  let dirty = migrateFixed();
  if (migrateEventRange()) dirty = true;
  if (dirty) await saveBudget();
  await migrateDebtModel();
  S.loaded = true;
}

/* ---------- 自定义分类 ---------- */
async function addCat(name) {
  const n = String(name || '').trim().replace(/\s+/g, ' ');
  if (!n) throw new Error('还没写名字');
  if (n.length > 8) throw new Error('名字太长，8 个字以内');
  if (n === '收入') throw new Error('「收入」是内置的');
  if (CATS.includes(n)) throw new Error('已经有这个分类了');
  applyCats((S.customCats || []).concat([n]));
  await DB.kvSet('cats', S.customCats);
  return n;
}

async function delCat(name) {
  applyCats((S.customCats || []).filter((c) => c !== name));
  await DB.kvSet('cats', S.customCats);
  // 已经用这个分类记过的账不动，历史照旧显示原名
}

// 某个分类被用过多少次（删分类前给用户看）
function catUsage(name) {
  return liveRecords().filter((r) => r.cat === name).length;
}

async function saveBudget() { await DB.kvSet('budget', S.budget); }

/* ---------- 记录增删改 ---------- */
async function addRecord(it) {
  const now = nowISO();
  const rec = {
    id: uid(),
    date: it.date || todayISO(),
    text: (it.text || '').trim(),
    amount: Math.round(Number(it.amount) * 100) / 100,
    cat: it.cat || '吃喝',
    pool: it.pool || '',          // 归属哪个活动钱包，空 = 不归属
    aggregate: false,
    deleted: false,
    created_at: now,
    updated_at: now
  };
  // 债务流水要带方向、对象、种类，余额才能从流水算出来
  if (it.debtDir) rec.debtDir = it.debtDir;
  if (it.debtKind) rec.debtKind = it.debtKind;
  if (it.debtContactId) rec.debtContactId = it.debtContactId;
  if (it.debtDue) rec.debtDue = it.debtDue;
  if (it.debtNote) rec.debtNote = it.debtNote;
  // 退款记着它是退哪一笔，统计时冲减那一笔的分类
  if (it.refundOf) rec.refundOf = it.refundOf;
  // 付款方式：花呗是「没付钱但欠了钱」，不能动现金
  if (it.payWith && it.payWith !== '银行卡') rec.payWith = it.payWith;
  // 花呗消费记下这笔最晚哪天还，明细里能直接看到
  if (it.payWith === CREDIT_PAY) rec.creditDueDate = it.creditDueDate || nextCreditDue(it.date);
  // 还花呗的那笔：现金出去了，欠款减少，但不是消费
  if (it.creditRepay) rec.creditRepay = it.creditRepay;
  S.records.push(rec);
  S.records.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id < b.id ? -1 : 1)));
  await DB.put('records', rec);
  return rec;
}

async function updateRecord(id, patch) {
  const rec = S.records.find((r) => r.id === id);
  if (!rec) return null;
  Object.assign(rec, patch, { updated_at: nowISO() });
  rec.amount = Math.round(Number(rec.amount) * 100) / 100;
  await DB.put('records', rec);
  S.records.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id < b.id ? -1 : 1)));
  return rec;
}

async function deleteRecord(id) {
  const rec = S.records.find((r) => r.id === id);
  if (!rec) return;
  rec.deleted = true;
  rec.updated_at = nowISO();
  await DB.put('records', rec);
}

async function setFund(dateISO, price) {
  const v = { date: dateISO, price: Math.round(Number(price) * 100) / 100 };
  const i = S.fund.findIndex((f) => f.date === dateISO);
  if (i >= 0) S.fund[i] = v; else S.fund.push(v);
  S.fund.sort((a, b) => (a.date < b.date ? -1 : 1));
  await DB.put('fund', v);
  return v;
}

/* 起点：现金曲线的锚。改了等于把整条线整体平移，
   所以只在初始化 / 用户明确要改的时候动它。 */
async function setOpening(o) {
  const cur = S.opening || {};
  S.opening = {
    date: (o && o.date) || cur.date || todayISO(),
    cash: r2(o && o.cash != null ? o.cash : cur.cash),
    fund: r2(o && o.fund != null ? o.fund : cur.fund)
  };
  await DB.kvSet('opening', S.opening);
  return S.opening;
}

/* ---------- 派生数据 ---------- */
function liveAll() { return S.records.filter((r) => !r.deleted); }
/* 统计口径：排除负债记录。
   负债会影响现金（dailyNet 用 liveAll），但它不是收入也不是支出，
   混进分类统计会让「本月花了多少」凭空多出几万。 */
function liveRecords() { return liveAll().filter((r) => r.cat !== DEBT_CAT); }

function dailyNet() {
  const m = new Map();
  for (const r of liveAll()) {
    // 花呗消费没从手上出钱，不参与现金流
    if (r.payWith === CREDIT_PAY) continue;
    m.set(r.date, (m.get(r.date) || 0) + r.amount);
  }
  return m;
}

function cashSeries() {
  const net = dailyNet();
  const days = Array.from(net.keys()).sort();
  let c = Number(S.opening.cash) || 0;
  const out = [{ date: S.opening.date, cash: c }];
  for (const d of days) { c += net.get(d) || 0; out.push({ date: d, cash: Math.round(c * 100) / 100 }); }
  return out;
}

function cashNow() {
  const s = cashSeries();
  return s[s.length - 1].cash;
}

/**
 * 活动钱包里「已经锁定、不该算进可用现金」的部分。
 *
 * 为什么需要：活动钱包的 funded 只是一个计划数字，钱其实还在账上。
 * 但用户看到「现金 2500 / 双十一已经存了 1000」会以为还能花 2500 —— 实际只剩 1500。
 * 勾了「从现金中分离」的活动，它的余额（不是已存）就从可用现金里扣走。
 *
 * 扣余额而不是扣已存：花掉的那部分已经是真实流出了，重复扣会算两遍。
 * 老活动没有这个字段，按「不分离」处理，避免历史账目突然跳变。
 */
function lockedByEvents() {
  let sum = 0;
  for (const e of evRows(S.month)) {
    if (e.separate !== true) continue;
    if (e.balance > 0) sum += e.balance;
  }
  return r2(sum);
}

/** 可用现金 = 总现金 − 活动里锁住的 */
function cashFree() {
  return r2(cashNow() - lockedByEvents());
}

function fundNow() {
  return S.fund.length ? S.fund[S.fund.length - 1].price : (Number(S.opening.fund) || 0);
}

function totalNow() { return Math.round((cashNow() + fundNow()) * 100) / 100; }

/* 退款不占「退款」这个分类，而是冲减它退的那笔支出所属的分类。
   比如吃喝花了 20、退了 5，那类目里吃喝就是 −15。
   找不到原单就冲「其他」—— 至少不会虚增收入。 */
function refundTarget(r) {
  if (!r.refundOf) return '其他';
  const src = S.records.find((x) => x.id === r.refundOf);
  if (!src || src.deleted) return '其他';
  return (src.cat && src.cat !== '收入' && src.cat !== REFUND_CAT) ? src.cat : '其他';
}

function aggInto(m, r) {
  if (r.cat === REFUND_CAT) {
    const t = refundTarget(r);
    m[t] = (m[t] || 0) + r.amount;
  } else {
    m[r.cat] = (m[r.cat] || 0) + r.amount;
  }
}

function dayAgg(iso) {
  const m = {};
  for (const r of liveRecords()) if (r.date === iso) aggInto(m, r);
  return m;
}

function monthAgg(ym) {
  const m = {};
  for (const c of CATS) m[c] = 0;
  for (const r of liveRecords()) if (r.date.slice(0, 7) === ym) aggInto(m, r);
  return m;
}

// 迁移时补的舍入差额（cat:'_adjust'）这类内部标记，界面上统一显示「调整」。
// 自定义分类、以及已经删掉的分类，都照原名显示，不要偷换成「调整」。
function catLabel(c) {
  if (!c || c === '_adjust') return '调整';
  return c;
}

// 一组聚合里的支出总额（正数）。不依赖 EXPENSE_CATS，
// 因为历史记录里可能有现在列表里已经没有的分类。
function expSum(m) {
  let s = 0;
  for (const k in m) if (k !== '收入' && m[k] < 0) s += -m[k];
  return s;
}

function monthExpense(ym) {
  return -expSum(monthAgg(ym));      // 保持原来的符号约定：支出是负数
}

function allMonths() {
  const set = new Set(liveRecords().map((r) => r.date.slice(0, 7)));
  return Array.from(set).sort();
}

/* ============================================================
   债务：按「对象」归纳，流水就是明细
   - debtContacts：对象（对方），像钱包一样，一个对象下面多笔操作
   - 每笔操作就是一条 cat='负债' 的账本流水：
       借出 / 收回（debtDir='owed'）
       借入 / 还款（debtDir='owe'）
     amount 就是现金方向：借出/还款为负，借入/收回为正
   - 余额全部从流水算出来；改/删流水自动同步，不会再有一份「债务余额」对不上
   ============================================================ */
function debtContactsAll() { return (S.debtContacts || []).filter((c) => !c.deleted); }
function debtContactById(id) {
  return (S.debtContacts || []).find((c) => c.id === id && !c.deleted) || null;
}
function debtRecordsAll() {
  return liveAll().filter((r) => r.cat === DEBT_CAT && r.debtDir);
}
function contactDebtRecords(cid) {
  return liveAll()
    .filter((r) => r.cat === DEBT_CAT && r.debtContactId === cid)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1
      : ((a.created_at || '') < (b.created_at || '') ? -1 : 1)));
}
function contactTotals(cid) {
  let owed = 0, owe = 0;
  for (const r of liveAll()) {
    if (r.cat !== DEBT_CAT || r.debtContactId !== cid) continue;
    if (r.debtDir === 'owed') owed -= r.amount;      // 借出 -，收回 +
    else if (r.debtDir === 'owe') owe += r.amount;   // 借入 +，还款 -
  }
  return { owed: r2(Math.max(0, owed)), owe: r2(Math.max(0, owe)) };
}
// 欠别人的 / 别人欠我的总额：全部从流水算
function oweLeft() {
  let s = 0;
  for (const r of liveAll()) if (r.cat === DEBT_CAT && r.debtDir === 'owe') s += r.amount;
  return r2(Math.max(0, s));
}
function owedLeft() {
  let s = 0;
  for (const r of liveAll()) if (r.cat === DEBT_CAT && r.debtDir === 'owed') s -= r.amount;
  return r2(Math.max(0, s));
}
function contactRows(opts) {
  const includeSettled = !!(opts && opts.includeSettled);
  const rows = debtContactsAll().map((c) => {
    const recs = contactDebtRecords(c.id);
    const t = contactTotals(c.id);
    let due = '';
    for (const r of recs) {
      if (r.debtDue && (r.debtKind === '借出' || r.debtKind === '借入')) {
        if (!due || r.debtDue < due) due = r.debtDue;
      }
    }
    return { ...c, recs, owed: t.owed, owe: t.owe, dueDate: due,
             done: t.owed <= 0.005 && t.owe <= 0.005 };
  }).sort((a, b) => {
    const ad = a.done ? 1 : 0, bd = b.done ? 1 : 0;
    if (ad !== bd) return ad - bd;
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN');
  });
  return includeSettled ? rows : rows.filter((x) => !x.done);
}
// 兼容旧函数名
function debtRows() { return contactRows({ includeSettled: true }); }
function debtsAll() { return []; }

async function ensureDebtContact(name, note) {
  const nm = String(name || '').trim();
  if (!nm) return null;
  const ex = debtContactsAll().find((c) => c.name === nm);
  if (ex) return ex;
  const now = nowISO();
  const c = { id: uid(), name: nm, note: (note || '').trim(), created_at: now, updated_at: now, deleted: false };
  await DB.put('debtContacts', c);
  S.debtContacts = await DB.all('debtContacts');
  return c;
}

/** 记一笔债务操作：kind = 借出 / 借入 / 收回 / 还款 */
async function addDebtOp(o) {
  const kind = o.kind;
  const sign = (kind === '借出' || kind === '还款') ? -1 : 1;
  const dir = (kind === '借出' || kind === '收回') ? 'owed' : 'owe';
  const amt = Math.abs(r2(o.amount));
  if (!(amt > 0) || !o.contactId) return null;
  const c = debtContactById(o.contactId);
  if (!c) return null;
  const note = String(o.note || '').trim();
  const text = note ? (kind + ' · ' + c.name + ' · ' + note) : (kind + ' · ' + c.name);
  return addRecord({
    date: o.date || todayISO(),
    text,
    amount: sign * amt,
    cat: DEBT_CAT,
    debtDir: dir,
    debtKind: kind,
    debtContactId: c.id,
    debtDue: (kind === '借出' || kind === '借入') ? (o.dueDate || '') : '',
    debtNote: note,
  });
}

/** 结清后自动删除：把该对象下全部明细软删（余额为 0 时净现金影响为 0） */
async function settleContactIfNeeded(cid) {
  if (!S.debtAutoDelete) return false;
  const t = contactTotals(cid);
  if (t.owed > 0.005 || t.owe > 0.005) return false;
  const recs = contactDebtRecords(cid);
  const now = nowISO();
  for (const r of recs) { r.deleted = true; r.updated_at = now; await DB.put('records', r); }
  const c = (S.debtContacts || []).find((x) => x.id === cid);
  if (c) { c.deleted = true; c.updated_at = now; await DB.put('debtContacts', c); }
  S.debtContacts = await DB.all('debtContacts');
  return true;
}

/* 花呗/小额贷欠了多少：用花呗花掉的 − 已经还掉的 */
function creditDue() {
  let spend = 0, repay = 0;
  for (const r of liveAll()) {
    if (r.deleted) continue;
    if (r.payWith === CREDIT_PAY) spend += -r.amount;
    if (r.creditRepay) repay += -r.amount;
  }
  return r2(Math.max(0, spend - repay));
}

/**
 * 花呗每月几号还。存 kv，第一次用花呗时问一次。
 * 记账时按这个算出「这笔最晚哪天还」。
 */
function creditDueDay() {
  const n = Number(S.creditDueDay);
  return (n >= 1 && n <= 28) ? n : 20;
}

/** 按还款日算某天之后最近的一次还款日 */
function nextCreditDue(fromISO) {
  const day = creditDueDay();
  const base = fromISO ? new Date(fromISO + 'T00:00:00') : new Date();
  const y = base.getFullYear();
  const m = base.getMonth();
  const d = base.getDate();
  // 当月还款日还没过就还当月，否则下个月
  const target = new Date(y, d <= day ? m : m + 1, day);
  // 不能用 toISOString：它转 UTC，东八区会把 25 号变成 24 号
  const p2 = (n) => String(n).padStart(2, '0');
  return target.getFullYear() + '-' + p2(target.getMonth() + 1) + '-' + p2(target.getDate());
}

/** 花呗欠款里，已经过了还款日的部分（用来提醒） */
function creditOverdue() {
  const today = todayISO();
  let sum = 0;
  for (const r of liveAll()) {
    if (r.deleted || r.payWith !== CREDIT_PAY) continue;
    if (r.creditDueDate && r.creditDueDate < today) sum += -r.amount;
  }
  // 已经还掉的先不分摊，粗略扣一下总额
  const repaid = liveAll().filter((r) => r.creditRepay && !r.deleted)
    .reduce((a, r) => a + (-r.amount), 0);
  return r2(Math.max(0, sum - repaid));
}

function netNow() { return r2(cashNow() + fundNow() - creditDue() - oweLeft() + owedLeft()); }

function debtSpanText(d) {
  if (!d.dueDate) return '';
  const dd = Math.ceil((new Date(d.dueDate + 'T00:00:00') - new Date(todayISO() + 'T00:00:00')) / 86400000);
  if (dd < 0) return `逾期 ${-dd} 天`;
  if (dd === 0) return '今天就到期';
  return `${dd} 天后到期`;
}

/**
 * 所有「可以还的欠款」：花呗 + 欠别人的对象
 * 花呗不建对象，单独走 kind='credit'。
 */
function debtTargets() {
  const out = [];
  out.push({ id: 'credit', name: CREDIT_PAY, left: creditDue(), kind: 'credit' });
  for (const c of contactRows({ includeSettled: false })) {
    if (c.owe > 0) out.push({ id: c.id, name: c.name, left: c.owe, kind: 'contact', raw: c });
  }
  return out.filter((x) => x.kind === 'credit' || x.left > 0);
}

/**
 * 还一笔欠款（记账页「还欠款」用）
 * 效果：现金减少、欠款减少、**不进支出统计**。
 */
async function repayDebt(target, amt, date, note) {
  let v = Math.abs(Number(amt) || 0);
  if (!(v > 0)) return null;
  const d = date || todayISO();
  if (target.kind === 'credit') {
    const due = creditDue();
    if (due <= 0) return null;
    if (v > due) v = due;
    return addRecord({
      date: d,
      text: note || ('还 ' + CREDIT_PAY),
      amount: -v,
      cat: DEBT_CAT,
      creditRepay: CREDIT_PAY,
    });
  }
  const c = debtContactById(target.id);
  if (!c) return null;
  const t = contactTotals(c.id);
  if (t.owe <= 0) return null;
  if (v > t.owe) v = t.owe;
  const rec = await addRecord({
    date: d,
    text: note || ('还款 · ' + c.name),
    amount: -v,
    cat: DEBT_CAT,
    debtDir: 'owe',
    debtKind: '还款',
    debtContactId: c.id,
  });
  await settleContactIfNeeded(c.id);
  return rec;
}

/** 旧 debts 实体 + 无关联流水 → 对象模型（只跑一次） */
async function migrateDebtModel() {
  let done = null;
  try { done = await DB.kvGet('debtModelV2'); } catch (e) {}
  if (done) return;
  S.debtContacts = (await DB.all('debtContacts')) || [];
  const debts = (await DB.all('debts')) || [];
  const byName = (n) => S.debtContacts.find((c) => !c.deleted && c.name === n);
  const ensure = async (nm, note) => {
    let name = String(nm || '').trim();
    if (!name) name = '未命名';
    const ex = byName(name);
    if (ex) return ex;
    const now = nowISO();
    const c = { id: uid(), name, note: (note || '').trim(), created_at: now, updated_at: now, deleted: false };
    await DB.put('debtContacts', c);
    S.debtContacts.push(c);
    return c;
  };
  for (const d of debts) if (d && d.name && !d.deleted) await ensure(d.name, '');
  // 先给旧流水补 kind / 对象
  for (const r of S.records) {
    if (!r || r.deleted || r.cat !== DEBT_CAT || !r.debtDir || r.debtContactId) continue;
    const kind = r.debtDir === 'owed'
      ? (r.amount < 0 ? '借出' : '收回')
      : (r.amount > 0 ? '借入' : '还款');
    const m = String(r.text || '').match(/^(借入|借出|还款|还|收回)\s*·\s*(.+)$/);
    let c = null;
    if (m) {
      const nm = m[2].trim();
      c = byName(nm) || byName(nm.split(/\s*·\s*/)[0].trim());
      if (!c) c = await ensure(nm.split(/\s*·\s*/)[0].trim(), '');
    }
    if (!c) {
      const names = Array.from(new Set(debts.filter((d) => d && !d.deleted && d.dir === r.debtDir).map((d) => d.name).filter(Boolean)));
      if (names.length === 1) c = await ensure(names[0], '');
      else if (names.length) {
        const abs = Math.abs(r.amount);
        const d2 = debts.find((d) => d && !d.deleted && d.dir === r.debtDir
          && (Math.abs(Number(d.amount) - abs) < 0.01 || Math.abs(Number(d.paid || 0) - abs) < 0.01));
        if (d2) c = await ensure(d2.name, '');
      }
      if (!c && S.debtContacts.length === 1) c = S.debtContacts[0];
      if (!c) c = await ensure('其他', '');
    }
    r.debtKind = kind;
    r.debtContactId = c.id;
    r.updated_at = r.updated_at || nowISO();
    await DB.put('records', r);
  }
  // 老数据若连本金/还款流水都没有，补出来，保证升级后余额和旧账一致
  const usedPrincipal = new Set();
  for (const d of debts) {
    if (!d || d.deleted || !d.name) continue;
    const c = byName(d.name);
    if (!c) continue;
    const kind = d.dir === 'owed' ? '借出' : '借入';
    const amt = Math.abs(Number(d.amount) || 0);
    const match = S.records.find((r) => !r.deleted && !usedPrincipal.has(r.id) && r.cat === DEBT_CAT
      && r.debtContactId === c.id && r.debtDir === d.dir && r.amount !== undefined
      && Math.abs(Math.abs(r.amount) - amt) < 0.01 && ((r.amount > 0) === (d.dir === 'owe')));
    if (match) usedPrincipal.add(match.id);
    if (!match && amt > 0) {
      const sign = d.dir === 'owed' ? -1 : 1;
      const now = nowISO();
      const rec = { id: uid(), date: d.startDate || todayISO(), text: kind + ' · ' + c.name,
        amount: sign * amt, cat: DEBT_CAT, pool: '', aggregate: false, deleted: false,
        created_at: now, updated_at: now, debtDir: d.dir, debtKind: kind,
        debtContactId: c.id, debtDue: d.dueDate || '', debtNote: d.note || '' };
      S.records.push(rec);
      await DB.put('records', rec);
    }
    const paid = Number(d.paid) || 0;
    if (paid > 0) {
      const rk = d.dir === 'owed' ? '收回' : '还款';
      const repayPositive = d.dir === 'owed';
      const sum = S.records.filter((r) => !r.deleted && r.cat === DEBT_CAT && r.debtContactId === c.id
        && r.debtDir === d.dir && ((r.amount > 0) === repayPositive))
        .reduce((s, r) => s + Math.abs(r.amount), 0);
      const diff = r2(paid - sum);
      if (diff > 0.005) {
        const sign = rk === '收回' ? 1 : -1;
        const now = nowISO();
        const rec = { id: uid(), date: d.startDate || todayISO(), text: rk + ' · ' + c.name,
          amount: sign * diff, cat: DEBT_CAT, pool: '', aggregate: false, deleted: false,
          created_at: now, updated_at: now, debtDir: d.dir, debtKind: rk, debtContactId: c.id };
        S.records.push(rec);
        await DB.put('records', rec);
      }
    }
  }
  S.records.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id < b.id ? -1 : 1)));
  await DB.kvSet('debtModelV2', 1);
}

/* ============================================================
   「财务状态」：一条日期轴上，现金 / 负债 / 净资产三条线
   负债余额 = Σ(owe 记录的金额)——借入是正、还款是负，累计就是还欠多少
   应收余额 = −Σ(owed 记录的金额)——借出是负、收回是正
   ============================================================ */
function finSeries() {
  const cash = cashSeries();
  const fund = fundNow();
  // 按日期累计债务（含花呗）
  const oweBy = new Map(), owedBy = new Map(), creditBy = new Map();
  for (const r of liveAll()) {
    if (r.debtDir) {
      const m = r.debtDir === 'owe' ? oweBy : owedBy;
      m.set(r.date, (m.get(r.date) || 0) + r.amount);
    }
    if (r.payWith === CREDIT_PAY) {
      creditBy.set(r.date, (creditBy.get(r.date) || 0) + (-r.amount));
    }
    if (r.creditRepay) {
      creditBy.set(r.date, (creditBy.get(r.date) || 0) + r.amount);
    }
  }
  let owe = 0, owed = 0, credit = 0;
  const out = [];
  for (const p of cash) {
    owe = r2(owe + (oweBy.get(p.date) || 0));
    owed = r2(owed - (owedBy.get(p.date) || 0));
    credit = r2(credit + (creditBy.get(p.date) || 0));
    const oweAll = r2(Math.max(0, owe) + Math.max(0, credit));
    out.push({ date: p.date, cash: p.cash, owe: oweAll, owed: Math.max(0, owed),
               net: r2(p.cash + fund - oweAll + Math.max(0, owed)) });
  }
  return out;
}

/* ---------- 图表用的派生数据 ---------- */
// 近 n 个月的收支（末尾对齐当前查看的月份）
function monthlySeries(n) {
  const [y, m] = S.month.split('-').map(Number);
  const out = [];
  for (let k = n - 1; k >= 0; k--) {
    const d = new Date(y, m - 1 - k, 1);
    const ym = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
    const a = monthAgg(ym);
    let inc = 0, exp = 0;
    for (const c in a) {
      if (c === '收入') inc += a[c];
      else if (a[c] < 0) exp += -a[c];
    }
    out.push({ ym, label: `${d.getMonth() + 1}月`, inc: r2(inc), exp: r2(exp), net: r2(inc - exp), empty: !inc && !exp, partial: ym === S.month });
  }
  return out;
}

// 每个活动实际花掉多少（支出减退款）。含已归档的，年度复盘要看全。
function eventSpendAll() {
  const evs = (S.budget.pools || []).filter((p) => p.kind === 'event');
  const sum = new Map();
  for (const r of liveRecords()) {
    if (!r.pool) continue;
    sum.set(r.pool, (sum.get(r.pool) || 0) - r.amount);
  }
  return evs
    .map((e) => ({ id: e.id, name: e.name, spent: r2(sum.get(e.id) || 0), archived: !!e.archived }))
    .filter((x) => x.spent > 0)
    .sort((a, b) => b.spent - a.spent);
}

// 分类趋势：近 n 个月每个分类的支出
function catSeries(n) {
  const ms = monthlySeries(n).filter((x) => !x.empty);
  const cats = [];
  const data = {};
  for (const it of ms) {
    const a = monthAgg(it.ym);
    for (const c in a) {
      if (c === '收入' || a[c] >= 0) continue;
      if (!cats.includes(c)) cats.push(c);
      if (!data[c]) data[c] = {};
      data[c][it.ym] = r2(-a[c]);
    }
  }
  // 按总额从大到小，保证颜色顺序稳定、重要的分类在最下面
  const total = {};
  for (const c of cats) total[c] = Object.values(data[c]).reduce((s, v) => s + v, 0);
  cats.sort((a, b) => total[b] - total[a]);
  // 只留前 6 个，其余合并成「其他」
  let shown = cats.slice(0, 6);
  if (cats.length > 6) {
    const rest = cats.slice(6);
    data['其他合并'] = {};
    for (const it of ms) {
      data['其他合并'][it.ym] = r2(rest.reduce((s, c) => s + (data[c][it.ym] || 0), 0));
    }
    shown = shown.concat(['其他合并']);
  }
  return { ms, cats: shown, data };
}

/* 本月 vs 上月：同样只算前 N 天，否则月初和整月比没有意义 */
function compareMonths() {
  const [y, m] = S.month.split('-').map(Number);
  const pd = new Date(y, m - 2, 1);
  const prev = `${pd.getFullYear()}-${pad2(pd.getMonth() + 1)}`;
  const today = todayISO();
  const curDay = today.slice(0, 7) === S.month ? Number(today.slice(8, 10)) : 99;
  const build = (ym, upto) => {
    const dim = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate();
    const n = Math.min(upto, dim);
    let acc = 0;
    const pts = [];
    for (let d = 1; d <= n; d++) {
      acc = r2(acc + expSum(dayAgg(`${ym}-${pad2(d)}`)));
      pts.push(acc);
    }
    return { ym, label: `${Number(ym.slice(5, 7))}月`, pts, total: acc, days: n };
  };
  const a = build(S.month, curDay);
  const b = build(prev, curDay);
  return { cur: a, prev: b, diff: r2(a.total - b.total) };
}

/* 备注词频。你的备注本来就短，整条当一个「词」，不切分词。 */
function noteFrequency(n) {
  const map = new Map();
  for (const r of liveRecords()) {
    if (r.amount >= 0 || r.aggregate) continue;
    const t = (r.text || '').trim();
    if (!t || t === '日汇总') continue;
    const o = map.get(t) || { text: t, n: 0, sum: 0 };
    o.n += 1;
    o.sum = r2(o.sum - r.amount);
    map.set(t, o);
  }
  return Array.from(map.values()).sort((a, b) => b.sum - a.sum).slice(0, n || 10);
}

/* 全年花得最多的几天 */
function topDays(n) {
  const map = dailyExpenseMap();
  return Object.keys(map)
    .map((d) => ({ date: d, v: map[d] }))
    .sort((a, b) => b.v - a.v)
    .slice(0, n || 10);
}

/* 连续不花钱的纪录 */
function noSpendStreak() {
  const recs = liveRecords();
  if (!recs.length) return null;
  const spend = new Set(recs.filter((r) => r.amount < 0).map((r) => r.date));
  const d0 = new Date(recs[0].date + 'T00:00:00');
  const d1 = new Date(recs[recs.length - 1].date + 'T00:00:00');
  let best = 0, bestEnd = null, run = 0;
  for (const d = new Date(d0); d <= d1; d.setDate(d.getDate() + 1)) {
    const iso = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    if (spend.has(iso)) { run = 0; continue; }
    run += 1;
    if (run > best) { best = run; bestEnd = iso; }
  }
  // 当前连击（从最后一天往回数）
  let cur = 0;
  for (const d = new Date(d1); d >= d0; d.setDate(d.getDate() - 1)) {
    const iso = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    if (spend.has(iso)) break;
    cur += 1;
  }
  return { best, bestEnd, cur, total: Math.round((d1 - d0) / 86400000) + 1 };
}

/* 某月每天的净额（收入为正、支出为负），给「股票式」的柱状用 */
function monthDailyNet(ym) {
  const m = {};
  for (const r of liveRecords()) {
    if (r.date.slice(0, 7) !== ym) continue;
    const d = Number(r.date.slice(8, 10));
    m[d] = r2((m[d] || 0) + r.amount);
  }
  const dim = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate();
  const out = [];
  for (let d = 1; d <= dim; d++) out.push(r2(m[d] || 0));
  return out;
}

/* 花的钱折成高铁里程：按二等座约 0.42 元/公里（京沪 553 / 1318）。
   这个数字只是个换算尺，用来把金额变成「距离」这种更有体感的东西。
   城市距离是北京出发的直线距离，不是铁路里程。 */
const HSR_YUAN_PER_KM = 0.42;
const HSR_CN = [
  { name: '上海', km: 1067 }, { name: '广州', km: 1890 },
  { name: '乌鲁木齐', km: 2400 }, { name: '拉萨', km: 2550 },
];
const HSR_INTL = [
  { name: '首尔', km: 955 }, { name: '东京', km: 2100 },
  { name: '新加坡', km: 4470 }, { name: '迪拜', km: 5850 },
  { name: '伦敦', km: 8140 }, { name: '纽约', km: 11000 },
  { name: '开普敦', km: 12900 },
];
function hsrCompare(amount) {
  const km = amount / HSR_YUAN_PER_KM;
  const pack = (list) => list.map((c) => ({ ...c, times: km / c.km, reach: km >= c.km }));
  // 花得少就只比国内；够飞出国了再把国外摆出来
  const showIntl = km >= 3000;
  return { km, cn: pack(HSR_CN), intl: showIntl ? pack(HSR_INTL) : [] };
}

/* 每天的 K 线：开=前一天收盘的累计，收=当天收盘，高/低=当天过程里的峰谷。
   ⚠️ 只有日终一条汇总是画不出真 K 线的，日内峰谷靠「当天记录的录入顺序」近似。 */
/**
 * 当月记录，严格按「日期 → 录入时间」排。
 * 动画要一笔一笔放，顺序乱了曲线就会自己抖。
 */
function monthRecordsOrdered(ym) {
  return liveRecords()
    .filter((r) => r.date.slice(0, 7) === ym)
    .slice()
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      const ca = a.created_at || '', cb = b.created_at || '';
      if (ca !== cb) return ca < cb ? -1 : 1;
      return a.id < b.id ? -1 : 1;
    });
}

/** 把一批记录折成 K 线（同 monthCandles，但不自己筛月，供动画传子集） */
function candlesOf(recs, ym) {
  const map = new Map();
  for (const r of recs) {
    const d = Number(r.date.slice(8, 10));
    if (!map.has(d)) map.set(d, []);
    map.get(d).push(r.amount);
  }
  const dim = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate();
  const out = [];
  let acc = 0;
  for (let d = 1; d <= dim; d++) {
    const list = map.get(d) || [];
    const open = acc;
    let hi = acc, lo = acc;
    for (const v of list) {
      acc = r2(acc + v);
      if (acc > hi) hi = acc;
      if (acc < lo) lo = acc;
    }
    out.push({ d, o: open, c: acc, h: hi, l: lo, n: list.length });
  }
  return out;
}

function monthCandles(ym) {
  const map = new Map();
  for (const r of liveRecords()) {
    if (r.date.slice(0, 7) !== ym) continue;
    const d = Number(r.date.slice(8, 10));
    if (!map.has(d)) map.set(d, []);
    map.get(d).push(r.amount);
  }
  const dim = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate();
  const out = [];
  let acc = 0;
  for (let d = 1; d <= dim; d++) {
    const list = map.get(d) || [];
    const open = acc;
    let hi = acc, lo = acc;
    for (const v of list) {
      acc = r2(acc + v);
      if (acc > hi) hi = acc;
      if (acc < lo) lo = acc;
    }
    out.push({ d, o: open, c: acc, h: hi, l: lo, n: list.length });
  }
  return out;
}

/* 收入从哪来：家庭 / 劳动 / 其他 */
function incomeSources() {
  let family = 0, labor = 0, other = 0;
  const FAM = ['生活费', '饭补', '压岁'];
  const LAB = ['工资', '外拍', '劳务', '稿费', '兼职', '项目'];
  for (const r of liveRecords()) {
    if (r.amount <= 0 || r.cat !== '收入') continue;
    const t = r.text || '';
    if (FAM.some((k) => t.includes(k))) family += r.amount;
    else if (LAB.some((k) => t.includes(k))) labor += r.amount;
    else other += r.amount;
  }
  return { family: r2(family), labor: r2(labor), other: r2(other),
           total: r2(family + labor + other) };
}

/* 月份 × 分类 矩阵（近 n 个月） */
function catMatrix(n) {
  const ms = monthlySeries(n).filter((x) => !x.empty);
  const cats = [];
  const cell = {};
  for (const it of ms) {
    const a = monthAgg(it.ym);
    for (const c in a) {
      if (c === '收入' || a[c] >= 0 || c[0] === '_') continue;   // _adjust 这类内部项不显示
      if (!cats.includes(c)) cats.push(c);
      cell[`${it.ym}|${c}`] = r2(-a[c]);
    }
  }
  const totals = {};
  for (const c of cats) totals[c] = ms.reduce((s, m) => s + (cell[`${m.ym}|${c}`] || 0), 0);
  cats.sort((a, b) => totals[b] - totals[a]);
  return { ms: ms.map((m) => ({ ym: m.ym, label: m.label })), cats: cats.slice(0, 8), cell };
}

/* 每笔支出（散点用）：按日期序号 + 金额 */
function scatterPoints() {
  const recs = liveRecords().filter((r) => r.amount < 0);
  if (!recs.length) return { pts: [], min: 0, max: 0 };
  const d0 = new Date(recs[0].date + 'T00:00:00');
  const pts = recs.map((r) => ({
    x: Math.round((new Date(r.date + 'T00:00:00') - d0) / 86400000),
    v: -r.amount, date: r.date, text: r.text,
  }));
  const days = Math.round((new Date(recs[recs.length - 1].date + 'T00:00:00') - d0) / 86400000) + 1;
  return { pts, days, max: Math.max(...pts.map((p) => p.v), 1) };
}

/* 分类波动性：每类月均、最大月、波动比 */
function catVolatility(n) {
  const ms = monthlySeries(n).filter((x) => !x.empty);
  const map = {};
  for (const it of ms) {
    const a = monthAgg(it.ym);
    for (const c in a) {
      if (c === '收入' || a[c] >= 0) continue;
      if (!map[c]) map[c] = [];
      map[c].push(-a[c]);
    }
  }
  return Object.keys(map).map((c) => {
    const arr = map[c];
    const avg = arr.reduce((x, y) => x + y, 0) / arr.length;
    const mx = Math.max(...arr), mn = Math.min(...arr);
    return { cat: c, avg: r2(avg), max: r2(mx), min: r2(mn), ratio: avg > 0 ? r2(mx / avg) : 0, months: arr.length };
  }).sort((a, b) => b.avg - a.avg);
}

/* 还能撑几天：现金 ÷ 近 30 天日均支出 */
function runway() {
  const cash = r2(cashFree());   // 锁在活动钱包里的不算能花的
  const recs = liveRecords();
  if (!recs.length) return { cash, daily: 0, days: 0 };
  const d1 = new Date(recs[recs.length - 1].date + 'T00:00:00');
  const from = new Date(d1); from.setDate(from.getDate() - 29);
  let spend = 0;
  for (const r of recs) {
    const d = new Date(r.date + 'T00:00:00');
    if (d >= from && d <= d1 && r.amount < 0) spend -= r.amount;
  }
  const daily = r2(spend / 30);
  return { cash, daily, days: daily > 0 ? r2(cash / daily) : 0, spend: r2(spend) };
}

/* 日均支出的 30 日移动平均 */
function dailyMovingAvg() {
  const recs = liveRecords();
  if (!recs.length) return [];
  const map = {};
  for (const r of recs) if (r.amount < 0) map[r.date] = r2((map[r.date] || 0) - r.amount);
  const d0 = new Date(recs[0].date + 'T00:00:00');
  const d1 = new Date(recs[recs.length - 1].date + 'T00:00:00');
  const out = [];
  const buf = [];
  for (const d = new Date(d0); d <= d1; d.setDate(d.getDate() + 1)) {
    const iso = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    buf.push(map[iso] || 0);
    if (buf.length > 30) buf.shift();
    out.push({ date: iso, avg: r2(buf.reduce((a, b) => a + b, 0) / buf.length) });
  }
  return out;
}

/* 每月「日常」（吃喝/交通/水电/话费）vs「非日常」（其余） */
function dailyVsOther(n) {
  const DAILY_CATS = ['吃喝', '交通', '房租水电', '网费话费'];
  const ms = monthlySeries(n).filter((x) => !x.empty && !x.partial);
  const out = [];
  for (const it of ms) {
    // 只保留从月初就有记录的月份。8 月只有 28 号以后的几天，把它算进去会让
    // 「日常占比」从 65% 掉到 50% —— 那几天本来就不是一个月的节奏。
    const ds = liveRecords().filter((r) => r.date.slice(0, 7) === it.ym).map((r) => Number(r.date.slice(8, 10)));
    if (!ds.length || Math.min(...ds) > 3) continue;
    out.push(it);
  }
  return out.map((it) => {
    const a = monthAgg(it.ym);
    let daily = 0, other = 0;
    for (const c in a) {
      if (c === '收入' || a[c] >= 0) continue;
      if (DAILY_CATS.includes(c)) daily += -a[c];
      else other += -a[c];
    }
    return { ym: it.ym, label: it.label, daily: r2(daily), other: r2(other), total: r2(daily + other) };
  });
}

/* 每月单笔中位数 + 笔数：买得更多，还是买得更贵 */
function medSeries(n) {
  const ms = monthlySeries(n).filter((x) => !x.empty);
  return ms.map((it) => {
    const vals = liveRecords().filter((r) => r.date.slice(0, 7) === it.ym && r.amount < 0 && !r.aggregate)
      .map((r) => -r.amount).sort((a, b) => a - b);
    const med = vals.length ? vals[Math.floor(vals.length / 2)] : 0;
    return { ym: it.ym, label: it.label, med: r2(med), count: vals.length };
  });
}

/* 大额依赖度：单笔 >500 的部分占当月支出多少 */
function bigShare(n) {
  const ms = monthlySeries(n).filter((x) => !x.empty);
  return ms.map((it) => {
    const rows = liveRecords().filter((r) => r.date.slice(0, 7) === it.ym && r.amount < 0 && !r.aggregate);
    let big = 0, all = 0;
    for (const r of rows) { const a = -r.amount; all += a; if (a > 500) big += a; }
    return { ym: it.ym, label: it.label, pct: all ? r2(big / all * 100) : 0, big: r2(big), all: r2(all) };
  });
}

/* 应急储备：现金能撑几个月「生存成本」 */
function reserve() {
  const cash = r2(cashNow());
  const rw = runway();
  const monthly = r2(rw.daily * 30);
  return { cash, monthly, months: monthly > 0 ? r2(cash / monthly) : 0, target: r2(monthly * 3), gap: r2(monthly * 3 - cash) };
}

/* 到账后几天才开始花 */
function paydayLag() {
  const ms = monthlySeries(6).filter((x) => !x.empty);
  const out = [];
  for (const it of ms) {
    const rows = liveRecords().filter((r) => r.date.slice(0, 7) === it.ym);
    const firstIn = rows.filter((r) => r.amount > 0).sort((a, b) => a.date < b.date ? -1 : 1)[0];
    if (!firstIn) continue;
    const firstOut = rows.filter((r) => r.amount < 0 && r.date >= firstIn.date).sort((a, b) => a.date < b.date ? -1 : 1)[0];
    if (!firstOut) continue;
    const lag = Math.round((new Date(firstOut.date + 'T00:00:00') - new Date(firstIn.date + 'T00:00:00')) / 86400000);
    out.push({ ym: it.ym, label: it.label, lag, inDate: firstIn.date, outDate: firstOut.date });
  }
  return out;
}

/* 每月花掉一半是几号 */
function halfDay(n) {
  const ms = monthlySeries(n).filter((x) => !x.empty && !x.partial);
  return ms.map((it) => {
    const days = new Date(Number(it.ym.slice(0, 4)), Number(it.ym.slice(5, 7)), 0).getDate();
    let acc = 0, hit = 0;
    for (let d = 1; d <= days; d++) {
      acc = r2(acc + expSum(dayAgg(`${it.ym}-${pad2(d)}`)));
      if (!hit && it.exp > 0 && acc >= it.exp / 2) hit = d;
    }
    return { ym: it.ym, label: it.label, day: hit, total: it.exp };
  }).filter((x) => x.day > 0);
}

/* 每个活动花了多少、跨几天、日均 */
function eventDaily() {
  const evs = (S.budget.pools || []).filter((p) => p.kind === 'event');
  const map = new Map();
  for (const r of liveRecords()) {
    if (!r.pool) continue;
    const o = map.get(r.pool) || { sum: 0, days: new Set() };
    o.sum = r2(o.sum - r.amount);
    o.days.add(r.date);
    map.set(r.pool, o);
  }
  return evs.map((e) => {
    const o = map.get(e.id) || { sum: 0, days: new Set() };
    const n = o.days.size || 1;
    return { name: e.name, spent: r2(o.sum), days: o.days.size, perDay: o.sum / n, archived: !!e.archived };
  }).filter((x) => x.spent > 0).sort((a, b) => b.perDay - a.perDay);
}

/* 按笔数排的备注榜：我在重复买什么 */
function noteCount(n) {
  const map = new Map();
  for (const r of liveRecords()) {
    if (r.amount >= 0 || r.aggregate) continue;
    const t = (r.text || '').trim();
    if (!t || t === '日汇总') continue;
    const o = map.get(t) || { text: t, n: 0, sum: 0 };
    o.n += 1; o.sum = r2(o.sum - r.amount);
    map.set(t, o);
  }
  return Array.from(map.values()).sort((a, b) => b.n - a.n).slice(0, n || 10);
}

/* 周几 × 月份：周末效应的季节变化 */
function weekMonth(n) {
  const ms = monthlySeries(n).filter((x) => !x.empty);
  const cells = {};
  for (const it of ms) {
    const days = new Date(Number(it.ym.slice(0, 4)), Number(it.ym.slice(5, 7)), 0).getDate();
    const sum = [0, 0, 0, 0, 0, 0, 0], cnt = [0, 0, 0, 0, 0, 0, 0];
    for (let d = 1; d <= days; d++) {
      const iso = `${it.ym}-${pad2(d)}`;
      const w = (new Date(iso + 'T00:00:00').getDay() + 6) % 7;
      cnt[w] += 1;
      sum[w] += expSum(dayAgg(iso));
    }
    for (let w = 0; w < 7; w++) cells[`${it.ym}|${w}`] = cnt[w] ? r2(sum[w] / cnt[w]) : 0;
  }
  return { ms: ms.map((x) => ({ ym: x.ym, label: x.label })), cells };
}

/* 单笔金额分布。只用「逐笔」记录 —— 日汇总是一天的合计，混进来会把区间分布拉歪。 */
function amountHistogram() {
  const rows = liveRecords().filter((r) => !r.aggregate && r.amount < 0);
  const bins = [
    { lb: '10 以下', max: 10 },
    { lb: '10–30', max: 30 },
    { lb: '30–100', max: 100 },
    { lb: '100–300', max: 300 },
    { lb: '300–1k', max: 1000 },
    { lb: '1k 以上', max: Infinity },
  ].map((b) => ({ lb: b.lb, max: b.max, n: 0, sum: 0 }));
  for (const r of rows) {
    const a = -r.amount;
    let i = bins.findIndex((b) => a < b.max);
    if (i < 0) i = bins.length - 1;
    bins[i].n += 1;
    bins[i].sum = r2(bins[i].sum + a);
  }
  return { bins, n: rows.length, sum: r2(rows.reduce((s, r) => s + -r.amount, 0)) };
}

/* 每天花了多少（全年热力用）。只算支出。 */
function dailyExpenseMap() {
  const m = {};
  for (const r of liveRecords()) {
    if (r.amount < 0) m[r.date] = r2((m[r.date] || 0) - r.amount);
  }
  return m;
}

/* 周几平均花多少。要除以「这个周几一共出现过几天」，否则周日天数多的月份会虚高。 */
function weekdaySpend() {
  const recs = liveRecords();
  if (!recs.length) return [];
  const d0 = new Date(recs[0].date + 'T00:00:00');
  const d1 = new Date(recs[recs.length - 1].date + 'T00:00:00');
  const cnt = [0, 0, 0, 0, 0, 0, 0];
  for (const d = new Date(d0); d <= d1; d.setDate(d.getDate() + 1)) {
    cnt[(d.getDay() + 6) % 7] += 1;      // 周一 = 0
  }
  const sum = [0, 0, 0, 0, 0, 0, 0];
  for (const r of recs) {
    if (r.amount >= 0) continue;
    sum[(new Date(r.date + 'T00:00:00').getDay() + 6) % 7] -= r.amount;
  }
  return ['一', '二', '三', '四', '五', '六', '日'].map((lb, i) => ({
    lb: '周' + lb, sum: r2(sum[i]), days: cnt[i], avg: cnt[i] ? r2(sum[i] / cnt[i]) : 0,
  }));
}

/* 某月金额最大的几笔（只用逐笔） */
function topRecords(ym, n) {
  return liveRecords()
    .filter((r) => r.date.slice(0, 7) === ym && r.amount < 0 && !r.aggregate)
    .sort((a, b) => a.amount - b.amount)
    .slice(0, n);
}

/* 每个月的「从月初起的累计净额」曲线，全部从 0 开始，便于叠在一张图上比较 */
function monthFlowCurves(limit) {
  const byYm = {};
  for (const r of liveRecords()) {
    const ym = r.date.slice(0, 7);
    const d = Number(r.date.slice(8, 10));
    if (!byYm[ym]) byYm[ym] = {};
    byYm[ym][d] = r2((byYm[ym][d] || 0) + r.amount);
  }
  const yms = Object.keys(byYm).sort().slice(-(limit || 6));
  return yms.map((ym) => {
    // 只画「有记录的那一段」。画满整月会让当前月变成一条横到月底的直线，
    // 看起来像「后面什么都没花」，其实是还没发生。
    const ds = Object.keys(byYm[ym]).map(Number).sort((a, b) => a - b);
    const from = ds[0] || 1, to = ds[ds.length - 1] || 1;
    let acc = 0;
    for (let d = 1; d < from; d++) acc = r2(acc + (byYm[ym][d] || 0));
    const pts = [];
    for (let d = from; d <= to; d++) {
      acc = r2(acc + (byYm[ym][d] || 0));
      pts.push(acc);
    }
    return { ym, label: `${Number(ym.slice(5, 7))}月`, from, to, pts, partial: from > 3 };
  });
}

// 累计：从起点到现在，收入/支出/净值各累计到哪
function cumSeries() {
  const byDay = new Map();
  for (const r of liveRecords()) {
    const o = byDay.get(r.date) || { inc: 0, exp: 0 };
    if (r.amount > 0) o.inc += r.amount; else o.exp += -r.amount;
    byDay.set(r.date, o);
  }
  const days = Array.from(byDay.keys()).sort();
  let inc = 0, exp = 0;
  const out = [{ date: S.opening.date, inc: 0, exp: 0, net: 0 }];
  for (const d of days) {
    const o = byDay.get(d);
    inc = r2(inc + o.inc);
    exp = r2(exp + o.exp);
    out.push({ date: d, inc, exp, net: r2(inc - exp) });
  }
  return out;
}

function dayList(ym, limit) {
  const map = new Map();
  for (const r of liveAll()) {
    if (r.date.slice(0, 7) !== ym) continue;
    if (!map.has(r.date)) map.set(r.date, []);
    map.get(r.date).push(r);
  }
  const days = Array.from(map.entries()).sort((a, b) => (a[0] < b[0] ? 1 : -1));
  const out = [];
  for (const [d, rs] of days) {
    rs.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    out.push({ date: d, items: rs, net: rs.reduce((s, x) => s + x.amount, 0) });
  }
  if (limit) return out.slice(0, limit);
  return out;
}

function sumDays(ym, from, to) {
  let s = 0;
  for (const r of liveRecords()) {
    if (r.date.slice(0, 7) !== ym) continue;
    const d = Number(r.date.slice(8, 10));
    if (d >= from && d <= to) s += r.amount;
  }
  return s;
}

// 老数据没有关键词，就用名字猜一个：去掉「1500」「部分」这类尾巴
function suggestMatch(name) {
  const s = String(name || '')
    .replace(/[（(].*?[)）]/g, '')
    .replace(/[\d０-９]+/g, '')
    .replace(/部分|的钱|那份钱?/g, '')
    .trim();
  return s || String(name || '').trim();
}

// 一条收入计划该监听什么关键词。
//   match 有值 → 用它；match 是空字符串 → 监听全部（用户显式清空的）
//   match 从没设置过（老数据）→ 先去账本里找一笔金额相同的收入，抄它的备注，
//     找不到再用名字去掉数字尾巴。这样「工作 3000」能自动认成账本里的「工资」。
function matchFor(it) {
  if (it.match !== undefined && it.match !== null) return String(it.match).trim();
  const amt = Number(it.amount) || 0;
  const recs = liveRecords().filter((r) => r.amount > 0 && Math.abs(r.amount - amt) < 1);
  if (recs.length) {
    const t = String(recs[recs.length - 1].text || '').trim();
    if (t) return t;
  }
  return suggestMatch(it.name);
}

/* ---------- 预算 ---------- */
function r2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

/* 活动钱包的金额：hi = 上限（精确预算时就是那个数），lo = 下限。
   「还差多少」只看 lo —— 够不够开始；上限只用来表示「存满是多少」。 */
function evAmounts(e) {
  const hi = Number(e.hi != null ? e.hi : e.amount) || 0;
  const lo = Number(e.lo != null ? e.lo : hi) || 0;
  return { lo: Math.min(lo, hi), hi };
}

function poolName(id) {
  if (!id) return '';
  const p = (S.budget.pools || []).find((x) => x.id === id);
  return p ? p.name : '';
}

// 未归档的活动，给记账页选归属用。按日期排，近的在前，没写日期的排最后。
function liveEvents() {
  return (S.budget.pools || [])
    .filter((p) => p.kind === 'event' && !p.archived)
    .slice()
    .sort((a, b) => {
      if (a.date && b.date) return a.date < b.date ? -1 : 1;
      if (a.date) return -1;
      if (b.date) return 1;
      return (a.created || 0) - (b.created || 0);
    });
}
// 自动项：这条记录算不算它的
function listenHit(p, r) {
  const ls = p.listen || [];
  if (!ls.length) return false;
  if (ls.includes('*')) return true;
  return ls.includes(r.cat);
}

function fxRows(ym) {
  const b = S.budget;
  const mon = (b.months && b.months[ym]) || {};
  const pools = (b.pools || []).filter((p) => !p.archived && p.kind === 'fixed');
  return pools.map((p) => {
    const amount = Number(p.amount) || 0;
    const pays = (mon.pays && mon.pays[p.id]) || [];
    const paidManual = Math.round(pays.reduce((s, x) => s + Number(x.amount || 0), 0) * 100) / 100;
    let spent = paidManual, hits = 0;
    if (p.mode === 'auto') {
      spent = 0;
      for (const r of liveRecords()) {
        if (r.date.slice(0, 7) !== ym) continue;
        if (r.amount >= 0) continue;                 // 只算支出
        if (!listenHit(p, r)) continue;
        // 从这张预算卡里「移除关联」的记录：账还在账本里，只是不算进这张卡
        if (Array.isArray(p.skip) && p.skip.includes(r.id)) continue;
        spent += -r.amount; hits++;
      }
      spent = Math.round(spent * 100) / 100;
    }
    const left = Math.max(0, Math.round((amount - spent) * 100) / 100);
    // 不封顶 —— 超支要看得出真实比例（原先把 130% 压成 100%，看不出超了多少）
    const pct = amount > 0 ? Math.round(spent / amount * 1000) / 10 : 0;
    return { ...p, amount, spent, left, pct, hits, paidManual, pays };
  });
}

/* 活动钱包的行数据：已存 / 已花 / 已退 / 余额 / 还差 */
function evRows(ym, withArchived) {
  const b = S.budget;
  const mon = (b.months && b.months[ym]) || {};
  // 默认只给「还在进行」的：锁定现金、算预算都只认这些。
  // 传 true 才把已结束的一起拿出来，那个只用于在预算页把它们灰着显示。
  const events = (b.pools || []).filter((p) => p.kind === 'event' && (withArchived || !p.archived));
  return events.map((e) => {
    const { lo, hi } = evAmounts(e);
    const done = (mon.eventDone || []).includes(e.id);
    const funded = r2(e.funded);
    let spent = 0, back = 0, hits = 0;
    for (const r of liveRecords()) {
      if (r.pool !== e.id) continue;
      if (r.amount < 0) { spent += -r.amount; hits++; } else { back += r.amount; }
    }
    spent = r2(spent); back = r2(back);
    const net = r2(spent - back);
    const balance = r2(funded - net);
    // 还差 = 下限 - 已存；已花不重复扣，那笔钱本来就在钱包里
    const need = done ? 0 : Math.max(0, r2(lo - funded));
    // 已存进度不封顶：已存 600 / 目标 400 要显示 150%，不能按 100% 混过去
    // （进度条宽度由界面自己封顶；负数余额另说）
    const pct = hi > 0 ? funded / hi * 100 : 0;
    const loPct = hi > 0 ? Math.min(100, lo / hi * 100) : 0;
    // 余额条：还剩多少 / 目标。负数（花超了）按 0 算，靠颜色提示
    const balPct = hi > 0 ? Math.max(0, balance / hi * 100) : 0;
    return {
      ...e, lo, hi, funded, spent, back, net, balance, need, done, hits,
      pct, loPct, balPct, exact: hi <= lo
    };
  });
}

function budgetState() {
  const ym = S.month;
  const today = todayISO();
  const todayD = Number(today.slice(8, 10));
  const b = S.budget;
  const pools = (b.pools || []).filter((p) => !p.archived);
  const mon = (b.months && b.months[ym]) || {};
  const fixedRows = fxRows(ym);
  const fixedLeft = Math.round(fixedRows.reduce((s, x) => s + x.left, 0) * 100) / 100;

  // 活动钱包：已存 / 已花 / 余额。
  // 「已花」= 账本里打了这个活动标签的支出（跨月累计，不按月切断）；
  // 「已退」= 打标签的收入（AA 退钱），净额才算真花掉多少。
  const evRows2 = evRows(ym);

  /* 一个活动占住多少现金 = 余额（已存未花）+ 还差（还要存到下限）。
     ⚠️ 只算「还差」是错的：存钱不产生账本记录，所以「已存未花」那部分钱
     还躺在现金里。少算它，就会出现「存得越满、可分配越高」——
     越认真存钱越鼓励花掉。两项相加正好等于「下限 − 已花」，不会重复。

     注：「余额」目前只对**本月内到期**的活动生效。四个月后的活动（比如搬家）
     就算存了钱，也不压这个月的可分配 —— 这是有意为之的宽松口径，
     因为下面的「固定支出预算」本身已经压得很紧，两头同时收紧会让可分配变负。 */
  function evLock(list) {
    // 单个活动要占的钱 = 余额 + 还差；花超了（balance < 0）时这一项归 0：
    // 多花的那部分已经真的从现金里出去了，不能变成负数去抵扣别的活动的锁定，
    // 否则花超反而让「可分配 / 能自由花」变多。
    return r2(list.reduce((s, e) => s + Math.max(0, e.balance + e.need), 0));
  }
  const evNeed = evRows2.reduce((s, e) => s + e.need, 0);
  // 本月内到期的（没写日期的算长线，不计入本月）
  const monthEnd = ym + '-31';
  const evLockAll = evLock(evRows2);
  const evLockMonth = evLock(evRows2.filter((e) => e.date && e.date <= monthEnd));
  const evNeedMonth = evRows2
    .filter((e) => e.date && e.date <= monthEnd)
    .reduce((s, e) => s + e.need, 0);

  // 收入计划：到账与否不再靠日期猜。
  //   自动 → 该月账本里金额为正、且备注含关键词的记录（关键词空 = 任何收入记录）
  //   手动 → 只认用户按「确认到账」记下的那次
  // ⚠️ 一笔收入记录只能兑现一个计划项（used 集合）。否则「生活费 1500」和
  //    「生活费 600」都监听「生活费」时，同一条 1500 会把两项都点亮。
  const used = new Set();
  // 「确认到账」现在会真的写一笔收入记录进账本。那笔记录已经被手动认领，
  // 不能再被别的自动项扫走（否则同一笔钱点亮两项）。
  for (const mm in (b.months || {})) {
    const dn = (b.months[mm] || {}).incomeDone || {};
    for (const k in dn) if (dn[k] && dn[k].recId) used.add(dn[k].recId);
  }
  const income = (b.income || []).map((it) => {
    const mode = it.mode === 'manual' ? 'manual' : 'auto';
    // 一次性收入按它自己那个月对账，循环收入按当前查看的月份
    const tgt = it.date ? it.date.slice(0, 7) : ym;
    const doneMap = (b.months && b.months[tgt] && b.months[tgt].incomeDone) || {};
    const doneRec = doneMap[it.id] || null;
    const kw = matchFor(it);

    let got = 0, hits = 0;
    if (mode === 'auto' && !doneRec) {
      for (const r of liveRecords()) {
        if (r.amount <= 0 || used.has(r.id)) continue;
        if (r.date.slice(0, 7) !== tgt) continue;
        if (kw && !String(r.text || '').includes(kw)) continue;
        used.add(r.id);
        got += r.amount; hits++;
      }
      got = Math.round(got * 100) / 100;
    }

    const manual = !!doneRec;
    const arrived = manual || hits > 0;
    const src = manual ? '手动' : (hits > 0 ? '账本' : '');

    let when = '', due = false;
    if (it.date) {
      when = it.date.slice(5).replace('-', '/');
      due = it.date <= today;
    } else {
      const d = Number(it.day || 1);
      when = `${d} 号`;
      due = d <= todayD;
    }

    return {
      ...it, mode, match: kw, arrived, src, manual, hits, doneRec,
      got: manual ? Number(doneRec.amount) || 0 : got,
      when, due, overdue: due && !arrived
    };
  });
  const incoming = income.filter((x) => !x.arrived).reduce((s, x) => s + Number(x.amount || 0), 0);

  const cash = r2(cashNow());
  const lockedEv = lockedByEvents();
  // 可分配从「可用现金」起算 —— 活动钱包锁住的钱还在账上，但动不了。
  // 用总现金的话，标签写着「能自由花 6,316」，实际只能花 5,316，
  // 那 1,000 明明标着「分开算」，却被算进了能花的钱里。
  //
  // 注意：长线活动（搬家这种几个月后的）依然不压「本月已锁定」，
  // 但它的余额已经不在 available 里了 —— 两件事分开管，不打架。
  const available = Math.round((cash - lockedEv + incoming) * 100) / 100;
  // 本月已锁定：只算这个月就要掏的钱，未来的活动不提前占用现金
  const locked = Math.round((fixedLeft + evLockMonth) * 100) / 100;
  // 全部计划都兑现还差多少（含未来月份）
  const lockedAll = Math.round((fixedLeft + evLockAll) * 100) / 100;
  const free = Math.round((available - locked) * 100) / 100;

  // 已结束的活动：只用来显示，不参与锁定和可分配
  const evDone = evRows(ym, true).filter((e) => e.archived);

  return {
    ym, cash, fixedRows, fixedLeft, evRows: evRows2, evDone, income, incoming, available, locked, lockedAll,
    free, evNeed, evNeedMonth, evLockAll, evLockMonth, mon, lockedEv
  };
}

function ensureMonth(ym) {
  if (!S.budget.months) S.budget.months = {};
  if (!S.budget.months[ym]) S.budget.months[ym] = { pays: {}, eventDone: [] };
  const m = S.budget.months[ym];
  if (!m.pays) m.pays = {};
  if (!m.eventDone) m.eventDone = [];
  if (!m.incomeDone) m.incomeDone = {};
  return m;
}

/* 老结构（kind:'base' 自动 + kind:'rent' 手动，写死在代码里）迁移成
   可增删的 kind:'fixed' 项。只跑一次，标记 budget.fixedRev。 */
function migrateFixed() {
  const b = S.budget;
  if (!b || b.fixedRev) return false;
  const pools = b.pools || [];
  const legacy = pools.filter((p) => p.kind === 'base' || p.kind === 'rent');
  let seq = Number(b.seq) || 1;
  const fresh = [];
  for (const p of legacy) {
    const isRent = p.kind === 'rent';
    fresh.push({
      id: 'f' + String(++seq).padStart(3, '0'),
      kind: 'fixed',
      name: p.name || (isRent ? '房租' : '吃饭和生活'),
      amount: Number(p.amount) || 0,
      mode: isRent ? 'manual' : 'auto',
      // 「吃饭和生活」= 除房租水电之外的全部支出类目
      listen: isRent ? [] : EXPENSE_CATS.filter((c) => c !== '房租水电'),
      day: Number(p.day) || (isRent ? 21 : 1),
      archived: false,
      legacyKind: p.kind,
      created: p.created || Math.floor(Date.now() / 1000)
    });
  }
  // 老的分月扣款记录（rentPaid，只有房租用）搬进 pays[新 id]
  const rentNew = fresh.find((f) => f.legacyKind === 'rent');
  if (rentNew) {
    for (const ym in (b.months || {})) {
      const m = b.months[ym] || {};
      if (Array.isArray(m.rentPaid) && m.rentPaid.length) {
        if (!m.pays) m.pays = {};
        m.pays[rentNew.id] = (m.pays[rentNew.id] || []).concat(m.rentPaid);
      }
      delete m.rentPaid;
    }
  }
  b.pools = pools.filter((p) => p.kind !== 'base' && p.kind !== 'rent').concat(fresh);
  b.seq = seq;
  b.fixedRev = 1;
  if (!b.fixedSeq) b.fixedSeq = seq;
  return true;
}

function newFixedId() {
  const b = S.budget;
  b.fixedSeq = (Number(b.fixedSeq) || Number(b.seq) || 1) + 1;
  return 'f' + String(b.fixedSeq).padStart(3, '0');
}

/* 活动钱包加「大概（区间）」：老活动只有 amount 一个数，补成 lo = hi = amount。 */
function migrateEventRange() {
  const b = S.budget;
  if (!b || b.evRangeRev) return false;
  for (const p of (b.pools || [])) {
    if (p.kind !== 'event') continue;
    if (p.hi == null) p.hi = Number(p.amount) || 0;
    if (p.lo == null) p.lo = p.hi;
    if (p.type == null) p.type = 'exact';
  }
  b.evRangeRev = 1;
  return true;
}
