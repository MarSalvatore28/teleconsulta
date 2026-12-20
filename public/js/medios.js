// Cámara, micrófono y medidor de nivel de audio.

const RESTRICCIONES_VIDEO = { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' };
const RESTRICCIONES_AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const CLAVE_PREFERIDOS = 'teleconsulta:dispositivos';

// Cámara, micrófono y parlante que la persona eligió la última vez en este navegador.
export function leerPreferidos() {
  try {
    const guardado = JSON.parse(localStorage.getItem(CLAVE_PREFERIDOS));
    return guardado && typeof guardado === 'object' ? guardado : {};
  } catch {
    return {};
  }
}

// Se guarda también el nombre: el navegador puede cambiar los ids (por ejemplo,
// al borrar las cookies) y con el nombre se vuelve a encontrar el mismo equipo.
export function guardarPreferido(tipo, id, nombre = '') {
  try {
    localStorage.setItem(CLAVE_PREFERIDOS, JSON.stringify({ ...leerPreferidos(), [tipo]: id, [`${tipo}Nombre`]: nombre }));
  } catch {
    // sin almacenamiento (modo privado estricto): se elige de nuevo la próxima vez
  }
}

// Con un dispositivo elegido se pide ese y no «la cámara frontal»: si no, en
// el celular no se podría pasar a la cámara trasera.
// Chrome no respeta deviceId «ideal»: se pide «exact» y, si ese ya no está, se
// vuelve a pedir sin preferencia.
function restricciones(tipo, id) {
  const base = tipo === 'audio' ? RESTRICCIONES_AUDIO : RESTRICCIONES_VIDEO;
  if (!id) return base;
  const { facingMode, ...sinFrente } = base;
  return { ...(tipo === 'audio' ? base : sinFrente), deviceId: { exact: id } };
}

export const puedeElegirParlante = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;

// Lista de dispositivos por tipo. Sin permiso, el navegador no da nombres ni ids.
export async function listarDispositivos() {
  const lista = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
  const de = (tipo) => lista.filter((d) => d.kind === tipo && d.deviceId);
  return { video: de('videoinput'), audio: de('audioinput'), parlante: de('audiooutput') };
}

// Id actual del dispositivo guardado de un tipo, buscándolo por id o por nombre.
// null si no hay nada guardado o ya no está conectado.
export async function preferidoVigente(tipo, lista) {
  const preferidos = leerPreferidos();
  const id = preferidos[tipo];
  if (!id) return null;
  const disponibles = (lista ?? (await listarDispositivos()))[tipo];
  if (disponibles.some((d) => d.deviceId === id)) return id;
  const nombre = preferidos[`${tipo}Nombre`];
  const mismo = nombre ? disponibles.find((d) => d.label === nombre) : null;
  if (mismo) guardarPreferido(tipo, mismo.deviceId, nombre);
  return mismo?.deviceId ?? null;
}

// Abre un dispositivo concreto y devuelve su pista. Lanza ErrorMedios.
export async function pedirPista(tipo, id) {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ [tipo]: restricciones(tipo, id) });
    return stream.getTracks()[0];
  } catch (error) {
    throw explicar(error);
  }
}

export class ErrorMedios extends Error {
  constructor(mensaje, codigo) {
    super(mensaje);
    this.codigo = codigo;
  }
}

function explicar(error) {
  switch (error?.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return new ErrorMedios(
        'No diste permiso para usar la cámara y el micrófono. Toca el candado o el ícono de la cámara junto a la dirección de la página, permite el acceso y pulsa «Reintentar».',
        'permiso'
      );
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return new ErrorMedios('No encontramos cámara ni micrófono en este equipo. Conecta uno y pulsa «Reintentar».', 'sin_dispositivo');
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return new ErrorMedios(
        'La cámara o el micrófono están ocupados por otra aplicación (por ejemplo, otra videollamada). Ciérrala y pulsa «Reintentar».',
        'ocupado'
      );
    default:
      return new ErrorMedios('No se pudo abrir la cámara ni el micrófono.', 'otro');
  }
}

// Devuelve { stream, aviso }. Si falta la cámara o el micrófono, sigue con lo
// que haya y explica qué falta. Si no hay nada o no hay permiso, lanza ErrorMedios.
export async function pedirMedios() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new ErrorMedios(
      'Este navegador no permite usar la cámara aquí. La página tiene que abrirse con https (o en localhost) y en un navegador actualizado.',
      'no_soportado'
    );
  }

  // Sin permiso todavía, el navegador no da la lista y se usa lo de siempre.
  const lista = await listarDispositivos().catch(() => null);
  const elegidos = lista ? { audio: await preferidoVigente('audio', lista), video: await preferidoVigente('video', lista) } : {};
  if (elegidos.audio || elegidos.video) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: restricciones('audio', elegidos.audio),
        video: restricciones('video', elegidos.video)
      });
      return { stream, aviso: null };
    } catch (error) {
      const explicado = explicar(error);
      if (explicado.codigo === 'permiso') throw explicado;
      // Lo elegido ya no está conectado (u otro problema): se sigue con lo de siempre.
    }
  }

  const audio = RESTRICCIONES_AUDIO;
  const video = RESTRICCIONES_VIDEO;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio, video });
    return { stream, aviso: null };
  } catch (error) {
    const explicado = explicar(error);
    if (explicado.codigo === 'permiso') throw explicado;

    // Puede que solo falte uno de los dos: se prueba por separado.
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio });
      return { stream, aviso: 'No encontramos una cámara que funcione. Entrarás solo con audio.' };
    } catch {
      // sigue abajo
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video });
      return { stream, aviso: 'No encontramos un micrófono que funcione. El médico no podrá escucharte; puedes usar el chat.' };
    } catch {
      throw explicado;
    }
  }
}

// Dibuja el nivel del micrófono en un elemento (ancho en %). Devuelve una
// función para detenerlo.
export function medirNivel(stream, elemento, alNivel = () => {}) {
  const pista = stream?.getAudioTracks()[0];
  const Contexto = window.AudioContext ?? window.webkitAudioContext;
  if (!pista || !Contexto) return () => {};

  const contexto = new Contexto();
  const fuente = contexto.createMediaStreamSource(new MediaStream([pista]));
  const analizador = contexto.createAnalyser();
  analizador.fftSize = 512;
  fuente.connect(analizador);
  const datos = new Uint8Array(analizador.fftSize);
  let cuadro;
  let suavizado = 0;

  const dibujar = () => {
    analizador.getByteTimeDomainData(datos);
    let suma = 0;
    for (const v of datos) {
      const x = (v - 128) / 128;
      suma += x * x;
    }
    const rms = Math.sqrt(suma / datos.length);
    const nivel = pista.enabled ? Math.min(1, rms * 4) : 0;
    suavizado = Math.max(nivel, suavizado * 0.85);
    elemento.style.width = `${Math.round(suavizado * 100)}%`;
    alNivel(suavizado);
    cuadro = requestAnimationFrame(dibujar);
  };
  // Chrome deja el contexto suspendido hasta que el usuario toca la página.
  const reanudar = () => contexto.resume().catch(() => {});
  document.addEventListener('pointerdown', reanudar, { once: true });
  document.addEventListener('keydown', reanudar, { once: true });
  reanudar();
  dibujar();

  return () => {
    cancelAnimationFrame(cuadro);
    fuente.disconnect();
    contexto.close().catch(() => {});
    elemento.style.width = '0%';
  };
}
