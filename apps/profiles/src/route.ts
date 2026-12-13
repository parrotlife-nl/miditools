/**
 * Routes in the URL hash: `#/device/<id>` for a device page, anything else is Browse. A hash keeps one static page
 * (no server rewrite on the host), keeps the loaded index and the browse filters when going to a device and back,
 * and a device link is still a plain link that can be shared or opened in a new tab.
 */
export type Route = { page: 'browse' } | { page: 'device'; id: string };

export function parseRoute(hash: string): Route {
  const m = /^#\/device\/([^/?#]+)\/?$/.exec(hash);
  if (!m) return { page: 'browse' };
  // A broken escape ("100%") is still an id to look up, so the page can say no device has it.
  try {
    return { page: 'device', id: decodeURIComponent(m[1]) };
  } catch {
    return { page: 'device', id: m[1] };
  }
}

export const deviceHref = (id: string): string => `#/device/${encodeURIComponent(id)}`;
export const BROWSE_HREF = '#/';
