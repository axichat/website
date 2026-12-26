(() => {
  const navigation = document.getElementById('mobile-navigation');
  function closeNavigation() { if (navigation) navigation.open = false; }
  document.addEventListener('click', (event) => {
    if (navigation && !navigation.contains(event.target)) closeNavigation();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && navigation?.open) {
      closeNavigation();
      navigation.querySelector('summary').focus();
    }
  });
  navigation?.querySelectorAll('a').forEach(link => link.addEventListener('click', closeNavigation));
  addEventListener('resize', () => {
    if (navigation && getComputedStyle(navigation).display === 'none') closeNavigation();
  });
  document.querySelectorAll('.site-header nav a, .site-header .account-link').forEach(link => {
    if (link.classList.contains('account-link')) {
      if (document.body.classList.contains('account-page')) link.setAttribute('aria-current', 'location');
      return;
    }
    const url = new URL(link.href);
    if (!url.hash && url.pathname.replace(/index\.html$/, '') === location.pathname.replace(/index\.html$/, '')) link.setAttribute('aria-current', 'page');
  });
  const year = document.getElementById('footer-year');
  if (year) year.textContent = String(new Date().getFullYear());
  const skipLink = document.querySelector('.skip-link');
  skipLink?.addEventListener('click', () => {
    const target = document.getElementById(skipLink.hash.slice(1));
    if (target) {
      target.tabIndex = -1;
      target.focus();
    }
  });
  function revealHash() {
    if (!location.hash) return;
    let id;
    try { id = decodeURIComponent(location.hash.slice(1)); } catch { return; }
    const target = document.getElementById(id);
    if (target?.matches('details')) target.open = true;
  }
  addEventListener('hashchange', revealHash);
  revealHash();
})();
