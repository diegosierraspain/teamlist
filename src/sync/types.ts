import type { TeamListState } from '../types';

export type SyncProviderId = 'none' | 'firebase' | 'supabase' | (string & {});

export type SyncConnectionStatus = 'offline' | 'connecting' | 'live' | 'error';

export type SyncEventAction =
  | 'created'
  | 'checked'
  | 'unchecked'
  | 'added'
  | 'edited'
  | 'deleted'
  | 'updated';

export interface SyncEvent {
  id: string;
  actor: string;
  action: SyncEventAction;
  detail: string;
  at: string;
  clientId: string;
}

export interface RoomDocument {
  version: number;
  updatedAt: string;
  updatedBy: string;
  state: TeamListState;
  activity: SyncEvent[];
}

export interface SyncConfigEnv {
  VITE_SYNC_PROVIDER?: string;
  VITE_FIREBASE_DATABASE_URL?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  [key: string]: string | undefined;
}

export interface SyncSubscribeCallbacks {
  onUpdate: (doc: RoomDocument) => void;
  onStatus?: (status: SyncConnectionStatus, detail?: string) => void;
}

export interface SyncProvider {
  readonly id: SyncProviderId;
  readonly label: string;
  readonly description: string;
  readonly supportsRealtime: boolean;
  isConfigured: () => boolean;
  configurationHint: () => string;
  createRoom: (state: TeamListState, actor: string, clientId: string) => Promise<string>;
  loadRoom: (roomId: string) => Promise<RoomDocument | null>;
  saveRoom: (roomId: string, doc: RoomDocument) => Promise<void>;
  subscribe: (roomId: string, callbacks: SyncSubscribeCallbacks) => () => void;
}

export const MAX_ACTIVITY_EVENTS = 25;

const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,40}$/;

export function isValidRoomId(roomId: string): boolean {
  return ROOM_ID_RE.test(roomId);
}

/**
 * Generates an unguessable 128-bit room token encoded as Base64URL (22 chars).
 */
export function generateRoomId(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    throw new Error('Secure random generator is unavailable in this environment.');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function extractRoomIdFromHash(hash: string): string | null {
  if (!hash) return null;
  const cleaned = hash.startsWith('#') ? hash.slice(1) : hash;
  const params = new URLSearchParams(cleaned);
  const candidate = params.get('room') ?? '';
  return isValidRoomId(candidate) ? candidate : null;
}

export function sanitizeActivity(raw: unknown): SyncEvent[] {
  if (!Array.isArray(raw)) return [];
  const validActions = new Set<SyncEventAction>([
    'created',
    'checked',
    'unchecked',
    'added',
    'edited',
    'deleted',
    'updated',
  ]);
  const out: SyncEvent[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_ACTIVITY_EVENTS; i++) {
    const item = raw[i];
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.slice(0, 48) : `ev-${i}`;
    const actor =
      typeof rec.actor === 'string' && rec.actor.trim()
        ? rec.actor.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 40)
        : 'Alguien';
    const actionRaw = rec.action as SyncEventAction;
    const action: SyncEventAction = validActions.has(actionRaw) ? actionRaw : 'updated';
    const detail =
      typeof rec.detail === 'string'
        ? rec.detail.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 120)
        : '';
    const at =
      typeof rec.at === 'string' && rec.at.length <= 40 ? rec.at : new Date().toISOString();
    const clientId = typeof rec.clientId === 'string' ? rec.clientId.slice(0, 48) : '';
    out.push({ id, actor, action, detail, at, clientId });
  }
  return out;
}

export function formatSyncEventText(event: SyncEvent): string {
  const detail = event.detail ? ` «${event.detail}»` : '';
  switch (event.action) {
    case 'created':
      return `${event.actor} creó la sala${detail}`;
    case 'checked':
      return `${event.actor} tachó${detail}`;
    case 'unchecked':
      return `${event.actor} desmarcó${detail}`;
    case 'added':
      return `${event.actor} añadió${detail}`;
    case 'edited':
      return `${event.actor} editó${detail}`;
    case 'deleted':
      return `${event.actor} borró${detail}`;
    default:
      return `${event.actor} actualizó la lista${detail}`;
  }
}
