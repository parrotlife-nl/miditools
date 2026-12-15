import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';
import type { Connect, Plugin } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';
import { isolationHeaders } from './scripts/isolation.ts';

/** Topic worktrees live in .worktrees/ inside the repository: whole checkouts no tool may scan or watch. */
export const WORKTREES = '**/.worktrees/**';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

const dirs = (p: string) =>
  existsSync(here(p)) ? readdirSync(here(p), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];

/**
 * Pages live in their own folders (site/, apps/<tool>/) but are served at the URLs of Core spec §2. Source HTML
 * path → public path; the build moves the emitted HTML there and the dev server rewrites requests to the source.
 * Found by convention, so a new tool only adds apps/<tool>/index.html and never edits this file:
 * site/<page>.html → /<page>.html, apps/<tool>/index.html → /<tool>/, spike/[<variant>/]index.html as is.
 */
const PAGES: Record<string, string> = Object.fromEntries([
  ...readdirSync(here('./site')).filter((f) => f.endsWith('.html')).map((f) => [`site/${f}`, f]),
  ...dirs('./apps').filter((t) => existsSync(here(`./apps/${t}/index.html`))).map((t) => [`apps/${t}/index.html`, `${t}/index.html`]),
  ...['spike', ...dirs('./spike').map((v) => `spike/${v}`)].filter((d) => existsSync(here(`./${d}/index.html`))).map((d) => [`${d}/index.html`, `${d}/index.html`]),
]);
/** Entry (and chunk) name per page: the public folder, 'site' for the root. */
const entryName = (url: string) => url.replace(/\/?index\.html$|\.html$/, '').replace(/\//g, '-') || 'site';
const moved = Object.entries(PAGES).filter(([src, url]) => src !== url);

// Dev only: public path → source HTML, plus /score → /score/ like Cloudflare's trailing-slash handling.
const routes = new Map<string, string>();
for (const [src, url] of Object.entries(PAGES)) {
  routes.set('/' + url, '/' + src);
  if (url.endsWith('index.html')) routes.set('/' + url.slice(0, -'index.html'.length), '/' + src);
}

const rewrite: Connect.NextHandleFunction = (req, res, next) => {
  const [path, query] = (req.url ?? '/').split('?');
  const q = query ? '?' + query : '';
  if (!path.endsWith('/') && routes.has(path + '/')) {
    res.statusCode = 301;
    res.setHeader('Location', path + '/' + q);
    res.end();
    return;
  }
  const src = routes.get(path);
  if (src) req.url = src + q;
  next();
};

const pages: Plugin = {
  name: 'miditools-pages',
  configureServer(server) {
    server.middlewares.use(rewrite);
  },
  writeBundle(options) {
    const out = options.dir ?? here('./dist');
    for (const [src, url] of moved) {
      const from = `${out}/${src}`;
      if (!existsSync(from)) continue;
      mkdirSync(dirname(`${out}/${url}`), { recursive: true });
      renameSync(from, `${out}/${url}`);
    }
    // The source folders (site/, apps/) are now empty in dist; public URLs never start with them.
    for (const dir of new Set(moved.map(([src]) => src.split('/')[0]))) rmSync(`${out}/${dir}`, { recursive: true, force: true });
  },
};

// Production gets these headers from public/_headers; this mirrors them for dev and preview.
const isolate: Connect.NextHandleFunction = (req, res, next) => {
  for (const [name, value] of Object.entries(isolationHeaders(req.url ?? '/'))) res.setHeader(name, value);
  next();
};

const isolation: Plugin = {
  name: 'cross-origin-isolation',
  configureServer(server) {
    server.middlewares.use(isolate);
  },
  configurePreviewServer(server) {
    server.middlewares.use(isolate);
  },
};

// Resolved device profiles at /data/profiles/<version>/ (Core spec §5.3), resolved from profiles/ on every build and,
// in dev, on every request, so an edited .mtdevice shows up on reload and a broken one fails the build. The resolver is
// TypeScript in packages/core, so it is loaded through Vite rather than imported into this config.
type ProfilesScript = typeof import('./scripts/profiles');
const profiles: Plugin = {
  name: 'miditools-profiles',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      try {
        const { PROFILES_PATH, publishedFiles } = (await server.ssrLoadModule('/scripts/profiles.ts')) as ProfilesScript;
        const path = (req.url ?? '').split('?')[0];
        const body = path.startsWith(PROFILES_PATH) ? publishedFiles(here('./profiles')).get(path.slice(PROFILES_PATH.length)) : undefined;
        if (body === undefined) return next();
        res.setHeader('Content-Type', path.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'application/json');
        res.end(body);
      } catch (e) {
        next(e);
      }
    });
  },
  async generateBundle() {
    const { PROFILES_PATH, publishedFiles } = (await runnerImport<ProfilesScript>(here('./scripts/profiles.ts'), { configFile: false })).module;
    for (const [file, source] of publishedFiles(here('./profiles'))) {
      this.emitFile({ type: 'asset', fileName: PROFILES_PATH.slice(1) + file, source });
    }
  },
};

const alias = (name: string) => ({ find: new RegExp(`^@miditools/${name}$`), replacement: here(`./packages/${name}/src/index.ts`) });
/** A stylesheet a package exports on its own (tests/architecture.test.ts lists which), such as `@miditools/ui/base.css`. */
const styleAlias = (name: string) => ({ find: new RegExp(`^@miditools/${name}/([\\w-]+\\.css)$`), replacement: `${here(`./packages/${name}/src`)}/$1` });

export default defineConfig({
  // Absolute base: pages sit at different depths (/ and /score/) and share one assets folder.
  base: '/',
  appType: 'mpa',
  plugins: [pages, isolation, profiles],
  resolve: { alias: dirs('./packages').flatMap((p) => [alias(p), styleAlias(p)]) },
  server: { watch: { ignored: [WORKTREES] } },
  // Vite crawls every .html under the root for dependencies by default; the pages are the only entries.
  optimizeDeps: { entries: Object.keys(PAGES) },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      input: Object.fromEntries(Object.entries(PAGES).map(([src, url]) => [entryName(url), here(`./${src}`)])),
    },
  },
  test: {
    include: ['tests/**/*.test.ts', 'packages/*/tests/**/*.test.ts', 'apps/*/tests/**/*.test.ts'],
    exclude: [...configDefaults.exclude, WORKTREES],
    environment: 'node',
    testTimeout: 30000,
  },
});
