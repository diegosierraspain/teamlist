# Política de Seguridad

TeamList es una aplicación 100% cliente (*zero-server*, *zero-storage*): no tiene backend, no requiere registro, no recoge telemetría ni almacena datos en el navegador.

## Garantías de seguridad implementadas
- **Arquitectura efímera (0 almacenamiento):** no usa `localStorage`, `sessionStorage`, cookies ni `indexedDB`. Toda la información existe solo en memoria RAM y en el enlace que el usuario decide compartir (`#s=...`).
- **Content Security Policy (CSP) estricta:** `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'`, sin atributos `style=` en línea en `index.html`.
- **Cero dependencias de runtime y cero CDNs externos:** TypeScript/CSS puro empaquetado localmente.
- **Cero `innerHTML`:** todo el DOM dinámico se construye mediante `createElement` y `textContent`.
- **Validación estricta de enlaces e importaciones JSON:** límite de 100 KB descomprimidos, bloqueo de claves de *prototype pollution* (`__proto__`, `constructor`, `prototype`) y acotación de todos los campos.
- **Protección contra inyección de fórmulas en CSV:** cualquier celda que empiece por `=`, `+`, `-`, `@`, `\t` o `\r` se neutraliza con prefijo `'` antes de exportar.
- **Contenedor Docker endurecido:** `nginx-unprivileged`, `read_only: true`, `cap_drop: [ALL]` y `no-new-privileges:true`.

## Privacidad de los enlaces compartidos
Cualquier persona con acceso al enlace `#s=...` puede leer los datos incluidos en esa instantánea (el contenido viaja en el fragmento de la URL, nunca se envía al servidor en peticiones HTTP estándar). No incluyas información confidencial ni contraseñas en los enlaces.

## Reportar una vulnerabilidad
Si encuentras un fallo de seguridad, abre un aviso privado (*Private Vulnerability Reporting*) en la pestaña **Security** del repositorio.
