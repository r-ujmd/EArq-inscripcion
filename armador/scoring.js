/* scoring.js — penalización por grupo (0-100, mayor = peor) y penalización/bonus de malla.
 * Componentes normalizados 0-1: demanda, cupo, franja extrema, modalidad NP, sobrecarga docente, cambios de aula.
 * Penalización = 100 * Σ(peso_i * componente_i) / Σ(pesos). Los pesos viven en config.json. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SGAScoring = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const COMPONENTES = ['demanda', 'cupo', 'franja', 'np', 'docente', 'cambios'];
  const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);

  function hhmmToMin(s) { const m = /^(\d{1,2}):(\d{2})$/.exec(s); return +m[1] * 60 + +m[2]; }

  /** Franja extrema: inicio antes de `antes` (7:10), a partir de `despues` (19:20) o sábado. */
  function esFranjaExtrema(slot, horas, cfgFranja) {
    const start = horas[slot.h].start;
    return start < hhmmToMin(cfgFranja.antes) || start >= hhmmToMin(cfgFranja.despues) || (cfgFranja.sabado && slot.d === 5);
  }

  /** Fracción de transiciones consecutivas (mismo día, aulas físicas) con cambio de aula. Las aulas REM-n son remotas y no cuentan. */
  function cambiosAula(g) {
    let cambios = 0, oportunidades = 0;
    for (let d = 0; d < 6; d++) {
      const fis = g.slots.filter(s => s.d === d && s.mod !== 'NP' && s.mod !== 'V' && !/^REM/i.test(s.aula)).sort((a, b) => a.h - b.h);
      for (let i = 1; i < fis.length; i++) { oportunidades++; if (fis[i].aula !== fis[i - 1].aula) cambios++; }
    }
    return oportunidades ? cambios / oportunidades : 0;
  }

  /**
   * Componentes 0-1 de un grupo.
   * ctx = { horas, cupos, docHoras, maxDocHoras, demanda: {id: nº combinaciones}, totalCombos, maxPct, cfg }
   */
  function componentes(g, ctx) {
    const cfg = ctx.cfg, n = g.slots.length || 1;
    // demanda: % del ciclo en que aparece el grupo, relativo al grupo más demandado del ciclo
    const pct = ctx.totalCombos > 0 ? (ctx.demanda[g.id] || 0) / ctx.totalCombos : 0;
    const demanda = ctx.maxPct > 0 ? clamp01(pct / ctx.maxPct) : 0;
    // cupo bajo / cobertura de la materia (hoja cupos) y holgura (cupo - demanda)
    const cu = ctx.cupos[g.materia];
    let cupo = 0;
    if (cu) {
      const c = cfg.cupo;
      const cov = clamp01((c.cobBuena - cu.cobertura) / (c.cobBuena - c.cobMala));
      const hol = clamp01(1 - cu.holgura / c.holguraRef);
      cupo = c.mezclaCobertura * cov + (1 - c.mezclaCobertura) * hol;
    }
    const franja = g.slots.filter(s => esFranjaExtrema(s, ctx.horas, cfg.franja)).length / n;
    const np = g.slots.filter(s => s.mod === 'NP').length / n;
    const docente = clamp01((ctx.docHoras[g.codDocente] || 0) / ctx.maxDocHoras);
    const cambios = cambiosAula(g);
    return { demanda, cupo, franja, np, docente, cambios };
  }

  /** Penalización 0-100 con pesos normalizados (suma de pesos = 0 -> 0). */
  function penalizacion(comp, pesos) {
    let sw = 0, s = 0;
    COMPONENTES.forEach(k => { const w = pesos[k] || 0; sw += w; s += w * comp[k]; });
    return sw > 0 ? 100 * s / sw : 0;
  }

  /** Aporte de cada componente a la penalización (para el desglose). */
  function desglose(comp, pesos) {
    let sw = 0;
    COMPONENTES.forEach(k => { sw += pesos[k] || 0; });
    const out = {};
    COMPONENTES.forEach(k => { out[k] = sw > 0 ? 100 * (pesos[k] || 0) * comp[k] / sw : 0; });
    return out;
  }

  /** Semáforo relativo al ciclo: verde si el puntaje está entre los mejores (percentil `pVerde` de las combinaciones sin
   *  choque del ciclo con los pesos actuales), amarillo hasta `pAmarillo`, rojo el resto. `umbrales` lo calcula search.js. */
  function semaforo(score, umbrales) {
    if (!umbrales) return 'amarillo';
    return score <= umbrales.verde + 1e-9 ? 'verde' : score <= umbrales.amarillo + 1e-9 ? 'amarillo' : 'rojo';
  }

  return { COMPONENTES, componentes, penalizacion, desglose, semaforo, esFranjaExtrema, cambiosAula, hhmmToMin };
});
