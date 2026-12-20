import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Track B uses port 47399 so it never collides with Track A (47398) or the live link (47321).
const LINK_PORT = Number(process.env.SMARTFILL_TEST_LINK_PORT || 47399);
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const EXT_DIR = resolve(ROOT, 'smartfill');
const FIX_DIR = resolve(ROOT, 'tests/fixtures');

// 100% synthetic test profile (RFC 2606 .test domain, 555-01xx number, invented institutions).
const SYNTHETIC_CONFIG = {
  vars: {},
  rules: [],
  profile: {
    firstName: 'Jordan',
    lastName: 'Vance',
    fullName: 'Jordan Vance',
    email: 'jordan.vance@cascadia-applicant.test',
    phone: '503-555-0194',
    phoneCountryCode: '+1',
    country: 'United States',
    city: 'Portland, OR',
    linkedin: 'https://linkedin.example.test/in/jordan-vance',
    website: 'https://jordan-vance.example.test',
    currentCompany: 'Cascade Instrumentation Lab',
    currentTitle: 'Undergraduate Research Assistant',
    yearsExperience: '2',
    salary: '$32/hr',
    startDate: '2027-05-24',
    endDate: '2027-08-20',
    workAuth: 'Yes',
    sponsorship: 'No',
    relocate: 'Yes',
    hearAbout: 'LinkedIn',
    coverLetter: 'I enjoy designing mechanical test fixtures and validating hardware prototypes.',
    school: 'Pacific Northwest Institute of Technology',
    degree: 'Bachelor of Science',
    major: 'Mechanical Engineering',
    gradYear: '2027',
    eduStartDate: '2023-09-01',
    eduEndDate: '2027-06-15',
  },
  answers: [
    { question: 'Are you 16 or older?', answer: 'Yes' },
  ],
  ai: {
    enabled: false,
    provider: 'gemini',
    apiKey: '',
    model: 'gemini-3.8-flash',
  },
};

const B2_CAP_HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Cap Test</title></head><body>
  <form>
    <label for="f-keep">Keep Focus</label><input id="f-keep" type="text">
    <label id="l-big">Big Combo</label>
    <div id="big-combo" role="combobox" aria-labelledby="l-big" aria-haspopup="listbox" tabindex="0">Select...</div>
    <label for="big-sel">Big Select</label>
    <select id="big-sel"><option value="">Select...</option></select>
  </form>
  <script>
    const bigSel = document.getElementById('big-sel');
    bigSel.add(new Option('This is a deliberately long option exceeding one hundred twenty characters to verify options are preserved whole without mid-word clipping', 'long_opt'));
    for (let i = 1; i <= 250; i++) bigSel.add(new Option('Option ' + i, 'opt_' + i));
    const bigCombo = document.getElementById('big-combo');
    let menu = null;
    const toggle = () => {
      if (menu) { menu.remove(); menu = null; return; }
      menu = document.createElement('div');
      menu.setAttribute('role', 'listbox');
      for (let i = 1; i <= 250; i++) {
        const o = document.createElement('div');
        o.setAttribute('role', 'option');
        o.textContent = 'Choice ' + i;
        o.addEventListener('click', () => { bigCombo.textContent = o.textContent; menu.remove(); menu = null; });
        menu.appendChild(o);
      }
      document.body.appendChild(menu);
    };
    bigCombo.addEventListener('click', toggle);
    bigCombo.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && !menu) toggle();
      if (e.key === 'Escape' && menu) { menu.remove(); menu = null; }
    });
    document.getElementById('f-keep').focus();
  </script>
</body></html>`;

function startFixtureServer() {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const name = u.pathname.replace(/^\//, '');
    if (name === '__b2_cap_test.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(B2_CAP_HTML);
      return;
    }
    if (!name || name.includes('..')) {
      res.writeHead(404).end();
      return;
    }
    try {
      const html = readFileSync(resolve(FIX_DIR, name), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((done) => {
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      done({
        origin: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((r) => {
            srv.closeAllConnections?.();
            srv.close(r);
          }),
      });
    });
  });
}

async function run() {
  const { origin, close } = await startFixtureServer();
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

    await panel.goto(`chrome-extension://${extId}/sidepanel.html`);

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

    await setPanelConfig(SYNTHETIC_CONFIG);

    const fixtures = ['greenhouse-style.html', 'eightfold-style.html'];
    const summary = [];

    const snapshots = {};

    for (const fixture of fixtures) {
      await page.goto(`${origin}/${fixture}`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length > 0, null, { timeout: 10000 });
      // Wait briefly for panel state to settle after scan.
      await panel.waitForTimeout(100);

      const rawScan = await sw.evaluate(async (targetUrl) => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((t) => t.url === targetUrl);
        if (!tab?.id) return null;
        return chrome.tabs.sendMessage(tab.id, { type: 'smartfill-scan' });
      }, `${origin}/${fixture}`);
      assert.ok(rawScan && Array.isArray(rawScan.fields), `${fixture}: failed to read raw ScanSnapshot`);
      snapshots[fixture] = rawScan;

      const questions = await panel.locator('.field-card').count();
      const goHidden = await panel.locator('#go').isHidden();
      const goText = goHidden ? '' : (await panel.locator('#go').textContent()) || '';
      const readyMatch = /^Fill (\d+) answer/.exec(goText.trim());
      const filledByRules = readyMatch ? Number(readyMatch[1]) : 0;

      let verified = 0;
      let failed = 0;
      let outText = '';
      if (filledByRules > 0) {
        await panel.locator('#go').click();
        await panel.waitForFunction(
          () => /VERIFIED \(\d+\)/.test(document.querySelector('#out')?.textContent || ''),
          null,
          { timeout: 15000 }
        );
        outText = (await panel.locator('#out').textContent()) || '';
        verified = Number(/VERIFIED \((\d+)\)/.exec(outText)?.[1] ?? 0);
        failed = Number(/FAILED \((\d+)\)/.exec(outText)?.[1] ?? 0);
      }

      const submitted = await page.evaluate(() => window.__submitted || 0);
      assert.equal(submitted, 0, `${fixture}: Submit button must never be pressed`);

      const cards = await panel.locator('.field-card').allInnerTexts();
      summary.push({ fixture, questions, filledByRules, verified, failed, outText, cards });
      console.log(
        `[PREFILL] ${fixture}: questions=${questions}, filled_by_rules=${filledByRules}, verified=${verified}, failed=${failed}`
      );
    }

    assert.equal(errors.length, 0, `Uncaught errors: ${errors.join('; ')}`);

    // B1 proof assertions: visible questions only (no ghost react-select rows, merged phone, file widgets, checkbox group)
    const ghFields = snapshots['greenhouse-style.html'].fields;
    assert.equal(ghFields.length, 23, `Expected 23 Greenhouse questions after B1, got ${ghFields.length}`);
    assert.ok(!ghFields.some((f) => /^Select\.\.\.|^input_\d+$/i.test(f.label)), 'No react-select ghost rows');
    assert.equal(ghFields.filter((f) => /phone/i.test(f.label)).length, 1, 'Intl-tel merged into 1 Phone question');
    assert.ok(ghFields.some((f) => /country/i.test(f.label) && !/phone/i.test(f.label)), 'Separate Country field kept');
    assert.equal(ghFields.find((f) => /resume/i.test(f.label))?.kind, 'file', 'Resume widget is kind=file');
    assert.equal(ghFields.find((f) => /cover letter/i.test(f.label))?.kind, 'file', 'Cover Letter widget is kind=file');
    const availField = ghFields.find((f) => /available for/i.test(f.label));
    assert.equal(availField?.kind, 'choice', 'Checkbox group is 1 choice question');
    assert.deepEqual(availField?.options, ['5/24 - 8/20', '6/14 - 9/10', '7/05 - 9/24']);

    const efFields = snapshots['eightfold-style.html'].fields;
    const efResume = efFields.find((f) => /resume/i.test(f.label));
    assert.equal(efResume?.kind, 'file', 'Eightfold Resume widget is kind=file');
    assert.ok(!efResume?.label.includes('▾'), 'Resume label has no caret noise from other fields');
    const efLong = efFields.find((f) => /export-control/i.test(f.label));
    assert.ok(efLong && efLong.label.length > 350, `Expected >350 char question intact, got length ${efLong?.label.length}`);
    assert.ok(
      efLong?.label.includes('acknowledge this on-site requirement?'),
      `B6 long question must come through complete, got: ${efLong?.label}`
    );

    // B2 proof assertions: every custom dropdown reports options without mutating values or leaving menus open
    for (const [fixName, fList] of Object.entries(snapshots)) {
      const combos = fList.fields.filter((f) => f.kind === 'combo');
      assert.ok(combos.length > 0, `${fixName}: expected custom combos`);
      for (const c of combos) {
        assert.ok(Array.isArray(c.options) && c.options.length > 0, `${fixName} "${c.label}" missing options`);
        assert.equal(c.value, '', `${fixName} "${c.label}" must not change value during scan`);
        assert.equal(c.optionsComplete, undefined, `${fixName} "${c.label}" under 200 options omits optionsComplete`);
      }
    }
    const ghCountry = ghFields.find((f) => /country/i.test(f.label));
    assert.ok(ghCountry?.options?.includes('United States') && ghCountry?.options?.includes('Finland'));

    // B2 focus restoration + 200-option cap (optionsComplete: false)
    await page.goto(`${origin}/__b2_cap_test.html`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await page.locator('#f-keep').focus();
    await panel.locator('#scan').click();
    await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Big Combo'), null, { timeout: 10000 });
    const capScan = await sw.evaluate(async (targetUrl) => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((t) => t.url === targetUrl);
      if (!tab?.id) return null;
      return chrome.tabs.sendMessage(tab.id, { type: 'smartfill-scan' });
    }, `${origin}/__b2_cap_test.html`);
    const capCombo = capScan.fields.find((f) => /Big Combo/i.test(f.label));
    const capSelect = capScan.fields.find((f) => /Big Select/i.test(f.label));
    assert.equal(capCombo?.options?.length, 200, 'Custom combo options capped at 200');
    assert.equal(capCombo?.optionsComplete, false, 'Custom combo sets optionsComplete=false when capped');
    assert.equal(capCombo?.value, '', 'Custom combo did not select any option during scan');
    assert.equal(capSelect?.options?.length, 200, 'Select options capped at 200');
    assert.equal(capSelect?.optionsComplete, false, 'Select sets optionsComplete=false when capped');
    assert.ok(
      capSelect?.options?.[0]?.endsWith('without mid-word clipping'),
      `B6 long option (>120 chars) must stay whole, got: ${capSelect?.options?.[0]}`
    );
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'f-keep', 'Focus restored after B2 scan');
    assert.equal(await page.locator('[role="listbox"]').count(), 0, 'Probed listbox closed cleanly');

    // B3 proof assertions: exact > unique word-bounded start > ambiguous failure with candidates
    await page.goto(`${origin}/eightfold-style.html`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await panel.locator('#scan').click();
    await panel.waitForFunction(() => (document.querySelector('#go')?.textContent || '').startsWith('Fill '), null, { timeout: 10000 });
    await panel.locator('#go').click();
    await panel.waitForFunction(() => /VERIFIED \(\d+\)/.test(document.querySelector('#out')?.textContent || ''), null, { timeout: 10000 });
    assert.equal(await page.locator('#ef-sponsor').inputValue(), 'No, I do not require sponsorship', 'B3 word-bounded start picks No option over Not applicable');
    assert.equal(await page.locator('#ef-age16').inputValue(), 'Yes', 'B3 exact match picks Yes over Yes, I am 16 or older');
    // Ambiguous "Yes" on ef-prior via smartfill-apply must fail with candidate options and keep input empty
    const efPriorField = efFields.find((f) => /previously worked/i.test(f.label));
    assert.ok(efPriorField, 'ef-prior field found');
    const ambigApply = await sw.evaluate(
      async ({ targetUrl, rawFieldId }) => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((t) => t.url === targetUrl);
        return chrome.tabs.sendMessage(tab.id, {
          type: 'smartfill-apply',
          payload: {
            items: [{ fieldId: rawFieldId, value: 'Yes', source: 'rule', confidence: 1 }],
            overwrite: true,
            dryRun: false,
          },
        });
      },
      { targetUrl: `${origin}/eightfold-style.html`, rawFieldId: efPriorField.id }
    );
    const priorRes = ambigApply.outcomes.find((o) => o.id === efPriorField.id);
    assert.equal(priorRes?.status, 'failed', 'Ambiguous match must fail');
    assert.ok(
      priorRes?.reason?.includes('Yes, as a direct employee') && priorRes?.reason?.includes('Yes, as a contractor or vendor'),
      `Ambiguous reason must list candidates, got: ${priorRes?.reason}`
    );
    assert.equal(await page.locator('#ef-prior').inputValue(), '', 'Ambiguous match must leave field empty');

    // B4 proof assertions on greenhouse-style.html: education dates, availability checkbox, phone country switch
    await page.goto(`${origin}/greenhouse-style.html`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await panel.locator('#scan').click();
    await panel.waitForFunction(() => (document.querySelector('#go')?.textContent || '').startsWith('Fill '), null, { timeout: 10000 });
    await panel.locator('#go').click();
    await panel.waitForFunction(() => /VERIFIED \(\d+\)/.test(document.querySelector('#out')?.textContent || ''), null, { timeout: 15000 });
    assert.equal(await page.locator('#edu_start_month').getAttribute('data-selected'), 'September');
    assert.equal(await page.locator('#edu_start_year').inputValue(), '2023');
    assert.equal(await page.locator('#edu_end_month').getAttribute('data-selected'), 'June');
    assert.equal(await page.locator('#edu_end_year').inputValue(), '2027');
    const availChecked = await page.locator('input[name="avail_window"]:checked').allInnerTexts();
    const availVals = await page.locator('input[name="avail_window"]:checked').evaluateAll((els) => els.map((e) => e.value));
    assert.deepEqual(availVals, ['5/24 - 8/20'], 'Availability checkbox selects only the matching date range');
    assert.equal(availChecked.length, 1);

    // Also verify intl-tel phone country code switching when profile has UK (+44)
    await page.goto(`${origin}/greenhouse-style.html`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await setPanelConfig({
      ...SYNTHETIC_CONFIG,
      profile: {
        ...SYNTHETIC_CONFIG.profile,
        country: 'United Kingdom',
        phoneCountryCode: '+44',
        phone: '20-7946-0958',
      },
    });
    await panel.locator('#scan').click();
    await panel.waitForFunction(() => (document.querySelector('#go')?.textContent || '').startsWith('Fill '), null, { timeout: 10000 });
    await panel.locator('#go').click();
    await panel.waitForFunction(() => /VERIFIED \(\d+\)/.test(document.querySelector('#out')?.textContent || ''), null, { timeout: 15000 });
    assert.equal(await page.locator('#phone_country_btn').getAttribute('data-dial-code'), '+44', 'intl-tel switches country picker to +44');
    assert.equal(await page.locator('#phone').inputValue(), '20-7946-0958', 'local phone number fills cleanly without +44 prefix duplication');

    if (process.env.PREFILL_VERBOSE === '1') {
      for (const s of summary) {
        console.log(`\n--- ${s.fixture} (${s.outText.trim()}) ---`);
        for (const c of s.cards) console.log('  *', c.replace(/\s+/g, ' ').trim());
      }
    }
  } finally {
    await ctx.close();
    await close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
