import { sanitizeListState } from '../../state/validation';
import {
  generateRoomId,
  isValidRoomId,
  MAX_ACTIVITY_EVENTS,
  sanitizeActivity,
  type RoomDocument,
  type SyncConfigEnv,
  type SyncProvider,
} from '../types';

const ALLOWED_FIREBASE_SUFFIXES = ['.firebasedatabase.app', '.firebaseio.com'];
const FALLBACK_POLL_MS = 5000;

export function normalizeFirebaseDbUrl(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    const ok = ALLOWED_FIREBASE_SUFFIXES.some((suffix) => host.endsWith(suffix));
    if (!ok) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function parseRoomDocument(raw: unknown): RoomDocument | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  if (!rec.state) return null;
  return {
    version: typeof rec.version === 'number' && Number.isFinite(rec.version) ? rec.version : 1,
    updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date().toISOString(),
    updatedBy: typeof rec.updatedBy === 'string' ? rec.updatedBy.slice(0, 40) : 'Alguien',
    state: sanitizeListState(rec.state),
    activity: sanitizeActivity(rec.activity),
  };
}

/**
 * Firebase Realtime Database provider using native REST + Server-Sent Events (EventSource).
 * Requires zero npm dependencies. Each user deploys with their own Firebase project URL.
 */
export function createFirebaseProvider(env: SyncConfigEnv): SyncProvider {
  const dbUrl = normalizeFirebaseDbUrl(env.VITE_FIREBASE_DATABASE_URL);

  const roomUrl = (roomId: string): string => {
    if (!dbUrl) throw new Error('Firebase no está configurado.');
    if (!isValidRoomId(roomId)) throw new Error('Identificador de sala no válido.');
    return `${dbUrl}/rooms/${encodeURIComponent(roomId)}.json`;
  };

  const loadRoom = async (roomId: string): Promise<RoomDocument | null> => {
    const res = await fetch(roomUrl(roomId), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`Error al leer la sala en Firebase (HTTP ${res.status}).`);
    }
    const json: unknown = await res.json();
    if (json === null) return null;
    return parseRoomDocument(json);
  };

  const saveRoom = async (roomId: string, doc: RoomDocument): Promise<void> => {
    const payload: RoomDocument = {
      version: doc.version,
      updatedAt: doc.updatedAt,
      updatedBy: doc.updatedBy.slice(0, 40),
      state: sanitizeListState(doc.state),
      activity: doc.activity.slice(0, MAX_ACTIVITY_EVENTS),
    };
    const res = await fetch(roomUrl(roomId), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`Error al guardar la sala en Firebase (HTTP ${res.status}).`);
    }
  };

  return {
    id: 'firebase',
    label: 'Firebase Realtime DB',
    description:
      'Sincronización instantánea con tu propia base de datos Firebase Realtime Database (REST + SSE, sin SDK pesado).',
    supportsRealtime: true,
    isConfigured: () => dbUrl !== null,
    configurationHint: () =>
      'Define VITE_SYNC_PROVIDER=firebase y VITE_FIREBASE_DATABASE_URL=https://tu-proyecto-default-rtdb.europe-west1.firebasedatabase.app',
    createRoom: async (state, actor, clientId) => {
      const roomId = generateRoomId();
      const now = new Date().toISOString();
      const doc: RoomDocument = {
        version: 1,
        updatedAt: now,
        updatedBy: actor,
        state: sanitizeListState(state),
        activity: [
          {
            id: `ev-${Date.now().toString(36)}`,
            actor,
            action: 'created',
            detail: state.title,
            at: now,
            clientId,
          },
        ],
      };
      await saveRoom(roomId, doc);
      return roomId;
    },
    loadRoom,
    saveRoom,
    subscribe: (roomId, { onUpdate, onStatus }) => {
      if (!dbUrl || !isValidRoomId(roomId)) {
        onStatus?.('error', 'Configuración de sala no válida.');
        return () => {};
      }

      let closed = false;
      let es: EventSource | null = null;
      let pollTimer: number | null = null;
      let lastSeenVersion = -1;

      const emit = (doc: RoomDocument | null) => {
        if (!doc || closed) return;
        if (doc.version === lastSeenVersion) return;
        lastSeenVersion = doc.version;
        onUpdate(doc);
      };

      const startFallbackPolling = () => {
        if (closed || pollTimer !== null) return;
        onStatus?.('live', 'Sincronizando (modo consulta)');
        pollTimer = window.setInterval(async () => {
          if (closed) return;
          try {
            const doc = await loadRoom(roomId);
            emit(doc);
          } catch {
            onStatus?.('error', 'Sin conexión con Firebase');
          }
        }, FALLBACK_POLL_MS);
      };

      onStatus?.('connecting', 'Conectando con Firebase...');

      if (typeof EventSource !== 'undefined') {
        try {
          es = new EventSource(roomUrl(roomId));
          es.addEventListener('open', () => {
            if (!closed) onStatus?.('live', 'En directo · Firebase');
          });
          es.addEventListener('put', (ev: MessageEvent<string>) => {
            if (closed) return;
            try {
              const parsed = JSON.parse(ev.data) as { path?: string; data?: unknown };
              if (parsed.path === '/' && parsed.data) {
                emit(parseRoomDocument(parsed.data));
              } else {
                // Partial path update: fetch full sanitized document.
                loadRoom(roomId)
                  .then((doc) => emit(doc))
                  .catch(() => {});
              }
            } catch {
              // Ignore malformed SSE frame.
            }
          });
          es.addEventListener('error', () => {
            if (closed) return;
            es?.close();
            es = null;
            startFallbackPolling();
          });
        } catch {
          startFallbackPolling();
        }
      } else {
        startFallbackPolling();
      }

      return () => {
        closed = true;
        es?.close();
        if (pollTimer !== null) window.clearInterval(pollTimer);
      };
    },
  };
}
