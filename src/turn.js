import { createHmac } from 'node:crypto';

// Credenciales temporales para un servidor TURN propio (coturn con use-auth-secret).
// El usuario es "<vencimiento en segundos>:teleconsulta" y la clave es el HMAC-SHA1
// de ese usuario con el secreto compartido, en base64. coturn hace la misma cuenta
// y rechaza la clave cuando ya pasó el vencimiento, así que publicar estas
// credenciales en /config no regala el servidor TURN a cualquiera.
export function credencialesTurn({ secreto, urls, ttlSegundos = 3600, ahora = Date.now() }) {
  const vence = Math.floor(ahora / 1000) + ttlSegundos;
  const username = `${vence}:teleconsulta`;
  const credential = createHmac('sha1', secreto).update(username).digest('base64');
  return { urls, username, credential };
}

// TURN_URLS: lista separada por comas, por ejemplo
//   turn:turn.midominio.ec:3478?transport=udp,turn:turn.midominio.ec:3478?transport=tcp
// TURN_SECRET: el mismo valor que static-auth-secret en turnserver.conf.
export function leerTurn(secreto, urls, avisar = () => {}) {
  if (!secreto && !urls) return null;
  const lista = String(urls || '').split(',').map((u) => u.trim()).filter(Boolean);
  const validas = lista.length > 0 && lista.every((u) => /^turns?:[^\s]+$/.test(u));
  if (!secreto || !validas) {
    avisar('TURN_SECRET y TURN_URLS tienen que venir juntos y las URL empezar con turn: o turns:. Se sigue sin TURN.');
    return null;
  }
  return { secreto, urls: lista };
}
