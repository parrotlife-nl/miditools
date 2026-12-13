/**
 * Routes in the URL hash: `#/device/<id>` for a device page, anything else is Browse. A hash keeps one static page
 * (no server rewrite on the host), keeps the loaded index and the browse filters when going to a device and back,
 * and a device link is still a plain link that can be shared or opened in a new tab.
 */
export type Route = { page: 'browse' } | { page: 'device'; id: string };

export function parseRoute(hash: string): Route {
  const m = /^#\/device\/([^/?#]+)\/?$/.exec(hash);
  return m ? { page: 'device', id: decodeURIComponent(m[1]) } : { page: 'browse' };
}

export const deviceHref = (id: string): string => `#/device/${encodeURIComponent(id)}`;
export const BROWSE_HREF = '#/';
