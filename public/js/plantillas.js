// Plantillas de receta del médico: recetas frecuentes para usar con un toque.
// Viven en localStorage de su navegador y viajan en el respaldo del historial.

const CLAVE = 'teleconsulta.plantillas-receta';
const MAXIMO = 40;

const texto = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

function limpiar(p) {
  const nombre = texto(p?.nombre, 40);
  const medicamentos = texto(p?.medicamentos, 3000);
  if (!nombre || !medicamentos) return null;
  return { nombre, medicamentos, indicaciones: texto(p?.indicaciones, 1000) };
}

export function leerPlantillas() {
  try {
    const lista = JSON.parse(localStorage.getItem(CLAVE));
    return Array.isArray(lista) ? lista.map(limpiar).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function guardar(lista) {
  try {
    localStorage.setItem(CLAVE, JSON.stringify(lista.slice(0, MAXIMO)));
    return true;
  } catch {
    return false;
  }
}

// Guarda o reemplaza (mismo nombre, sin importar mayúsculas). Devuelve la
// plantilla guardada o null si falta el nombre o los medicamentos.
export function guardarPlantilla(datos) {
  const nueva = limpiar(datos);
  if (!nueva) return null;
  const resto = leerPlantillas().filter((p) => p.nombre.toLowerCase() !== nueva.nombre.toLowerCase());
  return guardar([nueva, ...resto]) ? nueva : null;
}

export function borrarPlantilla(nombre) {
  guardar(leerPlantillas().filter((p) => p.nombre !== nombre));
}

// Suma plantillas de un respaldo sin pisar las que ya existen. Devuelve cuántas agregó.
export function sumarPlantillas(lista) {
  if (!Array.isArray(lista)) return 0;
  const actuales = leerPlantillas();
  const nombres = new Set(actuales.map((p) => p.nombre.toLowerCase()));
  const nuevas = lista.map(limpiar).filter((p) => p && !nombres.has(p.nombre.toLowerCase()));
  if (nuevas.length) guardar([...actuales, ...nuevas]);
  return nuevas.length;
}
