import { describe, expect, it } from 'vitest';
import { buildMapsUrl } from '../src/engine/location';
import {
  createSyncRegistry,
  extractRoomIdFromHash,
  generateRoomId,
  isValidRoomId,
  normalizeFirebaseDbUrl,
  normalizeSupabaseUrl,
} from '../src/sync';

describe('Location & safe Google Maps links', () => {
  it('builds safe map URLs from coordinates, free text, and valid map links', () => {
    expect(
      buildMapsUrl('Parque', { label: 'Parque', lat: 40.4168, lon: -3.7038 }),
    ).toBe('https://www.google.com/maps/search/?api=1&query=40.4168,-3.7038');

    expect(buildMapsUrl('Restaurante La Plaza', null)).toBe(
      'https://www.google.com/maps/search/?api=1&query=Restaurante%20La%20Plaza',
    );

    expect(buildMapsUrl('https://maps.app.goo.gl/abc123', null)).toBe(
      'https://maps.app.goo.gl/abc123',
    );
  });

  it('rejects javascript:, data:, http:, and untrusted URLs', () => {
    expect(buildMapsUrl('javascript:alert(1)', null)).toBeNull();
    expect(buildMapsUrl('data:text/html,evil', null)).toBeNull();
    expect(buildMapsUrl('http://maps.google.com/?q=x', null)).toBeNull();
    expect(buildMapsUrl('https://evil.example/steal', null)).toBeNull();
    expect(buildMapsUrl('   ', null)).toBeNull();
  });
});

describe('Pluggable SyncProvider registry & URL hardening', () => {
  it('defaults to serverless mode when unconfigured', () => {
    const reg = createSyncRegistry({});
    const resolved = reg.resolveActiveProvider();
    expect(resolved.provider.id).toBe('none');
    expect(resolved.provider.supportsRealtime).toBe(false);
    expect(resolved.fallbackReason).toBeNull();
    expect(reg.listProviders().map((p) => p.id)).toEqual(['none', 'firebase', 'supabase']);
  });

  it('gracefully falls back to none when firebase/supabase env vars are missing', () => {
    const fb = createSyncRegistry({ VITE_SYNC_PROVIDER: 'firebase' }).resolveActiveProvider();
    expect(fb.provider.id).toBe('none');
    expect(fb.requestedId).toBe('firebase');
    expect(fb.fallbackReason).toBeTruthy();

    const sb = createSyncRegistry({
      VITE_SYNC_PROVIDER: 'supabase',
      VITE_SUPABASE_URL: 'https://demo.supabase.co',
    }).resolveActiveProvider();
    expect(sb.provider.id).toBe('none');
    expect(sb.fallbackReason).toBeTruthy();
  });

  it('activates firebase and supabase only with valid HTTPS provider hosts', () => {
    expect(normalizeFirebaseDbUrl('https://evil.example/db')).toBeNull();
    expect(normalizeFirebaseDbUrl('http://demo-default-rtdb.firebasedatabase.app')).toBeNull();
    expect(
      normalizeFirebaseDbUrl('https://demo-default-rtdb.europe-west1.firebasedatabase.app/'),
    ).toBe('https://demo-default-rtdb.europe-west1.firebasedatabase.app');

    expect(normalizeSupabaseUrl('https://evil.example')).toBeNull();
    expect(normalizeSupabaseUrl('https://demo123.supabase.co/')).toBe(
      'https://demo123.supabase.co',
    );

    const fb = createSyncRegistry({
      VITE_SYNC_PROVIDER: 'firebase',
      VITE_FIREBASE_DATABASE_URL:
        'https://demo-default-rtdb.europe-west1.firebasedatabase.app',
    }).resolveActiveProvider();
    expect(fb.provider.id).toBe('firebase');
    expect(fb.provider.supportsRealtime).toBe(true);
    expect(fb.fallbackReason).toBeNull();

    const sb = createSyncRegistry({
      VITE_SYNC_PROVIDER: 'supabase',
      VITE_SUPABASE_URL: 'https://demo123.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.placeholder',
    }).resolveActiveProvider();
    expect(sb.provider.id).toBe('supabase');
    expect(sb.provider.supportsRealtime).toBe(true);
    expect(sb.fallbackReason).toBeNull();
  });

  it('generates and validates 128-bit room IDs cleanly', () => {
    const id = generateRoomId();
    expect(isValidRoomId(id)).toBe(true);
    expect(extractRoomIdFromHash(`#room=${id}`)).toBe(id);
    expect(extractRoomIdFromHash('#room=short')).toBeNull();
    expect(extractRoomIdFromHash('#room=../evil/path/123456')).toBeNull();
  });
});
