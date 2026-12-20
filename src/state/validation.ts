import type {
  CurrencyCode,
  ListItem,
  LocationPlace,
  ParticipantPaymentRule,
  PaymentRuleMode,
  TeamListState,
  ThemeMode,
} from '../types';
import { cloneListState, getDefaultState } from '../engine/templates';

export const MAX_ITEMS = 250;
export const MAX_PARTICIPANTS = 50;
export const MAX_ATTENDEES = 500;
export const MAX_IMPORT_BYTES = 100 * 1024;
const MAX_TITLE_LEN = 80;
const MAX_LABEL_LEN = 32;
const MAX_NOTE_LEN = 160;
const MAX_NAME_LEN = 50;
const MAX_ADDRESS_LEN = 140;
const MAX_REASON_LEN = 60;

const VALID_CURRENCIES = new Set<CurrencyCode>(['EUR', 'USD', 'GBP']);
const VALID_THEMES = new Set<ThemeMode>(['system', 'dark', 'light']);
const VALID_RULE_MODES = new Set<PaymentRuleMode>(['equal', 'exempt', 'extra', 'fixed']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function safeGet(obj: Record<string, unknown>, key: string): unknown {
  if (FORBIDDEN_KEYS.has(key)) return undefined;
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

function sanitizeString(value: unknown, fallback: string, maxLen: number): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLen);
}

function clampFinite(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function sanitizeBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function sanitizeDate(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : '';
}

function sanitizeLocationPlace(raw: unknown): LocationPlace | null {
  if (!isPlainRecord(raw)) return null;
  const label = sanitizeString(safeGet(raw, 'label'), '', MAX_TITLE_LEN);
  if (!label) return null;
  const address = sanitizeString(safeGet(raw, 'address'), '', MAX_ADDRESS_LEN);
  const latRaw = safeGet(raw, 'lat');
  const lonRaw = safeGet(raw, 'lon');
  const hasCoords =
    typeof latRaw === 'number' &&
    Number.isFinite(latRaw) &&
    latRaw >= -90 &&
    latRaw <= 90 &&
    typeof lonRaw === 'number' &&
    Number.isFinite(lonRaw) &&
    lonRaw >= -180 &&
    lonRaw <= 180;

  const place: LocationPlace = { label };
  if (address) place.address = address;
  if (hasCoords) {
    place.lat = Math.round(latRaw * 1e6) / 1e6;
    place.lon = Math.round(lonRaw * 1e6) / 1e6;
  }
  return place;
}

function sanitizeItem(raw: unknown, index: number): ListItem | null {
  if (!isPlainRecord(raw)) return null;
  const idRaw = sanitizeString(safeGet(raw, 'id'), `item-${index + 1}`, 36);
  const safeId = idRaw.replace(/[^a-zA-Z0-9_-]/g, '') || `item-${index + 1}`;
  return {
    id: safeId,
    group: sanitizeString(safeGet(raw, 'group'), 'General', MAX_NAME_LEN),
    name: sanitizeString(safeGet(raw, 'name'), `Elemento ${index + 1}`, MAX_TITLE_LEN),
    units: clampFinite(safeGet(raw, 'units'), 1, 0, 100_000),
    unitPrice: clampFinite(safeGet(raw, 'unitPrice'), 0, 0, 1_000_000),
    done: sanitizeBool(safeGet(raw, 'done'), false),
    assignedTo: sanitizeString(safeGet(raw, 'assignedTo'), '', MAX_NAME_LEN),
    note: sanitizeString(safeGet(raw, 'note'), '', MAX_NOTE_LEN),
  };
}

/**
 * Strictly validate and clamp any untrusted list payload (JSON import, URL hash, or remote room).
 * TeamList operates 100% in memory with zero browser storage APIs.
 */
export function sanitizeListState(raw: unknown): TeamListState {
  const defaults = getDefaultState();
  if (!isPlainRecord(raw)) {
    return defaults;
  }

  const currencyRaw = safeGet(raw, 'currency');
  const currency: CurrencyCode =
    typeof currencyRaw === 'string' && VALID_CURRENCIES.has(currencyRaw as CurrencyCode)
      ? (currencyRaw as CurrencyCode)
      : defaults.currency;

  const featuresRaw = isPlainRecord(safeGet(raw, 'features'))
    ? (safeGet(raw, 'features') as Record<string, unknown>)
    : {};

  const labelsRaw = isPlainRecord(safeGet(raw, 'labels'))
    ? (safeGet(raw, 'labels') as Record<string, unknown>)
    : {};

  const participantsRaw = safeGet(raw, 'participants');
  const participants: string[] = [];
  const participantMap = new Map<string, string>();
  if (Array.isArray(participantsRaw)) {
    for (let i = 0; i < participantsRaw.length && participants.length < MAX_PARTICIPANTS; i++) {
      const name = sanitizeString(participantsRaw[i], '', MAX_NAME_LEN);
      const key = name.toLowerCase();
      if (name && !participantMap.has(key)) {
        participantMap.set(key, name);
        participants.push(name);
      }
    }
  }

  // Enforce Y subset of X: every organizer must exist inside participants.
  const organizersRaw = safeGet(raw, 'organizers');
  const organizers: string[] = [];
  const seenOrganizers = new Set<string>();
  if (Array.isArray(organizersRaw)) {
    for (let i = 0; i < organizersRaw.length && organizers.length < MAX_PARTICIPANTS; i++) {
      const name = sanitizeString(organizersRaw[i], '', MAX_NAME_LEN);
      const key = name.toLowerCase();
      if (!name || seenOrganizers.has(key)) continue;

      let canonical = participantMap.get(key);
      if (!canonical) {
        if (participants.length >= MAX_PARTICIPANTS) continue;
        canonical = name;
        participantMap.set(key, canonical);
        participants.push(canonical);
      }
      seenOrganizers.add(key);
      organizers.push(canonical);
    }
  }

  // Backward compatible with v2.0 payloads that omitted totalAttendees.
  const totalAttendeesRaw = safeGet(raw, 'totalAttendees');
  const parsedTotal = Math.round(
    clampFinite(totalAttendeesRaw, participants.length, 0, MAX_ATTENDEES),
  );
  const totalAttendees = Math.max(parsedTotal, participants.length);

  const itemsRaw = safeGet(raw, 'items');
  const items: ListItem[] = [];
  const seenIds = new Set<string>();
  if (Array.isArray(itemsRaw)) {
    for (let i = 0; i < itemsRaw.length && items.length < MAX_ITEMS; i++) {
      const item = sanitizeItem(itemsRaw[i], i);
      if (item && !seenIds.has(item.id)) {
        seenIds.add(item.id);
        items.push(item);
      }
    }
  }

  const location = sanitizeString(safeGet(raw, 'location'), '', MAX_TITLE_LEN);
  const locationPlace = sanitizeLocationPlace(safeGet(raw, 'locationPlace'));

  // Sanitize optional per-person payment rules (strictly keyed to existing participants).
  const paymentRules: Record<string, ParticipantPaymentRule> = {};
  const rulesRaw = safeGet(raw, 'paymentRules');
  if (isPlainRecord(rulesRaw)) {
    for (const key of Object.keys(rulesRaw)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const canonical = participantMap.get(key.trim().toLowerCase());
      if (!canonical) continue;
      const ruleObj = safeGet(rulesRaw, key);
      if (!isPlainRecord(ruleObj)) continue;
      const modeRaw = safeGet(ruleObj, 'mode');
      const mode: PaymentRuleMode =
        typeof modeRaw === 'string' && VALID_RULE_MODES.has(modeRaw as PaymentRuleMode)
          ? (modeRaw as PaymentRuleMode)
          : 'equal';
      const reason = sanitizeString(safeGet(ruleObj, 'reason'), '', MAX_REASON_LEN);
      if (mode === 'equal' && !reason) continue;
      const rule: ParticipantPaymentRule = { mode };
      if (mode === 'extra' || mode === 'fixed') {
        rule.amount = Math.round(clampFinite(safeGet(ruleObj, 'amount'), 0, 0, 1_000_000) * 100) / 100;
      }
      if (reason) rule.reason = reason;
      paymentRules[canonical] = rule;
    }
  }

  return {
    title: sanitizeString(safeGet(raw, 'title'), 'Nueva lista', MAX_TITLE_LEN),
    date: sanitizeDate(safeGet(raw, 'date')),
    location,
    locationPlace,
    currency,
    budget: clampFinite(safeGet(raw, 'budget'), 0, 0, 10_000_000),
    features: {
      enableBudget: sanitizeBool(safeGet(featuresRaw, 'enableBudget'), true),
      enableUnits: sanitizeBool(safeGet(featuresRaw, 'enableUnits'), true),
      enableParticipants: sanitizeBool(safeGet(featuresRaw, 'enableParticipants'), true),
    },
    labels: {
      groupLabel: sanitizeString(safeGet(labelsRaw, 'groupLabel'), 'Categoría', MAX_LABEL_LEN),
      itemLabel: sanitizeString(safeGet(labelsRaw, 'itemLabel'), 'Artículo', MAX_LABEL_LEN),
      assignedLabel: sanitizeString(safeGet(labelsRaw, 'assignedLabel'), 'Responsable', MAX_LABEL_LEN),
    },
    totalAttendees,
    participants,
    organizers,
    paymentRules,
    items,
  };
}

export function isValidTheme(value: unknown): value is ThemeMode {
  return typeof value === 'string' && VALID_THEMES.has(value as ThemeMode);
}

export function parseListJson(
  jsonText: string,
): { ok: true; state: TeamListState } | { ok: false; error: string } {
  if (typeof jsonText !== 'string' || jsonText.length === 0) {
    return { ok: false, error: 'El archivo JSON está vacío.' };
  }
  const byteSize = new TextEncoder().encode(jsonText).byteLength;
  if (byteSize > MAX_IMPORT_BYTES) {
    return { ok: false, error: 'El archivo supera el límite permitido de 100 KB.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'El formato del archivo JSON no es válido.' };
  }

  if (!isPlainRecord(parsed)) {
    return { ok: false, error: 'La raíz del archivo JSON debe ser un objeto.' };
  }

  const maybeState = safeGet(parsed, 'state');
  const candidate = isPlainRecord(maybeState) ? maybeState : parsed;
  return { ok: true, state: sanitizeListState(candidate) };
}

export function serializeListJson(state: TeamListState): string {
  return JSON.stringify(
    {
      app: 'teamlist',
      version: '3.1.0',
      exportedAt: new Date().toISOString(),
      state: cloneListState(state),
    },
    null,
    2,
  );
}
