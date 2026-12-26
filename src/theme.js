const key = 'point.theme';

export function initTheme(onChange) {
  let theme = 'light';
  const apply = (value) => {
    theme = value === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'dark' ? '#0e1625' : '#f6f8fc';
    onChange(theme === 'dark');
  };
  let saved = null;
  try {
    saved = localStorage.getItem(key);
  } catch {
    // Private webviews may block storage. Keep the choice for this session.
  }
  apply(saved);
  window.addEventListener('storage', (event) => {
    if (event.key === key || event.key === null) apply(event.newValue);
  });
  return () => {
    apply(theme === 'dark' ? 'light' : 'dark');
    try {
      localStorage.setItem(key, theme);
    } catch {
      // The current view can still switch themes.
    }
  };
}

export function themeControl() {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'theme-control';
  button.onclick = initTheme((dark) => {
    button.textContent = dark ? 'Usar tema claro' : 'Usar tema oscuro';
  });
  return button;
}
