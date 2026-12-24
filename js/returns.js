/*
 * gfinanzas — pestaña «Rentabilidad»
 * Rentabilidad real de la cartera (TWR y TIR), comparación con un índice
 * metiendo el mismo dinero los mismos días, máxima caída y tabla por meses.
 */
(function () {
  'use strict';

  const A = window.GApp;
  const H = window.GHist;
  const P = window.GPerf;
  if (!A || !H || !P) return;
  const $ = (s, el = document) => el.querySelector(s);
  const esc = A.esc;

  const BENCH = [
    { sym: 'SPY', name: 'S&P 500', desc: 'las 500 mayores empresas de EE. UU.' },
    { sym: 'QQQ', name: 'Nasdaq 100', desc: 'las 100 mayores tecnológicas de EE. UU.' },
    { sym: 'URTH', name: 'MSCI World', desc: 'empresas grandes de países desarrollados' },
    { sym: 'VT', name: 'Bolsa mundial', desc: 'unas 9.000 empresas de todo el mundo' },
    { sym: 'VGK', name: 'Bolsa europea', desc: 'empresas grandes de Europa' },
  ];
  const PERIODS = [
    ['all', 'Todo'],
    ['1y', '1 año'],
    ['ytd', 'Este año'],
    ['6m', '6 meses'],
    ['3m', '3 meses'],
    ['1m', '1 mes'],
  ];
  const MONTHS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

  const S = () => A.state.settings;
  const cfg = () => {
    S().perf = S().perf || {};
    const c = S().perf;
    c.bench = c.bench || 'SPY';
    c.period = c.period || 'all';
    c.mode = c.mode || 'eur';
    return c;
  };
  const benchInfo = () => BENCH.find((b) => b.sym === cfg().bench) || BENCH[0];

  let series = null; // resultado de GPerf.build
  let sig = ''; // huella de operaciones + índice para saber si hay que recalcular
  let loading = false;
  let chart = null;
  let lastErr = null;
  let dataNotes = [];

  const fm = (v, sign) => A.money(v, { sign });
  const fp = (v, sign = true) => (v == null || !Number.isFinite(v) ? '—' : A.pct(v, sign));
  const fd = (d) => (d ? d.split('-').reverse().join('/') : '');
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const tone = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
  const pts = (v) => (Math.abs(v) * 100).toLocaleString('es-ES', { maximumFractionDigits: 1, minimumFractionDigits: 1 }) + ' puntos';

  function opsSig() {
    return JSON.stringify(A.state.ops.map((o) => [o.id, o.date, o.type, o.ticker, o.quantity, o.price, o.commission, o.currency])) + cfg().bench;
  }

  // ---------- Descarga y cálculo ----------
  async function load(force) {
    const ops = A.state.ops.filter((o) => ['compra', 'venta', 'dividendo'].includes(o.type));
    $('#rtBody').classList.toggle('hidden', !series);
    if (!ops.length) {
      $('#rtMsg').innerHTML = '<div class="card muted">Cuando apuntes operaciones verás aquí cuánto ha rendido tu dinero y cómo lo haces frente al mercado.</div>';
      $('#rtBody').classList.add('hidden');
      return;
    }
    if (!H.key()) {
      $('#rtMsg').innerHTML = `<div class="card rt-need"><h3>Hace falta la clave de Twelve Data</h3><p class="muted">Para reconstruir el valor de tu cartera día a día se descargan los precios históricos de cada valor y del índice. Es la misma clave gratuita que usa la pestaña Análisis.</p><button class="btn primary" data-goto="analisis">Configurarla en Análisis</button></div>`;
      $('#rtBody').classList.add('hidden');
      return;
    }
    const s = opsSig();
    if (!force && series && s === sig) {
      render();
      return;
    }
    if (loading) return;
    loading = true;
    lastErr = null;
    const base = A.fx().base || 'EUR';
    const sorted = ops.slice().sort((a, b) => (a.date < b.date ? -1 : 1));
    const first = sorted[0].date;
    const start = new Date(Date.parse(first) - 10 * 86400000).toISOString().slice(0, 10);
    const tickers = [...new Set(ops.filter((o) => o.type !== 'dividendo').map((o) => String(o.ticker).trim().toUpperCase()))].filter((t) => t && t !== 'RECOMPENSA');
    const ccys = [...new Set(ops.map((o) => o.currency || base).filter((c) => c !== base))];
    const b = benchInfo();
    const jobs = [
      ...tickers.map((t) => ({ kind: 'px', t, run: () => H.daily(A.symbolFor(t), start) })),
      { kind: 'bench', t: b.sym, run: () => H.daily(b.sym, start) },
    ];
    let done = 0;
    const total = jobs.length + ccys.length + 1;
    const progress = () => {
      const pct = Math.round((done / total) * 100);
      $('#rtMsg').innerHTML = `<div class="card an-loading"><div class="spinner"></div><div><strong>Reconstruyendo tu cartera día a día… ${done} de ${total}</strong><br /><span class="muted small">Se descargan los precios históricos de cada valor, del índice y del tipo de cambio. El plan gratuito permite 8 consultas por minuto, así que con muchos valores puede tardar un poco.</span><div class="rt-bar"><i style="width:${pct}%"></i></div></div></div>`;
    };
    progress();
    try {
      const prices = {};
      const notes = [];
      let bench = null;
      const res = await Promise.allSettled(
        jobs.map((j) =>
          j.run().finally(() => {
            done++;
            progress();
          })
        )
      );
      res.forEach((r, i) => {
        const j = jobs[i];
        if (r.status === 'fulfilled') {
          if (j.kind === 'px') prices[j.t] = r.value.bars;
          else bench = r.value;
        } else {
          if (r.reason && r.reason.daily) throw r.reason;
          if (r.reason && r.reason.code === 401) throw r.reason;
          if (j.kind === 'bench') notes.push(`No se ha podido descargar el índice (${esc(j.t)}): ${esc(r.reason.message)}`);
        }
      });
      const fxNeeded = [...new Set([...ccys, bench ? bench.ccy : 'USD'].filter((c) => c && c !== base))];
      const fx = {};
      const fxRes = await Promise.allSettled(
        fxNeeded.map((c) =>
          H.fxDaily(base, c, start).finally(() => {
            done++;
            progress();
          })
        )
      );
      fxRes.forEach((r, i) => {
        if (r.status === 'fulfilled') fx[fxNeeded[i]] = r.value;
        else notes.push(`Sin histórico de ${esc(base)}/${esc(fxNeeded[i])}: se usa el tipo de cambio actual de Ajustes.`);
      });
      done = total;
      // Precios de hoy que ya tiene la app (más recientes que el último cierre)
      const t0 = A.today();
      const current = {};
      for (const t of tickers) {
        const p = A.state.prices[t];
        if (p && p.price > 0 && p.date === t0) current[t] = p.price;
      }
      series = P.build({ ops, base, prices, fx, fxNow: A.fx().rates, bench: bench ? { bars: bench.bars, ccy: bench.ccy } : null, current, today: t0 });
      const miss = series.missing;
      if (miss.length) notes.push(`Sin precios históricos para ${miss.map(esc).join(', ')}: se valoran a su precio de compra, así que no suman ni restan rentabilidad hasta que se venden. Si cotizan fuera de EE. UU., indica su símbolo en Ajustes (por ejemplo, SAN.MC).`);
      if (series.clamped) notes.push(`En algún momento sacaste más dinero del que tendría la cartera del índice; se ha vendido todo lo que había en ella.`);
      dataNotes = notes;
      sig = s;
      $('#rtMsg').innerHTML = '';
      render();
    } catch (e) {
      lastErr = e;
      $('#rtMsg').innerHTML = `<div class="card an-error"><p class="neg"><strong>No se ha podido calcular la rentabilidad.</strong></p><p>${esc(e.message)}</p><button class="btn" id="rtRetry">Reintentar</button></div>`;
    } finally {
      loading = false;
    }
  }

  function startIndex() {
    const d = series.dates;
    const t0 = A.today();
    const back = (days) => new Date(Date.parse(t0) - days * 86400000).toISOString().slice(0, 10);
    const from = { all: null, '1y': back(365), ytd: t0.slice(0, 4) + '-01-01', '6m': back(182), '3m': back(91), '1m': back(30) }[cfg().period];
    if (!from) return 0;
    // Último día anterior al inicio (punto de partida del tramo)
    let i = d.findIndex((x) => x >= from);
    if (i < 0) return d.length - 1;
    return Math.max(0, i - 1);
  }

  // ---------- Pintado ----------
  function render() {
    if (!series || !series.dates.length) return;
    $('#rtBody').classList.remove('hidden');
    const c = cfg();
    $('#rtBench').value = c.bench;
    document.querySelectorAll('#rtPeriod button').forEach((b) => b.classList.toggle('active', b.dataset.p === c.period));
    document.querySelectorAll('#rtMode button').forEach((b) => b.classList.toggle('active', b.dataset.m === c.mode));
    const s = startIndex();
    const m = P.metrics(series, s);
    const b = benchInfo();
    const yrs = m.years;
    const irrShown = m.irr == null ? null : yrs >= 1 ? m.irr : Math.pow(1 + m.irr, yrs) - 1;
    const birrShown = m.benchIrr == null ? null : yrs >= 1 ? m.benchIrr : Math.pow(1 + m.benchIrr, yrs) - 1;
    const diff = m.twr - m.benchTwr;
    const diffEur = m.value - m.benchValue;
    const k = (label, value, sub, cl = '', extra = '') => `<div class="kpi ${extra}"><div class="label">${label}</div><div class="value ${cl}">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
    const since = s === 0 ? `desde tu primera compra (${fd(series.first)})` : `desde el ${fd(m.start)}`;
    $('#rtKpis').innerHTML = [
      k('Ganancia', fm(m.gain, true), `${since}, con dividendos`, tone(m.gain), 'hero'),
      k('Rentabilidad de tu dinero', fp(irrShown), yrs >= 1 ? 'TIR anual: cuenta cuándo metiste cada euro' : 'TIR del periodo: cuenta cuándo metiste cada euro', tone(irrShown)),
      k('Rentabilidad de tus valores', fp(m.twr), m.twrAnn != null ? `${fp(m.twrAnn)} al año · ponderada por tiempo` : 'Ponderada por tiempo: la que se compara con un índice', tone(m.twr)),
      series.hasBench ? k(`${esc(b.name)} en el mismo periodo`, fp(m.benchTwr), m.benchTwrAnn != null ? `${fp(m.benchTwrAnn)} al año` : `${esc(b.sym)}: ${esc(b.desc)}`, tone(m.benchTwr)) : '',
      series.hasBench
        ? k(
            'Tú frente al índice',
            `${diff >= 0 ? '+' : '−'}${pts(diff)}`,
            `Con tu mismo dinero en ${esc(b.sym)} tendrías ${fm(m.benchValue)}; tú tienes ${fm(m.value)}`,
            tone(diff)
          )
        : '',
      k('Máxima caída', fp(m.maxDrawdown), m.maxDrawdownAt ? `Lo peor, hasta el ${fd(m.maxDrawdownAt)}, desde el máximo anterior` : 'Sin caídas en el periodo', m.maxDrawdown < 0 ? 'neg' : ''),
    ].join('');
    // Titular
    const head = series.hasBench
      ? diff >= 0
        ? `Tus valores han rendido un ${fp(m.twr)} ${s === 0 ? 'desde que empezaste' : 'en este periodo'}, ${pts(diff)} más que el ${esc(b.name)}.`
        : `Tus valores han rendido un ${fp(m.twr)} ${s === 0 ? 'desde que empezaste' : 'en este periodo'}, ${pts(diff)} menos que el ${esc(b.name)}.`
      : `Tus valores han rendido un ${fp(m.twr)} ${s === 0 ? 'desde que empezaste' : 'en este periodo'}.`;
    $('#rtHead').innerHTML = head;
    drawChart(s, m);
    renderMonthly();
    $('#rtNotes').innerHTML =
      (dataNotes.length ? dataNotes.map((n) => `<li>${n}</li>`).join('') : '') +
      `<li>Precios históricos de cierre de Twelve Data. El valor de hoy usa los precios que tiene la app en Cartera${A.state.prices && Object.keys(A.state.prices).length ? '' : ' (si no hay, el último cierre)'}. Los importes están en ${esc(A.fx().base || 'EUR')} con el tipo de cambio de cada día.</li>`;
  }

  function hexA(hex, a) {
    const h = (hex || '').replace('#', '');
    if (h.length !== 6) return hex;
    const n = parseInt(h, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }

  function drawChart(s, m) {
    const cv = $('#rtChart');
    if (!window.Chart) return;
    if (chart) chart.destroy();
    const c = cfg();
    const xs = series.dates.slice(s).map((d) => Date.parse(d));
    const s1 = css('--series-1');
    const s2 = css('--series-2');
    const ink = css('--text-secondary');
    const grid = css('--grid');
    const muted = css('--text-muted');
    const b = benchInfo();
    const xy = (arr) => arr.map((y, i) => ({ x: xs[i], y }));
    let datasets;
    let yTick;
    if (c.mode === 'pct') {
      datasets = [
        { label: 'Tus valores', data: xy(m.idx.map((v) => v * 100)), borderColor: s1, backgroundColor: hexA(s1, 0.1), fill: 'origin', borderWidth: 2, pointRadius: 0, tension: 0.15 },
      ];
      if (series.hasBench) datasets.push({ label: `${b.name} (${b.sym})`, data: xy(m.bidx.map((v) => v * 100)), borderColor: s2, borderWidth: 2, pointRadius: 0, tension: 0.15 });
      yTick = (v) => (v > 0 ? '+' : '') + v.toLocaleString('es-ES', { maximumFractionDigits: 0 }) + ' %';
    } else {
      datasets = [
        { label: 'Valor de tu cartera', data: xy(series.value.slice(s)), borderColor: s1, backgroundColor: hexA(s1, 0.1), fill: 'origin', borderWidth: 2, pointRadius: 0, tension: 0.15 },
      ];
      if (series.hasBench) datasets.push({ label: `Mismo dinero en ${b.name}`, data: xy(series.bench.slice(s)), borderColor: s2, borderWidth: 2, pointRadius: 0, tension: 0.15 });
      datasets.push({ label: 'Dinero que has metido (neto)', data: xy(series.invested.slice(s)), borderColor: muted, borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0, stepped: 'before' });
      yTick = (v) => A.money(v, { decimals: 0 });
    }
    const span = xs[xs.length - 1] - xs[0];
    const dateTick = (v) => new Date(v).toLocaleDateString('es-ES', span < 100 * 86400000 ? { day: 'numeric', month: 'short' } : { month: 'short', year: '2-digit' });
    chart = new Chart(cv, {
      type: 'line',
      data: { datasets },
      options: {
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { position: 'top', align: 'end', labels: { boxWidth: 10, boxHeight: 10, useBorderRadius: true, borderRadius: 2, color: ink } },
          tooltip: {
            callbacks: {
              title: (it) => new Date(it[0].parsed.x).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' }),
              label: (it) => ` ${it.dataset.label}: ${c.mode === 'pct' ? yTick(it.parsed.y) : A.money(it.parsed.y)}`,
            },
          },
        },
        scales: {
          x: { type: 'linear', min: xs[0], max: xs[xs.length - 1], grid: { display: false }, ticks: { callback: dateTick, maxTicksLimit: 7 } },
          y: { grid: { color: grid }, border: { display: false }, ticks: { callback: yTick, maxTicksLimit: 6 } },
        },
      },
    });
  }

  function renderMonthly() {
    const mine = P.monthly(series, 'r');
    const bench = series.hasBench ? P.monthly(series, 'br') : {};
    const years = Object.keys(mine).sort().reverse();
    const cell = (v) => {
      if (v == null) return '<td class="rt-m empty"></td>';
      const a = Math.min(1, Math.abs(v) / 0.12);
      const col = v >= 0 ? css('--good') : css('--bad');
      return `<td class="rt-m" style="background:${hexA(col, 0.1 + a * 0.45)}">${(v * 100).toLocaleString('es-ES', { maximumFractionDigits: 1, minimumFractionDigits: 1 })}</td>`;
    };
    const b = benchInfo();
    $('#rtMonthly').innerHTML = `<table class="rt-table">
      <thead><tr><th></th>${MONTHS.map((m) => `<th>${m}</th>`).join('')}<th>Año</th>${series.hasBench ? `<th title="${esc(b.name)}">${esc(b.sym)}</th>` : ''}</tr></thead>
      <tbody>${years
        .map((y) => {
          const r = mine[y];
          const yb = bench[y];
          return `<tr><th>${y}</th>${MONTHS.map((_, i) => cell(r.months[i + 1])).join('')}<td class="rt-y ${tone(r.year)}">${fp(r.year)}</td>${
            series.hasBench ? `<td class="rt-y muted">${yb ? fp(yb.year) : '—'}</td>` : ''
          }</tr>`;
        })
        .join('')}</tbody></table>`;
  }

  // ---------- Eventos ----------
  $('#rtBench').innerHTML = BENCH.map((b) => `<option value="${b.sym}">${esc(b.name)} · ${b.sym}</option>`).join('');
  $('#rtPeriod').innerHTML = PERIODS.map(([k, l]) => `<button type="button" data-p="${k}">${l}</button>`).join('');
  $('#rtBench').addEventListener('change', (e) => {
    cfg().bench = e.target.value;
    A.save();
    load();
  });
  $('#rtPeriod').addEventListener('click', (e) => {
    const p = e.target.closest('[data-p]');
    if (!p) return;
    cfg().period = p.dataset.p;
    A.save();
    render();
  });
  $('#rtMode').addEventListener('click', (e) => {
    const m = e.target.closest('[data-m]');
    if (!m) return;
    cfg().mode = m.dataset.m;
    A.save();
    render();
  });
  $('#rtRefresh').addEventListener('click', () => load(true));
  document.addEventListener('click', (e) => {
    if (e.target.id === 'rtRetry') load(true);
  });
  new MutationObserver(() => series && setTimeout(render, 30)).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  window.GReturns = {
    show() {
      load();
    },
  };
})();
