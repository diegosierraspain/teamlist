import type { SyncProvider } from '../types';

/**
 * Default serverless provider: shares compressed snapshots inside the URL fragment (#s=...).
 * Zero external requests, zero accounts, zero backend required.
 */
export function createNoneProvider(): SyncProvider {
  return {
    id: 'none',
    label: 'Sin servidor (enlace #s=...)',
    description:
      'Modo 100% efímero y gratuito. Cada enlace compartido lleva una copia comprimida de la lista sin pasar por ningún servidor.',
    supportsRealtime: false,
    isConfigured: () => true,
    configurationHint: () => 'Activo por defecto. No requiere configuración.',
    createRoom: async () => {
      throw new Error('El modo sin servidor no crea salas en directo.');
    },
    loadRoom: async () => null,
    saveRoom: async () => {},
    subscribe: () => () => {},
  };
}
