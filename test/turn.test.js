import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { credencialesTurn, leerTurn } from '../src/turn.js';
import { crearServidor } from '../src/servidor.js';

const URLS = ['turn:turn.ejemplo.ec:3478?transport=udp', 'turn:turn.ejemplo.ec:3478?transport=tcp'];

test('las credenciales TURN vencen y van firmadas con el secreto', () => {
  const ahora = Date.UTC(2026, 11, 6, 12, 0, 0);
  const c = credencialesTurn({ secreto: 'secreto-de-prueba', urls: URLS, ttlSegundos: 600, ahora });
  assert.deepEqual(c.urls, URLS);
  assert.equal(c.username, `${ahora / 1000 + 600}:teleconsulta`);
  const esperada = createHmac('sha1', 'secreto-de-prueba').update(c.username).digest('base64');
  assert.equal(c.credential, esperada);
  const otra = credencialesTurn({ secreto: 'otro-secreto', urls: URLS, ttlSegundos: 600, ahora });
  assert.notEqual(otra.credential, c.credential);
});

test('leerTurn pide secreto y URL turn: válidas', () => {
  const avisos = [];
  const avisar = (m) => avisos.push(m);
  assert.equal(leerTurn(undefined, undefined, avisar), null);
  assert.equal(avisos.length, 0);
  assert.deepEqual(leerTurn('s', URLS.join(', '), avisar), { secreto: 's', urls: URLS });
  assert.equal(leerTurn('', URLS.join(','), avisar), null);
  assert.equal(leerTurn('s', 'https://turn.ejemplo.ec', avisar), null);
  assert.equal(leerTurn('s', '', avisar), null);
  assert.equal(avisos.length, 3);
});

test('GET /config agrega el TURN con credenciales nuevas en cada pedido', async () => {
  const servidor = crearServidor({
    iceServers: [{ urls: 'stun:stun.ejemplo.ec:3478' }],
    turn: { secreto: 'secreto-de-prueba', urls: URLS }
  });
  const puerto = await servidor.escuchar(0, '127.0.0.1');
  try {
    const r = await fetch(`http://127.0.0.1:${puerto}/config`);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const { iceServers } = await r.json();
    assert.equal(iceServers.length, 2);
    assert.deepEqual(iceServers[0], { urls: 'stun:stun.ejemplo.ec:3478' });
    assert.deepEqual(iceServers[1].urls, URLS);
    assert.match(iceServers[1].username, /^\d+:teleconsulta$/);
    const vence = Number(iceServers[1].username.split(':')[0]);
    assert.ok(vence > Date.now() / 1000 && vence <= Date.now() / 1000 + 3600 + 1);
  } finally {
    await servidor.cerrar();
  }
});
