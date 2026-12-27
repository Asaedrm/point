// Screen dimensions before decoding. Never forward the user's original bytes or metadata.
export type Picture = 'logo' | 'cover';
export const pictureLimits = {
  logo: { width: 256, height: 256, bytes: 24 * 1024 },
  cover: { width: 1280, height: 640, bytes: 90 * 1024 },
};

function dimensions(view: DataView) {
  const word = (offset: number) => view.getUint32(offset, false);
  if (view.byteLength < 30) return;
  if (word(0) === 0x89504e47 && word(4) === 0x0d0a1a0a && word(12) === 0x49484452)
    return [word(16), word(20)];
  if (word(0) === 0x52494646 && word(8) === 0x57454250) {
    const le = (i: number) => view.getUint16(i, true);
    if (word(12) === 0x56503858)
      return [le(24) + view.getUint8(26) * 65536 + 1, le(27) + view.getUint8(29) * 65536 + 1];
    if (word(12) === 0x56503820) return [le(26) & 0x3fff, le(28) & 0x3fff];
    if (word(12) === 0x5650384c)
      return [1 + (le(21) & 0x3fff), 1 + ((view.getUint32(21, true) >>> 14) & 0x3fff)];
  }
  if (view.getUint16(0) !== 0xffd8) return;
  for (let i = 2; i + 9 < view.byteLength;) {
    if (view.getUint8(i++) !== 255) return;
    while (i < view.byteLength - 9 && view.getUint8(i) === 255) i++;
    const marker = view.getUint8(i++);
    const length = view.getUint16(i);
    if (length < 2 || i + length > view.byteLength) return;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 7)
      return [view.getUint16(i + 5), view.getUint16(i + 3)];
    i += length;
  }
}
export function validPicture(view: DataView) {
  const [w, h] = dimensions(view) ?? [0, 0];
  return w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 16_000_000;
}

export async function preparePicture(file: File, kind: Picture) {
  const cap = pictureLimits[kind];
  if (file.size > 8 * 1024 * 1024 || !file.size) throw Error('Elige una imagen de hasta 8 MB.');
  const data = new DataView(await file.slice(0, 512 * 1024).arrayBuffer());
  if (!validPicture(data)) throw Error('Elige un archivo JPG, PNG o WebP de hasta 16 megapíxeles.');
  const bitmap = await createImageBitmap(file).catch(() => {
    throw Error('No se pudo leer la imagen. Usa otra foto JPG, PNG o WebP.');
  });
  const canvas = document.createElement('canvas');
  try {
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw Error('No se pudo preparar la imagen en este dispositivo.');
    const scale = (kind === 'logo' ? Math.max : Math.min)(
      bitmap.width / cap.width,
      bitmap.height / cap.height,
    );
    const width = Math.min(cap.width, Math.max(2, Math.ceil((cap.width * scale) / 2) * 2));
    const height = kind === 'logo' ? width : width / 2;
    for (const factor of [1, 0.8, 0.6, 0.4]) {
      canvas.width = Math.max(2, Math.round(width * factor));
      canvas.height = Math.max(1, Math.round(height * factor));
      const ratio = (kind === 'logo' ? Math.min : Math.max)(
        canvas.width / bitmap.width,
        canvas.height / bitmap.height,
      );
      const w = bitmap.width * ratio,
        h = bitmap.height * ratio;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
      for (const quality of [0.86, 0.73, 0.6]) {
        const blob = await new Promise<Blob | null>((done) =>
          canvas.toBlob(done, 'image/jpeg', quality),
        );
        if (blob?.type === 'image/jpeg' && blob.size <= cap.bytes) {
          return await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(Error('No se pudo convertir la imagen.'));
            reader.readAsDataURL(blob);
          });
        }
      }
    }
    throw Error('Prueba con una imagen de menor tamaño o con menos detalle.');
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}
