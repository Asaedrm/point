// Tauri embeds the same assets as the staging website, never the local demo.
import { join } from 'node:path';

const dir = join(import.meta.dir, '../dist/staging/point/browser');
const index = Bun.file(join(dir, 'index.html'));
const client = Bun.file(join(dir, 'main.js'));
if (
  !(await index.exists()) ||
  !(await client.exists()) ||
  !(await index.text()).includes('<title>Staging · Cobrario') ||
  !(await client.text()).includes('https://api.cobrario.com')
) {
  throw Error('Genera la caja de staging con bun scripts/release.ts --staging antes de empaquetar.');
}
