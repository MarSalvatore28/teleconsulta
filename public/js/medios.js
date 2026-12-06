// Cámara, micrófono y medidor de nivel de audio.

const RESTRICCIONES_VIDEO = { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' };
const RESTRICCIONES_AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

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

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: RESTRICCIONES_AUDIO, video: RESTRICCIONES_VIDEO });
    return { stream, aviso: null };
  } catch (error) {
    const explicado = explicar(error);
    if (explicado.codigo === 'permiso') throw explicado;

    // Puede que solo falte uno de los dos: se prueba por separado.
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: RESTRICCIONES_AUDIO });
      return { stream, aviso: 'No encontramos una cámara que funcione. Entrarás solo con audio.' };
    } catch {
      // sigue abajo
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: RESTRICCIONES_VIDEO });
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
