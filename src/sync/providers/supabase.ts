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

const TABLE_NAME = 'teamlist_rooms';
const HEARTBEAT_MS = 25_000;
const FALLBACK_POLL_MS = 5000;

export function normalizeSupabaseUrl(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!host.endsWith('.supabase.co')) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

interface SupabaseRow {
  id?: string;
  version?: number;
  updated_at?: string;
  updated_by?: string;
  state?: unknown;
  activity?: unknown;
}

function rowToDocument(row: SupabaseRow): RoomDocument | null {
  if (!row || !row.state) return null;
  return {
    version: typeof row.version === 'number' && Number.isFinite(row.version) ? row.version : 1,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : new Date().toISOString(),
    updatedBy: typeof row.updated_by === 'string' ? row.updated_by.slice(0, 40) : 'Alguien',
    state: sanitizeListState(row.state),
    activity: sanitizeActivity(row.activity),
  };
}

/**
 * Supabase Realtime provider using native PostgREST + WebSocket Phoenix channels.
 * Requires zero npm dependencies. Each user deploys with their own Supabase project.
 */
export function createSupabaseProvider(env: SyncConfigEnv): SyncProvider {
  const supabaseUrl = normalizeSupabaseUrl(env.VITE_SUPABASE_URL);
  const anonKey =
    typeof env.VITE_SUPABASE_ANON_KEY === 'string' ? env.VITE_SUPABASE_ANON_KEY.trim() : '';

  const isConfigured = (): boolean => supabaseUrl !== null && anonKey.length >= 20;

  const restHeaders = (extra?: Record<string, string>): Record<string, string> => ({
    apikey: anonKey,
    Authorization: `Bearer ${anonKey}`,
    'Content-Type': 'application/json',
    ...extra,
  });

  const loadRoom = async (roomId: string): Promise<RoomDocument | null> => {
    if (!supabaseUrl || !isConfigured()) throw new Error('Supabase no está configurado.');
    if (!isValidRoomId(roomId)) throw new Error('Identificador de sala no válido.');
    const url = `${supabaseUrl}/rest/v1/${TABLE_NAME}?id=eq.${encodeURIComponent(roomId)}&select=id,version,updated_at,updated_by,state,activity`;
    const res = await fetch(url, {
      method: 'GET',
      headers: restHeaders({ Accept: 'application/json' }),
    });
    if (!res.ok) {
      throw new Error(`Error al leer la sala en Supabase (HTTP ${res.status}).`);
    }
    const rows = (await res.json()) as SupabaseRow[];
    if (!Array.isArray(rows) || rows.length === 0) return null;
    return rowToDocument(rows[0]!);
  };

  const saveRoom = async (roomId: string, doc: RoomDocument): Promise<void> => {
    if (!supabaseUrl || !isConfigured()) throw new Error('Supabase no está configurado.');
    if (!isValidRoomId(roomId)) throw new Error('Identificador de sala no válido.');
    const url = `${supabaseUrl}/rest/v1/${TABLE_NAME}?on_conflict=id`;
    const res = await fetch(url, {
      method: 'POST',
      headers: restHeaders({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify({
        id: roomId,
        version: doc.version,
        updated_at: doc.updatedAt,
        updated_by: doc.updatedBy.slice(0, 40),
        state: sanitizeListState(doc.state),
        activity: doc.activity.slice(0, MAX_ACTIVITY_EVENTS),
      }),
    });
    if (!res.ok) {
      throw new Error(`Error al guardar la sala en Supabase (HTTP ${res.status}).`);
    }
  };

  return {
    id: 'supabase',
    label: 'Supabase Realtime',
    description:
      'Sincronización instantánea con tu propio proyecto Supabase (PostgreSQL + Realtime WebSocket, sin SDK pesado).',
    supportsRealtime: true,
    isConfigured,
    configurationHint: () =>
      'Define VITE_SYNC_PROVIDER=supabase, VITE_SUPABASE_URL=https://tu-proyecto.supabase.co y VITE_SUPABASE_ANON_KEY',
    createRoom: async (state, actor, clientId) => {
      const roomId = generateRoomId();
      const now = new Date().toISOString();
      await saveRoom(roomId, {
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
      });
      return roomId;
    },
    loadRoom,
    saveRoom,
    subscribe: (roomId, { onUpdate, onStatus }) => {
      if (!supabaseUrl || !isConfigured() || !isValidRoomId(roomId)) {
        onStatus?.('error', 'Configuración de sala no válida.');
        return () => {};
      }

      let closed = false;
      let ws: WebSocket | null = null;
      let heartbeatTimer: number | null = null;
      let pollTimer: number | null = null;
      let refCounter = 1;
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
            emit(await loadRoom(roomId));
          } catch {
            onStatus?.('error', 'Sin conexión con Supabase');
          }
        }, FALLBACK_POLL_MS);
      };

      const host = new URL(supabaseUrl).host;
      const wsUrl = `wss://${host}/realtime/v1/websocket?apikey=${encodeURIComponent(anonKey)}&vsn=1.0.0`;
      const topic = `realtime:public:${TABLE_NAME}`;

      onStatus?.('connecting', 'Conectando con Supabase...');

      if (typeof WebSocket !== 'undefined') {
        try {
          ws = new WebSocket(wsUrl);
          ws.addEventListener('open', () => {
            if (closed || !ws) return;
            ws.send(
              JSON.stringify({
                topic,
                event: 'phx_join',
                payload: {
                  config: {
                    postgres_changes: [
                      {
                        event: '*',
                        schema: 'public',
                        table: TABLE_NAME,
                        filter: `id=eq.${roomId}`,
                      },
                    ],
                  },
                },
                ref: String(refCounter++),
              }),
            );
            onStatus?.('live', 'En directo · Supabase');
            heartbeatTimer = window.setInterval(() => {
              if (ws && ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    topic: 'phoenix',
                    event: 'heartbeat',
                    payload: {},
                    ref: String(refCounter++),
                  }),
                );
              }
            }, HEARTBEAT_MS);
          });

          ws.addEventListener('message', (msg) => {
            if (closed) return;
            try {
              const frame = JSON.parse(String(msg.data)) as {
                event?: string;
                payload?: { data?: { record?: SupabaseRow } };
              };
              if (frame.event === 'postgres_changes' && frame.payload?.data?.record) {
                emit(rowToDocument(frame.payload.data.record));
              }
            } catch {
              // Ignore non-JSON or unrelated frames.
            }
          });

          ws.addEventListener('error', () => {
            if (closed) return;
            ws?.close();
            ws = null;
            startFallbackPolling();
          });

          ws.addEventListener('close', () => {
            if (closed) return;
            if (heartbeatTimer !== null) {
              window.clearInterval(heartbeatTimer);
              heartbeatTimer = null;
            }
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
        if (heartbeatTimer !== null) window.clearInterval(heartbeatTimer);
        if (pollTimer !== null) window.clearInterval(pollTimer);
        ws?.close();
      };
    },
  };
}
