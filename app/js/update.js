/* ============================================================
   update.js — 检查更新 / 更新公告 / 下载安装

   依赖一个原生插件 ApkUpdater（只有 APK 里有）。网页版没有，
   所以所有调用都要先判断插件在不在，缺了就降级成「手动下载」。
   ============================================================ */

const UPDATE_SRC = 'https://YOUR_BUCKET.cos.ap-beijing.myqcloud.com/release.json';
const UPDATE_CACHE_KEY = 'updateCache';

const Update = (() => {
  let info = null;        // 线上清单（或上次缓存）
  let checked = false;
  let busy = false;
  let lastError = '';

  /**
   * 当前 App 的版本（APK 的，不是内容包的）。
   *
   * ⚠️ 不能只信 window.APP_VERSION：那是 web 里的一份常量，
   * 热更包随身携带的是「生成那个包时的版本号」。
   * 比如 App 升到 1.3.2，但跑的 bundle 是 1.3.0 时期打的，
   * 它会把 APP_VERSION 顶回 1.3.0 —— 面板就会一直说「有新版」。
   * 原生层 current().native 才是真的 APK 版本，boot 时抓到 window.APP_NATIVE。
   */
  function localVersion() {
    return (window.APP_NATIVE || window.APP_VERSION || '0.0.0');
  }

  // 1.0.10 > 1.0.9，不能按字符串比
  function cmp(a, b) {
    const pa = String(a || '0').split('.').map((x) => parseInt(x, 10) || 0);
    const pb = String(b || '0').split('.').map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const x = pa[i] || 0, y = pb[i] || 0;
      if (x > y) return 1;
      if (x < y) return -1;
    }
    return 0;
  }

  async function readCache() {
    try { return await DB.kvGet(UPDATE_CACHE_KEY); } catch (e) { return null; }
  }

  async function check() {
    // 单文件版（file://）拉不到线上清单：origin 是 null，跨域一律被拦。
    // 直接返回，免得每次打开都在控制台刷两条红字。
    if (typeof window !== 'undefined' && window.APP_SINGLE) return null;
    if (busy) return info;
    busy = true;
    lastError = '';
    try {
      const r = await fetch(UPDATE_SRC + '?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      if (!d || !d.latest) throw new Error('清单格式不对');
      info = d;
      checked = true;
      await DB.kvSet(UPDATE_CACHE_KEY, d);
    } catch (e) {
      lastError = String(e.message || e);
      // 拉不到就用上次的缓存，公告页仍然可看
      info = info || (await readCache());
    } finally {
      busy = false;
    }
    return info;
  }

  /** 渠道标记。内测版和正式版走同一套更新通道，
      热更新和冷更新都会到 —— 只是版本面板上标一下「内测」。 */
  function isBeta() { return window.APP_CHANNEL === 'beta'; }

  function hasNew() {
    return !!(info && info.latest && cmp(info.latest, localVersion()) > 0);
  }

  function plugin() {
    const caps = window.Capacitor;
    return (caps && caps.Plugins && caps.Plugins.ApkUpdater) || null;
  }

  function canInstall() { return !!plugin(); }

  // 下载 + 唤起系统安装器。文件名直接给成 .apk —— 服务端存的是 .bin，
  // 因为腾讯云默认域名不允许分发 APK。
  async function install(onPct) {
    const P = plugin();
    if (!P) return { ok: false, msg: '网页版装不了，请在手机 App 里点这里' };
    if (!info || !info.apkUrl) return { ok: false, msg: '清单里没有下载地址' };

    let handle = null;
    try {
      if (P.addListener) {
        handle = await P.addListener('progress', (d) => {
          if (onPct && d && typeof d.pct === 'number') onPct(d.pct);
        });
      }
      await P.downloadAndInstall({
        url: info.apkUrl,
        fileName: (info.apkName || '记账更新.apk'),
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, msg: String((e && e.message) || e || '下载失败') };
    } finally {
      if (handle && handle.remove) { try { handle.remove(); } catch (e) {} }
    }
  }

  /** 1.2.10 vs 1.2.9 —— 按段比数字，不能直接字符串比 */
  function cmpVer(a, b) {
    const pa = String(a || '0').split('.').map((x) => parseInt(x, 10) || 0);
    const pb = String(b || '0').split('.').map((x) => parseInt(x, 10) || 0);
    const n = Math.max(pa.length, pb.length);
    for (let i = 0; i < n; i++) {
      const d = (pa[i] || 0) - (pb[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }

  /**
   * 装上新 APK 后，旧的热更包是「更旧的代码」，必须清掉 ——
   * 否则新 APK 的修复永远跑不到，用户一直吃旧 bug。
   * 规则：bundle 版本 <= App 版本 → 丢弃 bundle，用 App 内置的。
   */
  async function dropStaleBundle() {
    const P = bundlePlugin();
    if (!P || !P.reset) return { dropped: false };
    const cur = await currentBundle();
    if (!cur || !cur.version) return { dropped: false };
    const appV = localVersion();
    if (cmpVer(cur.version, appV) > 0) return { dropped: false };   // bundle 更新，留着
    try {
      await P.reset();
      return { dropped: true, from: cur.version, app: appV };
    } catch (e) {
      return { dropped: false, err: String((e && e.message) || e) };
    }
  }

  /* ---------- 热更新（只换网页那一层，不换原生） ---------- */
  function bundlePlugin() {
    const caps = window.Capacitor;
    return (caps && caps.Plugins && caps.Plugins.CapacitorUpdater) || null;
  }
  function canHot() { return !!bundlePlugin(); }

  /** 原始 current()，不做任何加工 —— 里面带 native（真实 APK 版本） */
  async function currentBundleRaw() {
    const P = bundlePlugin();
    if (!P || !P.current) return null;
    try { return await P.current(); } catch (e) { return null; }
  }

  /**
   * 当前生效的包。
   * ⚠️ 6.x 返回的是嵌套结构：{ bundle: { id, version, status }, native }
   *    老版本直接是 { id, version }。两种都要认，否则永远读不到。
   */
  async function currentBundle() {
    const P = bundlePlugin();
    if (!P) return null;
    try {
      const r = await P.current();
      if (!r) return null;
      const b = r.bundle || r;
      const ver = b.version || r.version || null;
      const id = b.id || r.id || null;
      if (!ver) return null;
      return { ...r, version: ver, id };
    } catch (e) { return null; }
  }

  /** 让 WebView 立刻切到新包重启。比让用户手动杀进程可靠得多 */
  async function reloadNow() {
    const P = bundlePlugin();
    if (!P || !P.reload) return false;
    try { await P.reload(); return true; } catch (e) {
      Log.write('热更新重启失败', String((e && e.message) || e));
      return false;
    }
  }

  /** 已经下载好、等重启才生效的那个包（没有就返回 null） */
  async function pendingBundle() {
    const P = bundlePlugin();
    if (!P || !P.next) return null;
    try {
      const n = await P.next();
      if (!n) return null;
      const b = n.bundle || n;
      return b.version || n.version || null;
    } catch (e) {
      // 没有待生效的包时插件会抛 "Next called without id"，这属于正常
      return null;
    }
  }

  /** 当前跑的是哪个内容包：内置（随 APK）还是某个热更包 */
  async function bundleState() {
    if (!canHot()) return { kind: 'web', name: '网页版', outdated: false, pending: null };
    const cur = await currentBundle();
    const pend = await pendingBundle();
    let ver = (cur && cur.version) ? String(cur.version) : null;

    // current() 不可靠，而且有两种「内置」的报法：
    //   ① 直接说 'builtin' / 'default'
    //   ② **报 APK 的 versionName**（1.3.4）——@capgo/capacitor-updater 就是这种。
    // 只认 ① 的话，② 会被当成「装过一个 1.3.4 的内容包」，
    // 跟线上的 1.3.4.1 一比就永远「落后」，于是每次都要你热更一遍、热更完还是老样子。
    const nativeVer = localVersion();
    const pluginBuiltin = !ver || ver === 'builtin' || ver === 'default'
      || ver === nativeVer;

    if (pluginBuiltin) {
      // 关键：内置内容到底是多少版，唯一的可信来源是打包时写进 version.js 的
      // APP_BUILTIN（那一刻线上清单里的 bundleVersion）。
      //
      // 以前这里是拿 localVersion()（App 版本）去比的，结果：
      //   装完 1.3.3 → 内置内容其实是 1.3.3.1 → 但 App 版本是 1.3.3
      //   → 两者永不相等 → 判成「内容落后」→ 又让你热更一遍
      //   → 热更完才显示「已是最新」。这就是「更新了三次才好」的一半原因。
      ver = (typeof window !== 'undefined' && window.APP_BUILTIN) || null;
      if (!ver) {
        try {
          const local = await DB.kvGet('appliedBundle');
          if (local && (!pend || pend !== local)) ver = local;
        } catch (e) {}
        if (!ver) ver = localVersion();      // 老包没有 APP_BUILTIN，退回旧口径
      }
    }
    const remote = info && info.bundleVersion ? info.bundleVersion : null;
    const builtin = pluginBuiltin;
    // 内置内容只要不低于线上，就已经是最新（等于：一样；低于：线上更旧，也不该降级）
    // 只有线上真的比内置新（第四段更大）才提示热更新。
    const builtinIsCurrent = builtin && remote && ver && cmpVer(remote, ver) <= 0;
    return {
      kind: builtin ? 'builtin' : 'bundle',
      name: builtin ? '内置' : ver,
      version: ver,
      remote,
      pending: pend,
      outdated: !builtinIsCurrent && !!(remote && ver !== remote),
      waitingRestart: !!(pend && pend === remote),
    };
  }

  /**
   * 线上一旦有 bundle 版本号，且跟本地不同，就下载并切换。
   * 切完不会立刻生效，下次冷启动才用新的 —— 这是插件的行为，也更安全。
   */
  async function hotUpdate(onState) {
    const P = bundlePlugin();
    if (!P) return { ok: false, msg: '网页版没有热更新' };
    if (!info || !info.bundleVersion || !info.bundleUrl) return { ok: false, msg: '线上没有热更新包' };

    const cur = await currentBundle();
    const curVer = (cur && cur.version) ? cur.version : 'builtin';
    if (curVer === info.bundleVersion) return { ok: true, msg: '已经是最新' };

    let step = '下载';
    try {
      if (onState) onState('正在下载…');
      // 插件强制要求 checksum（SHA-256 十六进制），不传直接抛 "Checksum required"
      const dl = await P.download({
        url: info.bundleUrl,
        version: info.bundleVersion,
        checksum: info.bundleChecksum || '',
      });
      step = '切换';
      if (onState) onState('正在切换…');
      await P.set({ id: dl.id });
      // 插件 current() 在某些机型上返回不准，本地也记一份，重启后拿来兜底
      try { await DB.kvSet('appliedBundle', info.bundleVersion); } catch (e) {}
      return { ok: true, msg: '已更新，下次打开生效' };
    } catch (e) {
      // 插件把真实原因包在第二个参数里，message 只有一句 "Failed to download from"
      const detail = [
        'step=' + step,
        'code=' + ((e && e.code) || '?'),
        'message=' + ((e && e.message) || e),
        'raw=' + JSON.stringify(e && { code: e.code, message: e.message, errorMessage: e.errorMessage }) ,
      ].join(' | ');
      Log.write('热更新失败', detail);
      console.error('[hotUpdate]', detail, e);
      return { ok: false, msg: (e && e.message) || String(e) };
    }
  }

  return { check, hasNew, canInstall, install, hotUpdate, reloadNow,
           canHot, currentBundle, currentBundleRaw, pendingBundle, bundleState, isBeta,
           dropStaleBundle, cmpVer, localVersion, cmp,
           get info() { return info; }, get checked() { return checked; },
           get busy() { return busy; }, get lastError() { return lastError; } };
})();
