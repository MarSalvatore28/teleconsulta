// Validación de los mensajes que llegan por el WebSocket. Todo lo que no
// cumple se rechaza antes de tocar la lógica de las salas.

export const TAMANO_MAXIMO = 64 * 1024;
// Versión del consentimiento y aviso de privacidad (public/privacidad.html).
// Si cambia el texto, se cambia aquí y en public/js/sala.js.
export const VERSION_CONSENTIMIENTO = '2026-12';
const LARGO_NOMBRE = 60;
const LARGO_SDP = 60000;
const LARGO_CANDIDATO = 1024;

const RE_SALA = /^[a-z0-9]{10}$/;
const RE_TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
const RE_ID = /^[a-z0-9]{10}$/;

// Quita caracteres de control, junta espacios y recorta.
export function limpiarNombre(valor) {
  if (typeof valor !== 'string') return '';
  return valor
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function nombre(valor, campo, obligatorio) {
  const limpio = limpiarNombre(valor);
  if (!limpio) {
    if (obligatorio) throw new Error(`Falta ${campo}.`);
    return '';
  }
  if (limpio.length > LARGO_NOMBRE) throw new Error(`${campo} no puede pasar de ${LARGO_NOMBRE} caracteres.`);
  return limpio;
}

function texto(valor, campo, re) {
  if (typeof valor !== 'string' || !re.test(valor)) throw new Error(`${campo} no es válido.`);
  return valor;
}

function sdp(valor) {
  if (typeof valor !== 'string' || valor.length === 0 || valor.length > LARGO_SDP) {
    throw new Error('La descripción de la sesión no es válida.');
  }
  return valor;
}

function candidato(valor) {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) throw new Error('El candidato no es válido.');
  const { candidate, sdpMid = null, sdpMLineIndex = null, usernameFragment = null } = valor;
  if (typeof candidate !== 'string' || candidate.length > LARGO_CANDIDATO) throw new Error('El candidato no es válido.');
  if (sdpMid !== null && (typeof sdpMid !== 'string' || sdpMid.length > 32)) throw new Error('El candidato no es válido.');
  if (sdpMLineIndex !== null && (!Number.isInteger(sdpMLineIndex) || sdpMLineIndex < 0 || sdpMLineIndex > 64)) {
    throw new Error('El candidato no es válido.');
  }
  if (usernameFragment !== null && (typeof usernameFragment !== 'string' || usernameFragment.length > 256)) {
    throw new Error('El candidato no es válido.');
  }
  return { candidate, sdpMid, sdpMLineIndex, usernameFragment };
}

// Cada tipo arma un mensaje nuevo solo con los campos que conoce.
const ESQUEMAS = {
  crear: (m) => ({
    nombreMedico: nombre(m.nombreMedico, 'El nombre del médico', true),
    nombrePaciente: nombre(m.nombrePaciente, 'El nombre del paciente', false)
  }),
  consultar: (m) => ({ sala: texto(m.sala, 'El código de la consulta', RE_SALA) }),
  entrar_medico: (m) => ({
    sala: texto(m.sala, 'El código de la consulta', RE_SALA),
    token: texto(m.token, 'La clave del médico', RE_TOKEN)
  }),
  entrar_paciente: (m) => {
    const datos = {
      sala: texto(m.sala, 'El código de la consulta', RE_SALA),
      nombre: nombre(m.nombre, 'Tu nombre', true)
    };
    if (m.clave !== undefined && m.clave !== null) datos.clave = texto(m.clave, 'La clave del paciente', RE_TOKEN);
    if (m.consentimiento !== VERSION_CONSENTIMIENTO) {
      throw new Error('Para entrar tienes que aceptar el consentimiento y el aviso de privacidad. Si ya lo marcaste, recarga la página.');
    }
    datos.consentimiento = m.consentimiento;
    return datos;
  },
  admitir: (m) => ({ id: texto(m.id, 'El paciente', RE_ID) }),
  rechazar: (m) => ({ id: texto(m.id, 'El paciente', RE_ID) }),
  offer: (m) => ({ sdp: sdp(m.sdp) }),
  answer: (m) => ({ sdp: sdp(m.sdp) }),
  candidate: (m) => ({ candidate: candidato(m.candidate) }),
  colgar: () => ({})
};

export const TIPOS = Object.keys(ESQUEMAS);

export function validarMensaje(datos, tamanoMaximo = TAMANO_MAXIMO) {
  const crudo = typeof datos === 'string' ? datos : Buffer.from(datos).toString('utf8');
  if (Buffer.byteLength(crudo, 'utf8') > tamanoMaximo) {
    return { ok: false, error: 'El mensaje es demasiado grande.' };
  }

  let mensaje;
  try {
    mensaje = JSON.parse(crudo);
  } catch {
    return { ok: false, error: 'El mensaje no es JSON válido.' };
  }
  if (!mensaje || typeof mensaje !== 'object' || Array.isArray(mensaje)) {
    return { ok: false, error: 'El mensaje debe ser un objeto.' };
  }
  const esquema = Object.hasOwn(ESQUEMAS, mensaje.tipo) ? ESQUEMAS[mensaje.tipo] : null;
  if (!esquema) return { ok: false, error: 'Tipo de mensaje desconocido.' };

  try {
    return { ok: true, mensaje: { tipo: mensaje.tipo, ...esquema(mensaje) } };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
