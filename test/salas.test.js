import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Salas, generarId, generarToken } from '../src/salas.js';

// Las conexiones son objetos cualquiera: la lógica no depende de ws.
const conexion = (nombre) => ({ nombre });

// Mensajes que recibió una conexión en un resultado.
const para = (efectos, con) => efectos.enviar.filter(([c]) => c === con).map(([, m]) => m);
const tipos = (efectos, con) => para(efectos, con).map((m) => m.tipo);

function preparar(opciones = {}) {
  let ahora = 1_000_000;
  const salas = new Salas({ reloj: () => ahora, ...opciones });
  const avanzar = (ms) => {
    ahora += ms;
  };
  return { salas, avanzar };
}

function crearSala(salas, nombrePaciente = 'Rosa Quimís') {
  const creador = conexion('creador');
  const r = salas.procesar(creador, { tipo: 'crear', nombreMedico: 'Dra. Paula Andrade', nombrePaciente });
  const [creada] = para(r, creador);
  return creada;
}

function salaConMedico(salas) {
  const { sala, token } = crearSala(salas);
  const medico = conexion('medico');
  salas.procesar(medico, { tipo: 'entrar_medico', sala, token });
  return { sala, token, medico };
}

function pacienteEsperando(salas, sala, nombre = 'Rosa Quimís') {
  const paciente = conexion(nombre);
  const r = salas.procesar(paciente, { tipo: 'entrar_paciente', sala, nombre });
  const enEspera = para(r, paciente)[0];
  const id = salas.estado(sala).espera.find((p) => p.nombre === nombre)?.id;
  return { paciente, id, clave: enEspera.clave, r };
}

describe('crear', () => {
  test('crea una sala con id corto y token de médico', () => {
    const { salas } = preparar();
    const creada = crearSala(salas);
    assert.equal(creada.tipo, 'creada');
    assert.match(creada.sala, /^[a-z0-9]{10}$/);
    assert.ok(creada.token.length >= 32);
    assert.equal(salas.totalSalas, 1);
    assert.equal(salas.estado(creada.sala).nombreMedico, 'Dra. Paula Andrade');
  });

  test('no pasa del máximo de salas', () => {
    const { salas } = preparar({ maxSalas: 2 });
    crearSala(salas);
    crearSala(salas);
    const con = conexion('x');
    const r = salas.procesar(con, { tipo: 'crear', nombreMedico: 'Dr. Luis Mera' });
    assert.equal(para(r, con)[0].codigo, 'servidor_lleno');
  });

  test('los ids y tokens no se repiten', () => {
    const ids = new Set(Array.from({ length: 500 }, () => generarId()));
    const tokens = new Set(Array.from({ length: 500 }, () => generarToken()));
    assert.equal(ids.size, 500);
    assert.equal(tokens.size, 500);
    for (const id of ids) assert.doesNotMatch(id, /[ilo01]/);
  });
});

describe('unirse', () => {
  test('el médico entra con su token y recibe la bienvenida', () => {
    const { salas } = preparar();
    const { sala, token } = crearSala(salas);
    const medico = conexion('medico');
    const r = salas.procesar(medico, { tipo: 'entrar_medico', sala, token });
    const [bienvenida] = para(r, medico);
    assert.equal(bienvenida.tipo, 'bienvenida');
    assert.equal(bienvenida.nombrePaciente, 'Rosa Quimís');
    assert.deepEqual(bienvenida.espera, []);
    assert.equal(salas.estado(sala).medicoConectado, true);
  });

  test('un token de médico inválido no deja entrar', () => {
    const { salas } = preparar();
    const { sala } = crearSala(salas);
    const intruso = conexion('intruso');
    const r = salas.procesar(intruso, { tipo: 'entrar_medico', sala, token: generarToken() });
    assert.equal(para(r, intruso)[0].codigo, 'token_invalido');
    assert.equal(salas.estado(sala).medicoConectado, false);
  });

  test('el token de una sala no sirve para otra', () => {
    const { salas } = preparar();
    const a = crearSala(salas);
    const b = crearSala(salas);
    const con = conexion('medico');
    const r = salas.procesar(con, { tipo: 'entrar_medico', sala: b.sala, token: a.token });
    assert.equal(para(r, con)[0].codigo, 'token_invalido');
  });

  test('una sala que no existe devuelve error', () => {
    const { salas } = preparar();
    const con = conexion('x');
    const r = salas.procesar(con, { tipo: 'entrar_paciente', sala: 'abcdefghjk', nombre: 'Ana' });
    assert.equal(para(r, con)[0].codigo, 'sala_no_existe');
    const r2 = salas.procesar(con, { tipo: 'consultar', sala: 'abcdefghjk' });
    assert.equal(para(r2, con)[0].codigo, 'sala_no_existe');
  });

  test('si el médico abre otra pestaña, la anterior se cierra', () => {
    const { salas } = preparar();
    const { sala, token, medico } = salaConMedico(salas);
    const otra = conexion('medico 2');
    const r = salas.procesar(otra, { tipo: 'entrar_medico', sala, token });
    assert.equal(para(r, medico)[0].codigo, 'sesion_reemplazada');
    assert.ok(r.cerrar.includes(medico));
    assert.equal(tipos(r, otra)[0], 'bienvenida');
  });

  test('consultar devuelve los nombres sin datos secretos', () => {
    const { salas } = preparar();
    const { sala } = crearSala(salas);
    const con = conexion('x');
    const [info] = para(salas.procesar(con, { tipo: 'consultar', sala }), con);
    assert.deepEqual(info, { tipo: 'sala', nombreMedico: 'Dra. Paula Andrade', nombrePaciente: 'Rosa Quimís' });
  });
});

describe('sala de espera', () => {
  test('el paciente queda esperando y el médico ve la lista', () => {
    const { salas } = preparar();
    const { sala, medico } = salaConMedico(salas);
    const { paciente, r } = pacienteEsperando(salas, sala);
    assert.equal(tipos(r, paciente)[0], 'en_espera');
    const [aviso] = para(r, medico);
    assert.equal(aviso.tipo, 'espera');
    assert.equal(aviso.lista.length, 1);
    assert.equal(aviso.lista[0].nombre, 'Rosa Quimís');
    assert.equal(salas.estado(sala).paciente, null);
  });

  test('el paciente puede esperar aunque el médico no haya llegado', () => {
    const { salas } = preparar();
    const { sala, token } = crearSala(salas);
    const { r, paciente } = pacienteEsperando(salas, sala);
    assert.equal(para(r, paciente)[0].medicoConectado, false);

    const medico = conexion('medico');
    const r2 = salas.procesar(medico, { tipo: 'entrar_medico', sala, token });
    assert.equal(para(r2, medico)[0].espera.length, 1);
    assert.deepEqual(tipos(r2, paciente), ['medico_conectado']);
  });

  test('la sala de espera tiene un límite', () => {
    const { salas } = preparar({ maxEspera: 2 });
    const { sala } = salaConMedico(salas);
    pacienteEsperando(salas, sala, 'Uno');
    pacienteEsperando(salas, sala, 'Dos');
    const tercero = conexion('tres');
    const r = salas.procesar(tercero, { tipo: 'entrar_paciente', sala, nombre: 'Tres' });
    assert.equal(para(r, tercero)[0].codigo, 'espera_llena');
  });

  test('si el paciente cierra la pestaña sale de la lista', () => {
    const { salas } = preparar();
    const { sala, medico } = salaConMedico(salas);
    const { paciente } = pacienteEsperando(salas, sala);
    const r = salas.desconectar(paciente);
    assert.deepEqual(para(r, medico)[0], { tipo: 'espera', lista: [] });
  });
});

describe('admitir y rechazar', () => {
  test('el médico admite y los dos reciben par_listo', () => {
    const { salas } = preparar();
    const { sala, medico } = salaConMedico(salas);
    const { paciente, id } = pacienteEsperando(salas, sala);
    const r = salas.procesar(medico, { tipo: 'admitir', id });

    assert.deepEqual(tipos(r, paciente), ['admitido', 'par_listo']);
    assert.deepEqual(tipos(r, medico), ['paciente_admitido', 'par_listo', 'espera']);
    const listoMedico = para(r, medico).find((m) => m.tipo === 'par_listo');
    const listoPaciente = para(r, paciente).find((m) => m.tipo === 'par_listo');
    assert.equal(listoMedico.educado, false);
    assert.equal(listoPaciente.educado, true);
    assert.equal(salas.estado(sala).paciente, 'Rosa Quimís');
  });

  test('el médico rechaza y el paciente queda fuera', () => {
    const { salas } = preparar();
    const { sala, medico } = salaConMedico(salas);
    const { paciente, id } = pacienteEsperando(salas, sala);
    const r = salas.procesar(medico, { tipo: 'rechazar', id });
    assert.deepEqual(tipos(r, paciente), ['rechazado']);
    assert.ok(r.cerrar.includes(paciente));
    assert.deepEqual(salas.estado(sala).espera, []);

    // Ya no puede mandar señales.
    const r2 = salas.procesar(paciente, { tipo: 'offer', sdp: 'v=0' });
    assert.equal(para(r2, paciente)[0].codigo, 'no_autorizado');
  });

  test('solo el médico puede admitir', () => {
    const { salas } = preparar();
    const { sala } = salaConMedico(salas);
    const a = pacienteEsperando(salas, sala, 'Ana');
    const b = pacienteEsperando(salas, sala, 'Beto');
    const r = salas.procesar(a.paciente, { tipo: 'admitir', id: a.id });
    assert.equal(para(r, a.paciente)[0].codigo, 'no_autorizado');
    const r2 = salas.procesar(b.paciente, { tipo: 'rechazar', id: a.id });
    assert.equal(para(r2, b.paciente)[0].codigo, 'no_autorizado');
  });

  test('admitir a alguien que ya no está da error', () => {
    const { salas } = preparar();
    const { medico } = salaConMedico(salas);
    const r = salas.procesar(medico, { tipo: 'admitir', id: 'zzzzzzzzzz' });
    assert.equal(para(r, medico)[0].codigo, 'paciente_no_encontrado');
  });

  test('sala llena: no se admite un segundo paciente', () => {
    const { salas } = preparar();
    const { sala, medico } = salaConMedico(salas);
    const a = pacienteEsperando(salas, sala, 'Ana');
    const b = pacienteEsperando(salas, sala, 'Beto');
    salas.procesar(medico, { tipo: 'admitir', id: a.id });
    const r = salas.procesar(medico, { tipo: 'admitir', id: b.id });
    assert.equal(para(r, medico)[0].codigo, 'sala_llena');
    assert.equal(salas.estado(sala).paciente, 'Ana');
    assert.equal(salas.estado(sala).espera.length, 1);
  });
});

describe('señales', () => {
  function enLlamada() {
    const ctx = preparar();
    const { sala, medico } = salaConMedico(ctx.salas);
    const p = pacienteEsperando(ctx.salas, sala);
    ctx.salas.procesar(medico, { tipo: 'admitir', id: p.id });
    return { ...ctx, sala, medico, ...p };
  }

  test('offer, answer y candidate van solo al otro participante', () => {
    const { salas, medico, paciente, sala } = enLlamada();
    const curioso = pacienteEsperando(salas, sala, 'Curioso').paciente;

    const r1 = salas.procesar(medico, { tipo: 'offer', sdp: 'v=0 oferta' });
    assert.deepEqual(r1.enviar, [[paciente, { tipo: 'offer', sdp: 'v=0 oferta' }]]);

    const r2 = salas.procesar(paciente, { tipo: 'answer', sdp: 'v=0 respuesta' });
    assert.deepEqual(r2.enviar, [[medico, { tipo: 'answer', sdp: 'v=0 respuesta' }]]);

    const candidate = { candidate: 'candidate:1 1 udp 1 10.0.0.1 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 };
    const r3 = salas.procesar(paciente, { tipo: 'candidate', candidate });
    assert.deepEqual(r3.enviar, [[medico, { tipo: 'candidate', candidate }]]);

    const r4 = salas.procesar(curioso, { tipo: 'offer', sdp: 'v=0 intruso' });
    assert.deepEqual(r4.enviar.map(([c, m]) => [c, m.codigo]), [[curioso, 'no_autorizado']]);
  });

  test('una conexión sin sala no puede mandar señales', () => {
    const { salas } = preparar();
    const suelto = conexion('suelto');
    const r = salas.procesar(suelto, { tipo: 'candidate', candidate: { candidate: '' } });
    assert.equal(para(r, suelto)[0].codigo, 'no_autorizado');
  });

  test('el paciente que se reconecta con su clave vuelve directo a la llamada', () => {
    const { salas, medico, sala, paciente, clave } = enLlamada();
    const r = salas.desconectar(paciente);
    assert.deepEqual(tipos(r, medico), ['paciente_desconectado']);

    const nuevo = conexion('paciente otra vez');
    const r2 = salas.procesar(nuevo, { tipo: 'entrar_paciente', sala, nombre: 'Rosa Quimís', clave });
    assert.deepEqual(tipos(r2, nuevo), ['admitido', 'par_listo']);
    assert.ok(tipos(r2, medico).includes('par_listo'));
  });

  test('la sesión del paciente se mantiene al reconectar y cambia con otra persona del mismo nombre', () => {
    const { salas } = preparar();
    const { sala, token, medico } = salaConMedico(salas);
    const sesionEn = (r, con = medico) => para(r, con).find((m) => m.tipo === 'paciente_admitido')?.sesion;

    const rosa = pacienteEsperando(salas, sala);
    const sesion = sesionEn(salas.procesar(medico, { tipo: 'admitir', id: rosa.id }));
    assert.match(sesion, /^[a-f0-9]{24}$/);
    assert.ok(!sesion.includes(rosa.clave) && !rosa.clave.includes(sesion));

    // Se le cae el internet y vuelve con su clave: la misma sesión.
    salas.desconectar(rosa.paciente);
    const vuelve = conexion('Rosa otra vez');
    assert.equal(sesionEn(salas.procesar(vuelve, { tipo: 'entrar_paciente', sala, nombre: 'Rosa Quimís', clave: rosa.clave })), sesion);

    // El médico recarga su pestaña: la bienvenida trae la misma sesión.
    const medico2 = conexion('médico otra vez');
    const [bienvenida] = para(salas.procesar(medico2, { tipo: 'entrar_medico', sala, token }), medico2);
    assert.equal(bienvenida.paciente.sesion, sesion);

    // Rosa cuelga y entra otra persona con el mismo nombre: otra sesión.
    salas.procesar(vuelve, { tipo: 'colgar' });
    const otra = pacienteEsperando(salas, sala);
    const sesionOtra = sesionEn(salas.procesar(medico2, { tipo: 'admitir', id: otra.id }), medico2);
    assert.match(sesionOtra, /^[a-f0-9]{24}$/);
    assert.notEqual(sesionOtra, sesion);
  });

  test('una clave equivocada manda a la sala de espera', () => {
    const { salas, sala, paciente } = enLlamada();
    salas.desconectar(paciente);
    const otro = conexion('otro');
    const r = salas.procesar(otro, { tipo: 'entrar_paciente', sala, nombre: 'Rosa', clave: generarToken() });
    assert.deepEqual(tipos(r, otro), ['en_espera']);
  });

  test('el médico que vuelve tras perder la conexión reanuda la llamada', () => {
    const { salas, medico, paciente, sala } = enLlamada();
    const r = salas.desconectar(medico);
    assert.deepEqual(tipos(r, paciente), ['medico_desconectado']);
    assert.equal(salas.existe(sala), true);
  });
});

describe('salir', () => {
  test('si el paciente cuelga, el médico recibe aviso y la sala sigue', () => {
    const { salas } = preparar();
    const { sala, medico } = salaConMedico(salas);
    const { paciente, id, clave } = pacienteEsperando(salas, sala);
    salas.procesar(medico, { tipo: 'admitir', id });
    const r = salas.procesar(paciente, { tipo: 'colgar' });
    assert.deepEqual(tipos(r, medico), ['paciente_salio']);
    assert.deepEqual(tipos(r, paciente), ['saliste']);
    assert.equal(salas.estado(sala).paciente, null);

    // Si sale por su cuenta, para volver tiene que esperar de nuevo.
    const otra = conexion('vuelve');
    const r2 = salas.procesar(otra, { tipo: 'entrar_paciente', sala, nombre: 'Rosa Quimís', clave });
    assert.deepEqual(tipos(r2, otra), ['en_espera']);
  });

  test('si el médico cuelga, la sala termina para todos', () => {
    const { salas } = preparar();
    const { sala, medico, token } = salaConMedico(salas);
    const a = pacienteEsperando(salas, sala, 'Ana');
    const b = pacienteEsperando(salas, sala, 'Beto');
    salas.procesar(medico, { tipo: 'admitir', id: a.id });
    const r = salas.procesar(medico, { tipo: 'colgar' });
    for (const con of [medico, a.paciente, b.paciente]) {
      assert.deepEqual(tipos(r, con), ['finalizada']);
    }
    assert.equal(salas.existe(sala), false);
    assert.equal(salas.totalConexiones, 0);

    const con = conexion('tarde');
    const r2 = salas.procesar(con, { tipo: 'entrar_medico', sala, token });
    assert.equal(para(r2, con)[0].codigo, 'sala_no_existe');
  });
});

describe('vencimiento', () => {
  test('una sala vacía vence tras el tiempo de inactividad', () => {
    const { salas, avanzar } = preparar({ inactividadMs: 1000 });
    const { sala } = crearSala(salas);
    avanzar(999);
    salas.limpiar();
    assert.equal(salas.existe(sala), true);
    avanzar(1);
    salas.limpiar();
    assert.equal(salas.existe(sala), false);
  });

  test('una sala con gente conectada no vence por inactividad', () => {
    const { salas, avanzar } = preparar({ inactividadMs: 1000 });
    const { sala } = salaConMedico(salas);
    avanzar(5000);
    salas.limpiar();
    assert.equal(salas.existe(sala), true);
  });

  test('el tiempo cuenta desde que se fue el último', () => {
    const { salas, avanzar } = preparar({ inactividadMs: 1000 });
    const { sala, medico } = salaConMedico(salas);
    avanzar(5000);
    salas.desconectar(medico);
    avanzar(500);
    salas.limpiar();
    assert.equal(salas.existe(sala), true);
    avanzar(500);
    salas.limpiar();
    assert.equal(salas.existe(sala), false);
  });

  test('pasada la duración máxima se cierra aunque haya gente', () => {
    const { salas, avanzar } = preparar({ inactividadMs: 1000, duracionMaximaMs: 10_000 });
    const { sala, medico } = salaConMedico(salas);
    avanzar(10_000);
    const r = salas.limpiar();
    assert.equal(salas.existe(sala), false);
    assert.deepEqual(para(r, medico), [{ tipo: 'finalizada', motivo: 'vencida' }]);
    assert.ok(r.cerrar.includes(medico));
  });
});

describe('límites por IP al crear salas', () => {
  const crear = (salas, ip) => {
    const c = conexion('inicio');
    return para(salas.procesar(c, { tipo: 'crear', nombreMedico: 'Dr. Prueba' }, { ip }), c)[0];
  };

  test('no deja tener más salas abiertas que el máximo por IP', () => {
    const { salas } = preparar({ maxSalasPorIp: 2 });
    assert.equal(crear(salas, '200.1.1.1').tipo, 'creada');
    assert.equal(crear(salas, '200.1.1.1').tipo, 'creada');
    const tercera = crear(salas, '200.1.1.1');
    assert.equal(tercera.codigo, 'demasiadas_salas');
    // Otra red no se ve afectada.
    assert.equal(crear(salas, '190.2.2.2').tipo, 'creada');
  });

  test('limita el ritmo de creación y se recupera con el tiempo', () => {
    const { salas, avanzar } = preparar({ creacionesPorHora: 3, inactividadMs: 1000 });
    for (let i = 0; i < 3; i++) assert.equal(crear(salas, '200.1.1.1').tipo, 'creada');
    assert.equal(crear(salas, '200.1.1.1').codigo, 'demasiadas_salas');
    // Las salas vencen solas, pero el ritmo sigue contando hasta recargar.
    avanzar(2000);
    salas.limpiar();
    assert.equal(salas.totalSalas, 0);
    assert.equal(crear(salas, '200.1.1.1').codigo, 'demasiadas_salas');
    avanzar(20 * 60 * 1000);
    assert.equal(crear(salas, '200.1.1.1').tipo, 'creada');
  });

  test('sin IP (pruebas, uso interno) no se limita', () => {
    const { salas } = preparar({ maxSalasPorIp: 1 });
    assert.equal(crear(salas, undefined).tipo, 'creada');
    assert.equal(crear(salas, undefined).tipo, 'creada');
  });
});

describe('respaldo de salas para sobrevivir a un reinicio', () => {
  test('exporta solo hashes y al importar el médico y el paciente admitido vuelven', () => {
    const { salas } = preparar();
    const { sala, token, medico } = salaConMedico(salas);
    const { id, clave } = pacienteEsperando(salas, sala);
    salas.procesar(medico, { tipo: 'admitir', id });
    const datos = salas.exportar();
    const texto = JSON.stringify(datos);
    assert.equal(texto.includes(token), false, 'el token no se guarda en claro');
    assert.equal(texto.includes(clave), false, 'la clave del paciente no se guarda en claro');

    const { salas: nuevas } = preparar();
    assert.equal(nuevas.importar(JSON.parse(texto)), 1);
    const medico2 = conexion('medico2');
    assert.deepEqual(tipos(nuevas.procesar(medico2, { tipo: 'entrar_medico', sala, token }), medico2), ['bienvenida']);
    const paciente2 = conexion('paciente2');
    const r = nuevas.procesar(paciente2, { tipo: 'entrar_paciente', sala, nombre: 'Rosa Quimís', clave });
    assert.equal(tipos(r, paciente2)[0], 'admitido', 'el paciente admitido vuelve directo, sin sala de espera');
  });

  test('un token falso no entra a una sala recuperada', () => {
    const { salas } = preparar();
    const { sala } = salaConMedico(salas);
    const { salas: nuevas } = preparar();
    nuevas.importar(salas.exportar());
    const intruso = conexion('intruso');
    const r = nuevas.procesar(intruso, { tipo: 'entrar_medico', sala, token: 'x'.repeat(32) });
    assert.equal(para(r, intruso)[0].codigo, 'token_invalido');
  });

  test('ignora respaldos con otra forma o salas vencidas', () => {
    const { salas } = preparar();
    assert.equal(salas.importar(null), 0);
    assert.equal(salas.importar({ version: 2, salas: [] }), 0);
    assert.equal(salas.importar({ version: 1, salas: [{ id: 'MAL', tokenHash: 'x' }, null, 3] }), 0);
    const { salas: vieja, avanzar } = preparar({ duracionMaximaMs: 1000 });
    crearSala(vieja);
    const datos = vieja.exportar();
    avanzar(5000);
    assert.equal(vieja.importar(datos), 0, 'no repite ids que ya existen');
    const { salas: otra } = preparar({ duracionMaximaMs: 1000 });
    datos.salas[0].creada -= 5000;
    assert.equal(otra.importar(datos), 0, 'una sala más vieja que la duración máxima no vuelve');
  });
});
