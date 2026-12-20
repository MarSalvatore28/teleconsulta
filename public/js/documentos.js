// Documentos que el médico emite durante la consulta en vivo: certificado,
// orden de exámenes, receta e indicaciones, y foto del video.
//
// Viajan por el canal de datos directo entre los dos navegadores (no pasan
// por el servidor). El médico los guarda en localStorage junto a sus notas y
// el paciente en sessionStorage de su pestaña. No llevan firma electrónica y
// el propio documento lo dice.
//
// Sin DOM: lo usan sala.js y las pruebas de node:test.

export const CLASES = {
  certificado: 'Certificado',
  orden: 'Orden de exámenes',
  receta: 'Receta e indicaciones',
  foto: 'Foto de la consulta'
};

export const SUGERENCIAS = {
  laboratorio: ['Biometría hemática', 'Glucosa en ayunas', 'Perfil lipídico', 'Creatinina', 'TSH', 'Examen de orina', 'Coproparasitario', 'PCR'],
  imagen: ['Rayos X de tórax', 'Ecografía abdominal', 'Ecografía pélvica', 'Tomografía simple', 'Electrocardiograma', 'Mamografía']
};

export const AVISO_LEGAL =
  'Documento emitido durante una videoconsulta. No lleva firma electrónica: para trámites que la exijan, pídale al médico el documento firmado.';

// La foto queda por debajo de 200 000 caracteres: Chrome corta los mensajes
// del canal de datos que pasan de 256 KB.
const LIMITES = { titulo: 120, cuerpo: 2000, etiqueta: 60, valor: 4000, nombre: 80, campos: 12, imagen: 200_000 };
const RE_IMAGEN = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

const fechaLarga = (f) => f.toLocaleDateString('es-EC', { day: 'numeric', month: 'long', year: 'numeric' });
const hora = (f) => f.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' });
const texto = (v, max) => String(v ?? '').trim().slice(0, max);
const lista = (v) =>
  String(v ?? '')
    .split(/\n|;/)
    .map((x) => x.trim())
    .filter(Boolean);

function idAleatorio() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// "2026-12-20" → fecha local a mediodía (así no se corre un día por la zona horaria).
function fechaDesdeCampo(valor, respaldo) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor ?? '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12) : respaldo;
}

/**
 * Arma el documento a partir del formulario del médico.
 * Devuelve { documento } o { error } con un mensaje para mostrar.
 */
export function crear(clase, datos, { medico, paciente, ahora = new Date() }) {
  const base = {
    v: 1,
    id: idAleatorio(),
    clase,
    emitido: ahora.getTime(),
    medico: texto(medico, LIMITES.nombre) || 'Médico',
    paciente: texto(paciente, LIMITES.nombre) || 'Paciente',
    cuerpo: '',
    campos: []
  };
  const nombre = base.paciente;

  if (clase === 'certificado') {
    const motivo = texto(datos.diagnostico, 200);
    if (datos.tipo === 'reposo') {
      const dias = Math.trunc(Number(datos.dias));
      if (!(dias >= 1 && dias <= 30)) return { error: 'Indique entre 1 y 30 días de reposo.' };
      const desde = fechaDesdeCampo(datos.desde, ahora);
      const hasta = new Date(desde);
      hasta.setDate(hasta.getDate() + dias - 1);
      base.titulo = 'Certificado médico de reposo';
      base.cuerpo =
        `Certifico que ${nombre} recibió atención médica por videoconsulta el ${fechaLarga(ahora)} ` +
        `y requiere ${dias} ${dias === 1 ? 'día' : 'días'} de reposo, del ${fechaLarga(desde)} al ${fechaLarga(hasta)}.`;
      base.campos.push(['Días de reposo', String(dias)], ['Desde', fechaLarga(desde)], ['Hasta', fechaLarga(hasta)]);
    } else {
      base.titulo = 'Certificado de asistencia a consulta';
      base.cuerpo = `Certifico que ${nombre} asistió a una consulta médica por video el ${fechaLarga(ahora)}, a las ${hora(ahora)}.`;
    }
    if (motivo) base.campos.push(['Diagnóstico', motivo]);
    const obs = texto(datos.observaciones, 500);
    if (obs) base.campos.push(['Observaciones', obs]);
  } else if (clase === 'orden') {
    const examenes = lista(datos.examenes);
    if (!examenes.length) return { error: 'Escriba o elija al menos un examen.' };
    const imagen = datos.tipo === 'imagen';
    base.titulo = imagen ? 'Orden de estudios de imagen' : 'Orden de exámenes de laboratorio';
    base.cuerpo = `Se solicita para ${nombre}:`;
    base.campos.push([imagen ? 'Estudios' : 'Exámenes', examenes.slice(0, 30).join('\n')]);
    const motivo = texto(datos.motivo, 200);
    if (motivo) base.campos.push(['Motivo', motivo]);
    const indicaciones = texto(datos.indicaciones, 500);
    if (indicaciones) base.campos.push(['Indicaciones', indicaciones]);
  } else if (clase === 'receta') {
    const medicamentos = lista(datos.medicamentos);
    if (!medicamentos.length) return { error: 'Escriba al menos un medicamento o indicación.' };
    base.titulo = 'Receta e indicaciones';
    base.cuerpo = `Para ${nombre}:`;
    base.campos.push(['Medicamentos', medicamentos.slice(0, 20).join('\n')]);
    const indicaciones = texto(datos.indicaciones, 1000);
    if (indicaciones) base.campos.push(['Indicaciones', indicaciones]);
  } else if (clase === 'foto') {
    if (!RE_IMAGEN.test(datos.imagen ?? '') || datos.imagen.length > LIMITES.imagen) {
      return { error: 'La foto es demasiado grande o no se pudo tomar. Inténtelo otra vez.' };
    }
    base.titulo = 'Foto de la consulta';
    base.cuerpo = `Tomada del video de ${nombre} durante la consulta.`;
    const descripcion = texto(datos.descripcion, 300);
    if (descripcion) base.campos.push(['Descripción', descripcion]);
    base.imagen = datos.imagen;
  } else {
    return { error: 'Tipo de documento desconocido.' };
  }
  return { documento: base };
}

// Lo que se resume en el código: si cambia una letra, cambia el código.
function contenido(d) {
  return JSON.stringify([d.v, d.id, d.clase, d.titulo, d.emitido, d.medico, d.paciente, d.cuerpo, d.campos, d.imagen ?? '']);
}

/** Código corto del documento (SHA-256 del contenido, 8 caracteres): «4F1A-09C2». */
export async function codigo(d) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(contenido(d))));
  const hex = Array.from(hash.slice(0, 4), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4)}`;
}

export async function sellar(d) {
  return { ...d, codigo: await codigo(d) };
}

/**
 * Revisa un documento que llegó por el canal de datos. Devuelve una copia
 * limpia, o null si algo no cuadra (tipos, tamaños o el código no coincide).
 */
export async function validar(d) {
  if (!d || typeof d !== 'object' || d.v !== 1) return null;
  if (!Object.hasOwn(CLASES, d.clase)) return null;
  if (typeof d.id !== 'string' || !/^[a-f0-9]{12}$/.test(d.id)) return null;
  if (typeof d.codigo !== 'string' || !/^[A-F0-9]{4}-[A-F0-9]{4}$/.test(d.codigo)) return null;
  if (!Number.isFinite(d.emitido)) return null;
  for (const [campo, max] of [['titulo', LIMITES.titulo], ['cuerpo', LIMITES.cuerpo], ['medico', LIMITES.nombre], ['paciente', LIMITES.nombre]]) {
    if (typeof d[campo] !== 'string' || d[campo].length > max) return null;
  }
  if (!Array.isArray(d.campos) || d.campos.length > LIMITES.campos) return null;
  for (const par of d.campos) {
    if (!Array.isArray(par) || par.length !== 2) return null;
    const [etiqueta, valor] = par;
    if (typeof etiqueta !== 'string' || typeof valor !== 'string') return null;
    if (etiqueta.length > LIMITES.etiqueta || valor.length > LIMITES.valor) return null;
  }
  if (d.clase === 'foto') {
    if (typeof d.imagen !== 'string' || d.imagen.length > LIMITES.imagen || !RE_IMAGEN.test(d.imagen)) return null;
  } else if (d.imagen !== undefined) {
    return null;
  }
  const limpio = {
    v: 1,
    id: d.id,
    clase: d.clase,
    titulo: d.titulo,
    emitido: d.emitido,
    medico: d.medico,
    paciente: d.paciente,
    cuerpo: d.cuerpo,
    campos: d.campos.map(([e, v]) => [e, v]),
    ...(d.clase === 'foto' ? { imagen: d.imagen } : {})
  };
  if ((await codigo(limpio)) !== d.codigo) return null;
  return { ...limpio, codigo: d.codigo };
}

/** Líneas de texto del documento, para el .txt de las notas. */
export function enTexto(d) {
  const f = new Date(d.emitido);
  const lineas = [`${d.titulo} · código ${d.codigo} · ${fechaLarga(f)}, ${hora(f)}`];
  if (d.cuerpo) lineas.push(`  ${d.cuerpo}`);
  for (const [etiqueta, valor] of d.campos) lineas.push(`  ${etiqueta}: ${valor.replace(/\n/g, '; ')}`);
  if (d.clase === 'foto') lineas.push('  (la imagen queda en este navegador: ábrala con «Ver» y use «Imprimir o guardar en PDF»)');
  return lineas;
}

// ---------------------------------------------------------------- almacenamiento

const claveDocs = (sala) => `teleconsulta.documentos.${sala}`;
const claveBitacora = (sala) => `teleconsulta.bitacora.${sala}`;

function leer(almacen, clave) {
  try {
    const valor = JSON.parse(almacen.getItem(clave));
    return Array.isArray(valor) ? valor : [];
  } catch {
    return [];
  }
}

function guardar(almacen, clave, valor) {
  try {
    almacen.setItem(clave, JSON.stringify(valor));
    return true;
  } catch {
    return false;
  }
}

export const leerDocumentos = (almacen, sala) => leer(almacen, claveDocs(sala));
export const guardarDocumentos = (almacen, sala, docs) => guardar(almacen, claveDocs(sala), docs);
export const leerBitacora = (almacen, sala) => leer(almacen, claveBitacora(sala));
export const guardarBitacora = (almacen, sala, eventos) => guardar(almacen, claveBitacora(sala), eventos.slice(-300));

export function borrarTodo(almacen, sala) {
  try {
    almacen.removeItem(claveDocs(sala));
    almacen.removeItem(claveBitacora(sala));
  } catch {
    // almacenamiento bloqueado: no hay nada que borrar
  }
}
