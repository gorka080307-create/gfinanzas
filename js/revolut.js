/*
 * gfinanzas — importar operaciones desde Revolut
 * Lee el «Account statement» de la cuenta de inversión de Revolut en CSV
 * (Invest → Más → Documentos → Stocks → Account statement → CSV) y lo convierte
 * en operaciones de la app. El archivo se lee solo en el navegador.
 *
 * Columnas: Date, Ticker, Type, Quantity, Price per share, Total Amount, Currency, FX Rate
 */
(function (root) {
  'use strict';

  // ---------- Lectura del CSV (funciones puras) ----------
  /** Separa respetando comillas con un separador concreto. */
  function splitWith(text, sep) {
    const rows = [];
    let row = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"' && text[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === sep) {
        row.push(cur);
        cur = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cur);
        if (row.some((c) => c.trim() !== '')) rows.push(row);
        row = [];
        cur = '';
      } else cur += ch;
    }
    row.push(cur);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    return rows;
  }

  const strip = (s) =>
    String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z]/g, '');

  const COLS = {
    date: ['date', 'fecha', 'datetime', 'time'],
    ticker: ['ticker', 'symbol', 'simbolo', 'valor'],
    type: ['type', 'tipo', 'transactiontype'],
    qty: ['quantity', 'cantidad', 'shares', 'qty'],
    price: ['pricepershare', 'precioporaccion', 'price', 'precio'],
    total: ['totalamount', 'importetotal', 'amount', 'importe', 'total'],
    ccy: ['currency', 'divisa', 'moneda'],
    fx: ['fxrate', 'tipodecambio', 'exchangerate'],
  };

  /** «USD 1,234.56», «$120.21», «-EUR 5,00», «1.234,56 €» → número */
  function money(s) {
    let t = String(s ?? '').trim();
    if (!t) return { v: null, ccy: null };
    const code = (t.match(/\b([A-Z]{3})\b/) || [])[1] || (/€/.test(t) ? 'EUR' : /\$/.test(t) ? 'USD' : /£/.test(t) ? 'GBP' : null);
    const neg = /^-|\(-?|-\s*[A-Z$€£]/.test(t) || /^\(.*\)$/.test(t);
    t = t.replace(/[^0-9.,]/g, '');
    if (!t) return { v: null, ccy: code };
    const lc = t.lastIndexOf(',');
    const ld = t.lastIndexOf('.');
    if (lc > -1 && ld > -1) t = lc > ld ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
    else if (lc > -1) {
      // Solo comas: decimal si hay 1–2 cifras detrás (o más de 3), miles si hay exactamente 3 y más de una coma
      const after = t.length - lc - 1;
      const many = (t.match(/,/g) || []).length > 1;
      t = !many && after !== 3 ? t.replace(',', '.') : after === 3 && !many && /^\d{1,3},\d{3}$/.test(t) ? t.replace(',', '') : many ? t.replace(/,/g, '') : t.replace(',', '.');
    }
    const v = parseFloat(t);
    return { v: Number.isFinite(v) ? (neg ? -v : v) : null, ccy: code };
  }

  function toDate(s) {
    const t = String(s || '').trim();
    let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) {
      // Con hora UTC: fecha en hora española (las operaciones de EE. UU. caen el mismo día)
      if (/T\d{2}:\d{2}/.test(t) && /Z|[+-]\d{2}:?\d{2}$/.test(t)) {
        const d = new Date(t);
        if (!isNaN(d)) return { date: d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' }), ts: d.getTime() };
      }
      return { date: `${m[1]}-${m[2]}-${m[3]}`, ts: Date.parse(t.replace(' ', 'T')) || Date.parse(`${m[1]}-${m[2]}-${m[3]}`) };
    }
    m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (m) {
      const d = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      return { date: d, ts: Date.parse(`${d}T${(m[4] || '0').padStart(2, '0')}:${m[5] || '00'}:${m[6] || '00'}`) };
    }
    const p = Date.parse(t);
    if (!isNaN(p)) return { date: new Date(p).toLocaleDateString('sv-SE'), ts: p };
    return null;
  }

  const r2 = (v) => Math.round(v * 100) / 100;

  /**
   * Convierte el texto del CSV en operaciones.
   * Devuelve { ops, skipped: {tipo: n}, warnings: [], fees, from, to, tickers }
   */
  function parse(text) {
    text = String(text || '').replace(/^\uFEFF/, '');
    const firstLine = text.split(/\r?\n/)[0] || '';
    const sep = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
    const rows = splitWith(text, sep);
    if (rows.length < 2) throw new Error('El archivo está vacío o no tiene filas.');
    // Busca la cabecera (puede haber líneas de título antes)
    let hIdx = rows.findIndex((r) => {
      const n = r.map(strip);
      return n.some((c) => COLS.date.includes(c)) && n.some((c) => COLS.type.includes(c));
    });
    if (hIdx < 0) throw new Error('No parece un extracto de Revolut: no encuentro las columnas «Date» y «Type». Descarga el «Account statement» de Stocks en formato CSV.');
    const head = rows[hIdx].map(strip);
    const col = {};
    for (const [k, names] of Object.entries(COLS)) {
      col[k] = head.findIndex((h) => names.includes(h));
      if (col[k] < 0) col[k] = head.findIndex((h) => names.some((n) => h.startsWith(n)));
    }
    if (col.ticker < 0 || col.total < 0) throw new Error('Faltan columnas en el archivo (Ticker o Total Amount). Asegúrate de que es el «Account statement», no el de pérdidas y ganancias.');

    const ops = [];
    const skipped = {};
    const warnings = [];
    let fees = 0;
    let feeCcy = null;
    const body = rows.slice(hIdx + 1);
    body.forEach((r, i) => {
      const get = (k) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');
      const rawType = get('type').toUpperCase();
      if (!rawType) return;
      const dt = toDate(get('date'));
      const ticker = get('ticker').toUpperCase().replace(/\s+/g, '');
      const qtyM = money(get('qty'));
      const priceM = money(get('price'));
      const totalM = money(get('total'));
      const ccy = (get('ccy').toUpperCase().match(/[A-Z]{3}/) || [])[0] || totalM.ccy || priceM.ccy || 'USD';
      const q = qtyM.v != null ? Math.abs(qtyM.v) : 0;
      const p = priceM.v != null ? Math.abs(priceM.v) : 0;
      const total = totalM.v != null ? Math.abs(totalM.v) : 0;
      const line = hIdx + i + 2;
      const ext = ['rv', get('date'), ticker, rawType, get('qty'), get('price'), get('total')].join('|');
      const kind = /^BUY/.test(rawType) ? 'compra' : /^SELL/.test(rawType) ? 'venta' : /DIVIDEND/.test(rawType) && !/TAX/.test(rawType) ? 'dividendo' : /SPLIT/.test(rawType) ? 'split' : /FEE/.test(rawType) ? 'fee' : null;
      if (!kind) {
        const k = rawType.replace(/\s+-\s+.*$/, '').trim();
        skipped[k] = (skipped[k] || 0) + 1;
        return;
      }
      if (!dt) {
        warnings.push(`Línea ${line}: fecha que no entiendo («${get('date')}»), se omite.`);
        return;
      }
      if (kind === 'fee') {
        fees += total;
        feeCcy = feeCcy || ccy;
        skipped['Comisiones de custodia'] = (skipped['Comisiones de custodia'] || 0) + 1;
        return;
      }
      if (!ticker) {
        warnings.push(`Línea ${line}: ${rawType} sin ticker, se omite.`);
        return;
      }
      if (kind === 'compra' || kind === 'venta') {
        let qty = q;
        let price = p;
        if (!(qty > 0) && price > 0 && total > 0) qty = total / price;
        if (!(price > 0) && qty > 0 && total > 0) price = total / qty;
        if (!(qty > 0) || !(price > 0)) {
          warnings.push(`Línea ${line}: ${rawType} de ${ticker} sin cantidad o precio, se omite.`);
          return;
        }
        const gross = qty * price;
        let commission = total > 0 ? (kind === 'compra' ? total - gross : gross - total) : 0;
        commission = commission > 0.005 ? r2(commission) : 0;
        if (commission > gross * 0.1 + 1) {
          warnings.push(`Línea ${line}: la comisión calculada de ${ticker} (${commission} ${ccy}) parece demasiado alta; se ha puesto a 0. Revísala.`);
          commission = 0;
        }
        ops.push({ type: kind, date: dt.date, ts: dt.ts, ticker, currency: ccy, quantity: +qty.toFixed(8), price: +price.toFixed(6), commission, notes: `Revolut · ${rawType}`, ext, line });
      } else if (kind === 'dividendo') {
        if (!(total > 0)) {
          warnings.push(`Línea ${line}: dividendo de ${ticker} sin importe, se omite.`);
          return;
        }
        ops.push({ type: 'dividendo', date: dt.date, ts: dt.ts, ticker, currency: ccy, quantity: 0, price: r2(total), commission: 0, notes: 'Revolut · dividendo (importe neto que indica Revolut)', ext, line });
      } else if (kind === 'split') {
        const sq = qtyM.v;
        if (sq > 0) ops.push({ type: 'compra', date: dt.date, ts: dt.ts, ticker, currency: ccy, quantity: +sq.toFixed(8), price: 0, commission: 0, notes: 'Revolut · split (acciones añadidas sin coste)', ext, line, split: true });
        else warnings.push(`Línea ${line}: contrasplit de ${ticker} (${get('qty')} acciones). No se puede importar automáticamente: revisa sus acciones a mano.`);
      }
    });
    ops.sort((a, b) => a.ts - b.ts || a.line - b.line);
    const dates = ops.map((o) => o.date).sort();
    return {
      ops,
      skipped,
      warnings,
      fees: r2(fees),
      feeCcy,
      from: dates[0] || null,
      to: dates[dates.length - 1] || null,
      tickers: [...new Set(ops.map((o) => o.ticker))].sort(),
      count: { compra: ops.filter((o) => o.type === 'compra' && !o.split).length, venta: ops.filter((o) => o.type === 'venta').length, dividendo: ops.filter((o) => o.type === 'dividendo').length, split: ops.filter((o) => o.split).length },
    };
  }

  /** ¿Ya existe una operación equivalente? (importada antes, o apuntada a mano) */
  function findDup(op, existing) {
    return existing.find(
      (e) =>
        (e.ext && e.ext === op.ext) ||
        (String(e.ticker).toUpperCase() === op.ticker &&
          e.type === op.type &&
          e.date === op.date &&
          (op.type === 'dividendo' ? Math.abs(Number(e.price) - op.price) < 0.02 : Math.abs(Number(e.quantity) - op.quantity) < 1e-4))
    );
  }

  const api = { parse, money, toDate, findDup };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
    return;
  }
  root.GRevolut = api;

  // ---------- Interfaz ----------
  const A = root.GApp;
  if (!A) return;
  const $ = (s, el = document) => el.querySelector(s);
  const esc = A.esc;
  const dlg = $('#revDialog');
  let parsed = null;

  const fd = (d) => (d ? d.split('-').reverse().join('/') : '');
  const nf = (v, d = 4) => (Number(v) || 0).toLocaleString('es-ES', { maximumFractionDigits: d });

  function open() {
    parsed = null;
    $('#revFile').value = '';
    $('#revStep1').classList.remove('hidden');
    $('#revStep2').classList.add('hidden');
    $('#revErr').textContent = '';
    $('#revGo').disabled = true;
    $('#revBack').classList.add('hidden');
    dlg.showModal();
  }

  function summarize() {
    const ex = A.state.ops;
    const mode = dlg.querySelector('[name=revMode]:checked').value;
    const fresh = mode === 'replace' ? parsed.ops : parsed.ops.filter((o) => !findDup(o, ex));
    const dups = parsed.ops.length - fresh.length;
    const c = parsed.count;
    const sk = Object.entries(parsed.skipped);
    $('#revSummary').innerHTML = `
      <div class="rev-kpis">
        <div><b>${c.compra}</b><span>compras</span></div>
        <div><b>${c.venta}</b><span>ventas</span></div>
        <div><b>${c.dividendo}</b><span>dividendos</span></div>
        ${c.split ? `<div><b>${c.split}</b><span>splits</span></div>` : ''}
        <div><b>${parsed.tickers.length}</b><span>valores</span></div>
      </div>
      <p class="small">Del <strong>${fd(parsed.from)}</strong> al <strong>${fd(parsed.to)}</strong> · ${parsed.tickers.map(esc).join(', ')}</p>
      ${
        mode === 'add'
          ? `<p class="small">${dups ? `<strong>${dups}</strong> ${dups === 1 ? 'ya estaba en la app (importada antes o apuntada a mano con la misma fecha y cantidad) y no se duplicará' : 'ya estaban en la app (importadas antes o apuntadas a mano con la misma fecha y cantidad) y no se duplicarán'}. ` : ''}Se añadirán <strong>${fresh.length}</strong> operaciones.</p>`
          : `<p class="small rev-danger">Se borrarán tus <strong>${ex.length}</strong> operaciones actuales y se sustituirán por las <strong>${parsed.ops.length}</strong> de Revolut. Antes, descarga una copia en Ajustes si quieres poder volver atrás.</p>`
      }
      ${sk.length ? `<p class="muted small">Filas que no son operaciones y se ignoran: ${sk.map(([k, n]) => `${esc(k.toLowerCase())} (${n})`).join(', ')}.${parsed.fees ? ` Las comisiones de custodia suman ${nf(parsed.fees, 2)} ${esc(parsed.feeCcy || '')}.` : ''}</p>` : ''}
      ${parsed.warnings.length ? `<ul class="rev-warn">${parsed.warnings.slice(0, 8).map((w) => `<li>${esc(w)}</li>`).join('')}${parsed.warnings.length > 8 ? `<li>… y ${parsed.warnings.length - 8} avisos más</li>` : ''}</ul>` : ''}
      <div class="table-wrap rev-table"><table class="data">
        <thead><tr><th>Fecha</th><th>Tipo</th><th>Valor</th><th class="num">Acciones</th><th class="num">Precio / importe</th><th class="num">Comisión</th><th></th></tr></thead>
        <tbody>${parsed.ops
          .slice()
          .reverse()
          .slice(0, 300)
          .map((o) => {
            const dup = mode === 'add' && findDup(o, ex);
            return `<tr class="${dup ? 'rev-dup' : ''}"><td>${fd(o.date)}</td><td>${o.split ? 'split' : o.type}</td><td><b>${esc(o.ticker)}</b></td><td class="num">${o.type === 'dividendo' ? '' : nf(o.quantity, 6)}</td><td class="num">${nf(o.price, 4)} ${esc(o.currency)}</td><td class="num">${o.commission ? nf(o.commission, 2) : ''}</td><td class="small muted">${dup ? 'ya está' : ''}</td></tr>`;
          })
          .join('')}</tbody></table></div>`;
    $('#revGo').disabled = !fresh.length;
    $('#revGo').textContent = mode === 'replace' ? `Sustituir por ${parsed.ops.length} operaciones` : `Importar ${fresh.length} operaciones`;
    $('#revAdjRow').classList.toggle('hidden', !(Number(A.state.settings.realizedAdj) || 0));
  }

  $('#revFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    $('#revErr').textContent = '';
    try {
      if (/\.(xlsx?|pdf)$/i.test(f.name)) throw new Error('Este archivo no es CSV. En Revolut, al descargar el Account statement, elige el formato CSV (no Excel ni PDF).');
      parsed = parse(await f.text());
      if (!parsed.ops.length) throw new Error('No he encontrado compras, ventas ni dividendos en el archivo. Comprueba que es el Account statement de Stocks y que el periodo incluye tus operaciones.');
      $('#revStep1').classList.add('hidden');
      $('#revStep2').classList.remove('hidden');
      $('#revBack').classList.remove('hidden');
      summarize();
    } catch (err) {
      parsed = null;
      $('#revErr').textContent = err.message;
    }
  });
  dlg.addEventListener('change', (e) => {
    if (e.target.name === 'revMode' && parsed) summarize();
  });
  $('#revBack').addEventListener('click', () => {
    parsed = null;
    $('#revFile').value = '';
    $('#revStep1').classList.remove('hidden');
    $('#revStep2').classList.add('hidden');
    $('#revBack').classList.add('hidden');
    $('#revGo').disabled = true;
  });
  $('#revGo').addEventListener('click', () => {
    if (!parsed) return;
    const st = A.state;
    const mode = dlg.querySelector('[name=revMode]:checked').value;
    if (mode === 'replace' && st.ops.length && !confirm(`Se borrarán tus ${st.ops.length} operaciones actuales y se sustituirán por las de Revolut. ¿Seguro?`)) return;
    const incoming = mode === 'replace' ? parsed.ops : parsed.ops.filter((o) => !findDup(o, st.ops));
    if (mode === 'replace') st.ops = [];
    for (const o of incoming) {
      const { ts, line, split, ...op } = o;
      st.ops.push({ id: A.uid(), seq: ++st.seq, name: '', src: 'revolut', ...op });
      // Precio de referencia si no hay otro más reciente
      if (op.type !== 'dividendo' && op.price > 0) {
        const prev = st.prices[op.ticker];
        if (!prev || !prev.date || (prev.date <= op.date && prev.source !== 'auto' && prev.source !== 'manual')) st.prices[op.ticker] = { price: op.price, date: op.date, source: 'op' };
      }
    }
    if ($('#revClearAdj').checked) st.settings.realizedAdj = 0;
    A.save();
    A.rerender();
    dlg.close();
    A.toast(`${incoming.length} operaciones importadas de Revolut`);
    A.showTab('operaciones');
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-revolut]')) {
      e.preventDefault();
      open();
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);
