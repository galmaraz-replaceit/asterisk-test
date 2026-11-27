import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { AmiClient } from './ami.mjs';
import { Store } from './store.mjs';
import { Lab } from './lab.mjs';
import { validateCall } from './numbers.mjs';
import { followLog } from './log-tail.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const mode = process.argv.includes('--demo') ? 'demo' : process.env.LAB_MODE || 'demo';
if (!['demo', 'live'].includes(mode)) throw new Error('LAB_MODE debe ser demo o live.');
if (mode === 'live' && !/^[a-zA-Z0-9]{16,}$/.test(process.env.AMI_SECRET || '')) throw new Error('Configurá AMI_SECRET con al menos 16 caracteres alfanuméricos. Ejecutá npm run setup.');
const endpoints = [
  { id: 'uy-public', name: 'Gateway público', host: process.env.PUBLIC_SIP_HOST || '192.0.2.10', port: Number(process.env.PUBLIC_SIP_PORT || 5060) },
  { id: 'uy-private', name: 'Troncal privada', host: process.env.PRIVATE_SIP_HOST || '192.0.2.20', port: Number(process.env.PRIVATE_SIP_PORT || 5060) }
];
const store = new Store(process.env.DATA_DIR || path.join(root, 'data'));
const ami = mode === 'live' ? new AmiClient({ host: process.env.AMI_HOST || '127.0.0.1', port: Number(process.env.AMI_PORT || 5038), username: process.env.AMI_USER || 'lab', secret: process.env.AMI_SECRET }) : null;
const lab = new Lab({ store, ami, mode, endpoints });
const clients = new Set();
function broadcast(type, value) { for (const client of clients) { if (client.writableLength > 1024 * 1024) { client.destroy(); clients.delete(client); } else client.write(`event: ${type}\ndata: ${JSON.stringify(value)}\n\n`); } }
lab.on('change', () => broadcast('state', lab.state()));
lab.on('log', log => broadcast('log', log));
lab.log('info', 'system', mode === 'demo' ? 'Laboratorio en SIMULACIÓN. No se conecta al gateway ni realiza llamadas.' : 'Laboratorio en modo REAL. Esperando conexión AMI.');
ami?.connect();
const stopTail = mode === 'live' ? followLog(process.env.ASTERISK_LOG || '/var/log/asterisk/full', line => lab.log(/ERROR/i.test(line) ? 'error' : /WARNING/i.test(line) ? 'warning' : 'info', 'asterisk', line), message => lab.log('warning', 'system', message)) : () => {};

const staticFiles = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/numbers.mjs': ['../server/numbers.mjs', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'], '/favicon.svg': ['favicon.svg', 'image/svg+xml'] };
function json(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); }
async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('Se requiere Content-Type application/json.');
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > 8192) throw new Error('Solicitud demasiado grande.'); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new Error('JSON inválido.'); }
}
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', ...(process.env.APP_ALLOWED_HOSTS || '').split(',').filter(Boolean)]);
    if (!allowedHosts.has(url.hostname)) return json(res, 403, { error: 'Host no permitido. Usá localhost o APP_ALLOWED_HOSTS.' });
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return json(res, 403, { error: 'Origen no permitido.' });
    if (req.method === 'GET' && staticFiles[url.pathname]) {
      const [file, type] = staticFiles[url.pathname];
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' }); res.end(await readFile(path.join(root, 'public', file))); return;
    }
    if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, lab.state());
    if (req.method === 'GET' && url.pathname === '/api/logs') return json(res, 200, store.logs());
    if (req.method === 'GET' && url.pathname === '/api/export') {
      res.setHeader('Content-Disposition', 'attachment; filename="asterisk-uy-diagnostico.json"');
      return json(res, 200, { exportedAt: new Date().toISOString(), ...lab.state(), logs: store.logs() });
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      if (clients.size >= 20) return json(res, 429, { error: 'Demasiadas sesiones de eventos.' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`event: state\ndata: ${JSON.stringify(lab.state())}\n\n`); clients.add(res);
      const timer = setInterval(() => res.write(': heartbeat\n\n'), 15000);
      req.on('close', () => { clients.delete(res); clearInterval(timer); }); return;
    }
    if (req.method === 'POST') {
      const payload = await body(req);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Se requiere un objeto JSON.');
      if (url.pathname === '/api/preview') return json(res, 200, validateCall(payload, endpoints));
      if (url.pathname === '/api/calls') return json(res, 201, await lab.create(payload));
      if (url.pathname === '/api/hangup') { await lab.hangup(payload.id); return json(res, 200, { ok: true }); }
      if (url.pathname === '/api/qualify') return json(res, 200, await lab.qualify(payload.endpoint));
      if (url.pathname === '/api/diagnostics') return json(res, 200, await lab.diagnostics(payload.kind));
      if (url.pathname === '/api/trace') { await lab.setTrace(payload.enabled); return json(res, 200, { ok: true }); }
    }
    json(res, 404, { error: 'Recurso no encontrado.' });
  } catch (error) { if (!res.headersSent) json(res, 400, { error: error.message }); else res.end(); }
});
server.requestTimeout = 15000;
server.listen(Number(process.env.APP_PORT || 3000), process.env.APP_HOST || '127.0.0.1', () => console.log(`SIP Lab · ${mode.toUpperCase()} · http://localhost:${process.env.APP_PORT || 3000}`));
function shutdown() { lab.close(); stopTail(); ami?.close(); for (const client of clients) client.end(); server.close(() => { store.close(); process.exit(0); }); setTimeout(() => process.exit(0), 2000).unref(); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
