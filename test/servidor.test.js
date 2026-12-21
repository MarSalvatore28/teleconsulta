import { test, before, after } from 'node:test';
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { crearServidor, leerIceServers, ipDe, origenPermitido } from '../src/servidor.js';
import { VERSION_CONSENTIMIENTO } from '../src/mensajes.js';
import { crearPermisos } from '../src/metricas-llamadas.js';

let servidor;
let base;

before(async () => {
  servidor = crearServidor({ iceServers: [{ urls: 'stun:stun.ejemplo.ec:3478' }] });
  const puerto = await servidor.escuchar(0, '127.0.0.1');
  base = `127.0.0.1:${puerto}`;
});

after(() => servidor.cerrar());

// Cliente de prueba: guarda los mensajes que llegan y permite esperar uno por tipo.
class Cliente {
  constructor() {
    this.recibidos = [];
    this.esperas = [];
    this.ws = new WebSocket(`ws://${base}/ws`);
    this.ws.on('message', (datos) => {
      const mensaje = JSON.parse(datos.toString());
      const i = this.esperas.findIndex((e) => e.tipo === mensaje.tipo);
      if (i >= 0) {
        const [espera] = this.esperas.splice(i, 1);
        clearTimeout(espera.temporizador);
        espera.resolver(mensaje);
      } else {
        this.recibidos.push(mensaje);
      }
    });
    this.cerrado = new Promise((r) => this.ws.once('close', r));
  }

  abierto() {
    return new Promise((r, e) => {
      if (this.ws.readyState === WebSocket.OPEN) return r();
      this.ws.once('open', r);
      this.ws.once('error', e);
    });
  }

  enviar(mensaje) {
    this.ws.send(JSON.stringify(mensaje));
  }

  esperar(tipo, ms = 2000) {
    const i = this.recibidos.findIndex((m) => m.tipo === tipo);
    if (i >= 0) return Promise.resolve(this.recibidos.splice(i, 1)[0]);
    return new Promise((resolver, rechazar) => {
      const temporizador = setTimeout(() => rechazar(new Error(`No llegó "${tipo}"`)), ms);
      this.esperas.push({ tipo, resolver, temporizador });
    });
  }

  // Confirma que un tipo de mensaje NO llegó en un tiempo prudente.
  async noRecibe(tipo, ms = 200) {
    await new Promise((r) => setTimeout(r, ms));
    assert.equal(this.recibidos.some((m) => m.tipo === tipo), false, `llegó "${tipo}" y no debía`);
  }

  cerrar() {
    this.ws.close();
    return this.cerrado;
  }
}

async function conectar() {
  const c = new Cliente();
  await c.abierto();
  return c;
}

test('GET /salud y GET /config responden', async () => {
  const salud = await (await fetch(`http://${base}/salud`)).json();
  assert.equal(salud.estado, 'ok');
  assert.equal(typeof salud.salas, 'number');

  const config = await (await fetch(`http://${base}/config`)).json();
  assert.deepEqual(config, { iceServers: [{ urls: 'stun:stun.ejemplo.ec:3478' }] });
});

test('sirve la página de la sala y cabeceras de seguridad', async () => {
  const r = await fetch(`http://${base}/c/abcdefghjk`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
});

test('sirve la imagen para la vista previa en redes', async () => {
  const r = await fetch(`http://${base}/og.png`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  const portada = await (await fetch(`http://${base}/`)).text();
  assert.match(portada, /<meta property="og:image" content="https:\/\/[^"]+\/og\.png">/);
});

test('es instalable: manifiesto, íconos y service worker sin caché vieja', async () => {
  const m = await fetch(`http://${base}/manifest.webmanifest`);
  assert.equal(m.status, 200);
  assert.match(m.headers.get('content-type'), /application\/manifest\+json/);
  const manifiesto = await m.json();
  assert.equal(manifiesto.display, 'standalone');
  for (const icono of manifiesto.icons) {
    const r = await fetch(`http://${base}${icono.src}`);
    assert.equal(r.status, 200, icono.src);
  }
  assert.ok(manifiesto.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'));
  const sw = await fetch(`http://${base}/sw.js`);
  assert.equal(sw.status, 200);
  assert.equal(sw.headers.get('cache-control'), 'no-cache');
  assert.match(sw.headers.get('content-type'), /javascript/);
  const portada = await (await fetch(`http://${base}/`)).text();
  assert.match(portada, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.equal((await fetch(`http://${base}/sin-conexion`)).status, 200);
});

test('flujo completo: crear, esperar, admitir, reenviar señales, intruso y salida', async () => {
  // El médico crea la consulta desde la página de inicio.
  const inicio = await conectar();
  inicio.enviar({ tipo: 'crear', nombreMedico: 'Dra. Paula Andrade', nombrePaciente: 'Rosa Quimís' });
  const { sala, token } = await inicio.esperar('creada');
  await inicio.cerrar();

  // Entra a su sala con el token.
  const medico = await conectar();
  medico.enviar({ tipo: 'entrar_medico', sala, token });
  const bienvenida = await medico.esperar('bienvenida');
  assert.equal(bienvenida.nombrePaciente, 'Rosa Quimís');

  // El paciente consulta la sala y entra a la sala de espera.
  const paciente = await conectar();
  paciente.enviar({ tipo: 'consultar', sala });
  assert.equal((await paciente.esperar('sala')).nombreMedico, 'Dra. Paula Andrade');
  paciente.enviar({ tipo: 'entrar_paciente', sala, nombre: 'Rosa Quimís', consentimiento: VERSION_CONSENTIMIENTO });
  const enEspera = await paciente.esperar('en_espera');
  assert.equal(enEspera.medicoConectado, true);

  const { lista } = await medico.esperar('espera');
  assert.equal(lista.length, 1);
  assert.equal(lista[0].nombre, 'Rosa Quimís');
  // El médico sabe qué versión del consentimiento aceptó, para su bitácora.
  assert.equal(lista[0].consentimiento, VERSION_CONSENTIMIENTO);

  // Antes de ser admitido, el paciente no puede mandar señales.
  paciente.enviar({ tipo: 'offer', sdp: 'v=0 antes de tiempo' });
  assert.equal((await paciente.esperar('error')).codigo, 'no_autorizado');
  await medico.noRecibe('offer');

  // El médico lo admite.
  medico.enviar({ tipo: 'admitir', id: lista[0].id });
  await paciente.esperar('admitido');
  assert.equal((await paciente.esperar('par_listo')).educado, true);
  assert.equal((await medico.esperar('par_listo')).educado, false);
  await medico.esperar('paciente_admitido');
  assert.deepEqual((await medico.esperar('espera')).lista, []);

  // La oferta del médico llega intacta al paciente, y la respuesta vuelve.
  const sdp = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\n';
  medico.enviar({ tipo: 'offer', sdp });
  assert.deepEqual(await paciente.esperar('offer'), { tipo: 'offer', sdp });
  paciente.enviar({ tipo: 'answer', sdp: 'v=0 respuesta' });
  assert.equal((await medico.esperar('answer')).sdp, 'v=0 respuesta');
  const candidate = { candidate: 'candidate:1 1 udp 2122260223 192.168.1.5 50000 typ host', sdpMid: '0', sdpMLineIndex: 0 };
  medico.enviar({ tipo: 'candidate', candidate });
  assert.deepEqual((await paciente.esperar('candidate')).candidate, { ...candidate, usernameFragment: null });

  // Un tercero con el enlace del paciente: queda en espera, no puede ser
  // admitido mientras la sala esté llena y sus señales no llegan a nadie.
  const tercero = await conectar();
  tercero.enviar({ tipo: 'entrar_paciente', sala, nombre: 'Desconocido', consentimiento: VERSION_CONSENTIMIENTO });
  await tercero.esperar('en_espera');
  const espera2 = await medico.esperar('espera');
  medico.enviar({ tipo: 'admitir', id: espera2.lista[0].id });
  assert.equal((await medico.esperar('error')).codigo, 'sala_llena');
  tercero.enviar({ tipo: 'offer', sdp: 'v=0 intruso' });
  assert.equal((await tercero.esperar('error')).codigo, 'no_autorizado');
  await paciente.noRecibe('offer');

  // Tampoco puede hacerse pasar por médico.
  const falso = await conectar();
  falso.enviar({ tipo: 'entrar_medico', sala, token: 'x'.repeat(32) });
  assert.equal((await falso.esperar('error')).codigo, 'token_invalido');
  await falso.cerrar();

  // El médico rechaza al tercero y el servidor lo desconecta.
  medico.enviar({ tipo: 'rechazar', id: espera2.lista[0].id });
  await tercero.esperar('rechazado');
  await tercero.cerrado;

  // El paciente cuelga: el médico recibe el aviso y la sala sigue abierta.
  paciente.enviar({ tipo: 'colgar' });
  await paciente.esperar('saliste');
  await medico.esperar('paciente_salio');
  assert.equal(servidor.salas.existe(sala), true);
  await paciente.cerrar();

  // El médico termina la consulta y la sala desaparece.
  medico.enviar({ tipo: 'colgar' });
  await medico.esperar('finalizada');
  assert.equal(servidor.salas.existe(sala), false);
  await medico.cerrar();
});

test('mensajes inválidos reciben error y no tumban la conexión', async () => {
  const c = await conectar();
  c.ws.send('esto no es json');
  assert.equal((await c.esperar('error')).codigo, 'mensaje_invalido');
  c.enviar({ tipo: 'consultar', sala: 'abcdefghjk' });
  assert.equal((await c.esperar('error')).codigo, 'sala_no_existe');
  await c.cerrar();
});

test('el límite de mensajes corta a quien inunda el servidor', async () => {
  const c = await conectar();
  for (let i = 0; i < 200; i++) c.enviar({ tipo: 'consultar', sala: 'abcdefghjk' });
  await new Promise((r) => setTimeout(r, 300));
  const codigos = c.recibidos.map((m) => m.codigo);
  assert.ok(codigos.includes('demasiados_mensajes'));
  // Pasan los primeros (la ráfaga permitida), no los 200.
  assert.ok(codigos.filter((x) => x === 'sala_no_existe').length < 100);
  await c.cerrar();
});

test('ICE_SERVERS inválido vuelve al STUN público', () => {
  let aviso = '';
  const lista = leerIceServers('{no json', (m) => {
    aviso = m;
  });
  assert.match(lista[0].urls[0], /^stun:/);
  assert.match(aviso, /ICE_SERVERS/);
  const turn = [{ urls: 'turn:turn.ejemplo.ec:3478', username: 'u', credential: 'c' }];
  assert.deepEqual(leerIceServers(JSON.stringify(turn)), turn);
});

// Intenta abrir un WebSocket con cabeceras dadas; resuelve 'abierto' o el código HTTP del rechazo.
function intentar(opciones) {
  return new Promise((resolver) => {
    const ws = new WebSocket(`ws://${base}/ws`, opciones);
    ws.once('open', () => {
      resolver({ estado: 'abierto', ws });
    });
    ws.once('unexpected-response', (req, res) => resolver({ estado: res.statusCode }));
    ws.once('error', () => {});
  });
}

test('el WebSocket solo acepta el origen de la propia página', async () => {
  const propio = await intentar({ origin: `http://${base}` });
  assert.equal(propio.estado, 'abierto');
  propio.ws.close();
  assert.equal((await intentar({ origin: 'https://otra-pagina.example' })).estado, 403);
  assert.equal((await intentar({ origin: 'no es una url' })).estado, 403);
  // Sin Origin (no es un navegador) se acepta.
  const sinOrigen = await intentar({});
  assert.equal(sinOrigen.estado, 'abierto');
  sinOrigen.ws.close();
});

test('origenPermitido acepta orígenes extra configurados', () => {
  assert.equal(origenPermitido('https://consulta.ejemplo.ec', 'consulta.ejemplo.ec'), true);
  assert.equal(origenPermitido('https://viejo.ejemplo.ec', 'consulta.ejemplo.ec'), false);
  assert.equal(origenPermitido('https://viejo.ejemplo.ec', 'consulta.ejemplo.ec', ['https://viejo.ejemplo.ec']), true);
});

test('ipDe solo cree X-Real-IP si se pide, desde la misma máquina y con una IP válida', () => {
  const req = (remoteAddress, real) => ({ socket: { remoteAddress }, headers: real ? { 'x-real-ip': real } : {} });
  // Sin CONFIAR_PROXY la cabecera se ignora.
  assert.equal(ipDe(req('127.0.0.1', '200.1.1.1')), '127.0.0.1');
  assert.equal(ipDe(req('127.0.0.1', '200.1.1.1'), true), '200.1.1.1');
  assert.equal(ipDe(req('::ffff:127.0.0.1', '200.1.1.1'), true), '200.1.1.1');
  assert.equal(ipDe(req('190.2.2.2', '200.1.1.1'), true), '190.2.2.2');
  assert.equal(ipDe(req('127.0.0.1', 'cualquier cosa'), true), '127.0.0.1');
  assert.equal(ipDe(req('::ffff:190.2.2.2')), '190.2.2.2');
});

test('limita las conexiones simultáneas por IP', async () => {
  const chico = crearServidor({ maxConexionesPorIp: 2, confiarProxy: true });
  const puerto = await chico.escuchar(0, '127.0.0.1');
  const abrir = (ip) =>
    new Promise((resolver) => {
      const ws = new WebSocket(`ws://127.0.0.1:${puerto}/ws`, { headers: { 'x-real-ip': ip } });
      ws.once('open', () => resolver({ estado: 'abierto', ws }));
      ws.once('unexpected-response', (req, res) => resolver({ estado: res.statusCode }));
      ws.once('error', () => {});
    });
  const a = await abrir('200.1.1.1');
  const b = await abrir('200.1.1.1');
  assert.equal((await abrir('200.1.1.1')).estado, 429);
  const otra = await abrir('190.2.2.2');
  assert.equal(otra.estado, 'abierto');
  // Al cerrar una, vuelve a haber lugar.
  await new Promise((r) => {
    a.ws.once('close', r);
    a.ws.close();
  });
  await new Promise((r) => setTimeout(r, 50));
  const c = await abrir('200.1.1.1');
  assert.equal(c.estado, 'abierto');
  for (const x of [b, otra, c]) x.ws.close();
  await chico.cerrar();
});

test('las salas sobreviven a un reinicio del servidor', async () => {
  const carpeta = mkdtempSync(join(tmpdir(), 'teleconsulta-'));
  const archivoSalas = join(carpeta, 'salas.json');
  try {
    const uno = crearServidor({ archivoSalas });
    const p1 = await uno.escuchar(0, '127.0.0.1');
    const abrir = (puerto) =>
      new Promise((r) => {
        const ws = new WebSocket(`ws://127.0.0.1:${puerto}/ws`);
        const recibidos = [];
        ws.on('message', (d) => recibidos.push(JSON.parse(d.toString())));
        ws.once('open', () => r({ ws, recibidos }));
      });
    const llega = async (c, tipo) => {
      for (let i = 0; i < 100; i++) {
        const m = c.recibidos.find((x) => x.tipo === tipo);
        if (m) return m;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`No llegó ${tipo}`);
    };
    const medico = await abrir(p1);
    medico.ws.send(JSON.stringify({ tipo: 'crear', nombreMedico: 'Dra. Paula Andrade' }));
    const { sala, token } = await llega(medico, 'creada');
    medico.ws.send(JSON.stringify({ tipo: 'entrar_medico', sala, token }));
    await llega(medico, 'bienvenida');
    const paciente = await abrir(p1);
    paciente.ws.send(JSON.stringify({ tipo: 'entrar_paciente', sala, nombre: 'Rosa Quimís', consentimiento: VERSION_CONSENTIMIENTO }));
    await llega(paciente, 'en_espera');
    const { lista } = await llega(medico, 'espera').then(() => new Promise((r) => setTimeout(() => r(medico.recibidos.filter((m) => m.tipo === 'espera').at(-1)), 50)));
    medico.ws.send(JSON.stringify({ tipo: 'admitir', id: lista[0].id }));
    const { clave } = await llega(paciente, 'admitido');
    await uno.cerrar();

    if (process.platform !== 'win32') assert.equal(statSync(archivoSalas).mode & 0o777, 0o600);
    assert.equal(readFileSync(archivoSalas, 'utf8').includes(token), false);

    const dos = crearServidor({ archivoSalas });
    const p2 = await dos.escuchar(0, '127.0.0.1');
    const medico2 = await abrir(p2);
    medico2.ws.send(JSON.stringify({ tipo: 'entrar_medico', sala, token }));
    await llega(medico2, 'bienvenida');
    const paciente2 = await abrir(p2);
    paciente2.ws.send(JSON.stringify({ tipo: 'entrar_paciente', sala, nombre: 'Rosa Quimís', clave, consentimiento: VERSION_CONSENTIMIENTO }));
    await llega(paciente2, 'admitido');
    await llega(medico2, 'par_listo');
    medico2.ws.close();
    paciente2.ws.close();
    await dos.cerrar();
  } finally {
    rmSync(carpeta, { recursive: true, force: true });
  }
});

test('recibe errores del navegador, en una línea y con límite', async () => {
  const lineas = [];
  const s = crearServidor({ registrar: (t) => lineas.push(t) });
  const puerto = await s.escuchar(0, '127.0.0.1');
  const mandar = (cuerpo) =>
    fetch(`http://127.0.0.1:${puerto}/api/error-navegador`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) });
  const r = await mandar({ pagina: '/c/sala', mensaje: 'falló algo\nInyectado: sí', fuente: '/js/sala.js', linea: 10, columna: 2, navegador: 'Chrome' });
  assert.equal(r.status, 204);
  assert.equal(lineas.length, 1);
  assert.equal(lineas[0].includes('\n'), false, 'un salto de línea no puede fabricar otra línea en el registro');
  assert.match(lineas[0], /falló algo Inyectado/);
  await mandar({ mensaje: 'a\u001b[31mrojo\u2028b\u0000c' });
  assert.equal(/[\u0000-\u001f\u007f\u2028\u2029]/.test(lineas[1]), false, 'sin caracteres de control en el registro');
  let limitado = false;
  for (let i = 0; i < 15; i++) if ((await mandar({ mensaje: 'x' })).status === 429) limitado = true;
  assert.ok(limitado, 'a partir de 10 seguidos responde 429');
  const salud = await (await fetch(`http://127.0.0.1:${puerto}/salud`)).json();
  assert.equal(salud.erroresNavegador, 10);
  assert.equal(salud.erroresUltimaHora, 10, 'la ventana de la última hora cuenta los mismos');
  assert.equal(salud.equiposConErroresUltimaHora, 1, 'todos vienen del mismo equipo');
  assert.equal(JSON.stringify(salud).includes('127.0.0.1'), false, '/salud no muestra IP');
  const grande = await mandar({ mensaje: 'x'.repeat(10000) });
  assert.ok(grande.status === 413 || grande.status === 429);
  await s.cerrar();
});

test('recibe el resumen técnico de cada llamada y lo suma en /salud', async () => {
  const lineas = [];
  const secreto = 'secreto-de-prueba-para-las-metricas';
  const s = crearServidor({ registrar: (t) => lineas.push(t), secretoMetricas: secreto });
  const puerto = await s.escuchar(0, '127.0.0.1');
  try {
  const permiso = crearPermisos({ secreto }).emitir();
  const enviarCrudo = (cuerpo) =>
    fetch(`http://127.0.0.1:${puerto}/api/metricas-llamada`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) });
  const mandar = (cuerpo) => enviarCrudo({ permiso, ...cuerpo });
  const id0 = '11111111-1111-4111-8111-111111111111';
  assert.equal((await enviarCrudo({ id: id0, conecto: false, segundosIntentando: 50 })).status, 403, 'sin permiso no cuenta');
  assert.equal((await enviarCrudo({ permiso: crearPermisos({ secreto: 'otro-secreto' }).emitir(), id: id0, conecto: false, segundosIntentando: 50 })).status, 403, 'un permiso firmado con otro secreto no sirve');
  const vacia = (await (await fetch(`http://127.0.0.1:${puerto}/salud`)).json()).llamadas24h;
  assert.equal(vacia.total, 0);
  assert.equal(vacia.latenciaMs, null);

  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const llamada = { id, conecto: true, segundosParaConectar: 3, cortes: 1, recuperadas: 1, ruta: 'turn', latenciaMs: 90, perdidaRecibida: 0.5, perdidaEnviada: 0.2, porcentajeDebil: 0, sala: 'secreta' };
  assert.equal((await mandar({ ...llamada, final: false, segundosConectado: 30 })).status, 204);
  assert.equal(lineas.length, 0, 'el parcial no va al registro');
  assert.equal((await mandar({ ...llamada, final: true, segundosConectado: 900 })).status, 204);
  assert.equal((await mandar({ id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', conecto: false, segundosIntentando: 50, reiniciosIce: 2 })).status, 204);
  assert.equal((await mandar({ id, conecto: true })).status, 400, 'sin cuánto tardó en conectar no sirve');
  assert.equal((await mandar({ id, conecto: true, segundosParaConectar: 1, ruta: '<script>' })).status, 400);
  assert.equal((await mandar({ conecto: false, segundosIntentando: 50 })).status, 400, 'sin id no se acepta');

  const l = (await (await fetch(`http://127.0.0.1:${puerto}/salud`)).json()).llamadas24h;
  assert.equal(l.total, 2);
  assert.equal(l.noConectaron, 1);
  assert.equal(l.porTurn, 1);
  assert.equal(l.minutosConectados, 15);
  assert.equal(lineas.length, 2);
  assert.match(lineas[0], /^Llamada · conectó en 3 s · 15 min · ruta turn/);
  assert.equal(lineas.join(' ').includes('secreta'), false, 'el registro no guarda lo que sobra');

  let limitado = false;
  for (let i = 0; i < 40; i++) if ((await mandar({ id, conecto: false, segundosIntentando: 20 })).status === 429) limitado = true;
  assert.ok(limitado, 'una ráfaga de resúmenes termina en 429');
  } finally {
    await s.cerrar();
  }
});

test('el médico recibe en la bienvenida el permiso para mandar métricas', async () => {
  const inicio = new Cliente();
  await inicio.abierto();
  inicio.enviar({ tipo: 'crear', nombreMedico: 'Dra. Paula Andrade', nombrePaciente: 'Rosa Quimís' });
  const { sala, token } = await inicio.esperar('creada');
  inicio.ws.close();
  const medico = new Cliente();
  await medico.abierto();
  medico.enviar({ tipo: 'entrar_medico', sala, token });
  const bienvenida = await medico.esperar('bienvenida');
  assert.match(bienvenida.metricas, /^\d+\.[\w-]+\.[\w-]+$/);
  assert.equal(bienvenida.metricas.includes(sala), false, 'el permiso no dice de qué sala es');
  medico.ws.close();
  await medico.cerrado;
  // Al volver a entrar recibe el mismo identificador: el límite de llamadas es por sala.
  const otraVez = new Cliente();
  await otraVez.abierto();
  otraVez.enviar({ tipo: 'entrar_medico', sala, token });
  const segunda = await otraVez.esperar('bienvenida');
  assert.equal(segunda.metricas.split('.')[1], bienvenida.metricas.split('.')[1]);
  otraVez.ws.close();
});
