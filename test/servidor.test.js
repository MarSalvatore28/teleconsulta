import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { crearServidor, leerIceServers, ipDe, origenPermitido } from '../src/servidor.js';
import { VERSION_CONSENTIMIENTO } from '../src/mensajes.js';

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
