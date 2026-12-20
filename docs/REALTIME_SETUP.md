# Guía de configuración: Tiempo real con Firebase o Supabase

La demo pública de **TeamList** funciona **100% sin servidor** (`VITE_SYNC_PROVIDER=none`): nadie guarda tus listas en ninguna base de datos y no usa cuentas ni proyectos del autor.

Si quieres instalar **tu propia copia** para que tu familia, amigos o equipo **tachen artículos en tiempo real** (y reciban avisos en el móvil), elige **Firebase** o **Supabase** con una sola variable de entorno.

---

## 1. Selector de proveedor (`VITE_SYNC_PROVIDER`)

TeamList incluye una API enchufable en `src/sync/` sin dependencias externas:

| Valor | Qué hace | ¿Requiere cuenta? |
| :--- | :--- | :--- |
| `none` *(por defecto)* | Comparte copias comprimidas dentro del enlace `#s=...` | No |
| `firebase` | Tiempo real con **tu** Firebase Realtime Database (REST + SSE) | Sí (plan gratis Spark) |
| `supabase` | Tiempo real con **tu** proyecto Supabase (PostgreSQL + WebSocket) | Sí (plan gratis) |

> **Importante:** usa siempre **tu propio proyecto** y guarda tus variables en `.env.local` (ignorado por Git) o en el panel de variables de tu plataforma de despliegue (Vercel, Netlify, Cloudflare Pages o Docker). **Nunca subas `.env.local` a un repositorio público.**

---

## 2. Opción A — Firebase Realtime Database (5 minutos)

1. Entra en [Firebase Console](https://console.firebase.google.com/) y crea un proyecto gratuito.
2. En el menú lateral ve a **Compilación → Realtime Database** y pulsa **Crear base de datos**.
3. Elige la región más cercana (ej. `europe-west1`) y empieza en **modo bloqueado**.
4. Copia la URL que aparece arriba (ejemplo: `https://mi-proyecto-default-rtdb.europe-west1.firebasedatabase.app`).
5. Ve a la pestaña **Reglas**, pega el contenido de [`docs/firebase-database.rules.json`](./firebase-database.rules.json) y pulsa **Publicar**.
   - Estas reglas bloquean la lectura/escritura raíz y validan el formato del ID aleatorio de 128 bits de cada sala.
6. Crea el archivo `.env.local` en la raíz de `teamlist/`:

```env
VITE_SYNC_PROVIDER=firebase
VITE_FIREBASE_DATABASE_URL=https://mi-proyecto-default-rtdb.europe-west1.firebasedatabase.app
```

7. Arranca o compila tu copia:

```bash
npm install
npm run dev       # probar en local
npm run build     # generar dist/ listo para publicar
```

8. Pulsa **Compartir** en la app: ahora creará un enlace **`#room=...`** que sincroniza al segundo en todos los móviles que lo abran.

---

## 3. Opción B — Supabase Realtime (5 minutos)

1. Entra en [Supabase](https://supabase.com/) y crea un proyecto gratuito.
2. Abre **SQL Editor**, pega el contenido de [`docs/supabase-schema.sql`](./supabase-schema.sql) y pulsa **Run**.
   - Crea la tabla `teamlist_rooms`, activa **RLS** con límite de tamaño (100 KB) y habilita **Realtime**.
3. Ve a **Project Settings → API** y copia:
   - **Project URL** (`https://xxxx.supabase.co`)
   - **anon / public key** (nunca uses la `service_role` key en el frontend)
4. Crea `.env.local` en la raíz de `teamlist/`:

```env
VITE_SYNC_PROVIDER=supabase
VITE_SUPABASE_URL=https://xxxx.supabase.co
VITE_SUPABASE_ANON_KEY=tu-clave-anon-publica
```

5. Arranca o compila tu copia:

```bash
npm install
npm run dev
npm run build
```

6. Pulsa **Compartir** para generar tu enlace **`#room=...`** en tiempo real.

---

## 4. Notificaciones en móvil (nota honesta)

- Cuando alguien añade, edita, tacha o borra un elemento en una sala `#room=...`, el resto de pantallas lo ven al instante en la barra superior de **actividad en directo** y pueden activar **notificaciones del navegador** (botón *Avisos*).
- **En escritorio y Android (Chrome/Edge):** basta aceptar el permiso del navegador.
- **En iPhone / iPad (iOS):** Apple solo permite notificaciones web si primero **instalas la app en tu pantalla de inicio** (*Safari → Compartir → Añadir a pantalla de inicio*) y activas los avisos desde el icono instalado.

---

## 5. Despliegue rápido de tu propia copia

En **Vercel**, **Netlify** o **Cloudflare Pages**:
- Build command: `npm run build`
- Output directory: `dist`
- Añade las mismas variables `VITE_*` en el panel de *Environment Variables* del hosting.

---

## 6. Para desarrolladores: añadir tu propio proveedor

Toda la sincronización pasa por una interfaz mínima (`SyncProvider` en `src/sync/types.ts`):

- `isConfigured(): boolean`
- `createRoom(state, actor, clientId): Promise<string>`
- `loadRoom(roomId): Promise<RoomDocument | null>`
- `saveRoom(roomId, doc): Promise<void>`
- `subscribe(roomId, { onUpdate, onStatus }): () => void`

Puedes registrar un proveedor adicional (por ejemplo, Cloudflare Durable Objects, PocketBase o tu API propia) llamando a `registry.registerProvider(miProveedor)` en `src/sync/registry.ts` y seleccionándolo con `VITE_SYNC_PROVIDER=mi-proveedor`.
