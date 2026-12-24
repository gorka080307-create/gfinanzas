/*
 * gfinanzas — pestaña «Análisis»
 * Escribes un ticker y muestra, en directo, sus zonas de soporte y resistencia,
 * pivotes, medias, indicadores y un análisis escrito. Solo describe: nunca dice
 * qué comprar o vender.
 *
 * Datos: Twelve Data (velas diarias, velas de 5 minutos y cotización) con la
 * clave gratuita del usuario. El precio en directo se refresca con Finnhub
 * (si hay clave) o con Twelve Data.
 */
(function () {
  'use strict';

  const A = window.GApp;
  const L = window.GLevels;
  const H = window.GHist;
  if (!A || !L || !H) return;
  const $ = (s, el = document) => el.querySelector(s);
  const esc = A.esc;

  const TD = 'https://api.twelvedata.com';
  const DEMO = 'demo';
  const US_EX = ['NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'BATS', 'CBOE', 'NYSE ARCA', 'OTC'];
  const SUFFIX = { MC: 'BME', DE: 'XETR', F: 'FSX', PA: 'Euronext', AS: 'Euronext', BR: 'Euronext', LS: 'Euronext', MI: 'MTA', L: 'LSE', SW: 'SIX', TO: 'TSX', HK: 'HKEX', T: 'JPX' };
  const TV_EX = { BME: 'BME', XETR: 'XETR', EURONEXT: 'Euronext', LSE: 'LSE', SIX: 'SIX', MIL: 'MTA', NASDAQ: 'NASDAQ', NYSE: 'NYSE', AMEX: 'AMEX', TSX: 'TSX' };
  const GROUPS = {
    zone: { label: 'Soportes y resistencias', def: true },
    intraday: { label: 'Zonas intradía', def: true },
    day: { label: 'Niveles del día', def: true },
    pivot: { label: 'Pivotes', def: false },
    avg: { label: 'Medias y VWAP', def: true },
    range: { label: 'Máx./mín. de periodo', def: false },
    round: { label: 'Números redondos', def: false },
    mine: { label: 'Mi posición', def: true },
    drawn: { label: 'Mis líneas', def: true },
  };
  const MODES = {
    intra: { label: '5 min', interval: '5min', size: 450, intraday: true, visible: null },
    h1: { label: '1 hora', interval: '1h', size: 500, intraday: true, visible: 70 },
    daily: { label: 'Diario', visible: 130 },
    weekly: { label: 'Semanal', interval: '1week', size: 300, intraday: false, visible: 104 },
  };
  const DRAWN = '#db2777';

  // ---------- Estado de la pestaña ----------
  let cur = null; // { key, sym, quote, daily, intraday, meta, a, at }
  const cache = new Map();
  let visible = false;
  let loading = null;
  let liveTimer = null;
  let lastLive = 0;
  let lastRefresh = 0;
  let backoffUntil = 0;
  let showAllLevels = false;
  let lineSig = '';

  const S = () => A.state.settings;
  const tdKey = () => (S().td && S().td.key) || '';
  const view = () => {
    S().anView = S().anView || {};
    const v = S().anView;
    if (!v.mode) v.mode = 'intra';
    if (!v.show) v.show = {};
    for (const [k, g] of Object.entries(GROUPS)) if (!(k in v.show)) v.show[k] = g.def;
    if (!MODES[v.mode]) v.mode = 'intra';
    return v;
  };

  // ---------- Formato ----------
  const ccy = () => (cur && cur.quote && cur.quote.currency) || 'USD';
  const dec = (v) => (Math.abs(v) < 2 ? 4 : 2);
  const fm = (v, sign) => (v == null || !Number.isFinite(v) ? '—' : A.money(v, { ccy: ccy(), decimals: dec(v), sign }));
  const fp = (v, sign = true) => A.pct(v, sign);
  const fnum = (v, d = 0) => (v == null || !Number.isFinite(v) ? '—' : new Intl.NumberFormat('es-ES', { maximumFractionDigits: d, minimumFractionDigits: d, useGrouping: 'always' }).format(v));
  const fvol = (v) => {
    if (v == null || !Number.isFinite(v)) return '—';
    if (v >= 1e9) return fnum(v / 1e9, 2) + ' mil M';
    if (v >= 1e6) return fnum(v / 1e6, 2) + ' M';
    if (v >= 1e3) return fnum(v / 1e3, 1) + ' mil';
    return fnum(v);
  };
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  // ---------- Símbolos ----------
  function parseSym(raw) {
    const s = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
    if (!s) return null;
    let m = s.match(/^([A-Z0-9\-]+)\.([A-Z]{1,2})$/);
    if (m && SUFFIX[m[2]]) return { symbol: m[1], exchange: SUFFIX[m[2]], key: s, own: m[1] };
    if (s.includes(':')) {
      const [a, b] = s.split(':');
      if (TV_EX[a]) return { symbol: b, exchange: TV_EX[a], key: s, own: b };
      return { symbol: a, exchange: TV_EX[b] || b, key: s, own: a };
    }
    return { symbol: s, exchange: '', key: s, own: s };
  }
  const isUS = (sym, quote) => !sym.exchange ? !quote || US_EX.includes(String(quote.exchange || '').toUpperCase()) : US_EX.includes(sym.exchange.toUpperCase());

  // ---------- Zonas horarias ----------
  const tzFmt = {};
  function tzOffsetMs(tz, epochMs) {
    const f = (tzFmt[tz] =
      tzFmt[tz] ||
      new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    const p = {};
    for (const x of f.formatToParts(new Date(epochMs))) p[x.type] = x.value;
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - epochMs;
  }
  /** «2026-12-18 15:30:00» en la zona `tz` → milisegundos reales. */
  function zonedToEpoch(str, tz) {
    const [d, t = '00:00:00'] = str.split(' ');
    const [y, mo, da] = d.split('-').map(Number);
    const [h, mi, se] = t.split(':').map(Number);
    const guess = Date.UTC(y, mo - 1, da, h, mi, se || 0);
    let e = guess - tzOffsetMs(tz, guess);
    e = guess - tzOffsetMs(tz, e); // segunda pasada por si cae en cambio de hora
    return e;
  }
  /** Milisegundos reales → segundos «de reloj local» para el gráfico (que pinta en UTC). */
  const toChartTime = (ms) => Math.floor((ms - new Date(ms).getTimezoneOffset() * 60000) / 1000);

  // ---------- Twelve Data ----------
  // Todas las consultas pasan por el cliente compartido, que respeta el límite por minuto
  const td = (path, params, key) => H.td(path, params, key || tdKey());
  function tdError(code, msg) {
    let text = msg || `Error ${code} del servidor de datos.`;
    if (code === 401) text = 'La clave de Twelve Data no es válida. Revísala en Ajustes → Datos de mercado.';
    else if (code === 429) text = /day|daily/i.test(msg) ? 'Has gastado las consultas gratuitas de hoy en Twelve Data. Se renuevan a medianoche (hora UTC).' : 'Se ha alcanzado el límite de consultas por minuto del plan gratuito. Se reintentará en un minuto.';
    else if (code === 404 || /symbol|not found/i.test(msg)) text = 'No se encuentra ese valor. Revisa el ticker (para bolsas no estadounidenses usa, por ejemplo, SAN.MC o BME:SAN).';
    else if (code === 403 || /plan|upgrade|available starting/i.test(msg)) text = 'Este valor o mercado no está incluido en el plan gratuito de Twelve Data (que cubre sobre todo EE. UU.).';
    return Object.assign(new Error(text), { code, limit: code === 429, api: msg });
  }
  const num = (v) => (v == null || v === '' ? null : Number(v));

  function parseQuote(j) {
    const w = j.fifty_two_week || {};
    return {
      symbol: j.symbol,
      name: j.name,
      exchange: j.exchange,
      currency: j.currency || 'USD',
      date: String(j.datetime || '').slice(0, 10),
      ts: j.timestamp ? j.timestamp * 1000 : Date.now(),
      price: num(j.close),
      open: num(j.open),
      high: num(j.high),
      low: num(j.low),
      prevClose: num(j.previous_close),
      volume: num(j.volume),
      avgVolume: num(j.average_volume),
      w52h: num(w.high),
      w52l: num(w.low),
      isOpen: j.is_market_open === true || j.is_market_open === 'true',
      extended: num(j.extended_price),
    };
  }
  function parseSeries(j, intraday) {
    const tz = (j.meta && j.meta.exchange_timezone) || 'America/New_York';
    return (j.values || [])
      .map((v) => {
        const b = { o: num(v.open), h: num(v.high), l: num(v.low), c: num(v.close), v: num(v.volume) || 0 };
        if (intraday) {
          b.ms = zonedToEpoch(v.datetime, tz);
          b.t = toChartTime(b.ms);
          b.d = v.datetime.slice(0, 10);
        } else b.t = v.datetime.slice(0, 10);
        return b;
      })
      .filter((b) => [b.o, b.h, b.l, b.c].every(Number.isFinite))
      .sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  }

  async function fetchAll(sym, key) {
    const p = { symbol: sym.symbol, exchange: sym.exchange };
    const [q, d, i] = await Promise.allSettled([
      td('quote', p, key),
      td('time_series', { ...p, interval: '1day', outputsize: 400, order: 'asc' }, key),
      td('time_series', { ...p, interval: '5min', outputsize: 450, order: 'asc' }, key),
    ]);
    if (q.status === 'rejected') throw q.reason;
    if (d.status === 'rejected') throw d.reason;
    return {
      quote: parseQuote(q.value),
      daily: parseSeries(d.value, false),
      intraday: i.status === 'fulfilled' ? parseSeries(i.value, true) : [],
      meta: d.value.meta || {},
      intradayError: i.status === 'rejected' ? i.reason.message : null,
    };
  }

  // ---------- Precio en directo ----------
  async function livePrice() {
    const sym = cur.sym;
    const fk = A.quoteKey();
    if (fk && isUS(sym, cur.quote) && !cur.demo) {
      const r = await fetch(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(sym.symbol)}&token=${encodeURIComponent(fk)}`);
      if (r.ok) {
        const q = await r.json();
        if (q && q.c > 0) return { price: q.c, high: q.h, low: q.l, ts: q.t ? q.t * 1000 : Date.now(), src: 'Finnhub' };
      }
    }
    const j = await td('price', { symbol: sym.symbol, exchange: sym.exchange }, cur.demo ? DEMO : undefined);
    return { price: num(j.price), ts: Date.now(), src: 'Twelve Data' };
  }

  function applyLive(lp) {
    if (!lp || !(lp.price > 0)) return;
    const q = cur.quote;
    const prev = q.price;
    q.price = lp.price;
    if (lp.high > 0) q.high = Math.max(q.high || 0, lp.high);
    else q.high = Math.max(q.high || lp.price, lp.price);
    if (lp.low > 0) q.low = Math.min(q.low || Infinity, lp.low);
    else q.low = Math.min(q.low || lp.price, lp.price);
    q.ts = lp.ts;
    cur.liveSrc = lp.src;
    // Vela en curso
    const ib = cur.intraday;
    if (ib.length) {
      const t = toChartTime(lp.ts);
      const bucket = t - (t % 300);
      const lb = ib[ib.length - 1];
      if (bucket > lb.t && q.isOpen) ib.push({ t: bucket, ms: lp.ts, d: q.date, o: lb.c, h: Math.max(lb.c, lp.price), l: Math.min(lb.c, lp.price), c: lp.price, v: 0 });
      else if (bucket <= lb.t + 300) {
        lb.c = lp.price;
        lb.h = Math.max(lb.h, lp.price);
        lb.l = Math.min(lb.l, lp.price);
      }
    }
    const db = cur.daily;
    if (db.length && db[db.length - 1].t === q.date) {
      const b = db[db.length - 1];
      b.c = lp.price;
      b.h = Math.max(b.h, lp.price);
      b.l = Math.min(b.l, lp.price);
    }
    for (const arr of [cur.h1, cur.weekly]) {
      const b = arr && arr[arr.length - 1];
      if (!b || (arr === cur.h1 && b.d !== q.date)) continue;
      b.c = lp.price;
      b.h = Math.max(b.h, lp.price);
      b.l = Math.min(b.l, lp.price);
    }
    compute();
    renderAll(prev);
  }

  function marketOpen() {
    if (!cur) return false;
    if (isUS(cur.sym, cur.quote) && window.GMarkets) return window.GMarkets.status('us').state === 'open';
    return cur.quote.isOpen;
  }

  async function liveTick() {
    if (visible && document.visibilityState === 'visible') refreshWatch();
    if (!visible || !cur || document.visibilityState !== 'visible' || Date.now() < backoffUntil || loading) return;
    const open = marketOpen();
    const now = Date.now();
    const finn = A.quoteKey() && isUS(cur.sym, cur.quote) && !cur.demo;
    const every = open ? (finn ? 10000 : 60000) : 0;
    try {
      // Datos completos (velas, volumen) cada 5 minutos con el mercado abierto, cada 15 si está cerrado
      if (now - lastRefresh > (open ? 5 : 15) * 60000) {
        lastRefresh = now;
        const d = await fetchAll(cur.sym, cur.demo ? DEMO : undefined);
        Object.assign(cur, d, { at: now });
        cache.set(cur.key, { ...cur });
        compute();
        lineSig = '';
        renderAll();
        setChartData(false);
        return;
      }
      if (every && now - lastLive >= every) {
        lastLive = now;
        applyLive(await livePrice());
      }
    } catch (e) {
      if (e.limit) backoffUntil = Date.now() + 65000;
      renderLive(e.message);
    }
    renderLive();
  }

  // ---------- Carga ----------
  async function load(raw, opts = {}) {
    const sym = parseSym(raw);
    if (!sym) return;
    const demo = !!opts.demo;
    if (!demo && !tdKey()) {
      renderSetup();
      return;
    }
    const key = (demo ? 'demo:' : '') + sym.key;
    S().anLast = demo ? S().anLast : sym.key;
    A.save();
    $('#anForm').q.value = sym.key;
    renderChips(sym.key);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 3 * 60000) {
      cur = { ...hit };
      afterLoad();
      return;
    }
    const msg = $('#anMsg');
    msg.innerHTML = `<div class="card an-loading"><div class="spinner"></div><div><strong>Analizando ${esc(sym.key)}…</strong><br /><span class="muted small">Descargando un año y medio de velas diarias, las últimas sesiones en velas de 5 minutos y la cotización.</span></div></div>`;
    $('#anSetup').classList.add('hidden');
    const token = {};
    loading = token;
    try {
      const d = await fetchAll(sym, demo ? DEMO : undefined);
      if (loading !== token) return;
      cur = { key, sym, demo, ...d, at: Date.now() };
      cache.set(key, { ...cur });
      lastRefresh = Date.now();
      lastLive = Date.now();
      afterLoad();
    } catch (e) {
      if (loading !== token) return;
      if (e.limit) backoffUntil = Date.now() + 65000;
      msg.innerHTML = `<div class="card an-error"><p class="neg"><strong>No se ha podido analizar ${esc(sym.key)}.</strong></p><p>${esc(e.message)}</p>${
        e.code === 401 ? '<button class="btn" data-goto="datos">Ir a Ajustes</button>' : ''
      }</div>`;
      if (!cur) $('#anBody').classList.add('hidden');
    } finally {
      if (loading === token) loading = null;
    }
  }

  function afterLoad() {
    $('#anMsg').innerHTML = '';
    $('#anSetup').classList.add('hidden');
    $('#anBody').classList.remove('hidden');
    try {
      compute();
    } catch (e) {
      $('#anMsg').innerHTML = `<div class="card an-error"><p>${esc(e.message)}</p></div>`;
      $('#anBody').classList.add('hidden');
      return;
    }
    lineSig = '';
    renderAll();
    renderJournal();
    setDrawing(false);
    const m = view().mode;
    if (m === 'h1' || m === 'weekly') ensureFrame(m).then(() => setChartData(true));
    else setChartData(true);
    $('#anAi').innerHTML = '';
  }

  // ---------- Pintado: líneas propias, diario, lista de seguimiento ----------
  let drawing = false;
  function setDrawing(on) {
    drawing = !!on && !!cur && !cur.demo;
    const b = $('#anDrawBtn');
    b.classList.toggle('active', drawing);
    b.textContent = drawing ? 'Haz clic en el gráfico…' : '✏️ Trazar línea';
    $('#anChart').classList.toggle('drawing', drawing);
  }
  function refreshAfterEdit() {
    compute();
    lineSig = '';
    renderAll();
  }
  function renderMyLines() {
    const el = $('#anLList');
    if (!cur) return;
    if (cur.demo) return (el.innerHTML = '<p class="muted small">En la demostración no se guardan líneas.</p>');
    const a = cur.a;
    const list = myLines().slice().sort((x, y) => y.price - x.price);
    el.innerHTML = list.length
      ? list
          .map(
            (x) =>
              `<div class="an-lrow"><span class="an-ldot"></span><b>${fm(x.price)}</b><span class="${x.price >= a.price ? 'pos' : 'neg'} small">${fp(x.price / a.price - 1)}</span><input data-lnote="${esc(x.id)}" value="${esc(x.note || '')}" placeholder="Ponle nombre" maxlength="40" aria-label="Nombre de la línea" /><button class="icon-btn" data-ldel="${esc(x.id)}" aria-label="Borrar línea">✕</button></div>`
          )
          .join('')
      : '<p class="muted small">Aún no has trazado líneas para este valor. Útil para marcar tu precio objetivo, dónde te saldrías o un nivel que viste tú.</p>';
  }
  const KIND_TONE = { Compra: 'up', Venta: 'down', Plan: 'warn', Idea: '', Nota: '' };
  function renderJournal() {
    if (!cur) return;
    const sym = cur.quote.symbol || cur.sym.symbol;
    $('#anJTitle').textContent = `Diario de ${sym}`;
    const form = $('#anJForm');
    form.querySelectorAll('input,select,textarea,button').forEach((x) => (x.disabled = !!cur.demo));
    form.price.placeholder = `Precio (ahora ${fnum(cur.a.price, dec(cur.a.price))})`;
    const list = journal();
    $('#anJList').innerHTML = cur.demo
      ? '<p class="muted small">En la demostración no se guarda el diario.</p>'
      : list.length
        ? list
            .map((x) => {
              const ch = x.price > 0 ? cur.a.price / x.price - 1 : null;
              const d = new Date(x.at).toLocaleString('es-ES', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
              return `<article class="an-jentry"><header><span class="an-chip ${KIND_TONE[x.kind] || ''}">${esc(x.kind)}</span><span class="muted small">${d}</span>${
                x.price > 0 ? `<span class="small">a ${fm(x.price)} · desde entonces <b class="${ch >= 0 ? 'pos' : 'neg'}">${fp(ch)}</b></span>` : ''
              }<button class="icon-btn" data-jdel="${esc(x.id)}" aria-label="Borrar entrada">✕</button></header><p>${esc(x.text)}</p></article>`;
            })
            .join('')
        : '<p class="muted small">Escribe por qué compras, qué esperas que pase y a qué precio te saldrías. Releerlo después es de lo que más enseña.</p>';
  }
  function renderWatchBtn() {
    const b = $('#anWatchBtn');
    if (!cur || cur.demo) return b.classList.add('hidden');
    b.classList.remove('hidden');
    const on = watchList().includes(cur.sym.key);
    b.textContent = on ? '★ Siguiendo' : '☆ Seguir';
    b.classList.toggle('active', on);
    b.title = on ? 'Quitar de la lista de seguimiento' : 'Añadir a la lista de seguimiento';
  }

  const watchData = new Map(); // clave -> { at, row?, err?, busy? }
  function refreshWatch() {
    if (!tdKey()) return;
    for (const k of watchList()) {
      const w = watchData.get(k);
      if (w && (w.busy || Date.now() - w.at < 15 * 60000)) continue;
      watchData.set(k, { ...(w || {}), busy: true, at: Date.now() });
      const sym = parseSym(k);
      td('time_series', { symbol: sym.symbol, exchange: sym.exchange, interval: '1day', outputsize: 300, order: 'asc' })
        .then((j) => {
          const bars = parseSeries(j, false);
          const lb = bars[bars.length - 1];
          const pb = bars[bars.length - 2];
          const a = L.analyze({ daily: bars, quote: { price: lb.c, open: lb.o, high: lb.h, low: lb.l, prevClose: pb.c, date: lb.t, isOpen: false } });
          watchData.set(k, {
            at: Date.now(),
            row: { price: lb.c, chg: lb.c / pb.c - 1, sup: a.zones.sup[0], res: a.zones.res[0], rsi: a.rsi, trend: a.trend.short, ccy: (j.meta && j.meta.currency) || 'USD', date: lb.t },
          });
        })
        .catch((e) => watchData.set(k, { at: Date.now(), err: e.message }))
        .finally(renderWatch);
    }
    renderWatch();
  }
  function renderWatch() {
    const w = watchList();
    const card = $('#anWatchCard');
    card.classList.toggle('hidden', !w.length || !tdKey());
    if (!w.length) return;
    const m = (v, c) => (v == null || !Number.isFinite(v) ? '—' : A.money(v, { ccy: c, decimals: dec(v) }));
    const tone = (x) => (x === 'alcista' ? 'up' : x === 'bajista' ? 'down' : '');
    $('#anWatch').innerHTML = `<thead><tr><th>Valor</th><th class="num">Precio</th><th class="num">Día</th><th class="num">Soporte cercano</th><th class="num">Resistencia cercana</th><th class="num">RSI</th><th>Tendencia</th><th></th></tr></thead><tbody>${w
      .map((k) => {
        const d = watchData.get(k) || {};
        const del = `<button class="icon-btn" data-wdel="${esc(k)}" aria-label="Quitar ${esc(k)} de la lista">✕</button>`;
        if (d.err) return `<tr data-wload="${esc(k)}"><td><b>${esc(k)}</b></td><td colspan="6" class="neg small">${esc(d.err)}</td><td>${del}</td></tr>`;
        if (!d.row) return `<tr data-wload="${esc(k)}"><td><b>${esc(k)}</b></td><td colspan="6" class="muted small">Cargando…</td><td>${del}</td></tr>`;
        const r = d.row;
        const z = (zz) => (zz ? `${m(zz.price, r.ccy)} <small class="${zz.price >= r.price ? 'pos' : 'neg'}">${fp(zz.price / r.price - 1)}</small>` : '—');
        return `<tr data-wload="${esc(k)}" class="${cur && cur.sym.key === k ? 'sel' : ''}"><td><b>${esc(k)}</b></td><td class="num">${m(r.price, r.ccy)}</td><td class="num ${r.chg >= 0 ? 'pos' : 'neg'}">${fp(r.chg)}</td><td class="num">${z(r.sup)}</td><td class="num">${z(r.res)}</td><td class="num">${r.rsi != null ? fnum(r.rsi, 0) : '—'}</td><td>${r.trend ? `<span class="an-chip ${tone(r.trend)}">${esc(r.trend)}</span>` : ''}</td><td>${del}</td></tr>`;
      })
      .join('')}</tbody>`;
    $('#anWatchNote').textContent = 'Pulsa una fila para analizarla. Se actualiza cada 15 minutos (1 consulta por valor).';
  }

  function position() {
    if (!cur || cur.demo) return null;
    const p = A.position(cur.sym.own) || A.position(cur.sym.key);
    if (!p) return null;
    const stops = S().stops || {};
    const st = stops[p.ticker];
    return { ...p, stop: st > 0 ? st : null };
  }

  function sessionFrac() {
    const q = cur.quote;
    if (!marketOpen()) return 1;
    const n = cur.intraday.filter((b) => b.d === q.date).length;
    const len = isUS(cur.sym, q) ? 390 : 510;
    return Math.min(1, (n * 5) / len);
  }

  function compute() {
    const q = cur.quote;
    cur.a = L.analyze({ daily: cur.daily, intraday: cur.intraday, quote: { ...q, isOpen: marketOpen() }, position: position(), sessionFrac: sessionFrac() });
    const a = cur.a;
    for (const ln of myLines()) {
      a.ladder.push({ price: ln.price, label: ln.note || 'Tu línea', group: 'drawn', id: ln.id, dist: ln.price / a.price - 1, side: ln.price >= a.price ? 'above' : 'below' });
    }
    a.ladder.sort((x, y) => y.price - x.price);
  }

  // ---------- Mis líneas, diario y lista de seguimiento (se guardan cifrados con el resto) ----------
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  function myLines() {
    if (!cur || cur.demo) return [];
    S().anLines = S().anLines || {};
    return S().anLines[cur.sym.key] || [];
  }
  function setMyLines(list) {
    S().anLines = S().anLines || {};
    if (list.length) S().anLines[cur.sym.key] = list;
    else delete S().anLines[cur.sym.key];
    A.save();
  }
  function journal() {
    if (!cur) return [];
    S().journal = S().journal || {};
    return S().journal[cur.sym.key] || [];
  }
  const watchList = () => (S().watch = S().watch || []);

  // ---------- Pintado ----------
  function renderAll(prevPrice) {
    renderHead(prevPrice);
    renderLadder();
    renderIndicators();
    renderPivots();
    renderPosition();
    renderText();
    renderLive();
    updateChartLive();
    renderLines();
    renderMyLines();
    renderWatchBtn();
  }

  function renderSetup() {
    $('#anBody').classList.add('hidden');
    $('#anMsg').innerHTML = '';
    $('#anSetup').classList.remove('hidden');
  }

  function renderChips(active) {
    const t = A.tickers();
    const w = watchList();
    const list = [...new Set([...t.open, ...w, S().anLast].filter(Boolean))].slice(0, 16);
    $('#anChips').innerHTML = list
      .map((x) => `<label><input type="radio" name="anSym" value="${esc(x)}" ${x === active ? 'checked' : ''} /><span>${t.open.includes(x) ? '●' : w.includes(x) ? '☆' : '○'} ${esc(x)}</span></label>`)
      .join('');
    renderWatchBtn();
    $('#anTickers').innerHTML = [...t.open, ...t.past].map((x) => `<option value="${esc(x)}"></option>`).join('');
  }

  function renderLive(err) {
    const el = $('#anLive');
    if (!cur) return (el.innerHTML = '');
    const open = marketOpen();
    const secs = Math.max(0, Math.round((Date.now() - (cur.quote.ts || Date.now())) / 1000));
    const ago = secs < 60 ? `hace ${secs} s` : secs < 3600 ? `hace ${Math.round(secs / 60)} min` : new Date(cur.quote.ts).toLocaleString('es-ES', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
    el.innerHTML = err
      ? `<span class="an-pill warn" title="${esc(err)}">● ${esc(err.length > 60 ? 'Sin conexión con los datos' : err)}</span>`
      : `<span class="an-pill ${open ? 'live' : ''}">${open ? '<i></i>En directo' : 'Mercado cerrado'}</span><span class="muted small">Último dato ${ago}${cur.liveSrc ? ' · ' + esc(cur.liveSrc) : ''}</span>`;
  }

  function bar(pos, cls = '') {
    const p = Math.max(0, Math.min(1, pos ?? 0.5));
    return `<span class="an-range ${cls}"><i style="left:${(p * 100).toFixed(1)}%"></i></span>`;
  }

  function renderHead(prevPrice) {
    const a = cur.a;
    const q = cur.quote;
    const up = a.change >= 0;
    const flash = prevPrice && prevPrice !== a.price ? (a.price > prevPrice ? 'flash-up' : 'flash-down') : '';
    $('#anHead').innerHTML = `
      <div class="an-id">
        <div class="an-sym">${esc(q.symbol || cur.sym.symbol)}${cur.demo ? ' <span class="an-tag">Demo</span>' : ''}</div>
        <div class="an-name">${esc(q.name || '')}</div>
        <div class="muted small">${esc(q.exchange || '')} · ${esc(q.currency || '')}</div>
      </div>
      <div class="an-price ${flash}">
        <strong>${fm(a.price)}</strong>
        <span class="${up ? 'pos' : 'neg'}">${fm(a.change, true)} (${fp(a.changePct)})</span>
        ${!marketOpen() && q.extended ? `<span class="muted small">Fuera de horario: ${fm(q.extended)}</span>` : ''}
      </div>
      <div class="an-stats">
        <div><span>Apertura</span><b>${fm(a.day.open)}</b></div>
        <div><span>Cierre anterior</span><b>${fm(a.prevClose)}</b></div>
        <div><span>Volumen</span><b>${fvol(a.volume.today)}</b>${a.volume.rel != null ? `<em class="${a.volume.rel > 1.2 ? 'pos' : a.volume.rel < 0.7 ? 'neg' : ''}">${fnum(a.volume.rel * 100)} % de lo normal</em>` : ''}</div>
        <div><span>Volatilidad diaria (ATR)</span><b>${fm(a.atr)}</b><em>${fp(a.atrPct, false)}</em></div>
        <div class="wide"><span>Rango del día</span><div class="an-rng"><small>${fm(a.day.low)}</small>${bar(a.day.pos)}<small>${fm(a.day.high)}</small></div></div>
        <div class="wide"><span>Rango 52 semanas</span><div class="an-rng"><small>${fm(a.w52.low)}</small>${bar(a.w52.pos)}<small>${fm(a.w52.high)}</small></div></div>
      </div>`;
  }

  const GROUP_LABEL = { zone: 'Zona', intraday: 'Intradía', day: 'Día', pivot: 'Pivote', avg: 'Media', range: 'Periodo', round: 'Redondo', mine: 'Tuyo', drawn: 'Tuya' };
  function renderLadder() {
    const a = cur.a;
    const lim = Math.max(0.12, a.atrPct * 5);
    const items = a.ladder.filter((x) => showAllLevels || Math.abs(x.dist) <= lim);
    const hidden = a.ladder.length - items.length;
    const nearAbove = items.filter((x) => x.side === 'above' && x.group === 'zone').pop();
    const nearBelow = items.find((x) => x.side === 'below' && x.group === 'zone');
    let html = '';
    let placed = false;
    const nowRow = `<div class="lad-now"><span>Precio actual</span><strong>${fm(a.price)}</strong></div>`;
    for (const x of items) {
      if (!placed && x.price < a.price) {
        html += nowRow;
        placed = true;
      }
      const k = x.group === 'zone' || x.group === 'intraday' ? x.kind : x.group;
      const dots = x.strength ? `<span class="dots" title="Fuerza ${x.strength} de 3">${'●'.repeat(x.strength)}${'○'.repeat(3 - x.strength)}</span>` : '';
      const key = x === nearAbove || x === nearBelow ? ' key' : '';
      html += `<div class="lad-row g-${k}${key}" title="${GROUP_LABEL[x.group]}"><span class="lad-lbl">${esc(x.label)}${dots}</span><span class="lad-p">${fm(x.price)}</span><span class="lad-d ${x.dist >= 0 ? 'pos' : 'neg'}">${fp(x.dist)}</span></div>`;
    }
    if (!placed) html += nowRow;
    html += hidden || showAllLevels ? `<button class="btn sm lad-more" id="ladMore">${showAllLevels ? 'Ver solo los cercanos' : `Ver los ${hidden} niveles más lejanos`}</button>` : '';
    $('#anLadder').innerHTML = html;
  }

  function chip(text, tone) {
    return `<span class="an-chip ${tone || ''}">${text}</span>`;
  }
  function renderIndicators() {
    const a = cur.a;
    const rows = [];
    if (a.rsi != null) {
      const t = a.rsi >= 70 ? chip('Sobrecompra', 'warn') : a.rsi <= 30 ? chip('Sobreventa', 'warn') : a.rsi >= 55 ? chip('Impulso comprador', 'up') : a.rsi <= 45 ? chip('Impulso vendedor', 'down') : chip('Neutral');
      rows.push(`<div class="ind"><span>RSI (14)</span><b>${fnum(a.rsi, 1)}</b>${t}<span class="rsi-bar"><i style="left:${a.rsi.toFixed(1)}%"></i></span></div>`);
    }
    if (a.macd.hist != null)
      rows.push(
        `<div class="ind"><span>MACD (12, 26, 9)</span><b>${fnum(a.macd.line, 3)}</b>${a.macd.line > a.macd.signal ? chip('Sobre la señal', 'up') : chip('Bajo la señal', 'down')}${
          a.macd.cross ? `<small class="muted">Cruce ${a.macd.cross.dir === 'up' ? 'al alza' : 'a la baja'} hace ${a.macd.cross.ago} ses.</small>` : ''
        }</div>`
      );
    for (const n of [20, 50, 200]) {
      const v = a.sma[n];
      if (v == null) continue;
      rows.push(`<div class="ind"><span>Media ${n} sesiones</span><b>${fm(v)}</b>${a.price >= v ? chip('Precio encima ' + fp(a.price / v - 1), 'up') : chip('Precio debajo ' + fp(a.price / v - 1), 'down')}</div>`);
    }
    if (a.day.vwap) rows.push(`<div class="ind"><span>VWAP de la sesión</span><b>${fm(a.day.vwap)}</b>${a.price >= a.day.vwap ? chip('Encima', 'up') : chip('Debajo', 'down')}</div>`);
    if (a.bb.up != null)
      rows.push(
        `<div class="ind"><span>Bandas de Bollinger (20, 2)</span><b>${fm(a.bb.lo)} – ${fm(a.bb.up)}</b>${
          a.bb.widthRank <= 0.15 ? chip('Muy estrechas', 'warn') : a.bb.widthRank >= 0.85 ? chip('Muy abiertas', 'warn') : chip(`Posición ${fnum((a.bb.pctB || 0) * 100)} %`)
        }</div>`
      );
    const t = a.trend;
    const tone = (x) => (x === 'alcista' ? 'up' : x === 'bajista' ? 'down' : '');
    rows.push(`<div class="ind"><span>Tendencia</span><b></b>${chip('Corto: ' + (t.short || '—'), tone(t.short))}${chip('Largo: ' + (t.long || '—'), tone(t.long))}</div>`);
    if (t.cross) rows.push(`<div class="ind"><span>Cruce 50/200</span><b></b>${chip(t.cross.type === 'golden' ? 'Cruce dorado' : 'Cruce de la muerte', t.cross.type === 'golden' ? 'up' : 'down')}<small class="muted">hace ${t.cross.ago} sesiones</small></div>`);
    const pf = a.perf;
    rows.push(`<div class="ind perf"><span>Rentabilidad</span>${[['5 ses.', pf.d5], ['1 mes', pf.d20], ['3 meses', pf.d60], ['Año', pf.ytd], ['12 meses', pf.d250]]
      .filter(([, v]) => v != null)
      .map(([k, v]) => `<em><small>${k}</small><b class="${v >= 0 ? 'pos' : 'neg'}">${fp(v)}</b></em>`)
      .join('')}</div>`);
    $('#anInd').innerHTML = rows.join('');
  }

  function renderPivots() {
    const a = cur.a;
    const p = a.pivots;
    const keys = ['R3', 'R2', 'R1', 'P', 'S1', 'S2', 'S3'];
    const name = { P: 'Pivote central' };
    let placed = false;
    let html = '';
    for (const k of keys) {
      if (!placed && p[k] < a.price) {
        html += `<tr class="piv-now"><td>Precio actual</td><td class="num">${fm(a.price)}</td><td></td></tr>`;
        placed = true;
      }
      html += `<tr class="${k[0] === 'R' ? 'r' : k[0] === 'S' ? 's' : 'p'}"><td>${name[k] || k}</td><td class="num">${fm(p[k])}</td><td class="num ${p[k] >= a.price ? 'pos' : 'neg'}">${fp(p[k] / a.price - 1)}</td></tr>`;
    }
    if (!placed) html += `<tr class="piv-now"><td>Precio actual</td><td class="num">${fm(a.price)}</td><td></td></tr>`;
    const d = p.from.split('-').reverse().join('/');
    $('#anPiv').innerHTML = `<table class="data piv">${html}</table><p class="muted small">${
      p.basis === 'next' ? 'Para la próxima sesión' : 'Para la sesión de hoy'
    }, calculados con el máximo, mínimo y cierre del ${d}. Muchos operadores intradía los usan como referencia.</p>`;
  }

  function renderPosition() {
    const card = $('#anPosCard');
    const p = position();
    const a = cur.a;
    if (!p) {
      card.querySelector('#anPos').innerHTML = `<p class="muted small">${cur.demo ? 'Modo demostración.' : 'No tienes este valor en cartera.'} Si lo compras y lo apuntas en «+ Añadir → Operación de bolsa», aquí verás tu precio medio y tu stop-loss sobre los niveles.</p>
        <div class="an-refs"><span class="muted small">Referencias de volatilidad desde el precio actual</span>
        <div><span>−1 ATR</span><b>${fm(a.price - a.atr)}</b></div><div><span>−2 ATR</span><b>${fm(a.price - 2 * a.atr)}</b></div><div><span>+1 ATR</span><b>${fm(a.price + a.atr)}</b></div></div>`;
      return;
    }
    const pnl = (a.price - p.avg) * p.qty;
    const sup = a.zones.sup;
    const stopHtml = p.stop
      ? (() => {
          const d = p.stop / a.price - 1;
          const res = (p.stop - p.avg) * p.qty;
          const near = Math.abs(a.price - p.stop) < a.atr * 0.5;
          return `<div class="an-stop ${near ? 'near' : ''}"><div><span>Distancia al stop</span><b>${fp(d)}</b><small>${fnum(Math.abs(a.price - p.stop) / a.atr, 1)} × ATR</small></div><div><span>Si salta</span><b class="${res >= 0 ? 'pos' : 'neg'}">${fm(res, true)}</b><small>sin comisiones</small></div></div>${
            near ? '<p class="an-warn">El precio está a menos de medio ATR de tu stop: un movimiento normal del día podría activarlo.</p>' : ''
          }`;
        })()
      : '';
    card.querySelector('#anPos').innerHTML = `
      <div class="side-grid">
        <div><span>Acciones</span><strong>${fnum(p.qty, 4)}</strong></div>
        <div><span>Precio medio</span><strong>${fm(p.avg)}</strong></div>
        <div><span>Ganancia / pérdida</span><strong class="${pnl >= 0 ? 'pos' : 'neg'}">${fm(pnl, true)}<br /><small>${fp(a.price / p.avg - 1)}</small></strong></div>
      </div>
      <form class="an-stop-form" id="anStopForm">
        <label class="field">Tu stop-loss<input type="number" name="stop" step="any" min="0" value="${p.stop ?? ''}" placeholder="Sin stop" /></label>
        <button class="btn sm" type="submit">Guardar</button>${p.stop ? '<button class="btn sm" type="button" id="anStopClear">Quitar</button>' : ''}
      </form>
      ${stopHtml}
      <div class="an-refs"><span class="muted small">Referencias por debajo del precio (solo datos)</span>
        <div><span>−1 ATR</span><b>${fm(a.price - a.atr)}</b></div>
        <div><span>−2 ATR</span><b>${fm(a.price - 2 * a.atr)}</b></div>
        ${sup[0] ? `<div><span>Soporte 1</span><b>${fm(sup[0].price)}</b></div>` : ''}
        ${sup[1] ? `<div><span>Soporte 2</span><b>${fm(sup[1].price)}</b></div>` : ''}
      </div>
      <p class="muted small">El stop solo se guarda aquí para verlo en el gráfico: no envía ninguna orden a tu bróker.</p>`;
  }

  function renderText() {
    const a = cur.a;
    const f = { money: (v, s) => fm(v, s), pct: (v, s) => fp(v, s), esc };
    const secs = L.narrative(a, cur.quote.symbol || cur.sym.symbol, f, position(), marketOpen());
    $('#anText').innerHTML = secs.map((s) => `<section><h4>${esc(s.title)}</h4><div>${s.body}</div></section>`).join('');
    const ai = A.ai();
    $('#anAiBtn').classList.toggle('hidden', !(ai && ai.key));
    const q = cur.quote;
    $('#anFoot').innerHTML = `Datos de <a href="https://twelvedata.com" target="_blank" rel="noopener">Twelve Data</a>${
      cur.liveSrc === 'Finnhub' ? ' y precio en directo de Finnhub' : ''
    }. Velas diarias: ${cur.daily.length} · velas de 5 min: ${cur.intraday.length}${cur.intradayError ? ' (no disponibles: ' + esc(cur.intradayError) + ')' : ''}. Horas del gráfico intradía en tu hora local. Moneda: ${esc(q.currency || '')}. Las zonas se calculan con máximos y mínimos locales agrupados; son orientativas.`;
  }

  // ---------- Gráfico ----------
  let chart = null;
  let candle = null;
  let volS = null;
  const lineS = {};
  let priceLines = [];
  let chartMode = null;

  function themeOpts() {
    return {
      layout: { background: { type: 'solid', color: css('--surface-1') || '#fff' }, textColor: css('--text-secondary'), fontFamily: getComputedStyle(document.body).fontFamily, fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } },
      rightPriceScale: { borderColor: css('--axis') },
      timeScale: { borderColor: css('--axis') },
      crosshair: { mode: 0 },
    };
  }

  function ensureChart() {
    if (chart || !window.LightweightCharts) return !!chart;
    const LW = window.LightweightCharts;
    const el = $('#anChart');
    el.innerHTML = '';
    chart = LW.createChart(el, {
      autoSize: true,
      ...themeOpts(),
      localization: { locale: 'es-ES', priceFormatter: (p) => fnum(p, dec(p)) },
      handleScale: { axisPressedMouseMove: { time: true, price: true } },
    });
    candle = chart.addSeries(LW.CandlestickSeries, {
      upColor: css('--good'),
      downColor: css('--bad'),
      borderVisible: false,
      wickUpColor: css('--good'),
      wickDownColor: css('--bad'),
    });
    candle.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.22 } });
    volS = chart.addSeries(LW.HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    const mk = (color, style = 0, width = 2) =>
      chart.addSeries(LW.LineSeries, { color, lineWidth: width, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    lineS.sma20 = mk('#2a78d6');
    lineS.sma50 = mk('#eb6834');
    lineS.sma200 = mk('#8b5cf6');
    lineS.vwap = mk('#d4a017', 2, 2);
    chart.subscribeCrosshairMove(onCrosshair);
    chart.subscribeClick((p) => {
      if (!drawing || !p || !p.point || !cur) return;
      const price = candle.coordinateToPrice(p.point.y);
      if (!(price > 0)) return;
      const r = Math.round(price * (dec(price) === 4 ? 10000 : 100)) / (dec(price) === 4 ? 10000 : 100);
      setMyLines([...myLines(), { id: uid(), price: r, note: '' }]);
      setDrawing(false);
      refreshAfterEdit();
      A.toast(`Línea añadida en ${fm(r)}`);
    });
    return true;
  }

  function onCrosshair(p) {
    const el = $('#anOhlc');
    if (!el || !cur) return;
    const d = p && p.seriesData && candle ? p.seriesData.get(candle) : null;
    const bs = barsFor(view().mode);
    const b = d || bs[bs.length - 1];
    if (!b) return (el.innerHTML = '');
    const c = b.close ?? b.c;
    const o = b.open ?? b.o;
    el.innerHTML = `A <b>${fnum(o, dec(o))}</b> · Máx <b>${fnum(b.high ?? b.h, dec(c))}</b> · Mín <b>${fnum(b.low ?? b.l, dec(c))}</b> · C <b class="${c >= o ? 'pos' : 'neg'}">${fnum(c, dec(c))}</b>`;
  }

  function barsFor(mode) {
    if (!cur) return [];
    if (mode === 'intra') return cur.intraday.length ? cur.intraday : cur.daily;
    if (mode === 'h1') return cur.h1 && cur.h1.length ? cur.h1 : cur.daily;
    if (mode === 'weekly') return cur.weekly && cur.weekly.length ? cur.weekly : cur.daily;
    return cur.daily;
  }
  /** Modo efectivo (si faltan datos de un marco, se cae al diario). */
  function effMode() {
    const m = view().mode;
    if (m === 'intra' && !cur.intraday.length) return 'daily';
    if ((m === 'h1' || m === 'weekly') && !(cur[m] && cur[m].length)) return 'daily';
    return m;
  }
  async function ensureFrame(mode) {
    const M = MODES[mode];
    if (!M || !M.interval || mode === 'intra' || !cur) return;
    if (cur[mode] && cur[mode].length && Date.now() - (cur[mode + 'At'] || 0) < 10 * 60000) return;
    const c = cur;
    $('#anOhlc').textContent = `Cargando velas de ${M.label.toLowerCase()}…`;
    try {
      const j = await td('time_series', { symbol: c.sym.symbol, exchange: c.sym.exchange, interval: M.interval, outputsize: M.size, order: 'asc' }, c.demo ? DEMO : undefined);
      c[mode] = parseSeries(j, M.intraday);
      c[mode + 'At'] = Date.now();
    } catch (e) {
      A.toast(e.message);
    }
  }

  function setChartData(resetRange) {
    if (!cur || !ensureChart()) {
      if (!window.LightweightCharts) $('#anChart').innerHTML = '<div class="chart-empty">No se ha podido cargar la librería del gráfico. Comprueba tu conexión.</div>';
      return;
    }
    const mode = effMode();
    const intra = mode === 'intra';
    const intraLike = mode === 'intra' || mode === 'h1';
    const bars = barsFor(mode);
    const g = css('--good');
    const r = css('--bad');
    chart.applyOptions({ timeScale: { timeVisible: intraLike, secondsVisible: false } });
    const p = cur.a.price;
    candle.applyOptions({ priceFormat: { type: 'price', precision: dec(p), minMove: dec(p) === 4 ? 0.0001 : 0.01 } });
    candle.setData(bars.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c })));
    volS.setData(bars.map((b) => ({ time: b.t, value: b.v || 0, color: (b.c >= b.o ? g : r) + '55' })));
    // Medias (diario) y VWAP (intradía)
    const show = view().show;
    const ser = (arr) => cur.daily.map((b, i) => (arr[i] != null ? { time: b.t, value: arr[i] } : { time: b.t })).filter((x) => x.value != null);
    const daily = mode === 'daily';
    const s = cur.a.series;
    lineS.sma20.setData(daily && show.avg ? ser(s.sma20) : []);
    lineS.sma50.setData(daily && show.avg ? ser(s.sma50) : []);
    lineS.sma200.setData(daily && show.avg ? ser(s.sma200) : []);
    lineS.vwap.setData(intra && show.avg ? vwapSeries(cur.intraday) : []);
    if (resetRange || chartMode !== mode) {
      const n = bars.length;
      const want = intra ? Math.min(n, sessionsBars(cur.intraday, 2)) : Math.min(n, MODES[mode].visible || 130);
      chart.timeScale().setVisibleLogicalRange({ from: n - want - 0.5, to: n + (intraLike ? 6 : 3) });
      chartMode = mode;
    }
    lineSig = '';
    renderLines();
    renderLegend();
    onCrosshair(null);
  }

  function sessionsBars(ib, k) {
    const days = [...new Set(ib.map((b) => b.d))];
    const keep = days.slice(-k);
    return ib.filter((b) => keep.includes(b.d)).length;
  }

  function vwapSeries(ib) {
    const out = [];
    let day = null;
    let pv = 0;
    let vv = 0;
    for (const b of ib) {
      if (b.d !== day) {
        day = b.d;
        pv = 0;
        vv = 0;
      }
      pv += ((b.h + b.l + b.c) / 3) * (b.v || 0);
      vv += b.v || 0;
      if (vv > 0) out.push({ time: b.t, value: pv / vv });
    }
    return out;
  }

  function updateChartLive() {
    if (!chart || !cur) return;
    const bs = barsFor(effMode());
    const b = bs[bs.length - 1];
    if (!b) return;
    try {
      candle.update({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c });
    } catch (e) {
      /* vela fuera de orden: se repinta en la próxima recarga */
    }
    onCrosshair(null);
  }

  const LS = { solid: 0, dotted: 1, dashed: 2, large: 3 };
  function renderLines() {
    if (!chart || !cur) return;
    const a = cur.a;
    const show = view().show;
    const m = effMode();
    const intra = m === 'intra' || m === 'h1';
    // En el diario y el semanal se omiten los niveles que solo tienen sentido dentro del día
    const want = a.ladder.filter(
      (x) =>
        show[x.group] &&
        !(x.group === 'avg' && /Media/.test(x.label)) &&
        !(!intra && (x.group === 'avg' || x.group === 'intraday' || (x.group === 'day' && x.label !== 'Cierre anterior')))
    );
    const sig = want.map((x) => x.label + x.price.toFixed(4)).join('|') + css('--good');
    if (sig === lineSig) return;
    lineSig = sig;
    priceLines.forEach((pl) => candle.removePriceLine(pl));
    priceLines = [];
    const col = {
      res: css('--bad'),
      sup: css('--good'),
      day: css('--text-muted'),
      pivot: '#8b8a84',
      avg: '#d4a017',
      range: '#6b7280',
      round: '#9ca3af',
      avgMine: css('--series-1'),
      stop: '#eb6834',
    };
    for (const x of want) {
      let color = col[x.group] || col.day;
      let style = LS.dashed;
      let width = 1;
      let title = x.label;
      if (x.group === 'zone' || x.group === 'intraday') {
        color = col[x.kind];
        width = x.group === 'zone' ? Math.min(3, x.strength) : 1;
        style = x.group === 'zone' ? LS.solid : LS.dotted;
        title = (x.kind === 'res' ? 'R' : 'S') + (x.group === 'zone' ? x.label.replace(/\D/g, '') : ' intradía');
      } else if (x.group === 'pivot') {
        style = LS.dotted;
        title = x.label === 'Pivote central' ? 'Pivote' : x.label.replace('Pivote ', 'Piv. ');
      } else if (x.group === 'mine') {
        color = /stop/.test(x.label) ? col.stop : col.avgMine;
        style = LS.solid;
        width = 2;
        title = /stop/.test(x.label) ? 'Stop' : 'Precio medio';
      } else if (x.group === 'day') {
        title = { 'Cierre anterior': 'Cierre ant.', 'Apertura de hoy': 'Apertura', 'Máximo del día': 'Máx. día', 'Mínimo del día': 'Mín. día', 'Máximo sesión anterior': 'Máx. ayer', 'Mínimo sesión anterior': 'Mín. ayer' }[x.label] || x.label;
        style = x.label === 'Cierre anterior' ? LS.solid : LS.dashed;
      } else if (x.group === 'avg') title = 'VWAP';
      else if (x.group === 'drawn') {
        color = DRAWN;
        style = LS.dashed;
        width = 2;
        title = x.label === 'Tu línea' ? 'Mi línea' : x.label;
      }
      priceLines.push(candle.createPriceLine({ price: x.price, color, lineWidth: width, lineStyle: style, axisLabelVisible: true, title }));
    }
  }

  function renderLegend() {
    const show = view().show;
    const em = cur ? effMode() : 'daily';
    const intra = em === 'intra';
    $('#anToggles').innerHTML = Object.entries(GROUPS)
      .map(([k, g]) => `<label><input type="checkbox" data-group="${k}" ${show[k] ? 'checked' : ''} /><span>${g.label}</span></label>`)
      .join('');
    $('#anLegend').innerHTML = show.avg
      ? intra
        ? '<span><i style="background:#d4a017"></i>VWAP de cada sesión</span>'
        : em === 'daily'
          ? '<span><i style="background:#2a78d6"></i>Media 20</span><span><i style="background:#eb6834"></i>Media 50</span><span><i style="background:#8b5cf6"></i>Media 200</span>'
          : '<span class="muted">Las medias se dibujan en el gráfico diario</span>'
      : '';
    document.querySelectorAll('#anModes [data-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === em);
      if (b.dataset.mode === 'intra') b.disabled = !(cur && cur.intraday.length);
    });
  }

  function applyTheme() {
    if (!chart) return;
    chart.applyOptions(themeOpts());
    candle.applyOptions({ upColor: css('--good'), downColor: css('--bad'), wickUpColor: css('--good'), wickDownColor: css('--bad') });
    if (cur) setChartData(false);
  }
  new MutationObserver(() => setTimeout(applyTheme, 30)).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => setTimeout(applyTheme, 30));

  // ---------- IA (Gemini, opcional) ----------
  async function aiExplain() {
    const ai = A.ai();
    if (!ai || !ai.key || !cur) return;
    const a = cur.a;
    const out = $('#anAi');
    const btn = $('#anAiBtn');
    btn.disabled = true;
    out.innerHTML = '<div class="an-loading"><div class="spinner"></div><span class="muted small">Gemini está redactando la explicación…</span></div>';
    const r2 = (v) => (v == null ? null : Math.round(v * 10000) / 10000);
    const data = {
      ticker: cur.quote.symbol,
      nombre: cur.quote.name,
      moneda: cur.quote.currency,
      mercado_abierto: marketOpen(),
      precio: r2(a.price),
      cierre_anterior: r2(a.prevClose),
      variacion_pct: r2(a.changePct * 100),
      sesion: { apertura: r2(a.day.open), maximo: r2(a.day.high), minimo: r2(a.day.low), vwap: r2(a.day.vwap), volumen_relativo: r2(a.volume.rel) },
      atr: r2(a.atr),
      rsi14: r2(a.rsi),
      macd: { linea: r2(a.macd.line), senal: r2(a.macd.signal) },
      medias: { sma20: r2(a.sma[20]), sma50: r2(a.sma[50]), sma200: r2(a.sma[200]) },
      tendencia: a.trend,
      resistencias: a.zones.res.map((z) => ({ precio: r2(z.price), fuerza: z.strength, reacciones: z.touches })),
      soportes: a.zones.sup.map((z) => ({ precio: r2(z.price), fuerza: z.strength, reacciones: z.touches })),
      pivotes: Object.fromEntries(['P', 'R1', 'R2', 'S1', 'S2'].map((k) => [k, r2(a.pivots[k])])),
      rango_52_semanas: { max: r2(a.w52.high), min: r2(a.w52.low) },
      rentabilidad_pct: Object.fromEntries(Object.entries(a.perf).map(([k, v]) => [k, v == null ? null : r2(v * 100)])),
    };
    const prompt = `Eres un analista técnico que explica gráficos a un estudiante que empieza a invertir. Con estos datos calculados (no busques otros números ni los inventes), escribe en español una explicación clara de la situación técnica de ${data.ticker}.

Datos:
${JSON.stringify(data)}

Reglas:
- Describe, no recomiendes: nunca digas que compre, venda, mantenga ni dónde poner órdenes o stops.
- Usa solo los números de los datos y cítalos con su moneda.
- Estructura en Markdown con estos apartados (### como título): «Lectura general», «Zonas que importan», «Qué dicen los indicadores», «Escenarios posibles» (alcista y bajista, en condicional) y «Conceptos de hoy» (explica en una o dos frases dos términos de los que aparezcan, como RSI, ATR, VWAP o pivote).
- Entre 250 y 400 palabras. Frases cortas.`;
    try {
      let text = null;
      let lastErr = '';
      for (const model of A.modelsToTry()) {
        const r = await fetch(`${A.geminiApi}/models/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': ai.key },
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }] }),
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok) {
          const c = (d.candidates || [])[0];
          text = c && c.content && (c.content.parts || []).map((p) => p.text || '').join('');
          if (text) break;
        }
        lastErr = (d.error && d.error.message) || `Error ${r.status}`;
        if (![429, 404, 500, 503].includes(r.status)) break;
      }
      if (!text) throw new Error(lastErr || 'Gemini no ha devuelto texto.');
      out.innerHTML = `<div class="an-ai"><div class="an-ai-head">✨ Explicación de Gemini <span class="muted small">a partir de los datos calculados · puede contener errores</span></div>${A.mdToHtml(text, [])}</div>`;
    } catch (e) {
      out.innerHTML = `<p class="neg small">${esc(e.message)}</p>`;
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- Eventos ----------
  $('#anForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = e.target.q.value.trim();
    if (v) load(v);
  });
  $('#anChips').addEventListener('change', (e) => {
    if (e.target.name === 'anSym') load(e.target.value);
  });
  $('#anModes').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b || b.disabled || !cur) return;
    view().mode = b.dataset.mode;
    A.save();
    await ensureFrame(b.dataset.mode);
    setChartData(true);
  });
  $('#anDrawBtn').addEventListener('click', () => setDrawing(!drawing));

  // Mis líneas
  $('#anLForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!cur || cur.demo) return;
    const v = parseFloat(String(e.target.price.value).replace(',', '.'));
    if (!(v > 0)) return;
    setMyLines([...myLines(), { id: uid(), price: v, note: e.target.note.value.trim().slice(0, 40) }]);
    e.target.reset();
    refreshAfterEdit();
  });
  $('#anLList').addEventListener('click', (e) => {
    const d = e.target.closest('[data-ldel]');
    if (!d) return;
    setMyLines(myLines().filter((x) => x.id !== d.dataset.ldel));
    refreshAfterEdit();
  });
  $('#anLList').addEventListener('change', (e) => {
    const id = e.target.dataset.lnote;
    if (!id) return;
    setMyLines(myLines().map((x) => (x.id === id ? { ...x, note: e.target.value.trim().slice(0, 40) } : x)));
    refreshAfterEdit();
  });

  // Diario
  $('#anJForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!cur || cur.demo) return;
    const text = e.target.text.value.trim();
    if (!text) return;
    const price = parseFloat(String(e.target.price.value).replace(',', '.'));
    S().journal = S().journal || {};
    S().journal[cur.sym.key] = [{ id: uid(), at: Date.now(), kind: e.target.kind.value, text: text.slice(0, 2000), price: price > 0 ? price : cur.a.price }, ...journal()];
    A.save();
    e.target.text.value = '';
    renderJournal();
    A.toast('Entrada guardada en el diario');
  });
  $('#anJList').addEventListener('click', (e) => {
    const d = e.target.closest('[data-jdel]');
    if (!d) return;
    const list = journal().filter((x) => x.id !== d.dataset.jdel);
    if (list.length) S().journal[cur.sym.key] = list;
    else delete S().journal[cur.sym.key];
    A.save();
    renderJournal();
  });

  // Lista de seguimiento
  $('#anWatchBtn').addEventListener('click', () => {
    if (!cur || cur.demo) return;
    const w = watchList();
    const k = cur.sym.key;
    const i = w.indexOf(k);
    if (i >= 0) w.splice(i, 1);
    else w.push(k);
    A.save();
    renderChips(k);
    renderWatch();
    refreshWatch();
    A.toast(i >= 0 ? `${k} ya no está en tu lista de seguimiento` : `${k} añadido a tu lista de seguimiento`);
  });
  $('#anWatch').addEventListener('click', (e) => {
    const del = e.target.closest('[data-wdel]');
    if (del) {
      e.stopPropagation();
      const w = watchList();
      const i = w.indexOf(del.dataset.wdel);
      if (i >= 0) w.splice(i, 1);
      A.save();
      renderWatch();
      renderChips(cur && cur.sym.key);
      return;
    }
    const row = e.target.closest('[data-wload]');
    if (row) load(row.dataset.wload);
  });
  $('#anToggles').addEventListener('change', (e) => {
    const g = e.target.dataset.group;
    if (!g) return;
    view().show[g] = e.target.checked;
    A.save();
    setChartData(false);
  });
  $('#anLadder').addEventListener('click', (e) => {
    if (e.target.id === 'ladMore') {
      showAllLevels = !showAllLevels;
      renderLadder();
    }
  });
  $('#anPosCard').addEventListener('submit', (e) => {
    if (e.target.id !== 'anStopForm') return;
    e.preventDefault();
    const p = position();
    if (!p) return;
    const v = parseFloat(String(e.target.stop.value).replace(',', '.'));
    S().stops = S().stops || {};
    if (v > 0) S().stops[p.ticker] = v;
    else delete S().stops[p.ticker];
    A.save();
    compute();
    lineSig = '';
    renderAll();
    A.toast(v > 0 ? 'Stop-loss guardado' : 'Stop-loss quitado');
  });
  $('#anPosCard').addEventListener('click', (e) => {
    if (e.target.id !== 'anStopClear') return;
    const p = position();
    if (!p || !S().stops) return;
    delete S().stops[p.ticker];
    A.save();
    compute();
    lineSig = '';
    renderAll();
    A.toast('Stop-loss quitado');
  });
  $('#anAiBtn').addEventListener('click', aiExplain);
  $('#anDemo').addEventListener('click', () => load('AAPL', { demo: true }));
  $('#anKeyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const k = e.target.key.value.trim();
    if (!k) return;
    const st = $('#anKeyMsg');
    st.textContent = 'Comprobando la clave…';
    try {
      await td('api_usage', {}, k);
      S().td = { key: k };
      A.save();
      window.GAnalysis.renderSettings();
      st.textContent = '';
      load(S().anLast || defaultTicker() || 'AAPL');
    } catch (err) {
      st.innerHTML = `<span class="neg">${esc(err.message)}</span>`;
    }
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-analyze]');
    if (!b) return;
    e.preventDefault();
    A.showTab('analisis');
    load(b.dataset.analyze);
  });

  // Ajustes: clave de Twelve Data
  const keyEl = $('#tdKey');
  keyEl.addEventListener('change', () => {
    S().td = { key: keyEl.value.trim() };
    A.save();
    cache.clear();
    $('#tdStatus').textContent = S().td.key ? 'Clave guardada. Pulsa «Comprobar» para ver tu consumo.' : 'Clave eliminada.';
  });
  $('#tdTest').addEventListener('click', async () => {
    const st = $('#tdStatus');
    if (!tdKey()) return (st.textContent = 'Primero pega tu clave.');
    st.textContent = 'Comprobando…';
    try {
      const u = await td('api_usage', {});
      st.innerHTML = `<span class="pos">✓ Clave correcta.</span> Plan ${esc(u.plan_category || u.plan || 'gratuito')}: ${fnum(u.daily_usage ?? u.current_usage)} de ${fnum(u.plan_daily_limit ?? u.plan_limit)} consultas usadas hoy.`;
    } catch (err) {
      st.innerHTML = `<span class="neg">${esc(err.message)}</span>`;
    }
  });

  function defaultTicker() {
    const t = A.tickers();
    return t.open[0] || null;
  }

  // ---------- API pública ----------
  window.GAnalysis = {
    show() {
      visible = true;
      renderChips(cur && cur.sym.key);
      if (!tdKey() && !(cur && cur.demo)) {
        renderSetup();
      } else if (!cur && !loading) {
        const t = S().anLast || defaultTicker();
        if (t) load(t);
        else $('#anMsg').innerHTML = '<div class="card muted">Escribe un ticker arriba para ver sus zonas en directo (por ejemplo, AFRM, NVDA o SAN.MC).</div>';
      }
      refreshWatch();
      if (!liveTimer) liveTimer = setInterval(liveTick, 2000);
    },
    hide() {
      visible = false;
      if (liveTimer) clearInterval(liveTimer);
      liveTimer = null;
    },
    renderSettings() {
      if (document.activeElement !== keyEl) keyEl.value = tdKey();
    },
    open: load,
  };
})();
