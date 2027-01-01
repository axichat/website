import { readFile, mkdir, writeFile } from 'node:fs/promises';

export async function checkSiteHeader({ cdp, evaluate, wait, go, assertPage }) {
  const pages = JSON.parse(await readFile(new URL('../src/pages.json', import.meta.url), 'utf8')).filter(page => page.layout !== 'verification');
  let checks = 0;
  const check = async expression => { await assertPage(expression); checks++; };
  const tap = async selector => {
    const point = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
  };
  await mkdir('.ui-review', { recursive: true });
  let navigationLinks;
  for (const page of pages) {
    await go(page.route);
    await wait('document.querySelector("#github-star-count")?.dataset.visible === "true"');
    await evaluate('document.fonts.ready');
    const links = await evaluate('JSON.stringify([...document.querySelectorAll(".site-header nav a")].map(link => [link.textContent.trim(), link.getAttribute("href")]))');
    navigationLinks ??= links;
    await check(`document.querySelectorAll('.site-header .account-link[href="/account/"]').length === 2 &&
      document.querySelectorAll('#mobile-navigation a[href^="/account/"]').length === 1 &&
      !document.querySelector('.footer-heading a') &&
      document.querySelector('.footer-navigation a[href="/account/security/"]') &&
      document.querySelector('.footer-navigation a[href="/account/storage/"]')`);
    await check(`JSON.stringify([...document.querySelectorAll('.site-header nav a')].map(link => [link.textContent.trim(), link.getAttribute('href')])) === ${JSON.stringify(navigationLinks)} && document.querySelectorAll('.site-header nav[aria-label="Main navigation"] > a').length === 5 && document.querySelector('.site-header-actions > .account-cta') && document.querySelector('#github-star-count-value').textContent === '1.2K'`);
    const widths = page.route === '/' ? [320, 375, 640, 960, 991, 992, 1024, 1100, 1152, 1200, 1279, 1440] : [390, 1024, 1440];
    for (const width of widths) for (const theme of ['light', 'dark']) {
      await cdp('Emulation.setDeviceMetricsOverride', { width, height: width === 1440 ? 1350 : 900, deviceScaleFactor: 1, mobile: width < 500 });
      await evaluate(`if (document.documentElement.dataset.theme !== '${theme}') document.querySelector('[data-theme-toggle]').click()`);
      await wait(`getComputedStyle(document.documentElement).getPropertyValue('--surface').trim() === '${theme === 'dark' ? '#09090b' : '#ffffff'}'`);
      await check(`(() => {
        const footer = document.querySelector('.site-footer');
        const box = footer.getBoundingClientRect();
        const badge = footer.querySelector('iframe[data-status-badge]');
        return box.top >= document.querySelector('main').getBoundingClientRect().bottom &&
          box.bottom + scrollY >= innerHeight - 1 && badge?.src === 'https://status.axi.chat/badge?theme=${theme}' &&
          badge.hasAttribute('sandbox') && !badge.sandbox.contains('allow-scripts') && badge.referrerPolicy === 'no-referrer';
      })()`);
      await check(`(() => {
        const header = document.querySelector('.site-header');
        const brand = header.querySelector('.axi-title').getBoundingClientRect();
        const controls = header.querySelector('.site-header-actions').getBoundingClientRect();
        const themeButton = header.querySelector('button[data-theme-toggle]');
        const icon = themeButton.querySelector('.theme-toggle__${theme === 'dark' ? 'sun' : 'moon'}');
        const nav = header.querySelector('nav[aria-label="Main navigation"]');
        const desktop = getComputedStyle(nav).display !== 'none';
        const menu = header.querySelector('#mobile-navigation');
        const registration = header.querySelector('.site-header-actions > .account-cta');
        const account = header.querySelector('.site-header-actions > .account-link');
        const navBox = nav.getBoundingClientRect();
        const row = header.querySelector('.site-header-row').getBoundingClientRect();
        const gap = parseFloat(getComputedStyle(header.querySelector('.site-header-row')).columnGap);
        const center = (row.left + row.right) / 2;
        const closestCenter = Math.min(controls.left - gap - navBox.width / 2, Math.max(brand.right + gap + navBox.width / 2, center));
        const links = [...nav.children].map(link => link.getBoundingClientRect());
        const visible = [...header.querySelectorAll('.site-header-row > .axi-title, .site-navigation > a, .site-header-actions > a, .site-header-actions > button, #mobile-navigation > summary')].filter(element => element.getBoundingClientRect().width > 0);
        return ${width >= 1024 ? 'desktop' : width <= 960 ? '!desktop' : 'true'} && (getComputedStyle(menu).display === 'none') === desktop
          && themeButton.getAttribute('aria-label') === 'Switch to ${theme === 'dark' ? 'light' : 'dark'} mode'
          && themeButton.offsetWidth === 44 && themeButton.offsetHeight === 44 && icon.getBoundingClientRect().width === 18
          && (getComputedStyle(registration).display !== 'none') === desktop
          && (account.offsetHeight >= 44) === desktop
          && (!desktop || account.getBoundingClientRect().right < registration.getBoundingClientRect().left)
          && brand.right < controls.left && (!desktop || (brand.right < navBox.left && navBox.right < controls.left))
          && (!desktop || Math.abs((navBox.left + navBox.right) / 2 - closestCenter) < 1)
          && (${width < 1279} || Math.abs((navBox.left + navBox.right) / 2 - center) < 1)
          && (!desktop || links.every((link, index) => !index || link.left - links[index - 1].right >= 12))
          && visible.every(element => { const r = element.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });
      })()`);
      if (await evaluate('getComputedStyle(document.querySelector("#mobile-navigation")).display !== "none"')) {
        await tap('#mobile-navigation > summary');
        await wait('getComputedStyle(document.querySelector("#mobile-navigation .account-cta")).color === getComputedStyle(document.querySelector(".site-header-actions > .account-cta")).color');
        await check(`document.querySelector('#mobile-navigation').open && [...document.querySelectorAll('#mobile-navigation nav > a:not(.github-menu-link), #github-link')].every(link => { const r = link.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth && link.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })`);
        await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
        await check('!document.querySelector("#mobile-navigation").open && document.activeElement === document.querySelector("#mobile-navigation > summary")');
      }
      if (['/', '/register/'].includes(page.route) && [320, 390, 1024, 1440].includes(width)) {
        await new Promise(resolve => setTimeout(resolve, 400));
        const shot = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height: 90, scale: 1 } });
        await writeFile(`.ui-review/header-after-${page.id}-${width}-${theme}.png`, Buffer.from(shot.data, 'base64'));
      }
    }
  }
  await cdp('Emulation.setDeviceMetricsOverride', { width: 320, height: 480, deviceScaleFactor: 1, mobile: true });
  await go('/');
  await evaluate('document.fonts.ready');
  for (const size of [18, 24, 32]) {
    await evaluate(`document.documentElement.style.fontSize = '${size}px'`);
    await wait(`document.querySelector('.site-header-row').offsetHeight === ${size * 4}`);
    await check(`[...document.querySelectorAll('.site-header .axi-title, .theme-toggle, #mobile-navigation summary')].every(el => {
      const r = el.getBoundingClientRect();
      return r.width >= 44 && r.left >= 0 && r.right <= innerWidth && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    })`);
    await tap('#mobile-navigation > summary');
    await check(`(() => {
      const nav = document.querySelector('#mobile-navigation nav');
      const menu = nav.getBoundingClientRect();
      const github = document.querySelector('.github-menu-link');
      const register = nav.querySelector('.account-cta');
      return menu.left >= 0 && menu.right <= innerWidth && nav.scrollWidth <= nav.clientWidth &&
        register.scrollHeight <= register.clientHeight && github.offsetWidth > 0 &&
        github.href === document.querySelector('#github-link').href && !document.querySelector('#github-link').offsetWidth;
    })()`);
    await tap('#mobile-navigation > summary');
  }
  await evaluate('document.documentElement.style.removeProperty("font-size")');
  await wait('document.querySelector(".site-header-row").offsetHeight === 64');
  await tap('#mobile-navigation > summary');
  await check('document.querySelector("#mobile-navigation nav").getBoundingClientRect().bottom <= innerHeight');
  await evaluate('{ const nav = document.querySelector("#mobile-navigation nav"); nav.scrollTop = nav.scrollHeight; }');
  await check(`(() => { const link = document.querySelector('#mobile-navigation .account-cta'), r = link.getBoundingClientRect(); return r.bottom <= innerHeight && link.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()`);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1024, height: 900, deviceScaleFactor: 1, mobile: false });
  await wait('!document.querySelector("#mobile-navigation").open');
  await tap('.site-header-actions > .account-link');
  await wait('location.pathname === "/account/" && document.querySelector("#account-username:enabled")');
  await check('document.querySelector(".site-header-actions > .account-link").getAttribute("aria-current")==="location"');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: true });
  await tap('#mobile-navigation > summary');
  await tap('#mobile-navigation a[href="/downloads/"]');
  await wait('location.pathname === "/downloads/" && document.readyState === "complete" && document.querySelector("#downloads-root")');
  await check('!document.querySelector("#mobile-navigation").open && document.querySelector(\'#mobile-navigation a[href="/downloads/"]\').getAttribute("aria-current") === "page"');
  await tap('#mobile-navigation > summary');
  await tap('#mobile-navigation .account-link');
  await wait('location.pathname === "/account/" && document.querySelector("#account-username:enabled")');
  await check('document.querySelector("#mobile-navigation .account-link").getAttribute("aria-current")==="location"');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 320, height: 900, deviceScaleFactor: 1, mobile: true });
  await cdp('Emulation.setScriptExecutionDisabled', { value: true });
  try {
    await go('/register/', false);
    await check('!document.querySelector("#github-star-count").dataset.visible && getComputedStyle(document.querySelector(".github-mark")).display !== "none"');
    await tap('#mobile-navigation > summary');
    await check('document.querySelector("#mobile-navigation").open && document.querySelector(\'#mobile-navigation a[href="/downloads/"]\').getBoundingClientRect().height >= 44');
  } finally {
    await cdp('Emulation.setScriptExecutionDisabled', { value: false });
  }
  console.log(`Passed ${checks} header checks across all ${pages.length} pages, both themes, desktop/mobile boundaries, menu controls and no-JavaScript navigation. Fixtures only.`);
}
