// Cubeta de fichas: cada mensaje gasta una ficha y las fichas se recargan
// a un ritmo fijo. Permite ráfagas cortas (los candidatos ICE llegan juntos)
// pero corta a quien manda mensajes sin parar.

export class Limitador {
  constructor({ capacidad = 60, porSegundo = 20, reloj = Date.now } = {}) {
    this.capacidad = capacidad;
    this.porSegundo = porSegundo;
    this.reloj = reloj;
    this.fichas = capacidad;
    this.ultimo = reloj();
  }

  // Sin gasto reciente: ya recuperó todas sus fichas.
  lleno() {
    const transcurrido = Math.max(0, this.reloj() - this.ultimo) / 1000;
    return this.fichas + transcurrido * this.porSegundo >= this.capacidad;
  }

  permitir() {
    const ahora = this.reloj();
    const transcurrido = Math.max(0, ahora - this.ultimo) / 1000;
    this.fichas = Math.min(this.capacidad, this.fichas + transcurrido * this.porSegundo);
    this.ultimo = ahora;
    if (this.fichas < 1) return false;
    this.fichas -= 1;
    return true;
  }
}
