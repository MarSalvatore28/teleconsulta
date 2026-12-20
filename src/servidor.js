import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { Salas } from './salas.js';
import { validarMensaje, TAMANO_MAXIMO } from './mensajes.js';
import { Limitador } from './limitador.js';
import { credencialesTurn } from './turn.js';

const CARPETA_PUBLICA = fileURLToPath(new URL('../public/', import.meta.url));
const ICE_POR_DEFECTO = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];

// ICE_SERVERS viene como JSON, por ejemplo:
// [{"urls":"turn:turn.midominio.ec:3478","username":"usuario","credential":"clave"}]
export function leerIceServers(valor, avisar = () => {}) {
  if (!valor) return ICE_POR_DEFECTO;
  try {
    const lista = JSON.parse(valor);
    const valida = Array.isArray(lista) && lista.length > 0 && lista.every((s) => s && (typeof s.urls === 'string' || Array.isArray(s.urls)));
    if (valida) return lista;
  } catch {
    // se avisa abajo
  }
  avisar('ICE_SERVERS no es un JSON válido; se usa el STUN público.');
  return ICE_POR_DEFECTO;
}

// IP de quien se conecta. Detrás de nginx todo llega desde 127.0.0.1 y la IP
// real viene en X-Real-IP. Esa cabecera solo se cree si quien instala lo pide
// (CONFIAR_PROXY=1, con un proxy que la escriba siempre: en nginx,
// `proxy_set_header X-Real-IP $remote_addr;`), si la conexión viene de la
// misma máquina y si es una IP válida. Si no, se usa la dirección del socket.
export function ipDe(req, confiarProxy = false) {
  const directa = (req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '');
  if (!confiarProxy) return directa;
  const local = directa === '127.0.0.1' || directa === '::1';
  const real = typeof req.headers['x-real-ip'] === 'string' ? req.headers['x-real-ip'].trim() : '';
  return local && isIP(real) ? real : directa;
}

// Un navegador siempre manda Origin al abrir un WebSocket. Si viene, tiene que
// ser esta misma página: así otra web no puede abrir conexiones a nombre de
// quien la visita. Sin Origin (clientes que no son navegador) se acepta, porque
// esos clientes pueden poner cualquier Origin de todas formas.
export function origenPermitido(origen, host, extra = []) {
  if (!origen) return true;
  if (extra.includes(origen)) return true;
  try {
    return new URL(origen).host === host;
  } catch {
    return false;
  }
}

function cabecerasSeguras(req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(self)',
    'Content-Security-Policy': [
      "default-src 'self'",
      "connect-src 'self' ws: wss:",
      "img-src 'self' data:",
      "media-src 'self' blob:",
      "style-src 'self'",
      "script-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'self'"
    ].join('; ')
  });
  next();
}

export function crearServidor({
  iceServers = ICE_POR_DEFECTO,
  turn = null,
  opcionesSalas = {},
  limite = { capacidad: 60, porSegundo: 20 },
  intervaloLimpiezaMs = 60 * 1000,
  intervaloLatidoMs = 30 * 1000,
  maxConexionesPorIp = 40,
  origenesExtra = [],
  confiarProxy = false,
  registrar = () => {}
} = {}) {
  const salas = new Salas(opcionesSalas);
  const inicio = Date.now();
  const app = express();
  app.disable('x-powered-by');
  app.use(cabecerasSeguras);

  app.get('/config', (req, res) => {
    const lista = turn ? [...iceServers, credencialesTurn(turn)] : iceServers;
    res.set('Cache-Control', 'no-store').json({ iceServers: lista });
  });

  app.get('/salud', (req, res) => {
    res.set('Cache-Control', 'no-store').json({
      estado: 'ok',
      salas: salas.totalSalas,
      conexiones: wss.clients.size,
      segundosActivo: Math.round((Date.now() - inicio) / 1000)
    });
  });

  app.get('/c/:sala', (req, res) => {
    res.sendFile('sala.html', { root: CARPETA_PUBLICA });
  });

  app.use(express.static(CARPETA_PUBLICA, { extensions: ['html'] }));

  app.use((req, res) => {
    res.status(404).type('text/plain; charset=utf-8').send('No encontrado');
  });

  const server = createServer(app);
  const conexionesPorIp = new Map();
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: TAMANO_MAXIMO,
    verifyClient: ({ origin, req }, aceptar) => {
      if (!origenPermitido(origin, req.headers.host, origenesExtra)) {
        registrar(`WebSocket rechazado: origen ${origin} no permitido.`);
        return aceptar(false, 403, 'Origen no permitido');
      }
      if ((conexionesPorIp.get(ipDe(req, confiarProxy)) ?? 0) >= maxConexionesPorIp) return aceptar(false, 429, 'Demasiadas conexiones');
      aceptar(true);
    }
  });

  function enviar(ws, mensaje) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(mensaje));
  }

  function aplicar({ enviar: envios, cerrar }) {
    for (const [ws, mensaje] of envios) enviar(ws, mensaje);
    for (const ws of cerrar) {
      if (ws.readyState === WebSocket.OPEN) ws.close(1000, 'fin');
    }
  }

  wss.on('connection', (ws, req) => {
    const ip = ipDe(req, confiarProxy);
    conexionesPorIp.set(ip, (conexionesPorIp.get(ip) ?? 0) + 1);
    const limitador = new Limitador(limite);
    let rechazosSeguidos = 0;
    ws.vivo = true;
    ws.on('pong', () => {
      ws.vivo = true;
    });

    ws.on('message', (datos, esBinario) => {
      if (!limitador.permitir()) {
        rechazosSeguidos += 1;
        if (rechazosSeguidos === 1) {
          enviar(ws, { tipo: 'error', codigo: 'demasiados_mensajes', mensaje: 'Estás enviando demasiados mensajes.' });
        }
        if (rechazosSeguidos > 100) ws.close(1008, 'demasiados mensajes');
        return;
      }
      rechazosSeguidos = 0;

      if (esBinario) {
        enviar(ws, { tipo: 'error', codigo: 'mensaje_invalido', mensaje: 'Solo se aceptan mensajes de texto.' });
        return;
      }
      const resultado = validarMensaje(datos);
      if (!resultado.ok) {
        enviar(ws, { tipo: 'error', codigo: 'mensaje_invalido', mensaje: resultado.error });
        return;
      }
      aplicar(salas.procesar(ws, resultado.mensaje, { ip }));
    });

    ws.on('close', () => {
      const quedan = (conexionesPorIp.get(ip) ?? 1) - 1;
      if (quedan > 0) conexionesPorIp.set(ip, quedan);
      else conexionesPorIp.delete(ip);
      aplicar(salas.desconectar(ws));
    });
    ws.on('error', () => {});
  });

  // Corta las conexiones que dejaron de responder al ping.
  const latido = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.vivo) {
        ws.terminate();
        continue;
      }
      ws.vivo = false;
      ws.ping();
    }
  }, intervaloLatidoMs);

  const limpieza = setInterval(() => {
    const efectos = salas.limpiar();
    if (efectos.enviar.length || efectos.cerrar.length) registrar('Salas vencidas eliminadas.');
    aplicar(efectos);
  }, intervaloLimpiezaMs);

  latido.unref();
  limpieza.unref();

  function escuchar(puerto = 0, host) {
    return new Promise((resolver, rechazar) => {
      server.once('error', rechazar);
      server.listen(puerto, host, () => {
        server.off('error', rechazar);
        resolver(server.address().port);
      });
    });
  }

  function cerrar() {
    clearInterval(latido);
    clearInterval(limpieza);
    for (const ws of wss.clients) ws.terminate();
    return new Promise((resolver) => {
      wss.close(() => server.close(() => resolver()));
    });
  }

  return { app, server, wss, salas, escuchar, cerrar };
}
