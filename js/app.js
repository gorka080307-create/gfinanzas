/* gfinanzas — interfaz */
(function () {
  'use strict';

  const C = window.GCalc;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

  // ---------- Estado ----------
  const V = window.GVault;
  let state = emptyState();
  let session = null; // clave de cifrado en memoria mientras está desbloqueada
  let charts = {};
  let editingId = null;

  function emptyState() {
    return {
      version: 1,
      ops: [],
      prices: {},
      accounts: [],
      tx: [],
      settings: {
        currency: 'EUR',
        rates: {},
        tax: { mode: 'none', rate: 0 },
        autoLock: 10,
        budgets: {},
        categories: { gasto: [], ingreso: [] },
      },
      seq: 0,
    };
  }
  function normalize(s) {
    s = s || {};
    const e = emptyState();
    return { ...e, ...s, settings: { ...e.settings, ...(s.settings || {}) } };
  }
  function save() {
    if (!session) return;
    V.save(session, state).catch((e) => {
      console.error(e);
      toast('No se pudo guardar: el navegador no permite almacenamiento local.');
    });
  }

  // ---------- Impuestos (por defecto, 0 %) ----------
  const taxMode = () => (state.settings.tax && state.settings.tax.mode) || 'none';
  function taxFor(gain) {
    if (!(gain > 0)) return 0;
    const m = taxMode();
    if (m === 'irpf') return C.estimateSavingsTax(gain);
    if (m === 'custom') return (gain * C.num(state.settings.tax.rate)) / 100;
    return 0;
  }
  const taxLabel = () => (taxMode() === 'custom' ? `Impuestos (${numFmt(C.num(state.settings.tax.rate), 2)} %)` : 'Impuestos (IRPF aprox.)');

  // ---------- Utilidades ----------
  const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'CAD', 'JPY', 'SEK', 'DKK', 'NOK', 'HKD', 'AUD'];
  const base = () => state.settings.currency || 'EUR';
  const fxOpts = () => ({ base: base(), rates: state.settings.rates || {} });
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const today = () => {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  };
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function moneyFmt(v, opts) {
    return money(v, opts);
  }
  function money(v, opts = {}) {
    if (v == null || !Number.isFinite(v)) return '—';
    const f = new Intl.NumberFormat('es-ES', {
      style: 'currency',
      currency: opts.ccy || base(),
      useGrouping: 'always',
      minimumFractionDigits: opts.decimals ?? 2,
      maximumFractionDigits: opts.decimals ?? (Math.abs(v) < 10 && opts.precise ? 4 : 2),
    });
    const s = f.format(v);
    return opts.sign && v > 0 ? '+' + s : s;
  }
  const numFmt = (v, d = 4) =>
    v == null ? '—' : new Intl.NumberFormat('es-ES', { maximumFractionDigits: d, useGrouping: 'always' }).format(v);
  function pct(v, sign = true) {
    if (v == null || !Number.isFinite(v)) return '—';
    const s = new Intl.NumberFormat('es-ES', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
    return sign && v > 0 ? '+' + s : s;
  }
  const cls = (v) => (v == null ? '' : v > 0 ? 'pos' : v < 0 ? 'neg' : '');
  const fmtDate = (d) => (d ? d.split('-').reverse().join('/') : '—');
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 2600);
  }

  function download(name, content, type) {
    const blob = new Blob([content], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 100);
  }

  // ---------- Render principal ----------
  let pf, val;
  function render() {
    pf = C.computePortfolio(state.ops, fxOpts());
    // Ajuste manual de la ganancia realizada (Resumen → «Corregir»)
    const adj = Number(state.settings.realizedAdj) || 0;
    pf.totals.realizedCalc = pf.totals.realized;
    pf.totals.realizedAdj = adj;
    pf.totals.realized += adj;
    val = C.valuePositions(pf.positions, state.prices, fxOpts());
    const empty = state.ops.length === 0;
    $('#emptyState').classList.toggle('hidden', !empty);
    $('#dashboard').classList.toggle('hidden', empty);
    renderWarnings();
    renderKpis();
    renderPositions();
    renderSimTickers();
    renderOps();
    renderFiscal();
    renderDatalist();
    if (!empty) renderCharts();
    $('#currencySel').value = base();
    renderRates();
    renderTopTotal();
    renderQuoteSettings();
    renderSecuritySettings();
    renderWealth();
    renderAiSettings();
    if (window.GAnalysis) window.GAnalysis.renderSettings();
  }

  function renderWarnings() {
    const box = $('#warnings');
    const list = pf.warnings.filter((w) => w.type === 'sobreventa');
    box.innerHTML = list
      .map((w) => `<div class="alert"><span>⚠</span><span>${esc(w.msg)} Revisa tus operaciones.</span></div>`)
      .join('');
  }

  function kpi(label, value, sub, extra = '', valueCls = '') {
    return `<div class="kpi ${extra}"><div class="label">${label}</div><div class="value ${valueCls}">${value}</div>${
      sub ? `<div class="sub">${sub}</div>` : ''
    }</div>`;
  }

  function renderKpis() {
    const t = pf.totals;
    const unpriced = val.rows.filter((r) => r.price == null);
    const portfolioValue = val.value + unpriced.reduce((s, r) => s + r.costB, 0);
    const totalResult = val.unrealized + t.realized + t.dividends;
    const heroSub =
      val.rows.length === 0
        ? 'No tienes posiciones abiertas'
        : unpriced.length
        ? `${unpriced.length} valor${unpriced.length > 1 ? 'es' : ''} sin precio actual (se usa su coste). Añádelo en «Cartera».`
        : `${val.rows.length} posici${val.rows.length === 1 ? 'ón abierta' : 'ones abiertas'}`;
    $('#kpis').innerHTML = [
      kpi('Valor de la cartera', money(portfolioValue), heroSub, 'hero'),
      kpi('Capital invertido', money(t.invested), 'Coste de lo que tienes ahora (con comisiones)'),
      kpi(
        'Ganancia latente',
        money(val.unrealized, { sign: true }),
        val.costPriced > 0 ? pct(val.unrealizedPct) + ' sobre el coste' : 'Introduce precios actuales',
        '',
        cls(val.unrealized)
      ),
      kpi(
        'Ganancia realizada <button class="kpi-edit" type="button" id="realEditBtn">Corregir</button>',
        money(t.realized, { sign: true }),
        t.realizedAdj
          ? `Incluye un ajuste manual de ${money(t.realizedAdj, { sign: true })}`
          : `${pf.realized.length} venta${pf.realized.length === 1 ? '' : 's'}`,
        '',
        cls(t.realized)
      ),
      kpi('Dividendos netos', money(t.dividends), `${pf.dividends.length} cobro${pf.dividends.length === 1 ? '' : 's'}`),
      kpi('Comisiones pagadas', money(t.commissions), 'Compras + ventas'),
      kpi('Resultado total', money(totalResult, { sign: true }), 'Latente + realizada + dividendos', '', cls(totalResult)),
    ].join('');
  }

  // ---------- Cartera ----------
  function renderPositions() {
    const tbl = $('#positionsTable');
    if (!val.rows.length) {
      tbl.innerHTML = `<tbody><tr class="empty-row"><td>No tienes posiciones abiertas.</td></tr></tbody>`;
      return;
    }
    const maxW = Math.max(...val.rows.map((r) => r.weight));
    const rows = val.rows
      .map(
        (r) => `<tr>
        <td><button class="link-ticker" data-chart="${esc(r.ticker)}" title="Ver gráfico"><span class="ticker">${esc(r.ticker)}</span> 📈</button><button class="link-an" data-analyze="${esc(r.ticker)}" title="Ver soportes, resistencias e indicadores">Niveles</button><span class="sub">${esc(r.name) || 'desde ' + fmtDate(r.firstDate)}</span></td>
        <td class="num">${numFmt(r.qty)}</td>
        <td class="num">${money(r.avg, { precise: true, ccy: r.ccy })}</td>
        <td class="num">${money(r.cost, { ccy: r.ccy })}${r.ccy !== base() ? `<span class="sub">${money(r.costB)}</span>` : ''}</td>
        <td class="num"><input class="price-input" type="number" step="any" min="0" data-price="${esc(r.ticker)}" value="${
          r.price ?? ''
        }" placeholder="Precio" />${priceMeta(r.ticker)}</td>
        <td class="num">${money(r.value, { ccy: r.ccy })}</td>
        <td class="num ${cls(r.pnl)}">${money(r.pnl, { sign: true, ccy: r.ccy })}${
          r.ccy !== base() && r.pnlB != null ? `<span class="sub">${money(r.pnlB, { sign: true })}</span>` : ''
        }</td>
        <td class="num ${cls(r.pnl)}">${pct(r.pnlPct)}</td>
        <td class="num"><span class="weight-bar" style="width:${Math.max(2, (r.weight / maxW) * 50)}px"></span>${pct(r.weight, false)}</td>
      </tr>`
      )
      .join('');
    tbl.innerHTML = `<thead><tr>
        <th>Valor</th><th class="num">Acciones</th><th class="num">Precio medio</th><th class="num">Invertido</th>
        <th class="num">Precio actual</th><th class="num">Valor actual</th><th class="num">G/P €</th><th class="num">G/P %</th><th class="num">Peso</th>
      </tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr>
        <td>Total (${base()})</td><td></td><td></td><td class="num">${money(pf.totals.invested)}</td><td></td>
        <td class="num">${val.value ? money(val.value) : '—'}</td>
        <td class="num ${cls(val.unrealized)}">${val.costPriced ? money(val.unrealized, { sign: true }) : '—'}</td>
        <td class="num ${cls(val.unrealized)}">${val.costPriced ? pct(val.unrealizedPct) : '—'}</td><td></td>
      </tr></tfoot>`;
  }

  function priceMeta(t) {
    const p = state.prices[t];
    if (!p) return '<span class="price-meta">sin precio</span>';
    const when = p.ts ? new Date(p.ts) : null;
    const whenTxt = when
      ? when.toDateString() === new Date().toDateString()
        ? when.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
        : when.toLocaleDateString('es-ES')
      : fmtDate(p.date);
    const src = p.source === 'auto' ? 'auto' : p.source === 'manual' ? 'manual' : 'de tu operación';
    const chg = p.source === 'auto' && p.change != null ? ` · <span class="${cls(p.change)}">hoy ${pct(p.change)}</span>` : '';
    return `<span class="price-meta">${src} · ${whenTxt}${chg}</span>`;
  }

  // ---------- Barra superior: reloj y resultado total ----------
  // ---------- Estado de los mercados ----------
  let mktCache = null;
  function untilText(target, now) {
    const mins = Math.max(0, Math.round((target - now) / 60000));
    if (mins < 1) return 'menos de 1 min';
    if (mins < 60) return `${mins} min`;
    if (mins < 24 * 60) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return m ? `${h} h ${m} min` : `${h} h`;
    }
    return target.toLocaleDateString('es-ES', { weekday: 'short' }) + ' ' + target.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  }
  function renderMarkets() {
    if (!window.GMarkets) return;
    const now = new Date();
    if (!mktCache || now - mktCache.at > 30000 || mktCache.list.some((m) => m.next && now >= m.next)) {
      mktCache = { at: now, list: ['us', 'eu'].map((k) => GMarkets.status(k, now)) };
    }
    $('#markets').innerHTML = mktCache.list
      .map((m) => {
        const far = m.next && m.next - now >= 24 * 3600000;
        const when = m.next ? (far ? `${m.nextLabel} ${untilText(m.next, now)}` : `${m.nextLabel} en ${untilText(m.next, now)}`) : '';
        const at = m.next ? m.next.toLocaleString('es-ES', { weekday: 'long', hour: '2-digit', minute: '2-digit' }) : '';
        const title = `${m.name}: ${m.label}${m.early ? ' (sesión reducida hoy)' : ''}\n${m.note}\n${m.next ? `${m.nextLabel[0].toUpperCase() + m.nextLabel.slice(1)} el ${at} (tu hora)` : ''}`;
        return `<div class="mkt" data-state="${m.state}" title="${esc(title)}">
          <span class="dot"></span><span class="mn">${m.flag}<span class="mname"> ${m.name}</span></span>
          <span class="st">${m.label}${m.early && m.state !== 'closed' ? ' ½' : ''}</span><span class="nx">${when}</span>
        </div>`;
      })
      .join('');
  }

  function tickClock() {
    renderMarkets();
    const now = new Date();
    $('#clockTime').textContent = now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    $('#clockDate').textContent = now.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  }
  function renderTopTotal() {
    const w = $('#worthValue');
    if (!state.ops.length && !state.accounts.length) w.textContent = '—';
    else w.textContent = money(worthNow().total);
    const el = $('#totalValue');
    if (!state.ops.length) {
      el.textContent = '—';
      el.className = '';
      return;
    }
    const total = val.unrealized + pf.totals.realized + pf.totals.dividends;
    el.textContent = (total > 0 ? '▲ ' : total < 0 ? '▼ ' : '') + money(total, { sign: true });
    el.className = cls(total);
    $('#totalPill').title =
      `Latente (posiciones abiertas): ${money(val.unrealized, { sign: true })}\n` +
      `Realizada (ventas): ${money(pf.totals.realized, { sign: true })}\n` +
      `Dividendos netos: ${money(pf.totals.dividends, { sign: true })}` +
      (val.allPriced ? '' : '\n(Hay valores sin precio actual)');
  }

  // ---------- Precios automáticos (Finnhub) ----------
  const quoteKey = () => (state.settings.quote && state.settings.quote.key) || '';
  let refreshing = false;
  function setPriceStatus(html) {
    $('#priceStatus').innerHTML = html;
  }
  async function fetchQuote(symbol) {
    const url = `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(symbol)}&token=${encodeURIComponent(quoteKey())}`;
    const r = await fetch(url);
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error('clave'), { fatal: true });
    if (r.status === 429) throw Object.assign(new Error('límite'), { fatal: true, limit: true });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const q = await r.json();
    if (!q || !(q.c > 0)) return null;
    return { price: q.c, change: Number.isFinite(q.dp) ? q.dp / 100 : null, ts: q.t ? q.t * 1000 : Date.now() };
  }
  async function refreshPrices(force) {
    if (refreshing || !pf || !pf.positions.length) return;
    if (!quoteKey()) {
      setPriceStatus(
        'Para que los precios se busquen solos, añade tu clave gratuita de Finnhub en <a href="#datos" data-goto="datos">Datos → Ajustes</a>. Mientras tanto puedes escribirlos a mano.'
      );
      return;
    }
    refreshing = true;
    setPriceStatus('Buscando precios…');
    const tickers = [...new Set(pf.positions.map((p) => p.ticker))];
    const symbols = state.settings.symbols || {};
    const failed = [];
    let ok = 0;
    let skipped = 0;
    try {
      for (const t of tickers) {
        const cur = state.prices[t];
        if (!force && cur && cur.source === 'manual' && cur.date === today()) {
          skipped++;
          continue;
        }
        try {
          const q = await fetchQuote(symbols[t] || t);
          if (q) {
            state.prices[t] = { price: q.price, date: today(), ts: Date.now(), source: 'auto', change: q.change };
            ok++;
          } else failed.push(t);
        } catch (e) {
          if (e.fatal) throw e;
          failed.push(t);
        }
      }
      save();
      render();
      const time = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
      let msg = `Precios actualizados a las ${time}: ${ok} de ${tickers.length}.`;
      if (skipped) msg += ` ${skipped} con tu precio manual de hoy (pulsa «Actualizar precios» para sustituirlo).`;
      if (failed.length)
        msg += ` <span class="neg">No encontrado: ${failed.map(esc).join(', ')}.</span> Si cotiza fuera de EE. UU., indica su símbolo en <a href="#datos" data-goto="datos">Datos → Ajustes</a> o escribe el precio a mano.`;
      setPriceStatus(msg);
    } catch (e) {
      setPriceStatus(
        e.limit
          ? 'Finnhub ha limitado las consultas por un momento. Se reintentará en el próximo ciclo.'
          : '<span class="neg">La clave de Finnhub no es válida.</span> Revísala en <a href="#datos" data-goto="datos">Datos → Ajustes</a>.'
      );
    } finally {
      refreshing = false;
    }
  }

  // ---------- Tipo de cambio automático (BCE vía frankfurter.dev) ----------
  async function refreshFx() {
    if (state.settings.fxAuto === false) return;
    const need = [...new Set(state.ops.map((o) => o.currency || base()))].filter((c) => c !== base());
    if (!need.length) return;
    try {
      const r = await fetch(`https://api.frankfurter.dev/v1/latest?base=${base()}&symbols=${need.join(',')}`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const data = await r.json();
      let changed = false;
      for (const c of need) {
        const v = data.rates && data.rates[c];
        if (v > 0 && state.settings.rates[c] !== v) {
          state.settings.rates[c] = v;
          changed = true;
        }
      }
      state.settings.fxDate = data.date;
      save();
      if (changed) render();
      else renderRates();
    } catch (e) {
      console.warn('No se pudo actualizar el tipo de cambio', e);
    }
  }

  function renderQuoteSettings() {
    const key = $('#quoteKey');
    if (document.activeElement !== key) key.value = quoteKey();
    $('#fxAuto').checked = state.settings.fxAuto !== false;
    const box = $('#symbolsBox');
    const tickers = [...new Set(pf.positions.map((p) => p.ticker))];
    const symbols = state.settings.symbols || {};
    box.innerHTML = tickers.length
      ? `<p class="muted small" style="margin:12px 0 4px">Símbolo con el que se busca cada valor (déjalo vacío si es el mismo; para bolsas no estadounidenses usa el formato de Finnhub, p. ej. <code>SAP.DE</code>, <code>ITX.MC</code>):</p>` +
        tickers
          .map(
            (t) => `<label class="sym-row"><span class="ticker">${esc(t)}</span>
              <input data-symbol="${esc(t)}" value="${esc(symbols[t] || '')}" placeholder="${esc(t)}" /></label>`
          )
          .join('')
      : '';
  }

  function renderSimTickers() {
    const sel = $('#simTicker');
    const cur = sel.value;
    sel.innerHTML =
      '<option value="">— Elige —</option>' +
      pf.positions.map((p) => `<option value="${esc(p.ticker)}|${p.ccy}">${esc(p.ticker)} (${numFmt(p.qty)} acc.)</option>`).join('');
    if (pf.positions.some((p) => p.ticker + '|' + p.ccy === cur)) sel.value = cur;
    runSim();
  }

  function runSim() {
    const f = $('#simForm');
    const [t, ccy] = f.ticker.value.split('|');
    const out = $('#simResult');
    if (!t) {
      out.innerHTML = 'Elige un valor y escribe cantidad y precio.';
      out.className = 'sim-result muted';
      return;
    }
    const q = C.num(f.quantity.value);
    const p = C.num(f.price.value);
    const pos = pf.positions.find((x) => x.ticker === t && x.ccy === ccy);
    if (!pos) return;
    if (!q || !p) {
      out.className = 'sim-result muted';
      out.innerHTML = `Tienes <strong>${numFmt(pos.qty)}</strong> acciones de ${esc(t)} a un precio medio de <strong>${money(
        pos.avg,
        { precise: true, ccy }
      )}</strong>. Para no perder dinero tendrías que vender por encima de ese precio (más la comisión de venta).`;
      return;
    }
    const sim = C.simulateSale(state.ops, { ticker: t, currency: ccy, quantity: q, price: p, commission: f.commission.value, date: today() }, fxOpts());
    sim.requested = q;
    out.className = 'sim-result';
    out.innerHTML = saleSummaryHtml(sim);
  }

  function saleSummaryHtml(sim) {
    const r = sim.result;
    if (!r) return '';
    const over = (sim.requested ?? 0) > sim.available + 1e-9;
    const tax = taxFor(r.gainB);
    const m = (v, o = {}) => money(v, { ...o, ccy: r.ccy });
    const inBase = r.ccy !== base() ? ` <span class="muted small">(${money(r.gainB, { sign: true })})</span>` : '';
    return `
      ${over ? `<p class="warn">Solo tienes ${numFmt(sim.available)} acciones en esa fecha.</p>` : ''}
      <div class="summary-grid">
        <div><span>Ganancia / pérdida</span><strong class="big ${cls(r.gain)}">${m(r.gain, { sign: true })}</strong>${inBase}</div>
        <div><span>Rentabilidad</span><strong class="${cls(r.gain)}">${pct(r.pct)}</strong></div>
        <div><span>Ingreso neto (tras comisión)</span><strong>${m(r.proceeds)}</strong></div>
        <div><span>Coste de compra (FIFO)</span><strong>${m(r.cost)}</strong></div>
        <div><span>Acciones disponibles</span><strong>${numFmt(sim.available)}</strong></div>
        ${
          taxMode() !== 'none' && r.gainB > 0
            ? `<div><span>${taxLabel()}</span><strong>${money(tax)}</strong></div>
               <div><span>Te quedaría limpio</span><strong class="pos">${money(r.gainB - tax, { sign: true })}</strong></div>`
            : ''
        }
      </div>`;
  }

  // ---------- Operaciones ----------
  function renderOps() {
    const q = $('#opSearch').value.trim().toLowerCase();
    const type = $('#opTypeFilter').value;
    const year = $('#opYearFilter').value;

    const years = [...new Set(state.ops.map((o) => o.date.slice(0, 4)))].sort().reverse();
    const ysel = $('#opYearFilter');
    const curY = ysel.value;
    ysel.innerHTML = '<option value="">Todos los años</option>' + years.map((y) => `<option>${y}</option>`).join('');
    ysel.value = years.includes(curY) ? curY : '';

    const list = C.sortOps(state.ops)
      .reverse()
      .filter((o) => (!type || o.type === type) && (!year || o.date.startsWith(year)))
      .filter((o) => !q || [o.ticker, o.name, o.notes].some((x) => String(x || '').toLowerCase().includes(q)));

    $('#opCount').textContent = `${list.length} de ${state.ops.length} operaciones`;
    const tbl = $('#opsTable');
    if (!list.length) {
      tbl.innerHTML = `<tbody><tr class="empty-row"><td>${
        state.ops.length ? 'Ninguna operación coincide con el filtro.' : 'Aún no has registrado operaciones.'
      }</td></tr></tbody>`;
      return;
    }
    const warnIds = new Set(pf.warnings.map((w) => w.opId));
    const rows = list
      .map((o) => {
        const r = pf.perOp[o.id] || {};
        const isDiv = o.type === 'dividendo';
        const oc = o.currency || base();
        const money = (v, opts = {}) => moneyFmt(v, { ...opts, ccy: oc });
        let total = '—';
        let result = '';
        if (o.type === 'compra') total = money(r.total);
        if (o.type === 'venta') {
          total = money(r.proceeds);
          result = `<span class="${cls(r.gain)}">${money(r.gain, { sign: true })}<span class="sub">${pct(r.pct)}</span></span>`;
        }
        if (isDiv) {
          total = money(r.net);
          result = `<span class="pos">${money(r.net, { sign: true })}</span>`;
        }
        return `<tr>
          <td>${fmtDate(o.date)}</td>
          <td><span class="badge ${o.type}">${o.type[0].toUpperCase() + o.type.slice(1)}</span>${
          warnIds.has(o.id) ? ' <span title="Tiene un aviso">⚠</span>' : ''
        }</td>
          <td><span class="ticker">${esc(C.normTicker(o.ticker))}</span>${
          o.name || o.notes ? `<span class="sub">${esc([o.name, o.notes].filter(Boolean).join(' · '))}</span>` : ''
        }</td>
          <td class="num">${isDiv ? '—' : numFmt(C.num(o.quantity))}</td>
          <td class="num">${isDiv ? money(C.num(o.price)) + '<span class="sub">bruto</span>' : money(C.num(o.price), { precise: true })}</td>
          <td class="num">${money(C.num(o.commission))}${isDiv ? '<span class="sub">retención</span>' : ''}</td>
          <td class="num">${total}</td>
          <td class="num">${result}</td>
          <td class="num">
            <button class="btn sm" data-edit="${o.id}">Editar</button>
            <button class="btn sm danger" data-del="${o.id}" aria-label="Borrar">✕</button>
          </td>
        </tr>`;
      })
      .join('');
    tbl.innerHTML = `<thead><tr><th>Fecha</th><th>Tipo</th><th>Valor</th><th class="num">Acciones</th><th class="num">Precio</th>
      <th class="num">Comisión</th><th class="num">Total</th><th class="num">Resultado</th><th></th></tr></thead><tbody>${rows}</tbody>`;
  }

  // ---------- Fiscalidad ----------
  function renderFiscal() {
    const years = C.yearSummary(pf.realized, pf.dividends);
    const sel = $('#fiscalYear');
    const cur = sel.value;
    const ys = years.map((y) => y.year).reverse();
    if (!ys.length) ys.push(today().slice(0, 4));
    sel.innerHTML = ys.map((y) => `<option>${y}</option>`).join('');
    sel.value = ys.includes(cur) ? cur : ys[0];
    const y = sel.value;
    const s = years.find((x) => x.year === y) || {
      gains: 0, losses: 0, net: 0, sales: 0, divGross: 0, divWithholding: 0, divNet: 0, proceeds: 0, cost: 0,
    };

    // Límites orientativos de la obligación de declarar por inversiones
    const savings = s.net + s.divGross;
    let declare;
    if (savings > 1000) declare = { v: 'Superas el límite', sub: 'Ganancias de más de 1.000 € en el año', c: 'neg' };
    else if (s.net <= -500) declare = { v: 'Superas el límite', sub: 'Pérdidas de 500 € o más en el año', c: 'neg' };
    else
      declare = {
        v: 'Dentro del límite',
        sub: savings >= 0 ? `Te quedan ${money(1000 - savings)} hasta 1.000 € de ganancia` : `Pérdida a ${money(500 + s.net)} del límite de 500 €`,
        c: 'pos',
      };

    const cards = [
      kpi('Resultado neto de ventas', money(s.net, { sign: true }), `${s.sales} venta${s.sales === 1 ? '' : 's'} en ${y}`, '', cls(s.net)),
      kpi('Ganancias', money(s.gains), 'Ventas con beneficio', '', 'pos'),
      kpi('Pérdidas', money(s.losses), 'Ventas con pérdida', '', s.losses < 0 ? 'neg' : ''),
      kpi('Total vendido', money(s.proceeds), 'Dinero recibido por las ventas'),
      kpi('Dividendos netos', money(s.divNet), s.divWithholding ? `Retenido por el bróker: ${money(s.divWithholding)}` : 'Cobrados en el año'),
      kpi('¿Obligado a declarar?', declare.v, declare.sub + ' (orientativo)', '', declare.c),
    ];
    if (taxMode() !== 'none') {
      let savingsBase;
      if (s.net >= 0) savingsBase = s.net + s.divGross;
      else savingsBase = s.divGross - Math.min(-s.net, 0.25 * s.divGross);
      const tax = taxFor(savingsBase);
      cards.push(
        kpi(taxLabel(), money(tax), `Sobre ${money(Math.max(0, savingsBase))} de base`),
        kpi('Neto tras impuestos', money(s.net + s.divNet - Math.max(0, tax - s.divWithholding), { sign: true }), 'Ventas + dividendos', '', cls(s.net + s.divNet - tax))
      );
    }
    $('#fiscalKpis').innerHTML = cards.join('');
    $('#fiscalNote').innerHTML =
      'Ganancias calculadas con el método <strong>FIFO</strong> (las primeras acciones compradas son las primeras vendidas). ' +
      'Aunque no hagas la renta por tus ingresos, Hacienda obliga a declarar si en el año ganas más de 1.000 € o pierdes 500 € o más con tus inversiones. ' +
      (taxMode() === 'none' ? 'Los impuestos están al 0 %; puedes activarlos en Datos → Ajustes. ' : '') +
      'Las ventas marcadas con ⚠ pueden estar afectadas por la <strong>regla de los dos meses</strong>.';

    const sales = pf.realized.filter((r) => r.date.startsWith(y)).reverse();
    $('#salesTable').innerHTML = sales.length
      ? `<thead><tr><th>Venta</th><th>Valor</th><th class="num">Acciones</th><th>Compra</th><th class="num">Valor de adquisición</th>
        <th class="num">Valor de transmisión</th><th class="num">G/P €</th><th class="num">G/P %</th><th class="num">Días</th></tr></thead><tbody>${sales
          .map(
            (r) => `<tr>
          <td>${fmtDate(r.date)}</td>
          <td><span class="ticker">${esc(r.ticker)}</span>${r.washSale ? ' <span title="Posible regla de los dos meses">⚠</span>' : ''}</td>
          <td class="num">${numFmt(r.qty)}</td>
          <td>${r.lots.length > 1 ? `${r.lots.length} lotes<span class="sub">desde ${fmtDate(r.lots[0].date)}</span>` : fmtDate(r.lots[0]?.date)}</td>
          <td class="num">${money(r.costB)}${r.ccy !== base() ? `<span class="sub">${money(r.cost, { ccy: r.ccy })}</span>` : ''}</td>
          <td class="num">${money(r.proceedsB)}${r.ccy !== base() ? `<span class="sub">${money(r.proceeds, { ccy: r.ccy })}</span>` : ''}</td>
          <td class="num ${cls(r.gainB)}">${money(r.gainB, { sign: true })}${
            r.ccy !== base() ? `<span class="sub">${money(r.gain, { sign: true, ccy: r.ccy })}</span>` : ''
          }</td>
          <td class="num ${cls(r.gain)}">${pct(r.pct)}</td>
          <td class="num">${r.days}</td>
        </tr>`
          )
          .join('')}</tbody>
        <tfoot><tr><td>Total</td><td></td><td></td><td></td><td class="num">${money(s.cost)}</td><td class="num">${money(
          s.proceeds
        )}</td><td class="num ${cls(s.net)}">${money(s.net, { sign: true })}</td><td></td><td></td></tr></tfoot>`
      : `<tbody><tr class="empty-row"><td>No hay ventas en ${y}.</td></tr></tbody>`;

    const divs = pf.dividends.filter((d) => d.date.startsWith(y)).reverse();
    $('#divTable').innerHTML = divs.length
      ? `<thead><tr><th>Fecha</th><th>Valor</th><th class="num">Bruto</th><th class="num">Retención</th><th class="num">Neto</th></tr></thead>
        <tbody>${divs
          .map(
            (d) => `<tr><td>${fmtDate(d.date)}</td><td class="ticker">${esc(d.ticker)}</td><td class="num">${money(d.grossB)}</td>
            <td class="num">${money(d.withholdingB)}</td><td class="num">${money(d.netB)}</td></tr>`
          )
          .join('')}</tbody>
        <tfoot><tr><td>Total</td><td></td><td class="num">${money(s.divGross)}</td><td class="num">${money(
          s.divWithholding
        )}</td><td class="num">${money(s.divNet)}</td></tr></tfoot>`
      : `<tbody><tr class="empty-row"><td>No hay dividendos en ${y}.</td></tr></tbody>`;
  }

  function renderDatalist() {
    const tickers = [...new Set(state.ops.map((o) => C.normTicker(o.ticker)))].sort();
    $('#tickerList').innerHTML = tickers
      .map((t) => `<option value="${esc(t)}">${esc(pf.names[t] || '')}</option>`)
      .join('');
  }

  // ---------- Gráficos ----------
  function chartMsg(canvas, msg) {
    const box = canvas.parentElement;
    let m = box.querySelector('.chart-empty');
    if (msg) {
      if (!m) {
        m = document.createElement('div');
        m.className = 'chart-empty';
        box.appendChild(m);
      }
      m.textContent = msg;
      canvas.style.visibility = 'hidden';
    } else {
      if (m) m.remove();
      canvas.style.visibility = '';
    }
  }

  function renderCharts() {
    Object.values(charts).forEach((c) => c.destroy());
    charts = {};
    if (!window.Chart) {
      $$('canvas').forEach((c) => chartMsg(c, 'No se pudo cargar la librería de gráficos (¿sin conexión?).'));
      return;
    }
    const ink = css('--text-secondary');
    const muted = css('--text-muted');
    const grid = css('--grid');
    const surface = css('--surface-1');
    const s1 = css('--series-1');
    const s2 = css('--series-2');
    const good = css('--good');
    const bad = css('--bad');

    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    Chart.defaults.font.size = 12;
    Chart.defaults.color = muted;
    Chart.defaults.plugins.tooltip.backgroundColor = css('--text-primary');
    Chart.defaults.plugins.tooltip.titleColor = surface;
    Chart.defaults.plugins.tooltip.bodyColor = surface;
    Chart.defaults.plugins.tooltip.padding = 10;
    Chart.defaults.plugins.tooltip.cornerRadius = 8;
    Chart.defaults.plugins.tooltip.boxPadding = 4;
    Chart.defaults.maintainAspectRatio = false;

    const moneyTick = (v) => money(v, { decimals: 0 });
    const yMoney = { grid: { color: grid }, border: { display: false }, ticks: { callback: moneyTick, maxTicksLimit: 6 } };
    const dateTick = (v) => new Date(v).toLocaleDateString('es-ES', { month: 'short', year: '2-digit' });

    // 1. Capital invertido (escalonado)
    const tl = dedupeByDate(pf.timeline);
    const cvInv = $('#chartInvested');
    if (tl.length) {
      chartMsg(cvInv, null);
      const pts = tl.map((p) => ({ x: Date.parse(p.date), y: p.invested }));
      const now = Date.parse(today());
      if (pts[pts.length - 1].x < now) pts.push({ x: now, y: pts[pts.length - 1].y });
      charts.inv = new Chart(cvInv, {
        type: 'line',
        data: {
          datasets: [
            {
              label: 'Capital invertido',
              data: pts,
              stepped: 'before',
              borderColor: s1,
              backgroundColor: hexA(s1, 0.12),
              fill: true,
              borderWidth: 2,
              pointRadius: 0,
              pointHoverRadius: 5,
              pointHoverBackgroundColor: s1,
              pointHoverBorderColor: surface,
              pointHoverBorderWidth: 2,
            },
          ],
        },
        options: {
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                title: (it) => new Date(it[0].parsed.x).toLocaleDateString('es-ES'),
                label: (it) => ' ' + money(it.parsed.y),
              },
            },
          },
          scales: {
            x: { type: 'linear', grid: { display: false }, ticks: { callback: dateTick, maxTicksLimit: 7 } },
            y: { ...yMoney, beginAtZero: true },
          },
        },
      });
    } else chartMsg(cvInv, 'Sin datos');

    // 2. Distribución (barras horizontales, mejor que un donut para comparar pesos)
    const cvDist = $('#chartDist');
    const distRows = val.rows.slice().sort((a, b) => b.weight - a.weight);
    let dist = distRows.slice(0, 10).map((r) => ({ label: r.ticker, w: r.weight, v: r.valueB ?? r.costB }));
    if (distRows.length > 10) {
      const rest = distRows.slice(10);
      dist.push({ label: 'Otros', w: rest.reduce((s, r) => s + r.weight, 0), v: rest.reduce((s, r) => s + (r.valueB ?? r.costB), 0) });
    }
    $('#distNote').textContent = val.allPriced ? 'Peso de cada valor a precio actual' : 'Peso de cada valor (a coste si no hay precio actual)';
    if (dist.length) {
      chartMsg(cvDist, null);
      charts.dist = new Chart(cvDist, {
        type: 'bar',
        data: {
          labels: dist.map((d) => d.label),
          datasets: [{ data: dist.map((d) => d.w * 100), backgroundColor: s1, borderRadius: 4, borderSkipped: 'start', maxBarThickness: 22 }],
        },
        options: {
          indexAxis: 'y',
          plugins: {
            legend: { display: false },
            tooltip: { callbacks: { label: (it) => ` ${pct(dist[it.dataIndex].w, false)} · ${money(dist[it.dataIndex].v)}` } },
          },
          scales: {
            x: { grid: { color: grid }, border: { display: false }, ticks: { callback: (v) => v + ' %' }, beginAtZero: true },
            y: { grid: { display: false }, ticks: { color: ink } },
          },
        },
      });
    } else chartMsg(cvDist, 'No tienes posiciones abiertas');

    // 3. G/P latente por valor
    const cvPnl = $('#chartPnl');
    const pnlRows = val.rows.filter((r) => r.pnlB != null).sort((a, b) => b.pnlB - a.pnlB);
    if (pnlRows.length) {
      chartMsg(cvPnl, null);
      charts.pnl = new Chart(cvPnl, {
        type: 'bar',
        data: {
          labels: pnlRows.map((r) => (r.pnlB >= 0 ? '▲ ' : '▼ ') + r.ticker),
          datasets: [
            {
              data: pnlRows.map((r) => r.pnlB),
              backgroundColor: pnlRows.map((r) => (r.pnlB >= 0 ? good : bad)),
              borderRadius: 4,
              borderSkipped: 'start',
              maxBarThickness: 22,
            },
          ],
        },
        options: {
          indexAxis: 'y',
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (it) => ` ${money(pnlRows[it.dataIndex].pnlB, { sign: true })} (${pct(pnlRows[it.dataIndex].pnlPct)})`,
              },
            },
          },
          scales: {
            x: { ...yMoney },
            y: { grid: { display: false }, ticks: { color: ink } },
          },
        },
      });
    } else chartMsg(cvPnl, val.rows.length ? 'Introduce el precio actual de tus valores en la pestaña «Cartera»' : 'No tienes posiciones abiertas');

    // 4. Resultados por año
    const cvY = $('#chartYears');
    const years = C.yearSummary(pf.realized, pf.dividends);
    if (years.length) {
      chartMsg(cvY, null);
      charts.years = new Chart(cvY, {
        type: 'bar',
        data: {
          labels: years.map((y) => y.year),
          datasets: [
            { label: 'Ventas (neto)', data: years.map((y) => y.net), backgroundColor: s1, borderRadius: 4, borderSkipped: 'start', maxBarThickness: 36 },
            { label: 'Dividendos netos', data: years.map((y) => y.divNet), backgroundColor: s2, borderRadius: 4, borderSkipped: 'start', maxBarThickness: 36 },
          ],
        },
        options: {
          plugins: {
            legend: { position: 'top', align: 'end', labels: { boxWidth: 10, boxHeight: 10, useBorderRadius: true, borderRadius: 2, color: ink } },
            tooltip: { callbacks: { label: (it) => ` ${it.dataset.label}: ${money(it.parsed.y, { sign: true })}` } },
          },
          scales: { x: { grid: { display: false } }, y: yMoney },
        },
      });
    } else chartMsg(cvY, 'Aún no has vendido ni cobrado dividendos');

    // 5. Realizado acumulado
    const cvR = $('#chartRealizedCum');
    const rl = tl.filter((p, i) => i === 0 || p.realizedCum + p.dividendsCum !== tl[i - 1].realizedCum + tl[i - 1].dividendsCum);
    if (pf.realized.length || pf.dividends.length) {
      chartMsg(cvR, null);
      const pts = rl.map((p) => ({ x: Date.parse(p.date), y: p.realizedCum + p.dividendsCum }));
      const now = Date.parse(today());
      if (pts.length && pts[pts.length - 1].x < now) pts.push({ x: now, y: pts[pts.length - 1].y });
      charts.rcum = new Chart(cvR, {
        type: 'line',
        data: {
          datasets: [
            {
              label: 'Realizado acumulado',
              data: pts,
              stepped: 'before',
              borderColor: s1,
              borderWidth: 2,
              pointRadius: 0,
              pointHoverRadius: 5,
              pointHoverBackgroundColor: s1,
              pointHoverBorderColor: surface,
              pointHoverBorderWidth: 2,
              fill: { target: 'origin', above: hexA(good, 0.1), below: hexA(bad, 0.1) },
            },
          ],
        },
        options: {
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                title: (it) => new Date(it[0].parsed.x).toLocaleDateString('es-ES'),
                label: (it) => ' ' + money(it.parsed.y, { sign: true }),
              },
            },
          },
          scales: {
            x: { type: 'linear', grid: { display: false }, ticks: { callback: dateTick, maxTicksLimit: 8 } },
            y: yMoney,
          },
        },
      });
    } else chartMsg(cvR, 'Aún no has vendido ni cobrado dividendos');
  }

  function dedupeByDate(tl) {
    const out = [];
    for (const p of tl) {
      if (out.length && out[out.length - 1].date === p.date) out[out.length - 1] = p;
      else out.push(p);
    }
    return out;
  }
  function hexA(hex, a) {
    const h = hex.replace('#', '');
    if (h.length !== 6) return hex;
    const n = parseInt(h, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }

  // ---------- Diálogo de operación ----------
  const dlg = $('#opDialog');
  const form = $('#opForm');

  function openOp(op) {
    editingId = op ? op.id : null;
    form.reset();
    $('#opDialogTitle').textContent = op ? 'Editar operación' : 'Nueva operación';
    $('#opSubmit').textContent = op ? 'Guardar cambios' : 'Guardar';
    const d = op || { type: 'compra', date: today(), commission: state.settings.lastCommission ?? 0 };
    form.querySelector(`input[name="type"][value="${d.type}"]`).checked = true;
    form.date.value = d.date || today();
    form.ticker.value = d.ticker || '';
    form.name.value = d.name || '';
    form.quantity.value = d.quantity ?? '';
    form.price.value = d.price ?? '';
    form.commission.value = d.commission ?? 0;
    form.notes.value = d.notes || '';
    form.currency.value = d.currency || base();
    syncType();
    dlg.showModal();
    setTimeout(() => (op ? form.price : form.ticker).focus(), 30);
  }

  function currentType() {
    return form.querySelector('input[name="type"]:checked').value;
  }

  function syncType() {
    const t = currentType();
    const isDiv = t === 'dividendo';
    $('[data-for="trade"]', form).classList.toggle('hidden', isDiv);
    form.quantity.required = !isDiv;
    $('[data-label="price"]', form).textContent = isDiv ? 'Importe bruto cobrado' : 'Precio por acción';
    $('[data-label="commission"]', form).textContent = isDiv ? 'Retención (Hacienda)' : 'Comisión';
    updatePreview();
  }

  function updatePreview() {
    const t = currentType();
    const ticker = C.normTicker(form.ticker.value);
    const ccy = form.currency.value || base();
    const money = (v, o = {}) => moneyFmt(v, { ...o, ccy });
    const q = C.num(form.quantity.value);
    const p = C.num(form.price.value);
    const c = C.num(form.commission.value);
    const box = $('#opPreview');
    const others = state.ops.filter((o) => o.id !== editingId);
    const pfo = C.computePortfolio(others.filter((o) => o.date <= (form.date.value || today())), fxOpts());
    const pos = pfo.positions.find((x) => x.ticker === ticker && x.ccy === ccy);
    const posLine = pos
      ? `<p class="muted small" style="margin:0 0 8px">Tienes ${numFmt(pos.qty)} acciones de ${esc(ticker)} · precio medio ${money(pos.avg, { precise: true })}${
          t === 'venta' ? ` · <a href="#" id="sellAll">vender todas</a>` : ''
        }</p>`
      : '';

    if (t === 'compra') {
      if (!q || !p) return void (box.innerHTML = posLine);
      const total = q * p + c;
      const unit = total / q;
      let extra = '';
      if (pos) {
        const newAvg = (pos.cost + total) / (pos.qty + q);
        extra = `<div><span>Nuevo precio medio</span><strong>${money(newAvg, { precise: true })}</strong></div>`;
      }
      box.innerHTML = `${posLine}<div class="summary-grid">
        <div><span>Total a pagar</span><strong class="big">${money(total)}</strong></div>
        <div><span>Coste por acción (con comisión)</span><strong>${money(unit, { precise: true })}</strong></div>
        ${extra}
      </div>`;
    } else if (t === 'venta') {
      if (!ticker) return void (box.innerHTML = '');
      if (!pos) return void (box.innerHTML = `<p class="warn">No tienes acciones de ${esc(ticker)} en esa fecha.</p>`);
      if (!q || !p) return void (box.innerHTML = posLine);
      const sim = C.simulateSale(state.ops, { ticker, currency: ccy, quantity: q, price: p, commission: c, date: form.date.value, excludeId: editingId }, fxOpts());
      sim.requested = q;
      box.innerHTML = posLine + saleSummaryHtml(sim);
    } else {
      if (!p) return void (box.innerHTML = '');
      box.innerHTML = `<div class="summary-grid">
        <div><span>Neto cobrado</span><strong class="big pos">${money(p - c)}</strong></div>
        <div><span>Retención aplicada</span><strong>${pct(c / p, false)}</strong></div>
        ${pos ? `<div><span>Rentabilidad sobre tu coste</span><strong>${pct(p / pos.cost, false)}</strong></div>` : ''}
      </div>`;
    }
  }

  form.addEventListener('input', (e) => {
    if (e.target.name === 'type') syncType();
    else {
      // Al escribir un valor conocido, proponer su moneda
      if (e.target.name === 'ticker' && !editingId) {
        const known = pf && pf.currencyOf[C.normTicker(form.ticker.value)];
        if (known) form.currency.value = known;
      }
      updatePreview();
    }
  });
  $('#opPreview').addEventListener('click', (e) => {
    if (e.target.id === 'sellAll') {
      e.preventDefault();
      const pfo = C.computePortfolio(state.ops.filter((o) => o.id !== editingId && o.date <= form.date.value), fxOpts());
      const pos = pfo.positions.find((x) => x.ticker === C.normTicker(form.ticker.value) && x.ccy === form.currency.value);
      if (pos) form.quantity.value = +pos.qty.toFixed(6);
      updatePreview();
    }
  });
  $$('[data-close]', dlg).forEach((b) => b.addEventListener('click', () => dlg.close()));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const t = currentType();
    const op = {
      id: editingId || uid(),
      type: t,
      date: form.date.value,
      ticker: C.normTicker(form.ticker.value),
      currency: form.currency.value || base(),
      name: form.name.value.trim(),
      quantity: t === 'dividendo' ? 0 : C.num(form.quantity.value),
      price: C.num(form.price.value),
      commission: C.num(form.commission.value),
      notes: form.notes.value.trim(),
    };
    if (!op.date || !op.ticker) return toast('Faltan la fecha o el valor.');
    if (t !== 'dividendo' && op.quantity <= 0) return toast('El número de acciones debe ser mayor que 0.');
    if (op.price <= 0) return toast(t === 'dividendo' ? 'Indica el importe cobrado.' : 'Indica el precio por acción.');
    if (t === 'venta') {
      const sim = C.simulateSale(state.ops, { ticker: op.ticker, currency: op.currency, quantity: op.quantity, price: op.price, commission: op.commission, date: op.date, excludeId: editingId }, fxOpts());
      if (sim.available + 1e-9 < op.quantity && !confirm(`Solo tienes ${numFmt(sim.available)} acciones de ${op.ticker} en esa fecha. ¿Guardar igualmente?`)) return;
    }
    if (editingId) {
      const i = state.ops.findIndex((o) => o.id === editingId);
      op.seq = state.ops[i].seq;
      state.ops[i] = op;
    } else {
      op.seq = ++state.seq;
      state.ops.push(op);
    }
    if (t !== 'dividendo') state.settings.lastCommission = op.commission;
    // Si el nombre es nuevo, aplicarlo a las demás operaciones del mismo valor
    if (op.name) state.ops.forEach((o) => C.normTicker(o.ticker) === op.ticker && !o.name && (o.name = op.name));
    // Una compra/venta da un precio reciente de referencia si no hay otro más nuevo
    if (t !== 'dividendo') {
      const prev = state.prices[op.ticker];
      if (!prev || !prev.date || (prev.date <= op.date && prev.source !== 'auto' && prev.source !== 'manual'))
        state.prices[op.ticker] = { price: op.price, date: op.date, source: 'op' };
    }
    save();
    dlg.close();
    render();
    toast(editingId ? 'Operación actualizada' : 'Operación guardada');
    editingId = null;
  });

  // ---------- Eventos generales ----------
  const INV_TABS = ['resumen', 'cartera', 'rentabilidad', 'analisis', 'graficos', 'noticias', 'operaciones', 'fiscal'];
  let lastInvTab = 'resumen';
  function showTab(name) {
    if (name === 'inversiones') name = lastInvTab;
    if (name === 'gastos') name = 'patrimonio'; // sección retirada
    if (!$('#tab-' + name)) name = 'patrimonio';
    const isInv = INV_TABS.includes(name);
    if (isInv) lastInvTab = name;
    $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === (isInv ? 'inversiones' : name)));
    $$('#invSubnav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    $('#invSubnav').classList.toggle('hidden', !isInv);
    $('#warnings').classList.toggle('hidden', !isInv);
    $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + name));
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
    if (name === 'resumen' && state.ops.length) renderCharts();
    if (name === 'patrimonio') renderWealthCharts();
    if (name === 'graficos') renderChartsTab();
    if (name === 'noticias') renderNewsTab();
    if (window.GAnalysis) name === 'analisis' ? window.GAnalysis.show() : window.GAnalysis.hide();
    if (window.GReturns && name === 'rentabilidad') window.GReturns.show();
    window.scrollTo({ top: 0 });
  }
  $$('.tabs button, #invSubnav button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

  // Menú «+ Añadir»
  const addMenu = $('#addMenu');
  function toggleAddMenu(open) {
    const show = open ?? addMenu.classList.contains('hidden');
    addMenu.classList.toggle('hidden', !show);
    $('#newOpBtn').setAttribute('aria-expanded', String(show));
    if (show) addMenu.querySelector('button').focus();
  }
  $('#newOpBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleAddMenu();
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.add-wrap')) toggleAddMenu(false);
    const a = e.target.closest('[data-add]');
    if (!a) return;
    toggleAddMenu(false);
    const what = a.dataset.add;
    if (what === 'bolsa') openOp();
    else if (what === 'cuenta') openAccount();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') toggleAddMenu(false);
  });
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-action]');
    if (!a) return;
    if (a.dataset.action === 'new-op') openOp();
    if (a.dataset.action === 'demo') loadDemo();
  });

  $('#opsTable').addEventListener('click', (e) => {
    const ed = e.target.closest('[data-edit]');
    const del = e.target.closest('[data-del]');
    if (ed) openOp(state.ops.find((o) => o.id === ed.dataset.edit));
    if (del) {
      const op = state.ops.find((o) => o.id === del.dataset.del);
      if (op && confirm(`¿Borrar la ${op.type} de ${op.ticker} del ${fmtDate(op.date)}?`)) {
        state.ops = state.ops.filter((o) => o.id !== op.id);
        save();
        render();
        toast('Operación borrada');
      }
    }
  });
  ['#opSearch', '#opTypeFilter', '#opYearFilter'].forEach((s) => $(s).addEventListener('input', renderOps));
  $('#fiscalYear').addEventListener('change', renderFiscal);

  $('#positionsTable').addEventListener('change', (e) => {
    const t = e.target.dataset.price;
    if (!t) return;
    const v = C.num(e.target.value);
    if (v > 0) state.prices[t] = { price: v, date: today(), ts: Date.now(), source: 'manual' };
    else delete state.prices[t];
    save();
    render();
  });
  $('#positionsTable').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.dataset.price) e.target.blur();
  });

  $('#simForm').addEventListener('input', runSim);
  $('#simTicker').addEventListener('change', () => {
    const f = $('#simForm');
    const pos = pf.positions.find((p) => p.ticker + '|' + p.ccy === f.ticker.value);
    if (pos) {
      f.quantity.value = +pos.qty.toFixed(6);
      const pr = state.prices[pos.ticker];
      if (pr) f.price.value = pr.price;
      if (state.settings.lastCommission != null) f.commission.value = state.settings.lastCommission;
    }
    runSim();
  });

  $('#themeBtn').addEventListener('click', () => {
    const root = document.documentElement;
    const isDark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = isDark ? 'light' : 'dark';
    try { localStorage.setItem('gfinanzas.theme', root.dataset.theme); } catch (e) {}
    if (state.ops.length) renderCharts();
    if ($('#tab-patrimonio').classList.contains('active')) renderWealthCharts();
    if ($('#tab-graficos').classList.contains('active')) renderChartsTab(true);
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => state.ops.length && renderCharts());

  $('#currencySel').addEventListener('change', (e) => {
    state.settings.currency = e.target.value;
    save();
    render();
  });

  function renderRates() {
    const used = [...new Set(state.ops.map((o) => o.currency || base()))].filter((c) => c !== base());
    const rates = (state.settings.rates = state.settings.rates || {});
    const box = $('#ratesBox');
    if (!used.length) {
      box.innerHTML = '<p class="muted small">Todas tus operaciones están en la moneda principal.</p>';
      return;
    }
    box.innerHTML =
      used
        .map(
          (c) => `<label class="rate-row">1 ${base()} =
            <input type="number" step="any" min="0" class="price-input" data-rate="${c}" value="${rates[c] ?? ''}" placeholder="tipo" /> ${c}</label>`
        )
        .join('') +
      (state.settings.fxAuto !== false && state.settings.fxDate
        ? `<p class="muted small">Tipo oficial del BCE del ${fmtDate(state.settings.fxDate)}.</p>`
        : '') +
      (used.some((c) => !(C.num(rates[c]) > 0))
        ? '<p class="warn-text small">⚠ Falta algún tipo de cambio: mientras tanto se usa 1:1.</p>'
        : '');
  }
  $('#ratesBox').addEventListener('change', (e) => {
    const c = e.target.dataset.rate;
    if (!c) return;
    const v = C.num(e.target.value);
    if (v > 0) state.settings.rates[c] = v;
    else delete state.settings.rates[c];
    state.settings.fxAuto = false; // si lo cambias a mano, se deja de actualizar solo
    save();
    render();
    toast('Tipo de cambio guardado (actualización automática desactivada)');
  });

  // ---------- Importar / exportar ----------
  $('#exportJson').addEventListener('click', () => {
    const copy = JSON.parse(JSON.stringify(state));
    if (copy.settings.quote) delete copy.settings.quote.key;
    if (copy.settings.ai) delete copy.settings.ai.key;
    if (copy.settings.td) delete copy.settings.td.key;
    download(`gfinanzas-copia-${today()}.json`, JSON.stringify(copy, null, 2), 'application/json');
  });
  $('#importJson').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.ops)) throw new Error('Formato no válido');
      if (!confirm(`Esto sustituirá tus datos actuales por los de la copia (${data.ops.length} operaciones). ¿Continuar?`)) return;
      const keep = state.settings.quote;
      const keepAi = state.settings.ai;
      const keepTd = state.settings.td;
      state = { ...emptyState(), ...data, settings: { ...emptyState().settings, ...(data.settings || {}) } };
      if (keep && keep.key && !(state.settings.quote && state.settings.quote.key)) state.settings.quote = keep;
      if (keepAi && keepAi.key && !(state.settings.ai && state.settings.ai.key)) state.settings.ai = keepAi;
      if (keepTd && keepTd.key && !(state.settings.td && state.settings.td.key)) state.settings.td = keepTd;
      save();
      render();
      toast('Copia restaurada');
      refreshFx();
      refreshPrices();
    } catch (err) {
      alert('No se pudo leer el archivo: ' + err.message);
    }
  });

  const csvNum = (v) => String(+(+v || 0).toFixed(6)).replace('.', ',');
  const csvCell = (v) => {
    const s = String(v ?? '');
    return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  $('#exportCsv').addEventListener('click', () => {
    const head = 'fecha;tipo;valor;nombre;cantidad;precio;comision;moneda;notas';
    const lines = C.sortOps(state.ops).map((o) =>
      [o.date, o.type, o.ticker, o.name, csvNum(o.quantity), csvNum(o.price), csvNum(o.commission), o.currency || base(), o.notes].map(csvCell).join(';')
    );
    download(`gfinanzas-operaciones-${today()}.csv`, '﻿' + [head, ...lines].join('\n'), 'text/csv;charset=utf-8');
  });

  $('#exportYearCsv').addEventListener('click', () => {
    const y = $('#fiscalYear').value;
    const head = `fecha_transmision;valor;cantidad;fecha_adquisicion;valor_adquisicion_${base()};valor_transmision_${base()};ganancia_perdida_${base()};moneda_original;regla_2_meses`;
    const fx = C.makeFx(fxOpts());
    const lines = [];
    for (const r of pf.realized.filter((r) => r.date.startsWith(y))) {
      // Una línea por lote, repartiendo el ingreso de la venta proporcionalmente
      for (const l of r.lots) {
        const share = r.qty > 0 ? l.qty / r.qty : 0;
        const acq = fx.toBase(l.qty * l.unit, r.ccy);
        const trans = fx.toBase(r.proceeds * share, r.ccy);
        lines.push(
          [r.date, r.ticker, csvNum(l.qty), l.date, csvNum(acq.toFixed(2)), csvNum(trans.toFixed(2)), csvNum((trans - acq).toFixed(2)), r.ccy, r.washSale ? 'posible' : '']
            .map(csvCell)
            .join(';')
        );
      }
    }
    if (!lines.length) return toast(`No hay ventas en ${y}`);
    download(`gfinanzas-ventas-${y}.csv`, '﻿' + [head, ...lines].join('\n'), 'text/csv;charset=utf-8');
  });

  $('#importCsv').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = (await file.text()).replace(/^﻿/, '');
      const ops = parseCsv(text);
      if (!ops.length) throw new Error('No se encontraron operaciones válidas.');
      if (!confirm(`Se añadirán ${ops.length} operaciones a las que ya tienes. ¿Continuar?`)) return;
      ops.forEach((o) => {
        o.seq = ++state.seq;
        state.ops.push(o);
      });
      save();
      render();
      toast(`${ops.length} operaciones importadas`);
    } catch (err) {
      alert('No se pudo importar: ' + err.message);
    }
  });

  function parseCsv(text) {
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return [];
    const sep = [';', '\t', ','].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
    const split = (line) => {
      const out = [];
      let cur = '';
      let q = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (q) {
          if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
          else if (ch === '"') q = false;
          else cur += ch;
        } else if (ch === '"') q = true;
        else if (ch === sep) { out.push(cur); cur = ''; }
        else cur += ch;
      }
      out.push(cur);
      return out.map((s) => s.trim());
    };
    const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const head = split(lines[0]).map(norm);
    const idx = (names) => head.findIndex((h) => names.includes(h));
    const col = {
      date: idx(['fecha', 'date']),
      type: idx(['tipo', 'type', 'operacion']),
      ticker: idx(['valor', 'ticker', 'simbolo', 'symbol', 'accion']),
      name: idx(['nombre', 'name', 'empresa']),
      quantity: idx(['cantidad', 'acciones', 'quantity', 'titulos']),
      price: idx(['precio', 'price', 'importe']),
      commission: idx(['comision', 'commission', 'comisiones', 'retencion']),
      notes: idx(['notas', 'notes', 'nota']),
      currency: idx(['moneda', 'divisa', 'currency']),
    };
    if (col.date < 0 || col.type < 0 || col.ticker < 0 || col.price < 0) throw new Error('Faltan columnas: se necesitan fecha, tipo, valor y precio.');
    const parseNum = (s) => {
      s = String(s || '').replace(/[^\d,.\-]/g, '');
      if (sep !== ',' || /,\d{1,6}$/.test(s)) {
        if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
      }
      return parseFloat(s) || 0;
    };
    const parseDate = (s) => {
      s = String(s || '').trim();
      let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
      if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
      m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
      if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      return '';
    };
    const typeMap = { compra: 'compra', buy: 'compra', c: 'compra', venta: 'venta', sell: 'venta', v: 'venta', dividendo: 'dividendo', dividend: 'dividendo', d: 'dividendo' };
    const out = [];
    for (const line of lines.slice(1)) {
      const r = split(line);
      const type = typeMap[norm(r[col.type] || '')];
      const date = parseDate(r[col.date]);
      const ticker = C.normTicker(r[col.ticker]);
      if (!type || !date || !ticker) continue;
      out.push({
        id: uid(),
        type,
        date,
        ticker,
        currency: col.currency >= 0 && /^[A-Za-z]{3}$/.test(r[col.currency] || '') ? r[col.currency].toUpperCase() : base(),
        name: col.name >= 0 ? r[col.name] : '',
        quantity: type === 'dividendo' ? 0 : Math.abs(parseNum(r[col.quantity])),
        price: Math.abs(parseNum(r[col.price])),
        commission: col.commission >= 0 ? Math.abs(parseNum(r[col.commission])) : 0,
        notes: col.notes >= 0 ? r[col.notes] : '',
      });
    }
    return out;
  }

  $('#wipeBtn').addEventListener('click', () => {
    if (!state.ops.length) return toast('No hay datos que borrar');
    if (!confirm('¿Seguro que quieres borrar TODAS tus operaciones? Descarga antes una copia si la necesitas.')) return;
    if (!confirm('Última confirmación: esto no se puede deshacer.')) return;
    state = { ...emptyState(), settings: state.settings };
    save();
    render();
    toast('Datos borrados');
  });

  function loadDemo() {
    if (state.ops.length && !confirm('Se sustituirán tus datos actuales por datos de ejemplo. ¿Continuar?')) return;
    const D = (date, type, ticker, name, quantity, price, commission, notes = '') => ({ date, type, ticker, name, quantity, price, commission, notes });
    const ops = [
      D('2023-02-14', 'compra', 'SAN', 'Banco Santander', 500, 3.42, 5),
      D('2023-04-03', 'compra', 'ITX', 'Inditex', 40, 29.8, 5),
      D('2023-06-20', 'compra', 'AAPL', 'Apple', 15, 168.5, 8),
      D('2023-09-11', 'compra', 'IBE', 'Iberdrola', 120, 10.6, 5),
      D('2023-11-02', 'dividendo', 'SAN', '', 0, 41.5, 7.89),
      D('2024-01-15', 'compra', 'SAN', 'Banco Santander', 300, 3.75, 5),
      D('2024-02-01', 'dividendo', 'IBE', '', 0, 27.6, 5.24),
      D('2024-03-18', 'compra', 'MSFT', 'Microsoft', 6, 382.0, 8),
      D('2024-05-06', 'dividendo', 'SAN', '', 0, 76.0, 14.44),
      D('2024-07-22', 'venta', 'ITX', 'Inditex', 20, 46.1, 5, 'Recojo beneficios'),
      D('2024-10-09', 'compra', 'NKE', 'Nike', 20, 82.0, 8),
      D('2024-11-04', 'dividendo', 'ITX', '', 0, 15.4, 2.93),
      D('2025-02-03', 'venta', 'NKE', 'Nike', 20, 71.5, 8, 'Stop loss'),
      D('2025-03-10', 'venta', 'SAN', 'Banco Santander', 600, 6.1, 6),
      D('2025-05-05', 'dividendo', 'SAN', '', 0, 34.0, 6.46),
      D('2025-06-16', 'compra', 'ITX', 'Inditex', 15, 44.2, 5),
      D('2025-09-08', 'compra', 'AAPL', 'Apple', 10, 232.0, 8),
      D('2026-01-20', 'dividendo', 'IBE', '', 0, 38.4, 7.3),
      D('2026-04-14', 'venta', 'IBE', 'Iberdrola', 40, 17.9, 5),
      D('2026-06-02', 'compra', 'MSFT', 'Microsoft', 3, 455.0, 8),
    ];
    state = { ...emptyState(), settings: state.settings };
    ops.forEach((o) => {
      o.currency = ['AAPL', 'MSFT', 'NKE'].includes(o.ticker) ? 'USD' : 'EUR';
      o.id = uid();
      o.seq = ++state.seq;
      state.ops.push(o);
    });
    // Precios "actuales" de ejemplo: cámbialos por los reales
    const d = today();
    state.prices = {
      SAN: { price: 8.9, date: d },
      ITX: { price: 51.3, date: d },
      AAPL: { price: 245.0, date: d },
      IBE: { price: 18.2, date: d },
      MSFT: { price: 470.0, date: d },
    };
    state.settings.lastCommission = 5;
    // Cuentas y movimientos de ejemplo
    const acc1 = { id: uid(), name: 'Banco', type: 'banco', currency: 'EUR', initial: 1850, initialDate: '2026-06-01', archived: false };
    const acc2 = { id: uid(), name: 'Efectivo', type: 'efectivo', currency: 'EUR', initial: 150, initialDate: '2026-06-01', archived: false };
    const acc3 = { id: uid(), name: 'Hucha', type: 'ahorro', currency: 'EUR', initial: 500, initialDate: '2026-06-01', archived: false };
    state.accounts = [acc1, acc2, acc3];
    const T = (date, type, amount, accountId, category, note = '') => ({ id: uid(), seq: ++state.seq, date, type, amount, accountId, category, note });
    const months = W.monthRange('2026-06', today().slice(0, 7));
    months.forEach((m, k) => {
      state.tx.push(T(m + '-01', 'ingreso', 250, acc1.id, 'paga', 'Paga mensual'));
      state.tx.push(T(m + '-03', 'gasto', 9.99, acc1.id, 'suscripciones', 'Spotify'));
      state.tx.push(T(m + '-05', 'gasto', 32.4 + k * 3, acc1.id, 'super', 'Compra semanal'));
      state.tx.push(T(m + '-07', 'gasto', 18.5, acc2.id, 'comida', 'Cena'));
      state.tx.push(T(m + '-08', 'gasto', 20, acc1.id, 'transporte', 'Abono transporte'));
      if (k % 2) state.tx.push(T(m + '-06', 'gasto', 45, acc1.id, 'ocio', 'Concierto'));
      if (k === 2) state.tx.push(T(m + '-04', 'gasto', 59.9, acc1.id, 'ropa', 'Zapatillas'));
      state.tx.push(T(m + '-02', 'transferencia', 50, acc1.id, null, 'Ahorro del mes'));
      state.tx[state.tx.length - 1].toAccountId = acc3.id;
    });
    state.settings.budgets = { comida: 60, ocio: 50, super: 120 };
    state.settings.currency = 'EUR';
    state.settings.rates = { ...(state.settings.rates || {}), USD: state.settings.rates?.USD || 1.16 };
    save();
    render();
    showTab('resumen');
    toast('Datos de ejemplo cargados');
  }

  // ---------- Eventos de precios y ajustes ----------
  $('#refreshPricesBtn').addEventListener('click', () => refreshPrices(true));
  $('#quoteKey').addEventListener('change', (e) => {
    state.settings.quote = { provider: 'finnhub', key: e.target.value.trim() };
    save();
    toast(state.settings.quote.key ? 'Clave guardada. Buscando precios…' : 'Clave eliminada');
    refreshPrices(true);
  });
  $('#fxAuto').addEventListener('change', (e) => {
    state.settings.fxAuto = e.target.checked;
    save();
    if (e.target.checked) refreshFx();
  });
  $('#symbolsBox').addEventListener('change', (e) => {
    const t = e.target.dataset.symbol;
    if (!t) return;
    state.settings.symbols = state.settings.symbols || {};
    const v = e.target.value.trim().toUpperCase();
    if (v) state.settings.symbols[t] = v;
    else delete state.settings.symbols[t];
    save();
    refreshPrices(true);
  });
  document.addEventListener('click', (e) => {
    const g = e.target.closest('[data-goto]');
    if (g) {
      e.preventDefault();
      showTab(g.dataset.goto);
    }
  });

  // =====================================================================
  //  PATRIMONIO: cuentas, gastos e ingresos
  // =====================================================================
  const W = window.GWealth;
  let wcharts = {};
  let viewMonth = today().slice(0, 7);
  let editingTx = null;
  let editingAcc = null;
  let budgetEdit = false;

  const accById = (id) => state.accounts.find((a) => a.id === id);
  const activeAccounts = () => state.accounts.filter((a) => !a.archived);
  const AJUSTE = { id: 'ajuste', name: 'Ajuste de saldo', icon: '⚖️' };
  function categories(kind) {
    const custom = (state.settings.categories && state.settings.categories[kind]) || [];
    return [...W.DEFAULT_CATEGORIES[kind], ...custom];
  }
  function catInfo(id) {
    if (id === 'ajuste') return AJUSTE;
    return categories('gasto').concat(categories('ingreso')).find((c) => c.id === id) || { id, name: 'Sin categoría', icon: '❔' };
  }
  const monthName = (m) => {
    const [y, mo] = m.split('-').map(Number);
    return new Date(y, mo - 1, 1).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
  };
  const shiftMonth = (m, d) => {
    const [y, mo] = m.split('-').map(Number);
    const dt = new Date(y, mo - 1 + d, 1);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
  };
  const sortedTx = () =>
    state.tx.slice().sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : (b.seq || 0) - (a.seq || 0)));

  /** Valor de las inversiones ahora: precio actual si lo hay, coste si no. */
  function investmentsNow() {
    const unpriced = val.rows.filter((r) => r.price == null);
    return val.value + unpriced.reduce((s2, r) => s2 + r.costB, 0);
  }
  function worthNow() {
    const cash = W.cashTotal(state.accounts, state.tx, fxOpts());
    const inv = investmentsNow();
    return { cash, inv, total: cash + inv };
  }

  function renderWealth() {
    const fx = fxOpts();
    const w = worthNow();
    const cur = today().slice(0, 7);
    const ms = W.monthSummary(state.accounts, state.tx, cur, fx);

    // KPIs de patrimonio
    $('#worthKpis').innerHTML = [
      kpi('Patrimonio total', money(w.total), 'Dinero en cuentas + inversiones'),
      kpi('En cuentas', money(w.cash), `${activeAccounts().length} cuenta${activeAccounts().length === 1 ? '' : 's'}`),
      kpi('En inversiones', money(w.inv), val.rows.length ? `${val.rows.length} posici${val.rows.length === 1 ? 'ón abierta' : 'ones abiertas'}` : 'Sin posiciones abiertas'),
    ].join('');

    // Cuentas
    const bal = W.balances(state.accounts, state.tx);
    const tiles = activeAccounts().map((a) => {
      const t = W.ACCOUNT_TYPES[a.type] || W.ACCOUNT_TYPES.otro;
      const b = bal[a.id] || 0;
      const inBase = a.currency !== base() ? money(C.makeFx(fx).toBase(b, a.currency)) : '';
      return `<div class="acc-tile">
        <div class="acc-top"><span class="acc-icon">${t.icon}</span>${esc(a.name)}</div>
        <div class="acc-type">${t.label}</div>
        <div class="acc-bal ${b < 0 ? 'neg' : ''}">${money(b, { ccy: a.currency })}</div>
        <div class="acc-sub">${inBase}</div>
        <div class="acc-actions">
          <button class="btn sm" data-acc-adjust="${a.id}">Ajustar saldo</button>
          <button class="btn sm" data-acc-edit="${a.id}">Editar</button>
        </div>
      </div>`;
    });
    tiles.push(`<div class="acc-tile inv" data-goto="inversiones" title="Ver inversiones">
        <div class="acc-top"><span class="acc-icon">📊</span>Inversiones</div>
        <div class="acc-type">Valor actual de tu cartera</div>
        <div class="acc-bal">${money(w.inv)}</div>
        <div class="acc-sub">${state.ops.length ? 'Resultado: ' + money(val.unrealized + pf.totals.realized + pf.totals.dividends, { sign: true }) : 'Sin operaciones'}</div>
      </div>`);
    $('#accGrid').innerHTML =
      (state.accounts.length
        ? ''
        : '<p class="acc-empty" style="grid-column:1/-1">Añade tus cuentas (banco, efectivo, ahorro…) con lo que tienes ahora en cada una para empezar a llevar el control.</p>') +
      tiles.join('');

    // Últimos movimientos
    const recent = sortedTx().slice(0, 7);
    $('#recentTable').innerHTML = recent.length
      ? `<tbody>${recent.map((t) => txRow(t, true)).join('')}</tbody>`
      : '<tbody><tr class="empty-row"><td>Aún no has apuntado gastos ni ingresos. Pulsa «+ Añadir».</td></tr></tbody>';

    renderMonth();
    renderCategorySettings();
    if ($('#tab-patrimonio').classList.contains('active')) renderWealthCharts();
  }

  function txAmountHtml(t) {
    const a = accById(t.accountId);
    const ccy = a ? a.currency : base();
    if (t.type === 'transferencia') return `<span class="muted">${money(C.num(t.amount), { ccy })}</span>`;
    const sign = t.type === 'gasto' ? -1 : 1;
    return `<span class="${sign < 0 ? 'amt-neg' : 'amt-pos'}">${money(sign * C.num(t.amount), { ccy, sign: true })}</span>`;
  }
  function txRow(t, compact) {
    const a = accById(t.accountId);
    const to = accById(t.toAccountId);
    const c = t.type === 'transferencia' ? { icon: '🔁', name: 'Transferencia' } : catInfo(t.category);
    const detail = t.type === 'transferencia' ? `${esc(a ? a.name : '?')} → ${esc(to ? to.name : '?')}` : esc(a ? a.name : 'Cuenta borrada');
    return `<tr class="tx-row" data-tx="${t.id}" style="cursor:pointer">
      ${compact ? '' : `<td>${fmtDate(t.date)}</td>`}
      <td><span style="font-size:18px;margin-right:6px">${c.icon}</span>${esc(t.note || c.name)}
        <span class="sub">${compact ? fmtDate(t.date) + ' · ' : ''}${t.note ? esc(c.name) + ' · ' : ''}${detail}</span></td>
      <td class="num">${txAmountHtml(t)}</td>
    </tr>`;
  }

  function renderMonth() {
    const fx = fxOpts();
    const m = viewMonth;
    $('#monthLabel').textContent = monthName(m);
    $('#monthNext').disabled = m >= today().slice(0, 7);
    const ms = W.monthSummary(state.accounts, state.tx, m, fx);
    const isCur = m === today().slice(0, 7);
    const days = isCur ? new Date().getDate() : new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate();
    $('#monthKpis').innerHTML = [
      kpi('Ingresos', money(ms.income), '', '', ms.income ? 'pos' : ''),
      kpi('Gastos', money(ms.expense), `${money(ms.expense / days)} al día de media`, '', ms.expense ? 'neg' : ''),
      kpi('Ahorro', money(ms.net, { sign: true }), ms.savingsRate != null ? `${pct(ms.savingsRate, false)} de los ingresos` : '', '', cls(ms.net)),
    ].join('');

    // Categorías con límites
    const budgets = state.settings.budgets || {};
    const cats = categories('gasto').filter((c) => ms.byCategory[c.id] || budgets[c.id] || budgetEdit);
    const prevMs = W.monthSummary(state.accounts, state.tx, shiftMonth(m, -1), fx);
    $('#budgetEditBtn').textContent = budgetEdit ? 'Hecho' : 'Editar límites';
    $('#catList').innerHTML = cats.length
      ? cats
          .sort((a, b) => (ms.byCategory[b.id] || 0) - (ms.byCategory[a.id] || 0))
          .map((c) => {
            const spent = ms.byCategory[c.id] || 0;
            const lim = C.num(budgets[c.id]);
            const ratio = lim > 0 ? spent / lim : null;
            const maxSpent = Math.max(...Object.values(ms.byCategory), 1);
            const width = lim > 0 ? Math.min(100, ratio * 100) : (spent / maxSpent) * 100;
            const barCls = ratio == null ? '' : ratio > 1 ? 'over' : ratio > 0.8 ? 'warn' : '';
            const prev = prevMs.byCategory[c.id] || 0;
            const sub = lim > 0
              ? ratio > 1 ? `⚠ Te has pasado ${money(spent - lim)}` : `Te quedan ${money(lim - spent)}`
              : prev ? `Mes anterior: ${money(prev)}` : '';
            return `<div class="cat-row">
              <span class="ci">${c.icon}</span>
              <span class="cn">${esc(c.name)}<small>${sub}</small></span>
              <span class="bar"><i class="${barCls}" style="width:${width}%"></i></span>
              <span class="cv">${
                budgetEdit
                  ? `<input class="price-input" type="number" min="0" step="1" data-budget="${c.id}" value="${lim || ''}" placeholder="Sin límite" />`
                  : `${money(spent)}${lim > 0 ? `<small>de ${money(lim)}</small>` : ''}`
              }</span>
            </div>`;
          })
          .join('')
      : '<p class="muted">No hay gastos este mes.</p>';

    // Filtros
    const catSel = $('#txCatFilter');
    const curCat = catSel.value;
    catSel.innerHTML =
      '<option value="">Todas las categorías</option>' +
      [...categories('gasto'), ...categories('ingreso'), AJUSTE].map((c) => `<option value="${c.id}">${c.icon} ${esc(c.name)}</option>`).join('');
    catSel.value = curCat;
    const accSel = $('#txAccFilter');
    const curAcc = accSel.value;
    accSel.innerHTML = '<option value="">Todas las cuentas</option>' + state.accounts.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('');
    accSel.value = curAcc;

    const q = $('#txSearch').value.trim().toLowerCase();
    const ty = $('#txTypeFilter').value;
    const list = sortedTx().filter(
      (t) =>
        t.date.startsWith(m) &&
        (!ty || t.type === ty) &&
        (!catSel.value || t.category === catSel.value) &&
        (!accSel.value || t.accountId === accSel.value || t.toAccountId === accSel.value) &&
        (!q || String(t.note || '').toLowerCase().includes(q) || catInfo(t.category).name.toLowerCase().includes(q))
    );
    $('#txCount').textContent = `${list.length} movimiento${list.length === 1 ? '' : 's'}`;
    $('#txTable').innerHTML = list.length
      ? `<thead><tr><th>Fecha</th><th>Concepto</th><th class="num">Importe</th></tr></thead><tbody>${list.map((t) => txRow(t)).join('')}</tbody>`
      : `<tbody><tr class="empty-row"><td>No hay movimientos en ${monthName(m)}.</td></tr></tbody>`;
  }

  function chartTheme() {
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    Chart.defaults.font.size = 12;
    Chart.defaults.color = css('--text-muted');
    Chart.defaults.plugins.tooltip.backgroundColor = css('--text-primary');
    Chart.defaults.plugins.tooltip.titleColor = css('--surface-1');
    Chart.defaults.plugins.tooltip.bodyColor = css('--surface-1');
    Chart.defaults.plugins.tooltip.padding = 10;
    Chart.defaults.plugins.tooltip.cornerRadius = 8;
    Chart.defaults.maintainAspectRatio = false;
    return {
      ink: css('--text-secondary'), grid: css('--grid'), surface: css('--surface-1'),
      s1: css('--series-1'), s2: css('--series-2'), s3: css('--series-3'), good: css('--good'), bad: css('--bad'),
    };
  }

  function renderWealthCharts() {
    Object.values(wcharts).forEach((c) => c.destroy());
    wcharts = {};
    const cvW = $('#chartWorth');
    const cvC = $('#chartCats');
    const cvIO = $('#chartIO');
    if (!window.Chart) {
      [cvW, cvC, cvIO].forEach((c) => chartMsg(c, 'No se pudo cargar la librería de gráficos (¿sin conexión?).'));
      return;
    }
    const th = chartTheme();
    const fx = fxOpts();
    const t0 = today();
    const yMoney = { grid: { color: th.grid }, border: { display: false }, ticks: { callback: (v) => money(v, { decimals: 0 }), maxTicksLimit: 6 } };

    // Evolución del patrimonio
    const opsSorted = C.sortOps(state.ops);
    const invNow = investmentsNow();
    const investedAt = (d) => (d >= t0 ? invNow : C.computePortfolio(opsSorted.filter((o) => o.date <= d), fx).totals.invested);
    investedAt.firstDate = opsSorted.length ? opsSorted[0].date : null;
    const series = W.netWorthSeries(state.accounts, state.tx, fx, investedAt, t0);
    if (series.length) {
      chartMsg(cvW, null);
      const labels = series.map((p) => {
        const [y, mo] = p.month.split('-').map(Number);
        return new Date(y, mo - 1, 1).toLocaleDateString('es-ES', { month: 'short', year: '2-digit' });
      });
      const ds = (label, key, color, fill) => ({
        label, data: series.map((p) => p[key]), borderColor: color, backgroundColor: fill ? hexA(color, 0.12) : color,
        fill: !!fill, borderWidth: 2, pointRadius: series.length > 18 ? 0 : 3, pointHoverRadius: 5, tension: 0.25,
      });
      wcharts.worth = new Chart(cvW, {
        type: 'line',
        data: { labels, datasets: [ds('Patrimonio total', 'total', th.s1, true), ds('En cuentas', 'cash', th.s2), ds('Inversiones', 'investments', th.s3)] },
        options: {
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { position: 'top', align: 'end', labels: { boxWidth: 10, boxHeight: 10, useBorderRadius: true, borderRadius: 2, color: th.ink } },
            tooltip: { callbacks: { label: (it) => ` ${it.dataset.label}: ${money(it.parsed.y)}` } },
          },
          scales: { x: { grid: { display: false } }, y: yMoney },
        },
      });
    } else chartMsg(cvW, 'Añade tus cuentas o inversiones para ver la evolución');

    // Gastos del mes por categoría
    const cur = t0.slice(0, 7);
    const ms = W.monthSummary(state.accounts, state.tx, cur, fx);
    const cats = Object.entries(ms.byCategory).sort((a, b) => b[1] - a[1]);
    $('#catChartNote').textContent = ms.expense ? `${money(ms.expense)} en total` : '';
    if (cats.length) {
      chartMsg(cvC, null);
      const top = cats.slice(0, 8);
      if (cats.length > 8) top.push(['__otros', cats.slice(8).reduce((s2, c) => s2 + c[1], 0)]);
      wcharts.cats = new Chart(cvC, {
        type: 'bar',
        data: {
          labels: top.map(([id]) => (id === '__otros' ? 'Otras' : `${catInfo(id).icon} ${catInfo(id).name}`)),
          datasets: [{ data: top.map((c) => c[1]), backgroundColor: th.s1, borderRadius: 4, borderSkipped: 'start', maxBarThickness: 22 }],
        },
        options: {
          indexAxis: 'y',
          plugins: { legend: { display: false }, tooltip: { callbacks: { label: (it) => ` ${money(it.parsed.x)} (${pct(it.parsed.x / ms.expense, false)})` } } },
          scales: { x: { ...yMoney, beginAtZero: true }, y: { grid: { display: false }, ticks: { color: th.ink } } },
        },
      });
    } else chartMsg(cvC, 'Sin gastos este mes');

    // Ingresos y gastos, 12 meses
    const months = W.monthRange(shiftMonth(cur, -11), cur);
    const sums = months.map((m) => W.monthSummary(state.accounts, state.tx, m, fx));
    if (sums.some((x) => x.income || x.expense)) {
      chartMsg(cvIO, null);
      wcharts.io = new Chart(cvIO, {
        type: 'bar',
        data: {
          labels: months.map((m) => {
            const [y, mo] = m.split('-').map(Number);
            return new Date(y, mo - 1, 1).toLocaleDateString('es-ES', { month: 'short' });
          }),
          datasets: [
            { label: 'Ingresos', data: sums.map((x) => x.income), backgroundColor: th.s1, borderRadius: 4, borderSkipped: 'start', maxBarThickness: 18 },
            { label: 'Gastos', data: sums.map((x) => x.expense), backgroundColor: th.s2, borderRadius: 4, borderSkipped: 'start', maxBarThickness: 18 },
          ],
        },
        options: {
          plugins: {
            legend: { position: 'top', align: 'end', labels: { boxWidth: 10, boxHeight: 10, useBorderRadius: true, borderRadius: 2, color: th.ink } },
            tooltip: {
              callbacks: {
                label: (it) => ` ${it.dataset.label}: ${money(it.parsed.y)}`,
                footer: (its) => `Ahorro: ${money(sums[its[0].dataIndex].net, { sign: true })}`,
              },
            },
          },
          scales: { x: { grid: { display: false } }, y: { ...yMoney, beginAtZero: true } },
        },
      });
    } else chartMsg(cvIO, 'Apunta tus gastos e ingresos para ver la comparación');
  }

  // ---------- Diálogo de movimiento ----------
  const txDlg = $('#txDialog');
  const txForm = $('#txForm');
  const txType = () => txForm.querySelector('input[name="type"]:checked').value;

  function ensureAccount() {
    if (activeAccounts().length) return true;
    toast('Primero crea una cuenta (por ejemplo, tu banco o el efectivo).');
    openAccount();
    return false;
  }

  function openTx(t, type) {
    if (!t && !ensureAccount()) return;
    editingTx = t ? t.id : null;
    txForm.reset();
    const ty = t ? t.type : type || 'gasto';
    txForm.querySelector(`input[name="type"][value="${ty}"]`).checked = true;
    const accOpts = state.accounts
      .filter((a) => !a.archived || (t && (a.id === t.accountId || a.id === t.toAccountId)))
      .map((a) => `<option value="${a.id}">${(W.ACCOUNT_TYPES[a.type] || W.ACCOUNT_TYPES.otro).icon} ${esc(a.name)} (${a.currency})</option>`)
      .join('');
    txForm.accountId.innerHTML = accOpts;
    txForm.toAccountId.innerHTML = accOpts;
    const lastAcc = state.settings.lastAccount && accById(state.settings.lastAccount) ? state.settings.lastAccount : activeAccounts()[0].id;
    txForm.accountId.value = t ? t.accountId : lastAcc;
    if (t && t.toAccountId) txForm.toAccountId.value = t.toAccountId;
    else {
      const other = activeAccounts().find((a) => a.id !== txForm.accountId.value);
      if (other) txForm.toAccountId.value = other.id;
    }
    txForm.amount.value = t ? t.amount : '';
    txForm.toAmount.value = t && t.toAmount != null ? t.toAmount : '';
    txForm.date.value = t ? t.date : today();
    txForm.note.value = t ? t.note || '' : '';
    $('#txDelete').classList.toggle('hidden', !t);
    $('#txSaveMore').classList.toggle('hidden', !!t);
    syncTx(t ? t.category : null);
    txDlg.showModal();
    setTimeout(() => txForm.amount.focus(), 30);
  }

  function syncTx(selectCat) {
    const ty = txType();
    const isTr = ty === 'transferencia';
    $('#txTitle').textContent = (editingTx ? 'Editar ' : 'Nuevo ') + (ty === 'gasto' ? 'gasto' : ty === 'ingreso' ? 'ingreso' : 'traspaso');
    if (!editingTx && ty === 'transferencia') $('#txTitle').textContent = 'Nueva transferencia';
    $('#txAccLabel').textContent = isTr ? 'Desde la cuenta' : ty === 'ingreso' ? 'Entra en la cuenta' : 'Pagado con';
    $('.tx-to', txForm).classList.toggle('hidden', !isTr);
    $('#txChips').classList.toggle('hidden', isTr);
    const from = accById(txForm.accountId.value);
    const to = accById(txForm.toAccountId.value);
    $('#txCcy').textContent = from ? from.currency : base();
    $('.tx-toamount', txForm).classList.toggle('hidden', !(isTr && from && to && from.currency !== to.currency));
    if (!isTr) {
      const current = selectCat || (txForm.querySelector('input[name="cat"]:checked') || {}).value;
      const list = categories(ty);
      if (current === 'ajuste') list.push(AJUSTE);
      $('#txChips').innerHTML = list
        .map((c) => `<label><input type="radio" name="cat" value="${c.id}" /><span>${c.icon} ${esc(c.name)}</span></label>`)
        .join('');
      const chosen = list.find((c) => c.id === current) ? current : list[0].id;
      txForm.querySelector(`input[name="cat"][value="${chosen}"]`).checked = true;
    }
  }
  txForm.addEventListener('change', (e) => {
    if (e.target.name === 'type') syncTx();
    if (e.target.name === 'accountId' || e.target.name === 'toAccountId') syncTx((txForm.querySelector('input[name="cat"]:checked') || {}).value);
  });

  function saveTx(keepOpen) {
    const ty = txType();
    const amount = Math.abs(C.num(txForm.amount.value));
    if (!(amount > 0)) return toast('Escribe un importe.');
    if (!txForm.date.value) return toast('Falta la fecha.');
    const t = {
      id: editingTx || uid(),
      type: ty,
      date: txForm.date.value,
      amount: Math.round(amount * 100) / 100,
      accountId: txForm.accountId.value,
      note: txForm.note.value.trim(),
    };
    if (ty === 'transferencia') {
      t.toAccountId = txForm.toAccountId.value;
      if (t.toAccountId === t.accountId) return toast('Elige dos cuentas distintas.');
      const from = accById(t.accountId);
      const to = accById(t.toAccountId);
      if (from.currency !== to.currency) {
        const ta = Math.abs(C.num(txForm.toAmount.value));
        if (!(ta > 0)) return toast('Indica cuánto llega a la otra cuenta.');
        t.toAmount = ta;
      }
    } else {
      t.category = (txForm.querySelector('input[name="cat"]:checked') || {}).value || (ty === 'gasto' ? 'otros_g' : 'otros_i');
    }
    if (editingTx) {
      const i = state.tx.findIndex((x) => x.id === editingTx);
      t.seq = state.tx[i].seq;
      state.tx[i] = t;
    } else {
      t.seq = ++state.seq;
      state.tx.push(t);
    }
    state.settings.lastAccount = t.accountId;
    save();
    render();
    toast(editingTx ? 'Movimiento actualizado' : ty === 'gasto' ? 'Gasto guardado' : ty === 'ingreso' ? 'Ingreso guardado' : 'Transferencia guardada');
    if (keepOpen) {
      const keepDate = txForm.date.value;
      const keepAcc = txForm.accountId.value;
      openTx(null, ty);
      txForm.date.value = keepDate;
      txForm.accountId.value = keepAcc;
    } else txDlg.close();
  }
  txForm.addEventListener('submit', (e) => {
    e.preventDefault();
    saveTx(false);
  });
  $('#txSaveMore').addEventListener('click', () => saveTx(true));
  $('#txDelete').addEventListener('click', () => {
    if (!editingTx || !confirm('¿Borrar este movimiento?')) return;
    state.tx = state.tx.filter((x) => x.id !== editingTx);
    save();
    render();
    txDlg.close();
    toast('Movimiento borrado');
  });
  document.addEventListener('click', (e) => {
    const row = e.target.closest('[data-tx]');
    if (row) openTx(state.tx.find((t) => t.id === row.dataset.tx));
  });

  // ---------- Cuentas ----------
  const accDlg = $('#accDialog');
  const accForm = $('#accForm');
  accForm.type.innerHTML = Object.entries(W.ACCOUNT_TYPES)
    .map(([k, v]) => `<option value="${k}">${v.icon} ${v.label}</option>`)
    .join('');
  function openAccount(a) {
    editingAcc = a ? a.id : null;
    accForm.reset();
    $('#accTitle').textContent = a ? 'Editar cuenta' : 'Nueva cuenta';
    accForm.name.value = a ? a.name : '';
    accForm.type.value = a ? a.type : 'banco';
    accForm.currency.value = a ? a.currency : base();
    accForm.initial.value = a ? a.initial : 0;
    accForm.initialDate.value = a ? a.initialDate || today() : today();
    $('.acc-initial-note', accForm).textContent = a
      ? 'Saldo inicial: lo que tenías en esa fecha. Para corregir el saldo de hoy, usa mejor «Ajustar saldo».'
      : 'Pon lo que tienes ahora mismo en esa cuenta. A partir de ahí, se actualiza con tus gastos e ingresos.';
    $$('.acc-initial', accForm)[0].firstChild.textContent = a ? 'Saldo inicial' : 'Saldo actual';
    $('#accDelete').classList.toggle('hidden', !a);
    accDlg.showModal();
    setTimeout(() => accForm.name.focus(), 30);
  }
  accForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = accForm.name.value.trim();
    if (!name) return toast('Ponle un nombre a la cuenta.');
    const data = {
      name,
      type: accForm.type.value,
      currency: accForm.currency.value,
      initial: C.num(accForm.initial.value),
      initialDate: accForm.initialDate.value || today(),
    };
    if (editingAcc) Object.assign(accById(editingAcc), data);
    else state.accounts.push({ id: uid(), archived: false, ...data });
    save();
    accDlg.close();
    render();
    toast(editingAcc ? 'Cuenta actualizada' : 'Cuenta creada');
  });
  $('#accDelete').addEventListener('click', () => {
    const a = accById(editingAcc);
    if (!a) return;
    const used = state.tx.some((t) => t.accountId === a.id || t.toAccountId === a.id);
    if (used) {
      if (!confirm(`«${a.name}» tiene movimientos. Se ocultará pero se conservará su historial. ¿Continuar?`)) return;
      a.archived = true;
    } else {
      if (!confirm(`¿Eliminar la cuenta «${a.name}»?`)) return;
      state.accounts = state.accounts.filter((x) => x.id !== a.id);
    }
    save();
    accDlg.close();
    render();
    toast('Cuenta eliminada');
  });

  // Ajuste de saldo
  const adjDlg = $('#adjDialog');
  const adjForm = $('#adjForm');
  let adjAcc = null;
  document.addEventListener('click', (e) => {
    const ed = e.target.closest('[data-acc-edit]');
    const ad = e.target.closest('[data-acc-adjust]');
    if (ed) openAccount(accById(ed.dataset.accEdit));
    if (ad) {
      adjAcc = accById(ad.dataset.accAdjust);
      const b = W.balances(state.accounts, state.tx)[adjAcc.id] || 0;
      $('#adjInfo').textContent = `Según la app, en «${adjAcc.name}» tienes ${money(b, { ccy: adjAcc.currency })}. ¿Cuánto tienes de verdad?`;
      adjForm.reset();
      adjForm.real.value = Math.round(b * 100) / 100;
      adjDlg.showModal();
      setTimeout(() => adjForm.real.select(), 30);
    }
  });
  adjForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const b = W.balances(state.accounts, state.tx)[adjAcc.id] || 0;
    const diff = Math.round((C.num(adjForm.real.value) - b) * 100) / 100;
    if (Math.abs(diff) < 0.005) {
      adjDlg.close();
      return toast('El saldo ya cuadra');
    }
    state.tx.push({
      id: uid(), seq: ++state.seq, type: diff > 0 ? 'ingreso' : 'gasto', amount: Math.abs(diff),
      accountId: adjAcc.id, category: 'ajuste', date: today(), note: 'Ajuste de saldo',
    });
    save();
    adjDlg.close();
    render();
    toast('Saldo ajustado');
  });

  $$('dialog [data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));

  // Navegación por meses, filtros y límites
  $('#monthPrev').addEventListener('click', () => {
    viewMonth = shiftMonth(viewMonth, -1);
    renderMonth();
  });
  $('#monthNext').addEventListener('click', () => {
    if (viewMonth < today().slice(0, 7)) viewMonth = shiftMonth(viewMonth, 1);
    renderMonth();
  });
  ['#txSearch', '#txTypeFilter', '#txCatFilter', '#txAccFilter'].forEach((sel) => $(sel).addEventListener('input', renderMonth));
  $('#budgetEditBtn').addEventListener('click', () => {
    budgetEdit = !budgetEdit;
    renderMonth();
  });
  $('#catList').addEventListener('change', (e) => {
    const id = e.target.dataset.budget;
    if (!id) return;
    state.settings.budgets = state.settings.budgets || {};
    const v = C.num(e.target.value);
    if (v > 0) state.settings.budgets[id] = v;
    else delete state.settings.budgets[id];
    save();
  });

  // Categorías propias
  function renderCategorySettings() {
    const cats = state.settings.categories || { gasto: [], ingreso: [] };
    const all = [...(cats.gasto || []).map((c) => ({ ...c, kind: 'gasto' })), ...(cats.ingreso || []).map((c) => ({ ...c, kind: 'ingreso' }))];
    $('#customCats').innerHTML = all.length
      ? all.map((c) => `<span class="custom-cat">${c.icon} ${esc(c.name)} <small class="muted">(${c.kind})</small><button data-delcat="${c.kind}|${c.id}" aria-label="Quitar">✕</button></span>`).join('')
      : '<p class="muted small">Aún no has creado ninguna.</p>';
  }
  $('#catForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    const kind = f.kind.value;
    const name = f.name.value.trim();
    if (!name) return;
    state.settings.categories = state.settings.categories || { gasto: [], ingreso: [] };
    (state.settings.categories[kind] = state.settings.categories[kind] || []).push({ id: 'c_' + uid(), name, icon: f.icon.value.trim() || (kind === 'gasto' ? '🏷️' : '💰') });
    save();
    f.reset();
    render();
    toast('Categoría añadida');
  });
  $('#customCats').addEventListener('click', (e) => {
    const b = e.target.closest('[data-delcat]');
    if (!b) return;
    const [kind, id] = b.dataset.delcat.split('|');
    if (state.tx.some((t) => t.category === id) && !confirm('Hay movimientos con esta categoría; se mostrarán como «Sin categoría». ¿Quitarla?')) return;
    state.settings.categories[kind] = state.settings.categories[kind].filter((c) => c.id !== id);
    save();
    render();
  });

  // =====================================================================
  //  GRÁFICOS DE COTIZACIÓN (TradingView, en un iframe aislado)
  // =====================================================================
  // Símbolos de TradingView conocidos para valores que no cotizan en EE. UU.
  // o cuyo ticker no coincide. El resto se puede corregir desde la propia vista.
  const TV_KNOWN = {
    INDRA: 'BME:IDR', SAP: 'XETR:SAP', 'YOC AG': 'XETR:YOC', VISA: 'NYSE:V', TSMC: 'NYSE:TSM',
    SAN: 'BME:SAN', ITX: 'BME:ITX', IBE: 'BME:IBE', BBVA: 'BME:BBVA', TEF: 'BME:TEF', REP: 'BME:REP',
  };
  let chartTicker = null; // ticker de tus operaciones que se está viendo
  let chartFree = null; // símbolo escrito a mano que no está en tus operaciones
  let tvLoaded = '';

  function tvSymbol(t) {
    const own = state.settings.tvSymbols && state.settings.tvSymbols[t];
    return own || TV_KNOWN[t] || t.replace(/\s+/g, '');
  }
  function isDark() {
    const r = document.documentElement.dataset.theme;
    return r ? r === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  }
  function tvUrl(symbol) {
    const cfg = {
      symbol,
      interval: 'D',
      timezone: 'Europe/Madrid',
      theme: isDark() ? 'dark' : 'light',
      style: '1',
      locale: 'es',
      withdateranges: true,
      allow_symbol_change: true,
      hide_side_toolbar: false,
      details: false,
      calendar: false,
      save_image: true,
      autosize: true,
      support_host: 'https://www.tradingview.com',
    };
    return 'https://www.tradingview-widget.com/embed-widget/advanced-chart/?locale=es#' + encodeURIComponent(JSON.stringify(cfg));
  }

  function chartTickers() {
    const open = val.rows.map((r) => r.ticker);
    const past = [...new Set(state.ops.map((o) => C.normTicker(o.ticker)))].filter((t) => !open.includes(t) && t !== 'RECOMPENSA').sort();
    return { open, past };
  }

  function openChart(t) {
    chartTicker = t;
    chartFree = null;
    state.settings.lastChart = t;
    save();
    showTab('graficos');
  }

  function renderChartsTab(force) {
    const { open, past } = chartTickers();
    if (!chartTicker && !chartFree) {
      const last = state.settings.lastChart;
      chartTicker = last && (open.includes(last) || past.includes(last)) ? last : open[0] || past[0] || null;
    }
    const chip = (t, kind) =>
      `<label title="${kind === 'open' ? 'En cartera' : 'Ya vendido'}"><input type="radio" name="chartSym" value="${esc(t)}" ${
        t === chartTicker && !chartFree ? 'checked' : ''
      } /><span>${kind === 'open' ? '●' : '○'} ${esc(t)}</span></label>`;
    const pastSel = past.includes(chartTicker) && !chartFree;
    $('#chartChips').innerHTML =
      open.map((t) => chip(t, 'open')).join('') +
      (pastSel ? chip(chartTicker, 'past') : '') +
      (chartFree ? `<label><input type="radio" name="chartSym" value="" checked /><span>🔎 ${esc(chartFree)}</span></label>` : '') +
      (past.length
        ? `<select id="pastSel" aria-label="Valores que ya vendiste"><option value="">Ya vendidos (${past.length})…</option>${past
            .map((t) => `<option value="${esc(t)}">${esc(t)}${pf.names[t] ? ' · ' + esc(pf.names[t]) : ''}</option>`)
            .join('')}</select>`
        : '');

    const symbol = chartFree || (chartTicker ? tvSymbol(chartTicker) : null);
    const frame = $('#tvFrame');
    if (!symbol) {
      frame.innerHTML = '<div class="chart-empty">Cuando tengas operaciones, aquí verás el gráfico de cada valor. También puedes buscar cualquier otro arriba.</div>';
      $('#tvSide').innerHTML = '';
      tvLoaded = '';
      return;
    }
    const url = tvUrl(symbol);
    if (force || tvLoaded !== url) {
      frame.innerHTML = `<iframe src="${url}" title="Gráfico de ${esc(symbol)}" allow="fullscreen" referrerpolicy="origin"></iframe>`;
      tvLoaded = url;
    }
    $('#tvOpen').href = 'https://es.tradingview.com/chart/?symbol=' + encodeURIComponent(symbol);
    renderChartSide();
  }

  function renderChartSide() {
    const side = $('#tvSide');
    if (chartFree) {
      side.innerHTML = `<h3>${esc(chartFree)}</h3><p class="muted small">Este valor no está en tus operaciones. Si lo compras, apúntalo con «+ Añadir → Operación de bolsa».</p><button class="btn" data-analyze="${esc(chartFree)}">Ver sus niveles y análisis →</button>`;
      return;
    }
    const t = chartTicker;
    const r = val.rows.find((x) => x.ticker === t);
    const ops = C.sortOps(state.ops.filter((o) => C.normTicker(o.ticker) === t)).reverse();
    const realized = pf.realized.filter((x) => x.ticker === t);
    const realizedB = realized.reduce((a, x) => a + x.gainB, 0);
    const name = pf.names[t] || '';
    let html = `<h3>${esc(t)}${name ? ` <span class="muted small">${esc(name)}</span>` : ''}</h3><button class="btn sm side-an" data-analyze="${esc(t)}">Soportes, resistencias y análisis →</button>`;
    if (r) {
      html += `<div class="side-grid">
        <div><span>Acciones</span><strong>${numFmt(r.qty)}</strong></div>
        <div><span>Precio medio</span><strong>${money(r.avg, { precise: true, ccy: r.ccy })}</strong></div>
        <div><span>Precio actual</span><strong>${r.price != null ? money(r.price, { precise: true, ccy: r.ccy }) : '—'}</strong></div>
        <div><span>Invertido</span><strong>${money(r.cost, { ccy: r.ccy })}</strong></div>
        <div><span>Valor actual</span><strong>${money(r.value, { ccy: r.ccy })}</strong></div>
        <div><span>G/P latente</span><strong class="${cls(r.pnl)}">${money(r.pnl, { sign: true, ccy: r.ccy })}<br /><small>${pct(r.pnlPct)}</small></strong></div>
      </div>
      <p class="muted small">Tu precio medio es <strong>${money(r.avg, { precise: true, ccy: r.ccy })}</strong>: si la cotización está por encima, vas ganando.</p>`;
    } else html += '<p class="muted small">Ya no tienes acciones de este valor.</p>';
    if (realized.length) html += `<p class="side-real">Resultado de tus ventas: <strong class="${cls(realizedB)}">${money(realizedB, { sign: true })}</strong></p>`;
    const opsHtml = ops
      .slice(0, 40)
      .map((o) => {
        const oc = o.currency || base();
        const res = pf.perOp[o.id] || {};
        const what = o.type === 'dividendo' ? money(C.num(o.price), { ccy: oc }) : `${numFmt(C.num(o.quantity))} × ${money(C.num(o.price), { precise: true, ccy: oc })}`;
        const gain = o.type === 'venta' ? `<small class="${cls(res.gain)}">${money(res.gain, { sign: true, ccy: oc })}</small>` : '';
        return `<div class="side-op"><span class="badge ${o.type}">${o.type === 'compra' ? 'Compra' : o.type === 'venta' ? 'Venta' : 'Div.'}</span><span>${fmtDate(o.date)}</span><span class="num">${what}${gain}</span></div>`;
      })
      .join('');
    html += `<h4>Tus operaciones</h4><div class="side-ops">${opsHtml || '<p class="muted small">Sin operaciones.</p>'}</div>
      <form class="tv-sym" id="tvSymForm">
        <label class="muted small">Símbolo en TradingView<input name="sym" value="${esc(tvSymbol(t))}" placeholder="p. ej. BME:SAN" /></label>
        <button class="btn sm" type="submit">Usar</button>
      </form>
      <p class="muted small">Si el gráfico no es el valor correcto (o es de otra bolsa), pon el mercado delante: <code>BME:</code> Madrid, <code>XETR:</code> Alemania, <code>EURONEXT:</code> París/Ámsterdam, <code>NASDAQ:</code>, <code>NYSE:</code>.</p>`;
    side.innerHTML = html;
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-chart]');
    if (b) {
      e.preventDefault();
      openChart(b.dataset.chart);
    }
  });
  $('#chartChips').addEventListener('change', (e) => {
    if ((e.target.name === 'chartSym' || e.target.id === 'pastSel') && e.target.value) openChart(e.target.value);
  });
  $('#chartSearch').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = e.target.q.value.trim().toUpperCase();
    if (!q) return;
    const own = chartTickers();
    if (own.open.includes(q) || own.past.includes(q)) return openChart(q);
    chartFree = q;
    e.target.reset();
    renderChartsTab();
  });
  $('#tvSide').addEventListener('submit', (e) => {
    if (e.target.id !== 'tvSymForm') return;
    e.preventDefault();
    const v = e.target.sym.value.trim().toUpperCase();
    state.settings.tvSymbols = state.settings.tvSymbols || {};
    if (v && v !== chartTicker) state.settings.tvSymbols[chartTicker] = v;
    else delete state.settings.tvSymbols[chartTicker];
    save();
    renderChartsTab(true);
    toast('Símbolo guardado');
  });

  // =====================================================================
  //  NOTICIAS CON IA (Gemini + búsqueda de Google)
  // =====================================================================
  const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
  const DEFAULT_MODELS = ['gemini-3.5-flash', 'gemini-3.7-flash', 'gemini-3.5-flash-lite'];
  const ai = () => state.settings.ai || {};
  let newsAbort = null;
  let newsShown = null; // id del informe que se está viendo

  function renderAiSettings() {
    const keyEl = $('#geminiKey');
    if (document.activeElement !== keyEl) keyEl.value = ai().key || '';
    const models = [...new Set([...(ai().models || DEFAULT_MODELS), ai().model].filter(Boolean))];
    const sel = $('#geminiModel');
    sel.innerHTML = models.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
    sel.value = ai().model || models[0];
  }
  $('#geminiKey').addEventListener('change', (e) => {
    state.settings.ai = { ...ai(), key: e.target.value.trim() };
    save();
    $('#geminiStatus').textContent = state.settings.ai.key ? 'Clave guardada. Pulsa «Comprobar clave» para ver los modelos disponibles.' : 'Clave eliminada.';
    renderNewsTab();
  });
  $('#geminiModel').addEventListener('change', (e) => {
    state.settings.ai = { ...ai(), model: e.target.value };
    save();
  });
  $('#geminiTest').addEventListener('click', async () => {
    const st = $('#geminiStatus');
    if (!ai().key) return (st.textContent = 'Primero pega tu clave.');
    st.textContent = 'Comprobando…';
    try {
      const r = await fetch(`${GEMINI_API}/models?pageSize=200`, { headers: { 'x-goog-api-key': ai().key } });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(geminiError(r.status, data));
      const names = (data.models || [])
        .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map((m) => m.name.replace(/^models\//, ''))
        .filter((n) => /^gemini-/.test(n) && !/(image|tts|audio|live|embedding|robotics|computer)/.test(n))
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      if (!names.length) throw new Error('La clave funciona, pero no aparece ningún modelo de texto disponible.');
      const keepModel = names.includes(ai().model) ? ai().model : names.find((n) => /flash$/.test(n) && !/lite/.test(n)) || names[0];
      state.settings.ai = { ...ai(), models: names, model: keepModel };
      save();
      renderAiSettings();
      st.innerHTML = `<span class="pos">✓ Clave correcta.</span> ${names.length} modelos disponibles; seleccionado <strong>${esc(keepModel)}</strong>.`;
    } catch (err) {
      st.innerHTML = `<span class="neg">${esc(err.message)}</span>`;
    }
  });

  function geminiError(status, data) {
    const msg = (data && data.error && data.error.message) || '';
    if (status === 400 && /API key/i.test(msg)) return 'La clave de Gemini no es válida. Revísala en Ajustes.';
    if (status === 401 || status === 403) return 'La clave de Gemini no es válida o no tiene permiso. Revísala en Ajustes.';
    if (status === 404) return 'Ese modelo ya no existe. Pulsa «Comprobar clave» en Ajustes para elegir otro.';
    if (status === 429) return `Google ha rechazado la petición (código 429)${msg ? ': ' + msg : ''}`;
    if (status >= 500) return 'Los servidores de Gemini están saturados. Prueba de nuevo en un momento.';
    return msg || `Error ${status} al contactar con Gemini.`;
  }

  function newsPrompt(ticker, extra, withPos, search = true) {
    const now = new Date();
    const fecha = now.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    let pos = '';
    if (withPos) {
      const r = val.rows.find((x) => x.ticker === ticker);
      if (r) pos = `\nContexto del usuario: tiene ${numFmt(r.qty)} acciones con un precio medio de compra de ${money(r.avg, { precise: true, ccy: r.ccy })}${r.price != null ? ` (último precio que tiene apuntado: ${money(r.price, { precise: true, ccy: r.ccy })})` : ''}. Tenlo en cuenta en la última sección.`;
      else pos = '\nContexto del usuario: ahora mismo no tiene acciones de este valor.';
    }
    return `Hoy es ${fecha}. Eres un analista financiero que escribe en español de España, claro y directo, para un inversor particular joven.

${search ? `Investiga con la búsqueda de Google la acción con ticker «${ticker}» (si el ticker es ambiguo, elige la empresa más conocida y dilo). Usa SOLO información actual y verificable; indica la fecha de cada dato y no inventes cifras. Si algo no lo encuentras, dilo.` : `Habla de la acción con ticker «${ticker}» (si el ticker es ambiguo, elige la empresa más conocida y dilo). NO tienes acceso a internet: usa lo que sepas, di al principio en una línea en negrita hasta qué fecha llega tu información y no inventes noticias ni cifras recientes.`}${pos}

Escribe el informe en Markdown con exactamente estas secciones:

## Resumen rápido
Tres o cuatro frases: qué es la empresa, cómo va la acción últimamente (precio aproximado y tendencia, con fecha) y lo más importante que está pasando.

## Últimas noticias
Entre 5 y 8 puntos, del más reciente al más antiguo, cada uno con su fecha (día y mes) y por qué importa para la acción.

## Qué dicen los analistas
Consenso de recomendaciones (cuántos dicen comprar / mantener / vender si se sabe), precio objetivo medio y rango, y cambios recientes de recomendación de bancos o casas de análisis con su fecha. Incluye la visión a corto plazo (próximas semanas o meses).

## Próximos eventos a vigilar
Resultados trimestrales, juntas, lanzamientos, datos macro u otros catalizadores con su fecha si se conoce.

## A favor y en contra
Una lista de puntos a favor y otra de riesgos.

## Consideraciones para tu decisión
Qué haría bien en tener en cuenta un inversor ahora mismo (escenarios, niveles o señales a vigilar, horizonte temporal). Sé concreto pero equilibrado.
${extra ? `\n## Tu pregunta\nResponde a esta pregunta del usuario: «${extra}»\n` : ''}
Termina con una línea en cursiva recordando que es un resumen automático, que puede contener errores y que no es asesoramiento financiero personalizado.`;
  }

  // Inserta marcas [n] de las fuentes en el texto según groundingSupports (índices en bytes UTF-8)
  function addCitations(text, meta) {
    const sup = (meta && meta.groundingSupports) || [];
    if (!sup.length) return text;
    const bytes = new TextEncoder().encode(text);
    const inserts = sup
      .filter((s2) => s2.segment && s2.segment.endIndex != null && (s2.groundingChunkIndices || []).length)
      .map((s2) => ({ at: s2.segment.endIndex, mark: ' ' + [...new Set(s2.groundingChunkIndices)].slice(0, 3).map((i) => `[${i + 1}]`).join('') }))
      .sort((a, b) => b.at - a.at);
    let out = bytes;
    const enc = new TextEncoder();
    for (const ins of inserts) {
      if (ins.at > out.length) continue;
      while (ins.at > 0 && (out[ins.at - 1] === 10 || out[ins.at - 1] === 32)) ins.at--; // la marca va antes del salto de línea
      const m = enc.encode(ins.mark);
      const merged = new Uint8Array(out.length + m.length);
      merged.set(out.subarray(0, ins.at), 0);
      merged.set(m, ins.at);
      merged.set(out.subarray(ins.at), ins.at + m.length);
      out = merged;
    }
    return new TextDecoder().decode(out);
  }

  // Markdown sencillo y seguro (se escapa todo el HTML antes de dar formato)
  function mdToHtml(md, sources) {
    const inline = (t) =>
      esc(t)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<em>$2</em>')
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
        .replace(/\[(\d{1,2})\]/g, (m0, n) => {
          const src = sources[+n - 1];
          return src ? `<a class="cite" href="${esc(src.uri)}" target="_blank" rel="noopener" title="${esc(src.title)}">${n}</a>` : m0;
        });
    const lines = md.replace(/\r/g, '').split('\n');
    let html = '';
    let list = null;
    let para = [];
    let table = null;
    const flushPara = () => {
      if (para.length) html += `<p>${inline(para.join(' '))}</p>`;
      para = [];
    };
    const flushList = () => {
      if (list) html += `</${list}>`;
      list = null;
    };
    const flushTable = () => {
      if (!table) return;
      const [head, ...body] = table.filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r));
      const cells = (r) => r.replace(/^\s*\||\|\s*$/g, '').split('|').map((c) => inline(c.trim()));
      html += `<div class="table-wrap"><table class="data"><thead><tr>${cells(head).map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body
        .map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join('')}</tr>`)
        .join('')}</tbody></table></div>`;
      table = null;
    };
    for (const raw of lines) {
      const line = raw.trimEnd();
      let m;
      if (/^\s*\|.*\|\s*$/.test(line)) {
        flushPara();
        flushList();
        (table = table || []).push(line);
        continue;
      } else flushTable();
      if (!line.trim()) {
        flushPara();
        flushList();
      } else if ((m = line.match(/^(#{1,4})\s+(.*)$/))) {
        flushPara();
        flushList();
        const lvl = Math.min(4, m[1].length + 1);
        html += `<h${lvl}>${inline(m[2])}</h${lvl}>`;
      } else if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) {
        flushPara();
        if (list !== 'ul') {
          flushList();
          html += '<ul>';
          list = 'ul';
        }
        html += `<li>${inline(m[1])}</li>`;
      } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
        flushPara();
        if (list !== 'ol') {
          flushList();
          html += '<ol>';
          list = 'ol';
        }
        html += `<li>${inline(m[1])}</li>`;
      } else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
        flushPara();
        flushList();
        html += '<hr />';
      } else {
        flushList();
        para.push(line.trim());
      }
    }
    flushPara();
    flushList();
    flushTable();
    return html;
  }

  // Orden de modelos a probar: el elegido primero y después los demás «flash» (los que suelen tener uso gratuito)
  function modelsToTry() {
    const avail = ai().models && ai().models.length ? ai().models : DEFAULT_MODELS;
    const rank = (m) => (/pro/.test(m) ? 3 : /lite/.test(m) ? 1 : /flash/.test(m) ? 0 : 2) + (/preview|exp/.test(m) ? 0.5 : 0);
    const rest = avail.filter((m) => m !== ai().model).sort((a, b) => rank(a) - rank(b) || b.localeCompare(a, 'en', { numeric: true }));
    return [...new Set([ai().model || avail[0], ...rest])].slice(0, 6);
  }
  function retryAfter(data) {
    const d = ((data && data.error && data.error.details) || []).find((x) => /RetryInfo/.test(x['@type'] || ''));
    const secs = d && parseFloat(d.retryDelay);
    return secs > 0 ? Math.ceil(secs) : null;
  }

  async function generateNews(ticker, extra, withPos, opts = {}) {
    const search = opts.search !== false;
    const out = $('#newsOut');
    const btn = $('#newsBtn');
    if (newsAbort) newsAbort.abort();
    newsAbort = new AbortController();
    const started = Date.now();
    btn.disabled = true;
    let current = '';
    const doing = () => (search ? 'Gemini está buscando en Google y redactando el informe' : 'Gemini está redactando el informe (sin búsqueda)') + (current ? ` con ${current}` : '');
    out.innerHTML = `<div class="card news-loading"><div class="spinner"></div><div><strong>Preparando el informe de ${esc(ticker)}…</strong><br /><span class="muted small" id="newsElapsed">${doing()}. Suele tardar entre 10 y 40 segundos.</span></div><button class="btn sm" id="newsCancel">Cancelar</button></div>`;
    const timer = setInterval(() => {
      const el = $('#newsElapsed');
      if (el) el.textContent = `${doing()}… ${Math.round((Date.now() - started) / 1000)} s`;
    }, 1000);
    $('#newsCancel').onclick = () => newsAbort && newsAbort.abort();
    const attempts = [];
    try {
      let data = null;
      let used = null;
      for (const model of modelsToTry()) {
        current = model;
        const body = { contents: [{ role: 'user', parts: [{ text: newsPrompt(ticker, extra, withPos, search) }] }] };
        if (search) body.tools = [{ google_search: {} }];
        const r = await fetch(`${GEMINI_API}/models/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          signal: newsAbort.signal,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': ai().key },
          body: JSON.stringify(body),
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok) {
          data = d;
          used = model;
          break;
        }
        attempts.push({ model, status: r.status, msg: (d.error && d.error.message) || '', wait: retryAfter(d) });
        // Clave mala o petición incorrecta: no tiene sentido probar otros modelos
        if (![429, 404, 500, 503].includes(r.status)) break;
      }
      if (!data) throw Object.assign(new Error('fallos'), { attempts });

      const cand = (data.candidates || [])[0];
      const raw = cand && cand.content && (cand.content.parts || []).map((p) => p.text || '').join('');
      if (!raw) throw new Error(cand && cand.finishReason === 'SAFETY' ? 'Gemini no ha querido responder a esta petición.' : 'Gemini no ha devuelto ningún texto. Prueba otra vez.');
      if (used !== ai().model) {
        state.settings.ai = { ...ai(), model: used }; // se queda con el modelo que funciona
        renderAiSettings();
        toast(`Se ha usado ${used}: ${attempts[0] ? attempts[0].model + ' no estaba disponible' : ''}`);
      }
      const meta = cand.groundingMetadata || {};
      const sources = (meta.groundingChunks || []).map((c) => ({ title: (c.web && c.web.title) || 'Fuente', uri: (c.web && c.web.uri) || '' })).filter((x) => x.uri);
      const report = {
        id: uid(),
        ticker,
        extra,
        withPos,
        search,
        at: new Date().toISOString(),
        model: used,
        text: addCitations(raw, meta),
        sources,
        suggestions: (meta.searchEntryPoint && meta.searchEntryPoint.renderedContent) || '',
      };
      state.news = [report, ...(state.news || [])].slice(0, 40);
      save();
      newsShown = report.id;
      newsAbort = null;
      renderNewsTab();
      window.scrollTo({ top: $('#newsOut').offsetTop - 80, behavior: 'smooth' });
    } catch (err) {
      if (err.name === 'AbortError') out.innerHTML = '<div class="card muted">Informe cancelado.</div>';
      else if (err.attempts) out.innerHTML = newsErrorHtml(err.attempts, search);
      else out.innerHTML = `<div class="card"><p class="neg"><strong>No se pudo generar el informe.</strong></p><p>${esc(err.message === 'Failed to fetch' ? 'No hay conexión con Gemini. Comprueba tu internet.' : err.message)}</p></div>`;
      newsRetry = { ticker, extra, withPos };
    } finally {
      clearInterval(timer);
      btn.disabled = false;
      newsAbort = null;
    }
  }
  let newsRetry = null;

  function newsErrorHtml(attempts, search) {
    const first = attempts[0] || {};
    const all429 = attempts.length && attempts.every((a) => a.status === 429);
    const wait = Math.max(0, ...attempts.map((a) => a.wait || 0));
    let explain;
    if (first.status === 400 || first.status === 401 || first.status === 403) explain = geminiError(first.status, { error: { message: first.msg } });
    else if (all429 && search)
      explain = `Google ha rechazado la petición con ${attempts.length === 1 ? 'el modelo' : `los ${attempts.length} modelos que he probado`}. Como tu uso es bajo, lo más probable es que <strong>la búsqueda de Google no esté incluida en el plan gratuito</strong> de esos modelos, o que el modelo no tenga uso gratuito. Abajo tienes la explicación exacta de Google.`;
    else if (all429) explain = 'Google ha rechazado la petición con todos los modelos probados (código 429). Abajo tienes la explicación exacta de Google.';
    else explain = 'Gemini ha devuelto un error. Abajo tienes la explicación exacta de Google.';
    return `<div class="card">
      <p class="neg"><strong>No se pudo generar el informe.</strong></p>
      <p>${explain}${wait ? ` Google indica que se puede reintentar en unos ${wait} s.` : ''}</p>
      <div class="row-gap">
        <button class="btn" data-news-retry="search">↻ Reintentar</button>
        ${search && all429 ? '<button class="btn primary" data-news-retry="nosearch">Generar sin búsqueda de Google</button>' : ''}
      </div>
      ${search && all429 ? '<p class="muted small">Sin búsqueda, Gemini escribe con lo que ya sabe: no tendrá las noticias de los últimos días y te dirá hasta qué fecha llega su información.</p>' : ''}
      <details class="news-err"><summary>Respuesta de Google</summary>${attempts
        .map((a) => `<p><strong>${esc(a.model)}</strong> · código ${a.status}<br /><code>${esc(a.msg || '(sin mensaje)')}</code></p>`)
        .join('')}</details>
    </div>`;
  }

  function renderNewsTab() {
    const tickers = [...new Set([...val.rows.map((r) => r.ticker), ...state.ops.map((o) => C.normTicker(o.ticker))])].filter((t) => t !== 'RECOMPENSA');
    $('#newsTickers').innerHTML = tickers.map((t) => `<option value="${esc(t)}">${esc(pf.names[t] || '')}</option>`).join('');
    $('#newsNoKey').classList.toggle('hidden', !!ai().key);
    $('#newsBtn').disabled = !ai().key || !!newsAbort;
    const list = state.news || [];
    const fmtAt = (iso) => new Date(iso).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    $('#newsHist').innerHTML = list.length
      ? list
          .map(
            (n) => `<button class="news-item ${n.id === newsShown ? 'active' : ''}" data-news="${n.id}">
              <strong>${esc(n.ticker)}</strong><span class="muted small">${fmtAt(n.at)}</span>
              ${n.extra ? `<span class="muted small news-q">${esc(n.extra)}</span>` : ''}
            </button>`
          )
          .join('')
      : '<p class="muted small">Aquí se guardan tus informes para que puedas volver a leerlos.</p>';
    if (newsAbort) return; // hay uno generándose
    const n = list.find((x) => x.id === newsShown);
    const out = $('#newsOut');
    if (!n) {
      out.innerHTML = list.length ? '' : '<div class="card news-empty muted">Escribe una acción arriba y pulsa «Generar informe».</div>';
      return;
    }
    const ageH = (Date.now() - new Date(n.at)) / 3600000;
    out.innerHTML = `<article class="card news-report">
      <div class="news-head">
        <div><h2>${esc(n.ticker)}${pf.names[n.ticker] ? ` <span class="muted">${esc(pf.names[n.ticker])}</span>` : ''}</h2>
        <span class="muted small">Generado el ${new Date(n.at).toLocaleString('es-ES', { dateStyle: 'long', timeStyle: 'short' })} con ${esc(n.model)}${ageH > 24 ? ' · <strong>puede estar desactualizado</strong>' : ''}</span></div>
        <div class="news-actions">
          <button class="btn sm" data-news-redo="${n.id}">↻ Actualizar</button>
          <button class="btn sm" data-chart="${esc(n.ticker)}">📈 Gráfico</button>
          <button class="btn sm" data-news-copy="${n.id}">Copiar</button>
          <button class="btn sm danger" data-news-del="${n.id}" aria-label="Borrar informe">✕</button>
        </div>
      </div>
      ${n.search === false ? '<p class="note">⚠ Informe generado <strong>sin búsqueda de Google</strong>: está basado en lo que la IA ya sabía y puede no incluir las noticias más recientes.</p>' : ''}
      <div class="md">${mdToHtml(n.text, n.sources || [])}</div>
      ${
        n.sources && n.sources.length
          ? `<h4>Fuentes</h4><ol class="news-src">${n.sources.map((x) => `<li><a href="${esc(x.uri)}" target="_blank" rel="noopener">${esc(x.title)}</a></li>`).join('')}</ol>`
          : ''
      }
      ${n.suggestions ? `<iframe class="news-sugg" sandbox="allow-popups allow-popups-to-escape-sandbox" title="Búsquedas de Google" srcdoc="${esc(n.suggestions)}"></iframe>` : ''}
      <p class="muted small">Texto generado automáticamente por Gemini a partir de búsquedas en Google. Puede contener errores o datos desfasados: comprueba lo importante en las fuentes. No es asesoramiento financiero.</p>
    </article>`;
  }

  $('#newsForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    const ticker = f.ticker.value.trim().toUpperCase();
    if (!ticker) return;
    if (!ai().key) return toast('Primero añade tu clave de Gemini en Ajustes.');
    generateNews(ticker, f.extra.value.trim(), f.withPos.checked);
  });
  $('#newsHist').addEventListener('click', (e) => {
    const b = e.target.closest('[data-news]');
    if (!b) return;
    newsShown = b.dataset.news;
    renderNewsTab();
  });
  $('#newsOut').addEventListener('click', async (e) => {
    const redo = e.target.closest('[data-news-redo]');
    const cp = e.target.closest('[data-news-copy]');
    const del = e.target.closest('[data-news-del]');
    const find = (id) => (state.news || []).find((x) => x.id === id);
    if (redo) {
      const n = find(redo.dataset.newsRedo);
      if (n) generateNews(n.ticker, n.extra || '', !!n.withPos);
    }
    const rt = e.target.closest('[data-news-retry]');
    if (rt && newsRetry) generateNews(newsRetry.ticker, newsRetry.extra, newsRetry.withPos, { search: rt.dataset.newsRetry !== 'nosearch' });
    if (cp) {
      const n = find(cp.dataset.newsCopy);
      const txt = n.text + (n.sources.length ? '\n\nFuentes:\n' + n.sources.map((x, i) => `[${i + 1}] ${x.title}: ${x.uri}`).join('\n') : '');
      try {
        await navigator.clipboard.writeText(txt);
        toast('Informe copiado');
      } catch (err) {
        toast('No se pudo copiar');
      }
    }
    if (del && confirm('¿Borrar este informe?')) {
      state.news = (state.news || []).filter((x) => x.id !== del.dataset.newsDel);
      newsShown = null;
      save();
      renderNewsTab();
    }
  });

  // ---------- Ajustes: impuestos, seguridad ----------
  function renderSecuritySettings() {
    const mode = taxMode();
    $$('input[name="taxMode"]').forEach((r) => (r.checked = r.value === mode));
    $('#taxRate').value = state.settings.tax && state.settings.tax.rate ? state.settings.tax.rate : '';
    $('#autoLockSel').value = String(state.settings.autoLock ?? 10);
  }
  $$('input[name="taxMode"]').forEach((r) =>
    r.addEventListener('change', () => {
      state.settings.tax = { ...(state.settings.tax || {}), mode: r.value };
      if (r.value === 'custom' && !C.num(state.settings.tax.rate)) {
        state.settings.tax.rate = 19;
        $('#taxRate').value = 19;
      }
      save();
      render();
    })
  );
  $('#taxRate').addEventListener('change', (e) => {
    state.settings.tax = { mode: 'custom', rate: Math.max(0, Math.min(100, C.num(e.target.value))) };
    save();
    render();
  });
  $('#autoLockSel').addEventListener('change', (e) => {
    state.settings.autoLock = parseInt(e.target.value, 10);
    save();
    toast(state.settings.autoLock ? `Se bloqueará tras ${state.settings.autoLock} min sin usarla` : 'Bloqueo automático desactivado');
  });
  $('#pwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const problem = passwordProblem(f.next.value, f.next2.value);
    if (problem) return toast(problem);
    const btn = f.querySelector('button');
    btn.disabled = true;
    btn.textContent = 'Cambiando…';
    try {
      await V._queue; // espera a que terminen los guardados pendientes
      session = await V.changePassword(f.current.value, f.next.value, state);
      f.reset();
      toast('Contraseña cambiada');
    } catch (err) {
      toast(err.wrong ? 'La contraseña actual no es correcta' : 'No se pudo cambiar la contraseña');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Cambiar contraseña';
    }
  });

  function passwordProblem(p, p2) {
    if (p.length < 4) return 'La contraseña debe tener al menos 4 caracteres.';
    if (p !== p2) return 'Las contraseñas no coinciden.';
    return '';
  }

  // ---------- Bloqueo automático ----------
  let lastActivity = Date.now();
  ['pointerdown', 'keydown', 'wheel', 'touchstart', 'mousemove'].forEach((ev) =>
    document.addEventListener(ev, () => (lastActivity = Date.now()), { passive: true })
  );
  function lockNow() {
    session = null;
    state = emptyState();
    location.reload(); // borra todo de la memoria
  }
  function checkIdle() {
    const mins = state.settings.autoLock ?? 10;
    if (session && mins > 0 && Date.now() - lastActivity > mins * 60000) lockNow();
  }
  $('#lockBtnTop').addEventListener('click', lockNow);

  // ---------- Arranque tras desbloquear ----------
  let started = false;
  function start() {
    if (started) return;
    started = true;
    document.body.classList.remove('locked');
    lastActivity = Date.now();
    tickClock();
    setInterval(tickClock, 1000);
    render();
    renderSecuritySettings();
    const initial = location.hash.replace('#', '');
    showTab(initial && ($('#tab-' + initial) || initial === 'inversiones') ? initial : 'patrimonio');
    refreshFx();
    refreshPrices();
    setInterval(() => document.visibilityState === 'visible' && refreshPrices(), 5 * 60 * 1000);
    setInterval(refreshFx, 60 * 60 * 1000);
    setInterval(checkIdle, 15000);
    document.addEventListener('visibilitychange', checkIdle);
  }

  // ---------- Pantalla de bloqueo ----------
  const lockForm = $('#lockForm');
  const lockPass = $('#lockPass');
  const lockPass2 = $('#lockPass2');
  const lockMsg = $('#lockMsg');
  const lockBtn = $('#lockBtn');
  let lockMode = 'unlock';

  function lockClock() {
    const now = new Date();
    $('#lockTime').textContent = now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    $('#lockDate').textContent = now.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    if (lockMode === 'unlock') {
      const g = V.guard();
      const wait = Math.ceil((g.until - Date.now()) / 1000);
      if (wait > 0) {
        lockBtn.disabled = true;
        lockMsg.className = 'lock-msg';
        lockMsg.textContent = `Demasiados intentos. Espera ${wait >= 60 ? Math.ceil(wait / 60) + ' min' : wait + ' s'}.`;
      } else if (lockBtn.disabled && lockBtn.dataset.busy !== '1') {
        lockBtn.disabled = false;
        lockMsg.textContent = '';
      }
    }
  }

  function setupLock() {
    lockClock();
    setInterval(lockClock, 1000);
    if (!V.available()) {
      lockMode = 'error';
      $('#lockSub').textContent = 'Este navegador no permite cifrar los datos.';
      lockMsg.textContent = 'Abre la app con un navegador actualizado (Chrome, Firefox, Safari o Edge).';
      lockBtn.disabled = true;
      return;
    }
    if (V.exists()) {
      lockMode = 'unlock';
    } else {
      lockMode = 'setup';
      const legacy = V.readLegacy();
      $('#lockSub').textContent = legacy
        ? 'Crea una contraseña. Tus datos actuales se cifrarán con ella.'
        : 'Bienvenido. Crea una contraseña para proteger tus datos.';
      $('#lockPass2Wrap').classList.remove('hidden');
      lockPass.setAttribute('autocomplete', 'new-password');
      lockBtn.textContent = 'Crear contraseña y entrar';
      $('#lockForgot').classList.add('hidden');
    }
    setTimeout(() => lockPass.focus(), 50);
  }

  function lockError(msg) {
    lockMsg.className = 'lock-msg';
    lockMsg.textContent = msg;
    lockForm.classList.remove('shake');
    void lockForm.offsetWidth;
    lockForm.classList.add('shake');
    lockPass.select();
  }

  lockForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (lockBtn.disabled) return;
    const pass = lockPass.value;
    if (!pass) return lockError('Escribe tu contraseña.');
    lockBtn.disabled = true;
    lockBtn.dataset.busy = '1';
    const label = lockBtn.textContent;
    lockBtn.textContent = lockMode === 'setup' ? 'Cifrando…' : 'Comprobando…';
    lockMsg.className = 'lock-msg info';
    lockMsg.textContent = '';
    try {
      if (lockMode === 'setup') {
        const problem = passwordProblem(pass, lockPass2.value);
        if (problem) throw Object.assign(new Error(problem), { user: true });
        const data = normalize(V.readLegacy());
        session = await V.create(pass, data);
        state = data;
      } else {
        const res = await V.open(pass);
        session = res.session;
        state = normalize(res.data);
      }
      lockPass.value = lockPass2.value = '';
      start();
    } catch (err) {
      lockBtn.textContent = label;
      if (err.user) lockError(err.message);
      else if (err.wrong) {
        const g = V.guard();
        const left = 5 - g.fails;
        lockError(left > 0 ? `Contraseña incorrecta. ${left === 1 ? 'Queda 1 intento' : `Quedan ${left} intentos`} antes de tener que esperar.` : 'Contraseña incorrecta.');
      } else lockError('No se pudieron abrir los datos.');
    } finally {
      lockBtn.dataset.busy = '';
      if (!started) {
        lockBtn.disabled = false;
        lockClock();
      }
    }
  });

  $('#lockEye').addEventListener('click', () => {
    const show = lockPass.type === 'password';
    lockPass.type = lockPass2.type = show ? 'text' : 'password';
    $('#lockEye').setAttribute('aria-label', show ? 'Ocultar contraseña' : 'Mostrar contraseña');
    lockPass.focus();
  });
  $('#lockForgot').addEventListener('click', () => $('#lockForgotBox').classList.toggle('hidden'));
  $('#lockWipe').addEventListener('click', () => {
    if (!confirm('Se borrarán todas las operaciones guardadas en este navegador. ¿Seguro?')) return;
    V.wipe();
    location.reload();
  });

  // ---------- Corrección manual de la ganancia realizada ----------
  const realDialog = $('#realDialog');
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#realEditBtn')) return;
    const t = pf.totals;
    $('#realInfo').innerHTML =
      `Calculada con tus ventas (método FIFO): <strong>${money(t.realizedCalc, { sign: true })}</strong>.` +
      (t.realizedAdj ? ` Ahora tiene un ajuste de ${money(t.realizedAdj, { sign: true })}.` : '') +
      ' Si no cuadra, lo más habitual es que una operación tenga mal la cantidad, el precio, la comisión o la moneda: puedes corregirla en <a href="#operaciones" data-goto="operaciones" data-close>Operaciones</a> con «Editar». Si prefieres fijar la cifra a mano, escríbela aquí.';
    realDialog.querySelector('[name=real]').value = Math.round(t.realized * 100) / 100;
    $('#realClear').classList.toggle('hidden', !t.realizedAdj);
    realDialog.showModal();
  });
  $('#realInfo').addEventListener('click', (e) => {
    if (e.target.closest('[data-goto]')) realDialog.close();
  });
  $('#realForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = parseFloat(String(e.target.real.value).replace(',', '.'));
    if (!Number.isFinite(v)) return;
    const adj = Math.round((v - pf.totals.realizedCalc) * 100) / 100;
    state.settings.realizedAdj = adj || 0;
    save();
    render();
    realDialog.close();
    toast(adj ? 'Ganancia realizada corregida' : 'Ajuste quitado');
  });
  $('#realClear').addEventListener('click', () => {
    state.settings.realizedAdj = 0;
    save();
    render();
    realDialog.close();
    toast('Ajuste quitado: vuelve a la cifra calculada');
  });

  // ---------- Puente para otros módulos (pestaña Análisis) ----------
  window.GApp = {
    get state() {
      return state;
    },
    save,
    toast,
    esc,
    money,
    pct,
    showTab,
    mdToHtml,
    modelsToTry,
    geminiApi: GEMINI_API,
    ai: () => ai(),
    quoteKey: () => quoteKey(),
    fx: () => fxOpts(),
    today: () => today(),
    symbolFor: (t) => ((state.settings.symbols || {})[t] || t),
    rerender: () => render(),
    uid: () => uid(),
    tickers: () => (pf ? chartTickers() : { open: [], past: [] }),
    position(t) {
      if (!val || !t) return null;
      const k = C.normTicker(t);
      const r = val.rows.find((x) => x.ticker === k);
      return r ? { ticker: r.ticker, qty: r.qty, avg: r.avg, ccy: r.ccy, name: r.name } : null;
    },
  };

  setupLock();
})();
