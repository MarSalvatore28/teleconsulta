// Conexión con el servidor de señalización. Si se cae, vuelve a intentar
// con esperas cada vez más largas hasta que se llame a cerrar().

import { urlWebSocket } from './util.js';

export class Senal {
  #ws = null;
  #manejadores = new Map();
  #intentos = 0;
  #cerrada = false;
  #temporizador = null;

  constructor({ alAbrir = () => {}, alCaer = () => {} } = {}) {
    this.alAbrir = alAbrir;
    this.alCaer = alCaer;
  }

  get abierta() {
    return this.#ws?.readyState === WebSocket.OPEN;
  }

  en(tipo, fn) {
    this.#manejadores.set(tipo, fn);
    return this;
  }

  conectar() {
    this.#cerrada = false;
    const ws = new WebSocket(urlWebSocket());
    this.#ws = ws;

    ws.addEventListener('open', () => {
      const reconexion = this.#intentos > 0;
      this.#intentos = 0;
      this.alAbrir({ reconexion });
    });

    ws.addEventListener('message', (evento) => {
      let mensaje;
      try {
        mensaje = JSON.parse(evento.data);
      } catch {
        return;
      }
      const fn = this.#manejadores.get(mensaje.tipo) ?? this.#manejadores.get('*');
      fn?.(mensaje);
    });

    ws.addEventListener('close', () => {
      if (this.#ws !== ws || this.#cerrada) return;
      this.#intentos += 1;
      this.alCaer(this.#intentos);
      const espera = Math.min(10000, 500 * 2 ** Math.min(this.#intentos, 5));
      this.#temporizador = setTimeout(() => this.conectar(), espera);
    });
  }

  enviar(mensaje) {
    if (!this.abierta) return false;
    this.#ws.send(JSON.stringify(mensaje));
    return true;
  }

  cerrar() {
    this.#cerrada = true;
    clearTimeout(this.#temporizador);
    this.#ws?.close();
  }
}

// Para la página de inicio: abre, manda un mensaje, espera la respuesta y cierra.
export function pedirUnaVez(mensaje, tipoRespuesta, ms = 8000) {
  return new Promise((resolver, rechazar) => {
    const ws = new WebSocket(urlWebSocket());
    const temporizador = setTimeout(() => {
      ws.close();
      rechazar(new Error('El servidor no respondió. Revisa tu conexión e intenta otra vez.'));
    }, ms);
    ws.addEventListener('open', () => ws.send(JSON.stringify(mensaje)));
    ws.addEventListener('message', (evento) => {
      const respuesta = JSON.parse(evento.data);
      if (respuesta.tipo !== tipoRespuesta && respuesta.tipo !== 'error') return;
      clearTimeout(temporizador);
      ws.close();
      if (respuesta.tipo === 'error') rechazar(new Error(respuesta.mensaje));
      else resolver(respuesta);
    });
    ws.addEventListener('error', () => {
      clearTimeout(temporizador);
      rechazar(new Error('No se pudo conectar con el servidor.'));
    });
  });
}
