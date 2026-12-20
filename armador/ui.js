/* ui.js — Armador de horarios para estudiantes: carrera + ciclo + una preferencia → pocas opciones sugeridas.
 * Los criterios de la Escuela (pesos) viven en config.json y no se muestran en la página. */
(function () {
  'use strict';
  const Data = window.SGAData, Scoring = window.SGAScoring, Search = window.SGASearch;
  const root = document.getElementById('sga-armador');
  const BASE = root.dataset.base || ''; // carpeta de la microapp respecto a la página
  const COLORES = ['#2a66b8', '#b35c12', '#23804a', '#8b3fa0', '#b83a35', '#1c7988', '#75671a', '#5a5e68'];
  const MEDIODIA = 12 * 60 + 10, CINCO = 17 * 60, CLASE = 50;

  /* fuera(franja) = true si esa hora de clase NO cumple la preferencia.
   * Las horas no presenciales (NP) no cuentan como incumplimiento: se trabajan en Classroom. */
  const PREFERENCIAS = [
    { id: 'todas', texto: 'Me da igual, recomiéndame' },
    { id: 'manana', texto: 'Por la mañana', todo: 'todas tus clases en la mañana', fuera: (d, ini) => ini >= MEDIODIA },
    { id: 'cinco', texto: 'Salir antes de las 5 p.m.', todo: 'salir siempre antes de las 5 p.m.', fuera: (d, ini) => ini + CLASE > CINCO },
    { id: 'tarde', texto: 'Por la tarde o noche', todo: 'todas tus clases en la tarde o noche', fuera: (d, ini) => ini < MEDIODIA },
    { id: 'dias', texto: 'Ir menos días al campus' },
    { id: 'sabado', texto: 'Sin clases en sábado', todo: 'el sábado sin clases', fuera: d => d === 5 }
  ];

  const st = { cfg: null, model: null, carrera: null, ciclo: null, pref: 'todas', cache: {} };

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    e.append(...kids.flat().filter(c => c != null));
    return e;
  }

  async function getText(url) {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(url + ' → HTTP ' + r.status);
    return r.text();
  }
  async function cargar() {
    st.cfg = JSON.parse(await getText(BASE + 'config.json'));
    const names = ['slots', 'grupos', 'cupos', 'asignaturas_arq', 'asignaturas_ari'];
    const txt = await Promise.all(names.map(n => getText(BASE + st.cfg.datos.ruta + n + '.csv')));
    st.model = Data.buildModel(Object.fromEntries(names.map((n, i) => [n, txt[i]])));
  }

  /* ---------- cálculo ---------- */

  /** Todas las combinaciones sin choque de una carrera y ciclo, con el puntaje de la Escuela (menor = mejor). */
  function combinaciones(carrera, ciclo) {
    const clave = carrera + '-' + ciclo;
    if (st.cache[clave]) return st.cache[clave];
    const m = st.model, cfg = st.cfg, pool = Data.poolFor(m, carrera, ciclo);
    const problema = {
      W: m.W, H: m.H, malla: cfg.malla,
      materias: pool.materias.map(x => ({ codigo: x.codigo, groups: x.groups.map(g => ({ id: g.id, mask: g.mask, dias: g.dias, pen: 0 })) }))
    };
    const r = Search.countCombos(problema, { perGroup: true, sample: Infinity });
    const esperado = cfg.validacion[clave];
    if (esperado != null && esperado !== r.total) console.warn(`Validación ${clave}: se obtuvieron ${r.total} y se esperaban ${esperado}.`);

    const ctx = {
      horas: m.horas, cupos: m.cupos, docHoras: m.docHoras, maxDocHoras: m.maxDocHoras, cfg,
      demanda: r.perGroup, totalCombos: r.total, maxPct: Math.max(0, ...Object.values(r.perGroup)) / (r.total || 1)
    };
    pool.materias.forEach((x, i) => x.groups.forEach((g, j) => {
      problema.materias[i].groups[j].pen = Scoring.penalizacion(Scoring.componentes(g, ctx), cfg.pesos);
    }));
    const combos = r.samples.map(ch => ({
      ch, grupos: ch.map((c, i) => pool.materias[i].groups[c]), base: Search.scoreCombo(problema, ch).score
    }));
    return (st.cache[clave] = { pool, combos });
  }

  const enCampus = s => s.mod === 'P' || s.mod === 'C';
  function diasCampus(grupos) {
    return new Set(grupos.flatMap(g => g.slots.filter(enCampus).map(s => s.d))).size;
  }

  /** Elige pocas opciones: primero las que cumplen la preferencia, luego las mejores para la Escuela, y variadas entre sí. */
  function elegir(combos, pref) {
    const { cantidad, margen, repetir } = st.cfg.opciones, horas = st.model.horas;
    // Incumplimiento por grupo: horas de clase fuera de la preferencia y, con menos peso, horas NP fuera.
    const porGrupo = new Map();
    const medir = g => {
      if (!porGrupo.has(g)) {
        let clase = 0, np = 0;
        if (pref.fuera) g.slots.forEach(s => { if (pref.fuera(s.d, horas[s.h].start)) s.mod === 'NP' ? np++ : clase++; });
        porGrupo.set(g, [clase, np]);
      }
      return porGrupo.get(g);
    };
    const lista = combos.map(c => {
      let fuera = 0, np = 0;
      c.grupos.forEach(g => { const x = medir(g); fuera += x[0]; np += x[1]; });
      if (pref.id === 'dias') fuera = diasCampus(c.grupos);
      return { c, fuera, orden: c.base + np * 5 };
    });
    const min = lista.reduce((a, x) => Math.min(a, x.fuera), Infinity);
    const exactas = lista.filter(x => x.fuera === min);
    const holgura = pref.id === 'dias' ? 1 : margen;
    let quedan = (exactas.length >= cantidad * 2 ? exactas : lista.filter(x => x.fuera <= min + holgura))
      .sort((a, b) => a.fuera - b.fuera || a.orden - b.orden).slice(0, 400);

    // Variedad: cada vez que un grupo ya salió en una opción, las demás que lo usan bajan de prioridad.
    const usos = new Map(), elegidas = [];
    while (elegidas.length < cantidad && quedan.length) {
      const valor = x => x.fuera * 30 + x.orden + repetir * x.c.grupos.reduce((s, g) => s + (usos.get(g) || 0), 0);
      const mejor = quedan.reduce((a, b) => (valor(b) < valor(a) ? b : a));
      elegidas.push(mejor);
      mejor.c.grupos.forEach(g => usos.set(g, (usos.get(g) || 0) + 1));
      quedan = quedan.filter(x => x !== mejor);
    }
    elegidas.sort((a, b) => a.fuera - b.fuera || a.orden - b.orden);
    return { elegidas, min };
  }

  /* ---------- pintado ---------- */
  function horarioResumen(g) {
    const hs = st.model.horas, partes = [];
    for (let d = 0; d < 6; d++) {
      const ss = g.slots.filter(s => s.d === d).sort((a, b) => a.h - b.h);
      for (let i = 0, j; i < ss.length; i = j + 1) {
        j = i;
        while (j + 1 < ss.length && ss[j + 1].h === ss[j].h + 1 && ss[j + 1].mod === ss[i].mod) j++;
        const ini = hs[ss[i].h].label.split(' - ')[0], fin = hs[ss[j].h].label.split(' - ')[1];
        partes.push(`${st.model.diasLabel[d].slice(0, 3)} ${ini}–${fin}${ss[i].mod === 'P' ? '' : ' (' + ss[i].mod + ')'}`);
      }
    }
    return partes.join(' · ');
  }

  function malla(grupos) {
    const hs = st.model.horas, celdas = new Map();
    grupos.forEach((g, i) => g.slots.forEach(s => celdas.set(s.d + '|' + s.h, { i, g, s })));
    const usadas = [...celdas.values()].map(c => c.s.h);
    const filas = [];
    for (let h = Math.min(...usadas); h <= Math.max(...usadas); h++) {
      filas.push(el('tr', null, el('th', { scope: 'row', text: hs[h].label.split(' - ')[0] }),
        st.model.diasLabel.map((_, d) => {
          const c = celdas.get(d + '|' + h);
          if (!c) return el('td');
          const np = c.s.mod === 'NP', color = COLORES[c.i % COLORES.length];
          return el('td', {
            class: np ? 'sga-np' : 'sga-clase', text: c.g.materia,
            style: np ? `color:${color}` : `background:${color}`, title: `${c.g.nombreMateria} · ${hs[h].label} · ${c.s.mod}`
          });
        })));
    }
    return el('table', { class: 'sga-malla', 'aria-label': 'Horario semanal' },
      el('thead', null, el('tr', null, el('th'), st.model.diasLabel.map(d => el('th', { scope: 'col', text: d.slice(0, 3) })))),
      el('tbody', null, filas));
  }

  function etiquetas(grupos) {
    const hs = st.model.horas, clases = grupos.flatMap(g => g.slots).filter(s => s.mod !== 'NP');
    const ult = clases.reduce((a, s) => (hs[s.h].start > hs[a.h].start ? s : a));
    const pri = clases.reduce((a, s) => (hs[s.h].start < hs[a.h].start ? s : a));
    const hora = (s, i) => {
      const min = hs[s.h].start + (i ? CLASE : 0), h = Math.floor(min / 60);
      return `${h % 12 || 12}:${String(min % 60).padStart(2, '0')} ${h < 12 ? 'a.m.' : 'p.m.'}`;
    };
    const n = diasCampus(grupos);
    return [
      `${n} ${n === 1 ? 'día' : 'días'} en el campus`,
      `Clases entre ${hora(pri, 0)} y ${hora(ult, 1)}`,
      clases.some(s => s.d === 5) ? 'Con clases en sábado'
        : grupos.some(g => g.slots.some(s => s.d === 5)) ? 'Sábado: solo trabajo en Classroom' : 'Sábado libre'
    ];
  }

  function tarjeta(x, n, pref, pool) {
    const grupos = x.c.grupos;
    const tags = etiquetas(grupos).map(t => el('li', { text: t }));
    if (pref.fuera) {
      tags.unshift(el('li', { class: x.fuera ? 'sga-casi' : 'sga-cumple', text: x.fuera ? `${x.fuera} h de clase fuera de tu preferencia` : 'Cumple tu preferencia' }));
    }
    const copiar = el('button', { type: 'button', class: 'sga-copiar', text: 'Copiar mis grupos' });
    copiar.addEventListener('click', async () => {
      const txt = grupos.map(g => `${g.materia} ${g.nombreMateria} — sección ${g.seccion}, grupo ${g.grupo}: ${horarioResumen(g)}`).join('\n');
      try { await navigator.clipboard.writeText(txt); copiar.textContent = '¡Copiado!'; }
      catch (_) { copiar.textContent = 'No se pudo copiar'; }
      setTimeout(() => { copiar.textContent = 'Copiar mis grupos'; }, 2000);
    });
    return el('article', { class: 'sga-card' },
      el('h3', { text: 'Opción ' + n }), el('ul', { class: 'sga-tags' }, tags),
      malla(grupos),
      el('ul', { class: 'sga-grupos' }, grupos.map((g, i) => el('li', { style: `border-color:${COLORES[i % COLORES.length]}` },
        el('b', { text: `${g.materia} · sección ${g.seccion}, grupo ${g.grupo}` }),
        el('span', { text: pool.materias[i].nombre }), el('span', { class: 'sga-hor', text: horarioResumen(g) })))),
      copiar);
  }

  const refs = {};
  function grupoBotones(titulo, clave, opciones) {
    const botones = opciones.map(o => el('button', {
      type: 'button', class: 'sga-op', 'aria-pressed': String(st[clave] === o.id), text: o.texto,
      onclick: e => {
        st[clave] = o.id;
        botones.forEach(b => b.setAttribute('aria-pressed', String(b === e.currentTarget)));
        pintar();
      }
    }));
    return el('div', { class: 'sga-paso', role: 'group', 'aria-label': titulo }, el('h2', { text: titulo }), el('div', { class: 'sga-ops' }, botones));
  }

  function pintar() {
    refs.res.replaceChildren();
    if (!st.carrera || !st.ciclo) {
      refs.msg.textContent = 'Elige tu carrera y tu ciclo para ver las opciones.';
      return;
    }
    const pref = PREFERENCIAS.find(p => p.id === st.pref), { pool, combos } = combinaciones(st.carrera, st.ciclo);
    if (!combos.length) {
      refs.msg.textContent = 'No hay combinaciones sin choque para este ciclo. Escribe a arquitectura@ujmd.edu.sv.';
      return;
    }
    const { elegidas, min } = elegir(combos, pref);
    const partes = [`Te sugerimos ${elegidas.length} opciones, todas sin choques de horario.`];
    if (pref.fuera && min > 0) partes.push(`En este ciclo no es posible tener ${pref.todo}; estas son las que más se acercan.`);
    if (pool.sinGrupo.length) partes.push('No incluye ' + pool.sinGrupo.map(m => `${m.nombre} (${m.codigo})`).join(', ') + ', porque no tiene grupo programado.');
    refs.msg.textContent = partes.join(' ');
    refs.res.append(...elegidas.map((x, i) => tarjeta(x, i + 1, pref, pool)));
  }

  async function init() {
    try { await cargar(); }
    catch (e) {
      console.error(e);
      root.replaceChildren(el('p', { class: 'sga-msg', text: 'No se pudieron cargar los horarios. Recarga la página o inténtalo más tarde.' }));
      return;
    }
    const ciclos = [...new Set(st.model.groups.map(g => g.ciclo))];
    refs.msg = el('p', { class: 'sga-msg', 'aria-live': 'polite' });
    refs.res = el('div', { class: 'sga-cards' });
    root.replaceChildren(
      grupoBotones('1. ¿Qué carrera estudias?', 'carrera', [{ id: 'ARQ', texto: 'Arquitectura' }, { id: 'ARI', texto: 'Arquitectura de Interiores' }]),
      grupoBotones('2. ¿Qué ciclo vas a inscribir?', 'ciclo', ciclos.map(c => ({ id: c, texto: 'Ciclo ' + c }))),
      grupoBotones('3. ¿Cómo prefieres tu horario?', 'pref', PREFERENCIAS),
      refs.msg, refs.res,
      el('p', { class: 'sga-nota', text: 'P: presencial · V: videollamada · NP: no presencial, trabajo en Classroom (cuadros con borde punteado) · C: módulo de campo. Las sugerencias toman en cuenta tu preferencia y criterios de la Escuela, como la distribución de cupos; puedes inscribir cualquier otra combinación sin choques.' }));
    pintar();
  }
  init();
})();
