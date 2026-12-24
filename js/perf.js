/*
 * gfinanzas — rentabilidad real de la cartera
 * Funciones puras: reconstruyen el valor diario de la cartera con precios
 * históricos y calculan
 *   - TWR (rentabilidad ponderada por tiempo): cómo lo han hecho tus valores,
 *     sin que importe cuándo metiste o sacaste dinero. Es la que se compara con
 *     un índice.
 *   - TIR / XIRR (rentabilidad ponderada por dinero): lo que ha rendido tu
 *     dinero, anualizado, teniendo en cuenta cuándo entró cada euro.
 *   - Una cartera «sombra» que mete y saca el mismo dinero, los mismos días,
 *     en un índice de referencia.
 */
(function (root) {
  'use strict';

  const DAY = 86400000;
  const num = (v) => {
    const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
  };
  const norm = (t) => String(t || '').trim().toUpperCase();
  const yearsBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / (365.25 * DAY);

  /** Serie [[fecha, valor]] ordenada → función de consulta con «último valor conocido». */
  function stepLookup(rows) {
    const r = (rows || []).filter((x) => x && Number.isFinite(x[1])).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const dates = r.map((x) => x[0]);
    return (d) => {
      let lo = 0;
      let hi = dates.length - 1;
      let ans = -1;
      while (lo <= hi) {
        const m = (lo + hi) >> 1;
        if (dates[m] <= d) {
          ans = m;
          lo = m + 1;
        } else hi = m - 1;
      }
      return ans >= 0 ? r[ans][1] : null;
    };
  }

  /** TIR anualizada de flujos [{date, amount}] (negativo = sale de tu bolsillo). */
  function xirr(flows) {
    const f = flows.filter((x) => Math.abs(x.amount) > 1e-9).sort((a, b) => (a.date < b.date ? -1 : 1));
    if (f.length < 2 || !f.some((x) => x.amount < 0) || !f.some((x) => x.amount > 0)) return null;
    const t0 = f[0].date;
    const ts = f.map((x) => yearsBetween(t0, x.date));
    if (ts[ts.length - 1] < 1 / 365) return null;
    const npv = (r) => f.reduce((s, x, i) => s + x.amount / Math.pow(1 + r, ts[i]), 0);
    // Bisección robusta entre −99 % y +10.000 %
    let lo = -0.9999;
    let hi = 100;
    let flo = npv(lo);
    let fhi = npv(hi);
    if (!Number.isFinite(flo) || !Number.isFinite(fhi) || flo * fhi > 0) return null;
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2;
      const fm = npv(mid);
      if (Math.abs(fm) < 1e-7) return mid;
      if (fm * flo < 0) {
        hi = mid;
        fhi = fm;
      } else {
        lo = mid;
        flo = fm;
      }
    }
    return (lo + hi) / 2;
  }

  /**
   * @param {object} p
   *   ops:      operaciones de la app
   *   base:     moneda principal ('EUR')
   *   prices:   { 'TICKER': [[fecha, cierre]] } en la moneda de la operación
   *   fx:       { 'USD': [[fecha, tasa]] }  (1 base = tasa unidades de esa moneda)
   *   fxNow:    { 'USD': 1.08 }               tasas actuales de la app (respaldo)
   *   bench:    { bars: [[fecha, cierre]], ccy: 'USD' }
   *   current:  { 'TICKER': precio } precios de hoy (opcional)
   *   today:    'YYYY-MM-DD'
   */
  function build(p) {
    const base = p.base || 'EUR';
    const ops = (p.ops || [])
      .filter((o) => ['compra', 'venta', 'dividendo'].includes(o.type) && norm(o.ticker))
      .map((o, i) => ({ ...o, _i: i }))
      .sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : (a.type === 'compra' ? 0 : 1) - (b.type === 'compra' ? 0 : 1) || a._i - b._i));
    if (!ops.length) return null;
    const today = p.today;
    const first = ops[0].date;

    const fxL = {};
    const fxRate = (ccy, d) => {
      if (!ccy || ccy === base) return 1;
      if (!fxL[ccy]) fxL[ccy] = stepLookup((p.fx || {})[ccy]);
      const v = fxL[ccy](d);
      if (v > 0) return v;
      const n = num((p.fxNow || {})[ccy]);
      return n > 0 ? n : 1;
    };
    const pxL = {};
    for (const [t, rows] of Object.entries(p.prices || {})) pxL[t] = stepLookup(rows);
    const benchL = p.bench && p.bench.bars && p.bench.bars.length ? stepLookup(p.bench.bars) : null;
    const benchCcy = (p.bench && p.bench.ccy) || 'USD';

    // Calendario: días del índice (o de cualquier serie) desde la primera operación, más días de operaciones y hoy
    const cal = new Set(ops.map((o) => o.date));
    const addDates = (rows) => (rows || []).forEach((r) => r[0] >= first && r[0] <= today && cal.add(r[0]));
    if (p.bench && p.bench.bars && p.bench.bars.length) addDates(p.bench.bars);
    else Object.values(p.prices || {}).forEach(addDates);
    cal.add(today);
    const dates = [...cal].filter((d) => d >= first && d <= today).sort();

    const hold = {}; // ticker -> {qty, cost, ccy}
    const missing = new Set();
    let oi = 0;
    let prevV = 0;
    let benchShares = 0;
    let prevB = 0;
    let invested = 0;
    let clamped = false;
    const out = { dates: [], value: [], bench: [], invested: [], r: [], br: [], flows: [] };

    for (const d of dates) {
      let F = 0;
      while (oi < ops.length && ops[oi].date === d) {
        const o = ops[oi++];
        const t = norm(o.ticker);
        const ccy = o.currency || base;
        const q = num(o.quantity);
        const pr = num(o.price);
        const c = num(o.commission);
        const fx = fxRate(ccy, d);
        const h = (hold[t] = hold[t] || { qty: 0, cost: 0, ccy });
        h.ccy = ccy;
        if (o.type === 'compra' && q > 0) {
          h.qty += q;
          h.cost += q * pr + c;
          F += (q * pr + c) / fx;
        } else if (o.type === 'venta' && q > 0) {
          const sold = Math.min(q, h.qty);
          if (h.qty > 0) h.cost -= h.cost * (sold / h.qty);
          h.qty -= sold;
          if (h.qty < 1e-9) {
            h.qty = 0;
            h.cost = 0;
          }
          F -= (sold * pr - c) / fx;
        } else if (o.type === 'dividendo') {
          F -= (pr - c) / fx; // el dividendo sale de la cartera hacia ti
        }
      }
      // Valor de la cartera al cierre del día
      let V = 0;
      for (const [t, h] of Object.entries(hold)) {
        if (h.qty <= 0) continue;
        let px = d === today && p.current && p.current[t] > 0 ? p.current[t] : pxL[t] ? pxL[t](d) : null;
        if (!(px > 0)) {
          missing.add(t);
          px = h.cost / h.qty; // sin histórico: a precio de coste
        }
        V += (h.qty * px) / fxRate(h.ccy, d);
      }
      // Rentabilidad del día (Dietz con los flujos al inicio del día)
      const den = prevV + F;
      const r = den > 1e-6 ? (V - prevV - F) / den : 0;

      // Cartera sombra en el índice
      let B = 0;
      let br = 0;
      if (benchL) {
        const bp = benchL(d);
        if (bp > 0) {
          const unit = bp / fxRate(benchCcy, d);
          let Fb = F;
          if (F < 0 && -F / unit > benchShares + 1e-12) {
            Fb = -benchShares * unit;
            clamped = true;
          }
          benchShares += Fb / unit;
          B = benchShares * unit;
          const denB = prevB + Fb;
          br = denB > 1e-6 ? (B - prevB - Fb) / denB : 0;
        }
      }
      invested += F;
      out.dates.push(d);
      out.value.push(V);
      out.bench.push(B);
      out.invested.push(invested);
      out.r.push(r);
      out.br.push(br);
      out.flows.push(F);
      prevV = V;
      prevB = B;
    }
    out.missing = [...missing];
    out.clamped = clamped;
    out.hasBench = !!benchL;
    out.first = first;
    return out;
  }

  /** Métricas de un tramo de la serie, desde el índice `s` (incluido como punto de partida). */
  function metrics(sr, s = 0) {
    const n = sr.dates.length;
    if (!n) return null;
    s = Math.max(0, Math.min(s, n - 1));
    const start = sr.dates[s];
    const end = sr.dates[n - 1];
    let twr = 1;
    let btwr = 1;
    const idx = [0];
    const bidx = [0];
    let peak = 1;
    let mdd = 0;
    let mddAt = null;
    for (let i = s + 1; i < n; i++) {
      twr *= 1 + sr.r[i];
      btwr *= 1 + sr.br[i];
      idx.push(twr - 1);
      bidx.push(btwr - 1);
      if (twr > peak) peak = twr;
      const dd = twr / peak - 1;
      if (dd < mdd) {
        mdd = dd;
        mddAt = sr.dates[i];
      }
    }
    // Flujos del tramo: partimos del valor al inicio como si lo metieras ese día
    const mk = (vals) => {
      const fl = [];
      if (s > 0 && vals[s] > 0) fl.push({ date: start, amount: -vals[s] });
      for (let i = s === 0 ? 0 : s + 1; i < n; i++) if (sr.flows[i]) fl.push({ date: sr.dates[i], amount: -sr.flows[i] });
      fl.push({ date: end, amount: vals[n - 1] });
      return fl;
    };
    const yrs = yearsBetween(start, end);
    const ann = (x) => (yrs >= 1 ? Math.pow(1 + x, 1 / yrs) - 1 : null);
    const flowsIn = sr.flows.slice(s === 0 ? 0 : s + 1).reduce((a, b) => a + b, 0);
    const startV = s > 0 ? sr.value[s] : 0;
    const startB = s > 0 ? sr.bench[s] : 0;
    return {
      start,
      end,
      years: yrs,
      twr: twr - 1,
      twrAnn: ann(twr - 1),
      benchTwr: btwr - 1,
      benchTwrAnn: ann(btwr - 1),
      irr: xirr(mk(sr.value)),
      benchIrr: sr.hasBench ? xirr(mk(sr.bench)) : null,
      gain: sr.value[n - 1] - startV - flowsIn,
      benchGain: sr.bench[n - 1] - startB - flowsIn,
      value: sr.value[n - 1],
      benchValue: sr.bench[n - 1],
      netIn: flowsIn,
      maxDrawdown: mdd,
      maxDrawdownAt: mddAt,
      idx,
      bidx,
    };
  }

  /** Rentabilidad (TWR) por mes y por año: { 'YYYY': { months: {1..12}, year } } */
  function monthly(sr, key = 'r') {
    const out = {};
    const acc = {};
    for (let i = 1; i < sr.dates.length; i++) {
      const [y, m] = sr.dates[i].split('-');
      const k = y + '-' + m;
      acc[k] = (acc[k] ?? 1) * (1 + sr[key][i]);
    }
    for (const [k, v] of Object.entries(acc)) {
      const [y, m] = k.split('-');
      out[y] = out[y] || { months: {}, year: 1 };
      out[y].months[+m] = v - 1;
      out[y].year *= v;
    }
    for (const y of Object.keys(out)) out[y].year -= 1;
    return out;
  }

  const api = { build, metrics, monthly, xirr, stepLookup };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GPerf = api;
})(typeof window !== 'undefined' ? window : globalThis);
