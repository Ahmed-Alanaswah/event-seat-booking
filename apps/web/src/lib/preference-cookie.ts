const ONE_YEAR_IN_SECONDS = 31_536_000;

/** Remembers a display preference where the server can read it on the next render. */
export function savePreference(name: string, value: string): void {
  document.cookie = `${name}=${value}; path=/; max-age=${ONE_YEAR_IN_SECONDS}; samesite=lax`;
}
