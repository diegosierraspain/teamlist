# TeamList

> *Organiza eventos, viajes y compras en grupo desde el móvil, sin Excel y sin complicaciones.*

Web app **mobile-first**, **100% personalizable** y de **software libre (MIT)** con **3 pestañas sencillas** (*Lista*, *Personas*, *Ajustes*), reparto automático de gastos con **X asistentes e Y organizadores**, buscador gratuito de **ubicaciones con enlace a Google Maps** y una **API enchufable** para usarla **sin servidor** o conectarla a **tu propio Firebase o Supabase** en tiempo real.

---

## Novedades v3.2

- **Pantalla de inicio + asistente en 2 pasos:**
  - Dos botones claros al abrir: **Iniciar evento** (elige plantilla predefinida o desde cero → completa nombre, fecha, presupuesto, lugar y asistentes con opción de incluir ejemplos) y **Cargar evento** (sube un `.json` o pega un enlace `#s=...` / `#room=...` y entra directo a la lista sin pasar por el asistente).
  - Si ya tienes una lista abierta en la sesión, aparece el acceso rápido **Continuar con...** para no perder nada.
- **Tiempo real activable a posteriori:**
  - Crea tu lista sin preocuparte por servidores. Al pulsar **Compartir**, si tu instancia tiene Firebase o Supabase configurado, puedes activar la sala en tiempo real en ese momento o compartir una copia sin servidor (`#s=...`). En la demo pública se muestra una guía rápida integrada hacia [`docs/REALTIME_SETUP.md`](./docs/REALTIME_SETUP.md).
- **Pensada para cualquier edad en el móvil:**
  - Navegación inferior en **3 pestañas** (*Lista*, *Personas*, *Ajustes*), botones y checkboxes grandes (`44×44`), textos de entrada de `16px` (sin auto-zoom en iPhone), fechas legibles (*sáb, 20 dic*), **chips de categorías siempre visibles** para filtrar y crear artículos en un toque, **stepper** de unidades y subtotal en directo.
- **X asistentes · Y organizadores y reglas de pago flexibles:**
  - Indica cuántos vais en total aunque no escribas todos los nombres y marca con **★** quién organiza.
  - **Ajuste individual por persona:** *Igual que todos*, *No paga (Invitado)*, *Asume más (+€)* o *Cantidad fija (€)* con motivo opcional (*Cumpleañero*, *Solo parte del plan*...).
  - **Resumen «Quién paga a quién»** con aviso de excepciones y botón **Copiar pagos** listo para pegar en WhatsApp.
- **Ubicación con callejero y PDIs:**
  - Autocompletado gratuito con **OpenStreetMap (Photon)** — sin API keys — y botón directo **«Cómo llegar ↗»** en Google Maps (también acepta enlaces HTTPS de Google/Apple Maps).
- **Tiempo real opcional con tu propio backend (0 cuentas del autor):**
  - Por defecto funciona **sin servidor** con enlaces comprimidos (`#s=...`).
  - Incluye una **API limpia de proveedores** (`src/sync/`) para activar **Firebase Realtime Database** o **Supabase Realtime** en tu propia copia con una sola variable (`VITE_SYNC_PROVIDER`), con historial de actividad en directo y notificaciones web.
  - Consulta la guía paso a paso en **[`docs/REALTIME_SETUP.md`](./docs/REALTIME_SETUP.md)**.
- **Personalizable y exportable:**
  - 4 plantillas rápidas (*Barbacoa / Evento*, *Viaje / Escapada*, *Checklist sin gastos*, *Lista desde cero*), monedas `EUR / USD / GBP`, columnas renombrables, resumen para **WhatsApp**, exportación **CSV** (protegida contra *formula injection*) e importación/exportación **JSON**.

---

## Privacidad y seguridad

- **Cero dependencias de runtime** (`dependencies: {}`): TypeScript estricto + Vite + CSS nativo.
- **Cero almacenamiento en el dispositivo** en la demo pública: sin `localStorage`, `sessionStorage`, cookies ni `indexedDB`.
- **CSP estricta** sin `unsafe-inline`, cero `innerHTML`, sanitización de payloads entrantes contra *prototype pollution* y validación estricta de URLs de mapas y proveedores.

---

## Uso local y verificación

Requisitos: Node.js `>= 20`.

```bash
npm install
npm run dev
npm run typecheck
npm test
npm run build
```

Para activar sincronización en tiempo real en tu propia instancia, copia `.env.example` a `.env.local` y sigue **[`docs/REALTIME_SETUP.md`](./docs/REALTIME_SETUP.md)**.

---

## Despliegue

- **GitHub Pages (modo sin servidor):** activa **Settings → Pages → Source: GitHub Actions**. El flujo `.github/workflows/pages.yml` despliega automáticamente en cada push a `main`.
- **Vercel / Netlify / Cloudflare Pages (con o sin tiempo real):** build command `npm run build`, output directory `dist`.
- **Docker:** `docker compose up -d --build` (contenedor `nginx-unprivileged` de solo lectura en el puerto `8080`).

---

## Licencia

Distribuido bajo licencia [MIT](./LICENSE).
