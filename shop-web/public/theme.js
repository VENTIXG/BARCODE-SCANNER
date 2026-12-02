/*
 * Light or dark, decided before the page paints (no flash): the visitor's own choice (kept in
 * this browser), else the shop's (data-default-theme, set by the server), else the device's.
 * A separate file because the pages allow no inline scripts (Content-Security-Policy).
 */
(function () {
  var root = document.documentElement;
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function chosen() {
    var mode = null;
    try {
      mode = window.localStorage.getItem('theme');
    } catch (e) {
      mode = null;
    }
    if (mode !== 'light' && mode !== 'dark' && mode !== 'system') mode = root.getAttribute('data-default-theme') || 'system';
    return mode;
  }
  function apply() {
    var mode = chosen();
    var dark = mode === 'dark' || (mode === 'system' && !!media && media.matches);
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
  }
  apply();
  if (media) {
    if (media.addEventListener) media.addEventListener('change', apply);
    else if (media.addListener) media.addListener(apply);
  }
  window.__applyTheme = apply;
})();
