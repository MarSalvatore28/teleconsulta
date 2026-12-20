// Panel «Documentos» de la sala.
//
// Médico: emite certificado, orden de exámenes, receta y foto del video, solo
// con la consulta en vivo, y lleva la bitácora de la consulta.
// Paciente: solo ve lo que el médico emitió; puede imprimirlo o guardarlo en PDF.
//
// Todo el texto se pinta con textContent: lo que llega por el canal de datos
// nunca se interpreta como HTML.

import { $, formatoFecha, formatoHora, avisar } from './util.js';
import * as Docs from './documentos.js';
import * as Plantillas from './plantillas.js';

const ICONO = { certificado: 'i-certificado', orden: 'i-examen', receta: 'i-receta', foto: 'i-foto' };
const TAMANO_MAXIMO_MENSAJE = 240_000;

function nodo(etiqueta, clase, texto) {
  const e = document.createElement(etiqueta);
  if (clase) e.className = clase;
  if (texto !== undefined) e.textContent = texto;
  return e;
}

function icono(id, clase = 'icono') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', clase);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}

function hoyEnCampo() {
  const f = new Date();
  return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
}

/** El documento completo, igual en el panel, en la impresión y en el PDF. */
export function nodoDocumento(d) {
  const articulo = nodo('article', 'doc');
  const cabecera = nodo('header', 'doc-cabecera');
  // El tipo solo se muestra si dice algo que el título no dice.
  if (Docs.CLASES[d.clase] !== d.titulo) cabecera.append(nodo('p', 'doc-clase', Docs.CLASES[d.clase]));
  cabecera.append(nodo('h3', 'doc-titulo', d.titulo));
  const emitido = new Date(d.emitido);
  const meta = nodo('dl', 'doc-meta');
  for (const [etiqueta, valor] of [
    ['Paciente', d.paciente],
    ['Médico', d.medico],
    ['Emitido', `${formatoFecha(emitido)}, ${formatoHora(emitido)}`]
  ]) {
    const fila = nodo('div');
    fila.append(nodo('dt', '', etiqueta), nodo('dd', '', valor));
    meta.append(fila);
  }
  articulo.append(cabecera, meta);
  if (d.cuerpo) articulo.append(nodo('p', 'doc-cuerpo', d.cuerpo));
  if (d.campos.length) {
    const campos = nodo('dl', 'doc-campos');
    for (const [etiqueta, valor] of d.campos) {
      const fila = nodo('div');
      fila.append(nodo('dt', '', etiqueta), nodo('dd', '', valor));
      campos.append(fila);
    }
    articulo.append(campos);
  }
  if (d.clase === 'foto' && d.imagen) {
    const img = nodo('img', 'doc-foto');
    img.src = d.imagen;
    img.alt = d.campos.find(([e]) => e === 'Descripción')?.[1] || 'Foto tomada durante la consulta';
    articulo.append(img);
  }
  const pie = nodo('footer', 'doc-pie');
  pie.append(nodo('p', 'doc-codigo', `Código de verificación ${d.codigo}`), nodo('p', 'doc-aviso', Docs.AVISO_LEGAL));
  articulo.append(pie);
  return articulo;
}

/** Imprime uno o varios documentos; cada uno empieza en una hoja nueva. */
export function imprimir(...documentos) {
  if (!documentos.length) return;
  const zona = $('#impresion');
  const marca = nodo('p', 'impresion-marca', 'Teleconsulta · documentos de la consulta por video');
  zona.replaceChildren(marca, ...documentos.map(nodoDocumento));
  window.print();
}

const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

/** Fila de la lista: el documento entero es el botón. */
function itemDocumento(d, { alElegir, accion }) {
  const li = nodo('li');
  const boton = nodo('button', 'item-doc');
  boton.type = 'button';
  const textos = nodo('span', 'item-doc-textos');
  const meta = nodo('span', 'item-doc-meta');
  meta.append(nodo('span', '', formatoHora(new Date(d.emitido))), nodo('span', '', `código ${d.codigo}`));
  textos.append(nodo('strong', '', d.titulo), meta);
  boton.append(icono(ICONO[d.clase]), textos, nodo('span', 'item-doc-accion', accion));
  boton.addEventListener('click', () => alElegir(d));
  li.append(boton);
  return li;
}

export function pintarLista(lista, documentos, opciones) {
  lista.replaceChildren(...documentos.map((d) => itemDocumento(d, opciones)));
}

export function pintarBitacora(lista, eventos) {
  lista.replaceChildren(
    ...eventos.map((e) => {
      const li = nodo('li');
      const cuando = nodo('time', 'bitacora-hora', formatoHora(new Date(e.t)));
      cuando.dateTime = new Date(e.t).toISOString();
      li.append(cuando, nodo('span', '', e.texto));
      return li;
    })
  );
}

/** Foto del video remoto, en JPEG y por debajo del límite del canal. */
function tomarFoto(video) {
  if (!video.videoWidth || !video.videoHeight) return null;
  const base = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight));
  const lienzo = document.createElement('canvas');
  for (const [escala, calidad] of [[base, 0.72], [base, 0.5], [base * 0.7, 0.5], [base * 0.5, 0.45]]) {
    lienzo.width = Math.round(video.videoWidth * escala);
    lienzo.height = Math.round(video.videoHeight * escala);
    lienzo.getContext('2d').drawImage(video, 0, 0, lienzo.width, lienzo.height);
    const url = lienzo.toDataURL('image/jpeg', calidad);
    if (url.startsWith('data:image/jpeg') && url.length <= 190_000) return url;
  }
  return null;
}

/**
 * Conecta el panel con la sala.
 * enviar(objeto) → true si salió por el canal; enVivo() → hay llamada y canal abiertos;
 * nombres() → { medico, paciente, sesion } (sesion: id del paciente admitido que da el servidor);
 * panelAbierto() → si el panel está a la vista.
 */
// Si el navegador bloquea el almacenamiento, solo leer la propiedad ya lanza un error.
function almacenSeguro(nombre) {
  try {
    return window[nombre];
  } catch {
    return null;
  }
}

export function prepararDocumentos({ esMedico, salaId, enviar, enVivo, nombres, panelAbierto }) {
  // Médico: localStorage, junto a sus notas. Paciente: solo esta pestaña.
  const almacen = almacenSeguro(esMedico ? 'localStorage' : 'sessionStorage');
  const documentos = Docs.leerDocumentos(almacen, salaId);
  const bitacora = esMedico ? Docs.leerBitacora(almacen, salaId) : [];
  let fotoActual = null;

  const insignia = $('#documentos-insignia');
  const listaPropia = esMedico ? $('#docs-lista-medico') : $('#docs-lista-paciente');
  const vacioPropio = esMedico ? $('#docs-vacio-medico') : $('#docs-vacio-paciente');

  // ------------------------------------------------ pintar

  function verDocumento(d) {
    $('#documentos-cuerpo').hidden = true;
    $('#documento-detalle').hidden = false;
    $('#documento-detalle-cuerpo').replaceChildren(nodoDocumento(d));
    $('#imprimir-documento').onclick = () => imprimir(d);
    $('#volver-docs').focus();
  }

  function cerrarDetalle() {
    if ($('#documento-detalle').hidden) return;
    $('#documento-detalle').hidden = true;
    $('#documentos-cuerpo').hidden = false;
  }

  function pintar() {
    pintarLista(listaPropia, documentos, { alElegir: verDocumento, accion: 'Ver' });
    vacioPropio.hidden = documentos.length > 0;
    if (esMedico) {
      pintarBitacora($('#bitacora'), bitacora);
      pintarReenvio();
    } else {
      $('#imprimir-todos-paciente').hidden = documentos.length < 2;
    }
  }

  // Documentos que no le llegaron a esta conexión. Solo los emitidos a nombre
  // del paciente conectado: lo emitido a otra persona nunca se ofrece.
  const pendientes = () => {
    const { sesion, paciente } = nombres();
    if (!sesion || !paciente) return [];
    return documentos.filter((d) => d.sesion !== sesion && d.paciente === paciente);
  };

  // Lo que el médico vio en el diálogo; al confirmar se compara con la conexión de ese momento.
  let reenvioPropuesto = null;

  function pintarReenvio() {
    const n = pendientes().length;
    $('#reenviar-caja').hidden = !(enVivo() && n > 0);
    $('#reenviar-ayuda').textContent =
      `${plural(n, 'documento se emitió', 'documentos se emitieron')} antes y no le ${n === 1 ? 'llegó' : 'llegaron'} a esta conexión. ` +
      'Pasa cuando el paciente entra desde otro equipo o navegador.';
  }

  function marcarNuevo() {
    if (panelAbierto()) return;
    insignia.textContent = String(Number(insignia.textContent) + 1);
    insignia.hidden = false;
  }

  function limpiarInsignia() {
    insignia.textContent = '0';
    insignia.hidden = true;
  }

  function actualizarVivo() {
    const vivo = enVivo();
    const { medico, paciente } = nombres();
    $('#docs-estado').dataset.vivo = String(vivo);
    $('#docs-estado-texto').textContent = esMedico
      ? vivo
        ? `Consulta en vivo con ${paciente || 'el paciente'}`
        : 'Sin paciente conectado'
      : vivo
        ? `Conectado con ${medico || 'tu médico'}`
        : 'Sin conexión con tu médico';
    if (!esMedico) return;
    pintarReenvio();
    $('#docs-regla').textContent = vivo
      ? 'Le llega al paciente al instante. Revise antes de emitir: no se puede editar después.'
      : 'Se emiten solo con la consulta en vivo. Cuando el paciente esté conectado se activan.';
    for (const boton of document.querySelectorAll('.accion-doc')) boton.disabled = !vivo;
    for (const boton of document.querySelectorAll('.form-doc [type="submit"]')) boton.disabled = !vivo;
  }

  // ------------------------------------------------ bitácora (solo médico)

  function registrar(texto) {
    if (!esMedico) return;
    bitacora.push({ t: Date.now(), texto });
    Docs.guardarBitacora(almacen, salaId, bitacora);
    pintarBitacora($('#bitacora'), bitacora);
  }

  // ------------------------------------------------ recibir (paciente)

  // Aviso del médico después de reenviar a mano: un solo mensaje para todos.
  function avisarReenvio({ cantidad }) {
    if (esMedico || !Number.isInteger(cantidad) || cantidad < 1 || cantidad > 100) return;
    avisar(`${nombres().medico || 'Tu médico'} te volvió a enviar ${plural(cantidad, 'documento', 'documentos')}. Están en Documentos.`);
  }

  async function recibir(mensaje) {
    if (esMedico) return;
    const d = await Docs.validar(mensaje.documento);
    if (!d || documentos.some((x) => x.id === d.id)) return;
    documentos.push(d);
    Docs.guardarDocumentos(almacen, salaId, documentos);
    pintar();
    marcarNuevo();
    if (!mensaje.reenvio) avisar(`${d.medico} emitió: ${d.titulo}. Lo encuentras en Documentos.`);
  }

  // La copia del médico guarda a qué sesión de paciente se envió; eso no viaja.
  const sinSesion = ({ sesion, ...documento }) => documento;

  /**
   * Al abrirse el canal, el médico manda de nuevo lo emitido (el paciente descarta lo repetido).
   * Solo a la misma sesión de paciente que dio el servidor, no al mismo nombre: si después
   * entra otra persona a la sala, aunque escriba el mismo nombre, no recibe nada ajeno.
   */
  function reenviar() {
    if (!esMedico) return;
    const { sesion } = nombres();
    if (!sesion) return;
    for (const d of documentos) {
      if (d.sesion === sesion) enviar({ tipo: 'documento', documento: sinSesion(d), reenvio: true });
    }
  }

  // ------------------------------------------------ emitir (médico)

  const formularios = [...document.querySelectorAll('.form-doc')];

  function mostrarFormulario(clase) {
    for (const f of formularios) f.hidden = f.dataset.clase !== clase;
    $('#acciones-docs').hidden = Boolean(clase);
    const abierto = formularios.find((f) => f.dataset.clase === clase);
    abierto?.querySelector('input:not([type="radio"]), textarea')?.focus();
  }

  function cerrarFormularios() {
    mostrarFormulario(null);
    fotoActual = null;
  }

  function errorDe(form, texto) {
    const caja = form.querySelector('.error-form');
    caja.textContent = texto;
    caja.hidden = !texto;
  }

  function prepararFoto() {
    fotoActual = tomarFoto($('#video-remoto'));
    if (!fotoActual) {
      avisar('No se pudo tomar la foto: el video del paciente todavía no llega.');
      return false;
    }
    const img = nodo('img', 'foto-previa');
    img.src = fotoActual;
    img.alt = 'Foto tomada del video del paciente';
    $('#foto-previa').replaceChildren(img);
    return true;
  }

  // ---------------------------------------------- plantillas de receta (médico)

  function pintarPlantillas() {
    const lista = Plantillas.leerPlantillas();
    $('#receta-plantillas-vacio').hidden = lista.length > 0;
    $('#receta-plantillas').replaceChildren(
      ...lista.map((p) => {
        const pieza = nodo('span', 'chip-plantilla');
        const usar = nodo('button', 'chip chip-usar', p.nombre);
        usar.type = 'button';
        usar.setAttribute('aria-label', `Usar la plantilla ${p.nombre}`);
        usar.addEventListener('click', () => {
          const form = $('#form-receta');
          form.elements.medicamentos.value = p.medicamentos;
          form.elements.indicaciones.value = p.indicaciones;
          form.elements.medicamentos.focus();
          avisar(`Plantilla «${p.nombre}» lista. Revísela antes de emitir.`);
        });
        const quitar = nodo('button', 'chip-quitar', '×');
        quitar.type = 'button';
        quitar.setAttribute('aria-label', `Borrar la plantilla ${p.nombre}`);
        quitar.addEventListener('click', () => {
          Plantillas.borrarPlantilla(p.nombre);
          pintarPlantillas();
          avisar(`Plantilla «${p.nombre}» borrada.`);
          $('#receta-medicamentos').focus();
        });
        pieza.append(usar, quitar);
        return pieza;
      })
    );
  }

  function mostrarGuardarPlantilla(abrir) {
    $('#guardar-plantilla').hidden = !abrir;
    $('#plantilla-abrir').parentElement.hidden = abrir;
    $('#plantilla-error').hidden = true;
    if (abrir) $('#plantilla-nombre').focus();
  }

  if (esMedico) {
    pintarPlantillas();
    $('#plantilla-abrir').addEventListener('click', () => mostrarGuardarPlantilla(true));
    $('#plantilla-cancelar').addEventListener('click', () => mostrarGuardarPlantilla(false));
    $('#plantilla-guardar').addEventListener('click', () => {
      const form = $('#form-receta');
      const error = $('#plantilla-error');
      const nombre = $('#plantilla-nombre').value.trim();
      if (!form.elements.medicamentos.value.trim()) {
        error.textContent = 'Escriba primero los medicamentos que llevará la plantilla.';
        error.hidden = false;
        return;
      }
      if (!nombre) {
        error.textContent = 'Póngale un nombre para reconocerla, por ejemplo «Resfriado común».';
        error.hidden = false;
        $('#plantilla-nombre').focus();
        return;
      }
      const guardada = Plantillas.guardarPlantilla({
        nombre,
        medicamentos: form.elements.medicamentos.value,
        indicaciones: form.elements.indicaciones.value
      });
      if (!guardada) {
        error.textContent = 'No se pudo guardar: este navegador no tiene espacio.';
        error.hidden = false;
        return;
      }
      $('#plantilla-nombre').value = '';
      mostrarGuardarPlantilla(false);
      pintarPlantillas();
      avisar(`Plantilla «${guardada.nombre}» guardada en este navegador.`);
    });
  }

  function pintarSugerencias() {
    const form = $('#form-orden');
    const tipo = form.elements.tipo.value;
    const actuales = new Set(form.elements.examenes.value.split('\n').map((x) => x.trim()));
    $('#orden-sugerencias').replaceChildren(
      ...Docs.SUGERENCIAS[tipo].map((nombre) => {
        const chip = nodo('button', 'chip', nombre);
        chip.type = 'button';
        chip.setAttribute('aria-pressed', String(actuales.has(nombre)));
        chip.addEventListener('click', () => {
          const area = form.elements.examenes;
          const lineas = area.value.split('\n').map((x) => x.trim()).filter(Boolean);
          const i = lineas.indexOf(nombre);
          if (i === -1) lineas.push(nombre);
          else lineas.splice(i, 1);
          area.value = lineas.join('\n');
          pintarSugerencias();
        });
        return chip;
      })
    );
  }

  async function emitir(form) {
    if (form.dataset.enviando) return;
    form.dataset.enviando = 'si';
    try {
      await emitirAhora(form);
    } finally {
      delete form.dataset.enviando;
    }
  }

  async function emitirAhora(form) {
    errorDe(form, '');
    if (!enVivo()) {
      errorDe(form, 'La consulta no está en vivo. Espere a que el paciente se conecte.');
      return;
    }
    const clase = form.dataset.clase;
    const datos = Object.fromEntries(new FormData(form));
    if (clase === 'foto') datos.imagen = fotoActual;
    const { medico, paciente, sesion } = nombres();
    const { documento, error } = Docs.crear(clase, datos, { medico, paciente });
    if (error) {
      errorDe(form, error);
      return;
    }
    const sellado = await Docs.sellar(documento);
    const mensaje = { tipo: 'documento', documento: sellado };
    if (JSON.stringify(mensaje).length > TAMANO_MAXIMO_MENSAJE) {
      errorDe(form, 'El documento es demasiado largo para enviarlo. Acórtelo un poco.');
      return;
    }
    if (!enviar(mensaje)) {
      errorDe(form, 'No se pudo enviar: se cortó la conexión con el paciente. Inténtelo cuando vuelva.');
      return;
    }
    documentos.push({ ...sellado, sesion });
    if (!Docs.guardarDocumentos(almacen, salaId, documentos)) {
      avisar('Se envió, pero este navegador no permitió guardarlo. Ábralo con «Ver» y guárdelo en PDF.');
    }
    registrar(`Emitió ${sellado.titulo.toLowerCase()} (código ${sellado.codigo})`);
    form.reset();
    cerrarFormularios();
    pintar();
    avisar(`${sellado.titulo}: enviado al paciente.`);
    $('#docs-lista-medico').lastElementChild?.querySelector('button')?.focus();
  }

  if (esMedico) {
    for (const boton of document.querySelectorAll('.accion-doc')) {
      boton.addEventListener('click', () => {
        const clase = boton.dataset.clase;
        if (clase === 'foto' && !prepararFoto()) return;
        if (clase === 'certificado') $('#cert-desde').value = hoyEnCampo();
        if (clase === 'orden') pintarSugerencias();
        mostrarFormulario(clase);
      });
    }
    for (const form of formularios) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        emitir(form);
      });
      form.querySelector('[data-cancelar]').addEventListener('click', () => {
        errorDe(form, '');
        form.reset();
        cerrarFormularios();
        document.querySelector(`.accion-doc[data-clase="${form.dataset.clase}"]`)?.focus();
      });
    }
    $('#foto-otra').addEventListener('click', prepararFoto);

    $('#reenviar-docs').addEventListener('click', () => {
      const lista = pendientes();
      if (!lista.length) return;
      const { paciente, sesion } = nombres();
      reenvioPropuesto = { sesion, paciente, ids: new Set(lista.map((d) => d.id)) };
      const n = lista.length;
      $('#reenviar-texto').textContent =
        `Se le ${n === 1 ? 'enviará' : 'enviarán'} a ${paciente} ${plural(n, 'documento emitido', 'documentos emitidos')} a su nombre antes en esta consulta. ` +
        'Hágalo solo si es la misma persona y entró desde otro equipo o navegador.';
      $('#reenviar-lista').replaceChildren(
        ...lista.map((d) => nodo('li', '', `${d.titulo} · ${formatoHora(new Date(d.emitido))} · código ${d.codigo}`))
      );
      $('#dialogo-reenviar').showModal();
    });
    $('#dialogo-reenviar').addEventListener('close', () => {
      const propuesto = reenvioPropuesto;
      reenvioPropuesto = null;
      if ($('#dialogo-reenviar').returnValue !== 'reenviar' || !propuesto) return;
      const { paciente, sesion } = nombres();
      // Si mientras el diálogo estaba abierto se conectó otra persona, no se envía nada.
      if (sesion !== propuesto.sesion || paciente !== propuesto.paciente) {
        avisar('No se reenvió: cambió la persona conectada. Revise quién está en la consulta.');
        pintarReenvio();
        return;
      }
      const lista = pendientes().filter((d) => propuesto.ids.has(d.id));
      if (!lista.length || !enVivo()) {
        avisar('No se reenvió: la consulta no está en vivo.');
        return;
      }
      let enviados = 0;
      for (const d of lista) {
        if (!enviar({ tipo: 'documento', documento: sinSesion(d), reenvio: true })) break;
        d.sesion = sesion;
        enviados += 1;
      }
      if (enviados) enviar({ tipo: 'documentos_reenviados', cantidad: enviados });
      Docs.guardarDocumentos(almacen, salaId, documentos);
      if (enviados) registrar(`Reenvió ${plural(enviados, 'documento', 'documentos')} a ${paciente}`);
      avisar(
        enviados === lista.length
          ? `${plural(enviados, 'documento reenviado', 'documentos reenviados')} a ${paciente}.`
          : 'Se cortó la conexión a mitad del reenvío. Inténtelo cuando vuelva.'
      );
      pintarReenvio();
    });
    $('#form-certificado').addEventListener('change', () => {
      const reposo = $('#form-certificado').elements.tipo.value === 'reposo';
      for (const e of document.querySelectorAll('[data-solo-reposo]')) e.hidden = !reposo;
    });
    $('#form-orden').addEventListener('change', (e) => {
      if (e.target.name === 'tipo') pintarSugerencias();
    });
    $('#orden-examenes').addEventListener('input', pintarSugerencias);

    // Pestañas Emitir | Bitácora, con flechas como pide el patrón de pestañas.
    const pestanas = [$('#pestana-emitir'), $('#pestana-bitacora')];
    const elegir = (activa) => {
      for (const p of pestanas) {
        const si = p === activa;
        p.setAttribute('aria-selected', String(si));
        p.tabIndex = si ? 0 : -1;
        $(`#${p.getAttribute('aria-controls')}`).hidden = !si;
      }
      $('#documentos-cuerpo').scrollTop = 0;
    };
    for (const p of pestanas) {
      p.addEventListener('click', () => elegir(p));
      p.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        const otra = pestanas[(pestanas.indexOf(p) + 1) % pestanas.length];
        elegir(otra);
        otra.focus();
      });
    }
  }

  if (!esMedico) $('#imprimir-todos-paciente').addEventListener('click', () => imprimir(...documentos));

  $('#volver-docs').addEventListener('click', () => {
    cerrarDetalle();
    listaPropia.querySelector('button')?.focus();
  });

  pintar();
  actualizarVivo();

  return {
    documentos,
    bitacora,
    registrar,
    recibir,
    avisarReenvio,
    reenviar,
    actualizarVivo,
    limpiarInsignia,
    cerrarDetalle,
    borrar() {
      Docs.borrarTodo(almacen, salaId);
      documentos.length = 0;
      bitacora.length = 0;
      pintar();
    }
  };
}
