// Keep this namespace in sync with shop_host::RESERVED. A storefront never serves
// Wallet or POS sessions, including via the live endpoint.
const reserved = new Set(
  'www cobrario admin superadmin soporte support api caja wallet app mail correo avisos smtp webmail login auth cdn static staging dev status pagos pay seguridad tienda panel beta help security billing ssl ssh ftp imap pop pop3 ns1 ns2 dns proxy vpn sso reset registro register cuenta account cuentas idp verify verificar webhooks assets images dashboard checkout payments payment cobros facturacion www2 portal mobile test demo docs blog root localhost localhostlocaldomain traefik coolify monitor monitoring metrics prometheus grafana backup database alerts push notificaciones firebase brevo mercadopago ionos autodiscover autoconfig postmaster abuse privacidad privacidadlegal legal pos desktop descargas oauth oauth2 helpdesk www1 web access'.split(
    ' ',
  ),
);

export function storefrontSlug(origin: string | null) {
  const slug = origin?.match(/^https:\/\/([a-z0-9]{3,48}(?:-[a-f0-9]{8})?)\.cobrario\.com$/)?.[1];
  return slug && !reserved.has(slug) ? slug : undefined;
}

export function storefrontLinks(base: string, code: string, slug: string | undefined, dns: boolean) {
  const fallback = base + '#tienda/' + code;
  if (!slug) return { code, url: fallback };
  const domain = slug + '.cobrario.com';
  const target = 'https://' + domain;
  if (storefrontSlug(target) !== slug) throw Error('Dominio de tienda no válido.');
  return { code, slug, domain, url: dns ? target + '/' : fallback, fallback };
}
