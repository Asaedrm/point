// Ordinary POS tickets. LAN has its own, smaller protocol and limit.
export const maxTicketLines = 500;
export const lineLimitMessage =
  'El ticket admite hasta 500 productos distintos. Divide la compra antes de cobrar.';
export const maxPosBytes = 256 * 1024;

export function checkTicketLines(lines: readonly unknown[]) {
  if (lines.length > maxTicketLines) throw Error(lineLimitMessage);
}

export function exceedsPosBytes(body: object) {
  return new TextEncoder().encode(JSON.stringify(body)).byteLength > maxPosBytes;
}
