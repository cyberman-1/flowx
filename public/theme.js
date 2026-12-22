// Run before CSS. Public pages keep their light canvas regardless of console preferences.
(() => {
  const root = document.documentElement;
  if (!root.hasAttribute('data-theme-switchable')) return;
  try {
    root.dataset.theme = localStorage.getItem('flowx-theme') === 'light' ? 'light' : 'dark';
  } catch { root.dataset.theme = 'dark'; }
  document.addEventListener('DOMContentLoaded', () => {
    for (const toggle of document.querySelectorAll('[data-theme-toggle]')) {
      function label() {
        toggle.title = 'Switch to ' + (root.dataset.theme === 'dark' ? 'light' : 'dark') + ' theme';
        toggle.setAttribute('aria-label', toggle.title);
      }
      label();
      toggle.addEventListener('click', () => {
        root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
        try { localStorage.setItem('flowx-theme', root.dataset.theme); } catch { /* Private browsing */ }
        label();
      });
    }
  });
})();
