// Consultas del médico en este navegador: un índice con lo necesario para
// listarlas y volver a la sala, más el respaldo para llevarlas a otro equipo.
// Las notas, los documentos y la bitácora siguen en sus propias claves de
// localStorage (notas.js y documentos.js); aquí solo se juntan. Nada de esto
// pasa por el servidor.

import * as Notas from './notas.js';
import * as Docs from './documentos.js';
import * as Plantillas from './plantillas.js';

const CLAVE = 'teleconsulta.consultas';
const PREFIJOS = ['teleconsulta.notas.', 'teleconsulta.documentos.', 'teleconsulta.bitacora.'];
const RE_SALA = /^[a-z0-9]{10}$/;
// Una sala dura como máximo 8 horas en el servidor: pasado eso no tiene sentido volver.
const VIGENCIA_SALA_MS = 8 * 60 * 60 * 1000;

function almacen() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function leerIndice() {
  try {
    const valor = JSON.parse(almacen()?.getItem(CLAVE));
    return Array.isArray(valor) ? valor.filter((c) => c && RE_SALA.test(c.sala)) : [];
  } catch {
    return [];
  }
}

function guardarIndice(indice) {
  try {
    almacen()?.setItem(CLAVE, JSON.stringify(indice.slice(-500)));
    return true;
  } catch {
    return false;
  }
}

// Crea o completa la entrada de una consulta. Solo pisa los campos que llegan.
export function registrarConsulta(sala, datos) {
  if (!RE_SALA.test(sala)) return;
  const indice = leerIndice();
  const actual = indice.find((c) => c.sala === sala);
  const limpio = Object.fromEntries(Object.entries(datos).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  if (actual) Object.assign(actual, limpio);
  else indice.push({ sala, creada: Date.now(), ...limpio });
  guardarIndice(indice);
}

export function enlaceMedico(c) {
  return c.token ? `/c/${c.sala}#medico=${c.token}` : null;
}

// Si todavía se puede volver a entrar a la sala (no terminó y no venció).
export function sigueAbierta(c, ahora = Date.now()) {
  return Boolean(c.token) && !c.terminada && ahora - c.creada < VIGENCIA_SALA_MS;
}

// Salas con datos guardados aunque no estén en el índice (consultas de antes
// de que existiera el índice, o restauradas a medias).
function salasConDatos() {
  const a = almacen();
  const salas = new Set();
  if (!a) return salas;
  for (let i = 0; i < a.length; i++) {
    const clave = a.key(i) ?? '';
    const prefijo = PREFIJOS.find((p) => clave.startsWith(p));
    if (prefijo) {
      const sala = clave.slice(prefijo.length);
      if (RE_SALA.test(sala)) salas.add(sala);
    }
  }
  return salas;
}

export function leerConsulta(sala) {
  const a = almacen();
  return {
    notas: Notas.leerNotas(sala),
    documentos: a ? Docs.leerDocumentos(a, sala) : [],
    bitacora: a ? Docs.leerBitacora(a, sala) : []
  };
}

// Lista para mostrar, de la más nueva a la más vieja.
export function listarConsultas() {
  const indice = leerIndice();
  const conocidas = new Set(indice.map((c) => c.sala));
  for (const sala of salasConDatos()) if (!conocidas.has(sala)) indice.push({ sala });

  return indice
    .map((c) => {
      const { notas, documentos, bitacora } = leerConsulta(c.sala);
      const primerDoc = documentos[0];
      const creada = c.creada ?? bitacora[0]?.t ?? primerDoc?.emitido ?? notas.actualizado ?? 0;
      return {
        ...c,
        creada,
        nombreMedico: c.nombreMedico || primerDoc?.medico || '',
        nombrePaciente: c.nombrePaciente || primerDoc?.paciente || '',
        documentos: documentos.length,
        conNotas: Notas.hayNotas(notas),
        eventos: bitacora.length
      };
    })
    .filter((c) => sigueAbierta(c) || c.documentos || c.conNotas || c.eventos)
    .sort((a, b) => b.creada - a.creada);
}

export function borrarConsulta(sala) {
  Notas.borrarNotas(sala);
  const a = almacen();
  if (a) Docs.borrarTodo(a, sala);
  guardarIndice(leerIndice().filter((c) => c.sala !== sala));
}

// ---------------------------------------------------------------- respaldo

// Archivo para llevar las consultas a otro navegador o guardarlas aparte. No
// lleva la clave de médico de cada sala: con el archivo no se entra a ninguna.
export function armarRespaldo() {
  return {
    app: 'teleconsulta',
    version: 1,
    exportado: Date.now(),
    plantillas: Plantillas.leerPlantillas(),
    consultas: listarConsultas().map((c) => ({
      sala: c.sala,
      nombreMedico: c.nombreMedico,
      nombrePaciente: c.nombrePaciente,
      creada: c.creada,
      terminada: c.terminada ?? null,
      duracionMs: c.duracionMs ?? null,
      ...leerConsulta(c.sala)
    }))
  };
}

const textoCorto = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

// Restaura un respaldo. Las consultas que ya están en este navegador no se
// tocan; los documentos se revisan igual que al recibirlos (código incluido).
// Devuelve { nuevas, yaEstaban, descartados } o { error }.
export async function restaurarRespaldo(datos) {
  if (!datos || datos.app !== 'teleconsulta' || datos.version !== 1 || !Array.isArray(datos.consultas)) {
    return { error: 'El archivo no es un respaldo de Teleconsulta.' };
  }
  const a = almacen();
  if (!a) return { error: 'Este navegador no permite guardar datos.' };
  const plantillas = Plantillas.sumarPlantillas(datos.plantillas);
  const existentes = new Set(listarConsultas().map((c) => c.sala));
  let nuevas = 0;
  let yaEstaban = 0;
  let descartados = 0;
  for (const c of datos.consultas) {
    if (!c || !RE_SALA.test(c.sala)) {
      descartados += 1;
      continue;
    }
    if (existentes.has(c.sala)) {
      yaEstaban += 1;
      continue;
    }
    const notas = {};
    for (const { id } of Notas.CAMPOS) notas[id] = textoCorto(c.notas?.[id], 20000);
    const documentos = [];
    for (const d of Array.isArray(c.documentos) ? c.documentos : []) {
      const limpio = await Docs.validar(d);
      if (limpio) documentos.push(limpio);
      else descartados += 1;
    }
    const bitacora = (Array.isArray(c.bitacora) ? c.bitacora : [])
      .filter((e) => e && Number.isFinite(e.t) && typeof e.texto === 'string')
      .map((e) => ({ t: e.t, texto: e.texto.slice(0, 300) }));
    if (!Notas.guardarNotas(c.sala, notas) || !Docs.guardarDocumentos(a, c.sala, documentos) || !Docs.guardarBitacora(a, c.sala, bitacora)) {
      return { error: 'No hay espacio en este navegador para restaurar todo. Borre consultas viejas y pruebe de nuevo.', nuevas };
    }
    registrarConsulta(c.sala, {
      nombreMedico: textoCorto(c.nombreMedico, 60),
      nombrePaciente: textoCorto(c.nombrePaciente, 60),
      creada: Number.isFinite(c.creada) ? c.creada : undefined,
      terminada: Number.isFinite(c.terminada) ? c.terminada : Date.now(),
      duracionMs: Number.isFinite(c.duracionMs) ? c.duracionMs : undefined
    });
    nuevas += 1;
  }
  return { nuevas, yaEstaban, descartados, plantillas };
}
