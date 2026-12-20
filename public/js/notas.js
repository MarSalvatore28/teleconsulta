// Notas del médico. Viven solo en localStorage de este navegador: no se
// envían por el WebSocket ni por el canal de datos.

import { formatoDuracion, formatoFecha, formatoHora } from './util.js';
import { enTexto } from './documentos.js';

export const CAMPOS = [
  { id: 'motivo', titulo: 'Motivo de consulta' },
  { id: 'observaciones', titulo: 'Observaciones' },
  { id: 'indicaciones', titulo: 'Indicaciones' }
];

const clave = (sala) => `teleconsulta.notas.${sala}`;

export function leerNotas(sala) {
  try {
    return JSON.parse(localStorage.getItem(clave(sala))) ?? {};
  } catch {
    return {};
  }
}

export function guardarNotas(sala, notas) {
  try {
    localStorage.setItem(clave(sala), JSON.stringify({ ...notas, actualizado: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

export function borrarNotas(sala) {
  localStorage.removeItem(clave(sala));
}

export function hayNotas(notas) {
  return CAMPOS.some(({ id }) => notas[id]?.trim());
}

export function notasEnTexto({ notas, nombreMedico, nombrePaciente, duracionMs, fecha = new Date(), documentos = [], bitacora = [] }) {
  const lineas = [
    'NOTAS DE LA CONSULTA',
    '',
    `Fecha: ${formatoFecha(fecha)}, ${formatoHora(fecha)}`,
    `Médico: ${nombreMedico || '—'}`,
    `Paciente: ${nombrePaciente || '—'}`,
    `Duración de la videollamada: ${formatoDuracion(duracionMs)}`,
    ''
  ];
  for (const { id, titulo } of CAMPOS) {
    lineas.push(titulo.toUpperCase(), (notas[id] ?? '').trim() || '(sin anotar)', '');
  }
  lineas.push('DOCUMENTOS EMITIDOS');
  if (documentos.length) for (const d of documentos) lineas.push(...enTexto(d));
  else lineas.push('(ninguno)');
  lineas.push('');
  if (bitacora.length) {
    lineas.push('BITÁCORA DE LA CONSULTA');
    for (const e of bitacora) lineas.push(`${formatoHora(new Date(e.t))}  ${e.texto}`);
    lineas.push('');
  }
  lineas.push('Generado en el navegador del médico. Este archivo no se guardó en ningún servidor.');
  // Saltos de línea de Windows para que se lea bien en el Bloc de notas.
  return lineas.join('\r\n');
}

export function descargarTexto(nombreArchivo, texto) {
  const bom = String.fromCharCode(0xfeff);
  const blob = new Blob([bom, texto], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombreArchivo;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function nombreArchivo(nombrePaciente, fecha = new Date()) {
  const dia = fecha.toISOString().slice(0, 10);
  const persona = (nombrePaciente || 'paciente')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  return `consulta-${dia}-${persona || 'paciente'}.txt`;
}
