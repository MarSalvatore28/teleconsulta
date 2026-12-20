export const $ = (selector, raiz = document) => raiz.querySelector(selector);

export function formatoDuracion(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const dos = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${dos(m)}:${dos(s)}` : `${dos(m)}:${dos(s)}`;
}

export function formatoHora(fecha = new Date()) {
  // Espacios que no se parten: «02:29 a. m.» nunca deja el «m.» solo en otra línea.
  return fecha.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' }).replace(/\s/g, '\u00a0');
}

export function formatoFecha(fecha = new Date()) {
  return fecha.toLocaleDateString('es-EC', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function iniciales(nombre = '') {
  const partes = nombre
    .replace(/^(dra?|lcd[ao]?|lic)\.?\s+/i, '')
    .split(/\s+/)
    .filter(Boolean);
  return (partes[0]?.[0] ?? '') + (partes[1]?.[0] ?? '');
}

export async function copiar(texto, campo) {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    // Navegadores sin portapapeles o sin permiso: se selecciona el texto.
    if (campo) {
      campo.focus();
      campo.select();
      return document.execCommand?.('copy') ?? false;
    }
    return false;
  }
}

export function enlaceWhatsApp({ enlace, nombreMedico, nombrePaciente }) {
  const saludo = nombrePaciente ? `Hola, ${nombrePaciente}.` : 'Hola.';
  const texto =
    `${saludo} Soy ${nombreMedico}. Este es el enlace para nuestra consulta por video: ${enlace}\n\n` +
    'Ábrelo unos minutos antes desde el celular o la computadora y permite el uso de la cámara y el micrófono.';
  return `https://wa.me/?text=${encodeURIComponent(texto)}`;
}

let temporizadorAviso;
export function avisar(texto, tipo = 'info') {
  const caja = document.getElementById('avisos');
  if (!caja) return;
  const aviso = document.createElement('p');
  aviso.className = `aviso aviso-${tipo}`;
  aviso.textContent = texto;
  caja.replaceChildren(aviso);
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => aviso.remove(), 4500);
}

export function urlWebSocket() {
  const protocolo = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocolo}//${location.host}/ws`;
}
