import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const output = resolve(process.argv[2] || 'dist');
const base = process.env.VITE_BASE_PATH || '/';
const pages = JSON.parse(await readFile(new URL('../src/pages.json', import.meta.url), 'utf8'));
const routes = pages.map(page => page.file);
const bannerBytes = await readFile(resolve(output, 'images/brand/axichat_banner.png'));
const brand = 'https://axi.chat/images/brand/axichat_banner.png?v=' + createHash('sha256').update(bannerBytes).digest('hex').slice(0, 12);
const logoBytes = await readFile(resolve(output, 'images/brand/app_icon_source.png'));
const logo = 'https://axi.chat/images/brand/app_icon_source.png?v=' + createHash('sha256').update(logoBytes).digest('hex').slice(0, 12);
for (const route of routes) {
  const html = await readFile(resolve(output, route), 'utf8');
  assert(!html.includes('<!-- AXICHAT_'), `${route}: unresolved shared partial`);
  assert(!html.includes('%BASE_URL%'), `${route}: unresolved base path`);
  assert.equal((html.match(/<header\b/g) || []).length, 1, `${route}: shared header`);
  const header = html.match(/<header\b[\s\S]*?<\/header>/)?.[0] || '';
  for (const marker of ['aria-label="Main navigation"', 'aria-label="Mobile navigation"', 'id="github-link"', 'id="github-star-count"', 'data-theme-toggle', 'class="account-cta']) {
    assert(header.includes(marker), `${route}: shared header missing ${marker}`);
  }
  assert.equal((html.match(/<footer\b/g) || []).length, 1, `${route}: shared footer`);
  const themeScriptIndex = html.indexOf(`${base}theme.js?v=`);
  assert(themeScriptIndex >= 0, `${route}: shared theme initialization`);
  const themeColors = [...html.matchAll(/<meta\b[^>]*\bdata-theme-color="(light|dark)"[^>]*>/g)];
  assert.equal(themeColors.length, 2, `${route}: one theme color for each theme`);
  for (const theme of ['light', 'dark']) {
    const themeColor = themeColors.find(match => match[1] === theme);
    assert(themeColor && themeColor.index < themeScriptIndex,
      `${route}: ${theme} theme color must be parsed before theme initialization`);
  }
  const mainId = html.match(/<main\b[^>]*\bid="([^"]+)"/)?.[1];
  assert(mainId, `${route}: named main content`);
  assert(html.includes(`class="skip-link" href="#${mainId}"`), `${route}: keyboard shortcut to main content`);
  for (const marker of ['favicon-tab-16.png?v=', 'favicon-tab-32.png?v=',
    'apple-icon-180x180.png?v=', 'manifest.json?v=', 'site.css?v=']) {
    assert(html.includes(marker), `${route}: missing ${marker}`);
  }
  const tabIcons = [...html.matchAll(/<link\b[^>]*\brel="icon"[^>]*>/g)].map(match => match[0]);
  assert(tabIcons.length > 0 && tabIcons.every(icon => !/\bmedia=/.test(icon)),
    `${route}: tab icons must remain visible independently of browser theme`);
  assert(html.includes(`property="og:image" content="${brand}"`), `${route}: social image`);
  assert(html.includes(`name="twitter:image" content="${brand}"`), `${route}: Twitter image`);
  const structuredData = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .flatMap(match => JSON.parse(match[1]));
  const organizations = structuredData.filter(entry => entry['@type'] === 'Organization');
  assert.equal(organizations.length, 1, `${route}: one shared organization`);
  assert.equal(organizations[0].logo, logo, `${route}: canonical structured-data logo and cache key`);
  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, match => match.match(/^<script[^>]+src=/) ? match : '');
  for (const match of markup.matchAll(/(?:src|href|srcset)="([^"#]+)"/g)) {
    const value = match[1];
    if (/^(?:https?:|mailto:|data:|tel:)/.test(value)) continue;
    const url = new URL(value, `https://axi.chat${base}${route}`);
    let path = decodeURIComponent(url.pathname);
    if (base !== '/') {
      assert(path.startsWith(base), `${route}: escaped configured base: ${value}`);
      path = path.slice(base.length);
    } else path = path.slice(1);
    if (!path || path.endsWith('/')) path += 'index.html';
    const localFile = resolve(output, path);
    await access(localFile).catch(() => { throw new Error(`${route}: missing local asset ${value}`); });
    if (url.searchParams.has('v')) {
      const bytes = await readFile(localFile);
      assert.equal(url.searchParams.get('v'), createHash('sha256').update(bytes).digest('hex').slice(0, 12), `${route}: stale cache key for ${path}`);
    }
  }
}
const manifest = JSON.parse(await readFile(resolve(output, 'manifest.json'), 'utf8'));
for (const purpose of ['any', 'maskable']) for (const size of [192, 512]) {
  const icon = manifest.icons.find(icon => icon.purpose === purpose && icon.sizes === `${size}x${size}`);
  assert(icon, `manifest: missing ${purpose} ${size}`);
  const bytes = await readFile(resolve(output, icon.src.split('?')[0]));
  assert.equal(new URL(icon.src, 'https://axi.chat').searchParams.get('v'), createHash('sha256').update(bytes).digest('hex').slice(0, 12));
  assert.equal(bytes.readUInt32BE(16), size);
  assert.equal(bytes.readUInt32BE(20), size);
}
const provenance = JSON.parse(await readFile(resolve(output, 'images/brand/provenance.json'), 'utf8'));
assert(provenance.exports && Object.keys(provenance.exports).length >= 30, 'complete branding export inventory');
for (const [path, expected] of Object.entries(provenance.exports)) {
  const bytes = await readFile(resolve(output, path));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected.sha256, `stale branding export: ${path}`);
  if (expected.width) {
    assert.equal(bytes.readUInt32BE(16), expected.width, `${path}: PNG width`);
    assert.equal(bytes.readUInt32BE(20), expected.height, `${path}: PNG height`);
  }
}
assert.deepEqual(await readFile(resolve(output, 'images/brand/axichat_icon.png')), logoBytes,
  'compatibility icon must match the approved square export');
for (const size of [16, 32]) {
  const approved = await readFile(resolve(output, `favicon-${size}x${size}.png`));
  for (const name of [`favicon-tab-${size}.png`, `favicon-light-${size}.png`, `favicon-dark-${size}.png`]) {
    assert.deepEqual(await readFile(resolve(output, name)), approved,
      `${name}: tab and cached icon URLs must use the approved opaque small-size export`);
  }
}
assert.deepEqual(await readFile(resolve(output, 'favicon-tab.ico')), await readFile(resolve(output, 'favicon.ico')));
for (const [source, sha] of Object.entries(provenance.sha256)) {
  const name = source.split('/').at(-1);
  const target = source.startsWith('web/icons/') ? `icons/${name}` :
    name.startsWith('favicon-') ? name.replace('.png', 'x' + name.match(/\d+/)[0] + '.png') : `images/brand/${name}`;
  const bytes = await readFile(resolve(output, target));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, `brand export differs: ${source}`);
}
const plans = await readFile(resolve(output, 'plans/index.html'), 'utf8');
assert(plans.includes('catalog-packages') && plans.includes(`href="${base}billing/"`), 'plans: public catalog and upgrade destination');
assert(plans.includes('pricing-billing') && plans.includes('id="catalog-description"'), 'plans: shared billing region and catalog-derived feature list');
assert(plans.includes('data-package-label') && plans.indexOf('data-package-price') < plans.indexOf('data-package-name'), 'plans: billing labels and prices precede offer text');
assert(plans.includes('Upgrade to Axichat Pro') && plans.indexOf('pricing-actions') < plans.indexOf('pricing-disclosures'), 'plans: one Pro upgrade action precedes shared disclosures');
assert(!plans.includes('billing-form') && !plans.includes('name="password"'), 'plans: browsing does not require credentials');
assert(plans.includes('paid access continues'), 'plans: renewal and cancellation disclosure');
const billing = await readFile(resolve(output, 'billing/index.html'), 'utf8');
const signup = await readFile(resolve(output, 'register/index.html'), 'utf8');
assert(signup.includes('catalog-packages') && signup.includes('recovery-form') && signup.includes('hero-downloads'), 'signup: shared pricing, recovery, and downloads are included');
assert(!signup.includes('data-continue-free') && !/data-completion-downloads\s+hidden/.test(signup), 'signup: downloads do not require a separate free-account action');
assert(billing.includes('v0.9.0 or later') && billing.includes('id="purchase-panel"') && !billing.includes('compatible-client'), 'billing: compatibility guidance belongs to a new purchase without a checkbox');
assert(billing.includes('<h1>Manage billing</h1>') && billing.includes('billing-register'), 'billing: clear management title and registration action');
assert(billing.includes('billing-form') && billing.includes('management-link'), 'billing: account verification and subscription management');
const publicConfig = await readFile(resolve(output, 'config.js'), 'utf8');
assert(!/private.?key|signing.?secret|backend.?token/i.test(publicConfig), 'public config contains public values only');
for (const route of routes) {
  const html = await readFile(resolve(output, route), 'utf8');
  assert(html.includes('data-status-badge="https://status.axi.chat/badge"'), `${route}: theme-aware Better Stack widget`);
  assert(!html.includes('footer-status-link'), `${route}: no redundant status link`);
  assert(html.includes('class="footer-navigation"') && html.includes(`href="${base}billing/"`), `${route}: grouped footer with billing access`);
}
console.log(`Verified ${routes.length} pages, shared keyboard navigation, structured-data logos, local assets, ${Object.keys(provenance.exports).length} branding exports, and ordinary/maskable icons.`);
