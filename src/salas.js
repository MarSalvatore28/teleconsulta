// Lógica de las salas de consulta. No sabe nada de WebSocket: recibe una
// "conexión" (cualquier objeto) y un mensaje ya validado, y devuelve qué hay
// que enviar a quién y qué conexiones hay que cerrar.

import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { Limitador } from './limitador.js';

// Sin i, l, o, 0 ni 1 para que el código se pueda dictar sin confusiones.
const ALFABETO = 'abcdefghjkmnpqrstuvwxyz23456789';
export const LARGO_ID = 10;

export const ERRORES = {
  sala_no_existe: 'La consulta no existe o ya terminó.',
  token_invalido: 'El enlace del médico no es válido para esta consulta.',
  sala_llena: 'Ya hay un paciente en la consulta.',
  espera_llena: 'La sala de espera está llena. Intenta de nuevo en unos minutos.',
  no_autorizado: 'No tienes permiso para hacer esto.',
  ya_en_sala: 'Esta conexión ya está dentro de una consulta.',
  paciente_no_encontrado: 'Esa persona ya no está en la sala de espera.',
  servidor_lleno: 'El servidor no admite más consultas por ahora. Intenta más tarde.',
  demasiadas_salas: 'Se crearon demasiadas consultas desde esta red. Espere unos minutos o termine las que ya no use.',
  sesion_reemplazada: 'Abriste esta consulta en otra pestaña o dispositivo.'
};

export function generarId(largo = LARGO_ID) {
  let id = '';
  while (id.length < largo) {
    for (const b of randomBytes(largo)) {
      // Se descartan los bytes altos para que todas las letras salgan con la misma probabilidad.
      if (b < 248 && id.length < largo) id += ALFABETO[b % ALFABETO.length];
    }
  }
  return id;
}

export function generarToken() {
  return randomBytes(24).toString('base64url');
}

function resumen(texto) {
  return createHash('sha256').update(String(texto)).digest();
}

// Identificador de la sesión del paciente admitido, para el médico: el mismo
// mientras el paciente vuelva con su clave, otro si entra una persona nueva.
// Se deriva de la clave con un prefijo propio, así no sirve para entrar.
function sesionDe(clave) {
  return createHash('sha256').update(`sesion-paciente:${clave}`).digest('hex').slice(0, 24);
}

function tokenValido(token, hashGuardado) {
  return timingSafeEqual(resumen(token), hashGuardado);
}

class Efectos {
  constructor() {
    this.enviar = [];
    this.cerrar = [];
  }

  a(conexion, mensaje) {
    if (conexion) this.enviar.push([conexion, mensaje]);
    return this;
  }

  error(conexion, codigo) {
    return this.a(conexion, { tipo: 'error', codigo, mensaje: ERRORES[codigo] ?? codigo });
  }
}

export class Salas {
  #salas = new Map();
  #conexiones = new Map();
  // Ritmo de creación de salas por IP: cubeta que se recarga despacio.
  #creacionesPorIp = new Map();

  constructor({
    inactividadMs = 30 * 60 * 1000,
    duracionMaximaMs = 8 * 60 * 60 * 1000,
    maxSalas = 500,
    maxEspera = 5,
    maxSalasPorIp = 20,
    creacionesPorHora = 30,
    reloj = Date.now,
    crearId = generarId,
    crearToken = generarToken,
    // Permiso para mandar las métricas de sus llamadas; null si no se usan.
    permisoMetricas = null
  } = {}) {
    this.inactividadMs = inactividadMs;
    this.duracionMaximaMs = duracionMaximaMs;
    this.maxSalas = maxSalas;
    this.maxEspera = maxEspera;
    this.maxSalasPorIp = maxSalasPorIp;
    this.creacionesPorHora = creacionesPorHora;
    this.reloj = reloj;
    this.crearId = crearId;
    this.crearToken = crearToken;
    this.permisoMetricas = permisoMetricas;
  }

  // Estado que sobrevive a un reinicio del servidor (por ejemplo, al publicar
  // una versión nueva): las salas con su médico y el paciente admitido, solo
  // con hashes de las claves. Las conexiones y la sala de espera no se guardan:
  // al reconectarse, el médico entra con su token y el paciente admitido con su
  // clave, directo a la llamada; quien esperaba vuelve a la sala de espera.
  exportar() {
    return {
      version: 1,
      salas: [...this.#salas.values()].map((s) => ({
        id: s.id,
        tokenHash: s.tokenHash.toString('hex'),
        nombreMedico: s.nombreMedico,
        nombrePaciente: s.nombrePaciente,
        creada: s.creada,
        ultimoUso: s.ultimoUso,
        claveAdmitidaHash: s.claveAdmitidaHash ? s.claveAdmitidaHash.toString('hex') : null,
        ip: s.ip
      }))
    };
  }

  // Carga lo exportado. Ignora lo que no tenga la forma esperada. Devuelve
  // cuántas salas recuperó.
  importar(datos) {
    if (!datos || datos.version !== 1 || !Array.isArray(datos.salas)) return 0;
    const hex = (v, largo) => typeof v === 'string' && v.length === largo && /^[0-9a-f]+$/.test(v);
    const ahora = this.reloj();
    let cargadas = 0;
    for (const s of datos.salas) {
      if (!s || typeof s.id !== 'string' || !/^[a-z0-9]{10}$/.test(s.id) || this.#salas.has(s.id)) continue;
      if (!hex(s.tokenHash, 64) || (s.claveAdmitidaHash !== null && !hex(s.claveAdmitidaHash, 64))) continue;
      if (!Number.isFinite(s.creada) || ahora - s.creada >= this.duracionMaximaMs) continue;
      if (this.#salas.size >= this.maxSalas) break;
      this.#salas.set(s.id, {
        id: s.id,
        tokenHash: Buffer.from(s.tokenHash, 'hex'),
        nombreMedico: String(s.nombreMedico ?? '').slice(0, 60),
        nombrePaciente: String(s.nombrePaciente ?? '').slice(0, 60),
        creada: s.creada,
        // Se cuenta desde ahora: los dos tienen tiempo de volver a conectarse.
        ultimoUso: ahora,
        medico: null,
        paciente: null,
        claveAdmitidaHash: s.claveAdmitidaHash ? Buffer.from(s.claveAdmitidaHash, 'hex') : null,
        espera: new Map(),
        ip: typeof s.ip === 'string' ? s.ip : null
      });
      cargadas += 1;
    }
    return cargadas;
  }

  get totalSalas() {
    return this.#salas.size;
  }

  get totalConexiones() {
    return this.#conexiones.size;
  }

  existe(id) {
    return this.#salas.has(id);
  }

  // Copia de solo lectura del estado de una sala, para pruebas y monitoreo.
  estado(id) {
    const sala = this.#salas.get(id);
    if (!sala) return null;
    return {
      id: sala.id,
      nombreMedico: sala.nombreMedico,
      nombrePaciente: sala.nombrePaciente,
      medicoConectado: Boolean(sala.medico),
      paciente: sala.paciente ? sala.paciente.nombre : null,
      espera: this.#listaEspera(sala)
    };
  }

  // origen.ip es la dirección de quien manda el mensaje (la pone el servidor);
  // sin ella no se aplican los límites por IP.
  procesar(conexion, mensaje, origen = {}) {
    const efectos = new Efectos();
    const manejador = this.#manejadores[mensaje.tipo];
    if (!manejador) return efectos.error(conexion, 'no_autorizado');
    manejador.call(this, conexion, mensaje, efectos, origen);
    return efectos;
  }

  // La conexión se cerró sin avisar (se cerró la pestaña o se cayó la red).
  desconectar(conexion) {
    const efectos = new Efectos();
    const datos = this.#conexiones.get(conexion);
    if (!datos) return efectos;
    this.#conexiones.delete(conexion);
    const sala = this.#salas.get(datos.salaId);
    if (!sala) return efectos;
    sala.ultimoUso = this.reloj();

    if (datos.rol === 'medico' && sala.medico === conexion) {
      sala.medico = null;
      efectos.a(sala.paciente?.conexion, { tipo: 'medico_desconectado' });
    } else if (sala.paciente?.conexion === conexion) {
      // Se guarda la clave del paciente para que vuelva a entrar directo si se reconecta.
      const nombre = sala.paciente.nombre;
      sala.paciente = null;
      efectos.a(sala.medico, { tipo: 'paciente_desconectado', nombre });
    } else if (sala.espera.has(datos.pacienteId)) {
      sala.espera.delete(datos.pacienteId);
      efectos.a(sala.medico, { tipo: 'espera', lista: this.#listaEspera(sala) });
    }
    if (datos.rol === 'medico') {
      for (const p of sala.espera.values()) efectos.a(p.conexion, { tipo: 'medico_desconectado' });
    }
    return efectos;
  }

  // Borra las salas vacías que pasaron el tiempo de inactividad y las que
  // superaron la duración máxima, aunque tengan gente.
  limpiar() {
    const efectos = new Efectos();
    const ahora = this.reloj();
    for (const sala of this.#salas.values()) {
      const vacia = !sala.medico && !sala.paciente && sala.espera.size === 0;
      const inactiva = vacia && ahora - sala.ultimoUso >= this.inactividadMs;
      const muyLarga = ahora - sala.creada >= this.duracionMaximaMs;
      if (inactiva || muyLarga) this.#finalizar(sala, efectos, 'vencida');
    }
    // Las cubetas llenas ya no limitan nada: se olvidan para no acumular IPs.
    for (const [ip, limitador] of this.#creacionesPorIp) {
      if (limitador.lleno()) this.#creacionesPorIp.delete(ip);
    }
    return efectos;
  }

  #puedeCrear(ip) {
    let abiertas = 0;
    for (const sala of this.#salas.values()) if (sala.ip === ip) abiertas += 1;
    if (abiertas >= this.maxSalasPorIp) return false;
    let limitador = this.#creacionesPorIp.get(ip);
    if (!limitador) {
      limitador = new Limitador({ capacidad: this.creacionesPorHora, porSegundo: this.creacionesPorHora / 3600, reloj: this.reloj });
      this.#creacionesPorIp.set(ip, limitador);
    }
    return limitador.permitir();
  }

  #listaEspera(sala) {
    return [...sala.espera.values()].map(({ id, nombre, desde, consentimiento }) => ({ id, nombre, desde, consentimiento }));
  }

  #datosDe(conexion) {
    const datos = this.#conexiones.get(conexion);
    if (!datos) return null;
    const sala = this.#salas.get(datos.salaId);
    if (!sala) return null;
    sala.ultimoUso = this.reloj();
    return { datos, sala };
  }

  #otroParticipante(sala, conexion) {
    if (sala.medico === conexion) return sala.paciente?.conexion ?? null;
    if (sala.paciente?.conexion === conexion) return sala.medico;
    return null;
  }

  #avisarParListo(sala, efectos) {
    if (!sala.medico || !sala.paciente) return;
    efectos.a(sala.medico, { tipo: 'par_listo', educado: false, nombre: sala.paciente.nombre });
    efectos.a(sala.paciente.conexion, { tipo: 'par_listo', educado: true, nombre: sala.nombreMedico });
  }

  #admitirPaciente(sala, paciente, efectos) {
    sala.paciente = paciente;
    // Solo el hash: así tampoco queda la clave en el respaldo en disco.
    sala.claveAdmitidaHash = resumen(paciente.clave);
    this.#conexiones.set(paciente.conexion, { salaId: sala.id, rol: 'paciente', pacienteId: paciente.id });
    efectos.a(paciente.conexion, {
      tipo: 'admitido',
      nombreMedico: sala.nombreMedico,
      clave: paciente.clave
    });
    efectos.a(sala.medico, { tipo: 'paciente_admitido', id: paciente.id, nombre: paciente.nombre, sesion: sesionDe(paciente.clave) });
    this.#avisarParListo(sala, efectos);
  }

  #finalizar(sala, efectos, motivo) {
    const conexiones = [sala.medico, sala.paciente?.conexion, ...[...sala.espera.values()].map((p) => p.conexion)];
    for (const conexion of conexiones) {
      if (!conexion) continue;
      this.#conexiones.delete(conexion);
      efectos.a(conexion, { tipo: 'finalizada', motivo });
      if (motivo === 'vencida') efectos.cerrar.push(conexion);
    }
    this.#salas.delete(sala.id);
  }

  #manejadores = {
    crear(conexion, m, efectos, { ip } = {}) {
      if (this.#salas.size >= this.maxSalas) return efectos.error(conexion, 'servidor_lleno');
      if (ip && !this.#puedeCrear(ip)) return efectos.error(conexion, 'demasiadas_salas');
      let id = this.crearId();
      while (this.#salas.has(id)) id = this.crearId();
      const token = this.crearToken();
      const ahora = this.reloj();
      this.#salas.set(id, {
        id,
        tokenHash: resumen(token),
        nombreMedico: m.nombreMedico,
        nombrePaciente: m.nombrePaciente ?? '',
        creada: ahora,
        ultimoUso: ahora,
        medico: null,
        paciente: null,
        claveAdmitidaHash: null,
        espera: new Map(),
        ip: ip ?? null
      });
      efectos.a(conexion, { tipo: 'creada', sala: id, token });
    },

    consultar(conexion, m, efectos) {
      const sala = this.#salas.get(m.sala);
      if (!sala) return efectos.error(conexion, 'sala_no_existe');
      efectos.a(conexion, {
        tipo: 'sala',
        nombreMedico: sala.nombreMedico,
        nombrePaciente: sala.nombrePaciente
      });
    },

    entrar_medico(conexion, m, efectos) {
      if (this.#conexiones.has(conexion)) return efectos.error(conexion, 'ya_en_sala');
      const sala = this.#salas.get(m.sala);
      if (!sala) return efectos.error(conexion, 'sala_no_existe');
      if (!tokenValido(m.token, sala.tokenHash)) return efectos.error(conexion, 'token_invalido');

      if (sala.medico) {
        const anterior = sala.medico;
        this.#conexiones.delete(anterior);
        efectos.error(anterior, 'sesion_reemplazada');
        efectos.cerrar.push(anterior);
      }
      sala.medico = conexion;
      sala.ultimoUso = this.reloj();
      this.#conexiones.set(conexion, { salaId: sala.id, rol: 'medico' });

      efectos.a(conexion, {
        tipo: 'bienvenida',
        rol: 'medico',
        sala: sala.id,
        nombreMedico: sala.nombreMedico,
        nombrePaciente: sala.nombrePaciente,
        paciente: sala.paciente ? { id: sala.paciente.id, nombre: sala.paciente.nombre, sesion: sesionDe(sala.paciente.clave) } : null,
        espera: this.#listaEspera(sala),
        ...(this.permisoMetricas ? { metricas: this.permisoMetricas(sala.id) } : {})
      });
      efectos.a(sala.paciente?.conexion, { tipo: 'medico_conectado' });
      for (const p of sala.espera.values()) efectos.a(p.conexion, { tipo: 'medico_conectado' });
      this.#avisarParListo(sala, efectos);
    },

    entrar_paciente(conexion, m, efectos) {
      if (this.#conexiones.has(conexion)) return efectos.error(conexion, 'ya_en_sala');
      const sala = this.#salas.get(m.sala);
      if (!sala) return efectos.error(conexion, 'sala_no_existe');
      sala.ultimoUso = this.reloj();

      // Paciente ya admitido que vuelve después de perder la conexión.
      if (m.clave && sala.claveAdmitidaHash && tokenValido(m.clave, sala.claveAdmitidaHash)) {
        if (sala.paciente) {
          const anterior = sala.paciente.conexion;
          this.#conexiones.delete(anterior);
          efectos.error(anterior, 'sesion_reemplazada');
          efectos.cerrar.push(anterior);
        }
        const id = sala.paciente?.id ?? this.crearId();
        this.#admitirPaciente(sala, { id, nombre: m.nombre, clave: m.clave, conexion, desde: this.reloj(), consentimiento: m.consentimiento ?? null }, efectos);
        return;
      }

      if (sala.espera.size >= this.maxEspera) return efectos.error(conexion, 'espera_llena');
      const paciente = {
        id: this.crearId(),
        nombre: m.nombre,
        clave: this.crearToken(),
        conexion,
        desde: this.reloj(),
        consentimiento: m.consentimiento ?? null
      };
      sala.espera.set(paciente.id, paciente);
      this.#conexiones.set(conexion, { salaId: sala.id, rol: 'espera', pacienteId: paciente.id });
      efectos.a(conexion, {
        tipo: 'en_espera',
        nombreMedico: sala.nombreMedico,
        medicoConectado: Boolean(sala.medico),
        clave: paciente.clave
      });
      efectos.a(sala.medico, { tipo: 'espera', lista: this.#listaEspera(sala) });
    },

    admitir(conexion, m, efectos) {
      const actual = this.#datosDe(conexion);
      if (!actual || actual.datos.rol !== 'medico') return efectos.error(conexion, 'no_autorizado');
      const { sala } = actual;
      if (sala.paciente) return efectos.error(conexion, 'sala_llena');
      const paciente = sala.espera.get(m.id);
      if (!paciente) return efectos.error(conexion, 'paciente_no_encontrado');
      sala.espera.delete(m.id);
      this.#admitirPaciente(sala, paciente, efectos);
      efectos.a(conexion, { tipo: 'espera', lista: this.#listaEspera(sala) });
    },

    rechazar(conexion, m, efectos) {
      const actual = this.#datosDe(conexion);
      if (!actual || actual.datos.rol !== 'medico') return efectos.error(conexion, 'no_autorizado');
      const { sala } = actual;
      const paciente = sala.espera.get(m.id);
      if (!paciente) return efectos.error(conexion, 'paciente_no_encontrado');
      sala.espera.delete(m.id);
      this.#conexiones.delete(paciente.conexion);
      efectos.a(paciente.conexion, { tipo: 'rechazado' });
      efectos.cerrar.push(paciente.conexion);
      efectos.a(conexion, { tipo: 'espera', lista: this.#listaEspera(sala) });
    },

    // offer, answer y candidate se reenvían tal cual, pero solo entre el
    // médico y el paciente admitido de la misma sala.
    offer(conexion, m, efectos) {
      this.#reenviar(conexion, { tipo: 'offer', sdp: m.sdp }, efectos);
    },

    answer(conexion, m, efectos) {
      this.#reenviar(conexion, { tipo: 'answer', sdp: m.sdp }, efectos);
    },

    candidate(conexion, m, efectos) {
      this.#reenviar(conexion, { tipo: 'candidate', candidate: m.candidate }, efectos);
    },

    colgar(conexion, m, efectos) {
      const actual = this.#datosDe(conexion);
      if (!actual) return efectos.error(conexion, 'no_autorizado');
      const { datos, sala } = actual;

      if (datos.rol === 'medico') {
        this.#finalizar(sala, efectos, 'medico_colgo');
        return;
      }

      this.#conexiones.delete(conexion);
      if (sala.paciente?.conexion === conexion) {
        const nombre = sala.paciente.nombre;
        sala.paciente = null;
        sala.claveAdmitidaHash = null;
        efectos.a(sala.medico, { tipo: 'paciente_salio', nombre });
      } else if (sala.espera.has(datos.pacienteId)) {
        sala.espera.delete(datos.pacienteId);
        efectos.a(sala.medico, { tipo: 'espera', lista: this.#listaEspera(sala) });
      }
      efectos.a(conexion, { tipo: 'saliste' });
    }
  };

  #reenviar(conexion, mensaje, efectos) {
    const actual = this.#datosDe(conexion);
    if (!actual) return efectos.error(conexion, 'no_autorizado');
    const { datos, sala } = actual;
    const admitido = datos.rol === 'medico' || sala.paciente?.conexion === conexion;
    if (!admitido) return efectos.error(conexion, 'no_autorizado');
    // Si el otro todavía no está, la señal se descarta: al llegar, los dos
    // reciben par_listo y negocian desde cero.
    efectos.a(this.#otroParticipante(sala, conexion), mensaje);
  }
}
