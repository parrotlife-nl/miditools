/**
 * Routes in the URL hash: `#/device/<id>` for a device page, `#/mine` for My devices, `#/mine/<key>` for a My device's
 * page and `#/mine/<key>/edit` for its editor; anything else is Browse. A hash keeps one static page (no server
 * rewrite on the host), keeps the loaded index and the browse filters when going to a device and back, and a device
 * link is still a plain link that can be shared or opened in a new tab. My devices live under their own path, so a
 * My device never collides with a built-in profile id.
 */
export type Route = { page: 'browse' } | { page: 'device'; id: string } | { page: 'mine' } | { page: 'mine-device'; key: string } | { page: 'mine-edit'; key: string };

const decode = (s: string) => {
  // A broken escape ("100%") is still an id to look up, so the page can say no device has it.
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function parseRoute(hash: string): Route {
  const d = /^#\/device\/([^/?#]+)\/?$/.exec(hash);
  if (d) return { page: 'device', id: decode(d[1]) };
  if (/^#\/mine\/?$/.test(hash)) return { page: 'mine' };
  const m = /^#\/mine\/([^/?#]+)(\/edit)?\/?$/.exec(hash);
  if (m) return m[2] ? { page: 'mine-edit', key: decode(m[1]) } : { page: 'mine-device', key: decode(m[1]) };
  return { page: 'browse' };
}

export const deviceHref = (id: string): string => `#/device/${encodeURIComponent(id)}`;
export const mineHref = (key: string): string => `#/mine/${encodeURIComponent(key)}`;
export const mineEditHref = (key: string): string => `#/mine/${encodeURIComponent(key)}/edit`;
export const BROWSE_HREF = '#/';
export const MINE_HREF = '#/mine';
