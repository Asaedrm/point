import { expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { jwtVerify } from 'jose';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { firebase } from '../scripts/fcm';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const app = {
  projectId: 'prueba-caja',
  appId: '1:123456789:web:abc123',
  messagingSenderId: '123456789',
  apiKey: 'A'.repeat(39),
  vapidKey: 'B'.repeat(87),
};
const env = {
  POINT_FCM_SERVICE_ACCOUNT: JSON.stringify({
    type: 'service_account',
    project_id: app.projectId,
    client_email: 'test@prueba-caja.iam.gserviceaccount.com',
    private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }),
  }),
  POINT_FCM_WEB: JSON.stringify({ ...app, secret: 'should not leak' }),
  POINT_FCM_ANDROID: JSON.stringify({ ...app, appId: app.appId.replace('web', 'android') }),
  POINT_FCM_IOS: JSON.stringify({ ...app, appId: app.appId.replace('web', 'ios') }),
};
const job = { id: 1, attempt: 1, fid: 'd'.repeat(22), platform: 'web', kind: 'order' } as const;

test('FCM stays disabled without a sender and rejects mixed project IDs', () => {
  expect(firebase({})).toBeNull();
  expect(firebase({ POINT_FCM_WEB: env.POINT_FCM_WEB })).toBeNull();
  expect(() =>
    firebase({ ...env, POINT_FCM_WEB: JSON.stringify({ ...app, projectId: 'otro-proyecto' }) }),
  ).toThrow('FCM inválida');
  expect(() => firebase({ ...env, POINT_FCM_SERVICE_ACCOUNT: '{private-key' })).toThrow('FCM inválida');
});

test('FCM sends a generic notification via HTTP v1, never exposing the key in the public config', async () => {
  let oauth = 0;
  const messages: any[] = [];
  const provider = firebase(env, async (url, init) => {
    expect(init.redirect).toEqual('error');
    if (url === 'https://oauth2.googleapis.com/token') {
      oauth++;
      const { payload } = await jwtVerify((init.body as URLSearchParams).get('assertion')!, publicKey, {
        issuer: 'test@prueba-caja.iam.gserviceaccount.com',
        audience: url,
        algorithms: ['RS256'],
      });
      expect(payload.scope).toEqual('https://www.googleapis.com/auth/firebase.messaging');
      return Response.json({ access_token: 'test-only', expires_in: 3600 });
    }
    expect(url).toEqual('https://fcm.googleapis.com/v1/projects/prueba-caja/messages:send');
    expect(new Headers(init.headers).get('Authorization')).toEqual('Bearer test-only');
    messages.push(JSON.parse(String(init.body)).message);
    return Response.json({ name: 'projects/prueba-caja/messages/example' });
  })!;
  expect(provider.clients.web).toEqual(app);
  expect(provider.clients.android?.vapidKey).toBeUndefined();
  expect(JSON.stringify(provider.clients)).not.toContain('private_key');
  expect((await provider.deliver([job]))[0].outcome).toEqual('accepted');
  expect(
    (
      await provider.deliver([
        { ...job, platform: 'android', kind: 'stock' },
        { ...job, platform: 'ios', kind: 'cut' },
      ])
    ).every((m) => m.outcome === 'accepted'),
  ).toBe(true);
  expect(oauth).toBe(1);
  expect(messages[0].data).toEqual({ kind: 'order', delivery: '1' });
  expect(messages[0].fid).toEqual(job.fid);
  expect(messages[1].android.ttl).toEqual('300s');
  expect(messages[2].apns.headers['apns-collapse-id']).toEqual('cobrario-1');
});

test('FCM handles provider errors, retries rate limits, revokes only UNREGISTERED installations', async () => {
  const provider = firebase(env, async (url, init) => {
    if (url.includes('oauth2')) return Response.json({ access_token: 'mock', expires_in: 3600 });
    const id = JSON.parse(String(init.body)).message.data.delivery;
    if (id === '1')
      return Response.json({ error: { details: [{ errorCode: 'UNREGISTERED' }] } }, { status: 404 });
    if (id === '2') return Response.json({}, { status: 404 });
    if (id === '3') return Response.json({}, { status: 429, headers: { 'Retry-After': '250' } });
    if (id === '4') return Response.json({}, { status: 400 });
    throw Error();
  })!;
  const out = await provider.deliver([1, 2, 3, 4, 5].map((id) => ({ ...job, id })));
  expect(out.map((x) => x.outcome)).toEqual(['invalid', 'retry', 'retry', 'discard', 'retry']);
  expect(out[2]).toMatchObject({ retryAfter: 250 });
});

test('web push displays allowlisted content and ignores remote links', async () => {
  const events: Record<string, (event: unknown) => void> = {};
  let notification: unknown;
  let url = '';
  runInNewContext(readFileSync('public/firebase-messaging-sw.js', 'utf8'), {
    self: {
      addEventListener: (name: string, listener: any) => (events[name] = listener),
      registration: {
        showNotification: (title: string, options: unknown) => (notification = { title, options }),
      },
      clients: { matchAll: async () => [], openWindow: async (path: string) => (url = path) },
    },
  });
  const push = (kind: string) =>
    events.push({
      data: {
        json: () => ({ data: { kind, delivery: '55', body: 'private', url: 'https://other.test/' } }),
      },
      waitUntil: () => {},
    });
  push('unknown');
  expect(notification).toBeUndefined();
  push('refund');
  expect(JSON.stringify(notification)).not.toContain('private');
  expect(notification).toMatchObject({ title: 'Cobrario', options: { tag: 'cobrario-55' } });
  let finish: Promise<unknown> | undefined;
  events.notificationclick({
    notification: { close: () => {} },
    waitUntil: (promise: Promise<unknown>) => (finish = promise),
  });
  await finish;
  expect(url).toBe('/');
});

test('Admin sends only fixed support text to enabled native apps, independently of Caja', async () => {
  const sent: any[] = [];
  const provider = firebase(
    {
      POINT_FCM_SERVICE_ACCOUNT: env.POINT_FCM_SERVICE_ACCOUNT,
      POINT_FCM_ADMIN_ANDROID: env.POINT_FCM_ANDROID,
    },
    async (url, init) => {
      if (url.includes('oauth2')) return Response.json({ access_token: 'mock', expires_in: 3600 });
      sent.push(JSON.parse(String(init.body)).message);
      return Response.json({ name: 'ok' });
    },
  )!;
  const blocked = { ...job, id: -1, platform: 'android', kind: 'blocked' } as const;
  const result = await provider.deliver([
    blocked,
    { ...blocked, platform: 'web' },
    { ...blocked, platform: 'ios' },
    { ...job, platform: 'android' },
  ]);
  expect(result.map((r) => r.outcome)).toEqual(['accepted', 'discard', 'discard', 'discard']);
  expect(sent).toHaveLength(1);
  expect(sent[0].data).toEqual({ kind: 'blocked', delivery: '-1' });
  expect(sent[0].notification.title).toBe('Cobrario Admin');
});
