/* ============================================================
   anim.js — K 线逐笔播放

   按「日期 → 录入时间」的顺序，一笔一笔把当月的 K 线画出来。
   同一个播放器可以同时驱动多块画布（炒股模式下 K 线和资产状况一起走）。

   节奏由 S.animMs 控制（每笔多少毫秒），播完按 S.animLoop 决定要不要从头再来。
   ============================================================ */

const KLAnim = (() => {
  let job = null;
  let stopter = false;      // 主动停止时不让循环再启动

  function stop() {
    stopter = true;
    if (job && job.raf) cancelAnimationFrame(job.raf);
    job = null;
  }

  function running() { return !!job; }

  /** 当前设置下，这个月播一轮大约多久（毫秒） */
  function estimate() {
    const recs = monthRecordsOrdered(S.month);
    const per = Math.max(30, Number(S.animMs) || 120);
    return { n: recs.length, per, ms: recs.length * per };
  }

  /**
   * targets: [{ canvas, kind: 'kline' | 'cash' }]
   * onTick(k, total, candles)  每帧回调，用来更新数字
   * onRound(round)             每播完一轮回调（循环时用来闪一下）
   */
  function play(targets, onTick, onRound) {
    stop();
    stopter = false;
    const ym = S.month;
    const recs = monthRecordsOrdered(ym);
    if (!recs.length) return { ok: false, msg: '这个月还没有记录' };

    const N = recs.length;
    const per = Math.max(30, Number(S.animMs) || 120);
    const cashAll = (typeof finSeries === 'function') ? finSeries() : [];

    const drawAt = (k) => {
      const candles = candlesOf(recs.slice(0, k), ym);
      let lastDay = 0;
      for (const c of candles) if (c.n > 0) lastDay = c.d;

      for (const t of targets) {
        if (!t.canvas) continue;
        if (t.kind === 'kline') {
          CH.kline(t.canvas, candles);
        } else if (t.kind === 'cash' && cashAll.length) {
          const cut = cashAll.filter((p) =>
            p.date.slice(0, 7) === ym && Number(p.date.slice(8, 10)) <= lastDay);
          CH.finState(t.canvas, cut.length >= 2 ? cut : cashAll.filter((p) => p.date.slice(0, 7) === ym).slice(0, 2));
        }
      }
      if (onTick) onTick(k, N, candles);
    };

    let round = 0;

    const runRound = () => {
      if (stopter) return;
      const t0 = performance.now();
      let lastK = -1;
      const step = (now) => {
        if (stopter) return;
        const k = Math.min(N, Math.floor((now - t0) / per) + 1);
        if (k !== lastK) { lastK = k; drawAt(k); }
        if (k < N) {
          job.raf = requestAnimationFrame(step);
        } else {
          round += 1;
          if (onRound) onRound(round);
          // 留一小口气再从头开始，不然接得太生硬
          if (S.animLoop) {
            setTimeout(() => { if (!stopter) runRound(); }, 700);
          } else {
            job = null;
            if (onRound) onRound(round, true);
          }
        }
      };
      job = { raf: requestAnimationFrame(step) };
    };

    runRound();
    return { ok: true, total: N, per, ms: Math.round(per * N) };
  }

  return { play, stop, running, estimate };
})();
