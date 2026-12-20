import type { LocationPlace } from '../types';

const PHOTON_API = 'https://photon.komoot.io/api/';
const ALLOWED_MAP_HOSTS = [
  'google.com',
  'www.google.com',
  'maps.google.com',
  'maps.app.goo.gl',
  'goo.gl',
  'maps.apple.com',
  'openstreetmap.org',
  'www.openstreetmap.org',
];

function isFiniteCoord(lat: unknown, lon: unknown): lat is number {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

function isAllowedMapUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_MAP_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

/**
 * Builds a safe https:// Google Maps link from either a valid pasted map URL,
 * OpenStreetMap/Photon coordinates, or free-text place name.
 * Rejects unsafe schemes (e.g. javascript:, data:, http:).
 */
export function buildMapsUrl(location: string, place?: LocationPlace | null): string | null {
  const trimmed = location.trim();
  if (trimmed && isAllowedMapUrl(trimmed)) {
    return trimmed;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !trimmed.startsWith('https://')) {
    return null;
  }
  if (trimmed && trimmed.startsWith('https://') && !isAllowedMapUrl(trimmed)) {
    return null;
  }

  if (place && isFiniteCoord(place.lat, place.lon) && typeof place.lon === 'number') {
    return `https://www.google.com/maps/search/?api=1&query=${place.lat},${place.lon}`;
  }

  if (!trimmed) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(trimmed)}`;
}

interface PhotonFeature {
  geometry?: { coordinates?: [unknown, unknown] };
  properties?: {
    name?: unknown;
    street?: unknown;
    housenumber?: unknown;
    city?: unknown;
    town?: unknown;
    village?: unknown;
    state?: unknown;
    country?: unknown;
  };
}

/**
 * Free OpenStreetMap geocoding and POI autocomplete via Photon (no API key required).
 * Intentionally omits `lang=es` because Photon rejects unsupported language codes with HTTP 400.
 */
export async function searchPlacesPhoton(
  query: string,
  signal?: AbortSignal,
): Promise<LocationPlace[]> {
  const trimmed = query.trim();
  if (trimmed.length < 3) return [];

  const url = `${PHOTON_API}?q=${encodeURIComponent(trimmed)}&limit=5`;
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { features?: PhotonFeature[] };
    if (!Array.isArray(data.features)) return [];

    const results: LocationPlace[] = [];
    for (const feat of data.features) {
      const props = feat.properties ?? {};
      const name = typeof props.name === 'string' ? props.name.trim() : '';
      const streetParts = [
        typeof props.street === 'string' ? props.street.trim() : '',
        typeof props.housenumber === 'string' ? props.housenumber.trim() : '',
      ].filter(Boolean);
      const street = streetParts.join(' ');
      const locality = [props.city, props.town, props.village, props.state]
        .find((v): v is string => typeof v === 'string' && v.trim().length > 0)
        ?.trim();
      const country = typeof props.country === 'string' ? props.country.trim() : '';

      const label = (name || street || locality || '').slice(0, 80);
      if (!label) continue;

      const addressParts = [
        name && street ? street : '',
        locality && locality !== label ? locality : '',
        country,
      ].filter(Boolean);
      const address = addressParts.join(', ').slice(0, 140);

      const coords = feat.geometry?.coordinates;
      const place: LocationPlace = { label };
      if (address) place.address = address;
      if (Array.isArray(coords) && coords.length >= 2 && isFiniteCoord(coords[1], coords[0])) {
        place.lat = Math.round((coords[1] as number) * 1e6) / 1e6;
        place.lon = Math.round((coords[0] as number) * 1e6) / 1e6;
      }
      results.push(place);
    }
    return results;
  } catch {
    return [];
  }
}
