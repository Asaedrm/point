// Print the exact stock codes for the prepared pickup orders, without passwords,
// raw requests, buyer information, invoice data or network dependencies.
import { barcode } from '../src/app/labels';
import { writeFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const folder = resolve(import.meta.dir, '../.tools/point-staging/candidate');
assert.equal(realpathSync(folder), folder);
const data = await Bun.file(join(folder, 'escenarios.json')).json();
assert.equal(data.environment, 'local-staging');
type Order = { name: string; order: { name: string; code: string; qty: number }[] };
const escape = (v: string) => v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const products = (shop: Order) =>
  shop.order
    .map((p) => {
      assert.match(p.code, /^\d{13}$/);
      const { modules, bars } = barcode(p.code);
      const shapes = bars
        .map(({ x, w }) => '<rect x="' + x + '" width="' + w + '" height="34"/>')
        .join('');
      return (
        '<article><h3>' +
        escape(p.name) +
        '</h3><svg role="img" aria-label="Código ' +
        p.code +
        '" viewBox="0 0 ' +
        modules +
        ' 34" xmlns="http://www.w3.org/2000/svg">' +
        shapes +
        '</svg><div>' +
        p.code +
        '</div><strong>Escanea ' +
        (p.qty === 1 ? 'una vez' : p.qty + ' veces') +
        '</strong></article>'
      );
    })
    .join('');
const sections = data.businesses
  .map(
    (shop: Order) =>
      '<section><h2>' +
      escape(shop.name) +
      '</h2><div class="pair">' +
      products(shop) +
      '</div></section>',
  )
  .join('');
const html = `<!doctype html><html lang="es-MX"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<title>Pedidos de prueba · Cobrario</title>
<style>
*{box-sizing:border-box}body{font:16px/1.45 system-ui,sans-serif;color:#182137;max-width:1024px;margin:auto;padding:20px}
p{max-width:72ch;color:#47536a}h1,h2,h3{margin:0;line-height:1.2}h2{font-size:21px;color:#2859eb}
h3{font-size:15px;min-height:2.5em}section{margin-top:32px;break-inside:avoid}
.pair{display:grid;grid-template-columns:1fr 1fr;border:1px dashed #8791a5;margin-top:12px}
article{text-align:center;padding:18px;font-variant-numeric:tabular-nums}article+article{border-left:1px dashed #8791a5}
svg{display:block;width:100%;max-width:420px;margin:8px auto 4px;fill:#000;background:white}
strong{display:block;margin-top:12px;font-size:16px}
@media screen and (max-width:645px){.pair{display:block}article+article{border-left:0;border-top:1px dashed #8791a5}}
@media print{body{padding:0;font-size:11pt}h1{font-size:20pt}article{padding:4mm}section{margin-top:7mm}}
</style>
<h1>Pedidos listos para recoger</h1>
<p>En la Caja del negocio, abre Pedidos y elige el pedido de prueba marcado como listo. Escanea los dos productos con las cantidades indicadas o escribe cada código y pulsa Intro. Al cobrar se descuenta el inventario.</p>
${sections}
<p>Prueba de control. Un código de la otra tienda debe rechazarse. El cobro solo se habilita después de verificar las tres unidades del pedido.</p>
</html>`;
writeFileSync(join(folder, 'pedidos.html'), html, { flag: 'wx', mode: 0o600 });
console.log('Hoja local de escaneo guardada en .tools/point-staging/candidate/pedidos.html');
