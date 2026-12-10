// Minimal dev server: serves the stand UI and transpiles .ts on the fly.
// Usage: node scripts/serve.mjs [--port 5173]
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';

const ROOT = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const PORT = portArg >= 0 ? Number(args[portArg + 1]) : 5173;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function transpile(source) {
  const stripped = stripTypeScriptTypes(source, { mode: 'strip' });
  // Browsers resolve relative specifiers verbatim; point them at .js URLs
  // which this server resolves back to the same .ts source.
  return stripped.replace(
    /(from\s*["'])([^"']*?)\.ts(["'])/g,
    (_, pre, spec, post) => `${pre}${spec}.js${post}`,
  );
}

async function tryFile(path) {
  try {
    const s = await stat(path);
    return s.isFile() ? path : null;
  } catch {
    return null;
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') {
      // Redirect so relative module URLs resolve against /ui/.
      res.writeHead(302, { location: '/ui/' }).end();
      return;
    }
    if (pathname === '/ui/') pathname = '/ui/index.html';

    const safe = normalize(pathname).replace(/^([/\\])+/, '');
    const abs = join(ROOT, safe);
    if (!abs.startsWith(ROOT + sep) && abs !== ROOT) {
      res.writeHead(403).end('forbidden');
      return;
    }

    let filePath = await tryFile(abs);
    // .js URL → backing .ts source (dev-mode module resolution).
    if (!filePath && extname(abs) === '.js') {
      const tsCandidate = abs.slice(0, -3) + '.ts';
      filePath = await tryFile(tsCandidate);
      if (filePath) {
        const src = await readFile(filePath, 'utf8');
        res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-store' });
        res.end(transpile(src));
        return;
      }
    }
    if (!filePath) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }

    const ext = extname(filePath);
    if (ext === '.ts') {
      const src = await readFile(filePath, 'utf8');
      res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-store' });
      res.end(transpile(src));
      return;
    }
    const body = await readFile(filePath);
    res.writeHead(200, {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(body);
  } catch (err) {
    res.writeHead(500, { 'content-type': 'text/plain' }).end(String(err));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`stand ready at http://127.0.0.1:${PORT}/`);
});
