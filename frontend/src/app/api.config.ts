/** Where the Playtest backend lives. */
export const DEFAULT_API_BASE = 'http://127.0.0.1:3000/api';

/**
 * Pick the API base URL. A `<meta name="playtest-api" content="...">` tag in
 * index.html overrides the default (useful when the backend runs on another
 * port). Trailing slashes are stripped so callers can append `/runs`.
 */
export function resolveApiBase(override?: string | null): string {
  const v = (override ?? '').trim();
  return (v || DEFAULT_API_BASE).replace(/\/+$/, '');
}

export const API = resolveApiBase(
  typeof document !== 'undefined'
    ? document.querySelector('meta[name="playtest-api"]')?.getAttribute('content')
    : null,
);
