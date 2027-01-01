import { expect, test } from 'bun:test';
import {
  encryptedBackup,
  maxBackup,
  openBackup,
  sealBackup,
  validPassword,
} from '../src/app/essential-backup';

// Produced by EssentialBackup.seal on Flutter using synthetic inventory.
const fixture = Uint8Array.from(
  Buffer.from(
    'Q0JSRVMwMDHU6PtS7lVOIPe9ewdcBUO7+ZtRUcYkvq5g386J950LHiXNp4uTLuWV8+Kq6pu8y13hEHzYP0c7dKBXERB2T56G7xeZADzw9xo/n4JZWXGp+GpERfj4RNDdn81RHV+1eeMVgS33rrsd+4V0CrUxf02cQvW2lx0UzPksr13nUWj29jqrgon1hLZMoGkH3HXkhlM=',
    'base64',
  ),
);
const phrase = 'Ficción de prueba 🔑';
test('Web Crypto abre una copia de Flutter y usa sal e IV nuevos en cada exportación', async () => {
  const raw = await openBackup(fixture, phrase);
  expect(JSON.parse(raw).items[0].code).toBe('001');
  const a = await sealBackup(raw, phrase);
  const b = await sealBackup(raw, phrase);
  expect(a.slice(8, 24)).not.toEqual(b.slice(8, 24));
  expect(a.slice(24, 36)).not.toEqual(b.slice(24, 36));
  expect(await openBackup(a, phrase)).toBe(raw);
}, 20000);

test('Rechaza archivos no compatibles, alterados y contraseñas equivocadas', async () => {
  expect(validPassword('     breve     ')).toBe(false);
  expect(encryptedBackup(fixture.slice(0, 52))).toBe(false);
  expect(encryptedBackup(new Uint8Array(maxBackup + 1))).toBe(false);
  await expect(openBackup(fixture, phrase + 'x')).rejects.toThrow();
  for (const offset of [7, 8, 24, 36, fixture.length - 1]) {
    const changed = fixture.slice();
    changed[offset] ^= 1;
    await expect(openBackup(changed, phrase)).rejects.toThrow();
  }
}, 20000);
