import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { Salas } from './salas.js';
import { validarMensaje, TAMANO_MAXIMO } from './mensajes.js';
import { Limitador } from './limitador.js';
import { credencialesTurn } from './turn.js';
import { crearRespaldo } from './respaldo.js';
import { VentanaErrores } from './ventana-errores.js';
import { VentanaLlamadas, validarResumen, lineaRegistro, crearPermisos } from './metricas-llamadas.js';
import { randomBytes } from 'node:crypto';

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
  // Archivo donde se respaldan las salas para sobrevivir a un reinicio; sin él no se respaldan.
  archivoSalas = null,
  // Firma los permisos de métricas; sin él se usa uno al azar que no sobrevive a un reinicio.
  secretoMetricas = null,
  registrar = () => {}
} = {}) {
  const permisos = crearPermisos({ secreto: secretoMetricas || randomBytes(32) });
  const salas = new Salas({ permisoMetricas: (sala) => permisos.emitir(sala), ...opcionesSalas });
  const respaldo = archivoSalas ? crearRespaldo({ archivo: archivoSalas, salas, registrar }) : null;
  respaldo?.cargar();
  const inicio = Date.now();
  // Un limitador por IP. Si hay demasiadas IP, primero se van las que ya
  // recargaron todas sus fichas (nadie las usa); vaciar todo de golpe le
  // devolvería el cupo entero a quien está abusando.
  const limitadorDe = (mapa, ip, opciones) => {
    let limitador = mapa.get(ip);
    if (limitador) return limitador;
    if (mapa.size >= 5000) {
      for (const [clave, l] of mapa) if (l.lleno()) mapa.delete(clave);
      while (mapa.size >= 5000) mapa.delete(mapa.keys().next().value);
    }
    limitador = new Limitador(opciones);
    mapa.set(ip, limitador);
    return limitador;
  };
  const errores = { total: 0, porIp: new Map(), ultimaHora: new VentanaErrores() };
  const llamadas = { porIp: new Map(), ultimoDia: new VentanaLlamadas() };
  const app = express();
  app.disable('x-powered-by');
  app.use(cabecerasSeguras);

  app.get('/config', (req, res) => {
    const lista = turn ? [...iceServers, credencialesTurn(turn)] : iceServers;
    res.set('Cache-Control', 'no-store').json({ iceServers: lista });
  });

  app.get('/salud', (req, res) => {
    const ultimaHora = errores.ultimaHora.resumen();
    res.set('Cache-Control', 'no-store').json({
      estado: 'ok',
      salas: salas.totalSalas,
      conexiones: wss.clients.size,
      segundosActivo: Math.round((Date.now() - inicio) / 1000),
      erroresNavegador: errores.total,
      erroresUltimaHora: ultimaHora.errores,
      equiposConErroresUltimaHora: ultimaHora.equipos,
      llamadas24h: llamadas.ultimoDia.resumen()
    });
  });

  // Resumen técnico de cada llamada, que manda el navegador del médico (uno
  // parcial cada 30 s y el final al cerrarla): cuánto tardó en conectar, cortes,
  // si pasó por TURN, latencia y pérdida. Al registro va solo el final.
  app.post('/api/metricas-llamada', express.json({ limit: '2kb' }), (req, res) => {
    const ip = ipDe(req, confiarProxy);
    // Una llamada manda 2 por minuto; con margen para dos llamadas a la vez y reintentos.
    if (!limitadorDe(llamadas.porIp, ip, { capacidad: 30, porSegundo: 6 / 60 }).permitir()) return res.status(429).end();
    // Solo cuentan los resúmenes de un médico que entró a su sala: sin esto,
    // cualquiera podría inventar llamadas y disparar el aviso de la vigilancia.
    const permiso = permisos.verificar(req.body?.permiso);
    if (!permiso) return res.status(403).end();
    const resumen = validarResumen(req.body);
    if (!resumen) return res.status(400).end();
    if (llamadas.ultimoDia.anotar(resumen, permiso) === 'lleno') return res.status(429).end();
    if (resumen.final) registrar(lineaRegistro(resumen));
    res.status(204).end();
  });

  // Errores de JavaScript de los navegadores, para enterarse de fallas que el
  // médico o el paciente no reportan. Solo texto técnico: la página manda la
  // ruta sin el # (donde va la clave del médico), nunca nombres ni contenido.
  app.post('/api/error-navegador', express.json({ limit: '4kb' }), (req, res) => {
    const ip = ipDe(req, confiarProxy);
    if (!limitadorDe(errores.porIp, ip, { capacidad: 10, porSegundo: 10 / 60 }).permitir()) return res.status(429).end();
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    // Sin caracteres de control (saltos, ESC de colores, separadores Unicode): una línea por error.
    const corto = (v, n) => String(v ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').slice(0, n);
    errores.total += 1;
    errores.ultimaHora.anotar(ip);
    registrar(
      `Error en el navegador · ${corto(b.pagina, 40)} · ${corto(b.mensaje, 300)} · ${corto(b.fuente, 80)}:${Number(b.linea) || 0}:${Number(b.columna) || 0} · ${corto(b.navegador, 120)}`
    );
    res.status(204).end();
  });

  // El service worker se revisa en cada visita para que una versión nueva entre enseguida.
  app.get('/sw.js', (req, res) => {
    res.set('Cache-Control', 'no-cache').sendFile('sw.js', { root: CARPETA_PUBLICA });
  });

  app.get('/c/:sala', (req, res) => {
    res.sendFile('sala.html', { root: CARPETA_PUBLICA });
  });

  app.use(express.static(CARPETA_PUBLICA, { extensions: ['html'] }));

  // Cuerpos demasiado grandes o que no son JSON: respuesta corta, sin volcar el error.
  app.use((error, req, res, next) => {
    if (error?.type === 'entity.too.large') return res.status(413).end();
    if (error?.type === 'entity.parse.failed') return res.status(400).end();
    next(error);
  });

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
    if (!cerrando) respaldo?.programar();
  }
  let cerrando = false;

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
    // Se respalda antes de cortar las conexiones: el proceso nuevo las recibe.
    respaldo?.guardarYa();
    cerrando = true;
    clearInterval(latido);
    clearInterval(limpieza);
    for (const ws of wss.clients) ws.terminate();
    return new Promise((resolver) => {
      wss.close(() => server.close(() => resolver()));
    });
  }

  return { app, server, wss, salas, escuchar, cerrar };
}
