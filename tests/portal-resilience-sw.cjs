// Exercise the shared production worker in Chrome using an isolated loopback server.
// No account, external requests or existing browser profile are used.
const { chromium } = require('playwright-core');
const { createServer } = require('node:http');
const { readFileSync } = require('node:fs');
const { once } = require('node:events');
const assert = require('node:assert/strict');

(async () => {
  const template = readFileSync('wallet/sw.js', 'utf8');
  let version = 1;
  let chunkRequests = 0;
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/app/sw.js') {
      res.setHeader('Content-Type', 'text/javascript');
      const assets = ['/index.html', '/chunk-' + version + '.js'];
      const worker = template
        .replace('__VERSION__', String(version))
        .replace('__ASSETS__', JSON.stringify(assets));
      // An unavailable cache must not break ordinary online requests.
      const fault =
        version === 4
          ? 'Cache.prototype.match = async () => { throw Error("cache unavailable") };\n'
          : '';
      return res.end(fault + worker);
    }
    if (req.url === '/chunk-' + version + '.js' && version !== 2) {
      chunkRequests++;
      return res.end('chunk-' + version);
    }
    if (req.url === '/app/' || req.url === '/index.html' || req.url === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end('<!DOCTYPE html><title>Versión ' + version + '</title>');
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    browser = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: [
        '--disable-background-networking',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      ],
    });
    const context = await browser.newContext();
    context.setDefaultTimeout(9000);
    const observer = await context.newPage();
    await observer.goto(origin);
    const client = await context.newPage();
    await client.goto(origin + '/app/');
    await client.evaluate(async () => {
      await navigator.serviceWorker.register('/app/sw.js');
      await navigator.serviceWorker.ready;
    });
    await client.waitForFunction(() => !!navigator.serviceWorker.controller);

    const waitUntil = async (predicate) => {
      const deadline = Date.now() + 10000;
      while (!(await predicate())) {
        assert(Date.now() < deadline, 'La actualización del service worker no terminó');
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    };
    const install = async (expected) => {
      await observer.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration('/app/');
        await registration.update();
      });
      await waitUntil(() =>
        observer.evaluate(async (state) => {
          const reg = await navigator.serviceWorker.getRegistration('/app/');
          if (reg.installing) return false;
          if (state === 'waiting') return reg.waiting?.state === 'installed';
          return !reg.waiting && reg.active?.state === 'activated';
        }, expected),
      );
    };
    const cached = (page, path) => page.evaluate(async (p) => (await fetch(p)).text(), path);
    const names = () => observer.evaluate(() => caches.keys());

    version = 2; // The new chunk returns 404, rejecting installation.
    await install('active');
    assert.equal(await cached(client, '/chunk-1.js'), 'chunk-1');
    assert((await names()).includes('point-wallet-1'));

    version = 3;
    await install('waiting');
    assert.equal(await cached(client, '/chunk-1.js'), 'chunk-1');
    await context.setOffline(true);
    await client.reload();
    assert.equal(await client.title(), 'Versión 1');
    await context.setOffline(false);
    await client.close();
    await waitUntil(async () => (await names()).length === 1);
    assert.deepEqual(await names(), ['point-wallet-3']);

    version = 4;
    await install('active');
    const before = chunkRequests;
    const reopened = await context.newPage();
    await reopened.goto(origin + '/app/');
    assert(await reopened.evaluate(() => !!navigator.serviceWorker.controller));
    assert.equal(await reopened.title(), 'Versión 4');
    assert.equal(await cached(reopened, '/chunk-4.js'), 'chunk-4');
    assert.equal(chunkRequests, before + 1);
    assert.equal(await reopened.evaluate(async () => (await fetch('/api/private')).status), 404);
    console.log(
      'OK · Precarga fallida, pestaña abierta sin red, actualización segura y caché bloqueada',
    );
  } finally {
    await browser?.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
