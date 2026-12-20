import { createFirebaseProvider } from './providers/firebase';
import { createNoneProvider } from './providers/none';
import { createSupabaseProvider } from './providers/supabase';
import type { SyncConfigEnv, SyncProvider, SyncProviderId } from './types';

export interface ResolvedSyncProvider {
  provider: SyncProvider;
  requestedId: SyncProviderId;
  fallbackReason: string | null;
}

export interface SyncRegistry {
  registerProvider: (provider: SyncProvider) => void;
  getProvider: (id: SyncProviderId) => SyncProvider | undefined;
  listProviders: () => SyncProvider[];
  resolveActiveProvider: () => ResolvedSyncProvider;
}

function readRuntimeEnv(override?: SyncConfigEnv): SyncConfigEnv {
  if (override) return override;
  try {
    const meta = import.meta as unknown as { env?: SyncConfigEnv };
    return meta.env ?? {};
  } catch {
    return {};
  }
}

/**
 * Clean, extensible provider registry allowing TeamList to switch between
 * serverless (#s=...), Firebase Realtime Database, Supabase Realtime,
 * or any custom SyncProvider implementation via VITE_SYNC_PROVIDER.
 */
export function createSyncRegistry(envOverride?: SyncConfigEnv): SyncRegistry {
  const env = readRuntimeEnv(envOverride);
  const providers = new Map<string, SyncProvider>();

  const registerProvider = (provider: SyncProvider): void => {
    providers.set(provider.id, provider);
  };

  registerProvider(createNoneProvider());
  registerProvider(createFirebaseProvider(env));
  registerProvider(createSupabaseProvider(env));

  const getProvider = (id: SyncProviderId): SyncProvider | undefined => providers.get(id);

  const listProviders = (): SyncProvider[] => Array.from(providers.values());

  const resolveActiveProvider = (): ResolvedSyncProvider => {
    const rawRequested = (env.VITE_SYNC_PROVIDER ?? 'none').trim().toLowerCase() as SyncProviderId;
    const requestedId: SyncProviderId = rawRequested || 'none';
    const noneProvider = providers.get('none')!;

    if (requestedId === 'none') {
      return { provider: noneProvider, requestedId, fallbackReason: null };
    }

    const candidate = providers.get(requestedId);
    if (!candidate) {
      return {
        provider: noneProvider,
        requestedId,
        fallbackReason: `Proveedor desconocido "${requestedId}". Se usa modo sin servidor.`,
      };
    }

    if (!candidate.isConfigured()) {
      return {
        provider: noneProvider,
        requestedId,
        fallbackReason: `Faltan credenciales para ${candidate.label}. Se mantiene modo sin servidor.`,
      };
    }

    return { provider: candidate, requestedId, fallbackReason: null };
  };

  return {
    registerProvider,
    getProvider,
    listProviders,
    resolveActiveProvider,
  };
}
