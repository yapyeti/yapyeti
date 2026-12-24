import { PRODUCT } from '@config/product.config';
import { Response, Router } from 'express';
import path from 'path';

import { buildDocument, Document } from './document';
import { listRoutes } from './route-list';

const viewer = path.join(process.cwd(), 'node_modules', 'swagger-ui-dist');
/** The rest of the package is source maps and pages that name other sites. */
const VIEWER_FILES = ['swagger-ui.css', 'swagger-ui-bundle.js'];

/** Whatever the texts carry, the page only runs its own code and only talks to this server. */
const CONTENT_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  // The viewer writes styles into its own elements.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const escaped = (text: string) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

const page = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escaped(PRODUCT.NAME)} · API reference</title>
    <link rel="icon" href="data:,">
    <link rel="stylesheet" href="docs/swagger-ui.css">
    <link rel="stylesheet" href="docs/page.css">
  </head>
  <body>
    <div id="docs"><p class="loading">Loading the API reference…</p></div>
    <noscript>This page needs JavaScript. The same content is in <a href="openapi.json">openapi.json</a>.</noscript>
    <script src="docs/swagger-ui-bundle.js"></script>
    <script src="docs/page.js"></script>
  </body>
</html>
`;

const script = `const dark = window.matchMedia('(prefers-color-scheme: dark)');
const paint = () => document.documentElement.classList.toggle('dark-mode', dark.matches);
dark.addEventListener('change', paint);
paint();

SwaggerUIBundle({
  url: 'openapi.json',
  dom_id: '#docs',
  deepLinking: true,
  docExpansion: 'none',
  defaultModelsExpandDepth: -1,
  displayRequestDuration: true,
  filter: true,
  persistAuthorization: false,
  // Without this, the viewer sends the address of the document to a site of its authors.
  validatorUrl: null,
});
`;

const style = `body { margin: 0; }
.loading { font: 16px system-ui, sans-serif; margin: 2rem; }
`;

function send(res: Response, type: string, body: string) {
  res.set({
    'Content-Security-Policy': CONTENT_POLICY,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.type(type).send(body);
}

/** `/docs`, the page for people, and `/openapi.json`, the same for programs. */
export function docsRouter(api: Router): Router {
  const router = Router();
  let document: Document | undefined;

  router.get('/openapi.json', (_req, res) => {
    // On the first request: by then every route is in place.
    document ??= buildDocument(listRoutes(api), PRODUCT.NAME);
    res.json(document);
  });
  router.get('/docs', (req, res) => {
    // The addresses of the page are relative, so that it also works behind a proxy that adds a prefix.
    if (req.path.endsWith('/')) return res.redirect('../docs');
    send(res, 'html', page);
  });
  router.get('/docs/page.js', (_req, res) => send(res, 'js', script));
  router.get('/docs/page.css', (_req, res) => send(res, 'css', style));
  for (const file of VIEWER_FILES) {
    router.get(`/docs/${file}`, (_req, res) => res.sendFile(file, { root: viewer, maxAge: '1h' }));
  }

  return router;
}
