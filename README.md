# Teleconsulta

[![Pruebas](https://github.com/MarSalvatore28/teleconsulta/actions/workflows/ci.yml/badge.svg)](https://github.com/MarSalvatore28/teleconsulta/actions/workflows/ci.yml)

Sala de videoconsulta entre médico y paciente que funciona en el navegador, sin instalar nada. El médico crea la consulta y le envía el enlace al paciente por WhatsApp. El paciente revisa su cámara, entra a la sala de espera y el médico lo admite. La llamada va directo entre los dos navegadores con WebRTC; el servidor solo los presenta.

**Demo en vivo:** https://68-211-145-136.sslip.io. Crea una consulta y abre el enlace del paciente en otro dispositivo o en otra ventana. Corre en un VPS propio, publicado con [autoalojado](https://github.com/MarSalvatore28/autoalojado).

![Médico en la llamada con las notas abiertas](docs/capturas/medico-en-llamada.jpg)

## Qué hace

**Para el médico**
- Crea la consulta con su nombre y el del paciente, y recibe el enlace para copiarlo o enviarlo por WhatsApp con el mensaje ya escrito.
- Ve quién está en la sala de espera y lo admite o lo rechaza.
- Toma notas durante la llamada en una ficha con los datos del paciente (motivo, observaciones, indicaciones). Se guardan solas en su navegador y se descargan en `.txt` al terminar.
- Emite documentos mientras la consulta está en vivo: certificado de reposo o de asistencia, orden de exámenes de laboratorio o de imagen (con sugerencias de un toque), receta e indicaciones, y una foto tomada del video del paciente. Le llegan al paciente al instante, cada uno con un código de verificación.
- Lleva una bitácora automática con la hora de cada cosa que pasó: quién entró a la sala de espera, a quién admitió, cuándo se conectó o se cortó la llamada, qué documentos emitió y cuándo terminó.
- Si el paciente vuelve a entrar desde otro equipo o navegador, el panel le ofrece reenviarle los documentos anteriores, con confirmación, porque el sistema no puede saber solo que es la misma persona.
- Antes de que entre el paciente, el botón rojo dice «Cerrar sala»; con el paciente en la llamada, «Colgar».
- Al colgar ve un resumen con la duración, las notas, los documentos emitidos y la bitácora, y puede imprimirlos todos juntos. El `.txt` lleva todo eso.
- Guarda sus recetas frecuentes como plantillas («Resfriado común») y las usa con un toque: llenan medicamentos e indicaciones, y las revisa antes de emitir.
- En el inicio tiene el historial de sus consultas en ese navegador: cuándo fue cada una, si sigue abierta, cuántos documentos emitió y si tiene notas. Al tocar una se abre un panel a la derecha con las notas, los documentos (para leerlos o imprimirlos), la bitácora y el `.txt`. Si cerró la pestaña por error, desde ahí vuelve a su sala con su clave de médico.
- Descarga un respaldo (`.json`) con sus consultas y plantillas y lo restaura en otro equipo. El respaldo no lleva la clave de médico, y al restaurar cada documento vuelve a pasar la revisión del código de verificación: uno alterado se descarta.
- Instala Teleconsulta como app en la computadora o el celular, con su ícono. Si se cae el internet, ve una página que lo explica y que vuelve sola a la consulta cuando regresa la conexión.

**Para el paciente**
- Abre el enlace, ve su cámara y un medidor del micrófono antes de entrar.
- Antes de entrar marca una casilla: acepta la consulta por video y leyó el consentimiento y el aviso de privacidad ([`/privacidad`](public/privacidad.html)). El servidor no deja entrar sin esa aceptación y la bitácora del médico la registra con su versión. El texto es de la demo y está pendiente de revisión legal.
- Escribe su nombre y espera a que lo admitan. Si pulsa «Entrar» mientras la página todavía se conecta, entra sola apenas haya conexión. La sala de espera le muestra su cámara, cuánto lleva esperando y qué pasa después. Si se le cae el internet durante la llamada, al volver entra directo, sin pasar otra vez por la sala de espera.
- Recibe los documentos que emite el médico, con un aviso. Los abre en un panel, los imprime o los guarda en PDF, uno por uno o todos en un solo archivo. Solo puede verlos: no los edita.
- Al terminar ve con quién fue la consulta, cuánto duró, la fecha y sus documentos. Si intenta cerrar la pestaña sin guardarlos, el navegador le pregunta antes.
- Puede usar el celular. Si la cámara del médico es horizontal, el video se muestra entero en vez de recortarle la cara.

**En la llamada, los dos**
- Silencian el micrófono o apagan la cámara; el otro ve el aviso.
- Eligen cámara, micrófono y parlante (con medidor y «Probar sonido») antes de entrar, en la sala de espera o en plena llamada. El navegador lo recuerda para la próxima vez.
- Comparten pantalla (en computadora).
- Chatean por un canal de datos directo.
- Ven el tiempo de la consulta y la calidad de la conexión (latencia y pérdida de paquetes).
- Si la conexión se cae, se reconecta sola.
- Si el navegador no tiene permiso para la cámara o no hay dispositivo, la página explica qué hacer.

![Médico emitiendo documentos durante la consulta](docs/capturas/medico-documentos.jpg)

<p>
  <img src="docs/capturas/paciente-sala-de-espera.jpg" width="66%" alt="Paciente en la sala de espera">
  <img src="docs/capturas/paciente-celular.jpg" width="30%" alt="Paciente en la llamada desde el celular">
</p>

<p>
  <img src="docs/capturas/paciente-documentos-celular.jpg" width="30%" alt="Paciente con los documentos recibidos en el celular">
  <img src="docs/capturas/documento-impreso.jpg" width="66%" alt="Orden de exámenes lista para imprimir o guardar en PDF">
</p>

## Cómo está hecho

| Parte | Tecnología |
|---|---|
| Interfaz | HTML, CSS y JavaScript sin frameworks ni compilación |
| Tipografía | Atkinson Hyperlegible Next y Mono, autoalojadas en `public/fonts/` (licencia OFL) |
| Video y chat | WebRTC (`RTCPeerConnection`, `RTCDataChannel`) |
| Señalización | Node.js con el paquete `ws` |
| Archivos estáticos y `/config` | Express |
| Pruebas | `node:test`, en GitHub Actions con Node 20 y 22 |

Algunas decisiones:

- **Llamada P2P.** El audio y el video van de un navegador al otro, cifrados de punta a punta por WebRTC (DTLS-SRTP). El servidor no ve ni guarda la consulta, y no hace falta pagar un servidor de medios para una llamada de dos personas.
- **Perfect negotiation.** Los dos lados pueden mandar ofertas cuando lo necesitan (al empezar, al compartir pantalla, al reiniciar ICE). Si chocan, el paciente cede y el médico sigue. Así no hay que coordinar a mano quién llama a quién, y la reconexión es la misma negociación de siempre.
- **Token de médico.** Al crear la consulta, el servidor genera un token aleatorio y guarda solo su hash SHA-256; lo compara en tiempo constante. El token va después del `#` en el enlace del médico, así que el navegador no lo manda en las peticiones HTTP. Con el enlace del paciente nadie puede entrar como médico ni saltarse la sala de espera.
- **Las notas no salen del navegador.** Se guardan en `localStorage` y se descargan como texto. No viajan por el WebSocket ni por el canal de datos, y la interfaz lo dice al lado del formulario. En un equipo compartido conviene borrarlas al terminar; el resumen tiene un botón para eso.
- **El servidor solo reenvía.** Las salas viven en memoria y vencen tras 30 minutos sin nadie conectado. Con `SALAS_ARCHIVO` se respaldan en disco (solo hashes de las claves, escritura atómica) y sobreviven a publicar una versión nueva: el médico y el paciente se reconectan solos a la misma sala. Cada sala admite un médico y un paciente. Cada mensaje se valida (tipo, campos, tamaño) y `offer`, `answer` y `candidate` solo pasan entre los dos participantes admitidos. Hay un límite de mensajes por conexión.
- **Límites por origen e IP.** El WebSocket solo acepta conexiones abiertas desde la propia página (cabecera `Origin`), para que otra web no pueda usarlo a nombre de quien la visita. Por IP hay un máximo de conexiones abiertas, de salas abiertas y de salas nuevas por hora, así un script no llena el servidor.
- **Documentos solo con la consulta en vivo.** Los botones para emitir se activan cuando la videollamada está conectada y el canal de datos abierto, no antes ni después. El documento viaja por ese canal directo, nunca por el servidor. El médico lo guarda en `localStorage` junto a sus notas y el paciente en `sessionStorage` de su pestaña. Si el paciente recarga la página, el médico le reenvía lo emitido y el paciente descarta lo repetido. El reenvío va atado a la sesión del paciente que da el servidor (derivada de su clave secreta), no a su nombre: si después entra otra persona a la sala, aunque escriba el mismo nombre, no recibe nada ajeno.
- **Código de verificación, no firma.** Cada documento lleva un código corto sacado del SHA-256 de su contenido. El paciente recalcula el código al recibirlo y descarta cualquier documento que no cuadre, que pase los tamaños permitidos o que traiga campos de más. El médico tiene los mismos códigos en su `.txt`, así que se puede comparar una copia impresa con su registro. No es una firma electrónica (para eso hace falta un certificado y un servidor), y el propio documento lo dice.
- **Todo se pinta como texto.** Lo que llega por el canal de datos se escribe con `textContent`, nunca como HTML, y la foto solo se acepta como `data:image/jpeg`. La política de seguridad de contenido no permite scripts de otro origen.
- **Lógica separada.** Las reglas de las salas están en [`src/salas.js`](src/salas.js), sin depender de `ws`: reciben un mensaje ya validado y devuelven qué enviar a quién. Por eso se prueban sin levantar el servidor.

### Cómo está pensada la interfaz

La interfaz sigue un método que uso en mis proyectos de salud, y cada proyecto conserva su propia marca:

- Botones en píldora y tarjetas planas con borde, sin fondos de color. El color se reserva para la acción principal y para el estado.
- El estado se dice con un punto y una palabra («Consulta en vivo», «Sin paciente conectado»), no con etiquetas de colores.
- El detalle de un documento se abre dentro del mismo panel lateral, sin ventanas encima del video.
- Al médico se le habla de usted y al paciente de tú, siempre igual en cada pantalla.
- Solo ocupa espacio lo que pide una acción. Si una lista está vacía, lo dice en una línea y explica qué va a aparecer ahí.
- Movimiento corto (150 a 300 ms, una sola curva) y nada de movimiento si el sistema pide reducirlo.

### Cuándo hace falta TURN

Por defecto se usa el STUN público de Google, que sirve para que cada navegador descubra su dirección pública. Alcanza en la mayoría de redes de casa y datos móviles. Si alguno está detrás de una red corporativa o un NAT simétrico, la conexión directa no se logra y hace falta un servidor TURN que retransmita el tráfico (por ejemplo, [coturn](https://github.com/coturn/coturn)). Se configura con la variable `ICE_SERVERS`:

```bash
ICE_SERVERS='[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:turn.midominio.ec:3478","username":"usuario","credential":"clave"}]' npm start
```

El navegador la recibe en `GET /config`.

Con un usuario y clave fijos, cualquiera que lea `/config` puede usar tu TURN. Es mejor darle a coturn un secreto (`use-auth-secret` y `static-auth-secret` en `turnserver.conf`) y pasarle el mismo a la app:

```bash
TURN_SECRET='el-mismo-secreto-de-coturn' TURN_URLS='turn:turn.midominio.ec:3478?transport=udp,turn:turn.midominio.ec:3478?transport=tcp' npm start
```

Así, cada vez que alguien abre la sala, `/config` entrega un usuario que vence en una hora y una clave firmada con ese secreto. coturn la verifica sin consultar a la app y la rechaza cuando vence. La demo en vivo funciona así, con coturn en el mismo servidor.

## Estructura

```
public/              páginas, estilos y JavaScript del navegador
  index.html         crear la consulta e historial del médico
  privacidad.html    consentimiento, aviso de privacidad y términos para médicos
  sin-conexion.html  página que se muestra sin internet
  manifest.webmanifest, sw.js, iconos/  app instalable; el service worker va siempre primero a la red
  sala.html          vista previa, sala de espera, llamada y resumen
  css/estilos.css    estilos de todas las vistas
  fonts/             tipografías woff2 y sus licencias OFL
  js/llamada.js      RTCPeerConnection con perfect negotiation, estadísticas e ICE restart
  js/sala.js         lógica de la página de la sala
  js/medios.js       cámara, micrófono, medidor de nivel y dispositivos guardados
  js/dispositivos.js diálogo para elegir cámara, micrófono y parlante
  js/notas.js        notas del médico en localStorage y exportación a .txt
  js/documentos.js   documentos de la consulta: crear, sellar con código, validar (sin DOM)
  js/panel-documentos.js  panel de documentos y bitácora, impresión y PDF
  js/plantillas.js   plantillas de receta del médico
  js/historial.js    historial de consultas del médico y respaldo .json
  js/inicio.js       página de inicio: crear consulta, historial y panel de detalle
  js/errores.js      envía al servidor los errores de JavaScript de la página
  js/metricas.js     resumen técnico de cada llamada (lo manda el médico al cerrarla)
  js/app.js          registra el service worker y ofrece instalar la app
src/salas.js         salas, sala de espera y permisos (sin dependencias)
src/mensajes.js      validación de los mensajes del WebSocket
src/limitador.js     límite de mensajes por conexión
src/servidor.js      Express, WebSocket y rutas /config, /salud y /api/error-navegador
src/respaldo.js      respaldo de las salas en disco para sobrevivir a un reinicio
src/ventana-errores.js  errores del navegador de la última hora, para /salud
src/metricas-llamadas.js  resumen técnico de cada llamada y su suma de 24 horas
src/turn.js          credenciales temporales para un TURN propio (coturn)
scripts/vigilar.js   vigila la demo desde GitHub Actions y avisa con un issue si se cae
test/                pruebas unitarias y de integración
```

## Correrlo en tu máquina

Necesitas Node.js 20 o superior.

```bash
npm install
npm start        # http://localhost:3000
npm test
```

El navegador solo deja usar la cámara en `https://` o en `localhost`. Para probar con el celular en la misma red, publícalo con HTTPS o usa un túnel.

| Variable | Para qué | Por defecto |
|---|---|---|
| `PORT` | Puerto del servidor | `3000` |
| `ICE_SERVERS` | Servidores STUN y TURN en JSON | STUN público de Google |
| `TURN_SECRET` | Secreto compartido con coturn para generar credenciales temporales | sin TURN |
| `TURN_URLS` | URL `turn:` separadas por comas | sin TURN |
| `SALA_INACTIVIDAD_MIN` | Minutos sin nadie conectado antes de borrar una sala | `30` |
| `CONFIAR_PROXY` | `1` si corre detrás de un proxy en la misma máquina que escribe `X-Real-IP` (en nginx, `proxy_set_header X-Real-IP $remote_addr;`). Sin esto, los límites por IP verían a todos como uno solo | apagado |
| `SALAS_ARCHIVO` | Archivo donde se respaldan las salas (solo hashes de las claves) para que publicar una versión nueva no corte las consultas. Fuera de la carpeta de cada versión | sin respaldo |
| `SECRETO_METRICAS` | Secreto para firmar el permiso con que el médico manda las métricas de sus llamadas. Sin él se usa uno al azar y, al reiniciar, las llamadas en curso dejan de sumar hasta que el médico reconecta | uno al azar |
| `ORIGENES_PERMITIDOS` | Otros orígenes que pueden abrir el WebSocket, separados por coma, por ejemplo el dominio viejo durante un cambio | solo el propio |

`GET /salud` devuelve el estado del servidor, el número de salas y conexiones y cuántos errores reportaron los navegadores, en total y en la última hora (con cuántos equipos distintos), para monitoreo. Solo números: ni los mensajes ni las IP salen del servidor. Los errores de JavaScript de las páginas llegan a `POST /api/error-navegador` y quedan en el registro del servidor en una línea, sin la clave del médico ni datos de la consulta.

**Calidad de las llamadas.** Durante cada llamada, el navegador del médico manda a `POST /api/metricas-llamada` un resumen técnico parcial cada 30 segundos y el final al cerrarla o al salir de la página. El servidor se queda con el último de cada llamada, porque con el service worker activo Chromium pierde el envío que sale mientras se cierra la pestaña. El resumen dice cuánto tardó en conectar o si no conectó, cortes y cuántos se recuperaron, reinicios de ICE, si pasó por TURN, latencia mediana, pérdida recibida y enviada, y qué parte del tiempo la calidad fue débil. Sin nombres, sin el código de la sala y sin nada de lo que se dijo. Solo cuenta si trae el permiso firmado que el servidor le da al médico al entrar a su sala (vale 24 horas, y cada sala cuenta hasta 20 llamadas aunque el médico entre varias veces): sin eso, cualquiera podría inventar llamadas y disparar el aviso. El resumen final queda en una línea del registro (`grep "Llamada"`; si el médico cerró la pestaña sin terminar, puede faltar), y `/salud` muestra la suma de las últimas 24 horas en `llamadas24h`, que sí incluye esas llamadas. Si el médico recarga la página en plena llamada, cuenta como dos.

### Alertas si se cae

El workflow `Vigilancia` (`.github/workflows/vigilancia.yml`) revisa la demo desde fuera del VPS: que `/salud` diga «ok» y que cargue la página de inicio. Antes de dar la alarma lo intenta tres veces con 20 segundos entre una y otra, así que un reinicio por una publicación no despierta a nadie.

- **Si no responde**, abre un issue con la etiqueta `caida` que menciona al dueño del repositorio. GitHub lo avisa por correo (hace falta tener activado el correo para las menciones en la configuración de notificaciones). Trae qué falló, desde cuándo y qué revisar en el servidor.
- **Cuando vuelve**, comenta la hora y cuánto duró la caída, y cierra el issue. Mientras siga caída no repite el aviso.
- **Si suben los errores de los navegadores** (10 o más de JavaScript en la última hora), abre un issue con la etiqueta `errores`. Dice cuántos son y desde cuántos equipos, y trae el comando para verlos en el registro del servidor. Lo cierra cuando bajan a menos de 5 en una hora. El umbral se cambia con la variable del repositorio `UMBRAL_ERRORES`.
- **Si varias llamadas no logran conectar** (3 o más en 24 horas, al menos la cuarta parte y de 2 consultas o más), abre un issue con la etiqueta `llamadas` que apunta a revisar el TURN. Lo cierra cuando bajan a menos de 2 o del 15 %.
- **El certificado HTTPS**: si le quedan menos de 14 días, abre un issue con la etiqueta `certificado`; lo cierra cuando se renueva.
- **Para probar que el aviso llega**: Actions → Vigilancia → Run workflow → marcar «simulacro». Abre un issue de prueba sin tocar la demo, y la siguiente revisión normal lo cierra.

Para vigilar otra dirección, crea la variable del repositorio `URL_VIGILADA`.

**Ojo con el horario de GitHub.** El workflow pide correr cada 5 minutos, pero en la práctica GitHub corre los horarios de las cuentas gratuitas cuando puede: en esta cuenta, cada 3 a 6 horas. Por eso el aviso rápido sale de un vigilante en el propio VPS, que cada 15 minutos revisa la demo (incluidos `/salud` y los errores de la última hora) y, cuando algo empieza a fallar, dispara una revisión en GitHub que avisa por correo. Ese vigilante no puede avisar si se cae el VPS entero: de eso se entera este workflow cuando GitHub lo corre. Además, en un repositorio público GitHub apaga los horarios si pasan 60 días sin cambios en el repositorio; se vuelven a encender desde la pestaña Actions.

## Publicarlo

Se puede montar en un VPS con [autoalojado](https://github.com/MarSalvatore28/autoalojado), mi kit para publicar proyectos en servidores propios. El repositorio trae un `Dockerfile` simple:

```bash
docker build -t teleconsulta .
docker run -p 3000:3000 -e ICE_SERVERS='[...]' teleconsulta
```

Detrás de un proxy inverso, la ruta `/ws` tiene que dejar pasar WebSocket.

## Licencia

© 2026 Marlo Valle. Todos los derechos reservados. El código está publicado para que se pueda leer y evaluar; no se puede usar en producción sin permiso. Ver [LICENSE](LICENSE).
