/* search.js — detector de choques, conteo de combinaciones sin choque y búsqueda de las mejores K.
 * Sin producto cartesiano: backtracking con poda, materias de menos a más grupos, máscara de bits por grupo
 * (choque = a & b), max-heap con las K mejores y cota inferior (parcial + mínimo de las materias restantes).
 *
 * Problema (lo arma ui.js):
 *   { W, H, K,
 *     malla: { hueco, dia, diaUnaClase, bonusFlex },
 *     materias: [ { codigo, groups: [ { id, mask: Uint32Array(W), dias: bitmask 6 bits, pen } ] } ] }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SGASearch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** Dos grupos chocan si comparten alguna franja (día+hora, cualquier modalidad). */
  function clash(a, b) {
    for (let i = 0; i < a.length; i++) if ((a[i] & b[i]) !== 0) return true;
    return false;
  }

  function popcount(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return (((x + (x >>> 4)) & 0x0F0F0F0F) * 0x01010101) >>> 24;
  }

  /** Métricas de malla de un conjunto de grupos: huecos (horas libres entre clases), días usados, días con una sola clase. */
  function mallaMetrics(groups, W, H) {
    const union = new Uint32Array(W);
    groups.forEach(g => { for (let i = 0; i < W; i++) union[i] |= g.mask[i]; });
    let huecos = 0, dias = 0, solo = 0;
    for (let d = 0; d < 6; d++) {
      let first = -1, last = -1, cnt = 0;
      for (let h = 0; h < H; h++) {
        const bit = d * H + h;
        if (union[bit >>> 5] & (1 << (bit & 31))) { if (first < 0) first = h; last = h; cnt++; }
      }
      if (cnt === 0) continue;
      dias++;
      huecos += (last - first + 1) - cnt;
      let n = 0;
      groups.forEach(g => { if (g.dias & (1 << d)) n++; });
      if (n === 1) solo++;
    }
    return { huecos, dias, solo };
  }

  /** Materias que conservan al menos un grupo alternativo sin choque con el resto de la malla. */
  function flexibility(problem, chosen) {
    const { W, materias } = problem;
    let flex = 0;
    const others = new Uint32Array(W);
    const flexMat = [];
    for (let i = 0; i < materias.length; i++) {
      others.fill(0);
      for (let j = 0; j < materias.length; j++) {
        if (j === i) continue;
        const m = materias[j].groups[chosen[j]].mask;
        for (let k = 0; k < W; k++) others[k] |= m[k];
      }
      let ok = false;
      const gs = materias[i].groups;
      for (let a = 0; a < gs.length && !ok; a++) if (a !== chosen[i] && !clash(gs[a].mask, others)) ok = true;
      flexMat.push(ok);
      if (ok) flex++;
    }
    return { flex, flexMat };
  }

  function scoreCombo(problem, chosen) {
    const { malla, W, H, materias } = problem;
    const groups = chosen.map((c, i) => materias[i].groups[c]);
    let pen = 0;
    groups.forEach(g => { pen += g.pen; });
    const m = mallaMetrics(groups, W, H);
    const f = flexibility(problem, chosen);
    const penMalla = m.huecos * malla.hueco + m.dias * malla.dia + m.solo * malla.diaUnaClase;
    const bonus = f.flex * malla.bonusFlex;
    return { score: pen + penMalla - bonus, penGrupos: pen, penMalla, bonus, flex: f.flex, flexMat: f.flexMat, malla: m };
  }

  /** Ordena materias de menos a más grupos y los grupos de cada una por penalización creciente. */
  function prepare(problem) {
    const order = problem.materias.map((m, i) => i).sort((a, b) => problem.materias[a].groups.length - problem.materias[b].groups.length || a - b);
    const materias = order.map(i => {
      const m = problem.materias[i];
      const idx = m.groups.map((g, k) => k).sort((a, b) => m.groups[a].pen - m.groups[b].pen || a - b);
      return { codigo: m.codigo, groups: idx.map(k => m.groups[k]) };
    });
    return Object.assign({}, problem, { materias, orden: order });
  }

  /** Índices de grupo dentro del problema original a partir de los del problema preparado (ordenado). */
  function remapFor(problem, p) {
    return p.materias.map((m, d) => {
      const orig = problem.materias[p.orden[d]].groups;
      return m.groups.map(g => orig.indexOf(g));
    });
  }

  /** Cuenta combinaciones sin choque (y, opcionalmente, en cuántas aparece cada grupo). */
  function countCombos(problem, opts) {
    opts = opts || {};
    const p = prepare(problem);
    const n = p.materias.length, W = p.W;
    const perGroup = opts.perGroup ? p.materias.map(m => new Float64Array(m.groups.length)) : null;
    let cartesian = 1;
    p.materias.forEach(m => { cartesian *= m.groups.length; });
    if (n === 0) return { total: 0, cartesian: 0, descartadas: 0, perGroup: {} };
    const acc = []; for (let i = 0; i <= n; i++) acc.push(new Uint32Array(W));
    const pick = new Array(n);
    let total = 0, nodes = 0;
    const onProgress = opts.onProgress;
    // muestra reservoir (determinista) de combinaciones, para calibrar el semáforo
    const N = opts.sample || 0, samples = [];
    let seed = 12345;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const remap = N ? remapFor(problem, p) : null;
    function rec(i) {
      if (i === n) {
        total++;
        if (N) {
          const j = samples.length < N ? samples.length : Math.floor(rnd() * total);
          if (j < N) {
            const chosen = new Array(n);
            for (let d = 0; d < n; d++) chosen[p.orden[d]] = remap[d][pick[d]];
            samples[j] = chosen;
          }
        }
        if (perGroup) for (let d = 0; d < n; d++) perGroup[d][pick[d]]++;
        return;
      }
      const gs = p.materias[i].groups, cur = acc[i], nxt = acc[i + 1];
      for (let a = 0; a < gs.length; a++) {
        const m = gs[a].mask;
        let bad = false;
        for (let k = 0; k < W; k++) if (cur[k] & m[k]) { bad = true; break; }
        if (bad) { if (i === 0 && onProgress) onProgress((a + 1) / gs.length); continue; }
        for (let k = 0; k < W; k++) nxt[k] = cur[k] | m[k];
        pick[i] = a;
        nodes++;
        rec(i + 1);
        if (i === 0 && onProgress) onProgress((a + 1) / gs.length);
      }
    }
    rec(0);
    let pg = null;
    if (perGroup) {
      pg = {};
      p.materias.forEach((m, d) => m.groups.forEach((g, a) => { pg[g.id] = perGroup[d][a]; }));
    }
    return { total, cartesian, descartadas: cartesian - total, perGroup: pg, nodos: nodes, samples };
  }

  /* max-heap: la raíz es la peor combinación guardada (mayor puntaje; a igual puntaje, menor flexibilidad). */
  function worse(a, b) { return a.score > b.score + 1e-9 || (Math.abs(a.score - b.score) <= 1e-9 && a.flex < b.flex); }
  function heapPush(h, x) { h.push(x); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (worse(h[i], h[p])) { const t = h[i]; h[i] = h[p]; h[p] = t; i = p; } else break; } }
  function heapReplaceRoot(h, x) {
    h[0] = x; let i = 0; const n = h.length;
    for (;;) {
      let l = 2 * i + 1, r = l + 1, w = i;
      if (l < n && worse(h[l], h[w])) w = l;
      if (r < n && worse(h[r], h[w])) w = r;
      if (w === i) break;
      const t = h[i]; h[i] = h[w]; h[w] = t; i = w;
    }
  }

  /** Mejores K combinaciones: menor puntaje, desempate por mayor flexibilidad. */
  function topK(problem, opts) {
    opts = opts || {};
    const K = problem.K || 20;
    const p = prepare(problem);
    const n = p.materias.length, W = p.W, H = p.H, mal = p.malla;
    if (n === 0) return { top: [], nodos: 0, podados: 0 };
    const restMin = new Array(n + 1).fill(0);
    for (let i = n - 1; i >= 0; i--) restMin[i] = restMin[i + 1] + p.materias[i].groups[0].pen; // grupos ya ordenados por pen
    const maxBonus = n * mal.bonusFlex;
    const acc = []; for (let i = 0; i <= n; i++) acc.push(new Uint32Array(W));
    const dayAcc = new Array(n + 1).fill(0);
    const pick = new Array(n);
    const heap = [];
    let nodes = 0, pruned = 0;
    const onProgress = opts.onProgress;

    // `pick` indexa los grupos ordenados dentro de p; se mapea al índice original de problem
    const remap = remapFor(problem, p);

    function leaf() {
      const chosen = new Array(n);
      for (let d = 0; d < n; d++) chosen[p.orden[d]] = remap[d][pick[d]];
      const s = scoreCombo(problem, chosen);
      const item = { score: s.score, flex: s.flex, chosen, penGrupos: s.penGrupos, penMalla: s.penMalla, bonus: s.bonus, malla: s.malla, flexMat: s.flexMat };
      if (heap.length < K) heapPush(heap, item);
      else if (worse(heap[0], item)) heapReplaceRoot(heap, item);
    }

    function rec(i, penSum, days) {
      if (i === n) { leaf(); return; }
      const gs = p.materias[i].groups, cur = acc[i], nxt = acc[i + 1];
      for (let a = 0; a < gs.length; a++) {
        const g = gs[a], m = g.mask;
        let bad = false;
        for (let k = 0; k < W; k++) if (cur[k] & m[k]) { bad = true; break; }
        if (bad) { if (i === 0 && onProgress) onProgress((a + 1) / gs.length); continue; }
        const pen = penSum + g.pen;
        const dMask = days | g.dias;
        if (heap.length >= K) {
          // cota inferior: parcial + mínimo restante + días ya usados (monótono) - bonus máximo posible
          const lb = pen + restMin[i + 1] + popcount(dMask) * mal.dia - maxBonus;
          if (lb > heap[0].score + 1e-9) { pruned++; if (i === 0 && onProgress) onProgress((a + 1) / gs.length); continue; }
        }
        for (let k = 0; k < W; k++) nxt[k] = cur[k] | m[k];
        pick[i] = a; nodes++;
        rec(i + 1, pen, dMask);
        if (i === 0 && onProgress) onProgress((a + 1) / gs.length);
      }
    }
    rec(0, 0, 0);
    const top = heap.sort((a, b) => a.score - b.score || b.flex - a.flex);
    top.forEach(t => { t.ids = t.chosen.map((c, i) => problem.materias[i].groups[c].id); });
    return { top, nodos: nodes, podados: pruned };
  }

  /** Umbrales del semáforo: cuantiles del puntaje de una muestra de combinaciones sin choque del problema `ref`
   *  (el ciclo completo, sin filtros, con los pesos actuales). */
  function umbrales(ref, pv, pa) {
    const c = countCombos(ref, { sample: 1500 });
    if (!c.samples.length) return null;
    const sc = c.samples.map(ch => scoreCombo(ref, ch).score).sort((x, y) => x - y);
    const q = f => sc[Math.min(sc.length - 1, Math.floor(f * (sc.length - 1)))];
    return { verde: q(pv), amarillo: q(pa), min: sc[0], max: sc[sc.length - 1], n: c.total };
  }

  /** Ejecuta conteo + búsqueda. Devuelve total sin choque, descartadas por choque y las mejores K. */
  function run(problem, opts) {
    opts = opts || {};
    const rep = opts.onProgress || function () {};
    const c = countCombos(problem, { onProgress: f => rep('conteo', f) });
    const t = topK(problem, { onProgress: f => rep('busqueda', f) });
    const u = opts.ref ? umbrales(opts.ref, opts.pVerde || 0.2, opts.pAmarillo || 0.6) : null;
    return { total: c.total, cartesian: c.cartesian, descartadas: c.descartadas, top: t.top, nodos: t.nodos, podados: t.podados, umbrales: u };
  }

  return { clash, popcount, mallaMetrics, flexibility, scoreCombo, countCombos, topK, umbrales, run, prepare };
});
