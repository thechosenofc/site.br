import { createHash } from 'node:crypto';
import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Só em desenvolvimento: o plugin do React injeta scripts inline no HTML (preamble do Fast Refresh),
// que a CSP `script-src 'self'` do netlify.toml bloqueia. Em vez de afrouxar a CSP, cada script
// inline vira um módulo externo servido pelo próprio Vite. O build de produção não é afetado.
function externalizeInlineScriptsInDev(): Plugin {
  const scripts = new Map<string, string>();
  return {
    name: 'externalize-inline-scripts-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const code = req.url ? scripts.get(req.url.split('?')[0] ?? '') : undefined;
        if (code === undefined) return next();
        res.setHeader('Content-Type', 'text/javascript');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(code);
      });
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html.replace(/<script type="module">([\s\S]*?)<\/script>/g, (_m, code: string) => {
          const url = `/@dev-inline-${createHash('sha1').update(code).digest('hex').slice(0, 10)}.js`;
          scripts.set(url, code);
          return `<script type="module" src="${url}"></script>`;
        });
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), externalizeInlineScriptsInDev()],
  test: {
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30000,
    // Cada suíte de banco sobe um Postgres (WASM) no beforeAll; em paralelo isso passa de 10 s.
    hookTimeout: 90000,
  },
});
