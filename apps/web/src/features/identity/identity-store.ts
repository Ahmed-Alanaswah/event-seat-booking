import { parseUserId } from '@seat-booking/contracts';
import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'seat-booking:user-id';
const listeners = new Set<() => void>();

function read(): string | null {
  let stored: string | null;
  try {
    stored = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (stored === null) return null;
  try {
    return parseUserId(stored);
  } catch {
    return null;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab changed the name: this tab follows, so both always act as the same user.
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/**
 * The name this browser books as, kept in localStorage and sent as X-User-Id. `undefined` while
 * it cannot be known yet (server rendering and hydration), `null` when no name is saved.
 */
export const useUserId = (): string | null | undefined =>
  useSyncExternalStore(subscribe, read, () => undefined);

/** Saves a name that `parseUserId` has accepted. */
export function saveUserId(userId: string): void {
  window.localStorage.setItem(STORAGE_KEY, parseUserId(userId));
  for (const notify of listeners) notify();
}

export function clearUserId(): void {
  window.localStorage.removeItem(STORAGE_KEY);
  for (const notify of listeners) notify();
}
