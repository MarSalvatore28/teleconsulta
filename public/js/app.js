// App instalable: registra el service worker y, en el inicio del médico,
// ofrece instalar Teleconsulta cuando el navegador lo permite.

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// Muestra `contenedor` solo si el navegador ofrece instalar; al tocar `boton`
// abre el diálogo propio del navegador. `alInstalar` avisa cuando quedó lista.
export function ofrecerInstalacion({ contenedor, boton, alInstalar }) {
  if (!contenedor || !boton) return;
  let aviso = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    aviso = e;
    contenedor.hidden = false;
  });
  boton.addEventListener('click', async () => {
    if (!aviso) return;
    aviso.prompt();
    await aviso.userChoice.catch(() => null);
    aviso = null;
    contenedor.hidden = true;
  });
  window.addEventListener('appinstalled', () => {
    contenedor.hidden = true;
    alInstalar?.();
  });
}
