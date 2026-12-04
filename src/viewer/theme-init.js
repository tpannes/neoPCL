/**
 * Sets the stored theme before the page is drawn, so it never shows in the other theme first.
 * A classic script in <head> (the page allows no inline scripts): it reads the `theme` preference
 * ("light" or "dark", see prefs.js) and sets `data-theme` on <html>; without one the system
 * setting applies (theme.js keeps it up to date later).
 */
(function () {
  try {
    var theme = JSON.parse(localStorage.getItem('neopcl.prefs') || '{}').theme;
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  } catch (e) {
    // Storage unavailable: the system setting applies.
  }
})();
