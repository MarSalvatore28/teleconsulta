// Vuelve sola a la página pedida apenas regresa internet. El evento «online»
// no siempre llega (ni es confiable en celulares), así que además pregunta al
// servidor cada 5 segundos; /salud nunca sale del caché.
async function probar() {
  try {
    const r = await fetch('/salud', { cache: 'no-store' });
    if (r.ok) location.reload();
  } catch {
    // Sigue sin conexión.
  }
}
window.addEventListener('online', probar);
setInterval(probar, 5000);
