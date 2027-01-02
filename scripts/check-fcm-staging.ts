// A validation request in the staging project never targets a real user.
import { firebase } from './fcm';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
const file = resolve('.tools/point-staging/fcm-sender.json');
const service = JSON.parse(readFileSync(file, 'utf8'));
if (
  service.project_id !== 'cobrario-staging' ||
  service.client_email !== 'cobrario-fcm@cobrario-staging.iam.gserviceaccount.com'
)
  throw Error('Sólo la identidad de mensajería de staging.');
const transport = async (url: string, init: RequestInit) => {
  if (url === 'https://oauth2.googleapis.com/token') return fetch(url, init);
  if (url !== 'https://fcm.googleapis.com/v1/projects/cobrario-staging/messages:send')
    throw Error('Destino incorrecto');
  const { message } = JSON.parse(String(init.body));
  delete message.fid;
  message.topic = 'cobrario-validacion-interna';
  const response = await fetch(url, { ...init, body: JSON.stringify({ validate_only: true, message }) });
  console.log('FCM validate_only', response.status);
  if (!response.ok) console.error((await response.clone().json()).error?.status);
  return response;
};
const fcm = firebase(
  {
    POINT_FCM_ANDROID: process.env.POINT_FCM_ANDROID,
    POINT_FCM_ADMIN_ANDROID: process.env.POINT_FCM_ADMIN_ANDROID,
    POINT_FCM_WEB: process.env.POINT_FCM_WEB,
    POINT_FCM_SERVICE_FILE: file,
  },
  transport,
);
if (!fcm) throw Error('Faltan clientes de staging.');
for (const [platform, kind] of [
  ['web', 'order'],
  ['android', 'order'],
  ['android', 'blocked'],
] as const) {
  if (!(kind === 'blocked' ? fcm.admin : fcm.clients)[platform]) continue;
  const [r] = await fcm.deliver([{ id: 1, attempt: 1, kind, platform, fid: 'test' }]);
  console.log(platform, kind, r.outcome);
  if (r.outcome !== 'accepted') process.exitCode = 1;
}
