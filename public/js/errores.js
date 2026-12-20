// Avisa al servidor de los errores de JavaScript, para enterarse de fallas
// que nadie reporta. Manda solo texto técnico: la ruta sin el código de la sala
// ni lo que va después del # (la clave del médico), y nunca datos de la consulta.

const MAXIMO_POR_PAGINA = 5;
let enviados = 0;

function pagina() {
  return location.pathname.replace(/^\/c\/[^/]+/, '/c/:sala');
}

function fuente(url) {
  try {
    const u = new URL(url, location.href);
    return u.origin === location.origin ? u.pathname : 'otro origen';
  } catch {
    return '';
  }
}

export function reportarError({ mensaje, archivo = '', linea = 0, columna = 0 }) {
  if (enviados >= MAXIMO_POR_PAGINA) return;
  enviados += 1;
  const cuerpo = JSON.stringify({
    pagina: pagina(),
    mensaje: String(mensaje).slice(0, 300),
    fuente: fuente(archivo),
    linea,
    columna,
    navegador: navigator.userAgent.slice(0, 120)
  });
  fetch('/api/error-navegador', { method: 'POST', headers: { 'content-type': 'application/json' }, body: cuerpo, keepalive: true }).catch(() => {});
}

window.addEventListener('error', (e) => {
  // Los errores de carga de imágenes o videos no traen mensaje: no sirven.
  if (!e.message) return;
  reportarError({ mensaje: e.message, archivo: e.filename, linea: e.lineno, columna: e.colno });
});

window.addEventListener('unhandledrejection', (e) => {
  const razon = e.reason;
  reportarError({ mensaje: `Promesa sin manejar: ${razon?.message ?? razon}` });
});
