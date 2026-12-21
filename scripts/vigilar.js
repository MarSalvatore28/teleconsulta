// Vigila la demo desde fuera del servidor: lo corre GitHub Actions
// (.github/workflows/vigilancia.yml), que pide cada 5 minutos pero en la práctica
// corre cada pocas horas; el aviso rápido sale del vigilante del VPS (ver README). Si la demo no responde abre un issue que
// menciona al dueño del repositorio, y GitHub le avisa por correo; cuando vuelve
// a responder comenta cuánto duró la caída y lo cierra. Lo mismo cuando suben
// los errores de JavaScript en los navegadores, cuando varias llamadas no logran
// conectar y cuando al certificado HTTPS le quedan pocos días.
import tls from 'node:tls';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MINUTO = 60_000;
const DIA = 86_400_000;
export const DIAS_AVISO_CERTIFICADO = 14;
export const ETIQUETA_CAIDA = 'caida';
export const ETIQUETA_CERTIFICADO = 'certificado';
export const ETIQUETA_ERRORES = 'errores';
// Errores de JavaScript en una hora a partir de los que se avisa; lo normal es 0.
export const UMBRAL_ERRORES = 10;
export const ETIQUETA_LLAMADAS = 'llamadas';
// Llamadas que no conectaron en 24 horas: se avisa desde 3, si son al menos la cuarta
// parte y si vienen de 2 consultas o más (una sola sala no basta para disparar el aviso).
export const MINIMO_NO_CONECTARON = 3;
export const PROPORCION_NO_CONECTARON = 0.25;

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const minuscula = (t) => t.charAt(0).toLowerCase() + t.slice(1);

/** Fecha y hora de Ecuador, como la lee una persona: «20 dic 2026, 3:15 a. m.». */
export function horaEcuador(fecha) {
  return new Intl.DateTimeFormat('es-EC', {
    timeZone: 'America/Guayaquil',
    day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit'
  }).format(fecha).replace(/\s/g, ' ');
}

/** «unos 25 minutos», «1 h 10 min». */
export function duracion(ms) {
  const minutos = Math.max(1, Math.round(ms / MINUTO));
  if (minutos < 60) return minutos === 1 ? 'alrededor de 1 minuto' : `unos ${minutos} minutos`;
  const horas = Math.floor(minutos / 60);
  const resto = minutos % 60;
  return resto ? `${horas} h ${resto} min` : `${horas} h`;
}

/** Una revisión: /salud dice «ok» y la página de inicio carga. */
export async function revisarUnaVez(base, { fetchFn = fetch, limiteMs = 10_000 } = {}) {
  const raiz = base.endsWith('/') ? base : `${base}/`;
  const pedir = async (ruta) => {
    try {
      const res = await fetchFn(new URL(ruta, raiz), {
        signal: AbortSignal.timeout(limiteMs),
        headers: { 'user-agent': 'teleconsulta-vigilancia', 'cache-control': 'no-cache' }
      });
      return { res };
    } catch (e) {
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
        return { motivo: `No respondió en ${limiteMs / 1000} s` };
      }
      return { motivo: `No se pudo conectar (${e?.cause?.code || e?.cause?.message || e?.message || 'error de red'})` };
    }
  };

  const desde = Date.now();
  const salud = await pedir('salud');
  if (salud.motivo) return { ok: false, motivo: `/salud: ${minuscula(salud.motivo)}` };
  const ms = Date.now() - desde;
  if (!salud.res.ok) return { ok: false, motivo: `/salud respondió ${salud.res.status}` };
  let datos;
  try { datos = await salud.res.json(); } catch { datos = null; }
  if (datos?.estado !== 'ok') return { ok: false, motivo: '/salud respondió, pero no dice «ok»' };

  const inicio = await pedir('');
  if (inicio.motivo) return { ok: false, motivo: `La página de inicio: ${minuscula(inicio.motivo)}` };
  if (!inicio.res.ok) return { ok: false, motivo: `La página de inicio respondió ${inicio.res.status}` };

  return { ok: true, ms, salud: datos };
}

/**
 * Hasta `intentos` revisiones separadas por `pausaMs`: un reinicio por una
 * publicación dura segundos y no debe despertar a nadie.
 */
export async function vigilar(base, { intentos = 3, pausaMs = 20_000, ...opciones } = {}) {
  let motivo;
  for (let i = 1; i <= intentos; i++) {
    const r = await revisarUnaVez(base, opciones);
    if (r.ok) return { caida: false, intentos: i, ms: r.ms, salud: r.salud };
    motivo = r.motivo;
    if (i < intentos) await esperar(pausaMs);
  }
  return { caida: true, intentos, pausaMs, motivo };
}

/** Días que le quedan al certificado HTTPS (negativo si ya venció), o null si no se pudo leer. */
export function diasCertificado(host, { limiteMs = 10_000, ahora = Date.now() } = {}) {
  return new Promise((resolve) => {
    // rejectUnauthorized: false solo para poder leer la fecha de un certificado vencido.
    const s = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false, timeout: limiteMs }, () => {
      const vence = Date.parse(s.getPeerCertificate()?.valid_to ?? '');
      s.end();
      resolve(Number.isFinite(vence) ? { dias: Math.floor((vence - ahora) / DIA), vence: new Date(vence) } : null);
    });
    s.on('timeout', () => { s.destroy(); resolve(null); });
    s.on('error', () => resolve(null));
  });
}

/** Lo mínimo de la API de issues de GitHub que hace falta. */
export function clienteGitHub({ repo, token, fetchFn = fetch }) {
  const api = async (metodo, ruta, cuerpo) => {
    const res = await fetchFn(`https://api.github.com/repos/${repo}${ruta}`, {
      method: metodo,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'content-type': 'application/json',
        'user-agent': 'teleconsulta-vigilancia'
      },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined
    });
    if (!res.ok) throw new Error(`GitHub ${metodo} ${ruta}: ${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  };
  return {
    abierto: async (etiqueta) => {
      const lista = await api('GET', `/issues?state=open&labels=${encodeURIComponent(etiqueta)}&per_page=10`);
      return lista.filter((i) => !i.pull_request).sort((a, b) => a.number - b.number)[0] ?? null;
    },
    crear: (titulo, cuerpo, etiqueta) => api('POST', '/issues', { title: titulo, body: cuerpo, labels: [etiqueta] }),
    comentar: (numero, cuerpo) => api('POST', `/issues/${numero}/comments`, { body: cuerpo }),
    cerrar: (numero) => api('PATCH', `/issues/${numero}`, { state: 'closed', state_reason: 'completed' })
  };
}

function textoCaida({ resultado, base, dueno, ahora, simulacro, enlace }) {
  const intentos = resultado.intentos > 1
    ? ` (${resultado.intentos} intentos, con ${Math.round(resultado.pausaMs / 1000)} s entre uno y otro)`
    : '';
  return [
    simulacro
      ? `@${dueno} esto es un **simulacro** lanzado a mano para comprobar que el aviso llega. La demo no se tocó; la próxima revisión de verdad cierra este issue.`
      : `@${dueno} la demo dejó de responder.`,
    '',
    `- **Desde:** ${horaEcuador(ahora)} (hora de Ecuador)`,
    `- **Qué falló:** ${resultado.motivo}${intentos}`,
    `- **Dirección:** ${base}`,
    '',
    '**Qué revisar**',
    '1. Abrir la demo en el navegador. Si carga, fue un corte de red breve y este issue se cierra solo en la próxima revisión.',
    '2. En el servidor: `pm2 status teleconsulta` y `pm2 logs teleconsulta --lines 50`.',
    '3. Si empezó justo después de publicar: `./revertir.sh teleconsulta` en `/opt/autoalojado` vuelve a la versión anterior.',
    '4. Si no entra por SSH, el problema es el VPS o su red: revisarlo en el panel del proveedor.',
    '',
    `Este issue se cierra solo cuando la demo vuelve a responder.${enlace ? ` [Revisión que lo detectó](${enlace})` : ''}`
  ].join('\n');
}

function textoLlamadas({ l, dueno, ahora, enlace }) {
  return [
    `@${dueno} en las últimas 24 horas **${l.noConectaron} de ${l.total} llamadas no lograron conectar** el video entre médico y paciente${l.consultasSinConectar ? `, en ${l.consultasSinConectar} consultas distintas` : ''}.`,
    '',
    `- **Desde:** ${horaEcuador(ahora)} (hora de Ecuador)`,
    `- **Las que sí conectaron:** ${l.conectaron}, ${l.porTurn} de ellas por el servidor TURN${l.segundosParaConectar === null ? '' : `, en ${l.segundosParaConectar} s (mediana)`}`,
    '',
    '**Qué revisar**',
    '1. El TURN, que es lo que salva las redes que no dejan la conexión directa: `/config` tiene que traer direcciones `turn:`, y en el servidor `systemctl status coturn`.',
    '2. Cuáles fueron: `pm2 logs teleconsulta --lines 1000 --nostream | grep "Llamada que no conectó"`. Cada línea dice cuánto tiempo se intentó y cuántas veces se reinició ICE.',
    '3. Si empezó justo después de publicar: `./revertir.sh teleconsulta` en `/opt/autoalojado` vuelve a la versión anterior.',
    '',
    `Este issue se cierra solo cuando bajan a menos de 2, o a menos del 15 % de las llamadas del día.${enlace ? ` [Revisión que lo detectó](${enlace})` : ''}`
  ].join('\n');
}

function textoErrores({ n, equipos, umbral, cierre, dueno, ahora, enlace }) {
  const deEquipos = equipos === 1 ? 'todos desde **un solo equipo**' : `desde **${equipos} equipos** distintos`;
  return [
    `@${dueno} en la última hora los navegadores reportaron **${n} errores de JavaScript**, ${deEquipos}. Lo normal es 0.`,
    '',
    `- **Desde:** ${horaEcuador(ahora)} (hora de Ecuador)`,
    `- **Se avisa a partir de:** ${umbral} errores en una hora`,
    '',
    '**Qué revisar**',
    '1. Cuáles son: en el servidor, `pm2 logs teleconsulta --lines 500 --nostream | grep "Error en el navegador"`. Cada línea trae la página, el mensaje, el archivo con la línea y el navegador.',
    '2. Si empezó justo después de publicar: `./revertir.sh teleconsulta` en `/opt/autoalojado` vuelve a la versión anterior.',
    '3. Si todos vienen de un solo equipo, puede ser una extensión de ese navegador o alguien mandando errores a propósito (el servidor acepta como mucho 10 por minuto de cada equipo).',
    '',
    `Este issue se cierra solo cuando bajan a menos de ${cierre} en una hora.${enlace ? ` [Revisión que lo detectó](${enlace})` : ''}`
  ].join('\n');
}

/**
 * Abre, comenta o cierra issues según el resultado. Devuelve lo que hizo,
 * para el resumen de la ejecución y las pruebas.
 */
export async function avisar({ resultado, certificado, gh, base, dueno, ahora = new Date(), simulacro = false, enlace = '', umbralErrores = UMBRAL_ERRORES }) {
  const hecho = [];

  const caida = await gh.abierto(ETIQUETA_CAIDA);
  if (resultado.caida && !caida) {
    const titulo = simulacro ? 'Simulacro: la demo no responde' : 'La demo no responde';
    const nuevo = await gh.crear(titulo, textoCaida({ resultado, base, dueno, ahora, simulacro, enlace }), ETIQUETA_CAIDA);
    hecho.push(`abrió el issue #${nuevo.number}: ${titulo}`);
  } else if (resultado.caida) {
    hecho.push(`la caída sigue; el issue #${caida.number} ya está abierto`);
  } else if (caida) {
    const desde = new Date(caida.created_at);
    await gh.comentar(caida.number,
      `La demo volvió a responder: ${horaEcuador(ahora)} (hora de Ecuador). ` +
      `Estuvo caída ${duracion(ahora - desde)}, contando desde la revisión que abrió este issue.`);
    await gh.cerrar(caida.number);
    hecho.push(`cerró el issue #${caida.number}: la demo volvió`);
  }

  if (certificado) {
    const aviso = await gh.abierto(ETIQUETA_CERTIFICADO);
    const { dias, vence } = certificado;
    if (dias < DIAS_AVISO_CERTIFICADO && !aviso) {
      const titulo = dias < 0 ? 'El certificado HTTPS de la demo venció' : `El certificado HTTPS vence en ${dias} días`;
      const nuevo = await gh.crear(titulo, [
        `@${dueno} ${dias < 0 ? 'el certificado HTTPS de la demo ya venció' : `al certificado HTTPS de la demo le quedan ${dias} días`} (${horaEcuador(vence)}).`,
        '',
        'Let\'s Encrypt lo renueva solo unos 30 días antes; si llegó este aviso, la renovación automática falló.',
        'En el servidor: `sudo certbot renew --dry-run` muestra por qué, y `sudo certbot renew` lo renueva.',
        '',
        'Este issue se cierra solo cuando el certificado nuevo está puesto.'
      ].join('\n'), ETIQUETA_CERTIFICADO);
      hecho.push(`abrió el issue #${nuevo.number}: ${titulo}`);
    } else if (dias >= DIAS_AVISO_CERTIFICADO && aviso) {
      await gh.comentar(aviso.number, `Certificado renovado: ahora vence el ${horaEcuador(vence)}.`);
      await gh.cerrar(aviso.number);
      hecho.push(`cerró el issue #${aviso.number}: certificado renovado`);
    }
  }

  // Errores de los navegadores: solo con la demo en línea y un /salud que los cuente.
  const salud = resultado.caida ? null : resultado.salud;
  if (Number.isFinite(salud?.erroresUltimaHora)) {
    const aviso = await gh.abierto(ETIQUETA_ERRORES);
    const n = salud.erroresUltimaHora;
    const equipos = salud.equiposConErroresUltimaHora ?? 0;
    // Se cierra recién al bajar a menos de la mitad, para no abrir y cerrar en el borde.
    const cierre = Math.ceil(umbralErrores / 2);
    if (n >= umbralErrores && !aviso) {
      const titulo = 'Subieron los errores en los navegadores';
      const nuevo = await gh.crear(titulo, textoErrores({ n, equipos, umbral: umbralErrores, cierre, dueno, ahora, enlace }), ETIQUETA_ERRORES);
      hecho.push(`abrió el issue #${nuevo.number}: ${titulo} (${n} en la última hora)`);
    } else if (aviso && n < cierre) {
      const reinicio = salud.segundosActivo < 3600
        ? ` El servidor arrancó hace ${duracion(salud.segundosActivo * 1000).replace(/^unos |^alrededor de /, '')}, así que la cuenta empezó de nuevo con ese arranque.`
        : '';
      await gh.comentar(aviso.number,
        `Los errores bajaron: ${n} en la última hora (${horaEcuador(ahora)}, hora de Ecuador).${reinicio}`);
      await gh.cerrar(aviso.number);
      hecho.push(`cerró el issue #${aviso.number}: bajaron los errores`);
    } else if (aviso) {
      hecho.push(`siguen los errores (${n} en la última hora); el issue #${aviso.number} ya está abierto`);
    }
  }

  // Llamadas que no conectaron, con lo que contó /salud de las últimas 24 horas.
  const l = salud?.llamadas24h;
  if (Number.isFinite(l?.total) && Number.isFinite(l?.noConectaron)) {
    const aviso = await gh.abierto(ETIQUETA_LLAMADAS);
    const proporcion = l.total ? l.noConectaron / l.total : 0;
    const consultas = l.consultasSinConectar ?? l.noConectaron;
    const abrir = l.noConectaron >= MINIMO_NO_CONECTARON && proporcion >= PROPORCION_NO_CONECTARON && consultas >= 2;
    const cerrar = l.noConectaron < 2 || proporcion < 0.15;
    if (abrir && !aviso) {
      const titulo = 'Llamadas que no logran conectar';
      const nuevo = await gh.crear(titulo, textoLlamadas({ l, dueno, ahora, enlace }), ETIQUETA_LLAMADAS);
      hecho.push(`abrió el issue #${nuevo.number}: ${titulo} (${l.noConectaron} de ${l.total})`);
    } else if (aviso && cerrar) {
      await gh.comentar(aviso.number,
        `Las llamadas vuelven a conectar: ${l.noConectaron} de ${l.total} no conectaron en las últimas 24 horas (${horaEcuador(ahora)}, hora de Ecuador).`);
      await gh.cerrar(aviso.number);
      hecho.push(`cerró el issue #${aviso.number}: las llamadas vuelven a conectar`);
    } else if (aviso) {
      hecho.push(`siguen fallando llamadas (${l.noConectaron} de ${l.total}); el issue #${aviso.number} ya está abierto`);
    }
  }

  return hecho;
}

async function principal() {
  const base = process.env.URL_VIGILADA;
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!base || !repo || !token) throw new Error('Faltan URL_VIGILADA, GITHUB_REPOSITORY o GITHUB_TOKEN');
  const simulacro = process.env.SIMULACRO === 'true';
  const dueno = process.env.GITHUB_REPOSITORY_OWNER || repo.split('/')[0];
  const enlace = process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : '';

  const resultado = simulacro
    ? { caida: true, intentos: 1, motivo: 'Simulacro: no se revisó la demo' }
    : await vigilar(base);
  const certificado = simulacro ? null : await diasCertificado(new URL(base).hostname);
  const umbral = Number.parseInt(process.env.UMBRAL_ERRORES, 10);
  const umbralErrores = umbral > 0 ? umbral : UMBRAL_ERRORES;
  const hecho = await avisar({ resultado, certificado, gh: clienteGitHub({ repo, token }), base, dueno, simulacro, enlace, umbralErrores });

  const lineas = [
    resultado.caida ? `Caída: ${resultado.motivo}` : `En línea: /salud respondió en ${resultado.ms} ms (intento ${resultado.intentos})`,
    certificado ? `Certificado: vence en ${certificado.dias} días` : 'Certificado: no se revisó',
    Number.isFinite(resultado.salud?.erroresUltimaHora)
      ? `Errores en los navegadores: ${resultado.salud.erroresUltimaHora} en la última hora (se avisa desde ${umbralErrores})`
      : 'Errores en los navegadores: no se revisaron',
    resultado.salud?.llamadas24h
      ? `Llamadas en 24 h: ${resultado.salud.llamadas24h.total} (no conectaron ${resultado.salud.llamadas24h.noConectaron}, por TURN ${resultado.salud.llamadas24h.porTurn}, con cortes ${resultado.salud.llamadas24h.conCortes})`
      : 'Llamadas: no se revisaron',
    ...hecho
  ];
  console.log(lineas.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lineas.map((l) => `- ${l}`).join('\n') + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal().catch((e) => {
    // Si avisar falla, la ejecución queda en rojo y GitHub manda su propio correo.
    console.error(e);
    process.exit(1);
  });
}
