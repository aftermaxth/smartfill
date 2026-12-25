import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const LINK_PORT = Number(process.env.SMARTFILL_TEST_LINK_PORT || 47454);
if (LINK_PORT === 47321 || (LINK_PORT >= 47397 && LINK_PORT <= 47399)) {
  throw new Error(`Forbidden link port: ${LINK_PORT}`);
}

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const EXT_DIR = resolve(ROOT, 'smartfill');
const FIX_DIR = resolve(ROOT, 'tests/fixtures');
const ONLY = new Set(process.argv.slice(2));
const T0 = Date.now();
const pass = (what) => console.log(`[PASS] ${what} (${Math.round((Date.now() - T0) / 1000)}s)`);

function startServers() {
  let portB = 0;
  const srvB = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const name = u.pathname.replace(/^\//, '');
    if (/^hunt-[\w-]+\.html$/.test(name)) {
      try {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(readFileSync(resolve(FIX_DIR, name), 'utf8'));
        return;
      } catch { /* fall through */ }
    }
    res.writeHead(404).end();
  });

  const srvA = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const name = u.pathname.replace(/^\//, '');
    try {
      let html = readFileSync(resolve(FIX_DIR, name), 'utf8');
      html = html.replace(/__ORIGIN_B__/g, `http://127.0.0.1:${portB}`);
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(html);
    } catch {
      res.writeHead(404).end();
    }
  });

  return new Promise((done) => {
    srvB.listen(0, '127.0.0.1', () => {
      portB = srvB.address().port;
      srvA.listen(0, '127.0.0.1', () => {
        const portA = srvA.address().port;
        done({
          originA: `http://127.0.0.1:${portA}`,
          originB: `http://127.0.0.1:${portB}`,
          close: () => { srvA.close(); srvB.close(); },
        });
      });
    });
  });
}

const CHECKS = [
  {
    id: '7',
    title: 'Dates (masked MM/DD/YYYY, MM/YYYY, type=month, 3-select MDY, readonly calendar popup)',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-dates.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        rules: [],
        profile: {
          fullName: 'Ada Lovelace',
          startDate: '2027-05-18',
          endDate: '2027-08-09',
          eduStartDate: '2025-09-01',
          eduEndDate: '2029-05-15',
        },
      });
      await panel.locator('#scan').click();
      await panel.locator('.field-card').first().waitFor({ timeout: 5000 });
      await panel.locator('#go').click();
      await panel.waitForFunction(() => !/^Filling/.test(document.querySelector('#out')?.textContent || ''), null, { timeout: 10000 });
      await page.waitForTimeout(300);
      const got = await page.evaluate(() => ({
        maskedStart: document.getElementById('masked-start').value,
        maskedEndLabel: document.getElementById('masked-end-label').value,
        eduStartMyText: document.getElementById('edu-start-my-text').value,
        eduEndMonth: document.getElementById('edu-end-month').value,
        eduSm: document.getElementById('edu-sm').value,
        eduSy: document.getElementById('edu-sy').value,
        startM: document.getElementById('start-m').value,
        startD: document.getElementById('start-d').value,
        startY: document.getElementById('start-y').value,
        endM: document.getElementById('end-m').value,
        endD: document.getElementById('end-d').value,
        endY: document.getElementById('end-y').value,
        calStart: document.getElementById('cal-start').value,
        name: document.getElementById('name').value,
        submitted: window.__submitted,
      }));
      assert.deepEqual(got, {
        maskedStart: '05/18/2027',
        maskedEndLabel: '08/09/2027',
        eduStartMyText: '09/2025',
        eduEndMonth: '2029-05',
        eduSm: 'September',
        eduSy: '2025',
        startM: 'May',
        startD: '18',
        startY: '2027',
        endM: 'August',
        endD: '9',
        endY: '2027',
        calStart: '05/18/2027',
        name: 'Ada Lovelace',
        submitted: 0,
      });
    },
  },
];

async function run() {
  const { originA, originB, close } = await startServers();
  const errors = [];
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${EXT_DIR}`,
      `--load-extension=${EXT_DIR}`,
    ],
  });

  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 10000 });
    const extId = new URL(sw.url()).host;
    assert.ok(extId, 'Extension service worker did not start');
    await sw.evaluate((p) => chrome.storage.local.set({ linkPort: p }), LINK_PORT);

    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`page:${e.message}`));
    const panel = await ctx.newPage();
    panel.on('pageerror', (e) => errors.push(`panel:${e.message}`));

    const openAdvanced = async () => {
      if (await panel.locator('#view-info').isHidden()) await panel.locator('#info-btn').click();
      await panel.locator('#advanced').evaluate((d) => (d.open = true));
    };
    const backToMain = async () => {
      if (await panel.locator('#view-main').isHidden()) await panel.locator('#done-btn').click();
    };
    const setPanelConfig = async (cfg) => {
      await openAdvanced();
      await panel.locator('#cfg').fill(JSON.stringify(cfg, null, 2));
      await panel.locator('#save').click();
      await backToMain();
    };

    await page.goto(`${originA}/job-application.html`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await panel.goto(`chrome-extension://${extId}/sidepanel.html`);

    const selected = ONLY.size ? CHECKS.filter((c) => ONLY.has(c.id)) : CHECKS;
    assert.ok(selected.length > 0, `No hunt checks matched: ${[...ONLY].join(', ')}`);
    for (const check of selected) {
      await sw.evaluate(() => chrome.storage.local.remove('memory'));
      await check.run({ ctx, sw, page, panel, originA, originB, setPanelConfig });
      pass(`Item ${check.id}: ${check.title}`);
    }
    assert.deepEqual(errors, [], `Uncaught page errors:\n${errors.join('\n')}`);
    console.log(`\nALL ${selected.length} HUNT CHECK(S) PASSED!`);
  } finally {
    await ctx.close();
    close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
