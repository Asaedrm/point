// The preview serves anonymous receipts. Legacy web posters can only redirect to Wallet.
import { networkInterfaces } from 'node:os';
const ip = Object.entries(networkInterfaces())
  .sort(([a], [b]) => Number(b === 'en0') - Number(a === 'en0'))
  .flatMap(([, rows]) => rows ?? [])
  .find(
    (row) =>
      row.family === 'IPv4' &&
      !row.internal &&
      /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(row.address),
  )?.address;
if (ip) {
  const bundle = await Bun.build({
    entrypoints: ['src/app/ticket-web.ts'],
    target: 'browser',
    minify: true,
  });
  if (!bundle.success) throw new Error('Error al generar el visor de tickets');
  const code = await bundle.outputs[0].text();
  const theme = await Bun.file('src/theme.css').text();
  const html =
    '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>' +
    theme +
    '</style><body><script type="module">import {displayReceipt} from "./ticket.js";displayReceipt();</script>';
  const server = Bun.serve({
    hostname: ip,
    port: 43143, // Stable across restarts so existing printed posters keep working.
    maxRequestBodySize: 1024,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.method === 'GET' && /^\/tienda\/[a-f0-9]{32}$/.test(path))
        return Response.redirect('http://' + ip + ':4203/#registro', 302);
      if (req.method === 'GET' && path === '/ticket.js')
        return new Response(code, { headers: { 'Content-Type': 'text/javascript' } });
      if (req.method === 'GET' && path === '/')
        return new Response(html, { headers: { 'Content-Type': 'text/html;charset=utf-8' } });
      return new Response('', { status: 404 });
    },
  });
  Bun.serve({
    hostname: '127.0.0.1',
    port: 4202,
    maxRequestBodySize: 512,
    async fetch(req) {
      const origin = req.headers.get('origin') ?? '';
      if (!['http://localhost:4200', 'http://127.0.0.1:4200'].includes(origin))
        return new Response('', { status: 403 });
      const headers = { 'Access-Control-Allow-Origin': origin, 'Cache-Control': 'no-store' };
      if (req.method !== 'GET') return new Response('', { status: 405, headers });
      return new Response(server.url.href, {
        headers: { 'Access-Control-Allow-Origin': origin, 'Cache-Control': 'no-store' },
      });
    },
  });
  console.log('Visor de tickets en ' + server.url.origin);
} else console.log('Sin Wi-Fi. El visor local de tickets necesita una dirección IPv4 privada.');
