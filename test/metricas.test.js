import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MetricasLlamada, MINIMO_SIN_CONECTAR_MS } from '../public/js/metricas.js';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ID2 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
import { validarResumen, lineaRegistro, VentanaLlamadas, crearPermisos, LLAMADAS_POR_PERMISO } from '../src/metricas-llamadas.js';

function reloj() {
  let t = 1_000_000;
  const f = () => t;
  f.avanzar = (ms) => { t += ms; };
  return f;
}

test('métricas: una llamada con un corte que se recupera', () => {
  const ahora = reloj();
  const m = new MetricasLlamada({ ahora, id: ID });
  m.estado('connecting');
  ahora.avanzar(2500);
  m.estado('connected');
  m.calidad({ nivel: 'buena', rtt: 80, perdida: 0, perdidaEnviada: 0, ruta: 'directa' });
  m.calidad({ nivel: 'buena', rtt: 120, perdida: 1, perdidaEnviada: 2, ruta: 'directa' });
  ahora.avanzar(60_000);
  m.estado('disconnected');
  ahora.avanzar(3000);
  m.estado('failed'); // el mismo corte
  m.reinicioIce();
  m.calidad({ nivel: 'ninguna' }); // sin datos: no cuenta
  ahora.avanzar(4000);
  m.estado('connected');
  m.calidad({ nivel: 'debil', rtt: 500, perdida: 11, ruta: 'turn' });
  ahora.avanzar(30_000);
  assert.equal(m.parcial().final, false, 'el parcial no cierra la llamada');
  const r = m.tomarParaEnviar();
  assert.deepEqual(r, {
    id: ID,
    final: true,
    conecto: true,
    segundosParaConectar: 2.5,
    segundosIntentando: null,
    segundosConectado: 90,
    cortes: 1,
    recuperadas: 1,
    reiniciosIce: 1,
    ruta: 'turn',
    latenciaMs: 120,
    perdidaRecibida: 4,
    perdidaEnviada: 1,
    porcentajeDebil: 33
  });
  assert.equal(m.tomarParaEnviar(), null, 'se manda una sola vez');
  assert.equal(m.parcial(), null, 'después del final no salen más parciales');
});

test('métricas: un intento corto no cuenta; uno largo sin conectar sí', () => {
  const ahora = reloj();
  const m = new MetricasLlamada({ ahora, id: ID });
  m.estado('connecting');
  ahora.avanzar(MINIMO_SIN_CONECTAR_MS - 1000);
  assert.equal(m.tomarParaEnviar(), null);
  ahora.avanzar(31_000);
  m.reinicioIce();
  const r = m.tomarParaEnviar();
  assert.equal(r.conecto, false);
  assert.equal(r.segundosIntentando, 45);
  assert.equal(r.segundosParaConectar, null);
  assert.equal(r.ruta, 'desconocida');
  assert.equal(r.latenciaMs, null);
  assert.equal(r.porcentajeDebil, null);
});

test('métricas: un corte que no se recupera antes de cerrar', () => {
  const ahora = reloj();
  const m = new MetricasLlamada({ ahora, id: ID });
  ahora.avanzar(1000);
  m.estado('connected');
  ahora.avanzar(10_000);
  m.estado('disconnected');
  ahora.avanzar(10_000);
  const r = m.resumen();
  assert.equal(r.cortes, 1);
  assert.equal(r.recuperadas, 0);
  assert.equal(r.segundosConectado, 10, 'el tiempo cortado no cuenta como conectado');
});

test('métricas en el servidor: valida campo por campo', () => {
  const bueno = { id: ID, conecto: true, segundosParaConectar: 2.54, segundosConectado: 600, cortes: 1, recuperadas: 1, reiniciosIce: 0, ruta: 'turn', latenciaMs: 85.4, perdidaRecibida: 0.25, perdidaEnviada: null, porcentajeDebil: 0, sala: 'abc', nombre: 'Rosa' };
  const r = validarResumen(bueno);
  assert.equal(r.segundosParaConectar, 2.5);
  assert.equal(r.latenciaMs, 85);
  assert.equal('sala' in r || 'nombre' in r, false, 'lo que sobra se descarta');
  assert.equal(r.final, true, 'sin «final» se toma como final');

  for (const malo of [
    null, [], 'x', {},
    { ...bueno, conecto: 'si' },
    { ...bueno, ruta: 'otra' },
    { ...bueno, cortes: -1 },
    { ...bueno, perdidaRecibida: 150 },
    { ...bueno, latenciaMs: 'NaN' },
    { ...bueno, segundosParaConectar: null },
    { ...bueno, recuperadas: 3 },
    { ...bueno, id: undefined },
    { ...bueno, id: 'sala-123' },
    { ...bueno, final: 'si' }
  ]) assert.equal(validarResumen(malo), null, JSON.stringify(malo));

  assert.ok(validarResumen({ id: ID, conecto: false, segundosIntentando: 40, reiniciosIce: 2 }));
});

test('métricas en el servidor: una línea legible por llamada', () => {
  assert.equal(
    lineaRegistro(validarResumen({ id: ID, conecto: true, segundosParaConectar: 2.5, segundosConectado: 600, cortes: 1, recuperadas: 1, ruta: 'turn', latenciaMs: 85, perdidaRecibida: 0.3, perdidaEnviada: 0.1, porcentajeDebil: 4 })),
    'Llamada · conectó en 2.5 s · 10 min · ruta turn · cortes 1 (recuperados 1) · reinicios ICE 0 · latencia 85 ms · pérdida recibida 0.3 %, enviada 0.1 % · débil 4 % del tiempo'
  );
  assert.equal(lineaRegistro(validarResumen({ id: ID, conecto: false, segundosIntentando: 40, reiniciosIce: 2 })), 'Llamada que no conectó · 40 s intentando · ruta desconocida · reinicios ICE 2');
});

test('métricas en el servidor: suma las últimas 24 horas', () => {
  const ahora = reloj();
  const v = new VentanaLlamadas({ ahora });
  let n = 0;
  const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const llamada = (extra) => validarResumen({ id: id(), conecto: true, segundosParaConectar: 2, segundosConectado: 600, ruta: 'directa', latenciaMs: 100, perdidaRecibida: 0, perdidaEnviada: 0, ...extra });
  v.anotar(llamada({ ruta: 'turn', segundosParaConectar: 4, latenciaMs: 200, cortes: 2, recuperadas: 1 }));
  ahora.avanzar(23 * 3_600_000);
  v.anotar(llamada({}));
  v.anotar(llamada({ latenciaMs: 300, perdidaRecibida: 1 }));
  v.anotar(validarResumen({ id: id(), conecto: false, segundosIntentando: 60 }));
  assert.deepEqual(v.resumen(), {
    total: 4, conectaron: 3, noConectaron: 1, consultasSinConectar: 1, porTurn: 1, conCortes: 1, cortes: 2, recuperadas: 1,
    minutosConectados: 30, segundosParaConectar: 2, latenciaMs: 200, perdidaRecibida: 0, perdidaEnviada: 0
  });
  ahora.avanzar(3_600_000); // la primera cumple 24 horas
  assert.equal(v.resumen().total, 3);
  assert.equal(v.resumen().porTurn, 0);
});

test('métricas en el servidor: el resumen de la misma llamada reemplaza al anterior', () => {
  const v = new VentanaLlamadas();
  const parcial = validarResumen({ id: ID, final: false, conecto: true, segundosParaConectar: 2, segundosConectado: 30, ruta: 'directa' });
  assert.equal(v.anotar(parcial), 'nuevo', 'el primero es nuevo');
  assert.equal(v.anotar({ ...parcial, segundosConectado: 60 }), 'reemplazo', 'el siguiente reemplaza');
  assert.equal(v.anotar({ ...parcial, final: true, segundosConectado: 75, cortes: 1, recuperadas: 1 }), 'reemplazo');
  v.anotar(validarResumen({ id: ID2, conecto: false, segundosIntentando: 30 }));
  const r = v.resumen();
  assert.equal(r.total, 2, 'la misma llamada cuenta una vez');
  assert.equal(r.cortes, 1, 'con los datos del último resumen');
  assert.equal(r.minutosConectados, 1);
});

test('permisos de métricas: firmados, con vencimiento y sin la sala', () => {
  let ahora = 1_000_000_000;
  const permisos = crearPermisos({ secreto: 'uno', ahora: () => ahora });
  const p = permisos.emitir();
  const id = permisos.verificar(p);
  assert.ok(id, 'el recién emitido vale');
  assert.equal(permisos.verificar(permisos.emitir()) === id, false, 'sin sala, cada permiso es distinto');
  const deSala = permisos.verificar(permisos.emitir('sala-a'));
  ahora += 60_000;
  assert.equal(permisos.verificar(permisos.emitir('sala-a')), deSala, 'la misma sala da el mismo identificador al volver a entrar');
  assert.notEqual(permisos.verificar(permisos.emitir('sala-b')), deSala);
  assert.equal(permisos.emitir('sala-a').includes('sala-a'), false, 'no dice de qué sala es');
  const [vence, nonce, firma] = p.split('.');
  assert.equal(permisos.verificar(`${Number(vence) + 999}.${nonce}.${firma}`), null, 'no se puede alargar');
  assert.equal(permisos.verificar(`${vence}.otro.${firma}`), null, 'no se puede cambiar');
  assert.equal(crearPermisos({ secreto: 'dos' }).verificar(p), null, 'otro secreto no lo acepta');
  for (const malo of [undefined, null, 5, '', 'a.b', 'x'.repeat(200), `${vence}.${nonce}.${firma}.extra`]) assert.equal(permisos.verificar(malo), null);
  ahora += 25 * 3_600_000;
  assert.equal(permisos.verificar(p), null, 'a las 24 horas vence');
});

test('permisos de métricas: cada uno cuenta pocas llamadas y no pisa las de otro', () => {
  const v = new VentanaLlamadas();
  const llamada = (i) => validarResumen({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, conecto: false, segundosIntentando: 20 });
  for (let i = 0; i < LLAMADAS_POR_PERMISO; i++) assert.equal(v.anotar(llamada(i), 'p1'), 'nuevo');
  assert.equal(v.anotar(llamada(999), 'p1'), 'lleno', 'pasado el máximo ya no cuenta más');
  assert.equal(v.anotar(llamada(0), 'p1'), 'reemplazo', 'pero sí actualiza las suyas');
  assert.equal(v.anotar(llamada(0), 'p2'), 'lleno', 'con otro permiso no se puede pisar una llamada ajena');
  assert.equal(v.anotar(llamada(999), 'p2'), 'nuevo');
  assert.equal(v.resumen().total, LLAMADAS_POR_PERMISO + 1);
  assert.equal(v.resumen().consultasSinConectar, 2, 'las que no conectaron vienen de dos salas');
});
