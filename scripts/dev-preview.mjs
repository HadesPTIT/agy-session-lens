import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const controllerPath = resolve(root, 'dist/core-controller.mjs');

if (!existsSync(controllerPath)) {
  console.error('Missing dist/core-controller.mjs. Run `npm run build` first.');
  process.exit(1);
}

const { createLensController } = await import(controllerPath);

const portArg = process.argv.find((a) => a.startsWith('--port='));
const homeArg = process.argv.find((a) => a.startsWith('--gemini-home='));
const port = portArg ? Number(portArg.split('=')[1]) || 4173 : Number(process.env.PORT || 4173);
const geminiHome = homeArg ? homeArg.split('=')[1] : process.env.SESSION_LENS_GEMINI_HOME || '';
const storageDir = join(homedir(), '.session-lens-preview');
mkdirSync(storageDir, { recursive: true });

const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const controller = createLensController({
  geminiHome,
  storageDir,
  enableSqliteEnrichment: true,
  version: pkg.version,
});

const PREVIEW_HTML = `<!doctype html>
<html lang="vi" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Session Lens v${pkg.version} — Preview</title>
  <link rel="stylesheet" href="/styles.css?v=${pkg.version}">
  <style>
    body { max-width: 440px; margin: 0 auto; border-left: 1px solid var(--line); border-right: 1px solid var(--line); }
  </style>
</head>
<body data-host="preview" data-poll-ms="4000">
  <div id="app" class="shell">
    <header class="topbar">
      <div class="topbar-row">
        <div class="brand">
          <span class="brand-mark" id="brand-icon" aria-hidden="true"></span>
          <div class="brand-stack">
            <h1 class="brand-title">Session Lens</h1>
            <span class="brand-sub" id="brand-sub">Read-only · ~/.gemini</span>
          </div>
        </div>
        <div class="topbar-actions">
          <button type="button" id="btn-theme" class="icon-btn" aria-label="Theme"></button>
          <button type="button" id="btn-settings" class="icon-btn" hidden aria-label="VS Code Settings"></button>
          <button type="button" id="btn-refresh" class="icon-btn" aria-label="Refresh"></button>
        </div>
      </div>
      <div class="tabs-wrap">
        <nav class="tabs" role="tablist" aria-label="Views" style="--tab-idx:0">
          <span class="tab-capsule" id="tab-indicator" aria-hidden="true"></span>
          <button type="button" class="tab" role="tab" data-tab="usage" aria-selected="true">Tổng quan</button>
          <button type="button" class="tab" role="tab" data-tab="session" aria-selected="false">Phiên</button>
          <button type="button" class="tab" role="tab" data-tab="search" aria-selected="false">Tìm kiếm</button>
          <button type="button" class="tab" role="tab" data-tab="config" aria-selected="false">Xuất &amp; Giá</button>
        </nav>
      </div>
    </header>
    <main id="content" class="content" tabindex="-1"></main>
  </div>
  <div id="chart-tooltip" class="chart-tooltip" role="tooltip" hidden></div>
  <script src="/webview.js?v=${pkg.version}"></script>
</body>
</html>`;

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(PREVIEW_HTML);
    return;
  }
  if (req.method === 'GET' && url.pathname === '/styles.css') {
    res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(readFileSync(resolve(root, 'media/styles.css'), 'utf8'));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/webview.js') {
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(readFileSync(resolve(root, 'media/webview.js'), 'utf8'));
    return;
  }

  if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
    const method = url.pathname.slice(5);
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const payload = raw ? JSON.parse(raw) : {};
        const data = controller.handleRpc(method, payload);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(data));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    });
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(port, '127.0.0.1', () => {
  const opts = controller.getOptions();
  console.log(`Session Lens preview running at http://127.0.0.1:${port}`);
  console.log(`Reading ~/.gemini from: ${opts.geminiHome}`);
});

