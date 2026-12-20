import { describe, expect, it } from 'vitest';
import {
  buildShareUrl,
  encodeStateToHash,
  MAX_HASH_CHARS,
  parsePastedShareInput,
  readStateFromHash,
} from '../src/engine/share';
import { LIST_TEMPLATES, cloneListState } from '../src/engine/templates';
import {
  MAX_ATTENDEES,
  MAX_IMPORT_BYTES,
  MAX_ITEMS,
  MAX_PARTICIPANTS,
  parseListJson,
  sanitizeListState,
  serializeListJson,
} from '../src/state/validation';

describe('Zero-server URL hash sharing (#s=...)', () => {
  it('round-trips full v3.0 state including attendees, organizers, and location coords', async () => {
    const original = cloneListState(LIST_TEMPLATES[0]!.state);
    original.title = 'Reunión logística — Año Nuevo';
    original.location = 'Plaza Mayor';
    original.locationPlace = {
      label: 'Plaza Mayor',
      address: 'Madrid, España',
      lat: 40.4155,
      lon: -3.7074,
    };
    original.labels = {
      groupLabel: 'Sección',
      itemLabel: 'Acción',
      assignedLabel: 'Encargado',
    };
    original.currency = 'USD';
    original.date = '2026-12-30';
    original.features.enableUnits = false;
    original.totalAttendees = 12;
    original.organizers = ['Ana', 'Lucía'];
    original.paymentRules = {
      Carlos: { mode: 'exempt', reason: 'Cumpleañero' },
      Ana: { mode: 'extra', amount: 15, reason: 'Postre' },
    };

    const hash = await encodeStateToHash(original);
    expect(hash.startsWith('#s=')).toBe(true);

    const decoded = await readStateFromHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded?.title).toBe(original.title);
    expect(decoded?.currency).toBe('USD');
    expect(decoded?.date).toBe('2026-12-30');
    expect(decoded?.totalAttendees).toBe(12);
    expect(decoded?.organizers).toEqual(['Ana', 'Lucía']);
    expect(decoded?.paymentRules).toEqual(original.paymentRules);
    expect(decoded?.locationPlace).toEqual(original.locationPlace);
    expect(decoded?.features.enableUnits).toBe(false);
    expect(decoded?.labels).toEqual(original.labels);

    const fullUrl = await buildShareUrl('https://example.test/teamlist/#old', original);
    expect(fullUrl.startsWith('https://example.test/teamlist/#s=')).toBe(true);
  });

  it('rejects malformed, unknown-prefix, and oversized hashes cleanly', async () => {
    expect(await readStateFromHash('')).toBeNull();
    expect(await readStateFromHash('#other=abc')).toBeNull();
    expect(await readStateFromHash('#s=x.notvalid')).toBeNull();
    expect(await readStateFromHash('#s=u.%%%')).toBeNull();
    expect(await readStateFromHash(`#s=u.${'a'.repeat(MAX_HASH_CHARS + 50)}`)).toBeNull();
  });

  it('parses pasted snapshot and live-room links cleanly', () => {
    expect(parsePastedShareInput('https://example.test/teamlist/#s=d.abc123')).toEqual({
      kind: 'snapshot',
      hash: '#s=d.abc123',
    });
    expect(parsePastedShareInput('#s=u.xyz789')).toEqual({
      kind: 'snapshot',
      hash: '#s=u.xyz789',
    });
    expect(parsePastedShareInput('s=d.bareToken')).toEqual({
      kind: 'snapshot',
      hash: '#s=d.bareToken',
    });
    expect(
      parsePastedShareInput('https://example.test/#room=AbCdEfGhIjKlMnOpQrStUv'),
    ).toEqual({
      kind: 'room',
      roomId: 'AbCdEfGhIjKlMnOpQrStUv',
    });
    expect(parsePastedShareInput('room=AbCdEfGhIjKlMnOpQrStUv')).toEqual({
      kind: 'room',
      roomId: 'AbCdEfGhIjKlMnOpQrStUv',
    });

    expect(parsePastedShareInput('')).toBeNull();
    expect(parsePastedShareInput('hola mundo')).toBeNull();
    expect(parsePastedShareInput('#s=x.badprefix')).toBeNull();
    expect(parsePastedShareInput('#room=short')).toBeNull();
    expect(parsePastedShareInput('#room=../evil/path/123456')).toBeNull();
  });
});

describe('State sanitizer & JSON import security', () => {
  it('enforces Y subset of X and backward compatibility with v2.0 payloads', () => {
    // v2.0 payload omitted totalAttendees and organizers
    const v2 = sanitizeListState({
      title: 'Cena antigua',
      participants: ['Ana', 'Luis'],
      items: [],
    });
    expect(v2.totalAttendees).toBe(2);
    expect(v2.organizers).toEqual([]);
    expect(v2.locationPlace).toBeNull();

    // Organizer missing from participants is auto-included inside participants
    const fixed = sanitizeListState({
      title: 'Cumpleaños',
      participants: ['Ana'],
      organizers: ['Marta', 'ana'],
      totalAttendees: 0,
      items: [],
    });
    expect(fixed.participants).toEqual(['Ana', 'Marta']);
    expect(fixed.organizers).toEqual(['Marta', 'Ana']);
    expect(fixed.totalAttendees).toBe(2);

    // Unknown payment rule mode or non-existent participant key is sanitized cleanly
    const ruleSanitized = sanitizeListState({
      title: 'Test rules',
      participants: ['Ana'],
      paymentRules: JSON.parse(
        '{"Ana":{"mode":"fixed","amount":-50,"reason":"  Invitada  "},"Ghost":{"mode":"exempt","reason":"Nadie"},"__proto__":{"mode":"exempt"}}',
      ),
      items: [],
    });
    expect(ruleSanitized.paymentRules).toEqual({
      Ana: { mode: 'fixed', amount: 0, reason: 'Invitada' },
    });
  });

  it('blocks prototype pollution keys cleanly', () => {
    const payload =
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"evil":1}},"title":"Equipo","currency":"GBP","items":[]}';
    const res = parseListJson(payload);
    expect(res.ok).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).evil).toBeUndefined();
    if (res.ok) {
      expect(res.state.currency).toBe('GBP');
      expect(res.state.title).toBe('Equipo');
    }
  });

  it('clamps bounds, invalid coordinates, strips control chars, and enforces caps', () => {
    const clean = sanitizeListState({
      title: 'Lista\u0000Test'.repeat(20),
      currency: 'XYZ',
      budget: Number.POSITIVE_INFINITY,
      date: 'not-a-date',
      totalAttendees: 9999,
      locationPlace: { label: 'Sitio', lat: 999, lon: -500 },
      participants: Array.from({ length: 80 }, (_, i) => `P${i}`),
      items: Array.from({ length: 300 }, (_, i) => ({
        id: `id-${i}`,
        group: 'G',
        name: `Item ${i}`,
        units: -5,
        unitPrice: 999_999_999,
        done: 'yes',
        assignedTo: 'P0',
        note: 'x'.repeat(300),
      })),
    });

    expect(clean.currency).toBe('EUR');
    expect(clean.date).toBe('');
    expect(clean.budget).toBe(0);
    expect(clean.totalAttendees).toBe(MAX_ATTENDEES);
    expect(clean.locationPlace?.lat).toBeUndefined();
    expect(clean.locationPlace?.lon).toBeUndefined();
    expect(clean.title.length).toBeLessThanOrEqual(80);
    expect(clean.title).not.toContain('\u0000');
    expect(clean.participants).toHaveLength(MAX_PARTICIPANTS);
    expect(clean.items).toHaveLength(MAX_ITEMS);
    expect(clean.items[0]!.units).toBe(0);
    expect(clean.items[0]!.unitPrice).toBe(1_000_000);
    expect(clean.items[0]!.done).toBe(false);
    expect(clean.items[0]!.note.length).toBeLessThanOrEqual(160);
  });

  it('rejects oversized JSON and round-trips valid exports', () => {
    const huge = JSON.stringify({ pad: 'a'.repeat(MAX_IMPORT_BYTES + 10) });
    expect(parseListJson(huge).ok).toBe(false);

    const state = cloneListState(LIST_TEMPLATES[1]!.state);
    const parsed = parseListJson(serializeListJson(state));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.state.title).toBe(state.title);
      expect(parsed.state.totalAttendees).toBe(state.totalAttendees);
      expect(parsed.state.organizers).toEqual(state.organizers);
    }
  });
});
