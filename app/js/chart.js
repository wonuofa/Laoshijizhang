/* ============================================================
   chart.js — 自绘 Canvas 图表（不依赖任何库）
   所有尺寸按 devicePixelRatio 放大，小米14Pro DPR≈3.5 也清晰
   ============================================================ */

const CH = (() => {
  function v(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function setup(cv) {
    const dpr = Math.min(window.devicePixelRatio || 1, 4);
    // ⚠️ 只能读一次期望高度（CSS 像素），之后必须存在 dataset 里。
    // 直接读 getAttribute('height') 会拿到上一次自己写进去的「设备像素」高度，
    // 每重绘一次就乘一遍 DPR（150 → 525 → 1837…），图会被拉成一条竖条。
    if (!cv.dataset.h) {
      cv.dataset.h = String(Number(cv.getAttribute('height')) || 150);
    }
    const cssH = Number(cv.dataset.h) || 150;
    // ⚠️ 不能用 parentElement.clientWidth：它含 padding。
    // #stockTop 左右各 14px，canvas 就比内容区宽 28px，直接顶出卡片。
    // 先清掉上次写进去的 px 宽度，让 CSS 的 width:100% 生效，再量真实宽度。
    cv.style.width = '';
    const rect = cv.getBoundingClientRect();
    const cssW = Math.round(rect.width) || cv.parentElement.clientWidth || 320;
    cv.width = Math.round(cssW * dpr);
    cv.height = Math.round(cssH * dpr);
    cv.style.width = cssW + 'px';
    cv.style.height = cssH + 'px';
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    return { ctx, W: cssW, H: cssH };
  }

  // 任意区间切成整数刻度（可含负值），避免出现 7626 / −1185 这种读数
  function niceRange(minV, maxV, n) {
    const STEPS = [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000,
                   10000, 20000, 25000, 50000, 100000];
    const raw = Math.max((maxV - minV) / n, 1);
    let step = STEPS[STEPS.length - 1];
    for (const s of STEPS) { if (raw <= s) { step = s; break; } }
    return { lo: Math.floor(minV / step) * step, hi: Math.ceil(maxV / step) * step, step };
  }

  // 把上界切成 4~6 格「整数刻度」，避免出现 1667 / 3333 这种读数
  function niceScale(raw) {
    const STEPS = [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000];
    const target = Math.max(raw, 1);
    for (const s of STEPS) {
      if (target / s <= 5) return { max: Math.ceil(target / s) * s, step: s };
    }
    const s = Math.ceil(target / 5 / 10000) * 10000;
    return { max: Math.ceil(target / s) * s, step: s };
  }

  /* ---------- 现金余额折线 ---------- */
  function cash(cv, series) {
    const { ctx, W, H } = setup(cv);
    if (!series.length) return;
    const L = 46, R = 8, T = 10, B = 20;
    const w = W - L - R, h = H - T - B;
    const vals = series.map((s) => s.cash);
    const sc = niceScale(Math.max(...vals, 1000) * 1.06);
    const maxV = sc.max;
    const n = series.length;
    const X = (i) => L + (n === 1 ? w / 2 : (i / (n - 1)) * w);
    const Y = (val) => T + h - (val / maxV) * h;

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cAcc = v('--accent') || '#0f766e';
    const cRed = v('--red') || '#dc2626';

    // 网格
    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    const lines = Math.round(maxV / sc.step);
    for (let k = 0; k <= lines; k++) {
      const val = sc.step * k;
      const y = Y(val);
      ctx.strokeStyle = cLine; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(val >= 10000 ? (val / 10000) + '万' : String(val), L - 7, y);
    }

    // 1000 参考线
    if (maxV >= 1000) {
      const y = Y(1000);
      ctx.save();
      ctx.setLineDash([4, 4]); ctx.strokeStyle = cRed; ctx.globalAlpha = .5; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.restore();
    }

    // 面积 + 线
    const path = () => {
      ctx.beginPath();
      series.forEach((s, i) => { const x = X(i), y = Y(s.cash); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    };
    path();
    ctx.lineTo(X(n - 1), T + h); ctx.lineTo(X(0), T + h); ctx.closePath();
    ctx.fillStyle = cAcc; ctx.globalAlpha = .08; ctx.fill(); ctx.globalAlpha = 1;

    path();
    ctx.strokeStyle = cAcc; ctx.lineWidth = 1.7; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.stroke();

    // 末端点
    const lx = X(n - 1), ly = Y(series[n - 1].cash);
    ctx.beginPath(); ctx.arc(lx, ly, 3, 0, Math.PI * 2);
    ctx.fillStyle = cAcc; ctx.fill();
  }

  /* ---------- 每日支出柱 ---------- */
  function daily(cv, days, mark) {
    const { ctx, W, H } = setup(cv);
    // T 留得比折线图大：柱顶要写「被封顶的真实金额」，得有一条专门的标签带，
    // 贴着画布上沿会被裁掉（9 月那种连续 5 天超标的月份尤其明显）。
    const L = 32, R = 6, T = 30, B = 18;
    const w = W - L - R, h = H - T - B;
    const maxRaw = Math.max(...days.map((d) => d.v), 100);
    const cap = 500;
    const maxV = Math.max(cap, Math.min(maxRaw, cap));
    const Y = (val) => T + h - (val / maxV) * h;
    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cAcc = v('--accent') || '#0f766e';
    const cRed = v('--red') || '#dc2626';

    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    for (let k = 0; k <= 5; k++) {
      const val = (maxV / 5) * k;
      const y = Y(val);
      ctx.strokeStyle = k === 0 ? cLine : cLine;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(Math.round(val), L - 6, y);
    }

    // 300 虚线
    if (maxV > mark) {
      const y = Y(mark);
      ctx.save();
      ctx.setLineDash([4, 4]); ctx.strokeStyle = cRed; ctx.globalAlpha = .55;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.restore();
    }

    const n = days.length;
    const slot = w / n;
    const bw = Math.max(2, Math.min(slot * 0.62, 12));
    const r = Math.min(3, bw / 2);

    const capped = [];
    days.forEach((d, i) => {
      const val = Math.min(d.v, cap);
      if (val <= 0) return;
      const x = L + slot * i + (slot - bw) / 2;
      const y = Y(val);
      const over = d.v > mark;
      ctx.fillStyle = over ? cRed : cAcc;
      ctx.globalAlpha = over ? 1 : .8;
      ctx.beginPath();
      ctx.roundRect(x, y, bw, T + h - y, [r, r, 0, 0]);
      ctx.fill();
      ctx.globalAlpha = 1;
      if (d.v > cap) capped.push({ i, x: x + bw / 2, v: d.v });
    });

    // 被 500 封顶的柱子，在顶部标签带里写真实金额。
    // ⚠️ 9 月会出现连续 5 天都超 500，标签横向根本排不开。
    // 处理顺序：字号降到 9 → 两行位置 → 按金额从大到小抢位 → 抢不到就不画。
    // 宁可少标一个，也不能让数字糊成一团、还压到柱子顶上。
    if (capped.length) {
      const cBg = v('--card') || '#ffffff';
      ctx.font = '9px -apple-system,system-ui,sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      const rows = [T - 6, T - 18];        // 先试贴近柱顶的下排，再试上排
      const occ = [[], []];                // 每行已占用的 [左, 右] 区间
      const sorted = capped.slice().sort((a, b) => b.v - a.v);
      for (const it of sorted) {
        const label = it.v >= 10000
          ? Math.round(it.v / 1000) + 'k'
          : String(Math.round(it.v));
        const tw = ctx.measureText(label).width;
        const half = tw / 2 + 2;
        const cx = Math.min(Math.max(it.x, L + half), W - R - half);
        for (let r = 0; r < rows.length; r++) {
          const l = cx - half, rr = cx + half;
          if (occ[r].some(([a, b]) => !(rr < a || l > b))) continue;
          occ[r].push([l, rr]);
          // 白色描边垫底：标签可能压在后面的虚线上，不描边会糊
          ctx.strokeStyle = cBg; ctx.lineWidth = 3; ctx.lineJoin = 'round';
          ctx.strokeText(label, cx, rows[r]);
          ctx.fillStyle = cRed;
          ctx.fillText(label, cx, rows[r]);
          break;
        }
      }
    }

    // x 轴：1 / 10 / 20 / 末
    ctx.fillStyle = cTxt; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const marks = [1, 10, 20, n];
    marks.forEach((d) => {
      if (d > n) return;
      const x = L + slot * (d - 1) + slot / 2;
      ctx.fillText(String(d), x, T + h + 4);
    });
  }

  /* ---------- 月度收支双柱 ---------- */
  function monthly(cv, rows) {
    const { ctx, W, H } = setup(cv);
    if (!rows.length) return;
    const L = 42, R = 8, T = 24, B = 22;
    const w = W - L - R, h = H - T - B;
    const raw = Math.max(...rows.map((r) => Math.max(r.inc, r.exp)), 100);
    const sc = niceScale(raw * 1.08);
    const Y = (val) => T + h - (val / sc.max) * h;

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cIn = v('--accent') || '#0f766e';
    const cOut = v('--red') || '#dc2626';

    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    const lines = Math.round(sc.max / sc.step);
    for (let k = 0; k <= lines; k++) {
      const val = sc.step * k;
      const y = Y(val);
      ctx.strokeStyle = cLine; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(val >= 10000 ? (val / 10000) + '万' : String(val), L - 7, y);
    }

    const n = rows.length;
    const slot = w / n;
    const bw = Math.max(5, Math.min(slot * 0.3, 18));
    rows.forEach((r, i) => {
      const cx = L + slot * i + slot / 2;
      const bar = (x, val, color) => {
        if (val <= 0) return;
        const y = Y(val);
        ctx.fillStyle = color; ctx.globalAlpha = .85;
        ctx.beginPath();
        ctx.roundRect(x, y, bw, T + h - y, [3, 3, 0, 0]);
        ctx.fill();
        ctx.globalAlpha = 1;
      };
      bar(cx - bw - 1, r.inc, cIn);
      bar(cx + 1, r.exp, cOut);

      // 净额写在柱组上方，正负用颜色区分 —— 比再画一条负值折线清楚
      ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.font = '9.5px -apple-system,system-ui,sans-serif';
      ctx.fillStyle = r.net >= 0 ? cIn : cOut;
      ctx.fillText((r.net >= 0 ? '+' : '−') + Math.abs(Math.round(r.net)).toLocaleString('zh-CN'), cx, T - 8);

      ctx.fillStyle = cTxt;
      ctx.font = '10px -apple-system,system-ui,sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillText(r.label + (r.partial ? ' *' : ''), cx, T + h + 5);
    });
  }

  /* ---------- 日历热力 ---------- */
  function heatColors(val) {
    if (val <= 0) return null;
    if (val < 100) return 'rgba(20,184,166,.22)';
    if (val < 300) return 'rgba(20,184,166,.46)';
    if (val < 500) return 'rgba(20,184,166,.72)';
    return 'rgba(239,68,68,.80)';
  }

  function heat(cv, cells, ym) {
    const { ctx, W, H } = setup(cv);
    if (!cells.length) return;
    const gap = 3, top = 16;
    const first = new Date(ym + '-01T00:00:00');
    const off = (first.getDay() + 6) % 7;          // 周一为 0
    const rows = Math.ceil((cells.length + off) / 7);
    const cell = Math.max(12, Math.min((W - gap * 6) / 7, (H - top - gap * (rows - 1)) / rows));

    const cTxt = v('--txt3') || '#98a1ae';
    const cEmpty = v('--line2') || '#eef0f3';
    const gridW = cell * 7 + gap * 6;
    const x0 = Math.max(0, (W - gridW) / 2);

    ctx.font = '9.5px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    '一二三四五六日'.split('').forEach((s, i) => {
      ctx.fillText(s, x0 + i * (cell + gap) + cell / 2, top / 2);
    });

    cells.forEach((c, i) => {
      const p = i + off;
      const col = p % 7, row = Math.floor(p / 7);
      const x = x0 + col * (cell + gap);
      const y = top + row * (cell + gap);
      const bg = heatColors(c.v);
      ctx.fillStyle = bg || cEmpty;
      ctx.globalAlpha = bg ? 1 : .5;
      ctx.beginPath(); ctx.roundRect(x, y, cell, cell, 4); ctx.fill();
      ctx.globalAlpha = 1;
      if (cell >= 20) {
        ctx.fillStyle = c.v > 0 ? '#ffffff' : cTxt;
        ctx.globalAlpha = c.v > 0 ? .95 : .75;
        ctx.font = '9px -apple-system,system-ui,sans-serif';
        ctx.fillText(String(c.d), x + cell / 2, y + cell / 2 + .5);
        ctx.globalAlpha = 1;
      }
    });
  }

  /* ---------- 分类趋势（堆叠柱） ---------- */
  const PAL = ['#0f766e', '#1d4ed8', '#a16207', '#9333ea', '#dc2626', '#0891b2', '#6b7280'];
  function stack(cv, ms, cats, data) {
    const { ctx, W, H } = setup(cv);
    if (!ms.length) return;
    const L = 40, R = 8, T = 8, B = 22;
    const w = W - L - R, h = H - T - B;
    const tots = ms.map((m) => cats.reduce((s, c) => s + ((data[c] || {})[m.ym] || 0), 0));
    const sc = niceScale(Math.max(...tots, 100) * 1.08);
    const Y = (val) => T + h - (val / sc.max) * h;

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    const lines = Math.round(sc.max / sc.step);
    for (let k = 0; k <= lines; k++) {
      const val = sc.step * k, y = Y(val);
      ctx.strokeStyle = cLine; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(val >= 10000 ? (val / 10000) + '万' : String(val), L - 7, y);
    }

    const n = ms.length, slot = w / n;
    const bw = Math.max(8, Math.min(slot * 0.5, 26));
    ms.forEach((m, i) => {
      const x = L + slot * i + (slot - bw) / 2;
      let acc = 0;
      cats.forEach((c, ci) => {
        const val = (data[c] || {})[m.ym] || 0;
        if (val <= 0) return;
        const y0 = Y(acc + val), y1 = Y(acc);
        ctx.fillStyle = PAL[ci % PAL.length];
        ctx.fillRect(x, y0, bw, Math.max(1, y1 - y0));
        acc += val;
      });
      ctx.fillStyle = cTxt;
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText(m.label, x + bw / 2, T + h + 5);
    });
  }

  /* ---------- 累计净值（一条线）----------
     累计收入/支出都在 3 万量级、净值只有 1 千，三条线放一张图里净值会被压成一条贴底的直线。
     所以这张图只画净值，收入/支出的绝对值放在图例文字里。 */
  function cum(cv, pts) {
    const { ctx, W, H } = setup(cv);
    if (pts.length < 2) return;
    const L = 46, R = 10, T = 12, B = 20;
    const w = W - L - R, h = H - T - B;
    const vals = pts.map((p) => p.net);
    const rg = niceRange(Math.min(...vals, 0), Math.max(...vals, 0), 4);
    const span = (rg.hi - rg.lo) || 1;
    const Y = (v) => T + h - ((v - rg.lo) / span) * h;
    const n = pts.length;
    const X = (i) => L + (i / (n - 1)) * w;

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cNet = v('--blue') || '#1d4ed8';

    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    for (let val = rg.lo; val <= rg.hi + 0.001; val += rg.step) {
      const y = Y(val);
      ctx.strokeStyle = val === 0 ? cTxt : cLine;
      ctx.lineWidth = 1;
      if (val === 0) ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      const a = Math.abs(val);
      ctx.fillText((val < 0 ? '−' : '') + (a >= 10000 ? (a / 10000).toFixed(1) + '万' : Math.round(a)), L - 7, y);
    }

    // 面积分两块：0 以上蓝、0 以下红。不然净值跌到负数时，填充会跑到曲线上方，
    // 看起来像是正的。
    const cRedF = v('--red') || '#dc2626';
    const area = () => {
      ctx.beginPath();
      pts.forEach((p, i) => { i ? ctx.lineTo(X(i), Y(p.net)) : ctx.moveTo(X(i), Y(p.net)); });
      ctx.lineTo(X(n - 1), Y(0)); ctx.lineTo(X(0), Y(0)); ctx.closePath();
    };
    const y0 = Y(0);
    if (y0 > T) {
      ctx.save(); ctx.beginPath(); ctx.rect(L, T, w + R, y0 - T); ctx.clip();
      area(); ctx.fillStyle = cNet; ctx.globalAlpha = .10; ctx.fill(); ctx.globalAlpha = 1;
      ctx.restore();
    }
    if (y0 < T + h) {
      ctx.save(); ctx.beginPath(); ctx.rect(L, y0, w + R, T + h - y0); ctx.clip();
      area(); ctx.fillStyle = cRedF; ctx.globalAlpha = .10; ctx.fill(); ctx.globalAlpha = 1;
      ctx.restore();
    }

    ctx.beginPath();
    pts.forEach((p, i) => { i ? ctx.lineTo(X(i), Y(p.net)) : ctx.moveTo(X(i), Y(p.net)); });
    ctx.strokeStyle = cNet; ctx.lineWidth = 1.9; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.stroke();

    const last = pts[n - 1];
    ctx.beginPath(); ctx.arc(X(n - 1), Y(last.net), 3, 0, Math.PI * 2);
    ctx.fillStyle = cNet; ctx.fill();
  }


  /* ---------- 单笔金额分布 ---------- */
  function hist(cv, bins) {
    const { ctx, W, H } = setup(cv);
    if (!bins.length) return;
    const L = 30, R = 6, T = 20, B = 24;
    const w = W - L - R, h = H - T - B;
    const maxN = Math.max(...bins.map((b) => b.n), 1);
    const sc = niceScale(maxN * 1.12);
    const Y = (v) => T + h - (v / sc.max) * h;

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cAcc = v('--accent') || '#0f766e';

    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    const lines = Math.round(sc.max / sc.step);
    for (let k = 0; k <= lines; k++) {
      const val = sc.step * k, y = Y(val);
      ctx.strokeStyle = cLine; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(String(val), L - 6, y);
    }

    const n = bins.length, slot = w / n;
    const bw = Math.max(8, Math.min(slot * 0.62, 30));
    bins.forEach((b, i) => {
      const cx = L + slot * i + slot / 2;
      if (b.n > 0) {
        const y = Y(b.n);
        ctx.fillStyle = cAcc; ctx.globalAlpha = .8;
        ctx.beginPath(); ctx.roundRect(cx - bw / 2, y, bw, T + h - y, [3, 3, 0, 0]); ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillStyle = b.n > 0 ? cAcc : cTxt;
      ctx.font = '9.5px -apple-system,system-ui,sans-serif';
      ctx.fillText(String(b.n), cx, T - 6);

      ctx.fillStyle = cTxt;
      ctx.font = '9px -apple-system,system-ui,sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillText(b.lb, cx, T + h + 5);
    });
  }

  /* ---------- 全年日历热力 ----------
     色阶不能按绝对值分档：日常一天几十块，全都会落进最浅那档，整张图一个颜色。
     用这批数据自己的分位数来切四档，深浅才看得出来。 */
  function yearHeat(cv, map, firstDate, lastDate) {
    const { ctx, W, H } = setup(cv);
    if (!firstDate) return;
    const start = new Date(firstDate + 'T00:00:00');
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));   // 对齐到周一
    const end = new Date(lastDate + 'T00:00:00');
    const days = Math.round((end - start) / 86400000) + 1;
    const weeks = Math.max(1, Math.ceil(days / 7));

    const vals = Object.keys(map).map((k) => map[k]).filter((v) => v > 0).sort((a, b) => a - b);
    const q = (p) => (vals.length ? vals[Math.min(vals.length - 1, Math.floor((vals.length - 1) * p))] : 0);
    const t1 = q(0.30), t2 = q(0.55), t3 = q(0.78);
    const colorOf = (val) => {
      if (val <= 0) return null;
      if (val >= 500) return 'rgba(239,68,68,.85)';
      if (val > t3) return 'rgba(13,148,136,.85)';
      if (val > t2) return 'rgba(13,148,136,.58)';
      if (val > t1) return 'rgba(13,148,136,.34)';
      return 'rgba(13,148,136,.15)';
    };

    const L = 16, T = 12, gap = 1.5;
    const cell = Math.max(3, Math.min((W - L - 4) / weeks - gap, 14));
    const gridW = weeks * (cell + gap) - gap;
    const x0 = L + Math.max(0, (W - L - 4 - gridW) / 2);
    const gridH = 7 * (cell + gap) - gap;
    const top = T + Math.max(0, (H - T - gridH) / 2);

    const cTxt = v('--txt3') || '#98a1ae';
    const cEmpty = v('--line2') || '#eef0f3';

    ctx.font = '8.5px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ['一', '三', '四', '日'].forEach((s, k) => {
      ctx.fillText(s, L - 5, top + (k * 2) * (cell + gap) + cell / 2);
    });

    const d0 = new Date(firstDate + 'T00:00:00');
    let lastMonth = -1;
    for (let wk = 0; wk < weeks; wk++) {
      const mon = new Date(start);
      mon.setDate(mon.getDate() + wk * 7);
      // 月份要按「这周里有没有 1 号」判断，只看周一的话，月初落在周中就会被漏掉
      let monthHere = wk === 0 ? d0.getMonth() : -1;
      for (let r = 0; r < 7; r++) {
        const t = new Date(mon); t.setDate(t.getDate() + r);
        if (t.getDate() === 1) { monthHere = t.getMonth(); break; }
      }
      if (monthHere >= 0 && monthHere !== lastMonth) {
        lastMonth = monthHere;
        if (cell >= 5) {
          ctx.fillStyle = cTxt; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
          ctx.fillText(String(lastMonth + 1), x0 + wk * (cell + gap), 0);
        }
      }
      for (let r = 0; r < 7; r++) {
        const d = new Date(mon);
        d.setDate(d.getDate() + r);
        if (d < d0 || d > end) continue;
        // ⚠️ 不能 toISOString()：本地零点转 UTC 会退一天（GMT+8 会变成前一天 16:00）
        const iso = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
                    String(d.getDate()).padStart(2, '0');
        const bg = colorOf(map[iso] || 0);
        ctx.fillStyle = bg || cEmpty;
        ctx.globalAlpha = bg ? 1 : .40;
        ctx.beginPath();
        ctx.roundRect(x0 + wk * (cell + gap), top + r * (cell + gap), cell, cell, cell > 6 ? 2.5 : 1.5);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
  }

  /* ---------- 周几平均 ---------- */
  function weekday(cv, rows) {
    const { ctx, W, H } = setup(cv);
    if (!rows.length) return;
    const L = 34, R = 6, T = 22, B = 22;
    const w = W - L - R, h = H - T - B;
    const maxV = Math.max(...rows.map((r) => r.avg), 10);
    const sc = niceScale(maxV * 1.15);
    const Y = (v) => T + h - (v / sc.max) * h;

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cAcc = v('--accent') || '#0f766e';
    const cAmber = v('--amber') || '#a16207';

    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    const lines = Math.round(sc.max / sc.step);
    for (let k = 0; k <= lines; k++) {
      const val = sc.step * k, y = Y(val);
      ctx.strokeStyle = cLine; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(String(val), L - 6, y);
    }

    const avg = rows.reduce((s, r) => s + r.avg, 0) / rows.length;
    if (avg > 0) {
      const y = Y(avg);
      ctx.save();
      ctx.setLineDash([4, 4]); ctx.strokeStyle = cTxt; ctx.globalAlpha = .6;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.restore();
    }

    const n = rows.length, slot = w / n;
    const bw = Math.max(8, Math.min(slot * 0.58, 26));
    rows.forEach((r, i) => {
      const cx = L + slot * i + slot / 2;
      const y = Y(r.avg);
      ctx.fillStyle = r.avg > avg * 1.25 ? cAmber : cAcc;
      ctx.globalAlpha = .82;
      ctx.beginPath(); ctx.roundRect(cx - bw / 2, y, bw, T + h - y, [3, 3, 0, 0]); ctx.fill();
      ctx.globalAlpha = 1;

      ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillStyle = cTxt;
      ctx.font = '9px -apple-system,system-ui,sans-serif';
      ctx.fillText(Math.round(r.avg).toString(), cx, T - 6);

      ctx.font = '10px -apple-system,system-ui,sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillText(r.lb.slice(1), cx, T + h + 5);
    });
  }

  /* ---------- 月内累计曲线（每月的净额，全部从 0 开始）----------
     下半部分画当前月每天的进出（像成交量的位置），上半部分才是累计线。
     这样一眼能看出：哪几天在进钱、哪几天在出血。 */
  const FLOW_PAL = ['#e11d48', '#2563eb', '#d97706', '#7c3aed', '#0891b2', '#64748b'];
  const FLOW_DASH = [[], [6, 4], [2, 3], [10, 4], [5, 3], [1, 3]];

  function multiLine(cv, curves, bars) {
    const { ctx, W, H } = setup(cv);
    if (!curves.length) return;
    const L = 44, R = 8, T = 10, B = 18;
    const gapMid = 16;
    const hasBars = bars && bars.length;
    const hAll = H - T - B;
    const hBar = hasBars ? Math.min(34, hAll * 0.22) : 0;
    const h = hAll - hBar - (hasBars ? gapMid : 0);
    const w = W - L - R;

    let maxV = 0, minV = 0;
    for (const c of curves) for (const val of c.pts) {
      maxV = Math.max(maxV, val); minV = Math.min(minV, val);
    }
    const rg = niceRange(minV, maxV, 4);
    const span = (rg.hi - rg.lo) || 1;
    const Y = (val) => T + h - ((val - rg.lo) / span) * h;
    const MAXD = 31;
    const X = (d) => L + ((d - 1) / (MAXD - 1)) * w;

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cIn = v('--accent') || '#0f766e';
    const cOut = v('--red') || '#dc2626';

    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    for (let val = rg.lo; val <= rg.hi + 0.001; val += rg.step) {
      const y = Y(val);
      ctx.strokeStyle = val === 0 ? cTxt : cLine;
      ctx.lineWidth = 1;
      if (val === 0) ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      const a = Math.abs(val);
      ctx.fillText((val < 0 ? '−' : '') + (a >= 10000 ? (a / 10000).toFixed(1) + '万' : Math.round(a)), L - 7, y);
    }

    curves.forEach((c, i) => {
      const last = i === curves.length - 1;
      const alpha = c.partial ? 0.32 : (last ? 1 : (0.44 + 0.32 * (i / Math.max(1, curves.length - 2))));
      ctx.beginPath();
      c.pts.forEach((val, k) => {
        const x = X((c.from || 1) + k), y = Y(val);
        k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      });
      ctx.strokeStyle = last ? cIn : FLOW_PAL[i % FLOW_PAL.length];
      ctx.lineWidth = last ? 2.2 : (c.partial ? 1 : 1.4);
      alpha && (ctx.globalAlpha = alpha);
      ctx.setLineDash(c.partial ? [3, 3] : (last ? [] : FLOW_DASH[i % FLOW_DASH.length]));
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    });

    if (hasBars) {
      // 柱子全部从柱区底部往上长（像成交量），正绿负红靠颜色区分。
      // 之前用「零轴居中」的写法，正柱会窜进曲线区，视觉上分不开。
      const base = T + hAll;
      const maxAbs = Math.max(...bars.map((x) => Math.abs(x)), 1);
      const bw = Math.max(2, (w / MAXD) * 0.58);
      bars.forEach((val, k) => {
        if (!val) return;
        const x = X(k + 1) - bw / 2;
        const hh = Math.max(1.5, (Math.abs(val) / maxAbs) * (hBar - 2));
        ctx.fillStyle = val > 0 ? cIn : cOut;
        ctx.globalAlpha = .7;
        ctx.fillRect(x, base - hh, bw, hh);
        ctx.globalAlpha = 1;
      });
      ctx.strokeStyle = cLine; ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(L, T + h + gapMid / 2 + .5); ctx.lineTo(W - R, T + h + gapMid / 2 + .5);
      ctx.stroke();
    }

    ctx.fillStyle = cTxt;
    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    [1, 10, 20, MAXD].forEach((d) => ctx.fillText(String(d), X(d), T + hAll + 4));
  }

  /* ---------- 本月 vs 上月同期 ---------- */
  function compare2(cv, cur, prev) {
    const { ctx, W, H } = setup(cv);
    if (!cur.pts.length) return;
    const L = 44, R = 8, T = 12, B = 20;
    const w = W - L - R, h = H - T - B;
    const maxV = Math.max(...cur.pts, ...prev.pts, 100);
    const sc = niceScale(maxV * 1.1);
    const n = Math.max(cur.pts.length, 2);
    const Y = (v) => T + h - (v / sc.max) * h;
    const X = (d) => L + ((d - 1) / Math.max(1, n - 1)) * w;

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cAcc = v('--accent') || '#0f766e';
    const cGray = '#94a3b8';

    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    const lines = Math.round(sc.max / sc.step);
    for (let k = 0; k <= lines; k++) {
      const val = sc.step * k, y = Y(val);
      ctx.strokeStyle = cLine; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(val >= 10000 ? (val / 10000) + '万' : String(val), L - 7, y);
    }

    const draw = (pts, color, dash, width, alpha) => {
      ctx.beginPath();
      pts.forEach((v, i) => { i ? ctx.lineTo(X(i + 1), Y(v)) : ctx.moveTo(X(i + 1), Y(v)); });
      ctx.strokeStyle = color; ctx.lineWidth = width;
      ctx.setLineDash(dash); ctx.globalAlpha = alpha;
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    };
    draw(prev.pts, cGray, [5, 4], 1.5, .85);
    draw(cur.pts, cAcc, [], 2.2, 1);

    // 末端两个点，一眼看出谁在上面
    const dot = (pts, color) => {
      if (!pts.length) return;
      ctx.beginPath(); ctx.arc(X(pts.length), Y(pts[pts.length - 1]), 3, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
    };
    dot(prev.pts, cGray);
    dot(cur.pts, cAcc);

    ctx.fillStyle = cTxt; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    // 天数少的时候逐天标，天数多了只标首/中/尾，否则数字会叠在一起
    const ticks = n <= 7 ? Array.from({ length: n }, (_, i) => i + 1) : [1, Math.round(n / 2), n];
    ticks.forEach((d) => ctx.fillText(String(d), X(d), T + h + 4));
  }

  /* ---------- 日常 vs 非日常（两段堆叠）---------- */
  function stack2(cv, rows) {
    const { ctx, W, H } = setup(cv);
    if (!rows.length) return;
    const L = 40, R = 8, T = 18, B = 22;
    const w = W - L - R, h = H - T - B;
    const maxV = Math.max(...rows.map((r) => r.total), 100);
    const sc = niceScale(maxV * 1.1);
    const Y = (v) => T + h - (v / sc.max) * h;

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cDaily = v('--accent') || '#0f766e';
    const cOther = '#d97706';

    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    const lines = Math.round(sc.max / sc.step);
    for (let k = 0; k <= lines; k++) {
      const val = sc.step * k, y = Y(val);
      ctx.strokeStyle = cLine; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(val >= 10000 ? (val / 10000) + '万' : String(val), L - 7, y);
    }

    const n = rows.length, slot = w / n;
    const bw = Math.max(10, Math.min(slot * 0.46, 30));
    rows.forEach((r, i) => {
      const x = L + slot * i + (slot - bw) / 2;
      const y0 = Y(r.daily), y1 = Y(r.total);
      ctx.fillStyle = cDaily; ctx.globalAlpha = .85;
      ctx.beginPath(); ctx.roundRect(x, y0, bw, T + h - y0, [3, 3, 0, 0]); ctx.fill();
      if (r.other > 0) {
        ctx.fillStyle = cOther; ctx.globalAlpha = .8;
        ctx.fillRect(x, y1, bw, Math.max(1, y0 - y1));
      }
      ctx.globalAlpha = 1;

      ctx.fillStyle = cTxt;
      ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.font = '9px -apple-system,system-ui,sans-serif';
      ctx.fillText(Math.round(r.total).toLocaleString('zh-CN'), x + bw / 2, y1 - 4);
      ctx.textBaseline = 'top';
      ctx.font = '10px -apple-system,system-ui,sans-serif';
      ctx.fillText(r.label, x + bw / 2, T + h + 5);
    });
  }


  /* ---------- 本月 K 线（累计净值）---------- */
  function kline(cv, candles) {
    const { ctx, W, H } = setup(cv);
    const rows = candles.filter((c) => c.n > 0);
    if (!rows.length) return;
    const L = 46, R = 8, T = 10, B = 20;
    const w = W - L - R, h = H - T - B;
    let hiV = 0, loV = 0;
    for (const c of candles) { hiV = Math.max(hiV, c.h); loV = Math.min(loV, c.l); }
    const rg = niceRange(loV, hiV, 4);
    const span = (rg.hi - rg.lo) || 1;
    const Y = (v) => T + h - ((v - rg.lo) / span) * h;
    const n = candles.length;
    const slot = w / n;
    const bw = Math.max(2, slot * 0.6);

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cUp = v('--accent') || '#0f766e';
    const cDown = v('--red') || '#dc2626';

    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    for (let val = rg.lo; val <= rg.hi + 0.001; val += rg.step) {
      const y = Y(val);
      ctx.strokeStyle = val === 0 ? cTxt : cLine; ctx.lineWidth = 1;
      if (val === 0) ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      const a = Math.abs(val);
      ctx.fillText((val < 0 ? '−' : '') + (a >= 10000 ? (a / 10000).toFixed(1) + '万' : Math.round(a)), L - 7, y);
    }

    candles.forEach((c, i) => {
      if (!c.n) return;
      const x = L + slot * i + slot / 2;
      const up = c.c >= c.o;
      const color = c.c === c.o ? cTxt : (up ? cUp : cDown);
      // 影线
      if (c.h !== c.l) {
        ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.globalAlpha = .7;
        ctx.beginPath(); ctx.moveTo(x, Y(c.h)); ctx.lineTo(x, Y(c.l)); ctx.stroke();
        ctx.globalAlpha = 1;
      }
      // 实体：开盘到收盘。开收相同时压成一条 2px 的横线
      const y1 = Y(Math.max(c.o, c.c)), y2 = Y(Math.min(c.o, c.c));
      ctx.fillStyle = color; ctx.globalAlpha = .9;
      ctx.fillRect(x - bw / 2, y1, bw, Math.max(2, y2 - y1));
      ctx.globalAlpha = 1;
    });

    ctx.fillStyle = cTxt;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    [1, 10, 20, n].forEach((d) => { if (d <= n) ctx.fillText(String(d), L + slot * (d - 1) + slot / 2, T + h + 4); });
  }

  /* ---------- 每笔散点（对数轴）---------- */
  function scatter(cv, data) {
    const { ctx, W, H } = setup(cv);
    if (!data.pts.length) return;
    const L = 34, R = 8, T = 10, B = 20;
    const w = W - L - R, h = H - T - B;
    const lg = (v) => Math.log10(Math.max(v, 1));
    const maxLg = lg(data.max);
    const Y = (v) => T + h - (lg(v) / maxLg) * h;
    const X = (d) => L + (data.days <= 1 ? w / 2 : (d / (data.days - 1)) * w);

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cAcc = v('--accent') || '#0f766e';
    const cRed = v('--red') || '#dc2626';

    ctx.font = '9px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    [1, 10, 100, 1000, 10000].forEach((v0) => {
      if (v0 > data.max * 1.2) return;
      const y = Y(v0);
      ctx.strokeStyle = cLine; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(String(v0), L - 5, y);
    });

    data.pts.forEach((p) => {
      const big = p.v >= 1000;
      ctx.beginPath();
      ctx.arc(X(p.x), Y(p.v), big ? 3.2 : 1.7, 0, Math.PI * 2);
      ctx.fillStyle = big ? cRed : cAcc;
      ctx.globalAlpha = big ? .9 : .42;
      ctx.fill();
      ctx.globalAlpha = 1;
    });

    ctx.fillStyle = cTxt; ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    [0, Math.round((data.days - 1) / 2), data.days - 1].forEach((d) => ctx.fillText(String(d + 1), X(d), T + h + 4));
  }

  /* ---------- 月份 × 分类 矩阵 ---------- */
  function matrix(cv, m) {
    const { ctx, W, H } = setup(cv);
    if (!m.ms.length || !m.cats.length) return;
    const L = 62, T = 16, R = 6, B = 4;
    const cols = m.ms.length, rows = m.cats.length;
    const cw = (W - L - R) / cols;
    const chh = Math.min((H - T - B) / rows, 26);

    const cTxt = v('--txt3') || '#98a1ae';
    let maxV = 1;
    for (const c of m.cats) for (const it of m.ms) maxV = Math.max(maxV, m.cell[`${it.ym}|${c}`] || 0);

    ctx.font = '9.5px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    m.ms.forEach((it, i) => ctx.fillText(it.label, L + cw * i + cw / 2, T - 3));

    m.cats.forEach((c, r) => {
      const y = T + chh * r;
      ctx.fillStyle = cTxt; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.font = '9.5px -apple-system,system-ui,sans-serif';
      ctx.fillText(c, L - 5, y + chh / 2);
      m.ms.forEach((it, i) => {
        const v0 = m.cell[`${it.ym}|${c}`] || 0;
        const t = v0 / maxV;
        ctx.fillStyle = v0 > 0 ? `rgba(13,148,136,${(0.10 + t * 0.78).toFixed(2)})` : (v('--line2') || '#eef0f3');
        ctx.globalAlpha = v0 > 0 ? 1 : .35;
        ctx.beginPath();
        ctx.roundRect(L + cw * i + 1.5, y + 1, cw - 3, chh - 2, 3);
        ctx.fill();
        ctx.globalAlpha = 1;
        if (v0 >= 1000 && cw > 30) {
          ctx.fillStyle = t > .55 ? '#ffffff' : 'rgba(0,0,0,.55)';
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.font = '8.5px -apple-system,system-ui,sans-serif';
          ctx.fillText(v0 >= 10000 ? (v0 / 10000).toFixed(1) + '万' : Math.round(v0), L + cw * i + cw / 2, y + chh / 2);
        }
      });
    });
  }

  /* ---------- 日均 30 日移动平均 ---------- */
  function ma(cv, points) {
    const { ctx, W, H } = setup(cv);
    if (points.length < 2) return;
    const L = 36, R = 8, T = 10, B = 20;
    const w = W - L - R, h = H - T - B;
    const maxV = Math.max(...points.map((p) => p.avg), 10);
    const sc = niceScale(maxV * 1.15);
    const Y = (v) => T + h - (v / sc.max) * h;
    const X = (i) => L + (i / (points.length - 1)) * w;

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cAcc = v('--accent') || '#0f766e';

    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    const lines = Math.round(sc.max / sc.step);
    for (let k = 0; k <= lines; k++) {
      const val = sc.step * k, y = Y(val);
      ctx.strokeStyle = cLine; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(String(val), L - 5, y);
    }

    ctx.beginPath();
    points.forEach((p, i) => { i ? ctx.lineTo(X(i), Y(p.avg)) : ctx.moveTo(X(i), Y(p.avg)); });
    ctx.strokeStyle = cAcc; ctx.lineWidth = 2; ctx.lineJoin = 'round';
    ctx.stroke();

    const last = points[points.length - 1];
    ctx.beginPath(); ctx.arc(X(points.length - 1), Y(last.avg), 3, 0, Math.PI * 2);
    ctx.fillStyle = cAcc; ctx.fill();

    ctx.fillStyle = cTxt; ctx.font = '9px -apple-system,system-ui,sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText(points[0].date.slice(5), L, T + h + 4);
    ctx.textAlign = 'right';
    ctx.fillText(points[points.length - 1].date.slice(5), W - R, T + h + 4);
  }


  /* ---------- 笔数柱 + 中位数线（双轴）---------- */
  function dual(cv, rows) {
    const { ctx, W, H } = setup(cv);
    if (!rows.length) return;
    const L = 32, R = 34, T = 14, B = 22;
    const w = W - L - R, h = H - T - B;
    const n = rows.length, slot = w / n;
    const maxC = Math.max(...rows.map((r) => r.count), 1);
    const maxM = Math.max(...rows.map((r) => r.med), 1);
    const Yc = (v) => T + h - (v / maxC) * h;
    const Ym = (v) => T + h - (v / (maxM * 1.15)) * h;

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cAcc = v('--accent') || '#0f766e';
    const cAmb = v('--amber') || '#a16207';

    ctx.font = '9px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    for (let k = 0; k <= 3; k++) {
      const val = (maxC / 3) * k, y = Yc(val);
      ctx.strokeStyle = cLine; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(String(Math.round(val)), L - 4, y);
      ctx.textAlign = 'left';
      ctx.fillText(String(Math.round((maxM * 1.15 / 3) * k)), W - R + 4, y);
    }

    const bw = Math.max(6, Math.min(slot * 0.5, 24));
    rows.forEach((r, i) => {
      const cx = L + slot * i + slot / 2;
      const y = Yc(r.count);
      ctx.fillStyle = cAcc; ctx.globalAlpha = .28;
      ctx.beginPath(); ctx.roundRect(cx - bw / 2, y, bw, T + h - y, [3, 3, 0, 0]); ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = cTxt; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.font = '9px -apple-system,system-ui,sans-serif';
      ctx.fillText(r.label, cx, T + h + 5);
    });

    ctx.beginPath();
    rows.forEach((r, i) => { const x = L + slot * i + slot / 2, y = Ym(r.med); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.strokeStyle = cAmb; ctx.lineWidth = 2; ctx.lineJoin = 'round';
    ctx.stroke();
    rows.forEach((r, i) => {
      ctx.beginPath(); ctx.arc(L + slot * i + slot / 2, Ym(r.med), 2.6, 0, Math.PI * 2);
      ctx.fillStyle = cAmb; ctx.fill();
    });
  }

  /* ---------- 大额依赖度（百分比柱）---------- */
  function barPct(cv, rows) {
    const { ctx, W, H } = setup(cv);
    if (!rows.length) return;
    const L = 28, R = 8, T = 18, B = 22;
    const w = W - L - R, h = H - T - B;
    const Y = (p) => T + h - (p / 100) * h;
    const n = rows.length, slot = w / n;
    const bw = Math.max(8, Math.min(slot * 0.5, 26));

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cAcc = v('--accent') || '#0f766e';
    const cRed = v('--red') || '#dc2626';

    ctx.font = '9px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    [0, 50, 100].forEach((p) => {
      const y = Y(p);
      ctx.strokeStyle = p === 50 ? cTxt : cLine;
      ctx.lineWidth = 1;
      if (p === 50) ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(p + '%', L - 4, y);
    });

    rows.forEach((r, i) => {
      const cx = L + slot * i + slot / 2;
      const y = Y(r.pct);
      ctx.fillStyle = r.pct >= 50 ? cRed : cAcc;
      ctx.globalAlpha = .8;
      ctx.beginPath(); ctx.roundRect(cx - bw / 2, y, bw, T + h - y, [3, 3, 0, 0]); ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = cTxt; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText(Math.round(r.pct) + '%', cx, y - 3);
      ctx.textBaseline = 'top';
      ctx.fillText(r.label, cx, T + h + 5);
    });
  }

  /* ---------- 周几 × 月份 热力 ---------- */
  function wmonth(cv, data) {
    const { ctx, W, H } = setup(cv);
    if (!data.ms.length) return;
    const L = 22, T = 14, R = 6, B = 4;
    const cols = data.ms.length, rows = 7;
    const cw = (W - L - R) / cols;
    const chh = Math.min((H - T - B) / rows, 24);
    let maxV = 1;
    for (const k in data.cells) maxV = Math.max(maxV, data.cells[k]);

    const cTxt = v('--txt3') || '#98a1ae';
    ctx.font = '9.5px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    data.ms.forEach((m, i) => ctx.fillText(m.label, L + cw * i + cw / 2, T - 3));

    const WK = ['一', '二', '三', '四', '五', '六', '日'];
    for (let w = 0; w < 7; w++) {
      const y = T + chh * w;
      ctx.fillStyle = cTxt; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(WK[w], L - 4, y + chh / 2);
      data.ms.forEach((m, i) => {
        const v0 = data.cells[`${m.ym}|${w}`] || 0;
        const t = v0 / maxV;
        ctx.fillStyle = v0 > 0 ? `rgba(13,148,136,${(0.10 + t * 0.78).toFixed(2)})` : (v('--line2') || '#eef0f3');
        ctx.globalAlpha = v0 > 0 ? 1 : .35;
        ctx.beginPath();
        ctx.roundRect(L + cw * i + 1.5, y + 1, cw - 3, chh - 2, 3);
        ctx.fill();
        ctx.globalAlpha = 1;
      });
    }
  }


  /* ---------- 财务状态：净资产 / 现金 / 负债 ---------- */
  function finState(cv, pts) {
    const { ctx, W, H } = setup(cv);
    if (pts.length < 2) return;
    const L = 46, R = 8, T = 10, B = 20;
    const w = W - L - R, h = H - T - B;
    let hi = 0, lo = 0;
    for (const p of pts) {
      hi = Math.max(hi, p.net, p.cash, p.owe, p.owed);
      lo = Math.min(lo, p.net, p.cash);
    }
    const rg = niceRange(lo, hi, 4);
    const span = (rg.hi - rg.lo) || 1;
    const Y = (v) => T + h - ((v - rg.lo) / span) * h;
    const n = pts.length;
    const X = (i) => L + (i / (n - 1)) * w;

    const cLine = v('--line2') || '#eef0f3';
    const cTxt = v('--txt3') || '#98a1ae';
    const cAcc = v('--accent') || '#0f766e';
    const cBlue = '#2563eb';
    const cRed = v('--red') || '#dc2626';
    const cGray = '#94a3b8';

    ctx.font = '10px -apple-system,system-ui,sans-serif';
    ctx.fillStyle = cTxt;
    for (let val = rg.lo; val <= rg.hi + 0.001; val += rg.step) {
      const y = Y(val);
      ctx.strokeStyle = val === 0 ? cTxt : cLine; ctx.lineWidth = 1;
      if (val === 0) ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(L, y + .5); ctx.lineTo(W - R, y + .5); ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      const a = Math.abs(val);
      ctx.fillText((val < 0 ? '−' : '') + (a >= 10000 ? (a / 10000).toFixed(1) + '万' : Math.round(a)), L - 7, y);
    }

    const line = (key, color, width, dash, alpha) => {
      ctx.beginPath();
      pts.forEach((p, i) => { i ? ctx.lineTo(X(i), Y(p[key])) : ctx.moveTo(X(i), Y(p[key])); });
      ctx.strokeStyle = color; ctx.lineWidth = width;
      ctx.setLineDash(dash); ctx.globalAlpha = alpha;
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    };
    // 三条线用「颜色 + 线型 + 粗细」三重区分，单靠颜色在手机上分不清
    line('cash', cBlue, 1.6, [6, 4], .9);
    if (pts.some((p) => p.owe > 0)) line('owe', cRed, 1.6, [2, 3], .9);
    if (pts.some((p) => p.owed > 0)) line('owed', cGray, 1.4, [1, 3], .9);
    line('net', cAcc, 2.4, [], 1);

    const last = pts[n - 1];
    [[last.net, cAcc]].forEach(([val, color]) => {
      ctx.beginPath(); ctx.arc(X(n - 1), Y(val), 3.2, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
    });
  }

  function redrawAll() {
    if (S.view === 'charts') UI.renderCharts();
  }

  let rt = 0;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(redrawAll, 160);
  });

  
  /* ============================================================
     K 线点评 —— 一本正经地用股评腔解读你的现金流

     完全本地生成：按当月的走势特征选一个「形态」，再从对应的话术池
     里挑一句。用月份 + 特征做种子，同一个月每次刷新都是同一句话，
     不会看一次变一次。
     ============================================================ */

  // 走势形态 → 话术池
  // ===== 形态登记表 =====
  // tag  技术分析里的名字
  // desc 用实际数字说清这个形态长什么样
  // say  人话（少量是原作台词，多数是自己的话）
  const KL_SHAPES = {
    upFewWins: {
      tag: '缩量收红',
      desc: (d) => `${d.up} 涨 ${d.down} 跌，靠少数几根长阳把净值拉到 ${d.netStr}`,
      say: [
        '赢了就是赢了。今天我请客！',
        '别看跌的天数多，关键那几根是大的呀。',
        '亏的时候我在骂，赚的时候我在笑。这个月我骂了很多次，笑了一次。',
        '结果是我赢的。过程不重要，结果才重要。对吧？',
        '最后一天我不敢看。划开之后……我笑了。',
        '这才叫会算。我一直说我会算。',
        '红的那几天，是我这个月唯一的体面。',
      ],
    },
    longShadow: {
      tag: '长下影插针',
      desc: (d) => `一根长阴插到 ${d.troughStr}，收盘又拉回 ${d.netStr}`,
      say: [
        '在浴缸里沉下去了……沉下去了！救命！！',
        '追加保证金！追加保证金！！——不对，我记的是账。',
        '差一点点就完了……差一点点。但是它回来了。',
        '那一瞬间我手都在抖。然后它就回来了，好像什么都没发生。',
        '这根线长得离谱。我怀疑是不是画错了。看了三遍，没画错。',
        '别人看到的是长下影，我看到的是我那天脸上的表情。',
        '我不该那么慌的。我每次都这样。但真的很难不慌。',
      ],
    },
    fadeFromTop: {
      tag: '冲高回落',
      desc: (d) => `月初冲到 ${d.peakStr}，月底回到 ${d.netStr}，走了个倒 V`,
      say: [
        '最高那天，我说了「今天我请客」。现在……我请不起了。',
        '从顶上掉下来的时候我还在想「这只是回调」。回调了二十天。',
        '我算过，如果在最高的那天就停手，现在是赚的。但我没有。',
        '那个高点。那个高点啊。那个高点。',
        '涨的时候我嫌它涨得慢。跌的时候才知道那是好日子。',
        '开头那几天我以为这个月稳了。稳了。哈。',
        '那个高点现在看起来像另一个人的事。',
      ],
    },
    bleed: {
      tag: '无量阴跌',
      desc: (d) => `${d.down} 天下跌，每天跌一点，月底累计 ${d.netStr}`,
      say: [
        '止损不足。每次都是止损不足。',
        '跌得这么慢反而更难受。还不如一次跌完，至少痛快。',
        '这种跌法最磨人，它不给你一个「完蛋了」的时刻。',
        '如果一次跌完，我会难过一天。这样跌，我难过了整个月。',
        '我已经不敢看总数了，只看今天。今天的数还行。',
        '每天都在沉一点点。像浴缸里的水，慢慢漫上来。',
        '心理已经碎成冰沙了。',
      ],
    },
    flat: {
      tag: '窄幅横盘',
      desc: (d) => `全月振幅只有 ${d.ampStr}，收盘几乎原地，${d.netStr}`,
      say: [
        '这……谁来收拾？',
        '一个月下来什么都没变，这才是最恐怖的。',
        '我宁愿它跌，至少跌了我可以难过。',
        '平平的一条线，看着让人发慌。太平了，不真实。',
        '什么都没变，除了余额。余额变了。',
        '小事不要在意。小事不要在意。小事……',
        '连崩溃都不够格。这才最难受。',
      ],
    },
    tailLift: {
      tag: '尾盘拉升',
      desc: (d) => `前面一路阴跌到 ${d.troughStr}，最后几天强行拉回 ${d.netStr}`,
      say: [
        '全都是我的！这些钱全都是我的！',
        '还有救！水退了！我还没沉下去！',
        '我本来都准备认输了。真的准备了。然后它涨了。',
        '赶在月底之前拉回来，说明什么？说明还有机会。还有机会！',
        '最后那几根红柱，是我这个月唯一的快乐。',
        '收尾收得漂亮。过程难看没关系，收尾漂亮就行。',
        '本来这个月我已经认了。结果它非要给我一点希望。',
      ],
    },
  };

  // 收尾
  const KL_TAILS = [
    '……下次一定',
    '老实赚钱，果然很枯燥吧',
    '这不算亏，这叫学费',
    '水总会退的',
    '钱嘛，总会有的',
    '反正也不是第一次了',
    '我还有手，还能赚',
    '下个月开始存钱。这次是真的',
  ];

  function klHash(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
    return Math.abs(h);
  }

  /**
   * 给一个月的 K 线写一句点评。candles 来自 candlesOf()
   * key 传 ym，保证同月同句。
   */
  /** 千分位 + 正负号（钱的样子） */
  function klMoney(v) {
    const n = Math.round(Number(v) || 0);
    const sign = n > 0 ? '+' : (n < 0 ? '−' : '');
    return sign + Math.abs(n).toLocaleString('en-US');
  }

  /**
   * 给一个月的 K 线写一句点评。
   * 返回 { tag, desc, line }：
   *   tag  技术分析里的形态名
   *   desc 用实际数字说清这个形态长什么样
   *   line 一句人话（部分直接还原原作台词）
   * 同一天内稳定，跨天换说法。
   */
  function klTalk(candles, key) {
    const rows = (candles || []).filter((c) => c && c.n > 0);
    if (rows.length < 3) return null;

    const up = rows.filter((c) => c.c > c.o + 0.005).length;
    const down = rows.filter((c) => c.c < c.o - 0.005).length;
    const net = rows[rows.length - 1].c;
    const peak = Math.max.apply(null, rows.map((c) => c.h));
    const trough = Math.min.apply(null, rows.map((c) => c.l));
    const amp = peak - trough;

    let worstShadow = 0;
    for (const c of rows) {
      const shadow = Math.min(c.o, c.c) - c.l;
      if (shadow > worstShadow) worstShadow = shadow;
    }
    const avgAbs = rows.reduce((a, c) => a + Math.abs(c.c - c.o), 0) / rows.length || 1;
    const hasLongShadow = worstShadow > avgAbs * 2.2 && trough < 0;

    const peakIdx = rows.findIndex((c) => c.h === peak);
    // 冲高回落要真的冲过一段：峰值够高（200+）且明显掉回来。只冲到 40 块的不算。
    const faded = peak > 200 && peakIdx >= 0 && peakIdx < rows.length * 0.4 && net < peak * 0.4;
    const tailUp = rows.length >= 2
      && rows[rows.length - 1].c > rows[rows.length - 2].c
      && rows[rows.length - 1].c < 0;

    // 优先级：长下影 > 冲高回落 > 尾盘拉升 > 涨少跌多 > 横盘 > 阴跌
    let pool;
    if (hasLongShadow) pool = 'longShadow';
    else if (faded) pool = 'fadeFromTop';
    else if (tailUp) pool = 'tailLift';
    else if (net > 0 && up < down) pool = 'upFewWins';
    // 横盘 = 一个月下来没怎么变，不是每天波动小
    else if (Math.abs(net) < 300 && amp < Math.max(600, Math.abs(net) * 1.2)) pool = 'flat';
    else pool = 'bleed';

    const shape = KL_SHAPES[pool] || KL_SHAPES.flat;
    const num = {
      up, down,
      netStr: klMoney(net),
      peakStr: klMoney(peak),
      troughStr: klMoney(trough),
      ampStr: klMoney(amp),
    };

    const today = (typeof todayISO === 'function') ? todayISO() : '2026-01-01';
    const dayNum = Number(today.slice(8, 10)) || 0;
    const seed = klHash(String(key || '') + pool + up + '/' + down
      + '/' + Math.round(net) + '/' + Math.round(peak) + '/' + Math.round(trough));

    const pick = shape.say[(seed + dayNum) % shape.say.length];
    const tail = KL_TAILS[(seed + dayNum * 3) % KL_TAILS.length];
    const j = (t) => (/[。！？…～」』]$/.test(t) ? t : t + '。');

    return { tag: shape.tag, desc: shape.desc(num), line: j(pick) + j(tail) };
  }

return { cash, daily, monthly, heat, stack, cum, hist, yearHeat, weekday, multiLine, compare2, stack2, kline, klTalk, scatter, matrix, ma, dual, barPct, wmonth, finState, redrawAll, PAL, FLOW_PAL, FLOW_DASH };
})();
