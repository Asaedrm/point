// Injected only into a disposable, private WebKit view. Observe real Angular
// controls and events. Never mock Tauri IPC, the manifest check or installation.
(async () => {
  const report = (event) => window.__TAURI_INTERNALS__.invoke('e2e_report', { event });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const button = () => document.querySelector('button[aria-label^="Descargar Cobrario"]');
  const until = async (read, description) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const value = read();
      if (value) return value;
      await wait(75);
    }
    throw Error(description);
  };
  try {
    const version = await report('boot');
    await until(() => document.querySelector('.pos-entry'), 'login');
    await report('login');
    if (version === '0.4.1') {
      await wait(2000);
      if (button()) throw Error('repeated update');
      await report('done');
      return;
    }
    const trigger = await until(button, 'missing button');
    if (!trigger.getAttribute('aria-label')?.includes('0.4.1') || !trigger.getClientRects().length) {
      throw Error('invisible or wrong version');
    }
    await report('click');
    trigger.click();
    for (let attempt = 1; attempt <= 2; attempt++) {
      await until(() => {
        const progress = document.querySelector('pt-desktop-update dialog[open] progress');
        return progress && progress.value > 0 && progress.value < 100;
      }, 'progress ' + attempt);
      await report('progress-' + attempt);
      if (!corruptFirst || attempt === 2) break;
      const retry = await until(() => {
        const modal = document.querySelector('pt-desktop-update dialog[open]');
        return modal?.textContent.includes('verificar la firma') && modal.querySelector('.primary');
      }, 'missing signature error');
      await report('rejected');
      retry.click();
    }
    await until(() => document.querySelector('pt-desktop-update progress')?.value === 100, '100%');
    await report('installing');
  } catch (error) {
    const diagnostic = await window.__TAURI_INTERNALS__
      .invoke('check_desktop_update')
      .catch((reason) => String(reason));
    await report(
      'failed: ' +
        error.message +
        JSON.stringify({
          diagnostic,
          visible: !document.hidden,
          online: navigator.onLine,
          native: window.isTauri,
        }),
    );
  }
})();
