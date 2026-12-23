import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { mkdtemp, readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(root, '../../..');
const browser = JSON.stringify(path.join(root, 'browser.ts'));
const mocks = {
  'hooks/useCurrentSeason': `export { useCurrentSeasonQuery } from ${browser};`,
  'next/router': `export { useRouter } from ${browser};`,
  'next/head': `export { Head as default } from ${browser};`,
};
const HANDLERS = ['matrix', 'comparison', 'snapshot', 'metadata', 'trending'];

// Nothing here may leave this machine: refuse it, and let the spec see that it was tried.
const refused = [];
const refuse = (what) => { refused.push(String(what)); throw new Error('Outgoing request refused by the fixture: ' + what); };
globalThis.fetch = (input) => refuse(input?.url ?? input);
for (const module of [http, https]) module.request = module.get = (input) => refuse(input?.href ?? input?.host ?? input);

const cache = await mkdtemp(path.join(tmpdir(), 'fhfh-rankings-edition-fixture-'));
const server = await createServer({
  configFile: false, root, envDir: cache, cacheDir: cache, publicDir: path.join(web, 'public'),
  plugins: [{
    name: 'isolated-rankings-edition-fixtures', enforce: 'pre',
    resolveId(source, _importer, options) {
      source = source.startsWith(web + '/') ? source.slice(web.length + 1).replace(/\.tsx?$/, '') : source;
      if (options?.ssr && source === 'lib/supabase/server') return path.join(root, 'db.ts');
      // The readers share a few calculation files kept in this folder; those open no connection.
      if (options?.ssr && /^lib\/supabase\/Upserts\/rolling\w+$/.test(source)) return;
      if ((source.includes('supabase') && !source.endsWith('/fakeSupabase')) || source === 'lib/NHL/client')
        throw new Error('Production reader attempted in isolated fixture: ' + source);
      if (!options?.ssr && mocks[source]) return '\0fixture:' + source;
    },
    async load(id) {
      if (id.startsWith('\0fixture:')) return mocks[id.slice('\0fixture:'.length)];
      if (id === path.join(web, 'styles/globals.css'))
        return (await readFile(id, 'utf8')).replace(/^@import url\("https:.*$/gm, '');
    },
    configureServer(server) {
      const send = (res, status, body) => {
        res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body));
      };
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        try {
          if (url.pathname === '/__fixture') {
            if (req.method === 'POST') {
              let body = ''; for await (const chunk of req) body += chunk;
              const { control } = await server.ssrLoadModule('/control.ts');
              const args = JSON.parse(body); control(args); if (args.action === 'reset') refused.length = 0;
            }
            return send(res, 200, { refused });
          }
          if (!url.pathname.startsWith('/api/')) return next();
          const name = url.pathname.match(/^\/api\/v1\/contextual-rankings\/([a-z]+)$/)?.[1];
          if (!HANDLERS.includes(name)) { refused.push(url.pathname); return send(res, 404, { error: 'Not in this fixture' }); }
          const { default: handler } = await server.ssrLoadModule(path.join(web, `pages/api/v1/contextual-rankings/${name}.ts`));
          let status = 200;
          const response = {
            setHeader: (key, value) => { res.setHeader(key, value); return response; },
            status: (code) => { status = code; return response; },
            json: (body) => send(res, status, body),
          };
          await handler({ method: req.method, query: Object.fromEntries(url.searchParams) }, response);
        } catch (error) { console.error(error); send(res, 500, { error: String(error) }); }
      });
    },
  }, react()],
  resolve: { alias: Object.fromEntries(['components', 'hooks', 'lib', 'styles', 'utils'].map((key) => [key, path.join(web, key)])) },
  css: { postcss: {}, preprocessorOptions: { scss: { loadPaths: [web], quietDeps: true, silenceDeprecations: ['legacy-js-api', 'import', 'global-builtin', 'color-functions'] } } },
  server: { host: '127.0.0.1', port: Number(process.env.RANKINGS_EDITION_FIXTURE_PORT ?? 3118), strictPort: true, hmr: false,
    warmup: { clientFiles: ['./App.tsx'], ssrFiles: ['./control.ts'] }, fs: { allow: [web, path.dirname(web), cache] } },
});
await server.listen();
server.printUrls();
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await server.close(); process.exit(0); });
