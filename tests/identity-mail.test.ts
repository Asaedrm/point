import { expect, test } from 'bun:test';
import nodemailer from 'nodemailer';
import { passwordChangedMail, verificationMail } from '../scripts/identity-mail';

for (const app of ['pos', 'wallet'] as const) {
  const name = app === 'wallet' ? 'Cobrario Wallet' : 'Cobrario Caja';
  const secret = app === 'wallet' ? 'PIN' : 'contraseña';

  test(name + ' identifica cada operación y conserva los ceros del código en texto y HTML', () => {
    const code = '042751';
    const subjects = new Set<string>();
    for (const purpose of ['signup', 'link', 'reset'] as const) {
      const { subject, html, text } = verificationMail(app, purpose, code);
      subjects.add(subject);
      expect(subject).toContain(name);
      expect(subject).not.toContain(code);
      expect(html.match(/<div aria-hidden="true"[^>]*>([^<]+)<\/div>/)?.[1]).not.toContain(code);
      expect(html).toContain('>' + code + '</strong>');
      expect(html).toContain('lang="es-MX"');
      for (const body of [html, text]) {
        expect(body.split(code)).toHaveLength(2);
        expect(body).toContain('10 minutos');
        expect(body).toContain('No compartas');
        expect(body).toContain('Si no lo solicitaste');
        expect(body.includes('SMS')).toBe(app === 'wallet');
        if (purpose === 'reset') expect(body).toContain(secret);
      }
    }
    expect(subjects.size).toBe(3);
  });

  test(name + ' avisa del cambio y explica cómo actuar si no se reconoce', () => {
    const { subject, html, text } = passwordChangedMail(app);
    expect(subject).toContain(secret);
    for (const body of [html, text]) {
      expect(body).toContain('Cerramos todas tus sesiones');
      expect(body).toContain('¿No hiciste este cambio?');
      expect(body).toContain(app === 'wallet' ? 'Ayuda y mis casos' : 'Ayuda y soporte');
      expect(body.includes('llaves de acceso')).toBe(app === 'wallet');
      expect(body).not.toContain('Vence en');
    }
  });
}

test('La plantilla rechaza datos ajenos al formato del código', () => {
  for (const code of ['123', 'abcd12', '0000007', '123456<script>'])
    expect(() => verificationMail('pos', 'reset', code)).toThrow();
});

test('El mensaje MIME incluye texto, HTML e isotipo local sin enlaces ni recursos remotos', async () => {
  const local = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  for (const mail of [verificationMail('pos', 'link', '012345'), passwordChangedMail('wallet')]) {
    expect(mail.html).not.toMatch(/https?:|href=|<script|<form/i);
    const { cid } = mail.attachments[0];
    expect(mail.html).toContain('src="cid:' + cid + '"');
    const { message } = await local.sendMail(mail);
    const raw = message.toString();
    expect(raw).toContain('Content-Type: multipart/alternative');
    expect(raw).toContain('Content-Type: text/plain');
    expect(raw).toContain('Content-Type: text/html');
    expect(raw).toContain('Content-Type: image/png');
    expect(raw).toContain('Content-ID: <' + cid + '>');
    expect(raw).toContain('Content-Disposition: inline');
  }
});
