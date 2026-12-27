import { invoke, isTauri } from '@tauri-apps/api/core';

export async function saveDocument(
  kind: 'etiquetas' | 'cotizacion' | 'inventario',
  number: number,
  bytes: Uint8Array,
) {
  if (isTauri()) return invoke<string>('save_document', { kind, number, pdf: Array.from(bytes) });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }));
  link.download = (kind === 'cotizacion' ? 'cotizacion-C' : kind + '-') + number + '.pdf';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  return link.download;
}
