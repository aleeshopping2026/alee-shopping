(() => {
  const page = location.pathname.replace(/\/+$/, '').split('/').pop()?.toLowerCase() || '';
  const routePage = page.replace(/\.html$/, '');
  const returnTo = new URLSearchParams(location.search).get('aleeReturnTo');
  const accountUrl = '/?aleeOpenAccount=1';
  const managerCenterUrl = '/manager-center/?aleeReturnTo=account';
  const returnUrl = returnTo === 'manager-center' ? managerCenterUrl : accountUrl;

  if (routePage === 'manager-center') {
    const backLink = document.querySelector('.top a');
    if (backLink) backLink.href = accountUrl;
    document.querySelectorAll('#content .card a.button').forEach(link => {
      const target = new URL(link.href, location.href);
      target.searchParams.set('aleeReturnTo', 'manager-center');
      link.href = target.href;
    });
  }

  if (routePage === 'banner-pricing-manager' && returnTo !== 'manager-center') {
    const backLink = document.querySelector('.top a');
    if (backLink) backLink.href = accountUrl;
  } else if (routePage !== 'manager-center') {
    const backLink = document.querySelector('.top a');
    if (backLink) backLink.href = returnUrl;
  }

  document.querySelectorAll('a[href="/"]').forEach(link => {
    link.href = returnUrl;
  });

  document.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (!link || link.hasAttribute('download')) return;
    const target = new URL(link.href, location.href);
    if (target.pathname === new URL('/', location.href).pathname) {
      event.preventDefault();
      location.href = returnUrl;
    }
  }, true);
})();
