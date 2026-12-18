/*
 * gfinanzas — motor de niveles y análisis técnico
 * Funciones puras (sin DOM ni red): reciben velas y cotización y devuelven
 * soportes, resistencias, pivotes, medias, indicadores y un análisis escrito.
 *
 * Todo es descriptivo: dice dónde están las zonas y qué hace el precio
 * respecto a ellas, nunca qué comprar o vender.
 */
(function (root) {
  'use strict';

  // ---------- Utilidades numéricas ----------
  const last = (a) => a[a.length - 1];
  const finite = (v) => typeof v === 'number' && Number.isFinite(v);

  function sma(values, n) {
    const out = new Array(values.length).fill(null);
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= n) sum -= values[i - n];
      if (i >= n - 1) out[i] = sum / n;
    }
    return out;
  }

  function ema(values, n) {
    const out = new Array(values.length).fill(null);
    if (values.length < n) return out;
    const k = 2 / (n + 1);
    let prev = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
    out[n - 1] = prev;
    for (let i = n; i < values.length; i++) {
      prev = values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }

  /** RSI de Wilder. */
  function rsi(closes, n = 14) {
    const out = new Array(closes.length).fill(null);
    if (closes.length <= n) return out;
    let gain = 0;
    let loss = 0;
    for (let i = 1; i <= n; i++) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) gain += d;
      else loss -= d;
    }
    gain /= n;
    loss /= n;
    out[n] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    for (let i = n + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      gain = (gain * (n - 1) + Math.max(d, 0)) / n;
      loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
      out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    }
    return out;
  }

  /** ATR de Wilder. */
  function atr(bars, n = 14) {
    const out = new Array(bars.length).fill(null);
    if (bars.length <= n) return out;
    const tr = bars.map((b, i) =>
      i === 0 ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c))
    );
    let a = tr.slice(1, n + 1).reduce((x, y) => x + y, 0) / n;
    out[n] = a;
    for (let i = n + 1; i < bars.length; i++) {
      a = (a * (n - 1) + tr[i]) / n;
      out[i] = a;
    }
    return out;
  }

  function macd(closes, fast = 12, slow = 26, sig = 9) {
    const ef = ema(closes, fast);
    const es = ema(closes, slow);
    const line = closes.map((_, i) => (ef[i] != null && es[i] != null ? ef[i] - es[i] : null));
    const startIdx = line.findIndex((v) => v != null);
    const signal = new Array(closes.length).fill(null);
    if (startIdx >= 0) {
      const s = ema(line.slice(startIdx), sig);
      s.forEach((v, i) => (signal[startIdx + i] = v));
    }
    const hist = line.map((v, i) => (v != null && signal[i] != null ? v - signal[i] : null));
    return { line, signal, hist };
  }

  function stdev(values) {
    const m = values.reduce((a, b) => a + b, 0) / values.length;
    return Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length);
  }

  function bollinger(closes, n = 20, k = 2) {
    const mid = sma(closes, n);
    const up = [];
    const lo = [];
    for (let i = 0; i < closes.length; i++) {
      if (mid[i] == null) {
        up.push(null);
        lo.push(null);
        continue;
      }
      const sd = stdev(closes.slice(i - n + 1, i + 1));
      up.push(mid[i] + k * sd);
      lo.push(mid[i] - k * sd);
    }
    return { mid, up, lo };
  }

  /** Máximos y mínimos locales (fractales) con `k` velas a cada lado. */
  function swings(bars, k) {
    const highs = [];
    const lows = [];
    for (let i = k; i < bars.length - k; i++) {
      let isH = true;
      let isL = true;
      for (let j = i - k; j <= i + k; j++) {
        if (j === i) continue;
        if (bars[j].h > bars[i].h) isH = false;
        if (bars[j].l < bars[i].l) isL = false;
        if (!isH && !isL) break;
      }
      if (isH) highs.push({ i, price: bars[i].h, t: bars[i].t, v: bars[i].v || 0 });
      if (isL) lows.push({ i, price: bars[i].l, t: bars[i].t, v: bars[i].v || 0 });
    }
    return { highs, lows };
  }

  /** Agrupa precios cercanos (a menos de `tol`) en zonas. */
  function cluster(points, tol) {
    const sorted = points.slice().sort((a, b) => a.price - b.price);
    const groups = [];
    for (const p of sorted) {
      const g = last(groups);
      if (g && p.price - g.mean <= tol) {
        g.pts.push(p);
        g.mean = g.pts.reduce((a, x) => a + x.price, 0) / g.pts.length;
      } else groups.push({ pts: [p], mean: p.price });
    }
    return groups.map((g) => {
      const lastPt = g.pts.reduce((a, x) => (x.i > a.i ? x : a), g.pts[0]);
      return {
        price: g.mean,
        lo: Math.min(...g.pts.map((x) => x.price)),
        hi: Math.max(...g.pts.map((x) => x.price)),
        touches: g.pts.length,
        lastIdx: lastPt.i,
        lastT: lastPt.t,
        highs: g.pts.filter((x) => x.side === 'h').length,
        lows: g.pts.filter((x) => x.side === 'l').length,
      };
    });
  }

  /** Paso de los «números redondos» según el precio. */
  function roundStep(p) {
    if (p < 2) return 0.1;
    if (p < 10) return 0.5;
    if (p < 25) return 1;
    if (p < 100) return 5;
    if (p < 250) return 10;
    if (p < 1000) return 25;
    if (p < 2500) return 100;
    return 250;
  }

  // ---------- Análisis completo ----------
  /**
   * @param {object} input
   *   daily:    [{t:'YYYY-MM-DD', o,h,l,c,v}] ascendente
   *   intraday: [{t:number, d:'YYYY-MM-DD', o,h,l,c,v}] ascendente (opcional)
   *   quote:    {price, open, high, low, prevClose, volume, avgVolume, w52h, w52l, isOpen, date}
   *   position: {qty, avg, stop} (opcional)
   *   sessionFrac: fracción de la sesión transcurrida (0–1), para el volumen relativo
   */
  function analyze(input) {
    const q = input.quote || {};
    let daily = (input.daily || []).filter((b) => finite(b.c) && finite(b.h) && finite(b.l));
    if (daily.length < 30) throw new Error('Hay muy pocos datos diarios para analizar este valor.');
    const intraday = (input.intraday || []).filter((b) => finite(b.c));

    const price = finite(q.price) ? q.price : last(daily).c;
    // ¿La última vela diaria es la sesión de la cotización?
    const lastIsSession = q.date && last(daily).t === q.date;
    if (lastIsSession) {
      // Actualiza la vela en curso con el precio en directo
      const b = { ...last(daily) };
      b.c = price;
      if (finite(q.high)) b.h = Math.max(q.high, price);
      if (finite(q.low)) b.l = Math.min(q.low, price);
      daily = [...daily.slice(0, -1), b];
    }
    const completed = lastIsSession ? daily.slice(0, -1) : daily;
    const prevBar = last(completed);
    const prevClose = finite(q.prevClose) ? q.prevClose : prevBar.c;

    const closes = daily.map((b) => b.c);
    const n = closes.length - 1;

    // Indicadores
    const atrArr = atr(daily, 14);
    const atrV = atrArr[n] ?? atrArr.filter((x) => x != null).pop();
    const rsiArr = rsi(closes, 14);
    const m = macd(closes);
    const bb = bollinger(closes, 20, 2);
    const smaOf = (len) => {
      const a = sma(closes, len);
      return { value: a[n], prev: a[Math.max(0, n - 5)], series: a };
    };
    const S = { 20: smaOf(20), 50: smaOf(50), 100: smaOf(100), 200: smaOf(200) };
    const E = { 9: ema(closes, 9), 21: ema(closes, 21) };

    // Cruces de medias 50/200 en las últimas 60 sesiones
    let cross = null;
    for (let i = n; i > Math.max(0, n - 60); i--) {
      const a = S[50].series[i];
      const b = S[200].series[i];
      const a0 = S[50].series[i - 1];
      const b0 = S[200].series[i - 1];
      if ([a, b, a0, b0].every((x) => x != null) && Math.sign(a - b) !== Math.sign(a0 - b0)) {
        cross = { type: a > b ? 'golden' : 'death', ago: n - i };
        break;
      }
    }
    // Cruce MACD reciente
    let macdCross = null;
    for (let i = n; i > Math.max(0, n - 15); i--) {
      const h = m.hist[i];
      const h0 = m.hist[i - 1];
      if (h != null && h0 != null && Math.sign(h) !== Math.sign(h0)) {
        macdCross = { dir: h > 0 ? 'up' : 'down', ago: n - i };
        break;
      }
    }

    // Bollinger: posición y estrechamiento
    const widths = bb.up.map((u, i) => (u != null && bb.mid[i] ? (u - bb.lo[i]) / bb.mid[i] : null)).filter((x) => x != null);
    const wNow = last(widths);
    const recentW = widths.slice(-120);
    const widthRank = recentW.length ? recentW.filter((w) => w <= wNow).length / recentW.length : null;
    const pctB = bb.up[n] != null ? (price - bb.lo[n]) / (bb.up[n] - bb.lo[n]) : null;

    // Rentabilidades
    const perfAgo = (k) => (completed.length > k ? price / completed[completed.length - k].c - 1 : null);
    const perf = { d1: price / prevClose - 1, d5: perfAgo(5), d20: perfAgo(20), d60: perfAgo(60), d250: perfAgo(250) };
    const yearStart = completed.find((b) => b.t.slice(0, 4) === (q.date || last(daily).t).slice(0, 4));
    const ytdBase = yearStart ? completed[Math.max(0, completed.indexOf(yearStart) - 1)].c : null;
    perf.ytd = ytdBase ? price / ytdBase - 1 : null;

    // 52 semanas
    const yr = daily.slice(-252);
    const w52h = finite(q.w52h) ? Math.max(q.w52h, price) : Math.max(...yr.map((b) => b.h));
    const w52l = finite(q.w52l) ? Math.min(q.w52l, price) : Math.min(...yr.map((b) => b.l));

    // Sesión de hoy (velas intradía de la fecha de la cotización)
    const sessDate = q.date || (intraday.length ? last(intraday).d : null);
    const sess = intraday.filter((b) => b.d === sessDate);
    let vwap = null;
    if (sess.length) {
      let pv = 0;
      let vv = 0;
      for (const b of sess) {
        const tp = (b.h + b.l + b.c) / 3;
        pv += tp * (b.v || 0);
        vv += b.v || 0;
      }
      vwap = vv > 0 ? pv / vv : null;
    }
    const dayOpen = finite(q.open) ? q.open : sess[0] ? sess[0].o : null;
    const dayHigh = finite(q.high) ? Math.max(q.high, price) : sess.length ? Math.max(...sess.map((b) => b.h)) : null;
    const dayLow = finite(q.low) ? Math.min(q.low, price) : sess.length ? Math.min(...sess.map((b) => b.l)) : null;
    const gap = finite(dayOpen) ? dayOpen / prevClose - 1 : null;
    const dayPos = finite(dayHigh) && finite(dayLow) && dayHigh > dayLow ? (price - dayLow) / (dayHigh - dayLow) : null;
    const frac = Math.min(1, Math.max(0.04, input.sessionFrac ?? 1));
    const relVol = finite(q.volume) && finite(q.avgVolume) && q.avgVolume > 0 ? q.volume / (q.avgVolume * frac) : null;

    // ---------- Zonas de soporte y resistencia ----------
    const look = daily.slice(-260);
    const off = daily.length - look.length;
    const sw = swings(look, 3);
    const pts = [
      ...sw.highs.map((p) => ({ ...p, i: p.i + off, side: 'h' })),
      ...sw.lows.map((p) => ({ ...p, i: p.i + off, side: 'l' })),
    ];
    const tol = Math.max(atrV * 0.4, price * 0.004);
    const groups = cluster(pts, tol).map((g) => {
      const recency = g.lastIdx / n; // 0 (antiguo) – 1 (reciente)
      const score = g.touches + 2 * recency + (g.highs && g.lows ? 1 : 0); // bonus si fue techo y suelo
      return { ...g, score, src: 'daily' };
    });

    // Zonas intradía (últimas sesiones de 5 minutos)
    let iGroups = [];
    if (intraday.length > 40) {
      const isw = swings(intraday, 6);
      const ipts = [...isw.highs.map((p) => ({ ...p, side: 'h' })), ...isw.lows.map((p) => ({ ...p, side: 'l' }))];
      iGroups = cluster(ipts, Math.max(atrV * 0.12, price * 0.0015))
        .filter((g) => g.touches >= 2 || g.lastIdx > intraday.length - 160)
        .map((g) => ({ ...g, score: g.touches + 2 * (g.lastIdx / intraday.length), src: 'intraday' }));
    }

    const strength = (g) => {
      let s = g.touches >= 4 ? 3 : g.touches >= 2 ? 2 : 1;
      if (g.highs && g.lows && s < 3) s++;
      return s;
    };
    const minGap = atrV * 0.08;
    const pick = (list, side, count) =>
      list
        .filter((g) => (side === 'res' ? g.price > price + minGap : g.price < price - minGap))
        .sort((a, b) => (side === 'res' ? a.price - b.price : b.price - a.price))
        .reduce((acc, g) => {
          // Evita zonas pegadas: si hay una muy cerca ya elegida, quédate con la de más puntuación
          const near = acc.find((x) => Math.abs(x.price - g.price) < atrV * 0.35);
          if (near) {
            if (g.score > near.score) acc[acc.indexOf(near)] = g;
          } else if (acc.length < count) acc.push(g);
          return acc;
        }, [])
        .map((g) => ({
          price: g.price,
          lo: g.lo,
          hi: g.hi,
          kind: side,
          strength: strength(g),
          touches: g.touches,
          lastT: g.lastT,
          flip: !!(g.highs && g.lows),
          src: g.src,
        }));

    const res = pick(groups, 'res', 4);
    const sup = pick(groups, 'sup', 4);
    // Zonas intradía que no repiten una diaria
    const dup = (g) => [...res, ...sup].some((z) => Math.abs(z.price - g.price) < atrV * 0.25);
    const ires = pick(iGroups.filter((g) => !dup(g)), 'res', 2);
    const isup = pick(iGroups.filter((g) => !dup(g)), 'sup', 2);

    // ---------- Pivotes clásicos ----------
    // Con el mercado abierto (o antes de abrir) se calculan con la sesión anterior;
    // con el mercado cerrado tras la sesión, con la de hoy, para la próxima sesión.
    const pivBar = !q.isOpen && lastIsSession ? last(daily) : prevBar;
    const P = (pivBar.h + pivBar.l + pivBar.c) / 3;
    const R = pivBar.h - pivBar.l;
    const pivots = {
      basis: !q.isOpen && lastIsSession ? 'next' : 'today',
      from: pivBar.t,
      P,
      R1: 2 * P - pivBar.l,
      S1: 2 * P - pivBar.h,
      R2: P + R,
      S2: P - R,
      R3: pivBar.h + 2 * (P - pivBar.l),
      S3: pivBar.l - 2 * (pivBar.h - P),
    };

    // Máximos y mínimos de referencia
    const last5 = completed.slice(-5);
    const ref = {
      prevHigh: prevBar.h,
      prevLow: prevBar.l,
      prevClose,
      w5High: Math.max(...last5.map((b) => b.h)),
      w5Low: Math.min(...last5.map((b) => b.l)),
      m1High: Math.max(...completed.slice(-21).map((b) => b.h)),
      m1Low: Math.min(...completed.slice(-21).map((b) => b.l)),
    };

    // Números redondos
    const step = roundStep(price);
    const roundUp = Math.floor(price / step + 1e-9) * step + step;
    const roundDown = Math.ceil(price / step - 1e-9) * step - step;

    // ---------- Estructura y tendencia ----------
    const sw2 = swings(daily.slice(-90), 2);
    const H = sw2.highs.slice(-2).map((x) => x.price);
    const L = sw2.lows.slice(-2).map((x) => x.price);
    let structure = 'lateral';
    if (H.length === 2 && L.length === 2) {
      if (H[1] > H[0] && L[1] > L[0]) structure = 'alcista';
      else if (H[1] < H[0] && L[1] < L[0]) structure = 'bajista';
    }
    const above = (v) => (v == null ? null : price > v);
    const trend = {
      short: S[20].value == null ? null : above(S[20].value) && S[20].value >= S[20].prev ? 'alcista' : !above(S[20].value) && S[20].value <= S[20].prev ? 'bajista' : 'lateral',
      medium: S[50].value == null ? null : above(S[50].value) ? (S[50].value >= S[50].prev ? 'alcista' : 'lateral') : S[50].value <= S[50].prev ? 'bajista' : 'lateral',
      long: S[200].value == null ? null : above(S[200].value) ? 'alcista' : 'bajista',
      structure,
      cross,
      sma50over200: S[50].value != null && S[200].value != null ? S[50].value > S[200].value : null,
    };

    // ---------- Escalera de niveles (todo junto, ordenado por precio) ----------
    const L2 = [];
    const add = (p, label, group, extra = {}) => {
      if (finite(p)) L2.push({ price: p, label, group, ...extra });
    };
    res.forEach((z, i) => add(z.price, `Resistencia ${i + 1}`, 'zone', { kind: 'res', strength: z.strength, zone: z }));
    sup.forEach((z, i) => add(z.price, `Soporte ${i + 1}`, 'zone', { kind: 'sup', strength: z.strength, zone: z }));
    ires.forEach((z) => add(z.price, 'Zona intradía', 'intraday', { kind: 'res', strength: z.strength, zone: z }));
    isup.forEach((z) => add(z.price, 'Zona intradía', 'intraday', { kind: 'sup', strength: z.strength, zone: z }));
    add(prevClose, 'Cierre anterior', 'day');
    if (finite(dayOpen)) add(dayOpen, 'Apertura de hoy', 'day');
    if (finite(dayHigh)) add(dayHigh, 'Máximo del día', 'day');
    if (finite(dayLow)) add(dayLow, 'Mínimo del día', 'day');
    add(ref.prevHigh, 'Máximo sesión anterior', 'day');
    add(ref.prevLow, 'Mínimo sesión anterior', 'day');
    add(ref.w5High, 'Máximo 5 sesiones', 'range');
    add(ref.w5Low, 'Mínimo 5 sesiones', 'range');
    add(w52h, 'Máximo 52 semanas', 'range');
    add(w52l, 'Mínimo 52 semanas', 'range');
    if (vwap) add(vwap, 'VWAP de hoy', 'avg');
    for (const len of [20, 50, 200]) add(S[len].value, `Media ${len} sesiones`, 'avg');
    for (const k of ['R2', 'R1', 'P', 'S1', 'S2']) add(pivots[k], k === 'P' ? 'Pivote central' : `Pivote ${k}`, 'pivot');
    add(roundUp, 'Número redondo', 'round');
    add(roundDown, 'Número redondo', 'round');
    const pos = input.position;
    if (pos && finite(pos.avg)) add(pos.avg, 'Tu precio medio', 'mine');
    if (pos && finite(pos.stop)) add(pos.stop, 'Tu stop-loss', 'mine');
    const ladder = L2.map((x) => ({ ...x, dist: x.price / price - 1, side: x.price >= price ? 'above' : 'below' })).sort((a, b) => b.price - a.price);

    return {
      price,
      prevClose,
      change: price - prevClose,
      changePct: price / prevClose - 1,
      day: { open: dayOpen, high: dayHigh, low: dayLow, gap, pos: dayPos, vwap, date: sessDate, bars: sess.length },
      volume: { today: q.volume ?? null, avg: q.avgVolume ?? null, rel: relVol },
      atr: atrV,
      atrPct: atrV / price,
      rsi: rsiArr[n],
      rsiPrev: rsiArr[n - 5],
      macd: { line: m.line[n], signal: m.signal[n], hist: m.hist[n], histPrev: m.hist[n - 1], cross: macdCross },
      bb: { up: bb.up[n], mid: bb.mid[n], lo: bb.lo[n], pctB, widthRank },
      sma: { 20: S[20].value, 50: S[50].value, 100: S[100].value, 200: S[200].value },
      ema: { 9: E[9][n], 21: E[21][n] },
      series: { sma20: S[20].series, sma50: S[50].series, sma200: S[200].series, bbUp: bb.up, bbLo: bb.lo },
      perf,
      w52: { high: w52h, low: w52l, pos: w52h > w52l ? (price - w52l) / (w52h - w52l) : null },
      ref,
      pivots,
      zones: { res, sup, ires, isup },
      round: { up: roundUp, down: roundDown, step },
      trend,
      ladder,
      lastIsSession,
      dailyCount: daily.length,
    };
  }

  // ---------- Análisis escrito ----------
  /**
   * Redacta el análisis a partir del resultado de analyze().
   * f: { money(v), pct(v, sign), esc(s) }
   */
  function narrative(a, ticker, f, position, isOpen) {
    const M = (v) => `<strong>${f.money(v)}</strong>`;
    const P = (v) => f.pct(v, true);
    const out = [];
    const r1 = a.zones.res[0];
    const s1 = a.zones.sup[0];
    const T = f.esc(ticker);

    // Resumen
    const tdesc = { alcista: 'alcista', bajista: 'bajista', lateral: 'lateral' };
    let sum = `${T} cotiza a ${M(a.price)} (${P(a.changePct)} ${isOpen ? 'en la sesión' : 'en la última sesión'}).`;
    if (a.trend.short && a.trend.long) sum += ` La tendencia es <strong>${tdesc[a.trend.short]}</strong> a corto plazo y <strong>${tdesc[a.trend.long]}</strong> a largo plazo.`;
    if (r1 && s1) sum += ` El precio se mueve entre el soporte de ${M(s1.price)} (${P(s1.price / a.price - 1)}) y la resistencia de ${M(r1.price)} (${P(r1.price / a.price - 1)}).`;
    else if (r1) sum += ` Por encima, la resistencia más cercana está en ${M(r1.price)}.`;
    else if (s1) sum += ` No tiene resistencias claras por encima en el último año; el soporte más cercano está en ${M(s1.price)}.`;
    out.push({ title: 'Resumen', body: sum });

    // Tendencia
    const sm = a.sma;
    const rel = (v, name) => (v == null ? '' : `${a.price > v ? 'por encima' : 'por debajo'} de la media de ${name} (${f.money(v)}, ${P(a.price / v - 1)})`);
    const rels = [rel(sm[20], '20 sesiones'), rel(sm[50], '50'), rel(sm[200], '200')].filter(Boolean);
    let tr = rels.length ? `El precio está ${rels.length > 1 ? rels.slice(0, -1).join(', ') + ' y ' + last(rels) : rels[0]}.` : '';
    if (a.trend.sma50over200 != null)
      tr += a.trend.sma50over200
        ? ' La media de 50 está por encima de la de 200, una estructura de fondo alcista.'
        : ' La media de 50 está por debajo de la de 200, una estructura de fondo bajista.';
    if (a.trend.cross)
      tr += ` Hace ${a.trend.cross.ago === 0 ? 'nada' : a.trend.cross.ago + ' sesiones'} se produjo un ${a.trend.cross.type === 'golden' ? '«cruce dorado» (la media de 50 superó a la de 200)' : '«cruce de la muerte» (la media de 50 cayó por debajo de la de 200)'}.`;
    const st = { alcista: 'marca máximos y mínimos cada vez más altos', bajista: 'marca máximos y mínimos cada vez más bajos', lateral: 'no marca una secuencia clara de máximos y mínimos' };
    tr += ` En los últimos meses ${st[a.trend.structure]}.`;
    const pf = [];
    if (a.perf.d5 != null) pf.push(`${P(a.perf.d5)} en 5 sesiones`);
    if (a.perf.d20 != null) pf.push(`${P(a.perf.d20)} en un mes`);
    if (a.perf.ytd != null) pf.push(`${P(a.perf.ytd)} en el año`);
    if (pf.length) tr += ` Rentabilidad: ${pf.join(', ')}.`;
    out.push({ title: 'Tendencia', body: tr });

    // Sesión
    if (a.day.high != null) {
      let s = '';
      if (a.day.gap != null && Math.abs(a.day.gap) >= 0.003)
        s += `Abrió con un hueco ${a.day.gap > 0 ? 'alcista' : 'bajista'} del ${f.pct(Math.abs(a.day.gap), false)} respecto al cierre anterior (${f.money(a.prevClose)}). `;
      else if (a.day.open != null) s += `Abrió prácticamente en el cierre anterior (${f.money(a.prevClose)}). `;
      s += `El rango del día va de ${M(a.day.low)} a ${M(a.day.high)}`;
      if (a.day.pos != null)
        s += a.day.pos > 0.8 ? ', y el precio está cerca del máximo del día' : a.day.pos < 0.2 ? ', y el precio está cerca del mínimo del día' : ', y el precio está en la zona media de ese rango';
      s += '.';
      if (a.day.vwap) s += ` Está ${a.price >= a.day.vwap ? 'por encima' : 'por debajo'} del VWAP (${f.money(a.day.vwap)}), el precio medio ponderado por volumen de la sesión, que muchos operadores usan como referencia intradía.`;
      if (a.volume.rel != null)
        s += ` El volumen va al ${Math.round(a.volume.rel * 100)} % de lo normal para esta hora${a.volume.rel > 1.5 ? ': hay bastante más actividad de lo habitual' : a.volume.rel < 0.6 ? ': poca actividad' : ''}.`;
      out.push({ title: isOpen ? 'Sesión de hoy' : 'Última sesión', body: s });
    }

    // Zonas
    const zd = (z) =>
      `${M(z.price)} (${P(z.price / a.price - 1)}, ${['', 'débil', 'media', 'fuerte'][z.strength]}${z.touches > 1 ? `, ${z.touches} reacciones` : ''}${z.flip ? ', fue techo y suelo' : ''})`;
    let zs = '';
    if (a.zones.res.length) zs += `Resistencias por encima: ${a.zones.res.slice(0, 3).map(zd).join('; ')}. `;
    else zs += `No hay resistencias claras por encima en el último año: el máximo de 52 semanas está en ${M(a.w52.high)}. `;
    if (a.zones.sup.length) zs += `Soportes por debajo: ${a.zones.sup.slice(0, 3).map(zd).join('; ')}.`;
    else zs += `No hay soportes claros por debajo en el último año: el mínimo de 52 semanas está en ${M(a.w52.low)}.`;
    zs += ` Pivotes ${a.pivots.basis === 'next' ? 'para la próxima sesión' : 'de hoy'}: central ${f.money(a.pivots.P)}, R1 ${f.money(a.pivots.R1)}, S1 ${f.money(a.pivots.S1)}.`;
    out.push({ title: 'Zonas clave', body: zs });

    // Momento
    let mo = '';
    if (a.rsi != null) {
      mo += `El RSI (14) está en <strong>${a.rsi.toFixed(0)}</strong>`;
      mo +=
        a.rsi >= 70
          ? ': zona de sobrecompra, el precio ha subido mucho y rápido.'
          : a.rsi <= 30
            ? ': zona de sobreventa, el precio ha caído mucho y rápido.'
            : a.rsi >= 55
              ? ': impulso comprador moderado.'
              : a.rsi <= 45
                ? ': impulso vendedor moderado.'
                : ': neutral.';
      if (a.rsiPrev != null) mo += ` Hace 5 sesiones estaba en ${a.rsiPrev.toFixed(0)}.`;
    }
    if (a.macd.hist != null) {
      mo += ` El MACD está ${a.macd.line > a.macd.signal ? 'por encima' : 'por debajo'} de su señal`;
      mo += a.macd.hist > 0 === a.macd.hist > a.macd.histPrev ? ' y la diferencia se amplía.' : ' y la diferencia se reduce.';
      if (a.macd.cross) mo += ` Hubo un cruce ${a.macd.cross.dir === 'up' ? 'al alza' : 'a la baja'} hace ${a.macd.cross.ago === 0 ? 'nada' : a.macd.cross.ago + ' sesiones'}.`;
    }
    if (mo) out.push({ title: 'Momento', body: mo.trim() });

    // Volatilidad
    let vo = `El ATR (14) es de ${M(a.atr)}, un ${f.pct(a.atrPct, false)} del precio: es lo que se mueve de media en una sesión. Con este dato, moverse entre ${f.money(a.price - a.atr)} y ${f.money(a.price + a.atr)} en un día sería normal.`;
    if (a.bb.widthRank != null) {
      if (a.bb.widthRank <= 0.15) vo += ' Las bandas de Bollinger están muy estrechas respecto a los últimos meses: suele preceder a un movimiento fuerte, sin indicar la dirección.';
      else if (a.bb.widthRank >= 0.85) vo += ' Las bandas de Bollinger están muy abiertas: la volatilidad es alta respecto a los últimos meses.';
    }
    if (a.bb.pctB != null && (a.bb.pctB > 1 || a.bb.pctB < 0)) vo += ` El precio está ${a.bb.pctB > 1 ? 'por encima de la banda superior' : 'por debajo de la banda inferior'}, algo poco habitual que no suele durar mucho.`;
    out.push({ title: 'Volatilidad', body: vo });

    // Escenarios
    let sc = '';
    const r2 = a.zones.res[1];
    const s2 = a.zones.sup[1];
    if (r1) sc += `<li>Si supera ${M(r1.price)} y se mantiene por encima, la siguiente referencia es ${r2 ? M(r2.price) : `el máximo de 52 semanas (${M(a.w52.high)})`}. Las rupturas con volumen alto suelen considerarse más fiables.</li>`;
    if (s1) sc += `<li>Si pierde ${M(s1.price)}, el siguiente soporte está en ${s2 ? M(s2.price) : `el mínimo de 52 semanas (${M(a.w52.low)})`}.</li>`;
    if (a.day.vwap && isOpen) sc += `<li>Dentro del día, mantenerse ${a.price >= a.day.vwap ? 'por encima' : 'por debajo'} del VWAP (${f.money(a.day.vwap)}) indica que ${a.price >= a.day.vwap ? 'los compradores' : 'los vendedores'} dominan la sesión.</li>`;
    if (sc) out.push({ title: 'Qué vigilar', body: `<ul>${sc}</ul>` });

    // Tu posición
    if (position && finite(position.avg)) {
      const pnl = a.price / position.avg - 1;
      let ps = `Tu precio medio es ${M(position.avg)}: vas ${pnl >= 0 ? 'ganando' : 'perdiendo'} un <strong class="${pnl >= 0 ? 'pos' : 'neg'}">${P(pnl)}</strong>.`;
      const between = a.ladder.filter((x) => x.group === 'zone' && ((x.price > position.avg && x.price < a.price) || (x.price < position.avg && x.price > a.price)));
      if (between.length) ps += ` Entre tu precio medio y el actual hay ${between.length === 1 ? 'una zona' : between.length + ' zonas'}: ${between.map((x) => f.money(x.price)).join(', ')}.`;
      const supBelowAvg = a.zones.sup.find((z) => z.price < position.avg);
      if (supBelowAvg) ps += ` El primer soporte por debajo de tu precio medio está en ${f.money(supBelowAvg.price)}.`;
      if (finite(position.stop)) {
        const d = position.stop / a.price - 1;
        ps += ` Tu stop-loss está en ${M(position.stop)}, a un ${f.pct(Math.abs(d), false)} del precio (${(Math.abs(d * a.price) / a.atr).toLocaleString('es-ES', { maximumFractionDigits: 1 })} veces el ATR).`;
        if (finite(position.qty)) {
          const res = (position.stop - position.avg) * position.qty;
          ps += ` Si saltara, el resultado sería de unos <strong class="${res >= 0 ? 'pos' : 'neg'}">${f.money(res, true)}</strong> sin comisiones.`;
        }
        if (Math.abs(d * a.price) < a.atr * 0.5) ps += ' Está a menos de medio ATR: un movimiento normal del día podría activarlo.';
      } else ps += ' No has fijado un stop-loss para este valor; puedes apuntarlo en el panel «Tu posición» para verlo en el gráfico.';
      out.push({ title: 'Tu posición', body: ps });
    }
    return out;
  }

  const api = { analyze, narrative, sma, ema, rsi, atr, macd, bollinger, swings, cluster, roundStep };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GLevels = api;
})(typeof window !== 'undefined' ? window : globalThis);
