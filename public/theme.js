// Applies the saved theme before the first paint, so a dark device never flashes the light page.
// A separate file because the CSP allows no inline scripts. Kept in sync with src/web/lib/theme.ts.
(function () {
  var mode = 'system';
  try { mode = localStorage.getItem('feedrafter.theme') || 'system'; } catch (e) { /* storage blocked */ }
  var dark = mode === 'dark' || (mode !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  if (dark) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#0f2620');
})();
