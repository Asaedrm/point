// Offline gallery with sample codes only. No SMTP configuration or customer data.
import { verificationMail, passwordChangedMail } from './identity-mail';

const previews: Record<string, { html: string; subject: string; text: string }> = {};
let logo = '';
for (const app of ['pos', 'wallet'] as const) {
  for (const purpose of ['signup', 'link', 'reset', 'change'] as const) {
    const mail =
      purpose === 'change' ? passwordChangedMail(app) : verificationMail(app, purpose, '042751');
    const { cid, content } = mail.attachments[0];
    logo = 'data:image/png;base64,' + content.toString('base64');
    previews[app + '-' + purpose] = {
      html: mail.html.replace('cid:' + cid, logo),
      subject: mail.subject,
      text: mail.text,
    };
  }
}
const gallery = `<!DOCTYPE html>
<html lang="es-MX">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Correos de seguridad de Cobrario</title>
<style>
  *{box-sizing:border-box}body{font:16px/1.5 'DM Sans',system-ui,sans-serif;color:#182137;background:white;margin:0}
  main{max-width:1020px;margin:0 auto;padding:32px 24px}
  header{display:flex;align-items:center;gap:8px;border-bottom:1px solid #e2e7ef;padding-bottom:20px;margin-bottom:30px}
  h1{margin:0;font-size:23px;letter-spacing:-.8px}h2{font-size:18px;line-height:1.4;margin:0 0 16px;font-weight:600;letter-spacing:-.4px}
  section{display:grid;grid-template-columns:236px 1fr;gap:52px}article{min-width:0}
  form{display:grid;gap:18px;align-content:start}label{font-size:14px;font-weight:600}p{font-size:14px;color:#47536a;margin:0}
  select{font-family:inherit;font-size:16px;display:block;width:100%;height:44px;background:white;color:#182137;border:1px solid #bdcadf;border-radius:9px;padding:0 8px;margin-top:6px}
  select:focus-visible{outline:3px solid #2053e6;outline-offset:2px}
  iframe{display:block;width:100%;margin:0 auto;height:640px;border:none;border-radius:14px}
  pre{white-space:pre-wrap;font:inherit;color:#182137;background:#f6f8fc;border-radius:14px;padding:24px}
  [hidden]{display:none}
  @media(max-width:840px){main{padding:20px 12px}section{grid-template-columns:100%;gap:22px}form{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}p{grid-column:1/-1}h1{font-size:20px}header{margin-bottom:18px;padding-bottom:16px}}
</style>
</head>
<body>
<main>
<header><img src="${logo}" width="36" height="36" alt=""><h1>Correos de seguridad de Cobrario</h1></header>
<section>
<form>
<label>Producto<select name="app"><option value="pos">Caja</option><option value="wallet">Wallet</option></select></label>
<label>Mensaje<select name="purpose"><option value="reset">Recuperación</option><option value="change">Aviso de cambio</option><option value="signup">Registro</option><option value="link">Verificación</option></select></label>
<label>Pantalla<select name="width"><option value="100%">Escritorio</option><option value="375px">Celular</option></select></label>
<label>Formato<select name="mode"><option value="light">Claro</option><option value="dark">Oscuro</option><option value="text">Texto sin formato</option></select></label>
<p>Vista previa local con un código de ejemplo. No se envían correos.</p>
</form>
<article>
<h2 aria-live="polite"></h2>
<iframe title="Vista previa del correo" sandbox="allow-same-origin"></iframe>
<pre hidden></pre>
</article>
</section>
</main>
<script>
const previews = ${JSON.stringify(previews).replaceAll('<', '\\u003c')};
const form=document.querySelector('form'), preview=document.querySelector('iframe'), plain=document.querySelector('pre');
function render(){
  const {app,purpose,width,mode}=Object.fromEntries(new FormData(form));
  const sample=previews[app+'-'+purpose];
  document.querySelector('h2').textContent=sample.subject;
  plain.hidden=mode!=='text';
  preview.hidden=mode==='text';
  plain.textContent=sample.text;
  preview.style.maxWidth=plain.style.maxWidth=width;
  plain.style.margin='0 auto';
  preview.style.colorScheme=mode==='dark'?'dark':'light';
  preview.srcdoc=sample.html.replace('@media (prefers-color-scheme:dark)',mode==='dark'?'@media all':'@media not all');
}
function fit() {
  const body = preview.contentDocument?.body;
  if (body && !preview.hidden) preview.style.height = Math.ceil(body.getBoundingClientRect().height)+'px';
}
preview.addEventListener('load',fit);
window.addEventListener('resize',fit);
form.addEventListener('change',render);
render();
</script>
</body>
</html>`;
await Bun.write('outputs/correos/index.html', gallery);
