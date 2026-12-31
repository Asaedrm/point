import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { desktopConfig } from '../deploy/ci/desktop';

const pubkey = Buffer.from(
  'untrusted comment: minisign public key: ABCD\nRW' + 'a'.repeat(54) + '\n',
).toString('base64');

test('El empaquetado usa el canal correcto y exige la versión firmada', () => {
  for (const channel of ['staging', 'production']) {
    const config = desktopConfig(channel, '2.10.0', pubkey);
    const host = channel === 'staging' ? 'app.staging.cobrario.com' : 'app.cobrario.com';
    expect(config.plugins.updater).toEqual({
      pubkey,
      requireSignedVersion: true,
      endpoints: [`https://${host}/desktop/${channel}/latest.json`],
    });
    if (channel === 'staging') {
      const base = JSON.parse(readFileSync('src-tauri/tauri.staging.conf.json', 'utf8'));
      const merged = { ...base, ...config };
      expect(merged.productName).toBe('Cobrario Staging');
      expect(readFileSync('deploy/ci/sign.sh', 'utf8')).toContain(`name='${merged.productName}'`);
    } else {
      expect(config.productName).toBeUndefined();
    }
    expect(config.bundle.createUpdaterArtifacts).toBeTrue();
    expect(config.build.beforeBuildCommand).toBeNull();
  }
  expect(() => desktopConfig('demo', '1.0.0', pubkey)).toThrow();
  for (const version of ['0.01.0', '1.0.0-beta', 'v1.2.3', '1.0', '../1.0.0', '1.0.0\n'])
    expect(() => desktopConfig('production', version, pubkey)).toThrow();
  for (const key of ['', '/path/to/key', Buffer.from('secret key').toString('base64')])
    expect(() => desktopConfig('staging', '1.2.3', key)).toThrow();
});
