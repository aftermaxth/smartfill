/**
 * Renders SmartFill's icons and its Chrome Web Store images.
 *
 *   npm run build && node store/make-assets.mjs
 *
 * Writes:
 *   smartfill/icons/icon{16,32,48,128}.png   (from icon-small.svg: 16, 48; icon.svg: 32, 128)
 *   store/store-icon-128.png                 store icon (96 px artwork, 16 px transparent padding)
 *   store/promo-small-440x280.png            small promo tile
 *   store/screenshot-{1..5}-*.png            1280x800 screenshots: the real panel on the test application
 *   store/marquee-1400x560.png               marquee promo tile (the store's banner)
 *   store/share-1200x630.png                 link-preview image for the demo site
 *
 * Store images are 24-bit PNGs without alpha, as the dashboard requires (the store icon keeps its transparency).
 *
 * Screenshots use the workbench build in smartfill/ with a fictional profile. The application is the
 * test fixture, served at careers.example.com; the "AI answers" come from a local stand-in for Gemini
 * (development builds accept a local test endpoint), so no real service is called.
 */
import { chromium } from 'playwright';
import http from 'node:http';
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const EXT = resolve(ROOT, 'smartfill');
const ICONS = resolve(EXT, 'icons');
const OUT = resolve(ROOT, 'store');

const browser = await chromium.launch();

/* ---------- icons ---------- */

async function renderSvg(svgFile, size, outFile) {
  const svg = readFileSync(resolve(ICONS, svgFile), 'utf8').replace(
    /width="\d+" height="\d+"/,
    `width="${size}" height="${size}" style="display:block"`
  );
  const p = await browser.newPage({ viewport: { width: size, height: size } });
  await p.setContent(`<!doctype html><body style="margin:0;background:transparent">${svg}</body>`);
  await p.screenshot({ path: outFile, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  await p.close();
}
for (const [svg, size] of [
  ['icon-small.svg', 16],
  ['icon.svg', 32],
  ['icon-small.svg', 48],
  ['icon.svg', 128],
]) {
  await renderSvg(svg, size, resolve(ICONS, `icon${size}.png`));
}
copyFileSync(resolve(ICONS, 'icon128.png'), resolve(OUT, 'store-icon-128.png'));
console.log('icons: smartfill/icons/icon{16,32,48,128}.png, store/store-icon-128.png');

/* ---------- small promo tile (440x280) ---------- */

const icon128 = readFileSync(resolve(ICONS, 'icon128.png')).toString('base64');
const BEVEL = 'box-shadow: inset -1px -1px #0a0a0a, inset 1px 1px #dfdfdf, inset -2px -2px #808080, inset 2px 2px #ffffff;';
{
  const p = await browser.newPage({ viewport: { width: 440, height: 280 } });
  await p.setContent(`<!doctype html>
<body style="margin:0;width:440px;height:280px;background:#008080;display:flex;align-items:center;justify-content:center;font-family:Tahoma,'Segoe UI',Arial,sans-serif">
  <div style="width:380px;background:#c0c0c0;padding:3px;${BEVEL}">
    <div style="display:flex;align-items:center;gap:6px;height:24px;padding:0 6px;background:linear-gradient(90deg,#000080,#1084d0);color:#fff;font-weight:700;font-size:15px">
      <img src="data:image/png;base64,${icon128}" width="18" height="18" style="image-rendering:pixelated">SmartFill
    </div>
    <div style="padding:16px 18px 18px">
      <div style="font-size:24px;font-weight:700;color:#000;line-height:1.15">Job applications,<br>filled in for you.</div>
      <div style="margin-top:8px;font-size:14px;color:#202020">Save your info once. Check every AI answer.<br>You press Submit, never SmartFill.</div>
      <div style="margin-top:14px;padding:9px 0;text-align:center;font-size:16px;font-weight:700;background:#c0c0c0;${BEVEL};outline:1px solid #000">Fill 11 answers</div>
    </div>
  </div>
</body>`);
  await p.screenshot({ path: resolve(OUT, 'promo-small-440x280.png') });
  await p.close();
}
console.log('promo tile: store/promo-small-440x280.png');

/* ---------- screenshots (1280x800: application 879 px + divider + panel 400 px) ---------- */

const fixture = readFileSync(resolve(ROOT, 'tests/fixtures/job-application.html'));
const gemini = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const input = String(JSON.parse(body).input ?? '');
    const m = /<untrusted_form_fields_[0-9a-f]+>\n([\s\S]*?)\n<\/untrusted_form_fields_/.exec(input);
    const matches = [];
    for (const f of JSON.parse(m ? m[1] : '[]')) {
      if (/skills/i.test(f.label)) matches.push({ fieldId: f.id, value: 'Python, C++, ROS, motion planning', confidence: 0.9 });
      if (/why do you want/i.test(f.label)) {
        matches.push({
          fieldId: f.id,
          value: "I've spent seven years making industrial software dependable, and Acme's warehouse robots are where that matters most.",
          confidence: 0.9,
        });
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify({ matches }) }] }] }));
  });
});
await new Promise((d) => gemini.listen(0, '127.0.0.1', d));

const ctx = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
await ctx.route('https://careers.example.com/**', (route) =>
  route.fulfill({ status: 200, contentType: 'text/html', body: fixture })
);
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = new URL(sw.url()).host;
// A port nothing listens on, so a chat link running for a real chat doesn't show up in the screenshots.
await sw.evaluate(() => chrome.storage.local.set({ linkPort: 47395 }));

const page = await ctx.newPage();
await page.setViewportSize({ width: 879, height: 800 });
await page.goto('https://careers.example.com/apply');
await page.bringToFront();
const panel = await ctx.newPage();
await panel.setViewportSize({ width: 400, height: 800 });
await panel.goto(`chrome-extension://${extId}/sidepanel.html`);
await panel.waitForSelector('.field-card');

const compose = async (name) => {
  // No focus rings, text cursors or hover effects in store images.
  for (const p of [page, panel]) {
    await p.mouse.move(0, 0);
    await p.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  }
  await panel.waitForTimeout(400);
  const left = (await page.screenshot()).toString('base64');
  const right = (await panel.screenshot()).toString('base64');
  const c = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await c.setContent(`<!doctype html><body style="margin:0;display:flex;width:1280px;height:800px">
    <img src="data:image/png;base64,${left}" style="display:block;width:879px;height:800px">
    <div style="width:1px;background:#5a5a5a"></div>
    <img src="data:image/png;base64,${right}" style="display:block;width:400px;height:800px"></body>`);
  await c.screenshot({ path: resolve(OUT, name) });
  await c.close();
  console.log(`screenshot: store/${name}`);
};
const goText = (re) =>
  panel.waitForFunction((src) => new RegExp(src).test(document.querySelector('#go')?.textContent || ''), re.source, {
    timeout: 15000,
  });
const settle = () => panel.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: 20000 });

// My info, filled in the way a person would (a fictional profile).
await panel.click('#info-btn');
const me = {
  firstName: 'Sam',
  lastName: 'Rivera',
  email: 'sam.rivera@example.com',
  phone: '201-555-0123',
  country: 'United States',
  city: 'Hoboken, NJ',
  linkedin: 'https://example.com/in/sam-rivera',
  currentCompany: 'Analytical Engines',
  currentTitle: 'Senior Software Engineer',
  yearsExperience: '7',
  salary: '$120,000',
  hearAbout: 'LinkedIn',
  coverLetter: 'Dear team, I build reliable systems and would love to bring that to Acme.',
};
for (const [k, v] of Object.entries(me)) await panel.fill(`#p-${k}`, v);
await panel.fill('#p-startDate', '2027-01-18');
await panel.selectOption('#p-workAuth', 'Yes');
await panel.selectOption('#p-relocate', 'Yes');
await panel.selectOption('#p-sponsorship', 'No');
await panel.evaluate(() => window.scrollTo(0, 0));
await compose('screenshot-5-my-info.png');

// A Gemini key (pointed at the local stand-in), then back to the application.
await panel.locator('#advanced').evaluate((d) => (d.open = true));
await panel.fill(
  '#cfg',
  JSON.stringify({ vars: {}, rules: [], ai: { apiKey: 'demo', model: 'gemini-3.8-flash', endpoint: `http://127.0.0.1:${gemini.address().port}/v1beta/interactions` } })
);
await panel.click('#save');
await panel.click('#done-btn');

// Step 1: fill, then go on to step 2.
await goText(/^Fill \d+ answers$/);
await panel.click('#go');
await settle();
await page.bringToFront();
await page.click('#next1');
await panel.bringToFront();
await goText(/^Fill 11 answers$/);
await compose('screenshot-1-ready.png');

// Fill, allow AI once, and the drafts wait for approval.
await panel.click('#go');
await goText(/^Allow AI$/);
await panel.click('#go');
await goText(/^Fill these 2 answers$/);
await compose('screenshot-2-check-ai.png');

// Approve, then the last step: only sensitive questions remain, for the user.
await panel.click('#go');
await settle();
await page.evaluate(() => window.scrollTo(0, 0));
await panel.getByText('Filled', { exact: true }).first().click();
await compose('screenshot-3-filled.png');
await page.bringToFront();
await page.click('#next2');
await panel.bringToFront();
await panel.waitForFunction(() => document.querySelectorAll('.field-card.left').length === 4, null, { timeout: 15000 });
await compose('screenshot-4-yours.png');

await ctx.close();

/* ---------- marquee banner (1400x560) and link-preview image (1200x630) ---------- */

const shot = (n) => readFileSync(resolve(OUT, n)).toString('base64');
const filledShot = shot('screenshot-3-filled.png');
const readyShot = shot('screenshot-1-ready.png');
async function banner(W, H, file) {
  const k = Math.min((H - 96) / 800, (W * 0.56 - 30) / 1200); // screenshot scale: fit the height and about half the width
  const crop = (b64, x, w) =>
    `<div style="width:${Math.round(w * k)}px;height:${Math.round(800 * k)}px;background:url(data:image/png;base64,${b64}) ${-Math.round(x * k)}px 0/${Math.round(1280 * k)}px ${Math.round(800 * k)}px no-repeat"></div>`;
  const win = (title, inner, icon) =>
    `<div style="background:#c0c0c0;padding:3px;${BEVEL}"><div style="display:flex;align-items:center;gap:6px;height:22px;padding:0 6px;background:linear-gradient(90deg,#000080,#1084d0);color:#fff;font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden">${icon ? `<img src="data:image/png;base64,${icon128}" width="16" height="16" style="image-rendering:pixelated">` : ''}${title}</div>${inner}</div>`;
  const p = await browser.newPage({ viewport: { width: W, height: H } });
  await p.setContent(`<!doctype html>
<body style="margin:0;width:${W}px;height:${H}px;background:#008080;font-family:Tahoma,'Segoe UI',Arial,sans-serif;display:flex;align-items:center;gap:${Math.round(W * 0.035)}px;padding:0 ${Math.round(W * 0.045)}px;box-sizing:border-box;overflow:hidden">
  <div style="flex:1;min-width:0">
    <div style="display:flex;align-items:center;gap:12px;color:#fff;font-weight:700;font-size:${Math.round(H * 0.05)}px;margin-bottom:${Math.round(H * 0.035)}px">
      <img src="data:image/png;base64,${icon128}" width="${Math.round(H * 0.1)}" height="${Math.round(H * 0.1)}" style="image-rendering:pixelated">SmartFill</div>
    <div style="color:#fff;font-weight:700;font-size:${Math.round(H * 0.095)}px;line-height:1.05;text-shadow:3px 3px 0 #004040">Job applications,<br>filled in for you.</div>
    <div style="margin-top:${Math.round(H * 0.045)}px;background:#c0c0c0;padding:${Math.round(H * 0.025)}px ${Math.round(H * 0.035)}px;${BEVEL};font-size:${Math.round(H * 0.034)}px;line-height:1.55;color:#000">
      <div>✔ Fills tricky dropdowns, dates and sliders</div>
      <div>✔ You approve every AI answer</div>
      <div>✔ Never submits, never fills sensitive questions</div>
    </div>
  </div>
  <div style="display:flex;gap:10px;align-items:flex-start;flex:none">
    ${win('careers.example.com', crop(filledShot, 0, 800))}
    ${win('SmartFill', crop(readyShot, 880, 400), true)}
  </div>
</body>`);
  await p.screenshot({ path: resolve(OUT, file) });
  await p.close();
  console.log(`banner: store/${file}`);
}
await banner(1400, 560, 'marquee-1400x560.png');
await banner(1200, 630, 'share-1200x630.png');

await browser.close();
gemini.close();

/* ---------- store/upload/: one copy per dashboard field, named after it, in the dashboard's order ---------- */

const UPLOAD = [
  ['store-icon-128.png', '1 Store icon (128x128).png'],
  ['screenshot-1-ready.png', '2 Screenshot 1 of 5 (1280x800).png'],
  ['screenshot-2-check-ai.png', '3 Screenshot 2 of 5 (1280x800).png'],
  ['screenshot-3-filled.png', '4 Screenshot 3 of 5 (1280x800).png'],
  ['screenshot-4-yours.png', '5 Screenshot 4 of 5 (1280x800).png'],
  ['screenshot-5-my-info.png', '6 Screenshot 5 of 5 (1280x800).png'],
  ['promo-small-440x280.png', '7 Small promo tile (440x280).png'],
  ['marquee-1400x560.png', '8 Marquee promo tile (1400x560).png'],
];
rmSync(resolve(OUT, 'upload'), { recursive: true, force: true });
mkdirSync(resolve(OUT, 'upload'));
for (const [from, to] of UPLOAD) copyFileSync(resolve(OUT, from), resolve(OUT, 'upload', to));
console.log('upload: store/upload/ (one file per dashboard field)');
