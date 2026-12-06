import { crearServidor, leerIceServers } from './servidor.js';

const puerto = Number(process.env.PORT) || 3000;
const minutos = Number(process.env.SALA_INACTIVIDAD_MIN) || 30;

const { escuchar, cerrar } = crearServidor({
  iceServers: leerIceServers(process.env.ICE_SERVERS, console.warn),
  opcionesSalas: { inactividadMs: minutos * 60 * 1000 },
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
