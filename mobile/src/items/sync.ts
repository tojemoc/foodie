import { fetchItems, pushItems } from '../api/client';
import { mergeItems } from './merge';
import {
  getItems,
  getStorageGeneration,
  getStorageEditRevision,
  getTombstones,
  setItems,
  setTombstones,
} from './store';
import type { SyncStatus } from './types';

type StatusListener = (status: SyncStatus, message?: string) => void;
const statusListeners = new Set<StatusListener>();

let _status: SyncStatus = 'idle';
let _message = 'Local';

export function getSyncStatus(): { status: SyncStatus; message: string } {
  return { status: _status, message: _message };
}

export function onSyncStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

function refreshNativeExpiryDigest(): void {
  if (typeof navigator === 'undefined' || navigator.product !== 'ReactNative') return;
  void import('../notifications/expiryAlerts')
    .then(({ refreshDailyExpiryDigest }) => refreshDailyExpiryDigest())
    .catch(() => {});
}

function setStatus(status: SyncStatus, message?: string): void {
  _status = status;
  if (message !== undefined) _message = message;
  for (const l of statusListeners) l(status, message);
}

export async function syncOnOpen(): Promise<boolean> {
  const gen = getStorageGeneration();
  setStatus('syncing', 'Syncing…');
  try {
    const { items: remoteItems, tombstones: remoteTombstones, error } = await fetchItems();
    if (error) throw new Error(error);
    if (gen !== getStorageGeneration()) return false;

    const { items, tombstones } = mergeItems(
      getItems(),
      remoteItems ?? [],
      getTombstones(),
      remoteTombstones ?? [],
    );

    if (gen !== getStorageGeneration()) return false;

    setItems(items);
    setTombstones(tombstones);

    const itemsChanged = JSON.stringify(items) !== JSON.stringify(remoteItems ?? []);
    const tombstonesChanged =
      JSON.stringify(tombstones) !== JSON.stringify(remoteTombstones ?? []);

    if (itemsChanged || tombstonesChanged) {
      return pushToRemote(gen);
    }
    if (gen === getStorageGeneration()) {
      setStatus('synced', 'Synced');
      refreshNativeExpiryDigest();
      return true;
    }
  } catch {
    if (gen === getStorageGeneration()) {
      setStatus('offline', 'Offline — local inventory');
    }
  }
  return false;
}

export async function pushToRemote(expectedGen?: number): Promise<boolean> {
  const gen = expectedGen ?? getStorageGeneration();
  if (gen !== getStorageGeneration()) return false;

  setStatus('syncing', 'Saving…');
  try {
    const items = getItems();
    const tombstones = getTombstones();
    const editRevision = getStorageEditRevision();
    if (gen !== getStorageGeneration()) return false;

    const { error } = await pushItems(items, tombstones);
    if (error) throw new Error(error);
    if (gen !== getStorageGeneration()) return false;
    // A successful upload covered only the snapshot above. Edits made while it
    // was in flight still need another sync, so destructive callers must not
    // treat this as a clean preflight.
    if (editRevision !== getStorageEditRevision()) {
      setStatus('error', 'Newer local changes need another sync');
      return false;
    }
    setStatus('synced', 'Synced');
    refreshNativeExpiryDigest();
    return true;
  } catch {
    if (gen === getStorageGeneration()) {
      setStatus('error', 'Sync failed — changes kept locally');
    }
  }
  return false;
}
