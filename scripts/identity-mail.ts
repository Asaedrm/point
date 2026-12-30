import type { App, Purpose } from './identity-codes';

// public/point.svg rendered at 80×80. Keep the PNG inside the message even
// when the gateway runs as a single Bun bundle without the client assets.
const mark = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAFAAAABQBAMAAAB8P++eAAAAMFBMVEVMaXE1V/4vXfQxW/MvXPUvXPUuXPUvXPUwXfUvXPUvXPUvXfUvXPYwXPUvXPUwXfVNdl+kAAAAD3RSTlMAB/gVd+xJ3Ce2ypE4X6N3XIPGAAAACXBIWXMAABYlAAAWJQFJUiTwAAABzElEQVRIie2WMW7CQBBFByGhFBQuuIUL07siZ6CNUkbKAdzi1jfgFpHCBTgCDSfgAEiWImSKTOSsd2d3dsdMhCKlyG9A9lvP+s/seAD+9VtqtjquLPCk4RbPiO3qNjfbICJeDre4+VvPIV7349z0bDjErh7jJo+WQ8yXI+CROMR1JnKvPodYSVwTcoiC8WXBQTxJRnO1K8lorstBMprrupeM5upqyWiufCkZzbXOJKO5qp+DoA0N6pcBrT2gNhzUKQRtUcz3iTJrd/11luuuThXu9BznOl/GR2FirjPD11l0uI7DL0uheYJV7iJQCv09eUY39n8E4slvKWUhg+2KmtSCfI1BC7gFIjiEpC2IIH7WfWt+CKoJmD1GvcFhfVbMcKuE8U6T9+AJL0GE7E9U+Ha8whsHmoYpNdKyIHBYybntEInAYS+pZj/bhCk0bxcbPe/d8EHjV/RBmn77G4D+Db4QAtALxbcCIUib5y8HDHR2cLvAytlijQ8TUFGVWVs+zJPClD6lOi4VgSsSoePasnJl10n1aG5EC0lBqMRWSG7z3uFqk/MP2WEPV7u7b1QA9fAB6nEG1AMSaEcuUA9xoB4L9YOmfnTVD8N36gubjCwhXcRwSwAAAABJRU5ErkJggg==',
  'base64',
);
// This MIME reference never points at a hosted asset or an environment.
const cid = 'marca@correo.cobrario.invalid';
const product = { pos: 'Caja', wallet: 'Wallet' };
const expires = 'Vence en 10 minutos.';

type Copy = {
  subject: string;
  heading: string;
  instruction: string;
  warning: string;
  advice: string;
  code?: string;
};

// Only fixed copy and a validated six-digit code enter this template.
function message(app: App, { subject, heading, instruction, warning, advice, code }: Copy) {
  const name = 'Cobrario ' + product[app];
  const preview = code
    ? 'Usa el código solo en la pantalla donde lo solicitaste. ' + expires + ' ' + warning
    : instruction;
  const text = [name, heading, instruction, code && code + '\n' + expires, warning, advice]
    .filter(Boolean)
    .join('\n\n');
  const font = "'DM Sans','Segoe UI',Arial,sans-serif";
  const table = 'role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0"';
  const ticket = code
    ? `
    <table ${table} bgcolor="#2053e6" style="background:#2053e6;border-radius:14px">
      <tr><td align="center" style="padding:20px 4px 16px;color:#fff;font-family:${font}">
        <strong class="digits" dir="ltr" style="display:inline-block;padding-left:8px;font-size:46px;line-height:54px;letter-spacing:8px;font-variant-numeric:tabular-nums">${code}</strong>
      </td></tr>
      <tr><td align="center" style="padding:12px 8px 14px;border-top:2px dashed #91b3ff;color:#fff;font:600 15px/22px ${font}">${expires}</td></tr>
    </table>`
    : '';
  const html = `<!doctype html>
<html lang="es-MX">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>${heading}</title>
  <style>
    @media only screen and (max-width:480px) {
      .sheet {padding:24px 20px!important}
      .digits {font-size:34px!important;line-height:42px!important;letter-spacing:5px!important;padding-left:5px!important}
      h1 {font-size:25px!important;line-height:31px!important}
    }
    @media (prefers-color-scheme:dark) {
      .page {background:#0e1625!important}
      .sheet {background:#182235!important}
      .ink {color:#edf3ff!important}
      .secondary {color:#c6d2e7!important}
      .rule {border-color:#35455f!important}
    }
  </style>
</head>
<body class="page" style="margin:0;padding:0;background:#f1f6ff">
  <div aria-hidden="true" style="display:none;max-height:0;overflow:hidden;mso-hide:all">${preview}</div>
  <table ${table} class="page" bgcolor="#f1f6ff"><tr><td align="center" style="padding:28px 12px">
    <!--[if mso]><table role="presentation" width="540" align="center"><tr><td><![endif]-->
    <table ${table} style="max-width:540px">
      <tr><td class="sheet" bgcolor="#ffffff" style="padding:30px 38px 34px;border-radius:20px;font-family:${font}">
        <table ${table} class="rule" style="border-bottom:1px solid #e2e7ef">
          <tr>
            <td width="42" style="padding-bottom:22px"><img src="cid:${cid}" width="36" height="36" style="display:block;border:0" alt=""></td>
            <td class="ink" style="padding-bottom:22px;font:700 25px/32px ${font};letter-spacing:-1px;color:#182137">Cobrario</td>
            <td class="secondary" align="right" style="padding-bottom:22px;font:600 16px/24px ${font};color:#47536a">${product[app]}</td>
          </tr>
        </table>
        <h1 class="ink" style="margin:28px 0 10px;color:#182137;font-size:30px;line-height:36px;letter-spacing:-1px">${heading}</h1>
        <p class="secondary" style="margin:0 0 24px;font-size:17px;line-height:26px;color:#47536a">${instruction}</p>
        ${ticket}
        <p class="ink" style="margin:24px 0 6px;font-size:16px;line-height:24px;color:#182137"><strong>${warning}</strong></p>
        <p class="secondary" style="margin:0;font-size:15px;line-height:23px;color:#47536a">${advice}</p>
      </td></tr>
    </table>
    <!--[if mso]></td></tr></table><![endif]-->
  </td></tr></table>
</body>
</html>`;
  return {
    subject: subject + ' en ' + name,
    text,
    html,
    attachments: [
      {
        cid,
        filename: 'cobrario.png',
        content: mark,
        contentType: 'image/png',
        contentDisposition: 'inline' as const,
      },
    ],
  };
}

const verification = {
  pos: {
    signup: {
      subject: 'Código para registrar tu negocio',
      heading: 'Registra tu negocio',
      instruction:
        'Ingresa este código en el registro para crear tu primera sucursal. Al entrar, genera una clave de recuperación por si un día no recibes el correo.',
    },
    link: {
      subject: 'Código para verificar tu correo',
      heading: 'Verifica tu correo',
      instruction:
        'Ingresa este código en Caja para vincular tu correo. Así podrás recuperar tu contraseña con esta dirección.',
    },
    reset: {
      subject: 'Código para restablecer tu contraseña',
      heading: 'Restablece tu contraseña',
      instruction:
        'Vuelve a la pantalla de recuperación de Caja. Ingresa este código y elige una contraseña nueva.',
    },
  },
  wallet: {
    signup: {
      subject: 'Código para crear tu cuenta',
      heading: 'Crea tu cuenta de Wallet',
      instruction:
        'Para completar el registro, escribe estos seis dígitos en «Código de correo». También necesitarás el código del SMS.',
    },
    link: {
      subject: 'Código para verificar tus datos',
      heading: 'Verifica tus datos',
      instruction:
        'Para confirmar tu correo y celular, escribe estos dígitos en «Código de correo» y los que recibiste por SMS en «Código SMS».',
    },
    reset: {
      subject: 'Código para restablecer tu PIN',
      heading: 'Restablece tu PIN',
      instruction:
        'Ingresa estos dígitos en «Código de correo». Después escribe el código del SMS y elige tu nuevo PIN.',
    },
  },
};

export function verificationMail(app: App, purpose: Purpose, emailCode: string) {
  if (!/^\d{6}$/.test(emailCode)) throw new Error('El código debe tener seis dígitos.');
  return message(app, {
    ...verification[app][purpose],
    code: emailCode,
    warning: 'No compartas este código.',
    advice: 'El equipo de Cobrario nunca te lo pedirá. Si no lo solicitaste, ignora este correo.',
  });
}

export function passwordChangedMail(app: App) {
  const wallet = app === 'wallet';
  const heading = wallet ? 'Tu PIN cambió' : 'Tu contraseña cambió';
  return message(app, {
    subject: heading,
    heading,
    instruction: wallet
      ? 'Cerramos todas tus sesiones y eliminamos las llaves de acceso de Wallet. Vuelve a entrar con tu nuevo PIN.'
      : 'Cerramos todas tus sesiones de Caja. Entra con tu nueva contraseña y genera otra clave de recuperación. La anterior ya no funciona.',
    warning: '¿No hiciste este cambio?',
    advice: wallet
      ? 'Protege tu correo y recupera tu PIN de inmediato desde Wallet. Después avísanos en «Ayuda y mis casos».'
      : 'Protege tu correo y restablece tu contraseña de inmediato desde Caja. Después avísanos en «Ayuda y soporte».',
  });
}
