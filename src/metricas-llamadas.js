// Resúmenes técnicos de las llamadas y su suma de las últimas 24 horas para
// /salud. El navegador del médico manda uno parcial cada 30 s y el final al
// cerrar; se guarda el último de cada id. Solo números, un id al azar y dos
// palabras fijas: nada de nombres, salas ni IP.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const DIA_MS = 86_400_000;
// Llamadas distintas que puede contar una misma sala.
export const LLAMADAS_POR_PERMISO = 20;
const RUTAS = new Set(['directa', 'turn', 'desconocida']);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Permisos para mandar métricas. El servidor le da uno al médico cuando entra
 * a su sala; vale 24 horas. Va firmado, así que sigue sirviendo después de
 * cerrar la sala (el resumen final llega después). Su identificador sale de la
 * sala con HMAC: es el mismo cada vez que el médico vuelve a entrar (el límite
 * de llamadas es por sala) y no deja saber de qué sala es.
 */
export function crearPermisos({ secreto, ahora = () => Date.now(), validezMs = DIA_MS }) {
  const firmar = (texto) => createHmac('sha256', secreto).update(`metricas:${texto}`).digest('base64url');
  return {
    emitir(sala = randomBytes(9).toString('hex')) {
      const id = createHmac('sha256', secreto).update(`sala:${sala}`).digest('base64url').slice(0, 16);
      const texto = `${Math.floor((ahora() + validezMs) / 1000)}.${id}`;
      return `${texto}.${firmar(texto)}`;
    },
    /** El identificador del permiso si es válido y no venció; si no, null. */
    verificar(permiso) {
      if (typeof permiso !== 'string' || permiso.length > 120) return null;
      const partes = permiso.split('.');
      if (partes.length !== 3) return null;
      const [vence, id, firma] = partes;
      if (!/^\d{1,12}$/.test(vence) || Number(vence) * 1000 < ahora()) return null;
      const esperada = Buffer.from(firmar(`${vence}.${id}`));
      const recibida = Buffer.from(firma);
      if (recibida.length !== esperada.length || !timingSafeEqual(recibida, esperada)) return null;
      return id;
    }
  };
}

/** Número entre min y max, o null; con «entero» se redondea. */
function numero(valor, min, max, entero = false) {
  if (valor === null || valor === undefined) return null;
  const n = Number(valor);
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return entero ? Math.round(n) : Math.round(n * 10) / 10;
}

/**
 * El resumen limpio, o null si algo no cuadra. Lo manda cualquier navegador,
 * así que se revisa campo por campo y se descarta lo que sobre.
 */
export function validarResumen(cuerpo) {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return null;
  if (typeof cuerpo.conecto !== 'boolean') return null;
  if (typeof cuerpo.id !== 'string' || !ID.test(cuerpo.id)) return null;
  if (cuerpo.final !== undefined && typeof cuerpo.final !== 'boolean') return null;
  const ruta = cuerpo.ruta ?? 'desconocida';
  if (!RUTAS.has(ruta)) return null;
  const limpio = {
    id: cuerpo.id,
    final: cuerpo.final ?? true,
    conecto: cuerpo.conecto,
    segundosParaConectar: numero(cuerpo.segundosParaConectar, 0, 3600),
    segundosIntentando: numero(cuerpo.segundosIntentando, 0, 86_400, true),
    segundosConectado: numero(cuerpo.segundosConectado ?? 0, 0, 86_400, true),
    cortes: numero(cuerpo.cortes ?? 0, 0, 10_000, true),
    recuperadas: numero(cuerpo.recuperadas ?? 0, 0, 10_000, true),
    reiniciosIce: numero(cuerpo.reiniciosIce ?? 0, 0, 10_000, true),
    ruta,
    latenciaMs: numero(cuerpo.latenciaMs, 0, 60_000, true),
    perdidaRecibida: numero(cuerpo.perdidaRecibida, 0, 100),
    perdidaEnviada: numero(cuerpo.perdidaEnviada, 0, 100),
    porcentajeDebil: numero(cuerpo.porcentajeDebil, 0, 100, true)
  };
  if (Object.values(limpio).includes(undefined)) return null;
  if (limpio.conecto && limpio.segundosParaConectar === null) return null;
  if (limpio.recuperadas > limpio.cortes) return null;
  return limpio;
}

/** Una línea para el registro del servidor. */
export function lineaRegistro(r) {
  if (!r.conecto) return `Llamada que no conectó · ${r.segundosIntentando ?? '?'} s intentando · ruta ${r.ruta} · reinicios ICE ${r.reiniciosIce}`;
  const minutos = Math.round((r.segundosConectado / 60) * 10) / 10;
  return [
    `Llamada · conectó en ${r.segundosParaConectar} s`,
    `${minutos} min`,
    `ruta ${r.ruta}`,
    `cortes ${r.cortes} (recuperados ${r.recuperadas})`,
    `reinicios ICE ${r.reiniciosIce}`,
    `latencia ${r.latenciaMs ?? '—'} ms`,
    `pérdida recibida ${r.perdidaRecibida ?? '—'} %, enviada ${r.perdidaEnviada ?? '—'} %`,
    `débil ${r.porcentajeDebil ?? '—'} % del tiempo`
  ].join(' · ');
}

const mediana = (lista) => {
  const valores = lista.filter((v) => v !== null).sort((a, b) => a - b);
  if (!valores.length) return null;
  const medio = Math.floor(valores.length / 2);
  const m = valores.length % 2 ? valores[medio] : (valores[medio - 1] + valores[medio]) / 2;
  return Math.round(m * 10) / 10;
};

export class VentanaLlamadas {
  #lista = [];
  #duracionMs;
  #maximo;
  #ahora;

  constructor({ duracionMs = DIA_MS, maximo = 5000, ahora = () => Date.now() } = {}) {
    this.#duracionMs = duracionMs;
    this.#maximo = maximo;
    this.#ahora = ahora;
  }

  /**
   * Guarda el resumen; si ya había uno de la misma llamada, lo reemplaza.
   * Devuelve 'nuevo', 'reemplazo' o 'lleno' (el permiso ya contó todas sus llamadas).
   */
  anotar(resumen, permiso = null) {
    this.#podar();
    const previo = this.#lista.findIndex((r) => r.id === resumen.id);
    if (previo >= 0) {
      // Una llamada solo se actualiza con el mismo permiso que la empezó.
      if (this.#lista[previo].permiso !== permiso) return 'lleno';
      // Se queda en su lugar (por la hora del primero) para que la poda siga en orden.
      this.#lista[previo] = { en: this.#lista[previo].en, permiso, ...resumen };
      return 'reemplazo';
    }
    if (permiso !== null && this.#lista.filter((r) => r.permiso === permiso).length >= LLAMADAS_POR_PERMISO) return 'lleno';
    if (this.#lista.length >= this.#maximo) this.#lista.shift();
    this.#lista.push({ en: this.#ahora(), permiso, ...resumen });
    return 'nuevo';
  }

  /** La suma de las últimas 24 horas, como la muestra /salud. */
  resumen() {
    this.#podar();
    const todas = this.#lista;
    const conectaron = todas.filter((r) => r.conecto);
    return {
      total: todas.length,
      conectaron: conectaron.length,
      noConectaron: todas.length - conectaron.length,
      // De cuántas consultas distintas (salas) vienen las que no conectaron.
      consultasSinConectar: new Set(todas.filter((r) => !r.conecto).map((r) => r.permiso ?? r.id)).size,
      porTurn: conectaron.filter((r) => r.ruta === 'turn').length,
      conCortes: conectaron.filter((r) => r.cortes > 0).length,
      cortes: conectaron.reduce((s, r) => s + r.cortes, 0),
      recuperadas: conectaron.reduce((s, r) => s + r.recuperadas, 0),
      minutosConectados: Math.round(conectaron.reduce((s, r) => s + r.segundosConectado, 0) / 60),
      segundosParaConectar: mediana(conectaron.map((r) => r.segundosParaConectar)),
      latenciaMs: mediana(conectaron.map((r) => r.latenciaMs)),
      perdidaRecibida: mediana(conectaron.map((r) => r.perdidaRecibida)),
      perdidaEnviada: mediana(conectaron.map((r) => r.perdidaEnviada))
    };
  }

  #podar() {
    const limite = this.#ahora() - this.#duracionMs;
    let i = 0;
    while (i < this.#lista.length && this.#lista[i].en <= limite) i++;
    if (i) this.#lista.splice(0, i);
  }
}
