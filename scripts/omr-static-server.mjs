import { createServer } from 'http';
import { readFile, stat } from 'fs/promises';
import { join, extname, normalize } from 'path';

const ROOT = join(process.cwd(), 'dist');
const PUBLIC_ROOT = join(process.cwd(), 'public');
const PORT = 4173;

const MIME = { '.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.wasm':'application/wasm' };

const server = createServer(async (req, res) => {
  let p = normalize(decodeURIComponent(req.url || '/'));
  if (p === '/') p = '/omr-test.html';
  res.setHeader('Access-Control-Allow-Origin', '*');
  for (const fp of [join(ROOT, p), join(PUBLIC_ROOT, p)]) {
    try {
      const s = await stat(fp);
      if (!s.isFile()) continue;
      const data = await readFile(fp);
      res.writeHead(200, { 'Content-Type': MIME[extname(fp)] || 'application/octet-stream' });
      res.end(data); return;
    } catch {}
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found: ' + p);
});
server.listen(PORT, () => console.log(`OMR test server on http://localhost:${PORT}`));
