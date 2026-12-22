// Blocking, same-origin bootstrap runs before the first stylesheet.
if (/^\/console(?:\/|$)/.test(location.pathname)) {
  try {
    document.documentElement.dataset.theme = localStorage.getItem('flowx-theme') === 'dark' ? 'dark' : 'light'
  } catch {
    document.documentElement.dataset.theme = 'light'
  }
}
