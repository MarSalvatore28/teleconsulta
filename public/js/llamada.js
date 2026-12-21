// Una conexión WebRTC entre médico y paciente con el patrón "perfect
// negotiation": cualquiera de los dos puede mandar una oferta cuando la
// necesita (compartir pantalla, reiniciar ICE) y, si chocan, el lado educado
// (el paciente) cede y el otro sigue.
//
// Para la primera negociación el médico ofrece y el paciente agrega sus
// pistas recién al recibir esa oferta. Así no hay choque al empezar, que es
// el momento en que más fácil se da.

const INTERVALO_CALIDAD_MS = 2000;
const ESPERA_ANTES_DE_REINICIAR_MS = 4000;

export class Llamada {
  #pc;
  #canal = null;
  #haciendoOferta = false;
  #ignorarOferta = false;
  #pistas;
  #emisores = { audio: null, video: null };
  #pistasAgregadas = false;
  #grupo = new MediaStream();
  #temporizadorCalidad = null;
  #temporizadorReinicio = null;
  #anterior = null;
  #cerrada = false;

  constructor({ iceServers, educado, pistaAudio = null, pistaVideo = null, enviarSenal, eventos = {} }) {
    this.educado = educado;
    // Una llamada ya cerrada no debe mandar nada que confunda a la siguiente.
    this.enviarSenal = (mensaje) => {
      if (!this.#cerrada) enviarSenal(mensaje);
    };
    this.eventos = eventos;
    this.#pistas = { audio: pistaAudio, video: pistaVideo };

    const pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
    this.#pc = pc;

    pc.addEventListener('track', ({ track, streams }) => {
      this.eventos.alPista?.(streams[0] ?? new MediaStream([track]), track);
    });

    pc.addEventListener('negotiationneeded', async () => {
      try {
        this.#haciendoOferta = true;
        await pc.setLocalDescription();
        this.enviarSenal({ tipo: pc.localDescription.type, sdp: pc.localDescription.sdp });
      } catch (e) {
        console.warn('No se pudo crear la oferta', e);
      } finally {
        this.#haciendoOferta = false;
      }
    });

    pc.addEventListener('icecandidate', ({ candidate }) => {
      if (candidate) this.enviarSenal({ tipo: 'candidate', candidate: candidate.toJSON() });
    });

    pc.addEventListener('connectionstatechange', () => this.#alCambiarEstado());
    pc.addEventListener('iceconnectionstatechange', () => this.#alCambiarEstado());

    if (!educado) this.#agregarPistas();
    this.#temporizadorCalidad = setInterval(() => this.#medirCalidad(), INTERVALO_CALIDAD_MS);
  }

  get estado() {
    return this.#pc.connectionState;
  }

  get canalAbierto() {
    return this.#canal?.readyState === 'open';
  }

  #agregarPistas() {
    if (this.#pistasAgregadas) return;
    this.#pistasAgregadas = true;
    const pc = this.#pc;

    for (const tipo of ['audio', 'video']) {
      const pista = this.#pistas[tipo];
      if (pista) {
        this.#emisores[tipo] = pc.addTrack(pista, this.#grupo);
      } else if (!this.educado) {
        // Sin cámara o sin micrófono igual se ofrece recibir lo del otro.
        pc.addTransceiver(tipo, { direction: 'recvonly' });
      }
    }

    // Canal acordado de antemano (mismo id en los dos lados), así ninguno
    // tiene que esperar a que el otro lo cree.
    this.#canal = pc.createDataChannel('consulta', { negotiated: true, id: 0 });
    this.#canal.addEventListener('open', () => this.eventos.alAbrirCanal?.());
    this.#canal.addEventListener('close', () => this.eventos.alCerrarCanal?.());
    this.#canal.addEventListener('message', (e) => {
      try {
        this.eventos.alDatos?.(JSON.parse(e.data));
      } catch {
        // mensaje mal formado: se ignora
      }
    });
  }

  async recibirSenal(mensaje) {
    const pc = this.#pc;
    try {
      if (mensaje.tipo === 'offer' || mensaje.tipo === 'answer') {
        const descripcion = { type: mensaje.tipo, sdp: mensaje.sdp };
        const choque = descripcion.type === 'offer' && (this.#haciendoOferta || pc.signalingState !== 'stable');
        this.#ignorarOferta = !this.educado && choque;
        if (this.#ignorarOferta) return;

        await pc.setRemoteDescription(descripcion);
        if (descripcion.type === 'offer') {
          // El paciente se suma a los transceptores que trae la oferta.
          this.#agregarPistas();
          await pc.setLocalDescription();
          this.enviarSenal({ tipo: pc.localDescription.type, sdp: pc.localDescription.sdp });
        }
      } else if (mensaje.tipo === 'candidate') {
        try {
          await pc.addIceCandidate(mensaje.candidate);
        } catch (e) {
          if (!this.#ignorarOferta) throw e;
        }
      }
    } catch (e) {
      if (!this.#cerrada) console.warn('Error al procesar la señal', mensaje.tipo, e);
    }
  }

  enviarDatos(objeto) {
    if (!this.canalAbierto) return false;
    try {
      this.#canal.send(JSON.stringify(objeto));
      return true;
    } catch {
      // mensaje demasiado grande o el canal se cerró en ese instante
      return false;
    }
  }

  cambiarAudio(pista) {
    return this.#cambiarPista('audio', pista);
  }

  // Cámara o pantalla: con replaceTrack no hace falta renegociar.
  cambiarVideo(pista) {
    return this.#cambiarPista('video', pista);
  }

  async #cambiarPista(tipo, pista) {
    this.#pistas[tipo] = pista;
    if (!this.#pistasAgregadas) return;
    const emisor = this.#emisores[tipo];
    if (emisor) {
      await emisor.replaceTrack(pista);
      return;
    }
    if (!pista) return;
    // No había pista de este tipo al empezar: se usa el transceptor que solo
    // recibía, o uno nuevo. Esto sí renegocia.
    const libre = this.#pc
      .getTransceivers()
      .find((t) => !t.stopped && !t.sender.track && t.receiver.track?.kind === tipo);
    if (libre) {
      await libre.sender.replaceTrack(pista);
      libre.sender.setStreams?.(this.#grupo);
      libre.direction = 'sendrecv';
      this.#emisores[tipo] = libre.sender;
    } else {
      this.#emisores[tipo] = this.#pc.addTrack(pista, this.#grupo);
    }
  }

  #alCambiarEstado() {
    const pc = this.#pc;
    const estado = pc.connectionState;
    this.eventos.alEstado?.(estado);

    // Reinicia ICE solo el médico; el paciente responde a esa oferta.
    if (this.educado) return;
    clearTimeout(this.#temporizadorReinicio);
    if (estado === 'failed') {
      this.#reiniciarIce();
    } else if (estado === 'disconnected' || pc.iceConnectionState === 'disconnected') {
      // A veces se recupera solo; si no, se reinicia ICE.
      this.#temporizadorReinicio = setTimeout(() => {
        if (pc.connectionState !== 'connected') this.#reiniciarIce();
      }, ESPERA_ANTES_DE_REINICIAR_MS);
    }
  }

  #reiniciarIce() {
    if (this.#cerrada) return;
    this.eventos.alReiniciar?.();
    // Dispara negotiationneeded con credenciales ICE nuevas.
    this.#pc.restartIce();
  }

  async #medirCalidad() {
    if (this.#cerrada || this.#pc.connectionState !== 'connected') return;
    let reporte;
    try {
      reporte = await this.#pc.getStats();
    } catch {
      return;
    }

    let par = null;
    let perdidos = 0;
    let recibidos = 0;
    let rttRemoto = null;
    const perdidaEnviada = [];
    reporte.forEach((r) => {
      if (r.type === 'transport' && r.selectedCandidatePairId) par = reporte.get(r.selectedCandidatePairId);
      if (!par && r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') par = r;
      if (r.type === 'inbound-rtp') {
        perdidos += r.packetsLost ?? 0;
        recibidos += r.packetsReceived ?? 0;
      }
      if (r.type === 'remote-inbound-rtp') {
        if (typeof r.roundTripTime === 'number') rttRemoto = r.roundTripTime;
        // Lo que el otro lado dejó de recibir de lo que mandamos (0 a 1, por informe RTCP).
        if (typeof r.fractionLost === 'number') perdidaEnviada.push(r.fractionLost * 100);
      }
    });

    // Por dónde va la llamada: directa, o por el servidor TURN si alguno de los dos lados usa un candidato «relay».
    const local = par && reporte.get(par.localCandidateId);
    const remoto = par && reporte.get(par.remoteCandidateId);
    const ruta = !local ? null : local.candidateType === 'relay' || remoto?.candidateType === 'relay' ? 'turn' : 'directa';

    const rttSeg = par?.currentRoundTripTime ?? rttRemoto;
    const rtt = typeof rttSeg === 'number' ? Math.round(rttSeg * 1000) : null;

    let perdida = 0;
    if (this.#anterior) {
      const dPerdidos = Math.max(0, perdidos - this.#anterior.perdidos);
      const dRecibidos = Math.max(0, recibidos - this.#anterior.recibidos);
      if (dPerdidos + dRecibidos > 0) perdida = (dPerdidos / (dPerdidos + dRecibidos)) * 100;
    }
    this.#anterior = { perdidos, recibidos };

    this.eventos.alCalidad?.({
      nivel: clasificarCalidad(rtt, perdida),
      rtt,
      perdida: Math.round(perdida * 10) / 10,
      perdidaEnviada: perdidaEnviada.length ? Math.round(Math.max(...perdidaEnviada) * 10) / 10 : null,
      ruta
    });
  }

  cerrar() {
    this.#cerrada = true;
    clearInterval(this.#temporizadorCalidad);
    clearTimeout(this.#temporizadorReinicio);
    try {
      this.#canal?.close();
    } catch {
      // ya estaba cerrado
    }
    this.#pc.close();
  }
}

export function clasificarCalidad(rtt, perdida) {
  if (rtt === null && !perdida) return 'ninguna';
  if ((rtt ?? 0) < 200 && perdida < 2) return 'buena';
  if ((rtt ?? 0) < 450 && perdida < 8) return 'regular';
  return 'debil';
}
