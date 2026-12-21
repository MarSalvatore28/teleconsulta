import './errores.js';
import './app.js';
import { $, formatoDuracion, formatoFecha, formatoHora, iniciales, copiar, enlaceWhatsApp, avisar } from './util.js';
import { Senal } from './senal.js';
import { pedirMedios, medirNivel } from './medios.js';
import { Llamada } from './llamada.js';
import * as Notas from './notas.js';
import { prepararDocumentos, pintarLista, pintarBitacora, imprimir } from './panel-documentos.js';
import { prepararDispositivos } from './dispositivos.js';
import * as Historial from './historial.js';
import { MetricasLlamada, enviarMetricas, CADA_PARCIAL_MS } from './metricas.js';

const salaId = location.pathname.split('/').filter(Boolean).pop() ?? '';
const tokenMedico = new URLSearchParams(location.hash.slice(1)).get('medico');
const esMedico = Boolean(tokenMedico);
const rol = esMedico ? 'medico' : 'paciente';
document.body.dataset.rol = rol;

// Versión del texto de /privacidad que acepta el paciente. Tiene que ser la
// misma que VERSION_CONSENTIMIENTO en src/mensajes.js (lo revisa una prueba).
const VERSION_CONSENTIMIENTO = '2026-12';

const almacen = {
  consentimiento: `teleconsulta.consentimiento.${salaId}`,
  clave: `teleconsulta.clave.${salaId}`,
  nombre: `teleconsulta.nombre.${salaId}`,
  inicio: `teleconsulta.inicio.${salaId}.${rol}`
};

const estado = {
  iceServers: [],
  stream: null,
  pistaPantalla: null,
  microfono: true,
  camara: true,
  llamada: null,
  // Resumen técnico de la llamada en curso; solo en el lado del médico.
  metricas: null,
  // Permiso firmado que da el servidor al entrar, para que acepte esos resúmenes.
  permisoMetricas: null,
  nombreMedico: '',
  nombrePaciente: '',
  nombreOtro: '',
  pidioEntrar: false,
  pacienteEnLlamada: false,
  espera: [],
  inicio: Number(sessionStorage.getItem(almacen.inicio)) || null,
  terminado: false,
  detenerMedidor: () => {},
  temporizadorCronometro: null,
  temporizadorEspera: null,
  abrioSala: false,
  sesionPaciente: '',
  guardoDocumentos: false,
  conexionAnterior: 'new',
  conectoAlgunaVez: false
};

// Textos que cambian con el rol: «usted» al médico, «tú» al paciente.
for (const e of document.querySelectorAll('[data-medico][data-paciente]')) e.textContent = esMedico ? e.dataset.medico : e.dataset.paciente;
if (esMedico) {
  $('#local').setAttribute('aria-label', 'Su video. Use las flechas para moverlo.');
  $('label[for="chat-texto"]').textContent = 'Escriba un mensaje';
  $('#chat-texto').placeholder = 'Escriba un mensaje';
}

// Hay consulta en vivo cuando la videollamada está conectada y el canal de datos abierto.
const enVivo = () => Boolean(estado.llamada?.canalAbierto) && document.body.dataset.conexion === 'connected';

const docs = prepararDocumentos({
  esMedico,
  salaId,
  enviar: (m) => Boolean(estado.llamada?.enviarDatos(m)),
  enVivo,
  nombres: () => ({
    medico: estado.nombreMedico,
    paciente: estado.nombreOtro || estado.nombrePaciente,
    sesion: estado.sesionPaciente
  }),
  panelAbierto: () => !$('#panel-documentos').hidden
});
const registrar = docs.registrar;

const senal = new Senal({
  alAbrir: () => {
    $('#banda-red').hidden = true;
    if (esMedico) {
      senal.enviar({ tipo: 'entrar_medico', sala: salaId, token: tokenMedico });
    } else if (estado.pidioEntrar) {
      entrarComoPaciente();
    } else if (!estado.terminado) {
      // También al reconectar: si el primer intento falló, la previa aún no sabe con quién es la consulta.
      senal.enviar({ tipo: 'consultar', sala: salaId });
    }
  },
  alCaer: () => {
    if (!estado.terminado) $('#banda-red').hidden = false;
  }
});

// ---------------------------------------------------------------- vistas

function mostrarVista(nombre) {
  for (const vista of document.querySelectorAll('.vista')) vista.hidden = vista.id !== `vista-${nombre}`;
  document.body.dataset.vista = nombre;
  if (nombre !== 'espera') detenerRelojEspera();
}

// Cuánto lleva el paciente en la sala de espera.
function iniciarRelojEspera() {
  if (estado.temporizadorEspera) return;
  const desde = Date.now();
  $('#espera-desde').textContent = `desde las ${formatoHora(new Date(desde))}`;
  const pintar = () => {
    $('#espera-tiempo').textContent = formatoDuracion(Date.now() - desde);
  };
  pintar();
  estado.temporizadorEspera = setInterval(pintar, 1000);
}

// Al cambiar de vista, el foco no se queda en un botón que ya no se ve.
function enfocarSiSePerdio(elemento) {
  const actual = document.activeElement;
  if (!actual || actual === document.body || !actual.isConnected || actual.closest('[hidden]')) elemento.focus();
}

function detenerRelojEspera() {
  clearInterval(estado.temporizadorEspera);
  estado.temporizadorEspera = null;
}

// tipo elige el pictograma de la placa: hecho, salida, reloj o alerta.
// datos es una lista de [etiqueta, valor] para la ficha de la consulta.
function mostrarMensaje(titulo, texto, { tipo = 'alerta', volver = false, textoVolver = 'Volver a entrar', datos = [], descargar = false, inicio = false, nota = '' } = {}) {
  $('#vista-mensaje').dataset.tipo = tipo;
  $('#mensaje-icono').setAttribute('href', `#i-${tipo}`);
  $('#titulo-mensaje').textContent = titulo;
  $('#texto-mensaje').textContent = texto;
  $('#volver-entrar').hidden = !volver;
  $('#volver-entrar').textContent = textoVolver;
  $('#mensaje-descargar').hidden = !descargar;
  $('#mensaje-inicio').hidden = !inicio;
  $('#mensaje-inicio').classList.toggle('boton-principal', inicio && !volver && !descargar);
  $('#mensaje-nota').hidden = !nota;
  $('#mensaje-nota').textContent = nota;

  const lista = $('#mensaje-datos');
  lista.replaceChildren();
  for (const [etiqueta, valor] of datos) {
    const fila = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = etiqueta;
    const dd = document.createElement('dd');
    dd.textContent = valor;
    fila.append(dt, dd);
    lista.append(fila);
  }
  lista.hidden = datos.length === 0;

  const conDocumentos = !esMedico && docs.documentos.length > 0;
  $('#mensaje-documentos').hidden = !conDocumentos;
  if (conDocumentos) {
    pintarLista($('#docs-lista-final'), docs.documentos, { alElegir: (d) => imprimirYMarcar(d), accion: 'Imprimir o PDF' });
  }

  mostrarVista('mensaje');
  $('#titulo-mensaje').focus();
}

function imprimirYMarcar(...documentos) {
  imprimir(...documentos);
  estado.guardoDocumentos = true;
}

// Al terminar, los documentos del paciente solo viven en esta pestaña: si la
// cierra sin guardarlos, el navegador le pregunta antes.
window.addEventListener('beforeunload', (e) => {
  if (esMedico || estado.guardoDocumentos || document.body.dataset.vista !== 'mensaje' || !docs.documentos.length) return;
  e.preventDefault();
  e.returnValue = '';
});

// Si se cierra o recarga la página con la llamada abierta, el resumen sale igual.
// El navegador puede perder ese último envío; por eso además va uno parcial cada 30 s.
window.addEventListener('pagehide', () => enviarResumenLlamada());
setInterval(() => {
  const parcial = estado.metricas?.parcial();
  if (parcial && estado.permisoMetricas) enviarMetricas({ ...parcial, permiso: estado.permisoMetricas });
}, CADA_PARCIAL_MS);

function enviarResumenLlamada() {
  const resumen = estado.metricas?.tomarParaEnviar();
  if (resumen && estado.permisoMetricas) enviarMetricas({ ...resumen, permiso: estado.permisoMetricas });
}

function terminarTodo() {
  estado.terminado = true;
  if (esMedico) Historial.registrarConsulta(salaId, { terminada: Date.now(), duracionMs: estado.duracionFinal ?? duracionActual() });
  cerrarLlamada();
  detenerPantalla();
  estado.detenerMedidor();
  estado.stream?.getTracks().forEach((p) => p.stop());
  clearInterval(estado.temporizadorCronometro);
  senal.cerrar();
}

// ---------------------------------------------------------------- medios

async function prepararMedios(alerta) {
  alerta.hidden = true;
  try {
    const { stream, aviso } = await pedirMedios();
    estado.stream?.getTracks().forEach((p) => p.stop());
    estado.stream = stream;
    if (aviso) mostrarAlerta(alerta, aviso);
  } catch (error) {
    mostrarAlerta(alerta, error.message);
  }
  aplicarEstadoMedios();
  mostrarVideoLocal();
  dispositivos.alListos();
}

// Cambio de cámara o micrófono desde el diálogo de dispositivos. Se arma un
// MediaStream nuevo para que los <video> lo vuelvan a tomar.
async function reemplazarPista(tipo, pista) {
  const otras = (estado.stream?.getTracks() ?? []).filter((p) => p.kind !== tipo);
  estado.stream = new MediaStream(pista ? [...otras, pista] : otras);
  aplicarEstadoMedios();
  mostrarVideoLocal();
  if (estado.llamada) {
    if (tipo === 'audio') await estado.llamada.cambiarAudio(pista);
    else if (!estado.pistaPantalla) await estado.llamada.cambiarVideo(pista);
  }
  if (tipo === 'audio' && !esMedico && document.body.dataset.vista === 'previa') {
    estado.detenerMedidor();
    estado.detenerMedidor = medirNivel(estado.stream, $('#medidor-nivel'));
  }
}

const dispositivos = prepararDispositivos({
  stream: () => estado.stream,
  reemplazar: reemplazarPista,
  salidas: () => [$('#video-remoto')]
});
dispositivos.aplicarParlanteGuardado();
for (const id of ['#previa-dispositivos', '#espera-dispositivos', '#local-dispositivos']) {
  $(id).addEventListener('click', () => dispositivos.abrir());
}
// El botón vive dentro del video propio, que se arrastra: tocarlo no lo mueve.
$('#local-dispositivos').addEventListener('pointerdown', (e) => e.stopPropagation());

function mostrarAlerta(alerta, texto) {
  alerta.querySelector('p').textContent = texto;
  alerta.hidden = false;
}

const pistaAudio = () => estado.stream?.getAudioTracks()[0] ?? null;
const pistaCamara = () => estado.stream?.getVideoTracks()[0] ?? null;
const pistaVideoActual = () => estado.pistaPantalla ?? pistaCamara();

function mostrarVideoLocal() {
  const fuente = estado.pistaPantalla ? new MediaStream([estado.pistaPantalla]) : estado.stream;
  for (const id of ['#video-previa', '#video-espera', '#video-local']) {
    const video = $(id);
    if (video.srcObject !== fuente) video.srcObject = fuente;
  }
  $('#local').classList.toggle('compartiendo', Boolean(estado.pistaPantalla));
}

// estado.microfono y estado.camara guardan lo que eligió la persona; si no
// hay dispositivo, el botón queda deshabilitado y se cuenta como apagado.
function aplicarEstadoMedios() {
  const audio = pistaAudio();
  const camara = pistaCamara();
  const micActivo = Boolean(audio) && estado.microfono;
  const camActiva = Boolean(camara) && estado.camara;
  if (audio) audio.enabled = micActivo;
  if (camara) camara.enabled = camActiva;

  for (const id of ['#previa-microfono', '#control-microfono']) {
    const boton = $(id);
    boton.disabled = !audio;
    boton.setAttribute('aria-pressed', String(micActivo));
    boton.setAttribute('aria-label', !audio ? 'Sin micrófono' : micActivo ? 'Silenciar micrófono' : 'Activar micrófono');
    boton.querySelector('use').setAttribute('href', micActivo ? '#i-mic' : '#i-mic-no');
    boton.classList.toggle('apagado', !micActivo);
  }
  for (const id of ['#previa-camara', '#control-camara']) {
    const boton = $(id);
    boton.disabled = !camara;
    boton.setAttribute('aria-pressed', String(camActiva));
    boton.setAttribute('aria-label', !camara ? 'Sin cámara' : camActiva ? 'Apagar cámara' : 'Encender cámara');
    boton.querySelector('use').setAttribute('href', camActiva ? '#i-cam' : '#i-cam-no');
    boton.classList.toggle('apagado', !camActiva);
  }

  const sinVideo = !estado.pistaPantalla && !camActiva;
  $('#previa-sin-video').hidden = !sinVideo;
  $('#previa-sin-video span').textContent = camara ? 'Cámara apagada' : 'Sin acceso a la cámara';
  $('#local-apagado').hidden = !sinVideo;
  $('#local-apagado-texto').textContent = camara ? 'Cámara apagada' : 'Sin acceso a la cámara';
  $('#espera-sin-video').hidden = !sinVideo;
  $('#espera-sin-video-texto').textContent = camara ? 'Tu cámara está apagada' : 'No hay acceso a tu cámara';
  $('#espera-sin-video-ayuda').textContent = camara
    ? 'El médico no te verá. Puedes encenderla cuando empiece la llamada.'
    : 'Entrarás solo con audio. El médico podrá escucharte.';
  $('#medidor-ayuda').textContent = !audio
    ? 'No hay micrófono disponible.'
    : micActivo
      ? 'Habla un poco: la barra debe moverse.'
      : 'Tu micrófono está silenciado.';

  estado.llamada?.enviarDatos({ tipo: 'estado', microfono: micActivo, camara: camActiva || Boolean(estado.pistaPantalla) });
}

function alternarMicrofono() {
  estado.microfono = !estado.microfono;
  aplicarEstadoMedios();
}

function alternarCamara() {
  estado.camara = !estado.camara;
  aplicarEstadoMedios();
}

async function alternarPantalla() {
  if (estado.pistaPantalla) {
    detenerPantalla();
    return;
  }
  try {
    const captura = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const pista = captura.getVideoTracks()[0];
    pista.contentHint = 'detail';
    pista.addEventListener('ended', detenerPantalla);
    estado.pistaPantalla = pista;
    await estado.llamada?.cambiarVideo(pista);
    $('#control-pantalla').setAttribute('aria-pressed', 'true');
    $('#control-pantalla').setAttribute('aria-label', 'Dejar de compartir pantalla');
    $('#control-pantalla').classList.add('activo');
    registrar('Empezó a compartir pantalla');
    mostrarVideoLocal();
    aplicarEstadoMedios();
  } catch (error) {
    if (error.name !== 'NotAllowedError') avisar('No se pudo compartir la pantalla.');
  }
}

function detenerPantalla() {
  const pista = estado.pistaPantalla;
  if (!pista) return;
  estado.pistaPantalla = null;
  pista.stop();
  estado.llamada?.cambiarVideo(pistaCamara());
  $('#control-pantalla').setAttribute('aria-pressed', 'false');
  $('#control-pantalla').setAttribute('aria-label', 'Compartir pantalla');
  $('#control-pantalla').classList.remove('activo');
  if (!estado.terminado) registrar('Dejó de compartir pantalla');
  mostrarVideoLocal();
  aplicarEstadoMedios();
}

// ---------------------------------------------------------------- llamada

function iniciarLlamada(educado, nombreOtro) {
  cerrarLlamada();
  estado.nombreOtro = nombreOtro;
  $('#nombre-remoto').textContent = nombreOtro;
  $('#avatar-remoto').textContent = iniciales(nombreOtro).toUpperCase();
  ponerTitulo(nombreOtro);
  if (esMedico) $('#ficha-paciente').textContent = nombreOtro;
  ponerEstadoLlamada('Conectando…');
  if (!esMedico) mostrarAvisoEscenario(`Conectando con ${nombreOtro}…`);

  estado.metricas = esMedico ? new MetricasLlamada() : null;
  const llamada = new Llamada({
    iceServers: estado.iceServers,
    educado,
    pistaAudio: pistaAudio(),
    pistaVideo: pistaVideoActual(),
    enviarSenal: (m) => senal.enviar(m),
    eventos: {
      alPista: (stream) => {
        const video = $('#video-remoto');
        if (video.srcObject !== stream) {
          video.srcObject = stream;
          reproducirRemoto(video);
        }
      },
      alEstado: (e) => {
        estado.metricas?.estado(e);
        alCambiarConexion(e);
      },
      alCalidad: (c) => {
        estado.metricas?.calidad(c);
        mostrarCalidad(c);
      },
      alReiniciar: () => {
        estado.metricas?.reinicioIce();
        ponerEstadoLlamada('Reconectando la llamada…');
      },
      alAbrirCanal: () => {
        $('#chat-texto').disabled = false;
        $('#chat-enviar').disabled = false;
        aplicarEstadoMedios();
        docs.reenviar();
        docs.actualizarVivo();
      },
      alCerrarCanal: () => {
        $('#chat-texto').disabled = true;
        $('#chat-enviar').disabled = true;
        docs.actualizarVivo();
      },
      alDatos: (d) => alRecibirDatos(d)
    }
  });
  estado.llamada = llamada;
  document.body.dataset.conexion = 'new';
  estado.conexionAnterior = 'new';
  estado.conectoAlgunaVez = false;
  docs.actualizarVivo();
}

function cerrarLlamada() {
  enviarResumenLlamada();
  estado.metricas = null;
  estado.llamada?.cerrar();
  estado.llamada = null;
  $('#video-remoto').srcObject = null;
  $('#etiqueta-remota').hidden = true;
  $('#remoto-sin-video').hidden = true;
  $('#chat-texto').disabled = true;
  $('#chat-enviar').disabled = true;
  document.body.dataset.conexion = 'cerrada';
  mostrarCalidad({ nivel: 'ninguna' });
  docs.actualizarVivo();
}

async function reproducirRemoto(video) {
  try {
    await video.play();
  } catch {
    // Sin un toque previo del usuario el navegador puede bloquear el sonido.
    video.muted = true;
    video.play().catch(() => {});
    avisar('Toca la pantalla para activar el sonido.');
    document.addEventListener(
      'pointerdown',
      () => {
        video.muted = false;
      },
      { once: true }
    );
  }
}

function alCambiarConexion(conexion) {
  document.body.dataset.conexion = conexion;
  anotarConexion(conexion);
  docs.actualizarVivo();
  if (conexion === 'connected') {
    ponerEstadoLlamada('En llamada');
    ocultarAvisoEscenario();
    $('#etiqueta-remota').hidden = false;
    iniciarCronometro();
  } else if (conexion === 'disconnected') {
    ponerEstadoLlamada('La conexión está inestable. Intentando recuperarla…');
  } else if (conexion === 'failed') {
    ponerEstadoLlamada('Se cortó la llamada. Reconectando…');
  } else if (conexion === 'connecting') {
    ponerEstadoLlamada('Conectando…');
  }
}

// Para la bitácora: solo los cambios que importan, sin repetir.
function anotarConexion(conexion) {
  const antes = estado.conexionAnterior;
  estado.conexionAnterior = conexion;
  if (conexion === antes) return;
  if (conexion === 'connected') {
    registrar(estado.conectoAlgunaVez ? 'Se recuperó la conexión' : `Empezó la videollamada con ${estado.nombreOtro}`);
    estado.conectoAlgunaVez = true;
  } else if (conexion === 'disconnected' && antes === 'connected') {
    registrar('La conexión se puso inestable');
  } else if (conexion === 'failed') {
    registrar('Se cortó la llamada');
  }
}

// En el celular se oculta «Consulta con» y queda solo el nombre.
function ponerTitulo(nombre) {
  const titulo = $('#titulo-llamada');
  if (!nombre) {
    titulo.textContent = 'Consulta';
    titulo.removeAttribute('title');
    return;
  }
  const prefijo = document.createElement('span');
  prefijo.className = 'barra-prefijo';
  prefijo.textContent = 'Consulta con ';
  titulo.replaceChildren(prefijo, nombre);
  titulo.title = `Consulta con ${nombre}`;
}

function ponerEstadoLlamada(texto) {
  $('#estado-llamada').textContent = texto;
}

function mostrarAvisoEscenario(texto) {
  $('#aviso-escenario-texto').textContent = texto;
  $('#aviso-escenario').hidden = false;
}

function ocultarAvisoEscenario() {
  $('#aviso-escenario').hidden = true;
}

const TEXTO_CALIDAD = { buena: 'Buena', regular: 'Regular', debil: 'Débil', ninguna: 'Sin datos' };

function mostrarCalidad({ nivel, rtt = null, perdida = 0 }) {
  const caja = $('#calidad');
  caja.dataset.nivel = nivel;
  $('#calidad-texto').textContent = TEXTO_CALIDAD[nivel];
  caja.title =
    nivel === 'ninguna'
      ? 'Calidad de la conexión: sin datos todavía'
      : `Calidad de la conexión: ${TEXTO_CALIDAD[nivel].toLowerCase()}. Latencia ${rtt ?? '—'} ms, pérdida de paquetes ${perdida} %.`;
  caja.setAttribute('aria-label', caja.title);
}

function iniciarCronometro() {
  if (!estado.inicio) {
    estado.inicio = Date.now();
    sessionStorage.setItem(almacen.inicio, String(estado.inicio));
  }
  if (estado.temporizadorCronometro) return;
  const cronometro = $('#cronometro');
  cronometro.classList.add('activo');
  const pintar = () => {
    cronometro.textContent = formatoDuracion(Date.now() - estado.inicio);
  };
  pintar();
  estado.temporizadorCronometro = setInterval(pintar, 1000);
}

function duracionActual() {
  return estado.inicio ? Date.now() - estado.inicio : 0;
}

// ---------------------------------------------------------------- chat y datos

function alRecibirDatos(datos) {
  if (datos.tipo === 'chat' && typeof datos.texto === 'string') {
    agregarMensajeChat(datos.texto.slice(0, 1000), false);
    if ($('#panel-chat').hidden) {
      const insignia = $('#chat-insignia');
      insignia.textContent = String(Number(insignia.textContent) + 1);
      insignia.hidden = false;
      avisar(`${estado.nombreOtro}: ${datos.texto.slice(0, 80)}`);
    }
  } else if (datos.tipo === 'documento') {
    docs.recibir(datos);
  } else if (datos.tipo === 'documentos_reenviados') {
    docs.avisarReenvio(datos);
  } else if (datos.tipo === 'estado') {
    $('#remoto-silenciado').hidden = datos.microfono !== false;
    const sinVideo = datos.camara === false;
    $('#remoto-sin-video').hidden = !sinVideo;
    $('#remoto-sin-video-texto').textContent = `${estado.nombreOtro} apagó la cámara`;
  }
}

function agregarMensajeChat(texto, propio) {
  const li = document.createElement('li');
  li.className = propio ? 'mensaje-chat propio' : 'mensaje-chat';
  const quien = document.createElement('span');
  quien.className = 'mensaje-autor';
  quien.textContent = `${propio ? 'Tú' : estado.nombreOtro} · ${formatoHora()}`;
  const cuerpo = document.createElement('p');
  cuerpo.textContent = texto;
  li.append(quien, cuerpo);
  $('#chat-mensajes').append(li);
  $('#chat-vacio').hidden = true;
  li.scrollIntoView({ block: 'end' });
}

$('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const campo = $('#chat-texto');
  const texto = campo.value.trim();
  if (!texto) return;
  if (estado.llamada?.enviarDatos({ tipo: 'chat', texto })) {
    agregarMensajeChat(texto, true);
    campo.value = '';
  } else {
    avisar('El chat no está conectado todavía.');
  }
});

// ---------------------------------------------------------------- paneles

const PANELES = ['chat', 'notas', 'documentos'];

function abrirPanel(nombre) {
  for (const otro of PANELES) {
    const abierto = otro === nombre && $(`#panel-${otro}`).hidden;
    $(`#panel-${otro}`).hidden = !abierto;
    $(`#control-${otro}`).setAttribute('aria-expanded', String(abierto));
    $(`#control-${otro}`).classList.toggle('activo', abierto);
  }
  document.body.classList.toggle('con-panel', PANELES.some((p) => !$(`#panel-${p}`).hidden));
  if (nombre === 'chat' && !$('#panel-chat').hidden) {
    $('#chat-insignia').hidden = true;
    $('#chat-insignia').textContent = '0';
    if (!$('#chat-texto').disabled) $('#chat-texto').focus();
  }
  if (nombre === 'notas' && !$('#panel-notas').hidden) $('#nota-motivo').focus();
  if (nombre === 'documentos') {
    docs.cerrarDetalle();
    if (!$('#panel-documentos').hidden) {
      docs.limpiarInsignia();
      $('#titulo-documentos').focus();
    }
  }
}

function cerrarPaneles() {
  for (const nombre of PANELES) {
    if (!$(`#panel-${nombre}`).hidden) {
      abrirPanel(nombre);
      $(`#control-${nombre}`).focus();
    }
  }
}

for (const boton of document.querySelectorAll('[data-cerrar-panel]')) boton.addEventListener('click', cerrarPaneles);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('con-panel')) cerrarPaneles();
});

// ---------------------------------------------------------------- notas (solo médico)

const camposNotas = {
  motivo: $('#nota-motivo'),
  observaciones: $('#nota-observaciones'),
  indicaciones: $('#nota-indicaciones')
};

function prepararNotas() {
  $('#ficha-fecha').textContent = formatoFecha();
  const guardadas = Notas.leerNotas(salaId);
  for (const [id, campo] of Object.entries(camposNotas)) campo.value = guardadas[id] ?? '';
  if (guardadas.actualizado) $('#notas-guardado').textContent = `Guardado a las ${formatoHora(new Date(guardadas.actualizado))}`;

  let temporizador;
  for (const campo of Object.values(camposNotas)) {
    campo.addEventListener('input', () => {
      clearTimeout(temporizador);
      $('#notas-guardado').textContent = 'Guardando…';
      temporizador = setTimeout(() => {
        const ok = Notas.guardarNotas(salaId, notasActuales());
        $('#notas-guardado').textContent = ok
          ? `Guardado a las ${formatoHora()}`
          : 'No se pudo guardar: el navegador no permite almacenamiento local.';
      }, 400);
    });
  }
}

function notasActuales() {
  return Object.fromEntries(Object.entries(camposNotas).map(([id, campo]) => [id, campo.value]));
}

function descargarNotas() {
  const nombrePaciente = estado.nombreOtro || estado.nombrePaciente;
  const texto = Notas.notasEnTexto({
    notas: notasActuales(),
    nombreMedico: estado.nombreMedico,
    nombrePaciente,
    duracionMs: estado.duracionFinal ?? duracionActual(),
    documentos: docs.documentos,
    bitacora: docs.bitacora
  });
  Notas.descargarTexto(Notas.nombreArchivo(nombrePaciente), texto);
}

function mostrarResumen() {
  const notas = notasActuales();
  Notas.guardarNotas(salaId, notas);
  $('#resumen-paciente').textContent = estado.nombreOtro || estado.nombrePaciente || 'No llegó a entrar';
  $('#resumen-duracion').textContent = estado.inicio ? formatoDuracion(estado.duracionFinal) : 'La llamada no llegó a conectarse';
  $('#resumen-fecha').textContent = formatoFecha();

  const lista = $('#resumen-notas');
  lista.replaceChildren();
  for (const { id, titulo } of Notas.CAMPOS) {
    const dt = document.createElement('dt');
    dt.textContent = titulo;
    const dd = document.createElement('dd');
    dd.textContent = notas[id]?.trim() || 'Sin anotar';
    dd.classList.toggle('vacio', !notas[id]?.trim());
    lista.append(dt, dd);
  }
  pintarResumenDocumentos();
  mostrarVista('resumen');
  $('#titulo-resumen').focus();
}

function pintarResumenDocumentos() {
  const lista = $('#resumen-documentos');
  pintarLista(lista, docs.documentos, { alElegir: imprimir, accion: 'Imprimir o PDF' });
  if (!docs.documentos.length) lista.replaceChildren(Object.assign(document.createElement('li'), { className: 'vacio', textContent: 'Ninguno' }));
  pintarBitacora($('#resumen-bitacora'), docs.bitacora);
  $('#imprimir-todos-resumen').hidden = docs.documentos.length < 2;
}

// ---------------------------------------------------------------- sala de espera (médico)

function pintarEspera() {
  const lista = $('#lista-espera');
  lista.replaceChildren();
  for (const persona of estado.espera) {
    const li = document.createElement('li');
    const datos = document.createElement('div');
    const nombre = document.createElement('strong');
    nombre.textContent = persona.nombre;
    const desde = document.createElement('span');
    desde.textContent = `en espera desde las ${formatoHora(new Date(persona.desde))}`;
    datos.append(nombre, desde);

    const admitir = document.createElement('button');
    admitir.type = 'button';
    admitir.className = 'boton boton-principal boton-chico';
    admitir.textContent = 'Admitir';
    admitir.setAttribute('aria-label', `Admitir a ${persona.nombre}`);
    admitir.disabled = estado.pacienteEnLlamada;
    if (estado.pacienteEnLlamada) admitir.title = 'Ya hay un paciente en la consulta';
    admitir.addEventListener('click', () => {
      if (senal.enviar({ tipo: 'admitir', id: persona.id })) registrar(`Admitió a ${persona.nombre}`);
    });

    const rechazar = document.createElement('button');
    rechazar.type = 'button';
    rechazar.className = 'boton boton-texto boton-chico';
    rechazar.textContent = 'Rechazar';
    rechazar.setAttribute('aria-label', `Rechazar a ${persona.nombre}`);
    rechazar.addEventListener('click', () => {
      if (senal.enviar({ tipo: 'rechazar', id: persona.id })) registrar(`Rechazó a ${persona.nombre}`);
    });

    const acciones = document.createElement('div');
    acciones.className = 'acciones-espera';
    acciones.append(admitir, rechazar);
    li.append(datos, acciones);
    lista.append(li);
  }
  $('#lista-vacia').hidden = estado.espera.length > 0;

  const cantidad = estado.espera.length;
  document.title = cantidad && !estado.pacienteEnLlamada ? `(${cantidad}) Sala de espera · Teleconsulta` : 'Teleconsulta · Sala';

  // Durante la llamada, quien llegue a la sala de espera aparece en una banda.
  const banda = $('#banda-espera');
  banda.hidden = !(estado.pacienteEnLlamada && cantidad > 0);
  $('#banda-espera-texto').textContent =
    cantidad === 1 ? `${estado.espera[0].nombre} está en la sala de espera` : `${cantidad} personas en la sala de espera`;
  if (!estado.pacienteEnLlamada) $('#panel-espera').hidden = false;
  else if (cantidad === 0) cerrarEsperaFlotante();
  ponerBotonColgar();
}

// Sin paciente en la llamada, el botón rojo del médico cierra la sala.
function ponerBotonColgar() {
  if (!esMedico) return;
  const conPaciente = estado.pacienteEnLlamada;
  $('#control-colgar .control-texto').dataset.si = conPaciente ? 'colgar' : 'cerrar sala';
  $('#control-colgar').setAttribute('aria-label', conPaciente ? 'Terminar la consulta' : 'Cerrar la sala');
  $('#dialogo-titulo').textContent = conPaciente ? '¿Terminar la consulta?' : '¿Cerrar la sala?';
  $('#dialogo-texto').textContent = conPaciente
    ? 'El paciente saldrá de la llamada y el enlace dejará de funcionar. Sus notas y documentos se quedan en este navegador.'
    : 'El enlace dejará de funcionar y quien esté en la sala de espera saldrá. Sus notas y documentos se quedan en este navegador.';
  $('#dialogo-seguir').textContent = conPaciente ? 'Seguir en la consulta' : 'Seguir esperando';
  $('#dialogo-terminar').textContent = conPaciente ? 'Terminar' : 'Cerrar sala';
}

function cerrarEsperaFlotante() {
  $('#panel-espera').classList.remove('flotante');
  $('#panel-espera').hidden = estado.pacienteEnLlamada;
  $('#banda-ver').textContent = 'Ver';
}

$('#banda-ver').addEventListener('click', () => {
  const panel = $('#panel-espera');
  if (panel.hidden) {
    panel.hidden = false;
    panel.classList.add('flotante');
    $('#banda-ver').textContent = 'Ocultar';
  } else {
    cerrarEsperaFlotante();
  }
});

function prepararEnlace() {
  const enlace = `${location.origin}/c/${salaId}`;
  $('#enlace-sala').value = enlace;
  $('#whatsapp-sala').href = enlaceWhatsApp({
    enlace,
    nombreMedico: estado.nombreMedico,
    nombrePaciente: estado.nombrePaciente
  });
}

$('#copiar-sala').addEventListener('click', async () => {
  const ok = await copiar($('#enlace-sala').value, $('#enlace-sala'));
  avisar(ok ? 'Enlace copiado.' : 'No se pudo copiar. Seleccione el enlace y cópielo a mano.');
});

// ---------------------------------------------------------------- paciente

function entrarComoPaciente() {
  const nombre = sessionStorage.getItem(almacen.nombre) || $('#nombre-paciente').value.trim();
  const clave = sessionStorage.getItem(almacen.clave);
  senal.enviar({ tipo: 'entrar_paciente', sala: salaId, nombre, consentimiento: VERSION_CONSENTIMIENTO, ...(clave ? { clave } : {}) });
}

$('#form-entrar').addEventListener('submit', (e) => {
  e.preventDefault();
  const error = $('#error-entrar');
  const nombre = $('#nombre-paciente').value.trim();
  const acepto = $('#acepto-consentimiento');
  error.hidden = true;
  $('#nombre-paciente').removeAttribute('aria-invalid');
  acepto.removeAttribute('aria-invalid');
  if (!nombre) {
    error.textContent = 'Escribe tu nombre para que el médico sepa quién eres.';
    error.hidden = false;
    $('#nombre-paciente').setAttribute('aria-invalid', 'true');
    $('#nombre-paciente').focus();
    return;
  }
  if (!acepto.checked) {
    error.textContent = 'Para entrar, marca la casilla: aceptas la consulta por video y leíste el aviso de privacidad.';
    error.hidden = false;
    acepto.setAttribute('aria-invalid', 'true');
    acepto.focus();
    return;
  }
  sessionStorage.setItem(almacen.consentimiento, VERSION_CONSENTIMIENTO);
  sessionStorage.setItem(almacen.nombre, nombre);
  estado.pidioEntrar = true;
  $('#boton-entrar').disabled = true;
  if (senal.abierta) {
    $('#boton-entrar').textContent = 'Entrando…';
    entrarComoPaciente();
  } else {
    // Todavía no hay conexión: el pedido queda guardado y alAbrir lo envía apenas se conecte.
    $('#boton-entrar').textContent = 'Conectando…';
    $('#entrar-estado').textContent = 'Estamos conectando con el servidor. Entrarás a la sala de espera apenas haya conexión; no cierres esta página.';
    $('#entrar-estado').hidden = false;
  }
});

function restaurarBotonEntrar() {
  estado.pidioEntrar = false;
  $('#boton-entrar').disabled = false;
  $('#boton-entrar').textContent = 'Entrar a la sala de espera';
  $('#entrar-estado').hidden = true;
}

$('#salir-espera').addEventListener('click', () => {
  senal.enviar({ tipo: 'colgar' });
});

$('#volver-entrar').addEventListener('click', () => location.reload());

// ---------------------------------------------------------------- mensajes del servidor

const ERRORES_FINALES = {
  sala_no_existe: ['Esta consulta no está disponible', 'El enlace no existe o la consulta ya terminó. Pide un enlace nuevo a tu médico.', {}],
  token_invalido: [
    'Enlace de médico no válido',
    'La clave de este enlace no corresponde a la consulta. Crea una consulta nueva desde la página de inicio.',
    { inicio: true }
  ],
  sesion_reemplazada: [
    'Abriste la consulta en otra ventana',
    'Esta ventana se desconectó porque la consulta se abrió en otra pestaña o dispositivo. Si quieres seguir aquí, la otra ventana se cerrará.',
    { tipo: 'salida', volver: true, textoVolver: 'Seguir en esta ventana' }
  ]
};

senal
  .en('error', (m) => {
    if (ERRORES_FINALES[m.codigo]) {
      terminarTodo();
      sessionStorage.removeItem(almacen.clave);
      const [titulo, texto, opciones] = ERRORES_FINALES[m.codigo];
      mostrarMensaje(titulo, texto, opciones);
      return;
    }
    if (m.codigo === 'espera_llena' || (estado.pidioEntrar && !$('#vista-previa').hidden && m.codigo !== 'demasiados_mensajes')) {
      // El servidor no dejó entrar: el formulario vuelve a quedar disponible con el motivo a la vista.
      restaurarBotonEntrar();
      $('#error-entrar').textContent = m.mensaje;
      $('#error-entrar').hidden = false;
      return;
    }
    if (m.codigo === 'demasiados_mensajes') return;
    avisar(m.mensaje);
  })
  .en('par_listo', (m) => iniciarLlamada(m.educado, m.nombre))
  .en('offer', (m) => estado.llamada?.recibirSenal(m))
  .en('answer', (m) => estado.llamada?.recibirSenal(m))
  .en('candidate', (m) => estado.llamada?.recibirSenal(m));

if (esMedico) {
  senal
    .en('bienvenida', (m) => {
      estado.permisoMetricas = typeof m.metricas === 'string' ? m.metricas : null;
      estado.nombreMedico = m.nombreMedico;
      estado.nombrePaciente = m.nombrePaciente;
      // En el historial del inicio, con el enlace para volver si se cierra la pestaña.
      Historial.registrarConsulta(salaId, {
        token: tokenMedico,
        nombreMedico: m.nombreMedico,
        nombrePaciente: m.paciente?.nombre || m.nombrePaciente
      });
      estado.espera = m.espera;
      estado.pacienteEnLlamada = Boolean(m.paciente);
      if (m.paciente) estado.nombreOtro = m.paciente.nombre;
      estado.sesionPaciente = m.paciente?.sesion ?? '';
      prepararEnlace();
      $('#ficha-medico').textContent = m.nombreMedico || '—';
      $('#ficha-paciente').textContent = m.paciente?.nombre || m.nombrePaciente || '—';
      ponerTitulo(m.paciente?.nombre || m.nombrePaciente);
      if (!m.paciente) ponerEstadoLlamada('Esperando al paciente');
      $('#panel-espera').hidden = estado.pacienteEnLlamada;
      pintarEspera();
      if (!estado.abrioSala) {
        estado.abrioSala = true;
        registrar(docs.bitacora.length ? 'Volvió a abrir la sala' : 'Abrió la sala');
      }
    })
    .en('espera', (m) => {
      const antes = new Set(estado.espera.map((p) => p.id));
      estado.espera = m.lista;
      const nuevo = m.lista.find((p) => !antes.has(p.id));
      if (nuevo) {
        avisar(`${nuevo.nombre} entró a la sala de espera.`);
        const acepto = nuevo.consentimiento ? ` y aceptó el consentimiento y el aviso de privacidad (versión ${nuevo.consentimiento})` : '';
        registrar(`${nuevo.nombre} entró a la sala de espera${acepto}`);
      }
      pintarEspera();
    })
    .en('paciente_admitido', (m) => {
      Historial.registrarConsulta(salaId, { nombrePaciente: m.nombre });
      estado.pacienteEnLlamada = true;
      estado.nombreOtro = m.nombre;
      estado.sesionPaciente = m.sesion ?? '';
      $('#panel-espera').hidden = true;
      pintarEspera();
      enfocarSiSePerdio($('#titulo-llamada'));
    })
    .en('paciente_salio', (m) => {
      registrar(`${m.nombre} salió de la consulta`);
      pacienteFuera(`${m.nombre} salió de la consulta.`);
    })
    .en('paciente_desconectado', (m) => {
      registrar(`Se perdió la conexión con ${m.nombre}`);
      pacienteFuera(`Se perdió la conexión con ${m.nombre}. Si vuelve a abrir el enlace, entrará directo.`);
    })
    .en('finalizada', (m) => {
      if (estado.terminado) return;
      estado.duracionFinal = duracionActual();
      terminarTodo();
      if (m.motivo === 'vencida') {
        registrar('La sala venció y se cerró');
        mostrarMensaje('La consulta venció', 'La sala estuvo abierta demasiado tiempo y se cerró. Sus notas y documentos siguen en este navegador.', {
          tipo: 'reloj',
          descargar: true,
          inicio: true
        });
      } else {
        mostrarResumen();
      }
    });
} else {
  senal
    .en('sala', (m) => {
      estado.nombreMedico = m.nombreMedico;
      $('#previa-consulta').textContent = `Consulta con ${m.nombreMedico}`;
      const campo = $('#nombre-paciente');
      if (!campo.value) campo.value = sessionStorage.getItem(almacen.nombre) || m.nombrePaciente || '';
    })
    .en('en_espera', (m) => {
      estado.nombreMedico = m.nombreMedico;
      sessionStorage.setItem(almacen.clave, m.clave);
      $('#espera-consulta').textContent = `Consulta con ${m.nombreMedico}`;
      $('#espera-mensaje').textContent = m.medicoConectado
        ? `${m.nombreMedico} ya está en línea y te admitirá en un momento.`
        : `${m.nombreMedico} todavía no entra. Te admitirá cuando llegue.`;
      mostrarVista('espera');
      enfocarSiSePerdio($('#titulo-espera'));
      iniciarRelojEspera();
      document.title = 'Sala de espera · Teleconsulta';
    })
    .en('medico_conectado', () => {
      if (document.body.dataset.vista === 'espera') {
        $('#espera-mensaje').textContent = `${estado.nombreMedico} ya está en línea y te admitirá en un momento.`;
      }
    })
    .en('medico_desconectado', () => {
      if (document.body.dataset.vista === 'espera') {
        $('#espera-mensaje').textContent = `${estado.nombreMedico} se desconectó un momento. Espera aquí.`;
      } else {
        cerrarLlamada();
        ponerEstadoLlamada('El médico perdió la conexión');
        mostrarAvisoEscenario(`${estado.nombreMedico} perdió la conexión. Espera, la llamada sigue cuando vuelva.`);
      }
    })
    .en('admitido', (m) => {
      estado.nombreMedico = m.nombreMedico;
      sessionStorage.setItem(almacen.clave, m.clave);
      estado.detenerMedidor();
      mostrarVista('llamada');
      document.title = 'En consulta · Teleconsulta';
      ponerTitulo(m.nombreMedico);
      enfocarSiSePerdio($('#titulo-llamada'));
      mostrarAvisoEscenario(`Conectando con ${m.nombreMedico}…`);
    })
    .en('rechazado', () => {
      terminarTodo();
      sessionStorage.removeItem(almacen.clave);
      mostrarMensaje(
        'No se pudo entrar a la consulta',
        'El médico no aceptó tu ingreso a esta sala. Si crees que es un error, comunícate con el consultorio.'
      );
    })
    .en('saliste', () => {
      terminarTodo();
      sessionStorage.removeItem(almacen.clave);
      mostrarMensaje('Saliste de la consulta', 'Si fue sin querer, puedes volver a entrar. Pasarás otra vez por la sala de espera.', {
        tipo: 'salida',
        volver: true
      });
    })
    .en('finalizada', () => {
      if (estado.terminado) return;
      const duracion = estado.inicio ? formatoDuracion(duracionActual()) : null;
      terminarTodo();
      sessionStorage.removeItem(almacen.clave);
      const nombre = sessionStorage.getItem(almacen.nombre);
      mostrarMensaje(
        'La consulta terminó',
        `${nombre ? `Gracias, ${nombre}. ` : 'Gracias. '}${estado.nombreMedico || 'El médico'} cerró la consulta. Ya puedes cerrar esta ventana.`,
        {
          tipo: 'hecho',
          datos: [
            ...(estado.nombreMedico ? [['médico', estado.nombreMedico]] : []),
            ...(duracion ? [['duración', duracion]] : []),
            ['fecha', formatoFecha()]
          ],
          nota: 'La llamada fue directa entre tu equipo y el del médico. No se grabó el video, y los mensajes del chat no se guardan.'
        }
      );
    });
}

function pacienteFuera(texto) {
  estado.pacienteEnLlamada = false;
  cerrarLlamada();
  avisar(texto);
  ponerEstadoLlamada('Esperando al paciente');
  cerrarEsperaFlotante();
  pintarEspera();
}

// ---------------------------------------------------------------- controles

$('#previa-microfono').addEventListener('click', alternarMicrofono);
$('#previa-camara').addEventListener('click', alternarCamara);
$('#control-microfono').addEventListener('click', alternarMicrofono);
$('#control-camara').addEventListener('click', alternarCamara);
$('#control-pantalla').addEventListener('click', alternarPantalla);
$('#control-chat').addEventListener('click', () => abrirPanel('chat'));
$('#control-notas').addEventListener('click', () => abrirPanel('notas'));
$('#control-documentos').addEventListener('click', () => abrirPanel('documentos'));
$('#imprimir-todos-resumen').addEventListener('click', () => imprimir(...docs.documentos));
$('#imprimir-todos-final').addEventListener('click', () => imprimirYMarcar(...docs.documentos));
$('#descargar-notas-llamada').addEventListener('click', descargarNotas);
$('#descargar-notas').addEventListener('click', descargarNotas);
$('#mensaje-descargar').addEventListener('click', descargarNotas);
$('#reintentar-medios').addEventListener('click', () => reintentarMedios($('#alerta-medios')));
$('#reintentar-medios-llamada').addEventListener('click', () => reintentarMedios($('#alerta-llamada')));

$('#borrar-notas').addEventListener('click', () => {
  Historial.borrarConsulta(salaId);
  Notas.borrarNotas(salaId);
  docs.borrar();
  pintarResumenDocumentos();
  for (const campo of Object.values(camposNotas)) campo.value = '';
  for (const dd of document.querySelectorAll('#resumen-notas dd')) {
    dd.textContent = 'Borrado';
    dd.classList.add('vacio');
  }
  $('#borrar-notas').disabled = true;
  $('#borrar-notas').textContent = 'Notas y documentos borrados';
});

$('#control-colgar').addEventListener('click', () => {
  if (esMedico) {
    $('#dialogo-colgar').showModal();
  } else {
    senal.enviar({ tipo: 'colgar' }) || $('#control-colgar').dispatchEvent(new Event('sin-red'));
  }
});

// Si el paciente cuelga sin conexión con el servidor, se cierra igual.
$('#control-colgar').addEventListener('sin-red', () => {
  terminarTodo();
  mostrarMensaje('Saliste de la consulta', 'Puedes volver a entrar con el mismo enlace.', { tipo: 'salida', volver: true });
});

$('#dialogo-colgar').addEventListener('close', () => {
  if ($('#dialogo-colgar').returnValue !== 'terminar') return;
  estado.duracionFinal = duracionActual();
  registrar(estado.pacienteEnLlamada ? 'Terminó la consulta' : 'Cerró la sala');
  senal.enviar({ tipo: 'colgar' });
  terminarTodo();
  mostrarResumen();
});

async function reintentarMedios(alerta) {
  await prepararMedios(alerta);
  if (estado.llamada) {
    await estado.llamada.cambiarAudio(pistaAudio());
    await estado.llamada.cambiarVideo(pistaVideoActual());
  }
  if (!esMedico && document.body.dataset.vista === 'previa') {
    estado.detenerMedidor();
    estado.detenerMedidor = medirNivel(estado.stream, $('#medidor-nivel'));
  }
}

// En el celular el video del otro llena la pantalla (cover). Si sus proporciones
// son muy distintas a las de la pantalla, por ejemplo una cámara horizontal en
// un celular vertical, se muestra entero para no recortarle la cara.
function ajustarVideoRemoto() {
  const video = $('#video-remoto');
  if (!video.videoWidth || !video.clientHeight) return;
  const deVideo = video.videoWidth / video.videoHeight;
  const deCaja = video.clientWidth / video.clientHeight;
  video.classList.toggle('encajado', Math.max(deVideo / deCaja, deCaja / deVideo) > 1.6);
}
for (const evento of ['loadedmetadata', 'resize']) $('#video-remoto').addEventListener(evento, ajustarVideoRemoto);
new ResizeObserver(ajustarVideoRemoto).observe($('#video-remoto'));

// El video propio se puede arrastrar con el mouse o el dedo, y mover con las flechas.
function hacerMovible(elemento, contenedor) {
  const margen = 12;
  let arrastre = null;

  function colocar(x, y) {
    const maxX = contenedor.clientWidth - elemento.offsetWidth - margen;
    const maxY = contenedor.clientHeight - elemento.offsetHeight - margen;
    elemento.style.left = `${Math.max(margen, Math.min(maxX, x))}px`;
    elemento.style.top = `${Math.max(margen, Math.min(maxY, y))}px`;
    elemento.style.right = 'auto';
    elemento.style.bottom = 'auto';
  }

  elemento.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    arrastre = { x: e.clientX, y: e.clientY, izquierda: elemento.offsetLeft, arriba: elemento.offsetTop };
    elemento.setPointerCapture(e.pointerId);
    elemento.classList.add('moviendo');
  });
  elemento.addEventListener('pointermove', (e) => {
    if (arrastre) colocar(arrastre.izquierda + e.clientX - arrastre.x, arrastre.arriba + e.clientY - arrastre.y);
  });
  const soltar = () => {
    arrastre = null;
    elemento.classList.remove('moviendo');
  };
  elemento.addEventListener('pointerup', soltar);
  elemento.addEventListener('pointercancel', soltar);

  elemento.addEventListener('keydown', (e) => {
    const paso = e.shiftKey ? 64 : 16;
    const movimiento = { ArrowLeft: [-paso, 0], ArrowRight: [paso, 0], ArrowUp: [0, -paso], ArrowDown: [0, paso] }[e.key];
    if (!movimiento) return;
    e.preventDefault();
    colocar(elemento.offsetLeft + movimiento[0], elemento.offsetTop + movimiento[1]);
  });

  new ResizeObserver(() => {
    if (elemento.style.left) colocar(elemento.offsetLeft, elemento.offsetTop);
  }).observe(contenedor);
}

// ---------------------------------------------------------------- arranque

async function arrancar() {
  if (!/^[a-z0-9]{10}$/.test(salaId)) {
    mostrarMensaje('Enlace incompleto', 'Revisa que hayas copiado el enlace completo de la consulta.');
    return;
  }
  // En celulares no se puede compartir pantalla desde el navegador.
  const tactil = matchMedia('(pointer: coarse)').matches;
  if (!navigator.mediaDevices?.getDisplayMedia || tactil) $('#control-pantalla').hidden = true;
  hacerMovible($('#local'), $('#escenario'));

  try {
    const config = await (await fetch('/config')).json();
    estado.iceServers = config.iceServers;
  } catch {
    estado.iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  }

  if (esMedico) {
    prepararNotas();
    ponerBotonColgar();
    mostrarVista('llamada');
    ponerEstadoLlamada('Conectando con el servidor…');
    await prepararMedios($('#alerta-llamada'));
    senal.conectar();
  } else {
    mostrarVista('previa');
    // Si ya aceptó en esta pestaña (por ejemplo, recargó la página), no se le pide de nuevo.
    $('#acepto-consentimiento').checked = sessionStorage.getItem(almacen.consentimiento) === VERSION_CONSENTIMIENTO;
    senal.conectar();
    await prepararMedios($('#alerta-medios'));
    estado.detenerMedidor = medirNivel(estado.stream, $('#medidor-nivel'));
  }
}

arrancar();
