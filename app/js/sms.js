/* ============================================================
   sms.js — 银行短信 → 待确认的账

   设计原则：
   · 原生只负责把短信原文搬过来，解析全在这里。银行改格式，改这个文件就行
   · 解析不出来的不猜，直接丢弃（宁缺勿错）
   · 一律进「待确认」，绝不自动入账 —— 短信没有商户名，分类只能猜
   ============================================================ */

const SMS_PENDING_KEY = 'smsPending';
const SMS_SEEN_KEY = 'smsSeen';
const SMS_ON_KEY = 'smsAuto';

const Sms = (() => {
  // 支出 / 收入 的方向词。银行的措辞就那么几种，先覆盖常见的，后续补
  const OUT_WORDS = ['支取', '支出', '消费', '转出', '取现', '付款', '扣款', '代扣', '支付'];
  const IN_WORDS = ['存入', '收入', '转入', '退款', '入账', '到账', '汇入'];

  function money2s(v) {
    const n = String(v || '').replace(/[,，\s]/g, '');
    const f = parseFloat(n);
    return isFinite(f) ? Math.round(f * 100) / 100 : NaN;
  }

  // 简易 hash，用来去重（同一条短信可能被广播和扫件箱各拿一次）
  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h * 16777619) >>> 0;
    }
    return h.toString(16);
  }

  function pad(n) { return String(n).padStart(2, '0'); }

  /**
   * 业务指纹：同一天 + 同一张卡 + 同一个金额 + 同一个方向，就是同一笔。
   * 不能只靠正文 hash —— 通知里拿到的正文和短信库里的是两段不同的文字，
   * 但它们是同一笔钱。
   */
  function bizKey(p) {
    return [p.date, Number(p.amount || 0).toFixed(2), p.card || '-', p.dir || '?'].join('|');
  }

  /**
   * 两个指纹是不是同一笔。
   *
   * 指纹 = 日期|金额|卡号|方向。但卡号这一格不能死比：
   * 同一笔消费，银行短信带尾号（4074），支付宝/微信的通知不带（空）。
   * 死比的话两个指纹永远对不上 —— 同一笔就会在待确认里出现两次。
   *
   * 所以：日期、金额、方向必须一致；卡号相同、或任一方没有卡号，就算同一笔。
   * 「5 分钟内」由调用方的 near() 把关，真刷两笔同额同向的概率很低。
   */
  function sameBiz(k1, k2) {
    if (k1 === k2) return true;
    const a = String(k1 || '').split('|');
    const b = String(k2 || '').split('|');
    if (a.length < 4 || b.length < 4) return false;
    if (a[0] !== b[0]) return false;                 // 日期
    if (a[1] !== b[1]) return false;                 // 金额
    if (a[3] !== b[3]) return false;                 // 方向
    const c1 = a[2], c2 = b[2];
    return c1 === c2 || c1 === '-' || c2 === '-';    // 卡号：一有一无也算同一笔
  }

  /**
   * 把 p 的信息补进已有的 t。只补缺的，不覆盖 ——
   * 银行短信通常带卡号和余额，通知带商户名，两边各有一部分。
   */
  function mergeInto(t, p) {
    if ((p.raw || '').length > (t.raw || '').length) {
      t.raw = p.raw;
      t.type = p.type || t.type;
    }
    // 有卡号的那条更具体：补上卡号，并把付款方式统一成「银行卡」。
    // 不然「支付宝先到 / 银行先到」会得到两种不同的付款方式，结果不可预测。
    if (!t.card && p.card) {
      t.card = p.card;
      t.payWith = '银行卡';
    }
    if (!t.bank && p.bank) t.bank = p.bank;
    if (t.balance == null && p.balance != null) t.balance = p.balance;
  }
  // 同一笔的通知和短信通常差几秒；真刷两次同额一般不会在 5 分钟内
  const DUP_WINDOW = 5 * 60 * 1000;

  /**
   * 一次性凭证类关键词，和原生层那份保持一致。
   * 命中的短信 / 通知连解析都不做 —— 它不是账，留着只有风险。
   */
  const SECRET_WORDS = ['验证码', '校验码', '动态码', '动态密码', '短信密码', '登录码',
                        '取货码', '提货码', '激活码', '口令', '一次性密码', '安全码'];

  /** 账户变动类，只有这些才值得往下走 */
  const MONEY_WORDS = ['银行', '信用卡', '借记卡', '储蓄卡', '余额', '账户', '支付',
                       '消费', '支出', '收入', '转账', '到账', '扣款', '支取', '存入'];

  /**
   * 这条短信值不值得进解析流程。
   *
   * scanInbox 一次拉 800 条，里面混着验证码、快递、广告。
   * 全塞进内存没有任何意义，而且验证码这种一次性凭证根本不该在内存里停留。
   * 所以在本地先筛：验证码直接丢，只留「像账户变动」的。
   */
  function looksLikeMoney(x) {
    const t = String((x && x.body) || '');
    if (!t) return false;
    for (const w of SECRET_WORDS) if (t.includes(w)) return false;
    const addr = String((x && x.sender) || '').replace(/\D/g, '');
    if (/^9[5-6]\d{3}$/.test(addr.slice(0, 5))) return true;      // 银行短号
    for (const w of MONEY_WORDS) if (t.includes(w)) return true;
    return /元/.test(t) && /\d{2,}/.test(t);
  }

  /** 诊断样本/日志里不该出现的数字串，打码 */
  function maskSecret(s) {
    return String(s || '')
      .replace(/\d{4,8}/g, '****')
      .replace(/[（(]?\s*\d{1,2}\s*分钟内有效\s*[）)]?/g, '');
  }

  /**
   * 解析一条短信。解析不出金额就返回 null —— 不猜。
   * 样本：您的借记卡账户9229，于12月04日网上支付支取人民币0.01元,交易后余额1000.67【中国银行】
   */
  function parse(sender, body, timeMs, title) {
    if (!body) return null;
    const txt = String(body).replace(/\s+/g, '');

    // 金额：优先「人民币/¥/RMB 后面跟数字」
    let amount = NaN;
    let m = /(?:人民币|RMB|￥|¥)([\d,，]+\.?\d*)/.exec(txt);
    if (m) amount = money2s(m[1]);
    if (!isFinite(amount)) {
      // 兜底：任何「数字+元」，但排除余额那段
      const cut = txt.replace(/余额[\d,，.]*/g, '');
      m = /([\d,，]+\.\d{2}|[\d,，]+)元/.exec(cut);
      if (m) amount = money2s(m[1]);
    }
    if (!isFinite(amount) || amount <= 0) return null;

    // 方向：先看金额附近有没有支取/存入这类词
    const tail = txt.slice(Math.max(0, (m ? m.index : 0) - 24), (m ? m.index : 0) + 4);
    const head = txt.slice(0, 40);
    const probe = (head + tail);
    let dir = '';
    if (OUT_WORDS.some((w) => probe.includes(w))) dir = 'out';
    else if (IN_WORDS.some((w) => probe.includes(w))) dir = 'in';
    // 全文兜底
    if (!dir) {
      if (OUT_WORDS.some((w) => txt.includes(w))) dir = 'out';
      else if (IN_WORDS.some((w) => txt.includes(w))) dir = 'in';
    }
    if (!dir) return null;   // 分不清收支就不要，别记反

    // 类型：日期后面那一段，如「网上支付支取」
    let type = '';
    const dm = /(\d{1,2})月(\d{1,2})日(.{2,12}?)(?:人民币|RMB|￥|¥)/.exec(txt);
    if (dm) type = dm[3].replace(/^\d{1,2}[:：]\d{2}/, '').replace(/[，,。.、]$/, '');
    if (!type) {
      const w = OUT_WORDS.concat(IN_WORDS).find((x) => txt.includes(x));
      type = w || '';
    }

    // 银行名：优先【中国银行】；通知里的标题常常就是银行名
    let bank = '';
    const bm = /【([^】]{2,12})】/.exec(txt);
    if (bm) bank = bm[1];
    else if (title && /银行|信用卡/.test(title)) bank = title.trim().slice(0, 12);

    // 卡尾号
    let card = '';
    const cm = /(?:账户|卡号|尾号)(\d{3,4})/.exec(txt);
    if (cm) card = cm[1];
    else {
      const cm2 = /[^0-9](\d{4})(?:的|，|,)/.exec(txt);
      if (cm2) card = cm2[1];
    }

    // 余额（有就存，以后用来对账）
    let balance = NaN;
    const bam = /余额(?:为|是)?([\d,，]+\.?\d*)/.exec(txt);
    if (bam) balance = money2s(bam[1]);

    // 来源：微信 / 支付宝 / 某家银行
    let source = '';
    const probe2 = (sender || '') + ' ' + (title || '') + ' ' + txt;
    if (/com\.tencent\.mm|微信/i.test(probe2)) source = '微信';
    else if (/alipay|支付宝/i.test(probe2)) source = '支付宝';
    else if (bank) source = bank;
    else if (/com\.android\.mms|短信/.test(probe2)) source = '银行短信';

    // 日期：用短信到达时间，短信里只有「月日」没有时分
    const d = new Date(timeMs || Date.now());
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

    // 付款方式按来源猜：微信通知默认微信，支付宝默认支付宝，银行短信默认银行卡
    let payWith = '银行卡';
    if (source === '微信') payWith = '微信';
    else if (source === '支付宝') payWith = '支付宝';

    return { sender: sender || '', source, payWith, raw: txt, amount: Math.abs(amount), dir, type, bank, card,
             balance: isFinite(balance) ? balance : null, date, at: timeMs || Date.now() };
  }

  async function pending() {
    let list;
    try { list = (await DB.kvGet(SMS_PENDING_KEY)) || []; } catch (e) { return []; }
    // 清掉历史留下的重复（同一笔被通知和短信各记了一次）
    const out = [];
    for (const x of list) {
      const hit = out.find((y) => sameBiz(bizKey(y), bizKey(x))
        && Math.abs((y.at || 0) - (x.at || 0)) < DUP_WINDOW);
      if (hit) {
        mergeInto(hit, x);
        continue;
      }
      out.push(x);
    }
    if (out.length !== list.length) await savePending(out);
    return out;
  }
  async function savePending(list) {
    await DB.kvSet(SMS_PENDING_KEY, (list || []).slice(0, 100));
  }
  async function seen() {
    try {
      const raw = (await DB.kvGet(SMS_SEEN_KEY)) || [];
      // 老版本存的是正文 hash 字符串，直接丢掉，换成指纹
      return raw.filter((x) => x && typeof x === 'object' && x.k).slice(-800);
    } catch (e) { return []; }
  }

  function plugin() {
    const c = window.Capacitor;
    return (c && c.Plugins && c.Plugins.Sms) || null;
  }

  function notifyPlugin() {
    const c = window.Capacitor;
    return (c && c.Plugins && c.Plugins.Notify) || null;
  }
  function notifyAvailable() { return !!notifyPlugin(); }
  async function notifyAccess() {
    const P = notifyPlugin();
    if (!P) return false;
    try { const r = await P.checkAccess(); return !!(r && r.granted); } catch (e) { return false; }
  }
  async function openNotifySettings() {
    const P = notifyPlugin();
    if (!P) return false;
    try { await P.openSettings(); return true; } catch (e) { return false; }
  }
  function available() { return !!plugin(); }

  async function isOn() {
    try { return (await DB.kvGet(SMS_ON_KEY)) === true; } catch (e) { return false; }
  }
  async function setOn(v) { await DB.kvSet(SMS_ON_KEY, !!v); }

  async function openSettings() {
    const P = plugin();
    if (!P || !P.openSettings) return false;
    try { await P.openSettings(); return true; } catch (e) { return false; }
  }

  async function requestAccess() {
    const P = plugin();
    if (!P) return { granted: false, msg: '只有手机 App 能读短信' };
    try { return await P.requestAccess(); } catch (e) { return { granted: false, msg: String(e.message || e) }; }
  }

  /**
   * 拉一次并逐步记录结果。诊断和执行是同一个动作 ——
   * 不这么做的话，「没反应」和「没识别到」分不清。
   */
  async function pullVerbose() {
    const r = { steps: [], added: 0 };
    const P = plugin();
    if (!P) { r.steps.push('原生插件不存在（网页版，或原生没注册成功）'); return r; }

    try { const a = await P.checkAccess(); r.granted = !!(a && a.granted); }
    catch (e) { r.granted = false; r.steps.push('读权限状态失败：' + (e.message || e)); }
    r.steps.push('短信权限：' + (r.granted ? '已授予' : '被拒绝'));

    let items = [];

    // 第一条路：通知栏（小米上只有这条能拿到银行短信）
    let notifyCount = 0;
    const NP = notifyPlugin();
    if (NP) {
      try {
        const acc = await NP.checkAccess();
        r.notifyGranted = !!(acc && acc.granted);
        if (r.notifyGranted) {
          const nd = await NP.drain();
          const arr = (nd && nd.items) ? nd.items : [];
          notifyCount = arr.length;
          for (const x of arr) {
            // 通知的正文通常被截断，标题里往往就是银行名
            items.push({ sender: x.pkg || '', body: (x.title || '') + ' ' + (x.text || ''),
                         time: x.time, fromNotify: true, ntitle: x.title || '' });
          }
          r.steps.push('通知栏拿到：' + notifyCount + ' 条');
        } else {
          r.steps.push('通知使用权：没开');
        }
      } catch (e) { r.steps.push('读通知失败：' + (e.message || e)); }
    } else {
      r.steps.push('通知插件不存在（网页版）');
    }

    try {
      const d = await P.drain();
      if (d && d.items) items = items.concat(d.items);
      r.steps.push('后台收到：' + ((d && d.items) ? d.items.length : 0) + ' 条');
    } catch (e) { r.steps.push('取后台队列失败：' + (e.message || e)); }

    try {
      // 不限时间、不限条数（800 条足够覆盖几个月），解析在本地做
      const i = await P.scanInbox({ uri: 'content://sms', limit: 800 });
      const n = (i && i.items) ? i.items.length : 0;
      // 800 条里绝大多数跟钱无关（验证码、快递、通知）。在本地筛完再进解析，
      // 其余立刻丢掉 —— 它们没必要在内存里多待一毫秒。
      const keep = (i && i.items) ? i.items.filter(looksLikeMoney) : [];
      if (keep.length) items = items.concat(keep);
      if (i && i.total >= 0) {
        r.steps.push('短信库共 ' + i.total + ' 条，取了最近 ' + n + ' 条，其中像账户变动的 ' + keep.length + ' 条');
      } else if (i && i.error) r.steps.push('扫收件箱出错：' + i.error);
      if (i && i.senders && i.senders.length) {
        r.steps.push('是谁发的：' + i.senders.slice(0, 6).map((x) => x.addr + '×' + x.n).join('、'));
      }
      // 有没有银行号码
      if (i && i.senders) {
        const bank = i.senders.filter((x) => /\d{4,5}$/.test(x.addr) && /9[5-6]/.test(x.addr));
        r.steps.push('疑似银行号码：' + (bank.length ? bank.map((x) => x.addr + '×' + x.n).join('、') : '最近 100 条里没有'));
      }

      // 对照实验：LIKE 到底支不支持 —— 搜一个肯定存在的词
      try {
        const q = await P.scanInbox({ uri: 'content://sms', limit: 3, bodyLike: '%验证码%' });
        const qn = (q && q.items) ? q.items.length : 0;
        r.steps.push('对照：搜「验证码」' + (q && q.total >= 0 ? q.total : '?') + ' 条'
          + (qn === 0 ? '（说明 LIKE 在小米这里不生效）' : ''));
      } catch (e) { r.steps.push('对照实验失败：' + (e.message || e)); }

      // 不依赖 LIKE：把「全部短信」整段拉下来，本地筛
      try {
        const q = await P.scanInbox({ uri: 'content://sms', limit: 800 });
        const arr = (q && q.items) ? q.items : [];
        if (q && q.total >= 0) r.steps.push('全部短信：' + q.total + ' 条，拉了 ' + arr.length + ' 条下来');
        const hits = arr.filter((x) => /银行|95566|借记卡|账户\d{3,4}/.test(String(x.body || '')));
        r.steps.push('本地筛出银行类：' + hits.length + ' 条');
        if (hits.length) {
          r.bankItems = hits.slice(0, 3).map((x) => (x.sender || '?') + '：' + maskSecret(x.body).slice(0, 50));
          items = items.concat(hits);
        }
      } catch (e) { r.steps.push('全量拉取失败：' + (e.message || e)); }
    } catch (e) { r.steps.push('扫收件箱失败：' + (e.message || e)); }

    const seenArr = await seen();
    const list = await pending();
    const fresh = [];
    let dup = 0, fail = 0, merged = 0;
    const samples = [];

    const near = (t1, t2) => Math.abs((t1 || 0) - (t2 || 0)) < DUP_WINDOW;
    let seenDirty = false;

    for (const it of items) {
      const p = parse(it.sender, it.body, it.time, it.ntitle);
      if (!p) { fail += 1; if (samples.length < 3) samples.push(maskSecret(it.body || '').slice(0, 50)); continue; }
      const k = bizKey(p);

      // ① 已在待确认里的同一笔：补全信息，不新增
      const hit = list.find((x) => sameBiz(bizKey(x), k) && near(x.at, p.at));
      if (hit) {
        const before = (hit.raw || '').length;
        mergeInto(hit, p);
        if ((hit.raw || '').length > before) merged += 1;
        // ⚠️ 两个指纹都要记进 seen。
        // 只记自己那个的话，用户把这条确认掉之后，另一条通道的那份（比如支付宝通知）
        // 下次拉取会当成新的一笔再冒出来 —— 这就是「确认完又出现」的根源。
        if (!seenArr.some((x) => x.k === k)) { seenArr.push({ k, t: p.at || Date.now() }); seenDirty = true; }
        dup += 1;
        continue;
      }

      // ② 以前处理过的同一笔
      if (seenArr.some((x) => sameBiz(x.k, k) && near(x.t, p.at))) { dup += 1; continue; }

      seenArr.push({ k, t: p.at || Date.now() });
      seenDirty = true;
      fresh.push({ ...p, id: 'sms-' + hash(k + '|' + (p.at || 0)) });
    }
    r.steps.push('新认出：' + fresh.length + ' 条 · 重复：' + dup + (merged ? '（补全 ' + merged + ' 条）' : '') + ' · 不像账：' + fail);
    if (fail && samples.length) r.failed = samples.slice(0, 2);

    if (fresh.length || merged || seenDirty) {
      for (const f of fresh) list.unshift(f);
      if (fresh.length || merged) await savePending(list);
      if (seenDirty) await DB.kvSet(SMS_SEEN_KEY, seenArr.slice(-800));
      r.added = fresh.length;
    }
    return r;
  }

  async function pull() {
    const r = await pullVerbose();
    return r.added || 0;
  }

  async function remove(id) {
    const list = await pending();
    await savePending(list.filter((x) => x.id !== id));
  }

  // 确认入账：分类由用户选，默认「其他」
  // 银行说「退款/冲正/退回」的时候，钱是回来了，但不是赚的
  const REFUND_WORDS = ['退款', '冲正', '退回', '退票', '撤销'];

  function looksRefund(p) {
    if (p.dir !== 'in') return false;
    const t = (p.type || '') + ' ' + (p.raw || '');
    return REFUND_WORDS.some((w) => t.includes(w));
  }

  // 备注框默认空着 —— 来源和付款方式已经是独立字段，不该占备注
  function defaultNote(item) {
    return '';
  }

  // 备注没填时，落库用「来源·类型」兜底，至少不是空行
  function fallbackNote(item) {
    const src = item.source || '';
    const t = item.type || '';
    if (src && t && t !== src) return src + ' · ' + t;
    return src || t || '自动记账';
  }

  async function confirm(item, cat, refundOf, note, payWith) {
    const isOut = item.dir === 'out';
    const amt = isOut ? -Math.abs(item.amount) : Math.abs(item.amount);
    let useCat;
    if (isOut) useCat = cat || '其他';
    else if (cat === REFUND_CAT) useCat = REFUND_CAT;
    else useCat = '收入';
    // 用户没写就真的留空 —— 来源已经单独显示了（[微信]/[中国银行]），
    // 再往备注里塞「微信 · 支付」等于替他写了一句废话
    const text = (note != null && String(note).trim()) ? String(note).trim() : '';
    await addRecord({
      date: item.date, text, amount: amt, cat: useCat,
      refundOf: useCat === REFUND_CAT ? (refundOf || '') : '',
      payWith: isOut ? (payWith || item.payWith || '银行卡') : '',
    });
    await remove(item.id);
  }

  return { parse, bizKey, sameBiz, looksLikeMoney, looksRefund, defaultNote, fallbackNote, pull, pullVerbose, pending, remove, confirm, available, requestAccess, openSettings,
           notifyAvailable, notifyAccess, openNotifySettings,
           isOn, setOn, hash };
})();
