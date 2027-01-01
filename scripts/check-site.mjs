import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const staging = args.includes('--staging');
const output = resolve(args.find(arg => arg !== '--staging') || 'dist');
const base = process.env.VITE_BASE_PATH || '/';
const pages = JSON.parse(await readFile(new URL('../src/pages.json', import.meta.url), 'utf8'));
const routes = pages.map(page => page.file);
const association = '.well-known/microsoft-identity-association.json';
assert.deepEqual(await readFile(resolve(output, association)), await readFile(new URL('../public/' + association, import.meta.url)),
  'Preserve the Microsoft publisher domain association in the built site');
const publicConfig = await readFile(resolve(output, 'config.js'), 'utf8');
const config = JSON.parse(publicConfig.slice(publicConfig.indexOf('=') + 1).replace(/;\s*$/, ''));
const headers = (await readFile(resolve(output, '_headers'), 'utf8')).replace(/\r\n?/g, '\n');
assert(headers.startsWith('/*\n'), 'Security headers apply to every path');
for (const rule of [
  "Content-Security-Policy: frame-ancestors 'none'", 'X-Frame-Options: DENY',
  'X-Content-Type-Options: nosniff', 'Strict-Transport-Security: max-age=31536000',
  'Referrer-Policy: no-referrer',
]) assert(headers.includes('  ' + rule + '\n'), 'Missing response header ' + rule);

function checkPolicy(html, route) {
  const meta = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"\s*\/>/);
  assert(meta && meta.index < html.search(/<(script|link|style)\b/), route + ': CSP must precede resource loading');
  const directives = meta[1].split('; ');
  for (const rule of [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'", "style-src-elem 'self'", "style-src-attr 'unsafe-inline'",
  ]) {
    assert(directives.includes(rule), route + ': missing ' + rule);
  }
  const verification = route === 'turnstile/index.html';
  const registration = route === 'register/index.html';
  const turnstile = 'https://challenges.cloudflare.com';
  const account = /^(?:account|recovery|storage)\//.test(route);
  const frames = verification ? [] : ['https://status.axi.chat/badge'];
  const connections = verification ? ["'self'"] : ["'self'", new URL(config.backendBaseUrl).origin];
  if (!account && !verification) connections.push('https://api.github.com');
  if (registration || verification) frames.push(turnstile);
  if (registration) {
    connections.push('https://api.pwnedpasswords.com', 'https://status.axi.chat');
    if (config.pollBaseUrl) connections.push(new URL(config.pollBaseUrl).origin);
  }
  const images = ["'self'"];
  if (route === 'donate/index.html') images.push('https://img.buymeacoffee.com', 'https://storage.ko-fi.com');
  for (const [name, sources] of Object.entries({ 'frame-src': frames, 'connect-src': connections, 'img-src': images })) {
    const actual = directives.find(rule => rule.startsWith(name + ' '))?.split(' ').slice(1);
    assert.deepEqual(actual?.sort(), sources.sort(), route + ': unexpected ' + name + ' sources');
  }
  const scripts = directives.find(rule => rule.startsWith('script-src '))?.split(' ').slice(1);
  const expected = ["'self'"];
  if (registration || verification) expected.push(turnstile);
  for (const [, attributes, code] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc=|type="application\/ld\+json"/i.test(attributes)) continue;
    expected.push("'sha256-" + createHash('sha256').update(code.replace(/\r\n?/g, '\n')).digest('base64') + "'");
  }
  assert.deepEqual(scripts, expected, route + ': script allowlist must match the final page');
}
const bannerBytes = await readFile(resolve(output, 'images/brand/axichat_banner.png'));
const brand = 'https://axi.chat/images/brand/axichat_banner.png?v=' + createHash('sha256').update(bannerBytes).digest('hex').slice(0, 12);
const logoBytes = await readFile(resolve(output, 'images/brand/app_icon_source.png'));
const logo = 'https://axi.chat/images/brand/app_icon_source.png?v=' + createHash('sha256').update(logoBytes).digest('hex').slice(0, 12);
const fonts = JSON.parse(await readFile(resolve(output, 'fonts/sources.json'), 'utf8'));
for (const name of ['AtkinsonHyperlegibleNext-roman.woff2', 'AtkinsonHyperlegible-Regular.woff2', 'AtkinsonHyperlegible-Bold.woff2']) {
  const bytes = await readFile(resolve(output, 'fonts', name));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), fonts[name].sha256, name + ': unexpected font file');
  await access(resolve(output, 'fonts', fonts[name].license));
}
for (const route of routes) {
  const html = await readFile(resolve(output, route), 'utf8');
  checkPolicy(html, route);
  if (/^(?:account|recovery|storage)\//.test(route)) {
    assert(!html.includes("challenges.cloudflare.com") && !html.includes("signup-password"), route + ": isolate registration");
    assert.equal((html.match(/type="password"/g) || []).length, 1, route + ": one sign-in");
    for (const id of ["login-form", "recovery-form", "workspace"]) assert(html.includes('id="' + id + '"'), route + ": missing " + id);
  }
  if (route === 'index.html' || route === 'register/index.html') {
    assert.match(html, /id="hero-downloads"[\s\S]*?<a href="[^"]*\/downloads\/"[^>]*>More downloads<\/a>[\s\S]*?verify checksums/, route + ': shared download links');
  }
  assert.match(html, /<html\b[^>]*data-landing-typeface="next"/, route + ': use Atkinson Hyperlegible Next');
  if (route === 'terms/index.html' || route === 'privacy/index.html') {
    assert(!/Draft updated|to be announced before publication|\[effective date/i.test(html), route + ': remove policy placeholders');
    assert(html.includes('Effective date: December 22, 2026'), route + ': specify when the policy takes effect');
  }
  assert(!/Axichat Pro\b|included access|free for now|free trial|subscription|pay\.rev\.cat|\/api\/billing\//i.test(html), route + ': obsolete offer');
  assert(!html.includes('<!-- AXICHAT_'), `${route}: unresolved shared partial`);
  assert(!html.includes('%BASE_URL%'), `${route}: unresolved base path`);
  if (route === 'turnstile/index.html') {
    assert(!/<(?:header|footer|iframe|form|input|a)\b|site\.js\?v=/.test(html), 'Verification must be isolated from navigation, credentials and the status badge');
    assert(html.includes('id="challenge"') && html.includes('id="retry"'), 'Verification challenge and retry control');
  } else {
    assert.equal((html.match(/<header\b/g) || []).length, 1, `${route}: shared header`);
    const header = html.match(/<header\b[\s\S]*?<\/header>/)?.[0] || '';
    for (const marker of ['aria-label="Main navigation"', 'aria-label="Mobile navigation"', 'id="github-link"', 'id="github-star-count"', 'data-theme-toggle', 'class="account-cta']) {
      assert(header.includes(marker), `${route}: shared header missing ${marker}`);
    }
    assert.equal((html.match(/<footer\b/g) || []).length, 1, `${route}: shared footer`);
    const footer = html.match(/<footer\b[\s\S]*?<\/footer>/)?.[0] || '';
    assert(footer.includes('class="footer-navigation"'), route + ': grouped footer');
    for (const path of ['plans/', 'billing/']) {
      assert(!(header + footer).includes('href="' + base + path), route + ': no retired navigation links');
    }
  }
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
  if (route !== 'turnstile/index.html') assert(html.includes(`class="skip-link" href="#${mainId}"`), `${route}: keyboard shortcut to main content`);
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
const sitemap = await readFile(resolve(output, 'sitemap.xml'), 'utf8');
for (const path of ['plans', 'pricing', 'billing']) {
  assert(!sitemap.includes('/' + path + '/'), path + ': retired URL in sitemap');
  await assert.rejects(access(resolve(output, path, 'index.html')), { code: 'ENOENT' });
}
const signup = await readFile(resolve(output, 'register/index.html'), 'utf8');
assert(!signup.includes('recovery-form') && signup.includes('account/security/') && !signup.includes('login-form') && signup.includes('sending from linked email accounts') && signup.includes('hero-downloads'), 'signup: recovery and downloads');
assert.equal((signup.match(/class="completion-step /g) || []).length, 2);
assert(!signup.includes('data-continue-free') && !/data-completion-downloads\s+hidden/.test(signup), 'signup: downloads do not require a separate free-account action');
assert.equal(config.environment, staging ? 'sandbox' : 'production', 'build must match the requested environment');
assert(!/private.?key|signing.?secret|backend.?token/i.test(publicConfig), 'public config contains public values only');
for (const route of routes) {
  const html = await readFile(resolve(output, route), 'utf8');
  const frames = html.match(/<iframe\b[^>]*>/gi) ?? [];
  if (route === 'turnstile/index.html') continue;
  assert.equal(frames.length, 1, route + ': only the service status badge may be embedded');
  const [badge] = frames;
  assert(badge.includes('data-status-badge="https://status.axi.chat/badge"') &&
    badge.includes('sandbox="allow-popups allow-popups-to-escape-sandbox"') &&
    badge.includes('referrerpolicy="no-referrer"') && badge.includes('credentialless'), route + ': isolated status badge');
  assert(!html.includes('footer-status-link'), `${route}: no redundant status link`);
}
console.log(`Verified ${routes.length} pages, shared keyboard navigation, structured-data logos, local assets, ${Object.keys(provenance.exports).length} branding exports, and ordinary/maskable icons.`);
