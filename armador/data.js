/* data.js — lectura de CSV y construcción del modelo (grupos, máscaras de franjas, cupos).
 * UMD: funciona en navegador (window.SGAData), Web Worker y Node (pruebas). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SGAData = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DIAS = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
  const DIAS_LABEL = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

  function norm(s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  }

  /* CSV RFC-4180 mínimo: comillas dobles, saltos de línea dentro de comillas, BOM. */
  function parseCSV(text) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        rows.push(row); row = [];
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function toObjects(rows) {
    if (!rows.length) return [];
    const h = rows[0].map(x => x.trim());
    return rows.slice(1).filter(r => r.some(x => x !== '')).map(r => {
      const o = {};
      h.forEach((k, i) => { o[k] = r[i] === undefined ? '' : r[i]; });
      return o;
    });
  }

  const num = (v, d) => { const n = parseFloat(String(v).replace(',', '.')); return isNaN(n) ? (d === undefined ? 0 : d) : n; };

  /* "04:00 - 04:50 p.m." -> minutos desde medianoche del inicio. "11:20 - 12:10 p.m." -> 11:20 a.m. */
  function startMinutes(hora) {
    const m = /(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*([ap])\.?m\.?/i.exec(hora);
    if (!m) throw new Error('Formato de hora no reconocido: ' + hora);
    const pm = m[5].toLowerCase() === 'p';
    const to24 = (h, mi) => ((h % 12) + (pm ? 12 : 0)) * 60 + mi;
    let s = to24(+m[1], +m[2]);
    const e = to24(+m[3], +m[4]);
    if (s > e) s -= 12 * 60; // inicio en la mañana, fin pasado el mediodía
    return s;
  }

  function groupId(g) { return g.materia + '-' + g.seccion + '-' + g.grupo; }

  /* csv: { slots, grupos, cupos, asignaturas_arq, asignaturas_ari, aulas } -> texto CSV */
  function buildModel(csv) {
    const slotsRaw = toObjects(parseCSV(csv.slots));
    const gruposRaw = toObjects(parseCSV(csv.grupos));
    const cuposRaw = toObjects(parseCSV(csv.cupos));

    // Franjas horarias globales ordenadas (rejilla de mañana y de tarde/noche, sin traslapes parciales)
    const horaSet = new Map();
    slotsRaw.forEach(s => { if (!horaSet.has(s.hora)) horaSet.set(s.hora, startMinutes(s.hora)); });
    const horas = [...horaSet.entries()].sort((a, b) => a[1] - b[1]).map(([label, start]) => ({ label, start }));
    const horaIdx = new Map(horas.map((h, i) => [h.label, i]));
    const H = horas.length;
    const nBits = DIAS.length * H;
    const W = Math.ceil(nBits / 32);

    const groups = new Map(); // correlativo -> grupo
    gruposRaw.forEach(g => {
      groups.set(g.correlativo, {
        id: groupId(g), correlativo: g.correlativo, carrera: g.carrera, ciclo: g.ciclo,
        materia: g.materia, nombreMateria: g.nombre_materia, seccion: g.seccion, grupo: g.grupo,
        cupo: num(g.cupo), horasSemana: num(g.horas_semana), codDocente: g.cod_docente,
        horasDia: [g.h_lunes, g.h_martes, g.h_miercoles, g.h_jueves, g.h_viernes, g.h_sabado].map(x => num(x)),
        slots: [], mask: new Uint32Array(W), dias: 0
      });
    });

    const docHoras = {};
    const unknown = new Set();
    slotsRaw.forEach(s => {
      const g = groups.get(s.correlativo);
      if (!g) { unknown.add(s.correlativo); return; }
      const d = DIAS.indexOf(norm(s.dia));
      if (d < 0) throw new Error('Día no reconocido: ' + s.dia);
      const h = horaIdx.get(s.hora);
      const bit = d * H + h;
      g.mask[bit >>> 5] |= (1 << (bit & 31));
      g.dias |= (1 << d);
      g.slots.push({ d, h, aula: s.aula, mod: s.modalidad });
      docHoras[s.cod_docente] = (docHoras[s.cod_docente] || 0) + 1;
    });

    // Consistencia: horas por día de slots vs h_lunes..h_sabado
    const incons = [];
    groups.forEach(g => {
      const c = [0, 0, 0, 0, 0, 0];
      g.slots.forEach(s => c[s.d]++);
      if (c.some((v, i) => v !== g.horasDia[i])) incons.push(g.id);
    });

    const cupos = {};
    cuposRaw.forEach(r => {
      cupos[r['Materia']] = {
        demanda: num(r['Demanda estimada']), grupos: num(r['Grupos']), cupoOfertado: num(r['Cupo ofertado']),
        holgura: num(r['Cupo − demanda']), cobertura: num(r['Cobertura'], 1)
      };
    });

    const asignaturas = { ARQ: {}, ARI: {} };
    [['ARQ', csv.asignaturas_arq], ['ARI', csv.asignaturas_ari]].forEach(([car, txt]) => {
      toObjects(parseCSV(txt)).forEach(r => {
        (asignaturas[car][r['CICLO']] = asignaturas[car][r['CICLO']] || []).push({ codigo: r['CODIGO'], nombre: r['ASIGNATURA'] });
      });
    });

    return {
      dias: DIAS, diasLabel: DIAS_LABEL, horas, H, W,
      groups: [...groups.values()], byId: new Map([...groups.values()].map(g => [g.id, g])),
      docHoras, maxDocHoras: Math.max(1, ...Object.values(docHoras)),
      cupos, asignaturas,
      avisos: {
        slotsHuerfanos: [...unknown], inconsistenciasHoras: incons
      }
    };
  }

  /* Pool de un estudiante: una lista de grupos por materia del ciclo (grupos de ambas carreras). */
  function poolFor(model, carrera, ciclo) {
    const mats = (model.asignaturas[carrera] && model.asignaturas[carrera][ciclo]) || [];
    const materias = [], sinGrupo = [];
    mats.forEach(m => {
      const gs = model.groups.filter(g => g.materia === m.codigo && g.ciclo === ciclo);
      if (gs.length) materias.push({ codigo: m.codigo, nombre: m.nombre, groups: gs });
      else sinGrupo.push(m);
    });
    return { carrera, ciclo, materias, sinGrupo, sinProgramacion: materias.length === 0 };
  }

  return { DIAS, DIAS_LABEL, parseCSV, toObjects, startMinutes, buildModel, poolFor, groupId, norm };
});
