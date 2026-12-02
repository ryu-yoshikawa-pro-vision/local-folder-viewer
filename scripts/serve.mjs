import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const testMode = process.argv.includes('--test');
const port = Number(process.env.PORT || 4173);
const routes = new Map([
  ['/', 'dist/index.html'],
  ['/index.html', 'dist/index.html'],
  ['/local-folder-viewer.html', 'dist/local-folder-viewer.html'],
  ['/THIRD_PARTY_NOTICES.txt', 'dist/THIRD_PARTY_NOTICES.txt'],
  ['/LICENSE.txt', 'dist/LICENSE.txt'],
  ['/local-folder-viewer/', 'dist/index.html'],
  ['/local-folder-viewer/index.html', 'dist/index.html'],
  ['/local-folder-viewer/local-folder-viewer.html', 'dist/local-folder-viewer.html'],
  ['/local-folder-viewer/THIRD_PARTY_NOTICES.txt', 'dist/THIRD_PARTY_NOTICES.txt'],
  ['/local-folder-viewer/LICENSE.txt', 'dist/LICENSE.txt'],
]);
if (testMode) routes.set('/__test/', 'test-build/index.html');
createServer(async (req, res) => {
  const path = routes.get(new URL(req.url || '/', 'http://localhost').pathname);
  if (!path || !['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(404);
    res.end();
    return;
  }
  try {
    const body = await readFile(resolve(root, path));
    res.writeHead(200, {
      'Content-Type': path.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (_) {
    res.writeHead(404);
    res.end('Build the application first.');
  }
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/local-folder-viewer/`));
