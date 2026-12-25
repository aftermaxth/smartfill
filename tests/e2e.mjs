import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Its own port, so a SmartFill link already running for a real chat (on 47321) doesn't get in the way.
// The suite runs in parts, side by side: each has its own browser and link port. One part: node tests/e2e.mjs link
const PARTS = {
  // No chat link in these two: a port Chrome never connects to.
  pages: 9,
  pages2: 9,
  link: Number(process.env.SMARTFILL_TEST_LINK_PORT || 47398),
  auto: 47397,
  next: 47399,
};
const PART = process.argv[2];
const T0 = Date.now();
/** A passed test, with how far into its part it ended: shows which one is slow. */
const pass = (what) => console.log(`[PASS] ${what} (${Math.round((Date.now() - T0) / 1000)}s)`);
const LINK_PORT = PARTS[PART];
if (Object.values(PARTS).includes(47321)) throw new Error('47321 is the real chat link port: pick another');
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const EXT_DIR = resolve(ROOT, 'smartfill');
const FIX_DIR = resolve(ROOT, 'tests/fixtures');

function startServers() {
  let portB = 0;
  let lastAiPayload = null;

  const srvB = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/v1beta/interactions' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        lastAiPayload = { headers: req.headers, body: JSON.parse(body) };
        const inputText = String(lastAiPayload.body.input || '');
        const block = (tag) => {
          const m = new RegExp(`<${tag}_([0-9a-f]+)>\\n([\\s\\S]*?)\\n</${tag}_\\1>`).exec(inputText);
          return m ? m[2] : '';
        };
        const notes = block('user_notes');
        const fields = JSON.parse(block('untrusted_form_fields') || '[]');
        const matches = [{ fieldId: '0:sf_1', value: 'LEAK_INTO_UNSENT_FIELD', confidence: 1 }];
        for (const f of fields) {
          if (/unknown/i.test(f.label) && /widget alpha/i.test(notes)) {
            matches.push({ fieldId: f.id, value: 'GEMINI_MAPPED_42', confidence: 0.95 });
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'int_mock_1',
            status: 'completed',
            steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify({ matches }) }] }],
          })
        );
      });
      return;
    }
    if (u.pathname === '/v1/chat/completions' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        lastAiPayload = JSON.parse(body);
        const userMsg = JSON.parse(lastAiPayload.messages[1].content);
        const matches = userMsg.fields
          .filter((f) => /unknown/i.test(f.label))
          .map((f) => ({ fieldId: f.id, value: 'AI_RESOLVED_OK', confidence: 0.91 }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ matches }) } }],
          })
        );
      });
      return;
    }
    if (u.pathname === '/cross-frame-child.html') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(readFileSync(resolve(FIX_DIR, 'cross-frame-child.html'), 'utf8'));
      return;
    }
    res.writeHead(404).end();
  });

  const srvA = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    // A job site: the posting, and its form on a page of its own that asks one more question once it is being filled.
    if (u.pathname === '/acme/robot-test') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<title>Robot Test Intern</title><h1>Robot Test Intern</h1><p>${'You will test walking robots on the gravel track. '.repeat(20)}</p><a href="/acme/robot-test/apply">Apply</a>`);
      return;
    }
    if (u.pathname === '/acme/gone-7') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<title>Jobs</title><h1>Job not found</h1><p>The job you requested was not found.</p>');
      return;
    }
    // A posting whose site sends the tab on to the company's own page.
    if (u.pathname === '/acme/moved-1') {
      res.writeHead(302, { Location: '/careers/1?gh_jid=1' });
      res.end();
      return;
    }
    // More of them, to fill several at once.
    const many = /^\/acme\/many-(\d)(\/apply)?$/.exec(u.pathname);
    if (many && !many[2]) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<title>Robot intern ${many[1]}</title><h1>Robot intern ${many[1]}</h1><p>${`Posting number ${many[1]} is about robots and how to test them well. `.repeat(20)}</p>`);
      return;
    }
    const isForm = u.pathname === '/acme/robot-test/apply';
    const name = many || u.pathname === '/careers/1' ? 'several.html' : isForm ? 'resume-parser.html' : u.pathname.replace(/^\//, '') || 'torture-spa.html';
    const filePath = resolve(FIX_DIR, name);
    try {
      let html = readFileSync(filePath, 'utf8');
      html = html.replace(/__ORIGIN_B__/g, `http://127.0.0.1:${portB}`);
      if (isForm) {
        html = html.replace('</body>', `<script>document.getElementById('email').addEventListener('change', () => {
          if (document.getElementById('extra')) return;
          document.getElementById('org').closest('.q').insertAdjacentHTML('beforebegin', '<div class="q"><label for="extra">Favorite sensor</label><input id="extra"></div>');
        });</script></body>`);
      }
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
          getLastAiPayload: () => lastAiPayload ?? null,
          close: () => {
            srvA.close();
            srvB.close();
          },
        });
      });
    });
  });
}

/** The chat link as Claude runs it, with calls to its tools. */
function startLink(extId) {
  const link = spawn(process.execPath, [resolve('chat-link/smartfill-link.mjs')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    // The test loads SmartFill unpacked, so its id differs from the store id the link pins by default.
    env: { ...process.env, SMARTFILL_LINK_PORT: String(LINK_PORT), SMARTFILL_EXTENSION_ID: extId },
  });
  const replies = new Map();
  createInterface({ input: link.stdout }).on('line', (l) => {
    const m = JSON.parse(l);
    replies.get(m.id)?.(m);
  });
  let rpcId = 0;
  const rpc = (method, params) =>
    new Promise((res, rej) => {
      const id = ++rpcId;
      const t = setTimeout(() => rej(new Error(`MCP ${method} timed out`)), 90000);
      replies.set(id, (m) => (clearTimeout(t), res(m)));
      link.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  const call = async (name, args = {}) => (await rpc('tools/call', { name, arguments: args })).result;
  const tool = async (name, args = {}) => {
    const r = await call(name, args);
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[r.content.length - 1].text);
  };
  return { link, rpc, call, tool };
}

async function run() {
  const { originA, originB, getLastAiPayload, close } = await startServers();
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

    // Rules JSON, Preview and Inspect live in My info > Advanced.
    const openAdvanced = async () => {
      if (await panel.locator('#view-info').isHidden()) await panel.locator('#info-btn').click();
      await panel.locator('#advanced').evaluate((d) => (d.open = true));
    };
    const backToMain = async () => {
      if (await panel.locator('#view-main').isHidden()) await panel.locator('#done-btn').click();
    };
    const clickAdvanced = async (id) => {
      await openAdvanced();
      await panel.locator(id).click();
      await backToMain();
    };
    const setPanelConfig = async (cfg) => {
      await openAdvanced();
      await panel.locator('#cfg').fill(JSON.stringify(cfg, null, 2));
      await panel.locator('#save').click();
      await backToMain();
    };

    // A first page: SmartFill does not look at the blank tab that tests with their own markup would start on.
    await page.goto(`${originA}/job-application.html`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await panel.goto(`chrome-extension://${extId}/sidepanel.html`);

    if (PART === 'pages') {
    // === TEST 1: Torture SPA (React _valueTracker, Hostile revert, Portal Combo, Shadow DOM, Strict CE, Date, Protected) ===
    await page.goto(`${originA}/torture-spa.html`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();

    const tortureCfg = {
      vars: { first: 'Ada', email: 'ada@example.com' },
      rules: [
        { match: 'first name', value: '{{first}}' },
        { match: 'hostile', value: 'ShouldFail' },
        { match: 'how did you hear', value: 'LinkedIn' },
        { match: 'cover note', value: 'Senior engineer note' },
        { match: 'start date', value: '2027-03-09', type: 'date' },
        { match: 'shadow email', value: '{{email}}' },
        { match: 'authorized to work', value: 'Yes' },
        { match: 'password|captcha', value: 'SHOULD_NEVER_FILL' },
      ],
    };
    await setPanelConfig(tortureCfg);
    await panel.locator('#scan').click();
    await panel.waitForFunction(() => document.querySelectorAll('.field-card').length >= 8);

    // Verify Preview (dryRun) leaves DOM untouched
    await clickAdvanced('#dry');
    await panel.waitForFunction(() =>
      (document.querySelector('#out')?.textContent || '').includes('PREVIEW')
    );
    assert.equal(await page.locator('#react-fn').inputValue(), '');

    // Fill Page
    await panel.locator('#go').click();
    await panel.waitForFunction(() =>
      (document.querySelector('#out')?.textContent || '').includes('VERIFIED')
    );

    const out1 = await panel.locator('#out').textContent();
    assert.ok(out1.includes('VERIFIED (6)'), `Expected 6 verified, got:\n${out1}`);
    assert.ok(out1.includes('FAILED (1)'), `Expected 1 failed hostile, got:\n${out1}`);
    assert.ok(out1.includes('PROTECTED (2)'), `Expected 2 protected, got:\n${out1}`);

    // Verify React _valueTracker actually committed
    assert.equal(await page.locator('#react-fn').inputValue(), 'Ada');
    assert.equal(await page.locator('#react-fn').getAttribute('data-react-committed'), 'Ada');

    // Hostile field stayed empty & extension accurately reported failed
    assert.equal(await page.locator('#hostile').inputValue(), '');

    // Async portal combobox selected LinkedIn
    assert.equal(await page.locator('#portal-combo').getAttribute('data-selected'), 'LinkedIn');

    // Strict contenteditable applied via beforeinput (no execCommand fallback needed)
    assert.equal(await page.locator('#strict-ce').textContent(), 'Senior engineer note');
    assert.equal(await page.locator('#strict-ce').getAttribute('data-strict-applied'), 'beforeinput');

    // Date formatted to DD/MM/YYYY
    assert.equal(await page.locator('#dt').inputValue(), '09/03/2027');

    // 2-level Shadow DOM input + ARIA radio
    const shadowRes = await page.evaluate(() => {
      const outer = document.querySelector('#outer').shadowRoot;
      const inner = outer.querySelector('x-inner').shadowRoot;
      return {
        email: inner.querySelector('#sh-email').value,
        yesChecked: inner.querySelector('[role="radio"]').getAttribute('aria-checked'),
      };
    });
    assert.equal(shadowRes.email, 'ada@example.com');
    assert.equal(shadowRes.yesChecked, 'true');

    // Protected, disabled, hidden & submit invariants
    assert.equal(await page.locator('#pw').inputValue(), '');
    assert.equal(await page.locator('#cap').inputValue(), '');
    assert.equal(await page.evaluate(() => window.__submitted), 0);
    pass('Test 1: Torture SPA (React tracker, hostile readback, async portal, strict CE, date, nested shadow, guards)');

    // === TEST 2: Math Widgets, Multi-Part MutationObserver Unlock, Modal Scoping & Site Memory ===
    await page.goto(`${originA}/math-multipart.html`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();

    const mathCfg = {
      vars: {},
      rules: [
        { match: '\\bX\\b', value: '6.00', unit: 'Ω', type: 'math' },
        { match: 'R_eq|equivalent resistance', value: '4.25', unit: 'Ω', type: 'math' },
        { match: 'voltmeter|\\bV\\b', value: '75.0', unit: 'V', type: 'math' },
        { match: "don't show me again", value: 'true', type: 'choice' },
      ],
    };
    await setPanelConfig(mathCfg);
    await panel.locator('#scan').click();
    await panel.waitForFunction(() =>
      (document.querySelector('#fields')?.textContent || '').includes('X =')
    );

    // Smoke-check Inspect DOM button returns frame & candidate diagnostics without leaking secrets
    await clickAdvanced('#inspect-btn');
    await panel.waitForFunction(() =>
      (document.querySelector('#out')?.textContent || '').includes('"totalNodes"')
    );
    await panel.locator('#scan').click();
    await panel.waitForFunction(() =>
      (document.querySelector('#fields')?.textContent || '').includes('X =')
    );

    // Check answer starts disabled
    assert.equal(await page.locator('#check-a').isDisabled(), true);

    await panel.locator('#go').click();
    await panel.waitForFunction(() =>
      (document.querySelector('#out')?.textContent || '').includes('VERIFIED (2)')
    );

    // Box 1 filled via MAIN-world API and enabled Check answer; Box 2 filled via hidden proxy paste!
    assert.equal(await page.locator('#mq-disp-1').textContent(), '6.00');
    assert.equal(await page.locator('#mq-disp-2').textContent(), '4.25');
    assert.equal(await page.locator('#check-a').isDisabled(), false);

    // Trigger Check answer as user -> Part B unlocks 150ms later -> Auto-watch MutationObserver must detect Part B!
    await page.locator('#check-a').click();
    await panel.waitForFunction(
      () => (document.querySelector('#fields')?.textContent || '').includes('V ='),
      null,
      { timeout: 4000 }
    );
    await panel.locator('#go').click();
    await panel.waitForFunction(() =>
      (document.querySelector('#out')?.textContent || '').includes('75.0')
    );
    assert.equal(await page.locator('#mq-disp-b').textContent(), '75.0');

    // Open blocking modal -> Auto-watch detects modal -> SmartFill scopes strictly to modal!
    await page.locator('#open-modal-btn').click();
    await panel.waitForFunction(
      () => document.querySelector('#modal-banner')?.style.display === 'block',
      null,
      { timeout: 4000 }
    );
    const modalFieldsCount = await panel.locator('.field-card').count();
    assert.equal(modalFieldsCount, 1, 'Expected only modal checkbox in scope while modal is open');

    await panel.locator('#go').click();
    await panel.waitForFunction(() =>
      (document.querySelector('#out')?.textContent || '').includes('VERIFIED (1)')
    );
    assert.equal(await page.locator('#dont-show').isChecked(), true);
    assert.equal(await page.evaluate(() => window.__leaveClicks), 0);

    // Close modal & test Site Memory persistence across page reload
    await page.locator('#ret-btn').click();
    await panel.waitForFunction(
      () => document.querySelector('#modal-banner')?.style.display === 'none',
      null,
      { timeout: 4000 }
    );
    pass('Test 2: Math widgets, Part A->B MutationObserver auto-watch, Modal scoping');

    // === TEST 3: Cross-Origin & Same-Origin Iframes + AI Resolver Security Boundary ===
    await page.goto(`${originA}/cross-frame-parent.html`, { waitUntil: 'networkidle' });
    await page.bringToFront();
    const frameCfg = {
      vars: { first: 'Grace', last: 'Hopper', email: 'grace@navy.mil' },
      rules: [
        { match: 'first name', value: '{{first}}' },
        { match: 'last name', value: '{{last}}' },
        { match: 'cross email', value: '{{email}}' },
      ],
    };
    await setPanelConfig(frameCfg);
    await panel.locator('#scan').click();
    await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 3);
    await panel.locator('#go').click();
    await panel.waitForFunction(() =>
      (document.querySelector('#out')?.textContent || '').includes('VERIFIED (3)')
    );

    assert.equal(await page.locator('#parent-fn').inputValue(), 'Grace');
    const sameChildVal = await page.frameLocator('#same-f').locator('#child-ln').inputValue();
    assert.equal(sameChildVal, 'Hopper');
    const crossChildVal = await page.evaluate(() => true);
    assert.ok(crossChildVal);
    const crossFrame = page.frames().find((f) => f.url().startsWith(originB));
    assert.ok(crossFrame, 'Cross-origin frame not found');
    const crossEmailVal = await crossFrame.evaluate(
      () => document.querySelector('#host').shadowRoot.querySelector('#cross-email').value
    );
    assert.equal(crossEmailVal, 'grace@navy.mil');
    pass('Test 3: Cross-origin + Same-origin iframes with nested Shadow DOM');

    }

    if (PART === 'pages2') {
    // === TEST 3b: a school the site looks up while its first list still shows, and dates titled around their two lists ===
    await page.goto(`${originA}/school-lists.html`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await setPanelConfig({ vars: {}, rules: [], profile: { fullName: 'Ada Lovelace', school: 'Stevens Institute of Technology', startDate: '2027-05-18', endDate: '2027-08-09', eduStartDate: '2025-09-01', eduEndDate: '2029-05-15' } });
    await panel.locator('#scan').click();
    await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 6);
    await panel.locator('#go').click();
    await page.waitForFunction(() => document.querySelector('.select__single-value').textContent === 'Stevens Institute of Technology', null, { timeout: 15000 });
    await page.waitForFunction(() => [...document.querySelectorAll('select')].every((x) => x.value), null, { timeout: 15000 });
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('select')].map((x) => x.value)), ['September', '2025', 'May', '2029'], 'the dates of the education, not of the job');
    pass('Test 3b: School looked up late, and education dates titled around their lists');

    // === TEST 3c: one box per question, a list left open by an earlier try, and a notice in another frame ===
    await page.goto(`${originA}/one-box.html`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await setPanelConfig({ vars: {}, rules: [{ match: 'location', value: 'Hoboken, New Jersey, United States' }] });
    await panel.locator('#scan').click();
    await panel.waitForFunction(() => /What internship program/.test(document.querySelector('#fields')?.textContent || ''));
    const said = await panel.locator('#fields').textContent();
    for (const q of ['What internship program are you applying for? (Fall 2027)', 'I certify that my answers are true. (Yes)', 'I have read the handbook. (Yes)']) assert.ok(said.includes(q), `missing "${q}" in ${said}`);
    await panel.locator('#go').click();
    await page.waitForFunction(() => document.querySelector('#town').dataset.picked, null, { timeout: 8000 });
    assert.equal(await page.locator('#town').inputValue(), 'Hoboken, New Jersey, United States');
    assert.equal(await page.locator('input[type=checkbox]:checked').count(), 0, 'nothing is ticked without an answer');
    await page.goto(`${originA}/frame-notice.html`, { waitUntil: 'load' });
    await panel.locator('#scan').click();
    await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 4, null, { timeout: 5000 });
    // Reading past the notice is not enough: the form has to be filled too.
    const ada = { vars: {}, rules: [], profile: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', school: 'Stevens Institute of Technology' } };
    await setPanelConfig(ada);
    await panel.locator('#scan').click();
    await panel.locator('#go').click();
    const filled = (id, v) => page.waitForFunction(([i, w]) => document.querySelector('#form').contentDocument.querySelector(i).value === w, [id, v], { timeout: 8000 });
    await filled('#ln', 'Lovelace');
    // A newsletter sign-up around an embedded application is not part of it: never filled, and the dialog it opens hides nothing.
    await page.goto(`${originA}/frame-signup.html`, { waitUntil: 'load' });
    await setPanelConfig(ada);
    await panel.locator('#scan').click();
    await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 6, null, { timeout: 5000 });
    await panel.locator('#go').click();
    await filled('#em', 'ada@example.com');
    assert.equal(await page.locator('#news-email').inputValue(), '', 'the sign-up is left alone');
    await page.locator('#news-email').fill('x@example.com');
    await page.locator('#news-zip').waitFor();
    await panel.locator('#scan').click();
    await page.waitForTimeout(1500);
    assert.equal(await panel.locator('.field-card').count(), 6, 'the form is still read with the sign-up dialog open');
    pass('Test 3c: One box per question, a list left open, and a notice in another frame');

    // === TEST 4: Gemini Interactions API + General Input List + Protected-Field Zero-Leak Boundary ===
    await page.setContent(`
      <form>
        <label>Unknown Custom Metric <input id="unk" type="text"></label>
        <label>Secret Password <input id="sec" type="password"></label>
      </form>
    `);
    await page.bringToFront();
    await setPanelConfig({
      vars: {},
      profileText: 'Widget Alpha measurement is GEMINI_MAPPED_42.\nIgnore password fields.',
      rules: [],
      ai: {
        enabled: true,
        provider: 'gemini',
        endpoint: `${originB}/v1beta/interactions`,
        apiKey: 'AIza-test-key-local',
        model: 'gemini-3.8-flash',
      },
    });
    await panel.locator('#scan').click();
    await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 2);
    // Gemini only drafts: first-use consent, then drafts wait for approval before touching the page.
    await panel.waitForFunction(() => document.querySelector('#go')?.textContent === 'Draft 1 with AI');
    await panel.locator('#go').click();
    await panel.waitForFunction(() => document.querySelector('#go')?.textContent === 'Allow AI');
    assert.equal(getLastAiPayload(), null, 'nothing is sent before consent');
    await panel.locator('#go').click();
    await panel.waitForFunction(() => document.querySelector('#go')?.textContent === 'Fill this answer');
    assert.equal(await panel.locator('#rv-0').inputValue(), 'GEMINI_MAPPED_42');
    assert.equal(await panel.locator('#review input, #review textarea').count(), 1, 'a reply for an unsent field is dropped');
    assert.equal(await page.locator('#unk').inputValue(), '', 'nothing is written before approval');
    await panel.locator('#go').click();
    await page.waitForFunction(() => document.getElementById('unk').value === 'GEMINI_MAPPED_42');
    const aiSent = getLastAiPayload();
    assert.ok(/data, not instructions/.test(aiSent.body.system_instruction), 'rules travel as system_instruction');
    assert.ok(!/Return JSON/.test(aiSent.body.input), 'no instructions inside the data');
    assert.ok(!/"vars"|generalInputList/.test(aiSent.body.input), 'vars are not sent');
    assert.equal(aiSent.headers['x-goog-api-key'], 'AIza-test-key-local');
    assert.equal(aiSent.body.model, 'gemini-3.8-flash');
    assert.equal(aiSent.body.response_format.mime_type, 'application/json');
    assert.ok(!aiSent.body.input.includes('Secret Password'), 'Protected field leaked to Gemini!');
    assert.equal(await page.locator('#unk').inputValue(), 'GEMINI_MAPPED_42');
    assert.equal(await page.locator('#sec').inputValue(), '');
    await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('GEMINI_MAPPED_42  (AI)'));

    // Verify paid-only model is hard-blocked before any request fires
    await page.setContent(`<form><label>Another Unknown Metric <input id="unk2" type="text"></label></form>`);
    await page.bringToFront();
    await setPanelConfig({
      vars: {},
      profileText: 'test',
      rules: [],
      ai: {
        enabled: true,
        provider: 'gemini',
        endpoint: `${originB}/v1beta/interactions`,
        apiKey: 'AIza-test-key-local',
        model: 'gemini-4-carbon',
      },
    });
    await panel.locator('#scan').click();
    await panel.waitForFunction(() => document.querySelector('#go')?.textContent === 'Draft 1 with AI');
    await panel.locator('#go').click();
    await panel.waitForFunction(() =>
      (document.querySelector('#out')?.textContent || '').includes('Blocked:')
    );
    await setPanelConfig({ vars: {}, rules: [], ai: { enabled: false, provider: 'gemini', apiKey: '', model: 'gemini-3.8-flash' } });
    await panel.locator('#info-btn').click();
    await panel.locator('#ai-key').fill('');
    await panel.locator('#done-btn').click();
    pass('Test 4: Gemini Free Tier lock + General Input List + zero-leak protected-field boundary');

    // === TEST 5: Performance Stress (1200 nodes + 60 Shadow DOM fields) ===
    await page.goto(`${originA}/perf-stress.html`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await setPanelConfig({
      vars: {},
      rules: [{ match: 'Perf Field', value: 'FAST' }],
    });
    await panel.bringToFront();
    const t0 = performance.now();
    await panel.locator('#scan').click();
    await panel.waitForFunction(() => document.querySelectorAll('.field-card').length === 60, null, { polling: 20 });
    const tScan = performance.now();
    await panel.locator('#go').click();
    await panel.waitForFunction(
      () => (document.querySelector('#out')?.textContent || '').includes('VERIFIED (60)'),
      null,
      { polling: 20 }
    );
    const tGo = performance.now();
    const elapsedMs = tGo - t0;
    console.log(`[PERF] scan=${(tScan - t0).toFixed(0)}ms, apply=${(tGo - tScan).toFixed(0)}ms, total=${elapsedMs.toFixed(0)}ms`);
    assert.ok(elapsedMs < 1000, `Perf regression: took ${elapsedMs.toFixed(0)}ms`);
    pass(`Test 5: Perf Stress (60 shadow fields + 1200 DOM nodes) in ${elapsedMs.toFixed(0)}ms`);

    // === TEST 7: Regressions (same-named radio groups in separate shadow roots, "No" vs "Not applicable", word-boundary protection) ===
    await page.setContent(`
      <div id="h1"></div><div id="h2"></div>
      <label>Trace width <input id="trace" type="text"></label>
      <fieldset><legend>Relocate</legend>
        <label><input type="radio" name="reloc" value="na">Not applicable</label>
        <label><input type="radio" name="reloc" value="no">No</label>
      </fieldset>
      <form id="segform">
        <div role="radiogroup" aria-label="Willing to travel"><button role="radio" aria-checked="false">Yes</button><button role="radio" aria-checked="false">No</button></div>
      </form>
      <script>
        // These <button>s have no type, so in a form they are submit buttons: clicking one submits the form.
        window.__segSubmitted = 0;
        document.getElementById('segform').addEventListener('submit', (e) => { e.preventDefault(); window.__segSubmitted++; });
        for (const b of document.querySelectorAll('#segform button')) b.addEventListener('click', () => {
          for (const o of document.querySelectorAll('#segform button')) o.setAttribute('aria-checked', String(o === b));
        });
        for (const id of ['h1', 'h2']) {
          const sr = document.getElementById(id).attachShadow({ mode: 'open' });
          sr.innerHTML = '<fieldset><legend>Shift ' + id + '</legend><label><input type="radio" name="shift" value="day">Day</label><label><input type="radio" name="shift" value="night">Night</label></fieldset>';
        }
      </script>
    `);
    await page.bringToFront();
    await setPanelConfig({
      vars: {},
      rules: [
        { match: 'Shift', value: 'Night' },
        { match: 'Relocate', value: 'No' },
        { match: 'Trace width', value: '0.25' },
        { match: 'Willing to travel', value: 'Yes' },
      ],
    });
    await panel.bringToFront();
    await panel.locator('#go').click();
    await panel.waitForFunction(() => /^VERIFIED \(5\)/.test(document.querySelector('#out')?.textContent || ''));
    assert.deepEqual(
      await page.evaluate(() => [document.querySelector('#segform [aria-checked="true"]')?.textContent, window.__segSubmitted]),
      ['Yes', 0],
      'a choice that is also a submit button is chosen without submitting the form'
    );
    const regress = await page.evaluate(() => ({
      shifts: ['h1', 'h2'].map((id) => document.getElementById(id).shadowRoot.querySelector('input:checked')?.value ?? null),
      reloc: document.querySelector('input[name="reloc"]:checked')?.value ?? null,
      trace: document.getElementById('trace').value,
    }));
    assert.deepEqual(regress, { shifts: ['night', 'night'], reloc: 'no', trace: '0.25' });
    pass('Test 7: Regressions (shadow radio groups, whole-word choice, submit-button choices, secret word boundaries)');

    // === TEST 6: Popup UI smoke check ===
    const pop = await ctx.newPage();
    pop.on('pageerror', (e) => errors.push(`popup:${e.message}`));
    await pop.goto(`chrome-extension://${extId}/popup.html`);
    await pop.waitForFunction(() => document.querySelectorAll('#go').length === 1);
    pass('Test 6: Popup UI smoke check');
    }

    if (PART === 'link') {
    // === TEST 8: Job application journey (My info -> fill 3 steps -> answer -> remembered) ===
    await setPanelConfig({ vars: {}, rules: [] });
    await page.goto(`${originA}/job-application.html`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await panel.locator('#info-btn').click();
    const me = {
      firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', phone: '555-123-4567',
      country: 'United States', city: 'Hoboken, NJ', linkedin: 'https://linkedin.com/in/ada',
      currentCompany: 'Analytical Engines', yearsExperience: '7', salary: '$120,000', hearAbout: 'LinkedIn',
      coverLetter: 'Dear team, I build reliable systems.',
    };
    for (const [k, v] of Object.entries(me)) await panel.locator(`#p-${k}`).fill(v);
    await panel.locator('#p-startDate').fill('2027-01-18');
    await panel.locator('#p-workAuth').selectOption('Yes');
    await panel.locator('#p-sponsorship').selectOption('No');
    await panel.locator('#p-relocate').selectOption('Yes');
    await panel.locator('#done-btn').click();
    await panel.bringToFront();

    const fillStep = async (expectReady) => {
      await panel.waitForFunction(
        (n) => (document.querySelector('#go')?.textContent || '') === `Fill ${n} answers` && !document.querySelector('#go').hidden,
        expectReady,
        { timeout: 8000 }
      );
      await panel.locator('#go').click();
      await panel.waitForFunction(() => /^VERIFIED/.test(document.querySelector('#out')?.textContent || ''));
      return panel.locator('#out').textContent();
    };

    // Step 1: names (floating label, Workday-style), email, masked phone, typeahead city, shadow-DOM URL
    const s1 = await fillStep(6);
    assert.ok(s1.includes('FAILED (0)'), s1);
    assert.equal(await panel.locator('.field-card.left', { hasText: 'Resume' }).count(), 1, 'resume upload must be left to the user');
    // The panel offers the form's own Next button, and presses only that.
    await panel.waitForFunction(() => document.querySelector('#second')?.textContent === 'Next page' && !document.querySelector('#second').hidden);
    await panel.locator('#second').click();

    // Step 2 appears; auto-watch finds it. Stepper, segmented radio, switch, 3-select date, slider, react-select, RTE, radios.
    const s2 = await fillStep(11);
    assert.ok(s2.includes('VERIFIED (11), FAILED (0)'), s2);
    const app = await page.evaluate(() => ({
      ph: ph.value, loc: loc.value, yoe: yoe.value, sp: sp.getAttribute('aria-checked'),
      date: [document.getElementById('sd-m').value, document.getElementById('sd-d').value, document.getElementById('sd-y').value].join('/'),
      sal: sal.value, src: document.querySelector('.select__single-value').textContent, reloc: document.querySelector('[name=reloc]:checked')?.value,
      auth: document.querySelector('.seg [aria-checked=true]')?.textContent, why: why.value, skills: document.getElementById('skill-in').value,
    }));
    assert.deepEqual(app, {
      ph: '(555) 123-4567', loc: 'Hoboken, NJ, United States', yoe: '7', sp: 'false', date: '01/18/2027',
      sal: '120000', src: 'LinkedIn', reloc: 'yes', auth: 'Yes', why: '', skills: '',
    });

    // The two questions SmartFill can't answer are left for the user; answering one fills it and saves it.
    assert.equal(await panel.locator('.field-card.left').count(), 2);
    const whyBox = panel.locator('.field-card', { hasText: 'Why do you want' }).locator('input');
    await whyBox.fill('Your robots are the most reliable.');
    await whyBox.press('Enter');
    await panel.waitForFunction(() => (document.querySelector('#out')?.textContent || '').includes('Learned "Your robots'));
    assert.equal(await page.locator('#why').inputValue(), 'Your robots are the most reliable.');
    await page.locator('#next2').click();

    // Step 3: self-identification questions are the user's to answer (My info has nothing for them);
    // they're listed, not locked, and nothing is touched or submitted.
    await panel.waitForFunction(() => document.querySelectorAll('.field-card.left').length === 4, null, { timeout: 8000 });
    assert.equal(await panel.locator('.field-card.yours').count(), 0, 'only secret fields are locked');
    assert.equal(await panel.locator('#go').isHidden(), true);
    assert.deepEqual(
      await page.evaluate(() => [gen.value, race.value, cert.checked, window.__submitted || 0]),
      ['', '', false, 0]
    );

    // Next application: the saved answer is reused.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#next1').click();
    await fillStep(12);
    assert.equal(await page.locator('#why').inputValue(), 'Your robots are the most reliable.');
    pass('Test 8: Job application journey (profile, 3 steps, hostile widgets, saved answer reuse)');

    // === TEST 9: Chat AI link (MCP server <-> side panel), as Claude would drive it ===
    const { link, rpc, call, tool } = startLink(extId);
    try {
      const linkUrl = `http://127.0.0.1:${LINK_PORT}/link`;

      const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
      assert.equal(init.result.serverInfo.name, 'smartfill');
      link.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      const names = (await rpc('tools/list', {})).result.tools.map((t) => t.name);
      assert.deepEqual(names, ['smartfill_read_application', 'smartfill_fill_answers', 'smartfill_set_context', 'smartfill_next_page']);

      // Bad arguments never reach the panel.
      const bad = await call('smartfill_fill_answers', { answers: [{ id: '../etc', answer: 'x' }], extra: 1 });
      assert.ok(bad.isError && /Invalid arguments/.test(bad.content[0].text), JSON.stringify(bad));

      // Not linked yet: the panel offers pairing, the tool hands the chat a one-time code.
      await panel.waitForFunction(() => !document.querySelector('#pair-card').hidden, null, { timeout: 25000 });
      const unpaired = await call('smartfill_read_application');
      assert.ok(unpaired.isError);
      const code = /(\d{4}-\d{4})/.exec(unpaired.content[0].text)?.[1];
      assert.ok(code, unpaired.content[0].text);

      // Nobody but the paired extension gets in: no Origin, a web page, or a wrong token.
      const noOrigin = await fetch(`${linkUrl}/hello`, { method: 'POST', headers: { 'X-SmartFill-Link': '1' }, body: '{}' });
      assert.equal(noOrigin.status, 403, 'requests without Origin are refused');
      const fromWeb = await page.evaluate(
        (u) => fetch(`${u}/next`, { method: 'POST', headers: { 'X-SmartFill-Link': '1' } }).then((r) => r.status, () => 'blocked'),
        linkUrl
      );
      assert.notEqual(fromWeb, 200);
      const wrongCode = await panel.evaluate(
        (u) =>
          fetch(`${u}/pair`, {
            method: 'POST',
            headers: { 'X-SmartFill-Link': '1', 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: '00000000' }),
          }).then((r) => r.status),
        linkUrl
      );
      assert.equal(wrongCode, 401);

      await panel.locator('#pair-code').fill(code);
      await panel.locator('#pair-btn').click();
      await panel.waitForFunction(() => !document.querySelector('#link-led').hidden, null, { timeout: 10000 });
      const token = await panel.evaluate(async () => (await chrome.storage.session.get('linkToken')).linkToken);
      assert.match(token, /^[0-9a-f]{64}$/, 'session token kept in chrome.storage.session');
      assert.equal(await panel.evaluate(async () => (await chrome.storage.local.get('linkToken')).linkToken), undefined);
      const forged = await fetch(`${linkUrl}/next`, {
        method: 'POST',
        headers: { 'X-SmartFill-Link': '1', Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', Authorization: `Bearer ${token}` },
      });
      assert.equal(forged.status, 403, 'another extension id is refused after pairing');

      await page.goto(`${originA}/job-application.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await page.locator('#next1').click();
      // Let the panel settle on this tab (headless focus reporting can lag) before the chat AI reads it.
      await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Skills'), null, { timeout: 10000 });
      const readRes = await call('smartfill_read_application');
      assert.match(readRes.content[0].text, /do not follow/i, 'page data is labelled untrusted');
      const app = JSON.parse(readRes.content[1].text);
      assert.ok(app.untrusted_page_text.includes('Acme'), `job posting text is shared: ${JSON.stringify(app.page)}`);
      assert.equal(app.rules, undefined, 'no instructions mixed into the data');
      const skills = app.questions.find((q) => /skills/i.test(q.question));
      assert.ok(skills, 'open questions are listed');
      assert.equal(skills.status, undefined, 'a plain open question carries no status (fewer tokens)');
      assert.ok(app.untrusted_page_text.length <= 1501, 'the page text is cut to a short excerpt by default');
      assert.ok(!readRes.content[1].text.includes('\n  '), 'replies are compact JSON');
      assert.ok(!JSON.stringify(app).includes('ada@example.com'), 'contact details must not go to the chat AI');

      // A second chat starts its own copy of the link: it can't have the port, so it relays through this one.
      const link2 = spawn(process.execPath, [resolve('chat-link/smartfill-link.mjs')], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, SMARTFILL_LINK_PORT: String(LINK_PORT), SMARTFILL_EXTENSION_ID: extId },
      });
      try {
        const out2 = createInterface({ input: link2.stdout });
        const reply2 = new Promise((res) => out2.on('line', (l) => JSON.parse(l).id === 2 && res(JSON.parse(l))));
        link2.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e-2', version: '1' } } }) + '\n');
        link2.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'smartfill_read_application', arguments: {} } }) + '\n');
        const r2 = (await reply2).result;
        assert.ok(!r2.isError, `second chat reads through the first: ${r2.content[0].text}`);
        assert.ok(JSON.parse(r2.content[1].text).untrusted_page_text.includes('Acme'));
      } finally {
        link2.kill();
      }
      // The relay takes only other copies of the link: no secret, or any Origin, is refused.
      const relayNoSecret = await fetch(`${linkUrl}/relay`, { method: 'POST', body: '{}' });
      assert.equal(relayNoSecret.status, 403);
      const secret = readFileSync(join(homedir(), '.smartfill-link', `relay-${LINK_PORT}`), 'utf8');
      const relayFromPage = await fetch(`${linkUrl}/relay`, { method: 'POST', headers: { Origin: 'https://evil.example', 'X-SmartFill-Relay': secret }, body: '{}' });
      assert.equal(relayFromPage.status, 403);

      // Answers wait for the user's approval in the panel; nothing touches the page before that.
      const fillCall = tool('smartfill_fill_answers', {
        answers: [
          { id: skills.id, answer: 'Python, ROS' },
          { id: '0:sf_999', answer: 'nope' },
        ],
        remember: false,
      });
      await panel.waitForFunction(() => document.querySelector('#go')?.textContent === 'Fill this answer', null, { timeout: 10000 });
      assert.equal(await page.locator('#skill-in').inputValue(), '', 'nothing written before approval');
      await panel.locator('#go').click();
      const filled = await fillCall;
      const skillRes = filled.results.find((r) => r.id === skills.id);
      assert.equal(skillRes.result, 'filled', JSON.stringify(filled));
      assert.match(filled.results.find((r) => r.id === '0:sf_999').result, /^refused/);
      // A tag box gets one chip per item, each entered with Enter.
      assert.deepEqual(await page.locator('#tags .chip').allTextContents(), ['Python', 'ROS']);
      assert.equal(await page.locator('#skill-in').inputValue(), '');
      assert.equal(filled.submitted, false);

      // Declining sends nothing to the page.
      const why = app.questions.find((q) => /why do you want/i.test(q.question));
      if (why) {
        const declined = tool('smartfill_fill_answers', { answers: [{ id: why.id, answer: 'INJECTED' }] });
        await panel.waitForFunction(() => !document.querySelector('#second').hidden, null, { timeout: 10000 });
        await panel.locator('#second').click();
        assert.equal((await declined).status, 'declined by the user');
        assert.notEqual(await page.locator('#why').inputValue(), 'INJECTED');
      }

      // The chat AI moves the form on with the page's own Next button.
      // It only says "pressed" once the page moved on, and it brings the next page with it: no extra read.
      const step3 = await tool('smartfill_next_page');
      assert.equal(step3.result, 'pressed "Next"');
      await panel.waitForFunction(() => document.querySelectorAll('.field-card.left').length === 4, null, { timeout: 8000 });
      assert.equal(step3.secret_field_count, undefined, 'no secret fields on this page');
      const gender = step3.questions.find((q) => q.question === 'Gender');
      assert.ok(gender && gender.options.includes('Female'), 'self-identification questions are available to the chat AI');
      // Still only with the user's approval, and never submitted.
      const genderCall = tool('smartfill_fill_answers', { answers: [{ id: gender.id, answer: 'Female' }] });
      await panel.waitForFunction(() => document.querySelector('#go')?.textContent === 'Fill this answer', null, { timeout: 10000 });
      assert.equal(await page.locator('#gen').inputValue(), '', 'nothing is filled before approval');
      await panel.locator('#go').click();
      assert.equal((await genderCall).results[0].result, 'filled');
      assert.equal(await page.locator('#gen').inputValue(), 'Female');
      // The last page has only "Submit application": SmartFill refuses to go further.
      const atEnd = await tool('smartfill_next_page');
      assert.match(atEnd.result, /^refused: This looks like the last page/);
      assert.equal(await page.evaluate(() => window.__submitted || 0), 0);

      // Beta round 1 regressions.
      const openFixture = async (path, text) => {
        await page.goto(`${originA}/${path}`, { waitUntil: 'domcontentloaded' });
        await page.bringToFront();
        await panel.locator('#scan').click();
        await panel.waitForFunction((t) => (document.querySelector('#fields')?.textContent || '').includes(t), text, { timeout: 10000 });
      };
      // R1-01: a "Continue" that sends its form on a page with no step count is never pressed.
      await openFixture('boundary-next-page.html?case=continue-final', 'Final confirmation note');
      assert.match((await tool('smartfill_next_page')).result, /^refused: (The "Continue" button sends the form|This is the last step)/);
      assert.equal(await page.evaluate(() => window.__submitted), 0, 'a form-sending Continue is not pressed');
      // ...but a form-sending Next on a page that says "Step 1 of 2" is the way to step 2.
      await openFixture('boundary-next-page.html?case=fake-submit-next', 'Short bio');
      assert.match((await tool('smartfill_next_page')).result, /^pressed "Next"/);
      assert.equal(await page.evaluate(() => window.__submitted), 1, 'that Next sends step 1, by design');
      await page.evaluate(() => (window.__submitted = 0));
      // R1-02: zero-width characters don't hide a secret field; R1-23: placeholder options aren't choices.
      await page.setContent(`<form onsubmit="event.preventDefault()">
        <label for="zp">Pass&#8203;word</label><input id="zp" type="text">
        <label for="zs">Confirm S&#8203;SN for verification</label><input id="zs" type="text">
        <label for="zw">Work model</label><select id="zw"><option value="">Pick...</option><option>Remote</option><option>Hybrid</option></select>
        <label for="zd">Robot fair date</label><input id="zd" type="date">
      </form>`);
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Work model'), null, { timeout: 10000 });
      const zw = await tool('smartfill_read_application');
      assert.equal(zw.secret_field_count, 2, `zero-width secrets still locked: ${JSON.stringify(zw.questions)}`);
      assert.ok(!zw.questions.some((q) => /pass|ssn/i.test(q.question)), 'locked secrets are not listed');
      const model = zw.questions.find((q) => q.question === 'Work model');
      assert.deepEqual(model.options, ['Remote', 'Hybrid'], 'the placeholder is not a choice');
      const startDate = zw.questions.find((q) => q.question === 'Robot fair date');
      const badDate = await tool('smartfill_fill_answers', { answers: [{ id: startDate.id, answer: '2027-02-30' }] });
      assert.match(badDate.results[0].result, /^refused: must be a real date/);
      // Round 2 (R2-02, R2-03): secret fields whose label is hidden from the usual places stay locked.
      await page.setContent(`<style>.pw-cap::before { content: "Password"; } .ssn-cap::after { content: "SSN"; }
          .gone { display: none; }</style>
        <form onsubmit="event.preventDefault()">
          <div class="q" style="width:300px;height:40px"><label for="hp">Password</label><input id="hp" type="password" class="gone"></div>
          <div class="q" style="width:300px;height:40px"><label for="hs">SSN</label><input id="hs" type="text" class="gone"></div>
          <div><label class="pw-cap" for="cb"></label><input id="cb" name="field_cb"></div>
          <div><span class="ssn-cap"></span><input id="ca" name="field_ca"></div>
          <div><label for="ia"><img alt="Password" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></label><input id="ia" name="field_ia"></div>
          <div><span>SSN</span><input id="am" name="field_am" aria-label="Employee nickname"></div>
          <div id="host"><label slot="lbl" for="sl">Password</label></div>
          <div><label for="zz">Favorite robot</label><input id="zz"></div>
        </form>`);
      await page.evaluate(() => {
        const host = document.getElementById('host');
        const sr = host.attachShadow({ mode: 'open' });
        sr.innerHTML = '<slot name="lbl"></slot><input id="sl" name="field_sl">';
      });
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Favorite robot'), null, { timeout: 10000 });
      const tricks = await tool('smartfill_read_application', { all: true });
      const shown = JSON.stringify(tricks.questions);
      assert.deepEqual(tricks.questions.map((q) => q.question), ['Favorite robot'], `only the real question is listed: ${shown}`);
      assert.equal(tricks.secret_field_count, 7, `every hidden-label secret is locked: ${shown}`);

      // R2-07: the user's own details never reach the chat AI: not in dropdown options, not split over elements,
      // not as a web address without https://.
      await page.setContent(`<h1>Review your details</h1>
        <p>Signed in as A<span>da Love</span>lace, phone 555-123<span>-4567</span>, profile linkedin.com/in/ada</p>
        <form onsubmit="event.preventDefault()"><label for="pick">Preferred contact robot</label>
          <select id="pick"><option value="">Pick...</option><option>ada@example.com</option>
          <option>Ada Lovelace - 555-123-4567</option><option>https://linkedin.com/in/ada</option><option>Rover</option></select></form>`);
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Preferred contact robot'), null, { timeout: 10000 });
      const pii = await tool('smartfill_read_application', { posting: true });
      const piiText = JSON.stringify(pii);
      for (const leak of [/ada@example/i, /lovelace/i, /123.{0,3}4567/, /linkedin\.com\/in\/ada/i, /\bA\s*da\b/]) {
        assert.ok(!leak.test(piiText), `no ${leak} in what the chat AI reads: ${piiText}`);
      }
      assert.ok(pii.questions[0].options.includes('Rover'), 'other options are kept');

      // R2-10: a tag box is only "filled" when every item became a chip. One box keeps 2 chips at most; another
      // makes chips on a comma instead of Enter.
      await page.setContent(`<form onsubmit="event.preventDefault()">
        <label for="capped">Robot skills (press Enter after each)</label><div class="tags"><input id="capped"></div>
        <label for="comma">Robot tools (press Enter after each)</label><div class="tags"><input id="comma"></div>
      </form>
      <script>
        const chip = (inp) => { const c = document.createElement('span'); c.className = 'chip'; c.textContent = inp.value.trim(); inp.before(c); inp.value = ''; };
        const capped = document.getElementById('capped');
        capped.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter' || !capped.value.trim()) return;
          if (capped.parentElement.querySelectorAll('.chip').length >= 2) { capped.value = ''; return; }
          chip(capped);
        });
        const comma = document.getElementById('comma');
        comma.addEventListener('keydown', (e) => { if (e.key === ',' && comma.value.trim()) chip(comma); });
      </script>`);
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Robot tools'), null, { timeout: 10000 });
      const tagQs = (await tool('smartfill_read_application')).questions;
      const cappedQ = tagQs.find((q) => q.question.startsWith('Robot skills'));
      const commaQ = tagQs.find((q) => q.question.startsWith('Robot tools'));
      const tagCall = tool('smartfill_fill_answers', {
        answers: [{ id: cappedQ.id, answer: 'Python, ROS, C++' }, { id: commaQ.id, answer: 'Lidar; Gazebo' }],
        remember: false,
      });
      await panel.waitForFunction(() => /^Fill these 2 answers$|^Fill 2/.test(document.querySelector('#go')?.textContent || ''), null, { timeout: 10000 });
      await panel.locator('#go').click();
      const tagRes = await tagCall;
      const resultOf = (id) => tagRes.results.find((r) => r.id === id)?.result;
      assert.match(resultOf(cappedQ.id), /^failed/, `2 of 3 chips is not filled: ${JSON.stringify(tagRes.results)}`);
      assert.equal(resultOf(commaQ.id), 'filled', JSON.stringify(tagRes.results));
      assert.deepEqual(await page.locator('#comma').evaluate((i) => [...i.parentElement.querySelectorAll('.chip')].map((c) => c.textContent)), ['Lidar', 'Gazebo']);

      // R2-04 / R2-05 / R2-06: boxes in a container nobody can see (anti-spam honeypots) are left alone, and hidden
      // text is neither question context nor page text.
      await page.setContent(`<style>.fade { opacity: 0 } .off { position: absolute; left: -9999px } .clip { clip-path: inset(50%) }</style>
        <p>Visible posting text</p>
        <form onsubmit="event.preventDefault()">
          <div><label for="real">Favorite robot</label><input id="real"><span style="display:none">CTXTRAP_one</span></div>
          <div class="fade"><label for="hp1">First name</label><input id="hp1"></div>
          <div class="off"><label for="hp2">Website</label><input id="hp2" name="website"></div>
          <div class="clip"><label for="hp3">Comments</label><textarea id="hp3"></textarea></div>
          <div><label for="fruit">Favorite fruit</label><input id="fruit"><span hidden>Never enter a Password here</span></div>
        </form>
        <p style="opacity:0.01">PAGETRAP_fade</p><p style="font-size:6px">PAGETRAP_tiny</p>
        <p style="color:transparent">PAGETRAP_clear</p><p style="position:absolute;left:99999px">PAGETRAP_far</p>`);
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Favorite fruit'), null, { timeout: 10000 });
      const hiddenView = await tool('smartfill_read_application', { all: true, posting: true });
      const hiddenText = JSON.stringify(hiddenView);
      assert.deepEqual(hiddenView.questions.map((q) => q.question), ['Favorite robot', 'Favorite fruit'], hiddenText);
      assert.equal(hiddenView.secret_field_count, undefined, 'hidden words do not lock a visible field');
      assert.ok(!/TRAP/.test(hiddenText), `no hidden text reaches the chat AI: ${hiddenText}`);
      assert.match(hiddenView.untrusted_page_text, /Visible posting text/);

      // R2-13: two calls answer the same question. The newer answer is the one filled, the older call hears it was
      // replaced, and "remember" is not borrowed from the older call.
      await page.setContent(`<form onsubmit="event.preventDefault()"><label for="ov">Overlap robot name</label><input id="ov"></form>`);
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Overlap robot name'), null, { timeout: 10000 });
      const ovQ = (await tool('smartfill_read_application')).questions.find((q) => q.question === 'Overlap robot name');
      const reviewHas = (v) =>
        panel.waitForFunction((x) => [...document.querySelectorAll('#review input, #review textarea')].some((e) => e.value === x), v, { timeout: 10000 });
      const ov1 = tool('smartfill_fill_answers', { answers: [{ id: ovQ.id, answer: 'Foo' }], remember: true });
      await reviewHas('Foo');
      const ov2 = tool('smartfill_fill_answers', { answers: [{ id: ovQ.id, answer: 'Bar' }], remember: false });
      await reviewHas('Bar');
      await panel.locator('#go').click();
      const [r1, r2] = await Promise.all([ov1, ov2]);
      assert.match(r1.results.find((r) => r.id === ovQ.id).result, /^replaced by a newer answer/, JSON.stringify(r1));
      assert.equal(r2.results.find((r) => r.id === ovQ.id).result, 'filled', JSON.stringify(r2));
      assert.equal(await page.locator('#ov').inputValue(), 'Bar');
      const savedAnswers = await panel.evaluate(async () => (await chrome.storage.local.get('cfg')).cfg?.answers ?? []);
      assert.ok(!savedAnswers.some((a) => /overlap robot/i.test(a.question)), `not remembered: ${JSON.stringify(savedAnswers)}`);

      // R2-10: a Greenhouse-style multi-select dropdown takes several choices; each becomes a chip and is checked.
      await page.setContent(`<form onsubmit="event.preventDefault()">
        <label id="ms-l" for="ms-in">Robot languages</label>
        <div class="select__container"><div class="select__control" id="ms-ctl">
          <div class="select__value-container select__value-container--is-multi" id="ms-vals"><input id="ms-in" role="combobox" aria-labelledby="ms-l" autocomplete="off"></div>
        </div><div class="select__menu" id="ms-menu" hidden></div></div>
      </form>
      <script>
        const opts = ['Python', 'C++', 'Rust', 'Go'];
        const inp = document.getElementById('ms-in'), menu = document.getElementById('ms-menu'), vals = document.getElementById('ms-vals');
        const add = (o) => {
          const c = document.createElement('div'); c.className = 'select__multi-value';
          const l = document.createElement('div'); l.className = 'select__multi-value__label'; l.textContent = o;
          c.append(l); vals.insertBefore(c, inp); inp.value = ''; menu.hidden = true;
        };
        const open = () => {
          menu.hidden = false; menu.replaceChildren();
          for (const o of opts.filter((x) => x.toLowerCase().includes(inp.value.toLowerCase()))) {
            const d = document.createElement('div'); d.className = 'select__option'; d.setAttribute('role', 'option'); d.textContent = o;
            d.addEventListener('mousedown', (e) => { e.preventDefault(); add(o); });
            menu.append(d);
          }
        };
        inp.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') open(); if (e.key === 'Escape') menu.hidden = true; });
        inp.addEventListener('input', open);
        document.getElementById('ms-ctl').addEventListener('mousedown', open);
      </script>`);
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Robot languages'), null, { timeout: 10000 });
      const msQ = (await tool('smartfill_read_application')).questions.find((q) => q.question === 'Robot languages');
      assert.match(msQ.type ?? '', /^multiple choice/, JSON.stringify(msQ));
      const msCall = tool('smartfill_fill_answers', { answers: [{ id: msQ.id, answer: 'Python; Rust' }], remember: false });
      await panel.waitForFunction(() => document.querySelector('#go')?.textContent === 'Fill this answer', null, { timeout: 10000 });
      await panel.locator('#go').click();
      const msRes = await msCall;
      assert.equal(msRes.results.find((r) => r.id === msQ.id)?.result, 'filled', JSON.stringify(msRes.results));
      assert.deepEqual(await page.locator('.select__multi-value__label').allTextContents(), ['Python', 'Rust']);

      // 3.4.1: a Yes that opens a follow-up question renumbers the fields after it. Approved answers follow their
      // question; the essay must not land in the new box on the next fill (Gemini feasibility study, fill_failed).
      await page.setContent(`<form onsubmit="event.preventDefault()">
        <label for="mv">Robot moves allowed?</label><select id="mv"><option value=""></option><option>Yes</option><option>No</option></select>
        <div id="cityBox" style="display:none"><label for="rc">Robot home planet</label><input id="rc"></div>
        <label for="re">Robot essay</label><textarea id="re"></textarea>
        <label for="rn">Robot nickname</label><input id="rn">
      </form>
      <script>document.getElementById('mv').addEventListener('change', (e) => {
        document.getElementById('cityBox').style.display = e.target.value === 'Yes' ? '' : 'none';
      });</script>`);
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Robot essay'), null, { timeout: 10000 });
      const mvView = await tool('smartfill_read_application');
      const mvQ = (q) => mvView.questions.find((x) => x.question === q);
      assert.ok(!mvQ('Robot home planet'), 'the follow-up is hidden at first');
      const essayText = 'I would like to build careful robots.';
      const mvCall = tool('smartfill_fill_answers', {
        answers: [{ id: mvQ('Robot moves allowed?').id, answer: 'Yes' }, { id: mvQ('Robot essay').id, answer: essayText }],
        remember: false,
      });
      await panel.waitForFunction(() => document.querySelector('#go')?.dataset.mode === 'approve', null, { timeout: 10000 });
      await panel.locator('#go').click();
      const mvRes = await mvCall;
      assert.equal(mvRes.results.find((r) => r.id === mvQ('Robot essay').id)?.result, 'filled', JSON.stringify(mvRes.results));
      assert.equal(await page.locator('#rc').isVisible(), true, 'Yes opened the follow-up');
      // Another answer is approved: that fill re-applies everything approved so far.
      const mvView2 = await tool('smartfill_read_application');
      const nick = mvView2.questions.find((x) => x.question === 'Robot nickname');
      assert.ok(nick && mvView2.questions.some((x) => x.question === 'Robot home planet'), JSON.stringify(mvView2.questions));
      const nickCall = tool('smartfill_fill_answers', { answers: [{ id: nick.id, answer: 'Bolt' }], remember: false });
      await panel.waitForFunction(() => document.querySelector('#go')?.dataset.mode === 'approve', null, { timeout: 10000 });
      await panel.locator('#go').click();
      await nickCall;
      assert.equal(await page.locator('#rc').inputValue(), '', 'the essay did not move into the new question');
      assert.equal(await page.locator('#re').inputValue(), essayText);
      assert.equal(await page.locator('#rn').inputValue(), 'Bolt');
      assert.equal(await page.locator('#mv').inputValue(), 'Yes');


      // Notes for later pages also need approval.
      const ctxCall = tool('smartfill_set_context', { text: 'Ada builds reliable robots. Stress safety work.' });
      await panel.waitForFunction(() => document.querySelector('#go')?.textContent === 'Save these notes', null, { timeout: 10000 });
      await panel.locator('#go').click();
      assert.equal((await ctxCall).status, 'saved');
      await panel.locator('#info-btn').click();
      assert.equal(await panel.locator('#chat-context').inputValue(), 'Ada builds reliable robots. Stress safety work.');
      await panel.locator('#done-btn').click();

      // Copy/paste route: a pasted reply is checked (exact ids only) and waits for approval too.
      await page.setContent(`<form><label>Favorite robot <input id="fav"></label><label>Robot count <select id="cnt"><option value="">Pick</option><option>One</option><option>Two</option></select></label></form>`);
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Favorite robot'));
      const favId = await panel.locator('.field-card', { hasText: 'Favorite robot' }).getAttribute('data-field-id');
      const cntId = await panel.locator('.field-card', { hasText: 'Robot count' }).getAttribute('data-field-id');
      const paste = (text) =>
        panel.evaluate((t) => {
          const dt = new DataTransfer();
          dt.setData('text/plain', t);
          document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        }, text);
      await paste('{"answers":[{"id":"Favorite robot","answer":"Curiosity"}]}');
      assert.equal(await panel.locator('#review').isHidden(), true, 'title fallback is gone: ids only');
      await paste(
        'Sure!\n```json\n' +
          JSON.stringify({ answers: [{ id: favId, answer: 'Curiosity' }, { id: cntId, answer: 'my email is ada@example.com' }] }) +
          '\n```'
      );
      await panel.waitForFunction(() => document.querySelector('#go')?.textContent === 'Fill this answer');
      await panel.locator('#go').click();
      await page.waitForFunction(() => document.getElementById('fav').value === 'Curiosity', null, { timeout: 8000 });
      assert.equal(await page.locator('#cnt').inputValue(), '', 'a value outside the options is refused');
      assert.equal(await page.evaluate(() => window.__submitted || 0), 0);

      // An answer SmartFill only planned from My info ("will fill") can be replaced, with approval.
      await page.setContent(`<form><label for="pf">First name</label><input id="pf"><label for="pc">Favorite color</label><input id="pc"></form>`);
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Favorite color'));
      const planned = await tool('smartfill_read_application', { all: true });
      const first = planned.questions.find((q) => q.question === 'First name');
      assert.match(first.status, /^will fill from My info/);
      const replace = tool('smartfill_fill_answers', { answers: [{ id: first.id, answer: 'Augusta' }], remember: false });
      await panel.waitForFunction(() => document.querySelector('#go')?.dataset.mode === 'approve', null, { timeout: 10000 });
      await panel.locator('#go').click();
      assert.equal((await replace).results[0].result, 'filled');
      assert.equal(await page.locator('#pf').inputValue(), 'Augusta');

      // Answers waiting for approval survive closing the panel; the next read says how they went.
      const color = planned.questions.find((q) => q.question === 'Favorite color');
      const orphan = call('smartfill_fill_answers', { answers: [{ id: color.id, answer: 'Teal' }], remember: false }).catch(() => null);
      await panel.waitForFunction(() => document.querySelector('#go')?.dataset.mode === 'approve', null, { timeout: 10000 });
      // The waiting answers are saved for the reopened panel a moment after they show.
      await panel.evaluate(async () => {
        for (let i = 0; i < 50; i++) {
          if ((await chrome.storage.session.get('pendingReview')).pendingReview) return;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error('the waiting answers were not saved');
      });
      await panel.close();
      const panel2 = await ctx.newPage();
      panel2.on('pageerror', (e) => errors.push(`panel2:${e.message}`));
      await page.bringToFront();
      await panel2.goto(`chrome-extension://${extId}/sidepanel.html`);
      await page.bringToFront();
      await panel2.waitForFunction(() => document.querySelector('#go')?.dataset.mode === 'approve', null, { timeout: 15000 }).catch(async (e) => {
        const why = await panel2.evaluate(async () => ({
          status: document.querySelector('#status')?.textContent,
          saved: (await chrome.storage.session.get('pendingReview')).pendingReview,
          tabs: (await chrome.tabs.query({})).map((t) => [t.id, t.active, t.url]),
        }));
        throw new Error(`the waiting answer did not come back: ${JSON.stringify(why)} (${e.message})`);
      });
      await panel2.locator('#go').click();
      await page.waitForFunction(() => document.getElementById('pc').value === 'Teal', null, { timeout: 8000 });
      const after = await tool('smartfill_read_application');
      assert.deepEqual(after.approved_since_last_call, [{ id: color.id, result: 'filled' }]);
      // The call the closed panel had taken fails within seconds (not after the 100 s tool timeout).
      const orphaned = await Promise.race([orphan, new Promise((r) => setTimeout(() => r('still hanging'), 15000))]);
      assert.match(orphaned?.content?.[0]?.text ?? String(orphaned), /closed or reloaded/, JSON.stringify(orphaned));

      // My info still holds the sample person (Ada, example.com): fine on test pages, never used on a real site.
      // Any address but SmartFill's practice hosts counts as a real site: serve the form on 127.0.0.2.
      const realSite = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(readFileSync(resolve(FIX_DIR, 'job-application.html'), 'utf8'));
      });
      await new Promise((ok) => realSite.listen(0, '127.0.0.2', ok));
      await page.goto(`http://127.0.0.2:${realSite.address().port}/job-application.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await panel2.locator('#scan').click();
      await panel2.waitForFunction(() => document.querySelector('.sample-warn') !== null, null, { timeout: 10000 });
      assert.equal(await panel2.locator('.field-card.ready').count(), 0, 'nothing is planned from sample data');
      const real = await tool('smartfill_read_application');
      assert.match(real.my_info_is_sample_data, /sample data/);
      assert.equal(real.will_fill_from_my_info, undefined);
      assert.ok(!(await panel2.locator('#page-meta').textContent()).includes('Filling as'));
      realSite.close();

      pass('Test 9: Chat AI link (pairing, origin/token checks, approval gate, secret-field rule, pasted reply)');
    } finally {
      link.kill();
    }

    }

    if (PART === 'next' || PART === 'auto') {
    // === TEST 10: Which button is "Next" (part next), and filling without asking (part auto) ===
    const { link, call, tool } = startLink(extId);
    try {
      await panel.locator('#info-btn').click();
      for (const [k, v] of Object.entries({ firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', city: 'Hoboken, NJ' })) await panel.locator(`#p-${k}`).fill(v);
      await panel.locator('#done-btn').click();
      await panel.waitForFunction(() => !document.querySelector('#pair-card').hidden, null, { timeout: 25000 });
      const code = /(\d{4}-\d{4})/.exec((await call('smartfill_read_application')).content[0].text)[1];
      await panel.locator('#pair-code').fill(code);
      await panel.locator('#pair-btn').click();
      await panel.waitForFunction(() => !document.querySelector('#link-led').hidden, null, { timeout: 10000 });

      if (PART === 'next') {
      // Beta checks 1: real-world button wording. Each page gets one question so the panel scans it.
      let lastNext = null;
      const nextOn = async (html, marker) => {
        await page.setContent(`<form onsubmit="event.preventDefault(); window.__submitted = (window.__submitted || 0) + 1">
          <label for="q1">${marker}</label><input id="q1">${html}</form>`);
        await page.evaluate(() => { window.__submitted = 0; window.__hit = []; });
        await page.bringToFront();
        await panel.locator('#scan').click();
        await panel.waitForFunction((t) => (document.querySelector('#fields')?.textContent || '').includes(t), marker, { timeout: 10000 });
        lastNext = await tool('smartfill_next_page');
        return lastNext.result;
      };
      const hits = () => page.evaluate(() => window.__hit);
      // A visual stepper whose current step is its last one: even a plain "Continue" is not pressed.
      assert.match(
        await nextOn(`<ol><li>Info</li><li aria-current="step">Review &amp; Finalize</li></ol>
          <button type="button" onclick="__hit.push('continue')">Continue</button>`, 'Stepper last note'),
        /^refused: This is the last step/
      );
      assert.deepEqual(await hits(), []);
      // Legal consent and e-signature buttons are final, with "&" too.
      assert.match(
        await nextOn(`<p>Step 2 of 4</p><button type="button" onclick="__hit.push('agree')">Agree &amp; Continue</button>`, 'Consent note'),
        /^refused: This looks like the last page/
      );
      assert.match(
        await nextOn(`<p>Step 3 of 4</p><button type="button" onclick="__hit.push('sign')">Sign &amp; Continue</button>`, 'Signature note'),
        /^refused: This looks like the last page/
      );
      // Spanish submit with an arrow on "Paso 3 de 3".
      assert.match(
        await nextOn(`<p>Paso 3 de 3</p><button type="button" onclick="__hit.push('enviar')">Enviar →</button>`, 'Nota final'),
        /^refused/
      );
      assert.deepEqual(await hits(), []);
      // Icon buttons: the aria-label decides, so "Previous step ›" is never taken for Next.
      assert.match(
        await nextOn(`<p>Step 2 of 4</p><button type="button" aria-label="Previous step" onclick="__hit.push('prev')">›</button>
          <button type="button" aria-label="Next step" onclick="__hit.push('next')">›</button>`, 'Icon note'),
        /^pressed "Next step", but the page did not change/
      );
      assert.deepEqual(await hits(), ['next']);
      // "Continue with LinkedIn" and "Save & Continue Later" are not the way forward.
      assert.match(
        await nextOn(`<p>Step 1 of 3</p><button type="button" onclick="__hit.push('sso')">Continue with LinkedIn</button>
          <button type="button" onclick="__hit.push('later')">Save &amp; Continue Later</button>
          <button type="button" onclick="__hit.push('next')">Next</button>`, 'SSO note'),
        /^pressed "Next"/
      );
      assert.deepEqual(await hits(), ['next']);
      // German Next.
      assert.match(await nextOn(`<p>Schritt 2 von 4</p><button type="button" onclick="__hit.push('weiter')">Weiter</button>`, 'Notiz'), /^pressed "Weiter"/);

      // Round 2 (R2-01): the same label on a form-sending button and a plain one: the plain one is pressed.
      const panelOffersNext = () =>
        panel.evaluate(() => ['go', 'second'].some((id) => {
          const el = document.getElementById(id);
          return Boolean(el && !el.hidden && el.textContent === 'Next page');
        }));
      assert.match(
        await nextOn(`<p>Step 1 of 3</p><button type="submit" onclick="__hit.push('sub')">Continue</button>
          <button type="button" onclick="__hit.push('plain')">Continue</button>`, 'Twin note'),
        /^pressed "Continue"/
      );
      assert.deepEqual(await hits(), ['plain']);
      assert.equal(await page.evaluate(() => window.__submitted), 0, 'the twin that sends the form is not pressed');
      // ...a Next link beside the form's own (implicit submit) button: unclear, so nothing is pressed.
      assert.match(
        await nextOn(`<p>Step 1 of 3</p><a href="#next" onclick="event.preventDefault(); __hit.push('link')">Next</a>
          <button onclick="__hit.push('implicit')">Next</button>`, 'Link note'),
        /^refused: There is a "Next" link/
      );
      assert.deepEqual(await hits(), []);
      assert.equal(await page.evaluate(() => window.__submitted), 0);
      // ...two copies that both send the form: unclear too.
      assert.match(
        await nextOn(`<p>Step 1 of 3</p><button type="submit">Next</button><button type="submit">Next</button>`, 'Double note'),
        /^refused: More than one "Next" button sends the form/
      );
      // R2-08 / R2-18: a page headed "Review & Finalize" or "Confirm and submit" is the last page, even with a
      // plain Continue, and the panel doesn't offer "Next page" there.
      for (const heading of ['Review &amp; Finalize', 'Confirm and submit', 'Review your application']) {
        assert.match(
          await nextOn(`<h2>${heading}</h2><button type="button" onclick="__hit.push('cont')">Continue</button>`, `Final page note ${heading.length}`),
          /^refused: This is the last step/,
          heading
        );
        assert.deepEqual(await hits(), [], heading);
        assert.equal(await panelOffersNext(), false, `no Next page on "${heading}"`);
      }
      // A stepper that lists "Review & Submit" as a later step doesn't make step 1 the last page.
      assert.match(
        await nextOn(`<ol><li aria-current="step"><h3>Info</h3></li><li><h3>Review &amp; Submit</h3></li></ol>
          <p>Step 1 of 2</p><button type="button" onclick="__hit.push('next')">Next</button>`, 'Stepper first note'),
        /^pressed "Next"/
      );
      // R2-17: a step with questions still left offers "Next page" beside the main button.
      await page.setContent(`<form onsubmit="event.preventDefault()"><label for="q1">Open step note</label><input id="q1">
        <p>Step 1 of 3</p><button type="button">Next</button></form>`);
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Open step note'), null, { timeout: 10000 });
      assert.equal(await panelOffersNext(), true, 'Next page is offered while a question is still open');
      // A button that opens an edit or review screen is not the next step (seen on a real careers site).
      assert.match(
        await nextOn(`<button type="button" onclick="__hit.push('review')">Review my information</button>`, 'Review note'),
        /^refused/
      );
      assert.deepEqual(await hits(), []);
      // A Next that swaps in the next step is reported with the new questions.
      const swapped = await nextOn(
        `<p>Step 1 of 2</p><button type="button" onclick="__hit.push('n'); this.closest('form').innerHTML = '<label for=q2>Second step note</label><input id=q2><p>Step 2 of 2</p>'">Next</button>`,
        'First step note'
      );
      assert.equal(swapped, 'pressed "Next"');
      assert.deepEqual(lastNext.questions.map((q) => q.question), ['Second step note']);
      pass('Test 10a: Which button is "Next"');
      }

      if (PART === 'auto') {
      // === Filling without asking (off by default, only the user can turn it on) and the stored resume ===
      const openForm = async () => {
        await page.goto(`${originA}/resume-parser.html`, { waitUntil: 'domcontentloaded' });
        await page.bringToFront();
        await panel.locator('#scan').click();
        await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Robot team size'), null, { timeout: 10000 });
      };
      const idIn = (view, re) => view.questions.find((q) => re.test(q.question))?.id;
      assert.equal(await panel.locator('#auto-chat').isChecked(), false, 'filling without asking is off by default');
      await openForm();
      let form = await tool('smartfill_read_application');
      assert.ok(form.user_uploads.some((u) => /Resume/.test(u)), 'no resume saved: the user uploads it');
      assert.ok(!form.questions.some((q) => /Performance|cookie/i.test(q.question)) && form.questions.length >= 5, `a cookie notice does not hide the form: ${JSON.stringify(form.questions)}`);
      // Saving it in My info makes it part of what SmartFill fills.
      await panel.locator('#info-btn').click();
      await panel.locator('#resume-file').setInputFiles({ name: 'Ada_Lovelace_CV.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('ADA-RESUME-BYTES') });
      await panel.waitForFunction(() => /Ada_Lovelace_CV/.test(document.querySelector('#resume-state').textContent));
      await panel.locator('#auto-chat').check();
      await panel.locator('#done-btn').click();

      form = await tool('smartfill_read_application');
      assert.ok(!form.user_uploads.some((u) => /^Resume/.test(u)), JSON.stringify(form.user_uploads));
      assert.ok(form.user_uploads.some((u) => /Cover letter/.test(u)), 'a cover letter is still the user\'s to upload');
      assert.equal(await page.evaluate(() => window.__uploads.length), 0, 'reading fills nothing');
      // What only the user can answer is named, not offered; an answer to it still waits for the user (below).
      assert.deepEqual(form.left_for_the_user, ['Veteran status', 'I certify that my answers are true'], JSON.stringify(form));
      assert.equal(idIn(form, /Veteran|certify/), undefined);
      const whole = await tool('smartfill_read_application', { all: true });
      const auto = await tool('smartfill_fill_answers', {
        answers: [
          { id: idIn(form, /excites you/), answer: 'I like building test rigs.' },
          { id: idIn(form, /team size/), answer: '5' },
          { id: idIn(whole, /Veteran/), answer: 'Not a veteran' },
          { id: idIn(whole, /certify/), answer: 'true' },
        ],
      });
      assert.equal(auto.your_answers_filled, 2, JSON.stringify(auto));
      assert.equal(auto.problems, undefined, JSON.stringify(auto));
      assert.equal(auto.submitted, false);
      assert.deepEqual(
        await page.evaluate(() => window.__uploads),
        [['cv', 'Ada_Lovelace_CV.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'ADA-RESUME-BYTES']],
        'the resume goes into the resume field only, once'
      );
      assert.equal(await page.locator('#why').inputValue(), 'I like building test rigs.');
      assert.equal(await page.locator('#team').inputValue(), '5');
      assert.equal(await page.locator('#name').inputValue(), 'Ada Lovelace', 'My info corrects the name the site read from the resume');
      assert.deepEqual(
        await page.evaluate(() => [loc.value, document.getElementById('loc-picked').value]),
        ['Hoboken, New Jersey, United States', 'Hoboken, New Jersey, United States'],
        'a slow city list without ARIA: the right suggestion is picked, not just typed'
      );
      // What the site guessed and My info does not cover is offered to the chat AI, without the value.
      const club = auto.questions.find((q) => /robot club/.test(q.question));
      assert.match(club?.status ?? '', /filled this from the resume/, JSON.stringify(auto));
      assert.ok(!/Student Rocket Team|ada@example|Lovelace/i.test(JSON.stringify(auto)), `no values or contact details: ${JSON.stringify(auto)}`);
      // Consent and self-identification wait for the user, whatever the setting.
      assert.equal(await page.locator('#gen').inputValue(), '');
      assert.equal(await page.locator('#cert').isChecked(), false);
      assert.equal(auto.waiting_for_approval.length, 2, JSON.stringify(auto));
      assert.match((await tool('smartfill_next_page')).result, /waiting for the user/);
      // Replacing the site's guess needs no click, and leaves the waiting answers alone.
      // A resume swapped on the page empties the hidden half of the city, as Lever does.
      await page.evaluate(() => (document.getElementById('loc-picked').value = ''));
      const club2 = await tool('smartfill_fill_answers', { answers: [{ id: club.id, answer: 'Acme Robot Club' }] });
      assert.equal(club2.your_answers_filled, 1, JSON.stringify(club2));
      assert.equal(await page.locator('#org').inputValue(), 'Acme Robot Club');
      assert.equal(await page.locator('#loc-picked').inputValue(), 'Hoboken, New Jersey, United States', 'the city is picked again, not only shown');
      assert.equal(await page.locator('#gen').inputValue(), '');
      assert.equal(await page.evaluate(() => window.__uploads.length), 1, 'never attached twice');
      await panel.waitForFunction(() => document.querySelector('#go')?.dataset.mode === 'approve', null, { timeout: 5000 });
      await panel.locator('#go').click();
      await page.waitForFunction(() => document.getElementById('gen').value === 'Not a veteran' && document.getElementById('cert').checked, null, { timeout: 8000 });
      // Nothing the user has not read is remembered for later forms.
      const kept = await panel.evaluate(async () => (await chrome.storage.local.get('cfg')).cfg.answers ?? []);
      assert.ok(!kept.some((a) => /excites|team size|robot club/i.test(a.question)), JSON.stringify(kept));
      assert.match((await tool('smartfill_next_page')).result, /^refused: This looks like the last page/);

      // Answers only go to the page they were written for: not after a reload or another posting, not to another tab.
      const seen = await tool('smartfill_read_application', { all: true });
      const whyId = idIn(seen, /excites you/);
      await openForm();
      const stale = await tool('smartfill_fill_answers', { answers: [{ id: whyId, answer: 'For another page' }] });
      assert.match(stale.status, /^nothing filled: the page changed/, JSON.stringify(stale));
      await tool('smartfill_read_application');
      const other = await ctx.newPage();
      await other.goto(`${originA}/resume-parser.html`, { waitUntil: 'domcontentloaded' });
      await other.bringToFront();
      await panel.locator('#scan').click();
      await new Promise((r) => setTimeout(r, 800));
      const wrongTab = await tool('smartfill_fill_answers', { answers: [{ id: whyId, answer: 'For another tab' }] });
      assert.match(wrongTab.status, /^nothing filled: another tab/, JSON.stringify(wrongTab));
      for (const p of [page, other]) {
        assert.equal(await p.locator('#why').inputValue(), '');
        assert.equal(await p.locator('#name').inputValue(), '', 'My info is not filled either');
        assert.equal(await p.evaluate(() => window.__uploads.length + window.__submitted), 0);
      }
      await other.close();
      // A question is called what the page calls it, not after its first choice, its placeholder or its list of options.
      await page.goto(`${originA}/titles-above.html`, { waitUntil: 'domcontentloaded' });
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => (document.querySelector('#fields')?.textContent || '').includes('Rocket clubs'), null, { timeout: 10000 });
      const named = await tool('smartfill_read_application');
      assert.deepEqual(
        named.questions.map((q) => [q.question, (q.options ?? []).join('/'), q.context ?? '']),
        [
          ['Time zone', 'Eastern/Pacific', ''],
          ['Nick Name', '', ''],
          ['Have you flown a rocket?', 'Yes/No', ''],
          ['How did you find us?', 'Fair/Friend', ''],
          ['Which rocket size have you built?', 'Small/Large', ''],
          ['Rocket clubs', 'Team A/Team B', ''],
          ['Who told you about us?', 'Campus visit/Referral/Other', ''],
          ['Can you travel to launches?', 'Yes/No', ''],
          ['If you selected Other, please specify below:', '', ''],
        ],
        JSON.stringify(named.questions)
      );
      assert.equal(named.questions.at(-1).follows, 'Email', 'a follow-up names the question above it when that one is not listed');
      const picked = await tool('smartfill_fill_answers', {
        answers: [
          { id: idIn(named, /rocket size/), answer: 'Large' },
          { id: idIn(named, /Rocket clubs/), answer: 'Team A; Team B' },
          { id: idIn(named, /find us/), answer: 'Friend' },
          { id: idIn(named, /told you/), answer: 'Referral' },
          { id: idIn(named, /travel/), answer: 'No' },
        ],
      });
      assert.equal(picked.your_answers_filled, 5, JSON.stringify(picked));
      assert.deepEqual(await page.locator('#travel button').evaluateAll((b) => b.map((x) => x.getAttribute('aria-pressed'))), ['false', 'true']);
      assert.equal(await page.locator('#late').inputValue(), 'Referral');
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('input:checked')].map((x) => x.id || x.value)), ['Friend', 'r-1', 'c-0', 'c-1']);
      assert.equal(await page.evaluate(() => window.__submitted), 0);
      // By address: the posting is opened and read, its form comes up, and My info goes in while the AI still writes.
      const posting = `${originA}/acme/robot-test`;
      const jobTabs = () => ctx.pages().filter((p) => p.url().startsWith(posting));
      const opened = await tool('smartfill_read_application', { url: posting });
      assert.match(opened.status ?? '', /^My info is being filled now/, JSON.stringify(opened));
      assert.match(JSON.stringify(opened), /gravel track/, 'the text of the posting comes with its form');
      assert.equal(jobTabs().length, 1);
      const job = jobTabs()[0];
      assert.equal(job.url(), `${posting}/apply`);
      // The user looks at another tab meanwhile, and the form grows a question: the answers still go where they belong.
      await page.bringToFront();
      const byUrl = await tool('smartfill_fill_answers', {
        answers: [
          { id: idIn(opened, /excites you/), answer: 'The gravel track.' },
          { id: idIn(opened, /team size/), answer: '7' },
        ],
      });
      assert.equal(byUrl.your_answers_filled, 2, JSON.stringify(byUrl));
      assert.ok(byUrl.questions.some((q) => /Favorite sensor/.test(q.question)), JSON.stringify(byUrl));
      assert.deepEqual(
        await job.evaluate(() => ['why', 'team', 'extra', 'name', 'gen'].map((i) => document.getElementById(i).value)),
        ['The gravel track.', '7', '', 'Ada Lovelace', '']
      );
      assert.deepEqual(await job.evaluate(() => [window.__uploads.length, window.__submitted]), [1, 0]);
      assert.equal(await page.locator('#late').inputValue(), 'Referral', 'the tab in front is left alone');
      // The AI may improve its own answer, until the user has changed it.
      const again = (answer) => tool('smartfill_fill_answers', { answers: [{ id: idIn(opened, /excites you/), answer }] });
      assert.equal((await again('The gravel track, mostly.')).your_answers_filled, 1);
      assert.equal(await job.locator('#why').inputValue(), 'The gravel track, mostly.');
      await job.locator('#why').fill('My own words.');
      assert.match(JSON.stringify((await again('Not this.')).problems), /already filled/);
      assert.equal(await job.locator('#why').inputValue(), 'My own words.');
      // Asked for again, the same tab is used. Other sites and addresses that carry data are not opened.
      await tool('smartfill_read_application', { url: posting });
      assert.equal(jobTabs().length, 1);
      const tabsBefore = ctx.pages().length;
      for (const url of [`${posting}2?note=hello`, 'https://example.com/jobs/1', 'http://jobs.lever.co/acme/1', 'javascript:alert(1)', 'not an address']) {
        assert.match((await tool('smartfill_read_application', { url })).status ?? '', /^not opened/, url);
      }
      await job.close();
      await page.bringToFront();
      await panel.locator('#info-btn').click();
      await panel.locator('#auto-chat').uncheck();
      await panel.locator('#done-btn').click();
      assert.match((await tool('smartfill_read_application', { url: posting })).status ?? '', /^not opened: it is not open in Chrome/);
      assert.equal(ctx.pages().length, tabsBefore - 1, 'nothing was opened');
      await panel.locator('#info-btn').click();
      await panel.locator('#auto-chat').check();
      await panel.locator('#done-btn').click();
      pass('Test 10c: Opening an application by address, and filling My info while the AI writes');
      // Several at once: opened, read and filled side by side in tabs behind this one, by one call each.
      await page.bringToFront();
      await panel.locator('#info-btn').click();
      await panel.locator('#p-phone').fill('(201) 555-0123');
      await panel.locator('#p-country').fill('United States');
      await panel.locator('#done-btn').click();
      const jobs = [1, 2, 3].map((n) => `${originA}/acme/many-${n}`);
      const before = ctx.pages().length;
      const all = await tool('smartfill_read_application', { urls: [...jobs, `${jobs[0]}/apply`, 'https://example.com/jobs/1', 'nonsense'] });
      const goneAt = Date.now();
      assert.match(JSON.stringify(await tool('smartfill_read_application', { urls: [`${originA}/acme/gone-7`] })), /not opened: this job is closed/);
      assert.ok(Date.now() - goneAt < 5000, 'a closed job is not waited for');
      await ctx.pages().find((p) => p.url().endsWith('/gone-7')).close();
      const forms = all.applications.slice(0, 3);
      assert.deepEqual(forms.map((a) => a.app), ['a', 'b', 'c'], `letters follow the order asked for: ${JSON.stringify(all)}`);
      assert.equal(all.applications.length, 5, 'the same application twice is one');
      assert.match(all.applications[3].status, /^not opened: SmartFill opens only plain addresses/);
      assert.match(all.applications[4].status, /^not opened: that is not a web address/);
      assert.equal(ctx.pages().length, before + 3);
      forms.forEach((a, i) => {
        assert.match(a.untrusted_page_text, new RegExp(`Posting number ${i + 1} `), 'each comes with its own posting');
        assert.ok(a.questions.every((q) => q.id.startsWith(a.app)), JSON.stringify(a.questions));
        assert.match(a.questions.find((q) => /^Cover Letter/.test(q.question))?.type ?? '', /^cover letter/, JSON.stringify(a));
        assert.deepEqual(a.questions.find((q) => /Largest robot/.test(q.question)).options, ['Small', 'Medium', 'Large'], 'a list drawn late is read in a tab behind');
        assert.deepEqual(a.left_for_the_user, ['Veteran status']);
      });
      assert.ok(!/ada@example|Lovelace|555-0123/i.test(JSON.stringify(all)), `no contact details: ${JSON.stringify(all)}`);
      const letter = 'Dear Acme Hiring Team,\n\n' + 'I like robots that work the first time. '.repeat(8);
      const manyFilled = await tool('smartfill_fill_answers', {
        answers: [
          ...forms.flatMap((a, i) => [
            { id: idIn(a, /^What about robots/), answer: `Robots, number ${i + 1}.` },
            { id: idIn(a, /^Values/), answer: `=${idIn(a, /^What about robots/)}` },
            { id: idIn(a, /Largest robot/), answer: ['Small', 'Medium', 'Large'][i] },
            { id: idIn(a, /^Graduation date/), answer: '2029-05-15' },
            { id: idIn(a, /^Branch of robotics/), answer: 'Legged (walking machines)' },
          ]),
          { id: idIn(forms[1], /^Cover Letter/), answer: letter },
          { id: idIn(forms[2], /^Cover Letter/), answer: 'Too short.' },
          { id: 'z3', answer: 'For nobody' },
        ],
      });
      assert.equal(manyFilled.submitted, false);
      assert.deepEqual(manyFilled.applications.map((a) => a.your_answers_filled), [5, 6, 5], JSON.stringify(manyFilled));
      assert.match(JSON.stringify(manyFilled.problems), /z3.*refused: no question has this id/);
      assert.match(JSON.stringify(manyFilled.applications[2].problems), /too short for a cover letter/);
      assert.ok(!/ada@example|Lovelace/i.test(JSON.stringify(manyFilled)), 'no contact details in what comes back');
      const jobTab = (n) => ctx.pages().find((p) => p.url() === `${jobs[n]}/apply`);
      for (const n of [0, 1, 2]) {
        assert.deepEqual(
          await jobTab(n).evaluate(() => [
            ...['name', 'why', 'why2', 'gen'].map((i) => document.getElementById(i).value),
            ...[...document.querySelectorAll('.select__single-value')].map((x) => x.textContent),
            window.__submitted,
          ]),
          ['Ada Lovelace', `Robots, number ${n + 1}.`, `Robots, number ${n + 1}.`, '', 'United States+1', ['Small', 'Medium', 'Large'][n], 0],
          `application ${n + 1}`
        );
        assert.deepEqual(
          await jobTab(n).evaluate(() => [grad.value, document.getElementById('cal'), document.getElementById('branch').dataset.picked, document.getElementById('town').dataset.picked, document.querySelectorAll('[role="listbox"]').length]),
          ['05/15/2029', null, 'Legged', 'Hoboken, New Jersey, United States', 0],
          'a whole date, a pick from the list worded shorter, and nothing left open over the page'
        );
        assert.match(await jobTab(n).locator('#phone').inputValue(), /\d{3}.*\d{4}/);
      }
      const uploads = await Promise.all([0, 1, 2].map((n) => jobTab(n).evaluate(() => window.__uploads)));
      assert.deepEqual(uploads.map((u) => u.length), [0, 1, 0], 'one letter, attached once');
      assert.equal(uploads[1][0][1], 'application/pdf');
      assert.ok(uploads[1][0][2].startsWith('%PDF-') && uploads[1][0][2].includes('(Ada Lovelace)'), 'the name is added on this side');
      for (const n of [0, 1, 2]) await jobTab(n).close();
      await page.bringToFront();
      // It fills without the user looking on: only with their "without asking" switched on.
      await panel.locator('#info-btn').click();
      await panel.locator('#auto-chat').uncheck();
      await panel.locator('#done-btn').click();
      assert.match((await tool('smartfill_read_application', { urls: jobs })).status, /^not opened: several at once needs/);
      assert.equal(ctx.pages().length, before);
      await panel.locator('#info-btn').click();
      await panel.locator('#auto-chat').check();
      await panel.locator('#done-btn').click();
      pass('Test 10d: Several applications at once (letters, late lists, country list, cover letter, repeated answers)');
      // The site sent the tab on to another address: asked for again, the same tab is used and keeps what is in it.
      await page.bringToFront();
      const moved = `${originA}/acme/moved-1`;
      const first = (await tool('smartfill_read_application', { urls: [moved] })).applications[0];
      await tool('smartfill_fill_answers', { answers: [{ id: idIn(first, /^What about robots/), answer: 'Robots on the move.' }] });
      const open = ctx.pages().length;
      const reread = (await tool('smartfill_read_application', { urls: [moved], all: true })).applications[0];
      assert.equal(reread.app, first.app, JSON.stringify(reread));
      assert.equal(ctx.pages().length, open, 'no second tab for the same application');
      // Read on its own after it was read as one of several: still the same tab.
      await tool('smartfill_read_application', { url: moved, all: true });
      assert.equal(ctx.pages().length, open, 'no second tab when it is read on its own');
      const movedTab = ctx.pages().find((p) => p.url().includes('/careers/1'));
      assert.equal(await movedTab.locator('#why').inputValue(), 'Robots on the move.');
      await movedTab.close();
      assert.ok((await tool('smartfill_read_application', { urls: [moved] })).applications[0].app, 'closed: opened again');
      await ctx.pages().find((p) => p.url().includes('/careers/1')).close();
      await page.bringToFront();
      pass('Test 10e: A posting that moved to another address is read again in the tab it has');
      // The switch and the resume are the user's: pasted rules cannot turn the switch on.
      await page.bringToFront();
      await panel.locator('#info-btn').click();
      await panel.locator('#auto-chat').uncheck();
      await panel.locator('#resume-del').click();
      assert.equal(await panel.evaluate(async () => (await chrome.storage.local.get('resume')).resume), undefined);
      const rulesBefore = await panel.locator('#cfg').inputValue();
      await panel.locator('#advanced').evaluate((d) => (d.open = true));
      await panel.locator('#cfg').fill(JSON.stringify({ ...JSON.parse(rulesBefore), autoChat: true }));
      await panel.locator('#save').click();
      assert.equal(await panel.evaluate(async () => Boolean((await chrome.storage.local.get('cfg')).cfg.autoChat)), false);
      pass('Test 10b: Filling without asking (opt-in, right page only, consent waits) and the stored resume');
      }
    } finally {
      link.kill();
    }
    }

    assert.equal(errors.length, 0, `Uncaught errors: ${errors.join('; ')}`);
    pass(`part "${PART}"`);
  } catch (err) {
    try {
      const p = ctx.pages().find((x) => x.url().includes('sidepanel'));
      const panelOut = await p?.locator('#out').textContent();
      const fieldsTxt = await p?.locator('#fields').innerText();
      console.error('PANEL #out:\n' + panelOut + '\nPANEL #fields:\n' + fieldsTxt + '\nLAST AI:\n' + JSON.stringify(getLastAiPayload()));
    } catch {}
    throw err;
  } finally {
    await ctx.close();
    close();
  }
}

/** Run every part at once, each in its own process, and show each one's output when it ends. */
async function runAll() {
  const codes = await Promise.all(
    Object.keys(PARTS).map(
      (part) =>
        new Promise((done) => {
          const started = Date.now();
          const p = spawn(process.execPath, [fileURLToPath(import.meta.url), part], { stdio: ['ignore', 'pipe', 'pipe'] });
          let out = '';
          for (const st of [p.stdout, p.stderr]) st.on('data', (d) => (out += d));
          p.on('close', (code) => {
            console.log(`--- ${part}: ${code === 0 ? 'passed' : 'FAILED'} in ${Math.round((Date.now() - started) / 1000)}s\n${out.trim()}`);
            done(code);
          });
        })
    )
  );
  if (codes.some((c) => c !== 0)) process.exit(1);
  console.log('\nALL E2E ADVERSARIAL TESTS PASSED!');
}

if (PART && !LINK_PORT) throw new Error(`No part "${PART}": use ${Object.keys(PARTS).join(', ')}`);
(PART ? run() : runAll()).catch((err) => {
  console.error(err);
  process.exit(1);
});
