// Resumen técnico de cada llamada, para saber si las llamadas funcionan bien:
// cuánto tardó en conectar (o si no conectó), cortes y recuperaciones, si pasó
// por el servidor TURN, latencia y pérdida. Sin nombres, sin el código de la
// sala y sin nada de lo que se dijo o se mostró. Lo manda solo el médico: uno
// parcial cada 30 segundos y el final al cerrar la llamada o salir de la página.
// El servidor se queda con el último de cada llamada (por su id), así que si el
// final se pierde al cerrar la pestaña, el parcial ya dejó casi todo. Sin DOM:
// se prueba en Node.

// Un intento que no conectó cuenta solo si duró esto: los intentos que se
// reemplazan enseguida (por ejemplo al renegociar) no son llamadas fallidas.
export const MINIMO_SIN_CONECTAR_MS = 15_000;
export const CADA_PARCIAL_MS = 30_000;

const mediana = (lista) => {
  if (!lista.length) return null;
  const orden = [...lista].sort((a, b) => a - b);
  const medio = Math.floor(orden.length / 2);
  return orden.length % 2 ? orden[medio] : (orden[medio - 1] + orden[medio]) / 2;
};
const promedio = (lista) => (lista.length ? lista.reduce((a, b) => a + b, 0) / lista.length : null);
const unDecimal = (n) => (n === null ? null : Math.round(n * 10) / 10);

export class MetricasLlamada {
  #ahora;
  #inicio;
  #estado = 'new';
  #conectoEn = null;
  #conectadoDesde = null;
  #msConectado = 0;
  #enCorte = false;
  #cortes = 0;
  #recuperadas = 0;
  #reinicios = 0;
  #ruta = null;
  #rtts = [];
  #perdidas = [];
  #perdidasEnviadas = [];
  #muestras = 0;
  #debiles = 0;
  #enviado = false;

  constructor({ ahora = () => Date.now(), id = crypto.randomUUID() } = {}) {
    this.#ahora = ahora;
    this.#inicio = ahora();
    // Identifica la llamada para que el servidor reemplace sus resúmenes parciales.
    this.id = id;
  }

  /** Estado de la conexión WebRTC (connectionState). */
  estado(nuevo) {
    const antes = this.#estado;
    if (nuevo === antes) return;
    this.#estado = nuevo;
    const t = this.#ahora();
    if (antes === 'connected') {
      this.#msConectado += t - this.#conectadoDesde;
      this.#conectadoDesde = null;
      // disconnected y después failed son el mismo corte.
      if ((nuevo === 'disconnected' || nuevo === 'failed') && !this.#enCorte) {
        this.#cortes += 1;
        this.#enCorte = true;
      }
    }
    if (nuevo === 'connected') {
      if (this.#conectoEn === null) this.#conectoEn = t - this.#inicio;
      if (this.#enCorte) {
        this.#recuperadas += 1;
        this.#enCorte = false;
      }
      this.#conectadoDesde = t;
    }
  }

  reinicioIce() {
    this.#reinicios += 1;
  }

  /** Una medición de Llamada: { nivel, rtt, perdida, perdidaEnviada, ruta }. */
  calidad({ nivel, rtt = null, perdida = null, perdidaEnviada = null, ruta = null } = {}) {
    if (!nivel || nivel === 'ninguna') return;
    this.#muestras += 1;
    if (nivel === 'debil') this.#debiles += 1;
    if (Number.isFinite(rtt)) this.#rtts.push(rtt);
    if (Number.isFinite(perdida)) this.#perdidas.push(perdida);
    if (Number.isFinite(perdidaEnviada)) this.#perdidasEnviadas.push(perdidaEnviada);
    if (ruta) this.#ruta = ruta;
  }

  /** El resumen de lo que va de la llamada, o null si todavía no vale la pena contarla. */
  resumen() {
    const t = this.#ahora();
    const conecto = this.#conectoEn !== null;
    if (!conecto && t - this.#inicio < MINIMO_SIN_CONECTAR_MS) return null;
    const msConectado = this.#msConectado + (this.#conectadoDesde === null ? 0 : t - this.#conectadoDesde);
    return {
      id: this.id,
      conecto,
      segundosParaConectar: conecto ? unDecimal(this.#conectoEn / 1000) : null,
      segundosIntentando: conecto ? null : Math.round((t - this.#inicio) / 1000),
      segundosConectado: Math.round(msConectado / 1000),
      cortes: this.#cortes,
      recuperadas: this.#recuperadas,
      reiniciosIce: this.#reinicios,
      ruta: this.#ruta ?? 'desconocida',
      latenciaMs: this.#rtts.length ? Math.round(mediana(this.#rtts)) : null,
      perdidaRecibida: unDecimal(promedio(this.#perdidas)),
      perdidaEnviada: unDecimal(promedio(this.#perdidasEnviadas)),
      porcentajeDebil: this.#muestras ? Math.round((this.#debiles / this.#muestras) * 100) : null
    };
  }

  /** Lo que va de la llamada, para el envío parcial; null después del final. */
  parcial() {
    if (this.#enviado) return null;
    const r = this.resumen();
    return r && { ...r, final: false };
  }

  /** El resumen final, una sola vez por llamada. */
  tomarParaEnviar() {
    if (this.#enviado) return null;
    const r = this.resumen();
    if (r) this.#enviado = true;
    return r && { ...r, final: true };
  }
}

/** Lo manda aunque la página se esté cerrando. */
export function enviarMetricas(resumen) {
  const cuerpo = JSON.stringify(resumen);
  try {
    if (navigator.sendBeacon?.('/api/metricas-llamada', new Blob([cuerpo], { type: 'application/json' }))) return;
  } catch {
    // sigue con fetch
  }
  fetch('/api/metricas-llamada', { method: 'POST', headers: { 'content-type': 'application/json' }, body: cuerpo, keepalive: true }).catch(() => {});
}
