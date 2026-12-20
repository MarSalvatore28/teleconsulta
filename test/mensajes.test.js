import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validarMensaje, limpiarNombre, TAMANO_MAXIMO, VERSION_CONSENTIMIENTO } from '../src/mensajes.js';
import { Limitador } from '../src/limitador.js';

const json = (obj) => JSON.stringify(obj);

describe('validarMensaje', () => {
  test('acepta un mensaje correcto y devuelve solo los campos conocidos', () => {
    const r = validarMensaje(json({ tipo: 'crear', nombreMedico: '  Dr.   Jorge  Vera ', extra: 'no' }));
    assert.equal(r.ok, true);
    assert.deepEqual(r.mensaje, { tipo: 'crear', nombreMedico: 'Dr. Jorge Vera', nombrePaciente: '' });
  });

  test('rechaza JSON roto, arreglos y tipos desconocidos', () => {
    assert.equal(validarMensaje('{no es json').ok, false);
    assert.equal(validarMensaje('[1,2]').ok, false);
    assert.equal(validarMensaje('null').ok, false);
    assert.equal(validarMensaje(json({ tipo: 'borrar_todo' })).ok, false);
    assert.equal(validarMensaje(json({ tipo: 'toString' })).ok, false);
    assert.equal(validarMensaje(json({ sala: 'abc' })).ok, false);
  });

  test('rechaza mensajes demasiado grandes', () => {
    const grande = json({ tipo: 'offer', sdp: 'a'.repeat(TAMANO_MAXIMO) });
    const r = validarMensaje(grande);
    assert.equal(r.ok, false);
    assert.match(r.error, /demasiado grande/);
  });

  test('rechaza un sdp vacío o enorme', () => {
    assert.equal(validarMensaje(json({ tipo: 'offer', sdp: '' })).ok, false);
    assert.equal(validarMensaje(json({ tipo: 'answer', sdp: 'a'.repeat(60001) })).ok, false);
    assert.equal(validarMensaje(json({ tipo: 'answer', sdp: 42 })).ok, false);
  });

  test('valida el código de sala y el token', () => {
    assert.equal(validarMensaje(json({ tipo: 'consultar', sala: 'abcdefghjk' })).ok, true);
    assert.equal(validarMensaje(json({ tipo: 'consultar', sala: '../../etc' })).ok, false);
    assert.equal(validarMensaje(json({ tipo: 'entrar_medico', sala: 'abcdefghjk', token: 'corto' })).ok, false);
    assert.equal(validarMensaje(json({ tipo: 'entrar_medico', sala: 'abcdefghjk', token: 'a'.repeat(32) })).ok, true);
  });

  test('el nombre del paciente es obligatorio y tiene largo máximo', () => {
    assert.equal(validarMensaje(json({ tipo: 'entrar_paciente', sala: 'abcdefghjk', nombre: '   ' })).ok, false);
    assert.equal(validarMensaje(json({ tipo: 'entrar_paciente', sala: 'abcdefghjk', nombre: 'x'.repeat(61) })).ok, false);
    const r = validarMensaje(json({ tipo: 'entrar_paciente', sala: 'abcdefghjk', nombre: 'Ana\u0000 María', consentimiento: VERSION_CONSENTIMIENTO }));
    assert.equal(r.mensaje.nombre, 'Ana María');
  });

  test('el paciente no entra sin aceptar el consentimiento vigente', () => {
    const base = { tipo: 'entrar_paciente', sala: 'abcdefghjk', nombre: 'Rosa Quimís' };
    const sin = validarMensaje(json(base));
    assert.equal(sin.ok, false);
    assert.match(sin.error, /consentimiento/);
    assert.equal(validarMensaje(json({ ...base, consentimiento: '2020-01' })).ok, false);
    assert.equal(validarMensaje(json({ ...base, consentimiento: true })).ok, false);
    const con = validarMensaje(json({ ...base, consentimiento: VERSION_CONSENTIMIENTO }));
    assert.equal(con.ok, true);
    assert.equal(con.mensaje.consentimiento, VERSION_CONSENTIMIENTO);
  });

  test('la página del paciente manda la misma versión del consentimiento', () => {
    const sala = readFileSync(new URL('../public/js/sala.js', import.meta.url), 'utf8');
    assert.match(sala, new RegExp(`VERSION_CONSENTIMIENTO = '${VERSION_CONSENTIMIENTO}'`));
    const pagina = readFileSync(new URL('../public/privacidad.html', import.meta.url), 'utf8');
    assert.match(pagina, new RegExp(`Versión ${VERSION_CONSENTIMIENTO}`));
  });

  test('valida la forma del candidato ICE', () => {
    const bueno = { candidate: 'candidate:1 1 udp 2122260223 192.168.1.5 50000 typ host', sdpMid: '0', sdpMLineIndex: 0 };
    const r = validarMensaje(json({ tipo: 'candidate', candidate: bueno }));
    assert.equal(r.ok, true);
    assert.deepEqual(r.mensaje.candidate, { ...bueno, usernameFragment: null });

    assert.equal(validarMensaje(json({ tipo: 'candidate', candidate: 'texto' })).ok, false);
    assert.equal(validarMensaje(json({ tipo: 'candidate', candidate: { candidate: 1 } })).ok, false);
    assert.equal(validarMensaje(json({ tipo: 'candidate', candidate: { candidate: '', sdpMLineIndex: -1 } })).ok, false);
  });

  test('acepta Buffer como entrada', () => {
    const r = validarMensaje(Buffer.from(json({ tipo: 'colgar' })));
    assert.deepEqual(r, { ok: true, mensaje: { tipo: 'colgar' } });
  });
});

describe('limpiarNombre', () => {
  test('quita caracteres invisibles y espacios de más', () => {
    const invisible = String.fromCharCode(0x200b);
    assert.equal(limpiarNombre('  Luis' + invisible + '  Andrés \n'), 'Luis Andrés');
    assert.equal(limpiarNombre(123), '');
  });
});

describe('Limitador', () => {
  test('permite una ráfaga y luego corta hasta que se recargue', () => {
    let ahora = 0;
    const lim = new Limitador({ capacidad: 3, porSegundo: 2, reloj: () => ahora });
    assert.equal(lim.permitir(), true);
    assert.equal(lim.permitir(), true);
    assert.equal(lim.permitir(), true);
    assert.equal(lim.permitir(), false);
    ahora += 500;
    assert.equal(lim.permitir(), true);
    assert.equal(lim.permitir(), false);
    ahora += 10_000;
    for (let i = 0; i < 3; i++) assert.equal(lim.permitir(), true);
    assert.equal(lim.permitir(), false);
  });
});
