/**
 * The saved light/dark choice, kept in the browser under 'tally.theme'. Before the
 * app was renamed it was saved as 'bureau.theme'; that value is read once and moved.
 */
const KEY = 'tally.theme';
const LEGACY_KEY = 'bureau.theme';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function loadTheme(store: Store): string | null {
  const saved = store.getItem(KEY);
  if (saved !== null) return saved;
  const legacy = store.getItem(LEGACY_KEY);
  if (legacy !== null) {
    store.setItem(KEY, legacy);
    store.removeItem(LEGACY_KEY);
  }
  return legacy;
}

export function saveTheme(store: Store, theme: string | null) {
  if (theme) store.setItem(KEY, theme);
  else store.removeItem(KEY);
  store.removeItem(LEGACY_KEY);
}
