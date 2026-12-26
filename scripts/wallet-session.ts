// In release builds the browser can reference a session, but only the server
// reads the bearer credential. The prefix binds the cookie to the gateway host.
export function walletSession(cookies: string, handle: unknown) {
  if (typeof handle !== 'string' || !/^[a-f0-9]{64}$/.test(handle)) return;
  const prefix = '__Host-point_wallet_' + handle + '=';
  const secret = cookies
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(prefix))
    ?.slice(prefix.length);
  return secret && /^[a-f0-9]{64}$/.test(secret) ? secret : undefined;
}
export function walletCookie(handle: string, secret: string) {
  return (
    '__Host-point_wallet_' +
    handle +
    '=' +
    secret +
    '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' +
    (secret ? 2592000 : 0)
  );
}
