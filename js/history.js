/*
 * gfinanzas — acceso a datos de mercado (Twelve Data)
 * Cliente compartido por las pestañas Análisis y Rentabilidad:
 *   - respeta el límite del plan gratuito (8 consultas por minuto) con una cola
 *   - guarda en memoria, solo durante la sesión, lo ya descargado (no se escribe
 *     nada en el navegador sin cifrar, para no revelar qué valores tienes)
 */
(function () {
  'use strict';

  const TD = 'https://api.twelvedata.com';
  const PER_MIN = 7; // uno de margen sobre los 8 del plan gratuito
  const SUFFIX = { MC: 'BME', DE: 'XETR', F: 'FSX', PA: 'Euronext', AS: 'Euronext', BR: 'Euronext', LS: 'Euronext', MI: 'MTA', L: 'LSE', SW: 'SIX', TO: 'TSX', HK: 'HKEX', T: 'JPX' };
  const TV_EX = { BME: 'BME', XETR: 'XETR', EURONEXT: 'Euronext', LSE: 'LSE', SIX: 'SIX', MIL: 'MTA', NASDAQ: 'NASDAQ', NYSE: 'NYSE', AMEX: 'AMEX', TSX: 'TSX' };

  const key = () => {
    const s = window.GApp && window.GApp.state && window.GApp.state.settings;
    return (s && s.td && s.td.key) || '';
  };

  function parseSym(raw) {
    const s = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
    if (!s) return null;
    const m = s.match(/^([A-Z0-9\-]+)\.([A-Z]{1,2})$/);
    if (m && SUFFIX[m[2]]) return { symbol: m[1], exchange: SUFFIX[m[2]], key: s, own: m[1] };
    if (s.includes(':')) {
      const [a, b] = s.split(':');
      if (TV_EX[a]) return { symbol: b, exchange: TV_EX[a], key: s, own: b };
      return { symbol: a, exchange: TV_EX[b] || b, key: s, own: a };
    }
    return { symbol: s, exchange: '', key: s, own: s };
  }

  // ---------- Cola con límite por minuto ----------
  const stamps = [];
  let chain = Promise.resolve();
  let pausedUntil = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function slot() {
    const p = chain.then(async () => {
      for (;;) {
        const now = Date.now();
        while (stamps.length && now - stamps[0] > 60000) stamps.shift();
        if (now < pausedUntil) {
          await sleep(pausedUntil - now);
          continue;
        }
        if (stamps.length < PER_MIN) break;
        await sleep(60000 - (now - stamps[0]) + 250);
      }
      stamps.push(Date.now());
    });
    chain = p.catch(() => {});
    return p;
  }
  /** Consultas en espera o hechas en el último minuto (para mostrar progreso). */
  const pending = { n: 0 };

  function tdError(code, msg) {
    let text = msg || `Error ${code} del servidor de datos.`;
    if (code === 401) text = 'La clave de Twelve Data no es válida. Revísala en Ajustes → Datos de mercado.';
    else if (code === 429) text = /day|daily/i.test(msg) ? 'Has gastado las consultas gratuitas de hoy en Twelve Data. Se renuevan a medianoche (hora UTC).' : 'Se ha alcanzado el límite de consultas por minuto del plan gratuito.';
    else if (code === 404 || /symbol|not found/i.test(msg)) text = 'No se encuentra ese valor. Revisa el ticker (para bolsas no estadounidenses usa, por ejemplo, SAN.MC o BME:SAN).';
    else if (code === 403 || /plan|upgrade|available starting/i.test(msg)) text = 'Este valor o mercado no está incluido en el plan gratuito de Twelve Data (que cubre sobre todo EE. UU.).';
    return Object.assign(new Error(text), { code, limit: code === 429, daily: code === 429 && /day|daily/i.test(msg), api: msg });
  }

  async function td(path, params, keyOverride, retry = true) {
    const u = new URL(TD + '/' + path);
    for (const [k, v] of Object.entries(params || {})) if (v !== '' && v != null) u.searchParams.set(k, v);
    u.searchParams.set('apikey', keyOverride || key());
    pending.n++;
    try {
      await slot();
      let r;
      try {
        r = await fetch(u);
      } catch (e) {
        throw Object.assign(new Error('No hay conexión con el servidor de datos. Comprueba tu internet.'), { net: true });
      }
      const j = await r.json().catch(() => ({}));
      const code = j.code || (r.ok ? 0 : r.status);
      if (j.status === 'error' || code >= 400) {
        const err = tdError(code, j.message || '');
        if (err.limit && !err.daily && retry) {
          pausedUntil = Date.now() + 61000;
          return td(path, params, keyOverride, false);
        }
        throw err;
      }
      return j;
    } finally {
      pending.n--;
    }
  }

  // ---------- Históricos diarios (caché en memoria) ----------
  const mem = new Map();
  const TTL = 30 * 60000;
  /**
   * Cierres diarios de un valor desde `start` (YYYY-MM-DD).
   * Devuelve { bars: [[fecha, cierre]], ccy, meta } o lanza error.
   */
  async function daily(raw, start) {
    const sym = typeof raw === 'string' ? parseSym(raw) : raw;
    const k = 'd:' + sym.key;
    const hit = mem.get(k);
    if (hit && Date.now() - hit.at < TTL && (!start || hit.start <= start)) return hit.data;
    const j = await td('time_series', { symbol: sym.symbol, exchange: sym.exchange, interval: '1day', start_date: start, outputsize: 5000, order: 'asc' });
    const bars = (j.values || []).map((v) => [v.datetime.slice(0, 10), Number(v.close)]).filter((x) => Number.isFinite(x[1]));
    const data = { bars, ccy: (j.meta && j.meta.currency) || 'USD', meta: j.meta || {} };
    mem.set(k, { at: Date.now(), start, data });
    return data;
  }
  /** Tipo de cambio diario «1 base = X moneda». */
  async function fxDaily(base, ccy, start) {
    const k = 'fx:' + base + ccy;
    const hit = mem.get(k);
    if (hit && Date.now() - hit.at < TTL * 4 && (!start || hit.start <= start)) return hit.data;
    const j = await td('time_series', { symbol: `${base}/${ccy}`, interval: '1day', start_date: start, outputsize: 5000, order: 'asc' });
    const data = (j.values || []).map((v) => [v.datetime.slice(0, 10), Number(v.close)]).filter((x) => x[1] > 0);
    mem.set(k, { at: Date.now(), start, data });
    return data;
  }

  window.GHist = { td, daily, fxDaily, parseSym, key, pending, tdError };
})();
