import './errores.js';
import { ofrecerInstalacion } from './app.js';
import { $, copiar, avisar, enlaceWhatsApp } from './util.js';
import { pedirUnaVez } from './senal.js';
import * as Historial from './historial.js';
import * as Notas from './notas.js';
import { nodoDocumento, pintarLista, pintarBitacora, imprimir } from './panel-documentos.js';
import { formatoFecha, formatoHora, formatoDuracion } from './util.js';

const form = $('#form-crear');
const error = $('#error-crear');

form.addEventListener('submit', async (evento) => {
  evento.preventDefault();
  error.hidden = true;
  const nombreMedico = $('#nombre-medico').value.trim();
  const nombrePaciente = $('#nombre-paciente').value.trim();
  $('#nombre-medico').removeAttribute('aria-invalid');
  if (!nombreMedico) {
    mostrarError('Escriba su nombre para que el paciente sepa con quién entra.');
    $('#nombre-medico').setAttribute('aria-invalid', 'true');
    $('#nombre-medico').focus();
    return;
  }

  const boton = form.querySelector('button[type="submit"]');
  boton.disabled = true;
  boton.textContent = 'Creando…';
  try {
    const { sala, token } = await pedirUnaVez({ tipo: 'crear', nombreMedico, nombrePaciente }, 'creada');
    // Queda en el historial para poder volver a la sala si se cierra la pestaña.
    Historial.registrarConsulta(sala, { token, nombreMedico, nombrePaciente, creada: Date.now() });
    mostrarCreada({ sala, token, nombreMedico, nombrePaciente });
  } catch (e) {
    mostrarError(e.message);
  } finally {
    boton.disabled = false;
    boton.textContent = 'Crear consulta';
  }
});

function mostrarError(texto) {
  error.textContent = texto;
  error.hidden = false;
}

function mostrarCreada({ sala, token, nombreMedico, nombrePaciente }) {
  const enlace = `${location.origin}/c/${sala}`;
  $('#enlace-paciente').value = enlace;
  $('#enviar-whatsapp').href = enlaceWhatsApp({ enlace, nombreMedico, nombrePaciente });
  // La clave va después del #: el navegador no la manda al servidor en la URL.
  $('#entrar-sala').href = `/c/${sala}#medico=${token}`;
  form.hidden = true;
  $('#creada').hidden = false;
  $('#titulo-creada').focus();
}

$('#copiar-enlace').addEventListener('click', async () => {
  const campo = $('#enlace-paciente');
  const ok = await copiar(campo.value, campo);
  avisar(ok ? 'Enlace copiado.' : 'No se pudo copiar. Seleccione el enlace y cópielo a mano.');
});

// ---------------------------------------------------------------- historial

const VISIBLES = 5;
let mostrarTodas = false;
let abierta = null;

function cuando(ms) {
  if (!ms) return 'Fecha desconocida';
  const fecha = new Date(ms);
  return `${formatoFecha(fecha)}, ${formatoHora(fecha)}`;
}

// En la fila, fecha corta para que no se parta: «20 dic 2026, 02:16».
function cuandoCorto(ms) {
  if (!ms) return 'Sin fecha';
  const fecha = new Date(ms);
  const dia = fecha.toLocaleDateString('es-EC', { day: 'numeric', month: 'short', year: 'numeric' }).replace(/\./g, '');
  return `${dia}, ${formatoHora(fecha)}`;
}

function filaConsulta(c) {
  const li = document.createElement('li');
  const abiertaAhora = Historial.sigueAbierta(c);
  const boton = document.createElement('button');
  boton.type = 'button';
  boton.className = 'consulta-fila';
  const textos = document.createElement('span');
  textos.className = 'consulta-textos';
  const nombre = document.createElement('strong');
  nombre.textContent = c.nombrePaciente || 'Paciente sin nombre';
  const meta = document.createElement('span');
  meta.className = 'consulta-meta';
  const partes = [cuandoCorto(c.creada)];
  partes.push(c.documentos === 1 ? '1 documento' : `${c.documentos} documentos`);
  if (c.conNotas) partes.push('con notas');
  for (const parte of partes) {
    const span = document.createElement('span');
    span.textContent = parte;
    meta.append(span);
  }
  textos.append(nombre, meta);
  const estado = document.createElement('span');
  estado.className = 'consulta-estado';
  estado.dataset.estado = abiertaAhora ? 'abierta' : 'terminada';
  estado.textContent = abiertaAhora ? 'Abierta' : 'Terminada';
  const accion = document.createElement('span');
  accion.className = 'consulta-accion';
  accion.setAttribute('aria-hidden', 'true');
  accion.textContent = '→';
  boton.append(textos, estado, accion);
  boton.setAttribute('aria-label', `${nombre.textContent}, ${partes.join(', ')}, ${estado.textContent}. Ver la consulta`);
  boton.addEventListener('click', () => abrirDetalle(c.sala));
  li.append(boton);
  return li;
}

function pintarHistorial() {
  const consultas = Historial.listarConsultas();
  const hay = consultas.length > 0;
  $('#historial').hidden = !hay;
  $('#restaurar-suelto').hidden = hay;
  const visibles = mostrarTodas ? consultas : consultas.slice(0, VISIBLES);
  $('#historial-lista').replaceChildren(...visibles.map(filaConsulta));
  $('#historial-mas').hidden = consultas.length <= VISIBLES;
  $('#ver-todas').textContent = mostrarTodas ? 'Mostrar menos' : `Mostrar las ${consultas.length} consultas`;
  if (!mostrarTodas && consultas.length > VISIBLES) $('#ver-todas').append(' →');
}

$('#ver-todas').addEventListener('click', () => {
  mostrarTodas = !mostrarTodas;
  pintarHistorial();
});

function abrirDetalle(sala) {
  const c = Historial.listarConsultas().find((x) => x.sala === sala);
  if (!c) return;
  abierta = c;
  const { notas, documentos, bitacora } = Historial.leerConsulta(sala);
  $('#detalle-fecha').textContent = cuando(c.creada);
  $('#detalle-titulo').textContent = c.nombrePaciente || 'Paciente sin nombre';
  const sub = [c.nombreMedico && `Con ${c.nombreMedico}`, c.duracionMs ? `duró ${formatoDuracion(c.duracionMs)}` : null].filter(Boolean);
  $('#detalle-sub').textContent = sub.join(' · ');
  $('#detalle-sub').hidden = !sub.length;

  const volver = Historial.sigueAbierta(c);
  $('#detalle-volver').hidden = !volver;
  if (volver) $('#detalle-volver-enlace').href = Historial.enlaceMedico(c);

  const dl = $('#detalle-notas');
  dl.replaceChildren();
  for (const { id, titulo } of Notas.CAMPOS) {
    const dt = document.createElement('dt');
    dt.textContent = titulo;
    const dd = document.createElement('dd');
    const texto = (notas[id] ?? '').trim();
    dd.textContent = texto || 'Sin anotar';
    dd.classList.toggle('vacio', !texto);
    dl.append(dt, dd);
  }

  if (documentos.length) {
    pintarLista($('#detalle-docs'), documentos, { alElegir: verDocumento, accion: 'Ver' });
  } else {
    const li = document.createElement('li');
    li.className = 'vacio';
    li.textContent = 'No se emitieron documentos.';
    $('#detalle-docs').replaceChildren(li);
  }
  $('#detalle-doc').hidden = true;
  $('#detalle-docs').hidden = false;
  $('#detalle-imprimir').disabled = !documentos.length;

  if (bitacora.length) pintarBitacora($('#detalle-bitacora'), bitacora);
  else {
    const li = document.createElement('li');
    li.textContent = 'Sin eventos registrados.';
    $('#detalle-bitacora').replaceChildren(li);
  }
  $('#detalle-consulta').showModal();
  $('#detalle-consulta .lateral-cuerpo').scrollTop = 0;
}

function verDocumento(d) {
  $('#detalle-doc-cuerpo').replaceChildren(nodoDocumento(d));
  $('#detalle-docs').hidden = true;
  $('#detalle-doc').hidden = false;
  $('#detalle-doc-atras').focus();
}

$('#detalle-doc-atras').addEventListener('click', () => {
  $('#detalle-doc').hidden = true;
  $('#detalle-docs').hidden = false;
});

$('#cerrar-detalle').addEventListener('click', () => $('#detalle-consulta').close());
// Un toque fuera del panel lo cierra, como en cualquier panel lateral.
$('#detalle-consulta').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close();
});

$('#detalle-txt').addEventListener('click', () => {
  if (!abierta) return;
  const { notas, documentos, bitacora } = Historial.leerConsulta(abierta.sala);
  const texto = Notas.notasEnTexto({
    notas,
    nombreMedico: abierta.nombreMedico,
    nombrePaciente: abierta.nombrePaciente,
    duracionMs: abierta.duracionMs ?? 0,
    fecha: new Date(abierta.creada || Date.now()),
    documentos,
    bitacora
  });
  Notas.descargarTexto(Notas.nombreArchivo(abierta.nombrePaciente, new Date(abierta.creada || Date.now())), texto);
});

$('#detalle-imprimir').addEventListener('click', () => {
  if (!abierta) return;
  imprimir(...Historial.leerConsulta(abierta.sala).documentos);
});

$('#detalle-borrar').addEventListener('click', () => {
  if (!abierta) return;
  $('#borrar-texto').textContent = `Se borran las notas, los documentos y la bitácora de la consulta con ${abierta.nombrePaciente || 'este paciente'} de este navegador. No se puede deshacer; si la necesita después, descargue antes un respaldo.`;
  $('#dialogo-borrar-consulta').showModal();
});

$('#dialogo-borrar-consulta').addEventListener('close', () => {
  if ($('#dialogo-borrar-consulta').returnValue !== 'borrar' || !abierta) return;
  Historial.borrarConsulta(abierta.sala);
  $('#detalle-consulta').close();
  abierta = null;
  pintarHistorial();
  avisar('Consulta borrada de este navegador.');
});

// ---------------------------------------------------------------- respaldo

$('#descargar-respaldo').addEventListener('click', () => {
  const respaldo = Historial.armarRespaldo();
  const blob = new Blob([JSON.stringify(respaldo)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `teleconsulta-respaldo-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  avisar(`Respaldo descargado: ${respaldo.consultas.length} ${respaldo.consultas.length === 1 ? 'consulta' : 'consultas'}. Guárdelo en un lugar seguro: tiene datos de salud.`);
});

for (const boton of document.querySelectorAll('[data-restaurar]')) {
  boton.addEventListener('click', () => $('#archivo-respaldo').click());
}

$('#archivo-respaldo').addEventListener('change', async (e) => {
  const archivo = e.target.files?.[0];
  e.target.value = '';
  if (!archivo) return;
  if (archivo.size > 20 * 1024 * 1024) {
    avisar('El archivo es demasiado grande para ser un respaldo de Teleconsulta.');
    return;
  }
  let datos;
  try {
    datos = JSON.parse(await archivo.text());
  } catch {
    avisar('El archivo no es un respaldo de Teleconsulta.');
    return;
  }
  const r = await Historial.restaurarRespaldo(datos);
  pintarHistorial();
  if (r.error) {
    avisar(r.error);
    return;
  }
  const partes = [`${r.nuevas} ${r.nuevas === 1 ? 'consulta restaurada' : 'consultas restauradas'}`];
  if (r.yaEstaban) partes.push(`${r.yaEstaban} ya ${r.yaEstaban === 1 ? 'estaba' : 'estaban'} en este navegador`);
  if (r.plantillas) partes.push(`${r.plantillas} ${r.plantillas === 1 ? 'plantilla de receta' : 'plantillas de receta'}`);
  if (r.descartados) partes.push(`${r.descartados} ${r.descartados === 1 ? 'dato no pasó' : 'datos no pasaron'} la revisión`);
  avisar(`${partes.join(', ')}.`);
});

pintarHistorial();

ofrecerInstalacion({
  contenedor: $('#instalar-app'),
  boton: $('#instalar-boton'),
  alInstalar: () => avisar('Teleconsulta quedó instalada. Ábrala desde el escritorio o la pantalla de inicio.')
});
