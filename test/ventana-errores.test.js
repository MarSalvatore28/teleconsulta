import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VentanaErrores } from '../src/ventana-errores.js';

test('ventana de errores: cuenta la última hora y los equipos distintos', () => {
  let ahora = 0;
  const v = new VentanaErrores({ ahora: () => ahora });
  assert.deepEqual(v.resumen(), { errores: 0, equipos: 0 });
  v.anotar('1.1.1.1');
  v.anotar('1.1.1.1');
  ahora = 30 * 60_000;
  v.anotar('2.2.2.2');
  assert.deepEqual(v.resumen(), { errores: 3, equipos: 2 });
  ahora = 60 * 60_000; // los dos primeros cumplen una hora y salen
  assert.deepEqual(v.resumen(), { errores: 1, equipos: 1 });
  ahora = 91 * 60_000;
  assert.deepEqual(v.resumen(), { errores: 0, equipos: 0 });
});

test('ventana de errores: no crece sin límite', () => {
  const v = new VentanaErrores({ maximo: 3, ahora: () => 0 });
  for (const ip of ['a', 'b', 'c', 'd', 'e']) v.anotar(ip);
  assert.deepEqual(v.resumen(), { errores: 3, equipos: 3 }, 'se queda con los 3 más recientes');
});
