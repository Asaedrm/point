// Local-only credentials and HTTP transport. The only allowed live requests
// in this process are to the spawned SQLite API on loopback.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';

export function testFcm(port: number) {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.POINT_FCM_SERVICE_ACCOUNT = JSON.stringify({
    type: 'service_account',
    project_id: 'local-test',
    client_email: 'fixture@local-test.iam.gserviceaccount.com',
    private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }),
  });
  process.env.POINT_FCM_WEB = JSON.stringify({
    projectId: 'local-test',
    apiKey: 'A'.repeat(39),
    appId: '1:123456789:web:abc123',
    messagingSenderId: '123456789',
    vapidKey: 'B'.repeat(87),
  });
  const localFetch = globalThis.fetch;
  const jobs: { fid: string; data: { kind: string; delivery: string } }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url.startsWith('http://127.0.0.1:' + port + '/')) return localFetch(url, init);
    if (url === 'https://oauth2.googleapis.com/token')
      return Response.json({ access_token: 'mock', expires_in: 3600 });
    if (url === 'https://fcm.googleapis.com/v1/projects/local-test/messages:send') {
      const { message } = JSON.parse(String(init?.body));
      jobs.push(message);
      return Response.json({ name: 'projects/local-test/messages/1' });
    }
    throw Error('Conexión externa prohibida en la prueba.');
  }) as typeof fetch;
  return () => {
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].data.kind, 'order');
    assert.equal(jobs[0].fid.length, 22);
    assert.deepEqual(Object.keys(jobs[0].data).sort(), ['delivery', 'kind']);
    console.log('OK · Un solo aviso de pedido al FID generado por el SDK. Transporte simulado.');
  };
}
