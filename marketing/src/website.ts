export {};
// Only send allowlisted actions. No selectors, page locations, search terms or account IDs.
const endpoint = 'https://api.cobrario.com/mock/website';
const preference = 'cobrario.metrics';
const key = 'cobrario.visit';
const panel = document.querySelector<HTMLElement>('#medicion')!;
const choice = document.querySelector<HTMLElement>('#permiso')!;
const status = document.querySelector<HTMLElement>('#preferencia')!;
const protectedBrowser =
  navigator.doNotTrack === '1' ||
  (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
const destinations: Record<string, string> = {
  '#planes': 'plans',
  '#demo': 'demo',
  '#accesos': 'login',
  '#instalar': 'install',
  '#preguntas': 'guide',
  '#producto': 'product',
  '#funciones': 'features',
  'https://app.cobrario.com/': 'app',
  'https://wallet.cobrario.com/': 'wallet',
  'https://app.cobrario.com/?local=1': 'local',
  'https://app.cobrario.com/#ajustes': 'settings',
};
function read() {
  try {
    return localStorage.getItem(preference);
  } catch {
    return null;
  }
}
let issuing: Promise<void> | undefined;
async function submit(event: string, session: string) {
  const res = await fetch(endpoint, {
    method: 'POST',
    body: JSON.stringify({ event, session }),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    keepalive: true,
    redirect: 'error',
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) return;
  const { session: id } = await res.json();
  if (read() === 'yes') sessionStorage.setItem(key, JSON.stringify({ id, at: Date.now() }));
}
async function track(event: string) {
  if (protectedBrowser || read() !== 'yes' || location.origin !== 'https://cobrario.com') return;
  if (issuing) await issuing;
  if (read() !== 'yes') return;
  const prior = JSON.parse(sessionStorage.getItem(key) || 'null');
  const expired = !prior || Date.now() - prior.at >= 1800000;
  if (event === 'view' || expired) {
    issuing = submit('view', expired ? '' : prior.id);
    try {
      await issuing;
    } finally {
      issuing = undefined;
    }
    if (event === 'view') return;
  }
  const current = JSON.parse(sessionStorage.getItem(key) || 'null');
  if (current && read() === 'yes') await submit(event, current.id);
}
function send(event: string) {
  void track(event).catch(() => {});
}
function render() {
  panel.hidden = !!protectedBrowser;
  choice.hidden = !!read();
  status.textContent = read() === 'yes' ? 'Medición activada' : 'Medición desactivada';
  status.hidden = !read();
}
render();
send('view');
status.onclick = () => {
  choice.hidden = false;
  status.hidden = true;
};
for (const button of choice.querySelectorAll('button')) {
  button.onclick = () => {
    try {
      const previous = read();
      localStorage.setItem(preference, button.value);
      if (button.value === 'no') sessionStorage.removeItem(key);
      else if (previous !== 'yes') send('view');
      render();
    } catch {
      panel.hidden = true;
    }
  };
}
document.addEventListener(
  'click',
  (e) => {
    const button = e.target instanceof Element && e.target.closest<HTMLElement>('a,button');
    if (!button) return;
    const href = (button.getAttribute('href') || '').replace(
      'https://caja.cobrario.com/',
      'https://app.cobrario.com/',
    );
    const action =
      button.dataset.metric || (Object.hasOwn(destinations, href) ? destinations[href] : undefined);
    if (action) send(action);
  },
  true,
);

async function showOffer() {
  if (location.origin !== 'https://cobrario.com') return;
  const res = await fetch(endpoint, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal: AbortSignal.timeout(3500),
  });
  if (!res.ok) return;
  const { offer: o } = await res.json();
  if (!o || o.ends <= Date.now()) return;
  const banner = document.querySelector<HTMLElement>('#oferta')!;
  banner.querySelector('strong')!.textContent =
    (o.sandbox ? 'Prueba · ' : '') + o.title + ' · ' + o.discount + '% en un mes de Pro';
  banner.querySelector('p')!.textContent =
    '$' +
    (o.due / 100).toFixed(2) +
    ' MXN · Hasta el ' +
    new Date(o.ends - 1).toISOString().slice(0, 10) +
    ' UTC · Un canje por negocio';
  banner.querySelector('code')!.textContent = o.code;
  const copy = banner.querySelector('button')!;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(o.code);
      copy.textContent = 'Cupón copiado';
    } catch {
      copy.textContent = 'Selecciona y copia el código';
    }
  };
  banner.hidden = false;
  window.setTimeout(() => (banner.hidden = true), o.ends - Date.now());
}
void showOffer().catch(() => {});
