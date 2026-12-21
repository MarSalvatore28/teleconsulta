import { crearServidor, leerIceServers } from './servidor.js';
import { leerTurn } from './turn.js';

const puerto = Number(process.env.PORT) || 3000;
const minutos = Number(process.env.SALA_INACTIVIDAD_MIN) || 30;

const { escuchar, cerrar } = crearServidor({
  iceServers: leerIceServers(process.env.ICE_SERVERS, console.warn),
  turn: leerTurn(process.env.TURN_SECRET, process.env.TURN_URLS, console.warn),
  opcionesSalas: { inactividadMs: minutos * 60 * 1000 },
  // Otros orígenes que pueden abrir el WebSocket, separados por coma (por
  // ejemplo, el dominio viejo mientras se cambia al nuevo).
  // Detrás de nginx en la misma máquina: la IP del paciente viene en X-Real-IP.
  confiarProxy: process.env.CONFIAR_PROXY === '1',
  // Respaldo de las salas para que publicar no corte las consultas. En el
  // servidor tiene que estar fuera de la carpeta de cada versión.
  archivoSalas: process.env.SALAS_ARCHIVO || null,
  // Firma los permisos para mandar métricas de llamada. Sin él, uno al azar:
  // al reiniciar, las llamadas en curso dejan de sumar hasta que el médico reconecte.
  secretoMetricas: process.env.SECRETO_METRICAS || null,
  origenesExtra: (process.env.ORIGENES_PERMITIDOS ?? '').split(',').map((o) => o.trim()).filter(Boolean),
  registrar: console.log
});

const puertoReal = await escuchar(puerto);
console.log(`Teleconsulta escuchando en http://localhost:${puertoReal}`);

for (const senal of ['SIGINT', 'SIGTERM']) {
  process.on(senal, async () => {
    console.log('Cerrando el servidor...');
    await cerrar();
    process.exit(0);
  });
}
