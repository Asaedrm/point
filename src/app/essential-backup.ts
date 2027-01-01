// CBRES001 matches mobile/lib/essential_backup.dart. The authenticated header
// contains the version, 16-byte salt and 12-byte IV. The tag follows the ciphertext.
const utf8 = new TextEncoder();
const version = utf8.encode('CBRES001');
const maxBytes = 8 * 1024 * 1024;
export const maxBackup = maxBytes + 52;

export function encryptedBackup(bytes: Uint8Array) {
  return bytes.length > 52 && bytes.length <= maxBackup && version.every((v, i) => bytes[i] === v);
}

export function validPassword(password: string) {
  return password.length <= 128 && Array.from(password.trim()).length >= 12;
}

async function keyFor(header: Uint8Array<ArrayBuffer>, password: string, usage: KeyUsage) {
  if (!validPassword(password)) throw Error();
  const bytes = utf8.encode(password);
  try {
    const source = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveKey']);
    return await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: header.subarray(8, 24) },
      source,
      { name: 'AES-GCM', length: 256 },
      false,
      [usage],
    );
  } finally {
    bytes.fill(0);
  }
}

function params(header: Uint8Array<ArrayBuffer>) {
  return { name: 'AES-GCM', iv: header.subarray(24), additionalData: header, tagLength: 128 };
}

export async function sealBackup(raw: string, password: string) {
  const clear = utf8.encode(raw);
  if (!clear.length || clear.length > maxBytes) throw Error();
  const header = new Uint8Array(36);
  header.set(version);
  crypto.getRandomValues(header.subarray(8));
  try {
    const key = await keyFor(header, password, 'encrypt');
    const sealed = await crypto.subtle.encrypt(params(header), key, clear);
    const result = new Uint8Array(36 + sealed.byteLength);
    result.set(header);
    result.set(new Uint8Array(sealed), 36);
    return result;
  } finally {
    clear.fill(0);
  }
}

export async function openBackup(file: Uint8Array<ArrayBuffer>, password: string) {
  if (!encryptedBackup(file)) throw Error();
  const header = file.slice(0, 36);
  const key = await keyFor(header, password, 'decrypt');
  const clear = await crypto.subtle.decrypt(params(header), key, file.subarray(36));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(clear);
  } finally {
    new Uint8Array(clear).fill(0);
  }
}
