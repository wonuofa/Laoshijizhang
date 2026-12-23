/* ============================================================
   logs.js — 崩溃与错误日志

   闪退时 JS 根本跑不起来，所以真正的崩溃由原生层记录
   （MainActivity 里的 UncaughtExceptionHandler → app.log）。
   这里只做两件事：
     1. 把网页层的报错也写进同一个文件，导出时一起带走
     2. 提供读取 / 清空 / 分享
   ============================================================ */

const Log = (() => {
  let quota = 30;        // 一次会话最多写 30 条，防止报错风暴把日志刷满
  let pluginWarned = false;

  function P() {
    const c = window.Capacitor;
    return (c && c.Plugins && c.Plugins.AppLog) || null;
  }

  function write(tag, msg) {
    if (quota <= 0) return;
    quota -= 1;
    const p = P();
    if (!p || !p.write) {
      if (!pluginWarned) { pluginWarned = true; console.warn('[Log] 原生插件不可用，仅控制台输出'); }
      return;
    }
    try { p.write({ tag, msg: String(msg).slice(0, 800) }).catch(() => {}); } catch (e) {}
  }

  async function read() {
    const p = P();
    if (!p || !p.read) return '';
    try { const r = await p.read(); return (r && r.text) || ''; } catch (e) { return ''; }
  }

  async function clear() {
    const p = P();
    if (!p) return;
    try { await p.clear(); } catch (e) {}
  }

  /* 把日志分享出去。优先用系统分享，不行就退回复制 */
  async function share() {
    const text = await read();
    if (!text) return { ok: false, msg: '还没有日志' };
    const c = window.Capacitor;
    const S = c && c.Plugins && c.Plugins.Share;
    if (S && S.share) {
      try {
        await S.share({ title: '记账日志', text });
        return { ok: true };
      } catch (e) { /* 落到复制 */ }
    }
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true, msg: '已复制到剪贴板' };
    } catch (e) {
      return { ok: false, msg: '分享失败，也不能复制' };
    }
  }

  /* 上次是不是崩着退出的：日志最后一条是「崩溃」 */
  async function lastWasCrash() {
    const t = await read();
    if (!t) return false;
    const lines = t.trim().split('\n').filter(Boolean);
    return lines.length > 0 && lines[lines.length - 1].includes('[崩溃]');
  }

  function install() {
    window.addEventListener('error', (e) => {
      const where = e.filename ? `${String(e.filename).split('/').pop()}:${e.lineno}` : '';
      write('网页错误', `${e.message} ${where}`);
    });
    window.addEventListener('unhandledrejection', (e) => {
      const r = e.reason;
      write('未处理', (r && (r.stack || r.message)) || String(r));
    });
    document.addEventListener('visibilitychange', () => { quota = 30; });
  }

  return { write, read, clear, share, lastWasCrash, install };
})();
