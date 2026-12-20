// Errores del navegador de la última hora: cuántos y desde cuántos equipos.
// Lo muestra /salud para que la vigilancia avise cuando suben. Solo cuenta:
// la IP se queda en memoria y nunca sale del servidor.
export class VentanaErrores {
  #lista = [];
  #duracionMs;
  #maximo;
  #ahora;

  constructor({ duracionMs = 3_600_000, maximo = 5000, ahora = () => Date.now() } = {}) {
    this.#duracionMs = duracionMs;
    this.#maximo = maximo;
    this.#ahora = ahora;
  }

  anotar(ip) {
    this.#podar();
    if (this.#lista.length >= this.#maximo) this.#lista.shift();
    this.#lista.push({ en: this.#ahora(), ip });
  }

  resumen() {
    this.#podar();
    return { errores: this.#lista.length, equipos: new Set(this.#lista.map((e) => e.ip)).size };
  }

  #podar() {
    const limite = this.#ahora() - this.#duracionMs;
    let i = 0;
    while (i < this.#lista.length && this.#lista[i].en <= limite) i++;
    if (i) this.#lista.splice(0, i);
  }
}
