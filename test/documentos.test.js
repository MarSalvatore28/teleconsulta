import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as Docs from '../public/js/documentos.js';
import { notasEnTexto } from '../public/js/notas.js';

const quienes = { medico: 'Dra. Paula Andrade', paciente: 'Rosa Quimís', ahora: new Date(2026, 11, 20, 10, 30) };
const FOTO = `data:image/jpeg;base64,${'A'.repeat(400)}`;

async function emitido(clase, datos) {
  const { documento, error } = Docs.crear(clase, datos, quienes);
  assert.equal(error, undefined);
  return Docs.sellar(documento);
}

describe('crear', () => {
  test('certificado de reposo: calcula el rango de fechas y lo pone en el texto', async () => {
    const d = await emitido('certificado', { tipo: 'reposo', dias: '3', desde: '2026-12-20', diagnostico: 'Faringitis' });
    assert.equal(d.titulo, 'Certificado médico de reposo');
    assert.match(d.cuerpo, /Rosa Quimís/);
    assert.match(d.cuerpo, /3 días de reposo/);
    assert.deepEqual(d.campos[0], ['Días de reposo', '3']);
    assert.match(d.campos[2][1], /22 de diciembre de 2026/);
    assert.deepEqual(d.campos.at(-1), ['Diagnóstico', 'Faringitis']);
    assert.match(d.id, /^[a-f0-9]{12}$/);
    assert.match(d.codigo, /^[A-F0-9]{4}-[A-F0-9]{4}$/);
  });

  test('certificado: rechaza días fuera de 1 a 30', () => {
    for (const dias of ['0', '31', 'abc', '']) {
      assert.ok(Docs.crear('certificado', { tipo: 'reposo', dias }, quienes).error);
    }
  });

  test('certificado de asistencia no pide días', async () => {
    const d = await emitido('certificado', { tipo: 'asistencia', dias: '' });
    assert.equal(d.titulo, 'Certificado de asistencia a consulta');
  });

  test('orden: separa los exámenes por línea o punto y coma, y exige al menos uno', async () => {
    const d = await emitido('orden', { tipo: 'laboratorio', examenes: 'Glucosa en ayunas\n\n TSH ; PCR', indicaciones: 'Ayuno de 8 horas' });
    assert.deepEqual(d.campos[0], ['Exámenes', 'Glucosa en ayunas\nTSH\nPCR']);
    assert.equal(Docs.crear('orden', { tipo: 'imagen', examenes: '  ' }, quienes).error, 'Escriba o elija al menos un examen.');
    const imagen = await emitido('orden', { tipo: 'imagen', examenes: 'Rayos X de tórax' });
    assert.equal(imagen.titulo, 'Orden de estudios de imagen');
  });

  test('receta: exige al menos un medicamento', async () => {
    assert.ok(Docs.crear('receta', { medicamentos: '' }, quienes).error);
    const d = await emitido('receta', { medicamentos: 'Paracetamol 500 mg', indicaciones: 'Hidratarse' });
    assert.deepEqual(d.campos, [['Medicamentos', 'Paracetamol 500 mg'], ['Indicaciones', 'Hidratarse']]);
  });

  test('foto: solo JPEG en data URL y por debajo del límite del canal', async () => {
    assert.ok(Docs.crear('foto', { imagen: 'data:image/png;base64,AAAA' }, quienes).error);
    assert.ok(Docs.crear('foto', { imagen: `data:image/jpeg;base64,${'A'.repeat(200_001)}` }, quienes).error);
    assert.ok(Docs.crear('foto', { imagen: 'javascript:alert(1)' }, quienes).error);
    const d = await emitido('foto', { imagen: FOTO, descripcion: 'Lesión en el antebrazo' });
    assert.equal(d.imagen, FOTO);
  });

  test('clase desconocida', () => {
    assert.ok(Docs.crear('pasaporte', {}, quienes).error);
  });
});

describe('validar', () => {
  test('acepta un documento sellado y devuelve una copia limpia', async () => {
    const d = await emitido('receta', { medicamentos: 'Ibuprofeno 400 mg' });
    const r = await Docs.validar({ ...d, extra: '<img src=x onerror=alert(1)>' });
    assert.deepEqual(r, d);
    assert.equal('extra' in r, false);
  });

  test('rechaza un documento alterado: el código ya no coincide', async () => {
    const d = await emitido('certificado', { tipo: 'reposo', dias: '2' });
    assert.equal(await Docs.validar({ ...d, cuerpo: d.cuerpo.replace('2 días', '20 días') }), null);
    assert.equal(await Docs.validar({ ...d, campos: [['Días de reposo', '20']] }), null);
    assert.equal(await Docs.validar({ ...d, codigo: '0000-0000' }), null);
  });

  test('rechaza tipos, formatos y tamaños inválidos', async () => {
    const d = await emitido('receta', { medicamentos: 'Loratadina 10 mg' });
    for (const malo of [
      null,
      'texto',
      { ...d, v: 2 },
      { ...d, clase: '__proto__' },
      { ...d, id: 'ABC' },
      { ...d, emitido: 'ayer' },
      { ...d, titulo: 'x'.repeat(121) },
      { ...d, campos: [['a']] },
      { ...d, campos: Array.from({ length: 13 }, () => ['a', 'b']) },
      { ...d, imagen: FOTO }
    ]) {
      assert.equal(await Docs.validar(malo), null);
    }
    const foto = await emitido('foto', { imagen: FOTO });
    assert.equal(await Docs.validar({ ...foto, imagen: 'data:image/svg+xml;base64,AAAA' }), null);
    assert.deepEqual(await Docs.validar(foto), foto);
  });
});

describe('texto', () => {
  test('enTexto resume el documento en líneas', async () => {
    const d = await emitido('orden', { tipo: 'laboratorio', examenes: 'TSH\nPCR' });
    const lineas = Docs.enTexto(d);
    assert.match(lineas[0], new RegExp(`código ${d.codigo}`));
    assert.ok(lineas.includes('  Exámenes: TSH; PCR'));
  });

  test('las notas en .txt incluyen documentos y bitácora', async () => {
    const d = await emitido('receta', { medicamentos: 'Paracetamol 500 mg' });
    const texto = notasEnTexto({
      notas: { motivo: 'Fiebre' },
      nombreMedico: 'Dra. Paula Andrade',
      nombrePaciente: 'Rosa Quimís',
      duracionMs: 600_000,
      documentos: [d],
      bitacora: [{ t: new Date(2026, 11, 20, 10, 31).getTime(), texto: 'Admitió a Rosa Quimís' }]
    });
    assert.match(texto, /DOCUMENTOS EMITIDOS\r\nReceta e indicaciones · código/);
    assert.match(texto, /BITÁCORA DE LA CONSULTA\r\n10:31[^\r]* {2}Admitió a Rosa Quimís/);
  });

  test('sin documentos lo dice', () => {
    const texto = notasEnTexto({ notas: {}, nombreMedico: '', nombrePaciente: '', duracionMs: 0 });
    assert.match(texto, /DOCUMENTOS EMITIDOS\r\n\(ninguno\)/);
    assert.doesNotMatch(texto, /BITÁCORA/);
  });
});

describe('almacenamiento', () => {
  test('guarda y lee por sala, y borra todo', () => {
    const mapa = new Map();
    const almacen = {
      getItem: (k) => mapa.get(k) ?? null,
      setItem: (k, v) => mapa.set(k, v),
      removeItem: (k) => mapa.delete(k)
    };
    assert.deepEqual(Docs.leerDocumentos(almacen, 'abc'), []);
    Docs.guardarDocumentos(almacen, 'abc', [{ id: 1 }]);
    Docs.guardarBitacora(almacen, 'abc', [{ t: 1, texto: 'x' }]);
    assert.deepEqual(Docs.leerDocumentos(almacen, 'abc'), [{ id: 1 }]);
    assert.deepEqual(Docs.leerDocumentos(almacen, 'otra'), []);
    Docs.borrarTodo(almacen, 'abc');
    assert.equal(mapa.size, 0);
    mapa.set('teleconsulta.documentos.abc', '{roto');
    assert.deepEqual(Docs.leerDocumentos(almacen, 'abc'), []);
  });

  test('sin almacenamiento (bloqueado por el navegador) no rompe nada', () => {
    assert.deepEqual(Docs.leerDocumentos(null, 'abc'), []);
    assert.equal(Docs.guardarDocumentos(null, 'abc', []), false);
    assert.doesNotThrow(() => Docs.borrarTodo(null, 'abc'));
  });
});
