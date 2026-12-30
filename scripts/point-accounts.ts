import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pointOrders } from './mercado-pago';

type Scope = { tenant: string; branch: string };
type Device = { account: string; charge: ReturnType<typeof pointOrders> };

// Managed enrollment. Only this gateway opens the file. Neither a POS request
// nor the private API can supply or override credentials, a seller or a reader.
export function pointAccounts(path?: string) {
  const devices = new Map<string, Device>();
  const assigned = new Set<string>();
  const key = (s: Scope) => JSON.stringify([s.tenant, s.branch]);
  if (path) {
    const info = lstatSync(path);
    if (!isAbsolute(path) || !info.isFile() || (info.mode & 0o077) !== 0 || info.size > 1048576)
      throw Error('Protege la configuración privada de Point.');
    const config = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(config) || !config.length) throw Error('Configuración de Point vacía.');
    for (const row of config) {
      if (
        !row ||
        row.enabled !== true ||
        row.mode !== 'live' ||
        !['tenant', 'branch', 'seller', 'terminal', 'token'].every(
          (f) => typeof row[f] === 'string' && row[f].trim() !== '' && row[f] === row[f].trim(),
        ) ||
        devices.has(key(row)) ||
        assigned.has(row.terminal)
      )
        throw Error('Asigna una terminal única a cada sucursal.');
      devices.set(key(row), {
        account: 'live-' + row.seller + '-' + row.terminal,
        charge: pointOrders(row.token, { seller: row.seller, terminal: row.terminal }),
      });
      assigned.add(row.terminal);
    }
  }
  return {
    enabled: !!devices.size,
    for: (s: Scope) => devices.get(key(s)),
    branches: (tenant: string, branches: { id: string }[]) =>
      branches.filter((b) => devices.has(key({ tenant, branch: b.id }))).map((b) => b.id),
  };
}
