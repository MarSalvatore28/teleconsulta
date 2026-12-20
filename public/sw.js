// Service worker de Teleconsulta: hace instalable la app y muestra una página
// clara cuando no hay internet. Siempre va primero a la red, así nunca sirve
// una versión vieja; el caché solo se usa sin conexión. No toca la señalización
// (WebSocket), /config, /salud ni /api: esos van siempre directo al servidor.

const CACHE = 'teleconsulta-v1';
const BASICOS = [
  '/sin-conexion.html',
  '/css/estilos.css',
  '/js/sin-conexion.js',
  '/favicon.svg',
  '/iconos/icono-192.png',
  '/fonts/atkinson-hyperlegible-next-latin-400-normal.woff2',
  '/fonts/atkinson-hyperlegible-next-latin-700-normal.woff2'
];
const ESTATICOS = /^\/(css|js|fonts|iconos)\/|^\/favicon\.svg$|^\/manifest\.webmanifest$/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(BASICOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((claves) => Promise.all(claves.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const pedido = e.request;
  if (pedido.method !== 'GET') return;
  const url = new URL(pedido.url);
  if (url.origin !== self.location.origin) return;

  if (pedido.mode === 'navigate') {
    e.respondWith(fetch(pedido).catch(() => caches.match('/sin-conexion.html')));
    return;
  }
  if (!ESTATICOS.test(url.pathname)) return;
  e.respondWith(
    fetch(pedido)
      .then((respuesta) => {
        if (respuesta.ok) {
          const copia = respuesta.clone();
          caches.open(CACHE).then((c) => c.put(pedido, copia));
        }
        return respuesta;
      })
      .catch(() => caches.match(pedido).then((r) => r || Response.error()))
  );
});
