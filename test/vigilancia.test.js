import { test } from 'node:test';
import assert from 'node:assert/strict';
import { revisarUnaVez, vigilar, avisar, duracion, horaEcuador, DIAS_AVISO_CERTIFICADO } from '../scripts/vigilar.js';

const BASE = 'https://demo.ejemplo';
const json = (cuerpo, status = 200) => new Response(JSON.stringify(cuerpo), { status, headers: { 'content-type': 'application/json' } });
const html = (status = 200) => new Response('<!DOCTYPE html>', { status, headers: { 'content-type': 'text/html' } });

/** fetch de mentira: responde según la ruta pedida. */
function fetchFalso(rutas) {
  const pedidos = [];
  const fn = async (url) => {
    const ruta = new URL(url).pathname;
    pedidos.push(ruta);
    const r = rutas[ruta];
    if (r instanceof Error) throw r;
    return typeof r === 'function' ? r() : r;
  };
  fn.pedidos = pedidos;
  return fn;
}

/** Issues de GitHub en memoria. */
function githubFalso(iniciales = []) {
  const issues = iniciales.map((i) => ({ comentarios: [], state: 'open', ...i }));
  let siguiente = 100;
  return {
    issues,
    abierto: async (etiqueta) => issues.find((i) => i.state === 'open' && i.labels.includes(etiqueta)) ?? null,
    crear: async (title, body, etiqueta) => {
      const i = { number: siguiente++, title, body, labels: [etiqueta], state: 'open', comentarios: [], created_at: new Date().toISOString() };
      issues.push(i);
      return i;
    },
    comentar: async (n, cuerpo) => { issues.find((i) => i.number === n).comentarios.push(cuerpo); },
    cerrar: async (n) => { issues.find((i) => i.number === n).state = 'closed'; }
  };
}

const sano = () => ({ '/salud': () => json({ estado: 'ok', salas: 0 }), '/': () => html() });

test('vigilancia: la demo sana pasa en el primer intento', async () => {
  const f = fetchFalso(sano());
  const r = await vigilar(BASE, { fetchFn: f, pausaMs: 0 });
  assert.equal(r.caida, false);
  assert.equal(r.intentos, 1);
  assert.deepEqual(f.pedidos, ['/salud', '/']);
});

test('vigilancia: un tropiezo breve (como un reinicio al publicar) no cuenta como caída', async () => {
  let veces = 0;
  const f = fetchFalso({ ...sano(), '/salud': () => (++veces === 1 ? json({}, 502) : json({ estado: 'ok' })) });
  const r = await vigilar(BASE, { fetchFn: f, pausaMs: 0 });
  assert.equal(r.caida, false);
  assert.equal(r.intentos, 2);
});

test('vigilancia: tres fallas seguidas son caída, con el motivo de la última', async () => {
  const f = fetchFalso({ '/salud': () => json({}, 502) });
  const r = await vigilar(BASE, { fetchFn: f, pausaMs: 0 });
  assert.equal(r.caida, true);
  assert.equal(r.intentos, 3);
  assert.equal(r.motivo, '/salud respondió 502');
});

test('vigilancia: distingue no conectar, tardar, no decir «ok» y la página de inicio caída', async () => {
  const sinRed = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  assert.match((await revisarUnaVez(BASE, { fetchFn: fetchFalso({ '/salud': sinRed }) })).motivo, /no se pudo conectar \(ECONNREFUSED\)/);

  const tarda = Object.assign(new Error('lento'), { name: 'TimeoutError' });
  assert.equal((await revisarUnaVez(BASE, { fetchFn: fetchFalso({ '/salud': tarda }), limiteMs: 10_000 })).motivo, '/salud: no respondió en 10 s');

  assert.equal((await revisarUnaVez(BASE, { fetchFn: fetchFalso({ '/salud': () => json({ estado: 'mal' }) }) })).motivo, '/salud respondió, pero no dice «ok»');
  assert.equal((await revisarUnaVez(BASE, { fetchFn: fetchFalso({ '/salud': () => new Response('<html>') }) })).motivo, '/salud respondió, pero no dice «ok»');

  assert.equal((await revisarUnaVez(BASE, { fetchFn: fetchFalso({ ...sano(), '/': () => html(500) }) })).motivo, 'La página de inicio respondió 500');
});

test('vigilancia: respeta la ruta de la dirección vigilada', async () => {
  const f = fetchFalso({ '/demo/salud': () => json({ estado: 'ok' }), '/demo/': () => html() });
  assert.equal((await revisarUnaVez(`${BASE}/demo`, { fetchFn: f })).ok, true);
});

test('vigilancia: una caída abre un solo issue que menciona al dueño', async () => {
  const gh = githubFalso();
  const caida = { caida: true, intentos: 3, pausaMs: 20_000, motivo: '/salud: no respondió en 10 s' };
  const hecho = await avisar({ resultado: caida, certificado: null, gh, base: BASE, dueno: 'dueno', enlace: 'https://github.com/x/runs/1' });
  assert.equal(gh.issues.length, 1);
  const [issue] = gh.issues;
  assert.equal(issue.title, 'La demo no responde');
  assert.deepEqual(issue.labels, ['caida']);
  assert.match(issue.body, /^@dueno la demo dejó de responder\./);
  assert.match(issue.body, /no respondió en 10 s \(3 intentos, con 20 s entre uno y otro\)/);
  assert.match(issue.body, /pm2 logs teleconsulta/);
  assert.match(issue.body, /\[Revisión que lo detectó\]\(https:\/\/github\.com\/x\/runs\/1\)/);
  assert.match(hecho[0], /abrió el issue #100/);

  // Mientras siga caída, no se repite el aviso.
  const otra = await avisar({ resultado: caida, certificado: null, gh, base: BASE, dueno: 'dueno' });
  assert.equal(gh.issues.length, 1);
  assert.match(otra[0], /ya está abierto/);
});

test('vigilancia: al volver comenta cuánto duró y cierra el issue', async () => {
  const gh = githubFalso([{ number: 7, labels: ['caida'], created_at: '2026-12-20T08:00:00Z' }]);
  const ahora = new Date('2026-12-20T08:25:00Z');
  const hecho = await avisar({ resultado: { caida: false, intentos: 1, ms: 80 }, certificado: null, gh, base: BASE, dueno: 'dueno', ahora });
  const [issue] = gh.issues;
  assert.equal(issue.state, 'closed');
  assert.match(issue.comentarios[0], /volvió a responder: 20 dic 2026, 3:25 a\. m\. \(hora de Ecuador\)/);
  assert.match(issue.comentarios[0], /Estuvo caída unos 25 minutos/);
  assert.match(hecho[0], /cerró el issue #7/);
});

test('vigilancia: sin caída ni issue abierto no hace nada', async () => {
  const gh = githubFalso();
  const hecho = await avisar({ resultado: { caida: false }, certificado: { dias: 70, vence: new Date() }, gh, base: BASE, dueno: 'dueno' });
  assert.deepEqual(hecho, []);
  assert.equal(gh.issues.length, 0);
});

test('vigilancia: el simulacro se nota en el título y en el texto', async () => {
  const gh = githubFalso();
  await avisar({ resultado: { caida: true, intentos: 1, motivo: 'Simulacro: no se revisó la demo' }, certificado: null, gh, base: BASE, dueno: 'dueno', simulacro: true });
  assert.equal(gh.issues[0].title, 'Simulacro: la demo no responde');
  assert.match(gh.issues[0].body, /\*\*simulacro\*\*/);
  assert.doesNotMatch(gh.issues[0].body, /intentos/);
});

test('vigilancia: avisa del certificado antes de que venza y cierra al renovarse', async () => {
  const gh = githubFalso();
  const vence = new Date('2027-01-01T12:00:00Z');
  await avisar({ resultado: { caida: false }, certificado: { dias: DIAS_AVISO_CERTIFICADO - 1, vence }, gh, base: BASE, dueno: 'dueno' });
  assert.equal(gh.issues[0].title, `El certificado HTTPS vence en ${DIAS_AVISO_CERTIFICADO - 1} días`);
  assert.deepEqual(gh.issues[0].labels, ['certificado']);
  assert.match(gh.issues[0].body, /certbot renew/);

  await avisar({ resultado: { caida: false }, certificado: { dias: 89, vence }, gh, base: BASE, dueno: 'dueno' });
  assert.equal(gh.issues[0].state, 'closed');
  assert.match(gh.issues[0].comentarios[0], /Certificado renovado/);

  const otro = githubFalso();
  await avisar({ resultado: { caida: false }, certificado: { dias: -2, vence }, gh: otro, base: BASE, dueno: 'dueno' });
  assert.equal(otro.issues[0].title, 'El certificado HTTPS de la demo venció');
});

test('vigilancia: duraciones y horas legibles', () => {
  assert.equal(duracion(20_000), 'alrededor de 1 minuto');
  assert.equal(duracion(25 * 60_000), 'unos 25 minutos');
  assert.equal(duracion(60 * 60_000), '1 h');
  assert.equal(duracion(130 * 60_000), '2 h 10 min');
  assert.equal(horaEcuador(new Date('2026-12-20T20:05:00Z')), '20 dic 2026, 3:05 p. m.');
});

test('vigilancia: avisa cuando suben los errores de los navegadores y cierra cuando bajan', async () => {
  const gh = githubFalso();
  const enLinea = (salud) => ({ caida: false, intentos: 1, ms: 50, salud: { estado: 'ok', segundosActivo: 90_000, ...salud } });

  // Por debajo del umbral no pasa nada.
  assert.deepEqual(await avisar({ resultado: enLinea({ erroresUltimaHora: 9, equiposConErroresUltimaHora: 3 }), certificado: null, gh, base: BASE, dueno: 'dueno' }), []);

  await avisar({ resultado: enLinea({ erroresUltimaHora: 12, equiposConErroresUltimaHora: 4 }), certificado: null, gh, base: BASE, dueno: 'dueno', enlace: 'https://github.com/x/runs/2' });
  const [issue] = gh.issues;
  assert.equal(issue.title, 'Subieron los errores en los navegadores');
  assert.deepEqual(issue.labels, ['errores']);
  assert.match(issue.body, /^@dueno en la última hora los navegadores reportaron \*\*12 errores de JavaScript\*\*, desde \*\*4 equipos\*\* distintos\./);
  assert.match(issue.body, /grep "Error en el navegador"/);
  assert.match(issue.body, /se cierra solo cuando bajan a menos de 5 en una hora/);

  // Entre 5 y el umbral sigue abierto: no abre y cierra en el borde.
  const sigue = await avisar({ resultado: enLinea({ erroresUltimaHora: 7, equiposConErroresUltimaHora: 2 }), certificado: null, gh, base: BASE, dueno: 'dueno' });
  assert.equal(gh.issues.length, 1);
  assert.equal(issue.state, 'open');
  assert.match(sigue[0], /siguen los errores \(7/);

  await avisar({ resultado: enLinea({ erroresUltimaHora: 2, equiposConErroresUltimaHora: 1 }), certificado: null, gh, base: BASE, dueno: 'dueno' });
  assert.equal(issue.state, 'closed');
  assert.match(issue.comentarios[0], /^Los errores bajaron: 2 en la última hora/);
  assert.doesNotMatch(issue.comentarios[0], /arrancó/);
});

test('vigilancia: errores de un solo equipo, umbral propio y arranque reciente', async () => {
  const gh = githubFalso();
  await avisar({ resultado: { caida: false, salud: { erroresUltimaHora: 3, equiposConErroresUltimaHora: 1, segundosActivo: 99_999 } }, certificado: null, gh, base: BASE, dueno: 'dueno', umbralErrores: 3 });
  assert.match(gh.issues[0].body, /todos desde \*\*un solo equipo\*\*/);
  assert.match(gh.issues[0].body, /a partir de:\*\* 3 errores/);

  await avisar({ resultado: { caida: false, salud: { erroresUltimaHora: 0, equiposConErroresUltimaHora: 0, segundosActivo: 600 } }, certificado: null, gh, base: BASE, dueno: 'dueno', umbralErrores: 3 });
  assert.equal(gh.issues[0].state, 'closed');
  assert.match(gh.issues[0].comentarios[0], /El servidor arrancó hace 10 minutos, así que la cuenta empezó de nuevo/);
});

test('vigilancia: con la demo caída o un /salud viejo no mira los errores', async () => {
  const gh = githubFalso([{ number: 3, labels: ['errores'], created_at: '2026-12-20T08:00:00Z' }]);
  await avisar({ resultado: { caida: true, intentos: 3, pausaMs: 20_000, motivo: 'x' }, certificado: null, gh, base: BASE, dueno: 'dueno' });
  await avisar({ resultado: { caida: false, salud: { estado: 'ok', erroresNavegador: 50 } }, certificado: null, gh, base: BASE, dueno: 'dueno' });
  assert.equal(gh.issues.find((i) => i.number === 3).state, 'open', 'sin datos no se cierra ni se abre otro');
  assert.equal(gh.issues.filter((i) => i.labels.includes('errores')).length, 1);
});

test('vigilancia: avisa cuando varias llamadas no conectan y cierra cuando vuelven a conectar', async () => {
  const gh = githubFalso();
  const conLlamadas = (l) => ({ caida: false, salud: { estado: 'ok', erroresUltimaHora: 0, llamadas24h: { conectaron: l.total - l.noConectaron, consultasSinConectar: l.noConectaron, porTurn: 1, conCortes: 0, segundosParaConectar: 2.5, ...l } } });

  // 2 de 4: todavía no; 3 de 20: es poca proporción.
  await avisar({ resultado: conLlamadas({ total: 4, noConectaron: 2 }), certificado: null, gh, base: BASE, dueno: 'dueno' });
  await avisar({ resultado: conLlamadas({ total: 20, noConectaron: 3 }), certificado: null, gh, base: BASE, dueno: 'dueno' });
  // 5 de 6, pero todas de una sola consulta: no alcanza (así nadie lo dispara con una sala).
  await avisar({ resultado: conLlamadas({ total: 6, noConectaron: 5, consultasSinConectar: 1 }), certificado: null, gh, base: BASE, dueno: 'dueno' });
  assert.equal(gh.issues.length, 0);

  await avisar({ resultado: conLlamadas({ total: 8, noConectaron: 3 }), certificado: null, gh, base: BASE, dueno: 'dueno' });
  const [issue] = gh.issues;
  assert.equal(issue.title, 'Llamadas que no logran conectar');
  assert.deepEqual(issue.labels, ['llamadas']);
  assert.match(issue.body, /^@dueno en las últimas 24 horas \*\*3 de 8 llamadas no lograron conectar\*\* el video entre médico y paciente, en 3 consultas distintas\./);
  assert.match(issue.body, /systemctl status coturn/);
  assert.match(issue.body, /5, 1 de ellas por el servidor TURN, en 2\.5 s \(mediana\)/);

  // 2 de 12 (17 %): sigue abierto, no abre y cierra en el borde.
  await avisar({ resultado: conLlamadas({ total: 12, noConectaron: 2 }), certificado: null, gh, base: BASE, dueno: 'dueno' });
  assert.equal(issue.state, 'open');

  await avisar({ resultado: conLlamadas({ total: 12, noConectaron: 1 }), certificado: null, gh, base: BASE, dueno: 'dueno' });
  assert.equal(issue.state, 'closed');
  assert.match(issue.comentarios[0], /^Las llamadas vuelven a conectar: 1 de 12/);
});
