import type { TeamListState } from '../types';
import { MAX_IMPORT_BYTES, sanitizeListState } from '../state/validation';
import { isValidRoomId } from '../sync/types';

export const HASH_PARAM = 's=';
export const MAX_HASH_CHARS = 32_768;

interface WireState {
  t: string;
  d: string;
  l: string;
  lp?: [string, string, number | null, number | null];
  c: string;
  b: number;
  f: [number, number, number];
  lb: [string, string, string];
  ta?: number;
  p: string[];
  o?: string[];
  pr?: Record<string, [string, number, string]>;
  i: Array<[string, string, string, number, number, number, string, string]>;
}

function toWire(state: TeamListState): WireState {
  const wire: WireState = {
    t: state.title,
    d: state.date,
    l: state.location,
    c: state.currency,
    b: state.budget,
    f: [
      state.features.enableBudget ? 1 : 0,
      state.features.enableUnits ? 1 : 0,
      state.features.enableParticipants ? 1 : 0,
    ],
    lb: [state.labels.groupLabel, state.labels.itemLabel, state.labels.assignedLabel],
    ta: state.totalAttendees,
    p: state.participants,
    o: state.organizers,
    i: state.items.map((item) => [
      item.id,
      item.group,
      item.name,
      item.units,
      item.unitPrice,
      item.done ? 1 : 0,
      item.assignedTo,
      item.note,
    ]),
  };
  if (state.locationPlace) {
    wire.lp = [
      state.locationPlace.label,
      state.locationPlace.address ?? '',
      typeof state.locationPlace.lat === 'number' ? state.locationPlace.lat : null,
      typeof state.locationPlace.lon === 'number' ? state.locationPlace.lon : null,
    ];
  }
  const ruleEntries = Object.entries(state.paymentRules ?? {});
  if (ruleEntries.length > 0) {
    wire.pr = {};
    for (const [name, rule] of ruleEntries) {
      if (rule.mode === 'equal' && !rule.reason) continue;
      wire.pr[name] = [rule.mode, rule.amount ?? 0, rule.reason ?? ''];
    }
  }
  return wire;
}

function fromWire(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  const w = raw as Partial<WireState>;
  if (!Array.isArray(w.i) || !Array.isArray(w.f) || !Array.isArray(w.lb)) return raw;

  const locationPlace =
    Array.isArray(w.lp) && typeof w.lp[0] === 'string'
      ? {
          label: w.lp[0],
          ...(typeof w.lp[1] === 'string' && w.lp[1] ? { address: w.lp[1] } : {}),
          ...(typeof w.lp[2] === 'number' ? { lat: w.lp[2] } : {}),
          ...(typeof w.lp[3] === 'number' ? { lon: w.lp[3] } : {}),
        }
      : null;

  const paymentRules: Record<string, unknown> = {};
  if (w.pr && typeof w.pr === 'object' && !Array.isArray(w.pr)) {
    for (const [name, tuple] of Object.entries(w.pr)) {
      if (!Array.isArray(tuple) || typeof tuple[0] !== 'string') continue;
      paymentRules[name] = {
        mode: tuple[0],
        amount: typeof tuple[1] === 'number' ? tuple[1] : 0,
        reason: typeof tuple[2] === 'string' ? tuple[2] : '',
      };
    }
  }

  return {
    title: w.t,
    date: w.d,
    location: w.l,
    locationPlace,
    currency: w.c,
    budget: w.b,
    features: {
      enableBudget: w.f[0] === 1,
      enableUnits: w.f[1] === 1,
      enableParticipants: w.f[2] === 1,
    },
    labels: {
      groupLabel: w.lb[0],
      itemLabel: w.lb[1],
      assignedLabel: w.lb[2],
    },
    totalAttendees: typeof w.ta === 'number' ? w.ta : undefined,
    participants: Array.isArray(w.p) ? w.p : [],
    organizers: Array.isArray(w.o) ? w.o : [],
    paymentRules,
    items: w.i.map((row) =>
      Array.isArray(row)
        ? {
            id: row[0],
            group: row[1],
            name: row[2],
            units: row[3],
            unitPrice: row[4],
            done: row[5] === 1,
            assignedTo: row[6],
            note: row[7],
          }
        : null,
    ),
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function deflateBytes(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const stream = new CompressionStream('deflate-raw');
    const writer = stream.writable.getWriter();
    // Consume readable concurrently to prevent Web Streams backpressure deadlock in Chromium/Safari.
    const readPromise = new Response(stream.readable).arrayBuffer();
    await writer.write(toArrayBuffer(input));
    await writer.close();
    const buffer = await readPromise;
    return new Uint8Array(buffer);
  } catch {
    return null;
  }
}

async function inflateBytes(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const stream = new DecompressionStream('deflate-raw');
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();

    const readAll = (async (): Promise<Uint8Array | null> => {
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_IMPORT_BYTES) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return merged;
    })();

    const writeAll = (async () => {
      await writer.write(toArrayBuffer(input));
      await writer.close();
    })();

    const [merged] = await Promise.all([readAll, writeAll]);
    return merged;
  } catch {
    return null;
  }
}

/**
 * Encode the entire list state into a compact URL hash token (`d.<b64>` compressed or `u.<b64>` raw).
 */
export async function encodeStateToHash(state: TeamListState): Promise<string> {
  const json = JSON.stringify(toWire(state));
  const rawBytes = new TextEncoder().encode(json);
  const compressed = await deflateBytes(rawBytes);

  const token =
    compressed && compressed.byteLength < rawBytes.byteLength
      ? `d.${bytesToBase64Url(compressed)}`
      : `u.${bytesToBase64Url(rawBytes)}`;

  if (token.length > MAX_HASH_CHARS) {
    throw new Error('La lista es demasiado grande para compartir por enlace. Usa Exportar JSON.');
  }

  return `#${HASH_PARAM}${token}`;
}

export async function buildShareUrl(baseHref: string, state: TeamListState): Promise<string> {
  const cleanBase = baseHref.split('#')[0] ?? baseHref;
  const hash = await encodeStateToHash(state);
  return `${cleanBase}${hash}`;
}

export type ParsedShareInput =
  | { kind: 'snapshot'; hash: string }
  | { kind: 'room'; roomId: string };

/**
 * Parses either a full TeamList URL or a bare fragment (`#s=...`, `s=...`, `#room=...`, `room=...`).
 * Returns null on empty, malformed, or unsafe input.
 */
export function parsePastedShareInput(raw: string): ParsedShareInput | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_HASH_CHARS + 512) return null;

  let fragment = '';
  if (trimmed.includes('#')) {
    const hashIdx = trimmed.indexOf('#');
    fragment = trimmed.slice(hashIdx + 1);
  } else if (trimmed.startsWith('s=') || trimmed.startsWith('room=')) {
    fragment = trimmed;
  } else {
    return null;
  }

  if (fragment.startsWith(HASH_PARAM)) {
    const token = fragment.slice(HASH_PARAM.length);
    if (!token || token.length > MAX_HASH_CHARS) return null;
    if (!token.startsWith('d.') && !token.startsWith('u.')) return null;
    return { kind: 'snapshot', hash: `#${HASH_PARAM}${token}` };
  }

  const params = new URLSearchParams(fragment);
  const room = params.get('room') ?? '';
  if (isValidRoomId(room)) {
    return { kind: 'room', roomId: room };
  }

  return null;
}

/**
 * Decode and strictly sanitize a shared list from `window.location.hash`.
 */
export async function readStateFromHash(hash: string): Promise<TeamListState | null> {
  if (!hash || hash.length > MAX_HASH_CHARS + 10) return null;
  const trimmed = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!trimmed.startsWith(HASH_PARAM)) return null;

  const token = trimmed.slice(HASH_PARAM.length);
  if (!token || token.length > MAX_HASH_CHARS) return null;

  try {
    let jsonBytes: Uint8Array | null = null;
    if (token.startsWith('d.')) {
      jsonBytes = await inflateBytes(base64UrlToBytes(token.slice(2)));
    } else if (token.startsWith('u.')) {
      const decoded = base64UrlToBytes(token.slice(2));
      if (decoded.byteLength <= MAX_IMPORT_BYTES) {
        jsonBytes = decoded;
      }
    } else {
      return null;
    }

    if (!jsonBytes) return null;
    const text = new TextDecoder().decode(jsonBytes);
    const parsed: unknown = JSON.parse(text);
    return sanitizeListState(fromWire(parsed));
  } catch {
    return null;
  }
}
