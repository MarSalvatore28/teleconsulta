// Elegir cámara, micrófono y parlante. El cambio se aplica al momento, también
// en plena llamada, y se recuerda en este navegador para la próxima vez.

import { $ } from './util.js';
import {
  pedirPista,
  listarDispositivos,
  guardarPreferido,
  preferidoVigente,
  medirNivel,
  puedeElegirParlante
} from './medios.js';

const NOMBRES = { video: 'Cámara', audio: 'Micrófono', parlante: 'Parlante' };
// Los mensajes de medios.js piden pulsar «Reintentar»; aquí no hay ese botón.
const MOTIVOS = {
  permiso: 'El navegador no dio permiso para usar ese dispositivo.',
  ocupado: 'Ese dispositivo lo está usando otra aplicación.',
  sin_dispositivo: 'Ese dispositivo ya no está conectado.',
  otro: 'No se pudo abrir ese dispositivo.'
};
const SELECTORES = { video: '#elegir-camara', audio: '#elegir-microfono', parlante: '#elegir-parlante' };

// stream(): el MediaStream actual de cámara y micrófono.
// reemplazar(tipo, pista): pone la pista nueva (o null) en lugar de la anterior.
// salidas(): elementos de audio o video cuyo sonido va al parlante elegido.
export function prepararDispositivos({ stream, reemplazar, salidas }) {
  const dialogo = $('#dialogo-dispositivos');
  const error = $('#error-dispositivos');
  let detenerMedidor = () => {};

  const pistaDe = (tipo) => (tipo === 'audio' ? stream()?.getAudioTracks()[0] : stream()?.getVideoTracks()[0]) ?? null;

  function mostrarError(texto) {
    error.textContent = texto;
    error.hidden = !texto;
  }

  function medir() {
    detenerMedidor();
    detenerMedidor = medirNivel(stream(), $('#dispositivos-nivel'));
  }

  async function rellenar() {
    const lista = await listarDispositivos();
    for (const tipo of ['video', 'audio', 'parlante']) {
      const select = $(SELECTORES[tipo]);
      // Si la cámara o el micrófono todavía se están abriendo, se muestra lo guardado.
      const actual = (tipo === 'parlante' ? null : pistaDe(tipo)?.getSettings().deviceId) ?? (await preferidoVigente(tipo, lista));
      select.replaceChildren(
        ...lista[tipo].map((d, i) => {
          const opcion = document.createElement('option');
          opcion.value = d.deviceId;
          opcion.textContent = d.label || `${NOMBRES[tipo]} ${i + 1}`;
          return opcion;
        })
      );
      if (!lista[tipo].length) {
        const opcion = document.createElement('option');
        opcion.textContent = tipo === 'parlante' ? 'El del equipo' : 'No hay ninguno disponible';
        select.append(opcion);
      }
      if (actual && lista[tipo].some((d) => d.deviceId === actual)) select.value = actual;
      select.disabled = lista[tipo].length < 2;
    }
    const conParlante = puedeElegirParlante && lista.parlante.length > 0;
    $('#elegir-parlante').disabled = !conParlante || lista.parlante.length < 2;
    $('#parlante-sistema').hidden = conParlante;
  }

  async function cambiar(tipo, id) {
    mostrarError('');
    const vieja = pistaDe(tipo);
    const idViejo = vieja?.getSettings().deviceId;
    if (idViejo === id) return;
    const select = $(SELECTORES[tipo]);
    select.disabled = true;
    // En muchos celulares no se pueden abrir dos cámaras a la vez: primero se suelta la actual.
    vieja?.stop();
    try {
      const pista = await pedirPista(tipo, id);
      guardarPreferido(tipo, id, pista.label);
      await reemplazar(tipo, pista);
    } catch (e) {
      mostrarError(`${MOTIVOS[e.codigo] ?? MOTIVOS.otro} Se dejó el que estaba.`);
      const repuesta = idViejo ? await pedirPista(tipo, idViejo).catch(() => null) : null;
      await reemplazar(tipo, repuesta);
    }
    await rellenar();
    if (tipo === 'audio' && dialogo.open) medir();
  }

  async function ponerParlante(id) {
    if (!puedeElegirParlante || !id) return true;
    const resultados = await Promise.all(salidas().map((el) => el.setSinkId(id).then(() => true, () => false)));
    return resultados.every(Boolean);
  }

  // Dos notas cortas por el parlante elegido, para saber si se oye.
  async function probarParlante() {
    const Contexto = window.AudioContext ?? window.webkitAudioContext;
    if (!Contexto) return;
    const contexto = new Contexto();
    const volumen = contexto.createGain();
    const ahora = contexto.currentTime;
    for (const [i, frecuencia] of [523, 659].entries()) {
      const nota = contexto.createOscillator();
      const envolvente = contexto.createGain();
      const inicio = ahora + i * 0.28;
      nota.frequency.value = frecuencia;
      envolvente.gain.setValueAtTime(0.0001, inicio);
      envolvente.gain.exponentialRampToValueAtTime(0.25, inicio + 0.03);
      envolvente.gain.exponentialRampToValueAtTime(0.0001, inicio + 0.5);
      nota.connect(envolvente).connect(volumen);
      nota.start(inicio);
      nota.stop(inicio + 0.55);
    }
    const id = $('#elegir-parlante').value;
    if (puedeElegirParlante && id) {
      const destino = contexto.createMediaStreamDestination();
      volumen.connect(destino);
      const audio = new Audio();
      audio.srcObject = destino.stream;
      await audio.setSinkId(id).catch(() => {});
      await audio.play().catch(() => {});
    } else {
      volumen.connect(contexto.destination);
    }
    setTimeout(() => contexto.close().catch(() => {}), 1200);
  }

  $('#elegir-camara').addEventListener('change', (e) => cambiar('video', e.target.value));
  $('#elegir-microfono').addEventListener('change', (e) => cambiar('audio', e.target.value));
  $('#elegir-parlante').addEventListener('change', async (e) => {
    mostrarError('');
    const ok = await ponerParlante(e.target.value);
    if (ok) guardarPreferido('parlante', e.target.value, e.target.selectedOptions[0]?.textContent ?? '');
    else mostrarError('Este navegador no dejó cambiar el parlante. Elíjalo en la configuración de sonido del equipo.');
  });
  $('#probar-parlante').addEventListener('click', probarParlante);

  dialogo.addEventListener('close', () => {
    detenerMedidor();
    detenerMedidor = () => {};
  });

  navigator.mediaDevices?.addEventListener?.('devicechange', () => {
    if (dialogo.open) rellenar();
  });

  return {
    async abrir() {
      mostrarError('');
      await rellenar();
      dialogo.showModal();
      medir();
    },
    // Al cargar: el sonido del otro sale por el parlante que se eligió la última vez.
    // Cuando por fin se abren la cámara y el micrófono con el diálogo ya abierto.
    alListos() {
      if (!dialogo.open) return;
      rellenar();
      medir();
    },
    async aplicarParlanteGuardado() {
      return ponerParlante(await preferidoVigente('parlante').catch(() => null));
    }
  };
}
