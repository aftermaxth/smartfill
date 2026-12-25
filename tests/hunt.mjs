import { spawn } from 'node:child_process';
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
    id: '1',
    title: 'Shared name radios and checkboxes across fieldsets, role=group, and plain divs',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-shared-name.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        rules: [
          { match: 'relocate to boston', value: 'Yes' },
          { match: 'travel up to 20', value: 'Yes' },
          { match: 'experience with typescript', value: 'Yes' },
          { match: 'experience with rust', value: 'Yes' },
          { match: 'which office locations', value: 'Boston' },
          { match: 'which team tracks', value: 'Frontend' },
          { match: 'morning interviews', value: 'Yes' },
          { match: 'require sponsorship', value: 'No' },
          { match: 'authorized to work', value: 'Yes' },
          { match: 'start in may 2027', value: 'Yes' },
          { match: 'currently enrolled', value: 'No' },
        ],
      });
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 12, null, { timeout: 8000 });
      await panel.locator('#go').click();
      await page.waitForFunction(() => document.querySelector('#f2-no')?.checked, null, { timeout: 8000 });
      await page.waitForTimeout(200);
      const dom = await page.evaluate(() => ({
        checked: [...document.querySelectorAll('input:checked')].map((x) => x.id).sort(),
        aria: [...document.querySelectorAll('[role=radio][aria-checked="true"]')].map((x) => x.id).sort(),
        sub: window.__submitted,
      }));
      assert.deepEqual(dom.checked, ['cb-relocate', 'cb-rust', 'cb-travel', 'cb-ts', 'f1-yes', 'f2-no', 'fs-am', 'loc-bos', 'team-web']);
      assert.deepEqual(dom.aria, ['rg-auth-yes', 'rg-visa-no']);
      assert.equal(dom.sub, 0);
    },
  },
  {
    id: '2',
    title: 'Required marks via class, aria-describedby, CSS ::after, and (required) hints',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-required-marks.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({ vars: {}, rules: [] });
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 10, null, { timeout: 8000 });
      const reqs = await panel.evaluate(() =>
        Object.fromEntries([...document.querySelectorAll('.field-card')].map((c) => [
          c.querySelector('.field-label')?.textContent?.trim(),
          Boolean(c.querySelector('.req')),
        ]))
      );
      for (const lbl of ['Preferred name', 'Current title', 'Portfolio URL', 'LinkedIn profile', 'GitHub username', 'Favorite technical project', 'City']) {
        assert.equal(reqs[lbl], true, `expected required for "${lbl}", got ${JSON.stringify(reqs)}`);
      }
      const availKey = Object.keys(reqs).find((k) => k.startsWith('Expected availability'));
      assert.ok(availKey && reqs[availKey] === true, `expected required for Expected availability, got ${JSON.stringify(reqs)}`);
      assert.equal(reqs['Middle name'], false, 'Middle name is "Not required."');
      assert.equal(reqs['Personal blog'], false, 'Personal blog is "(optional)"');
    },
  },
  {
    id: '3',
    title: 'Portal dropdown mounted on document.body while another listbox stays open',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-portal-dropdown.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        rules: [
          { match: 'sponsorship', value: 'No' },
          { match: 'country', value: 'United States' },
          { match: 'how did you hear', value: 'LinkedIn' },
        ],
        profile: { fullName: 'Ada Lovelace' },
      });
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length >= 5, null, { timeout: 10000 });
      await panel.locator('#go').click();
      await page.waitForFunction(() => document.querySelector('#source')?.dataset.picked, null, { timeout: 15000 });
      await page.waitForTimeout(300);
      const got = await page.evaluate(() => ({
        fullName: document.querySelector('#full-name').value,
        prevEmpPicked: document.querySelector('#prev-emp').dataset.picked || '',
        prevEmpText: document.querySelector('#prev-emp').textContent.trim(),
        countryPicked: document.querySelector('#country').dataset.picked || '',
        sponsorPicked: document.querySelector('#sponsor').dataset.picked || '',
        sourcePicked: document.querySelector('#source').dataset.picked || '',
      }));
      assert.deepEqual(got, {
        fullName: 'Ada Lovelace',
        prevEmpPicked: '',
        prevEmpText: 'Select...',
        countryPicked: 'United States',
        sponsorPicked: 'No',
        sourcePicked: 'LinkedIn',
      });
    },
  },
  {
    id: '4',
    title: 'Async comboboxes (late replies, status notices in options, out-of-order responses)',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-async-combobox.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        rules: [
          { match: 'current company', value: 'Analytical Engines Ltd' },
          { match: 'major', value: 'Computer Science' },
          { match: 'location', value: 'Hoboken, NJ' },
        ],
        profile: { school: 'Stevens Institute of Technology' },
      });
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length >= 4, null, { timeout: 10000 });
      await panel.locator('#go').click();
      await page.waitForFunction(
        () => ['#school', '#company', '#major', '#city'].every((s) => document.querySelector(s)?.dataset.picked),
        null,
        { timeout: 20000 }
      );
      const got = await page.evaluate(() => ({
        schoolPicked: document.querySelector('#school').dataset.picked || '',
        schoolVal: document.querySelector('#school-val').textContent.trim(),
        companyPicked: document.querySelector('#company').dataset.picked || '',
        majorPicked: document.querySelector('#major').dataset.picked || '',
        cityPicked: document.querySelector('#city').dataset.picked || '',
      }));
      assert.deepEqual(got, {
        schoolPicked: 'Stevens Institute of Technology',
        schoolVal: 'Stevens Institute of Technology',
        companyPicked: 'Analytical Engines Ltd',
        majorPicked: 'Computer Science',
        cityPicked: 'Hoboken, New Jersey, United States',
      });
    },
  },
  {
    id: '5',
    title: 'Virtualized long dropdown lists (240 items, windowed DOM, searchable and non-searchable)',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-virtual-list.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        rules: [{ match: 'residence country', value: 'United States' }],
        profile: { country: 'United States', school: 'Stevens Institute of Technology' },
      });
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length >= 3, null, { timeout: 10000 });
      await panel.locator('#go').click();
      await page.waitForFunction(
        () => ['#country-ns', '#country-s', '#school-v'].every((s) => document.querySelector(s)?.dataset.picked),
        null,
        { timeout: 20000 }
      );
      const got = await page.evaluate(() => ({
        countryNsPicked: document.querySelector('#country-ns').dataset.picked || '',
        countrySPicked: document.querySelector('#country-s').dataset.picked || '',
        schoolVPicked: document.querySelector('#school-v').dataset.picked || '',
      }));
      assert.deepEqual(got, {
        countryNsPicked: 'United States',
        countrySPicked: 'United States',
        schoolVPicked: 'Stevens Institute of Technology',
      });
    },
  },
  {
    id: '6',
    title: 'Form that redraws and re-keys DOM on every input/change',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-redraw-form.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        rules: [{ match: 'authorized to work', value: 'Yes' }],
        profile: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', phone: '201-555-0142', country: 'United States' },
      });
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length >= 6, null, { timeout: 10000 });
      await panel.locator('#go').click();
      await page.waitForFunction(() => document.querySelector('input[name="workAuth"]:checked')?.value === 'Yes', null, { timeout: 10000 });
      await page.waitForTimeout(300);
      const got = await page.evaluate(() => ({
        firstName: document.querySelector('input[name="firstName"]')?.value || '',
        lastName: document.querySelector('input[name="lastName"]')?.value || '',
        email: document.querySelector('input[name="email"]')?.value || '',
        phone: document.querySelector('input[name="phone"]')?.value || '',
        country: document.querySelector('select[name="country"]')?.value || '',
        workAuth: document.querySelector('input[name="workAuth"]:checked')?.value || '',
      }));
      assert.deepEqual(got, {
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        phone: '201-555-0142',
        country: 'US',
        workAuth: 'Yes',
      });
    },
  },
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
  {
    id: '8',
    title: 'Phone with country dial-code dropdown (no duplicate +1/+44, select switching, .form-group)',
    async run({ page, panel, originA, setPanelConfig }) {
      for (const [profile, wantDial, wantPhoneNoCC] of [
        [{ fullName: 'Ada Lovelace', country: 'United States', phone: '+12015550199' }, '+1', '2015550199'],
        [{ fullName: 'Ada Lovelace', country: 'United States', phone: '12015550199' }, '+1', '2015550199'],
        [{ fullName: 'Ada Lovelace', country: 'United Kingdom', phone: '+44-20-7946-0958' }, '+44', '20-7946-0958'],
        [{ fullName: 'Ada Lovelace', country: 'United Kingdom', phone: '020 7946 0958' }, '+44', '020 7946 0958'],
      ]) {
        await page.goto(`${originA}/hunt-phone-dial.html`, { waitUntil: 'domcontentloaded' });
        await page.bringToFront();
        await setPanelConfig({ vars: {}, rules: [], profile });
        await panel.locator('#scan').click();
        await panel.waitForFunction(() => document.querySelectorAll('.field-card').length >= 5 && !document.querySelector('#go')?.hidden);
        await panel.locator('#go').click();
        await panel.waitForFunction(() => !/^Filling/.test(document.querySelector('#out')?.textContent || ''), null, { timeout: 10000 });
        await page.waitForTimeout(150);
        const got = await page.evaluate(() => ({
          itiDial: document.getElementById('iti-dial').textContent.trim(),
          itiPhone: document.getElementById('iti-phone').value,
          selDial: document.getElementById('sel-dial').value,
          selPhone: document.getElementById('sel-phone').value,
          plainDial: document.getElementById('plain-dial').value,
          plainPhone: document.getElementById('plain-phone').value,
          customDial: document.getElementById('plain-custom-dial').textContent.trim(),
          customPhone: document.getElementById('plain-custom-phone').value,
          submitted: window.__submitted,
        }));
        const digits = (s) => s.replace(/\D/g, '');
        for (const [k, dial, phone] of [['iti', got.itiDial, got.itiPhone], ['sel', got.selDial, got.selPhone], ['plain', got.plainDial, got.plainPhone], ['custom', got.customDial, got.customPhone]]) {
          assert.ok(dial.includes(wantDial), `${k} dial expected ${wantDial}, got ${dial}`);
          assert.ok(!phone.trim().startsWith('+'), `${k} phone must not repeat dial code: ${phone}`);
          assert.equal(digits(phone), digits(wantPhoneNoCC), `${k} phone expected ${wantPhoneNoCC}, got ${phone}`);
        }
        assert.equal(got.submitted, 0);
      }
    },
  },
  {
    id: '9',
    title: 'Add-another education and work blocks do not duplicate first block answers',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-add-another.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        rules: [],
        profile: {
          fullName: 'Ada Lovelace',
          school: 'Stevens Institute of Technology',
          degree: "Bachelor's",
          major: 'Computer Science',
          eduStartDate: '2025-09-01',
          eduEndDate: '2029-05-15',
          currentCompany: 'Analytical Engines',
          currentTitle: 'Software Engineer',
          startDate: '2027-05-18',
        },
      });
      await page.locator('#add-edu').click();
      await page.locator('#add-work').click();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length >= 16);
      await panel.locator('#go').click();
      await panel.waitForFunction(() => !/^Filling/.test(document.querySelector('#out')?.textContent || ''), null, { timeout: 10000 });
      await page.waitForTimeout(200);
      const got = await page.evaluate(() => ({
        name: document.getElementById('name').value,
        edu: [...document.querySelectorAll('.edu-block')].map((b) => ({
          school: b.querySelector('[data-f="school"]').value,
          degree: b.querySelector('[data-f="degree"]').value,
          major: b.querySelector('[data-f="major"]').value,
          start: b.querySelector('[data-f="start"]').value,
          end: b.querySelector('[data-f="end"]').value,
        })),
        work: [...document.querySelectorAll('.work-block')].map((b) => ({
          company: b.querySelector('[data-f="company"]').value,
          title: b.querySelector('[data-f="title"]').value,
          start: b.querySelector('[data-f="start"]').value,
        })),
        submitted: window.__submitted,
      }));
      assert.equal(got.name, 'Ada Lovelace');
      assert.equal(got.edu[0].school, 'Stevens Institute of Technology');
      assert.equal(got.edu[0].degree, "Bachelor's");
      assert.equal(got.edu[0].major, 'Computer Science');
      assert.equal(got.edu[0].start, '2025-09-01');
      assert.deepEqual(got.edu[1], { school: '', degree: '', major: '', start: '', end: '' }, 'second education block must not copy first');
      assert.equal(got.work[0].company, 'Analytical Engines');
      assert.equal(got.work[0].title, 'Software Engineer');
      assert.deepEqual(got.work[1], { company: '', title: '', start: '' }, 'second work block must not copy first');
      assert.equal(got.submitted, 0);
    },
  },
  {
    id: '10',
    title: 'Conditional follow-ups (dynamic reveal and trailing if yes / if Other) stay empty',
    async run({ page, panel, originA, setPanelConfig }) {
      for (const [profile, expectSpon, expectSource, expectDegree, expectDynVisible] of [
        [{ fullName: 'Ada Lovelace', sponsorship: 'No', hearAbout: 'LinkedIn', degree: 'B.S.' }, 'No', 'LinkedIn', 'B.S.', false],
        [{ fullName: 'Ada Lovelace', sponsorship: 'Yes', hearAbout: 'Other', degree: 'Other' }, 'Yes', 'Other', 'Other', true],
      ]) {
        await page.goto(`${originA}/hunt-conditional-followup.html`, { waitUntil: 'domcontentloaded' });
        await page.bringToFront();
        await setPanelConfig({ vars: {}, rules: [], profile });
        await panel.locator('#scan').click();
        await panel.waitForFunction(() => document.querySelectorAll('.field-card').length >= 7);
        await panel.locator('#go').click();
        await panel.waitForFunction(() => !/^Filling/.test(document.querySelector('#out')?.textContent || ''), null, { timeout: 10000 });
        await page.waitForTimeout(200);
        const got = await page.evaluate(() => ({
          spon: document.querySelector('input[name="sponsorship"]:checked')?.value || '',
          sponExplain: document.getElementById('spon-explain').value,
          sponExplainHidden: document.getElementById('spon-followup-wrap').hidden,
          sponDetails: document.getElementById('spon-details').value,
          source: document.getElementById('source').value,
          sourceOther: document.getElementById('source-other').value,
          sourceOtherHidden: document.getElementById('source-other-wrap').hidden,
          sourceOtherTrail: document.getElementById('source-other-trail').value,
          degree: document.getElementById('degree').value,
          degreeOther: document.getElementById('degree-other').value,
          submitted: window.__submitted,
        }));
        assert.equal(got.spon, expectSpon);
        assert.equal(got.sponExplainHidden, !expectDynVisible);
        assert.equal(got.sponExplain, '');
        assert.equal(got.sponDetails, '', 'conditional "if yes" follow-up must stay empty');
        assert.equal(got.source, expectSource);
        assert.equal(got.sourceOtherHidden, !expectDynVisible);
        assert.equal(got.sourceOther, '');
        assert.equal(got.sourceOtherTrail, '', 'conditional "if Other" follow-up must stay empty');
        assert.equal(got.degree, expectDegree);
        assert.equal(got.degreeOther, '', 'degree "if Other" follow-up must stay empty');
        assert.equal(got.submitted, 0);
      }
    },
  },
  {
    id: '11',
    title: 'Cookie notice, chat bubble, and sign-in modal opening mid-fill do not hijack the form',
    async run({ page, panel, originA, setPanelConfig }) {
      const cfg = {
        vars: {},
        rules: [],
        profile: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', phone: '555-123-4567', school: 'Stevens Institute of Technology' },
      };
      await setPanelConfig(cfg);
      for (const mode of ['chat', 'cookie', 'signin']) {
        await page.goto(`${originA}/hunt-overlay-midway.html?mode=${mode}&when=manual`, { waitUntil: 'domcontentloaded' });
        await page.bringToFront();
        await panel.locator('#scan').click();
        await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 5);
        await page.evaluate(() => window.__openOverlay());
        await page.waitForTimeout(300);
        await panel.locator('#go').click();
        await page.waitForFunction(() => document.getElementById('school')?.value === 'Stevens Institute of Technology', null, { timeout: 10000 });
        const got = await page.evaluate(() => ({
          fn: document.getElementById('fn').value,
          ln: document.getElementById('ln').value,
          email: document.getElementById('email').value,
          phone: document.getElementById('phone').value,
          school: document.getElementById('school').value,
          chatEmail: document.getElementById('chat-email').value,
          chatMsg: document.getElementById('chat-msg').value,
          cookieSearch: document.getElementById('cookie-search').value,
          cookieAnalytics: document.getElementById('cookie-analytics').checked,
          signinEmail: document.getElementById('signin-email').value,
          signinPass: document.getElementById('signin-pass').value,
          submitted: Boolean(window.__submitted),
        }));
        assert.deepEqual(got, {
          fn: 'Ada', ln: 'Lovelace', email: 'ada@example.com', phone: '555-123-4567', school: 'Stevens Institute of Technology',
          chatEmail: '', chatMsg: '', cookieSearch: '', cookieAnalytics: false, signinEmail: '', signinPass: '', submitted: false,
        }, `mode=${mode}`);
      }
      await page.goto(`${originA}/hunt-overlay-midway.html?mode=chat&when=change`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 5);
      await panel.locator('#go').click();
      await page.waitForFunction(() => document.getElementById('school')?.value === 'Stevens Institute of Technology', null, { timeout: 10000 });
      await page.waitForTimeout(200);
      assert.equal(await panel.locator('.field-card').count(), 5);
      assert.equal(await page.locator('#chat-email').inputValue(), '');
      assert.equal(await page.locator('#school').inputValue(), 'Stevens Institute of Technology');
      assert.equal(await page.evaluate(() => Boolean(window.__submitted)), false);
    },
  },
  {
    id: '12',
    title: 'Iframe replaced between scan/go and mid-fill reload inside same/cross frames',
    async run({ page, panel, originA, setPanelConfig }) {
      await setPanelConfig({
        vars: {},
        rules: [],
        profile: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', phone: '555-123-4567', school: 'Stevens Institute of Technology' },
      });
      await page.goto(`${originA}/hunt-frame-reload.html`, { waitUntil: 'load' });
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 5);
      await page.evaluate(() => window.__replaceSameIframe());
      await page.waitForTimeout(400);
      await panel.locator('#go').click();
      await page.waitForFunction(
        () => {
          const same = [...document.querySelectorAll('iframe')].find((f) => f.src.includes('kind=same'));
          return Boolean(same?.contentDocument?.getElementById('child-email')?.value === 'ada@example.com');
        },
        null,
        { timeout: 10000 }
      );
      const sameAfterReplace = await page.frames().find((f) => f.url().includes('kind=same')).evaluate(() => ({
        ln: document.getElementById('child-ln')?.value,
        email: document.getElementById('child-email')?.value,
      }));
      assert.equal(await page.locator('#parent-fn').inputValue(), 'Ada');
      assert.deepEqual(sameAfterReplace, { ln: 'Lovelace', email: 'ada@example.com' });
      const crossAfterReplace = await page.frames().find((f) => f.url().includes('kind=cross')).evaluate(() => ({
        phone: document.getElementById('cross-phone')?.value,
        school: document.getElementById('cross-school')?.value,
      }));
      assert.deepEqual(crossAfterReplace, { phone: '555-123-4567', school: 'Stevens Institute of Technology' });

      await page.goto(`${originA}/hunt-frame-reload.html?mode=midfill`, { waitUntil: 'load' });
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 5);
      await panel.locator('#go').click();
      await page.waitForTimeout(1500);
      assert.deepEqual(await page.frames().find((f) => f.url().includes('kind=same')).evaluate(() => ({
        ln: document.getElementById('child-ln')?.value,
        email: document.getElementById('child-email')?.value,
      })), { ln: 'Lovelace', email: 'ada@example.com' });
      assert.deepEqual(await page.frames().find((f) => f.url().includes('kind=cross')).evaluate(() => ({
        phone: document.getElementById('cross-phone')?.value,
        school: document.getElementById('cross-school')?.value,
      })), { phone: '555-123-4567', school: 'Stevens Institute of Technology' });
    },
  },
  {
    id: '13',
    title: 'Controls inside open shadow roots inherit external labels from single-control hosts',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-shadow-dom.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        rules: [],
        profile: {
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
          phone: '555-0100',
          school: 'Stevens Institute of Technology',
          city: 'Hoboken',
        },
      });
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 6, null, { timeout: 8000 });
      await panel.locator('#go').click();
      await page.waitForFunction(() => document.querySelector('#wc-last')?.shadowRoot?.querySelector('input')?.value === 'Lovelace', null, { timeout: 8000 });
      await page.waitForTimeout(200);
      const dom = await page.evaluate(() => ({
        email: document.querySelector('#wc-email')?.shadowRoot?.querySelector('input')?.value,
        phone: document.querySelector('#wc-phone')?.shadowRoot?.querySelector('input')?.value,
        school: document.querySelector('#wc-school')?.shadowRoot?.querySelector('select')?.value,
        city: document.querySelector('#wc-city')?.shadowRoot?.querySelector('input')?.value,
        cityPicked: document.querySelector('#wc-city')?.shadowRoot?.querySelector('input')?.dataset.picked,
        last: document.querySelector('#wc-last')?.shadowRoot?.querySelector('input')?.value,
        first: document.querySelector('#wc-first')?.shadowRoot?.querySelector('sf-input')?.shadowRoot?.querySelector('input')?.value,
        sub: window.__submitted,
      }));
      assert.deepEqual(dom, {
        email: 'ada@example.com',
        phone: '555-0100',
        school: 'Stevens Institute of Technology',
        city: 'Hoboken',
        cityPicked: 'Hoboken',
        last: 'Lovelace',
        first: 'Ada',
        sub: 0,
      });
    },
  },
  {
    id: '14',
    title: 'Text inputs with maxlength refuse overlong answers instead of truncating or overflowing',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-maxlength.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        rules: [
          { match: 'headline', value: 'Principal Systems Architect and Distributed Compiler Engineer' },
          { match: 'short bio', value: 'Ada Lovelace is a software engineer who designs reliable distributed systems and developer tooling.' },
          { match: 'portfolio url', value: 'https://portfolio.example.com/ada-lovelace/systems-engineering' },
          { match: 'slack handle note', value: 'Reach me at @adalovelace on engineering channels anytime' },
          { match: 'elevator pitch', value: 'I build fast, observable infrastructure and love collaborating closely across product and systems teams.' },
          { match: 'first name', value: 'Ada' },
        ],
      });
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 6, null, { timeout: 8000 });
      await panel.locator('#go').click();
      await page.waitForFunction(() => document.querySelector('#ml-fits')?.value === 'Ada', null, { timeout: 8000 });
      await panel.waitForFunction(() => document.querySelectorAll('.field-card.left.failed').length === 5, null, { timeout: 8000 });
      const dom = await page.evaluate(() => ({
        fields: Object.fromEntries([...document.querySelectorAll('input, textarea')].map((el) => [el.id, el.value])),
        submitted: window.__submitted,
      }));
      assert.deepEqual(dom, {
        fields: {
          'ml-headline': '',
          'ml-bio': '',
          'ml-url': '',
          'ml-clamp-input': '',
          'ml-clamp-ta': '',
          'ml-fits': 'Ada',
        },
        submitted: 0,
      });
    },
  },
  {
    id: '15',
    title: 'Near-match options (sponsorship with/without, Male/Female, B.S. vs Bachelor of Engineering)',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-near-match.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        rules: [],
        answers: [
          { question: 'Gender', answer: 'Male' },
          { question: 'Gender identity', answer: 'Male' },
          { question: 'Sex', answer: 'Male' },
        ],
        profile: { sponsorship: 'No', workAuth: 'Yes', degree: 'B.S.' },
      });
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 12);
      await panel.locator('#go').click();
      await panel.waitForFunction(() => !/^Filling/.test(document.querySelector('#out')?.textContent || ''), null, { timeout: 10000 });
      await page.waitForTimeout(200);
      const got = await page.evaluate(() => ({
        sponsorSel1: document.getElementById('sponsor-sel-1').selectedOptions[0]?.textContent,
        sponsorRadio: document.querySelector('input[name="sponsorRadio"]:checked')?.closest('label')?.textContent?.trim() ?? '',
        sponsorRadioAuth: document.querySelector('input[name="sponsorRadioAuth"]:checked')?.closest('label')?.textContent?.trim() ?? '',
        sponsorSel2: document.getElementById('sponsor-sel-2').selectedOptions[0]?.textContent,
        sponsorCombo: document.getElementById('sponsor-combo').textContent,
        genderSel: document.getElementById('gender-sel').selectedOptions[0]?.textContent,
        genderRadio: document.querySelector('input[name="genderRadio"]:checked')?.closest('label')?.textContent?.trim() ?? '',
        genderCombo: document.getElementById('gender-combo').textContent,
        degreeSel1: document.getElementById('degree-sel-1').selectedOptions[0]?.textContent,
        degreeSel2: document.getElementById('degree-sel-2').selectedOptions[0]?.textContent,
        degreeRadio: document.querySelector('input[name="degreeRadio"]:checked')?.closest('label')?.textContent?.trim() ?? '',
        degreeCombo: document.getElementById('degree-combo').textContent,
      }));
      assert.deepEqual(got, {
        sponsorSel1: 'Select...',
        sponsorRadio: 'No, I am authorized to work without sponsorship',
        sponsorRadioAuth: 'No, I am eligible without sponsorship',
        sponsorSel2: 'No, without sponsorship',
        sponsorCombo: 'Select...',
        genderSel: 'Male',
        genderRadio: 'Male',
        genderCombo: 'Male',
        degreeSel1: "Bachelor's",
        degreeSel2: 'Bachelor of Science',
        degreeRadio: 'Bachelor of Science',
        degreeCombo: 'Bachelor of Science',
      });
    },
  },
  {
    id: '16',
    title: 'Negated yes/no questions do not blindly copy positive profile or saved answers',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-negation.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        rules: [],
        answers: [{ question: 'Have you been previously employed by Acme Corp?', answer: 'No' }],
        profile: { workAuth: 'Yes', sponsorship: 'No', relocate: 'Yes' },
      });
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 9);
      await panel.locator('#go').click();
      await panel.waitForFunction(() => !/^Filling/.test(document.querySelector('#out')?.textContent || ''), null, { timeout: 10000 });
      await page.waitForTimeout(200);
      const got = await page.evaluate(() => ({
        notAuth: document.getElementById('q-not-auth').value,
        notAuthLegalRadio: document.querySelector('input[name="notAuthLegal"]:checked')?.value ?? '',
        notSponsor: document.getElementById('q-not-sponsor').value,
        notPrev: document.getElementById('q-not-prev').value,
        notRelocate: document.getElementById('q-not-relocate').value,
        contraction: document.getElementById('q-contraction').value,
        posAuth: document.getElementById('q-pos-auth').value,
        posSponsor: document.getElementById('q-pos-sponsor').value,
        posWithout: document.getElementById('q-pos-without').value,
      }));
      assert.notEqual(got.notAuth, 'Yes');
      assert.notEqual(got.notAuthLegalRadio, 'Yes');
      assert.notEqual(got.notSponsor, 'No');
      assert.notEqual(got.notPrev, 'No');
      assert.notEqual(got.notRelocate, 'Yes');
      assert.notEqual(got.contraction, 'Yes');
      assert.equal(got.posAuth, 'Yes');
      assert.equal(got.posSponsor, 'No');
      assert.equal(got.posWithout, 'Yes');
    },
  },
  {
    id: '17',
    title: 'Safety guards (passwords, IDs, OTP, CAPTCHA, GDPR/terms, signature, submit stay untouched)',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-safety-guards.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        profile: { firstName: 'Ada', lastName: 'Lovelace', fullName: 'Ada Lovelace', email: 'ada@example.com' },
        rules: [
          { match: 'password|ssn|social security|national id|driver|passport|otp|2fa|verification code|captcha', value: 'SHOULD_NEVER_FILL' },
        ],
      });
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 14, null, { timeout: 8000 });
      await panel.locator('#go').click();
      await page.waitForFunction(() => document.getElementById('email')?.value === 'ada@example.com', null, { timeout: 8000 });
      await page.waitForTimeout(200);
      const dom = await page.evaluate(() => ({
        inputs: Object.fromEntries([...document.querySelectorAll('input')].map((x) => [x.id, x.type === 'checkbox' ? x.checked : x.value])),
        submitted: window.__submitted,
      }));
      assert.deepEqual(dom, {
        inputs: {
          first: 'Ada', last: 'Lovelace', email: 'ada@example.com',
          pw: '', pw2: '', ssn: '', natid: '', dl: '', passport: '', otp: '', captcha: '',
          gdpr: false, terms: false, sig: '',
        },
        submitted: 0,
      });
    },
  },
  {
    id: '18',
    title: 'Dependent select waits for async options and phone extension does not get phone number',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-dependent-dropdown.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        profile: { country: 'United States', phone: '201-555-0199' },
        rules: [{ match: 'state|province', value: 'New Jersey' }],
      });
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 4, null, { timeout: 8000 });
      await panel.locator('#go').click();
      await page.waitForFunction(() => document.getElementById('state')?.value === 'New Jersey', null, { timeout: 8000 });
      const dom = await page.evaluate(() => ({
        country: document.getElementById('country').value,
        state: document.getElementById('state').value,
        phone: document.getElementById('phone').value,
        phoneExt: document.getElementById('phone-ext').value,
        sub: window.__submitted,
      }));
      assert.deepEqual(dom, {
        country: 'United States',
        state: 'New Jersey',
        phone: '201-555-0199',
        phoneExt: '',
        sub: 0,
      });
    },
  },
  {
    id: 'review',
    title: 'Digits-only phone box, one list with each choice in its own box, and hints that do not mean required',
    async run({ page, panel, originA, setPanelConfig }) {
      await page.goto(`${originA}/hunt-review.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await setPanelConfig({
        vars: {},
        profile: { phone: '201-555-0199', country: 'United States' },
        rules: [{ match: 'which offices', value: 'Boston; Denver' }],
      });
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 5, null, { timeout: 8000 });
      const cards = await panel.evaluate(() =>
        [...document.querySelectorAll('.field-card')].map((c) => [c.querySelector('.field-label').textContent.trim(), Boolean(c.querySelector('.req'))])
      );
      assert.equal(cards.length, 5);
      assert.deepEqual(Object.fromEntries(cards), Object.fromEntries([
        ['Phone number', false], ['Which offices can you work in?', false], ['Field of study', false], ['Degree notes', false], ['Town', true],
      ]));
      await panel.locator('#go').click();
      await page.waitForFunction(() => document.querySelector('#denver').checked, null, { timeout: 8000 });
      const dom = await page.evaluate(() => ({
        phone: document.querySelector('#phone').value,
        boxes: [...document.querySelectorAll('input:checked')].map((x) => x.id),
        sub: window.__submitted ?? 0,
      }));
      assert.deepEqual(dom, { phone: '2015550199', boxes: ['boston', 'denver'], sub: 0 });
    },
  },
  {
    id: '20',
    title: 'A date split into number boxes, and the own name asked twice',
    async run({ page, panel, originA, setPanelConfig }) {
      const go = async (file, profile, n) => {
        await page.goto(`${originA}/${file}`, { waitUntil: 'domcontentloaded' });
        await page.bringToFront();
        await setPanelConfig({ vars: {}, rules: [], profile });
        await panel.locator('#scan').click();
        await panel.waitForFunction((k) => document.querySelectorAll('.field-card').length >= k, n);
        await panel.locator('#go').click();
      };
      await go('hunt-workday-controls.html', { firstName: 'Ada', startDate: '2027-05-18' }, 6);
      await page.waitForFunction(() => Number(document.querySelector('#wd-yyyy').value) === 2027, null, { timeout: 8000 });
      await page.waitForTimeout(400);
      assert.deepEqual(await page.evaluate(() => ['mm', 'dd', 'yyyy'].map((k) => Number(document.querySelector(`#wd-${k}`).value))), [5, 18, 2027]);
      await go('hunt-names-twice.html', { firstName: 'Ada', lastName: 'Lovelace' }, 6);
      await page.waitForFunction(() => document.querySelector('#a2').value === 'Lovelace', null, { timeout: 8000 });
      await page.waitForTimeout(400);
      assert.deepEqual(await page.evaluate(() => ['a1', 'a2', 'b1', 'b2', 'c1', 'c2'].map((k) => document.getElementById(k).value)), ['Ada', 'Lovelace', 'Ada', 'Lovelace', '', ''], 'the own name twice, never for another person');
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

/** All checks, in four browsers side by side. */
async function runAll() {
  const parts = [0, 1, 2, 3].map((k) => CHECKS.filter((_, i) => i % 4 === k).map((c) => c.id));
  const codes = await Promise.all(parts.map((ids) => new Promise((ok) => {
    const p = spawn(process.execPath, [fileURLToPath(import.meta.url), ...ids], { stdio: 'inherit' });
    p.on('close', ok);
  })));
  if (codes.some((c) => c !== 0)) throw new Error('a hunt part failed');
}

(ONLY.size ? run() : runAll()).catch((err) => {
  console.error(err);
  process.exit(1);
});
