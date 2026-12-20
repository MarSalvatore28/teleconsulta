// Respaldo de las salas en un archivo, para que publicar una versión nueva (o
// un reinicio) no corte las consultas abiertas. Solo guarda lo que exporta
// Salas: nombres, horas y hashes de las claves; nada clínico.

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function crearRespaldo({ archivo, salas, esperaMs = 500, registrar = () => {} }) {
  let temporizador = null;

  function guardarYa() {
    clearTimeout(temporizador);
    temporizador = null;
    try {
      mkdirSync(dirname(archivo), { recursive: true });
      const temporal = `${archivo}.${process.pid}.tmp`;
      // 0600: solo el usuario de la app puede leerlo.
      writeFileSync(temporal, JSON.stringify(salas.exportar()), { mode: 0o600 });
      renameSync(temporal, archivo);
      return true;
    } catch (error) {
      registrar(`No se pudo guardar el respaldo de salas: ${error.message}`);
      return false;
    }
  }

  return {
    // Junta varios cambios seguidos en una sola escritura.
    programar() {
      if (!temporizador) {
        temporizador = setTimeout(guardarYa, esperaMs);
        temporizador.unref?.();
      }
    },
    guardarYa,
    cargar() {
      let datos;
      try {
        datos = JSON.parse(readFileSync(archivo, 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') registrar(`El respaldo de salas no se pudo leer: ${error.message}`);
        return 0;
      }
      const cargadas = salas.importar(datos);
      if (cargadas) registrar(`Se recuperaron ${cargadas} salas del respaldo.`);
      return cargadas;
    }
  };
}
