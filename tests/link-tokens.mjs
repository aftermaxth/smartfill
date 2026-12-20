/**
 * Token meter for the SmartFill chat link: how much text a chat AI receives while it fills applications.
 *
 * It drives the real link the way a chat AI does (read, fill open questions, next page, until the last page)
 * on made-up applications, auto-approves in the side panel, and counts the characters of every tool reply,
 * plus the tool list the chat AI is sent on every turn. Tokens are estimated as characters / 4.
 *
 *   node tests/link-tokens.mjs            print the table
 *   node tests/link-tokens.mjs --json     one JSON line, for before/after comparisons
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const LINK_PORT = Number(process.env.SMARTFILL_TEST_LINK_PORT || 47398);
if (LINK_PORT === 47321) throw new Error('47321 is the real chat link port: pick another');
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const EXT_DIR = resolve(ROOT, 'smartfill');
const FIX_DIR = resolve(ROOT, 'tests/fixtures');
const JSON_OUT = process.argv.includes('--json');

// A made-up applicant. Nothing here is a real person.
const PROFILE = {
  firstName: 'Sam', lastName: 'Rivera', email: 'sam.rivera@mail.test', phone: '555-010-0199',
  country: 'United States', city: 'Springfield, IL', linkedin: 'https://www.linkedin.com/in/sam-rivera-test',
  school: 'Springfield Technical University', degree: 'B.S.', major: 'Mechanical Engineering', gradYear: '2027',
  workAuth: 'Yes', sponsorship: 'No', relocate: 'Yes', hearAbout: 'LinkedIn', startDate: '2027-05-24',
};

// A long job posting with a typical mix: many questions SmartFill can fill from My info, a few it can't.
const POSTING = (() => {
  const para = (n) =>
    `Northwind Rotorworks builds electric aircraft drivetrains. In this role you will ${n}. ` +
    'You will work with design, test and manufacturing engineers, write clear reports, and own your results from the first sketch to the test stand. ';
  const duties = ['design gearbox housings in CAD', 'run fatigue tests on shafts', 'write test procedures', 'improve fixtures on the line',
    'analyze vibration data', 'support supplier reviews', 'build prototype harnesses', 'document lessons learned'];
  return duties.map(para).join('\n').repeat(3);
})();
const LONG_PAGE = `<!doctype html><title>Mechanical Engineering Intern - Northwind Rotorworks</title>
<main><h1>Mechanical Engineering Intern, Summer 2027</h1><p>Springfield, IL · $28-$34/hour</p>
<article>${POSTING.split('\n').map((p) => `<p>${p}</p>`).join('')}</article>
<form onsubmit="event.preventDefault(); window.__submitted = (window.__submitted || 0) + 1">
<label for="fn">First name</label><input id="fn" name="first_name">
<label for="ln">Last name</label><input id="ln" name="last_name">
<label for="em">Email</label><input id="em" type="email">
<label for="ph">Phone</label><input id="ph" type="tel">
<label for="ci">City</label><input id="ci">
<label for="li">LinkedIn profile</label><input id="li" type="url">
<label for="sc">School</label><input id="sc">
<label for="dg">Degree</label><input id="dg">
<label for="mj">Major</label><input id="mj">
<label for="gy">Graduation year</label><input id="gy">
<label for="wa">Are you legally authorized to work in the United States?</label><select id="wa"><option value="">Select...</option><option>Yes</option><option>No</option></select>
<label for="sp">Will you now or in the future require visa sponsorship?</label><select id="sp"><option value="">Select...</option><option>Yes</option><option>No</option></select>
<label for="hh">How did you hear about this job?</label><select id="hh"><option value="">Select...</option><option>LinkedIn</option><option>Career fair</option><option>Referral</option><option>Other</option></select>
<label for="why">Why do you want to work at Northwind Rotorworks?</label><textarea id="why"></textarea>
<label for="proj">Describe a hands-on project you are proud of.</label><textarea id="proj"></textarea>
<label for="gpa">Cumulative GPA</label><input id="gpa">
<label for="cad">Which CAD tools have you used?</label><select id="cad"><option value="">Select...</option><option>SolidWorks</option><option>NX</option><option>CATIA</option><option>Fusion 360</option></select>
<button type="submit">Submit application</button></form></main>`;

function startServer() {
  const srv = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/long-posting.html') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(LONG_PAGE);
    }
    try {
      const body = readFileSync(resolve(FIX_DIR, '.' + path));
      res.writeHead(200, { 'Content-Type': extname(path) === '.html' ? 'text/html' : 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ origin: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() })));
}

/** A made-up answer that fits the question, the way a chat AI would write one. */
function answerFor(q) {
  if (Array.isArray(q.options) && q.options.length) return q.options[q.options.length > 1 ? 1 : 0];
  if (/date/i.test(q.type)) return '2027-05-24';
  if (/number|math|range/i.test(q.type)) return '3';
  if (/long/i.test(q.type)) return 'I like building things that have to work the first time, and this team does exactly that.';
  return 'Test answer';
}

async function run() {
  const { origin, close } = await startServer();
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${EXT_DIR}`, `--load-extension=${EXT_DIR}`],
  });
  const link = { proc: null };
  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 10000 });
    const extId = new URL(sw.url()).host;
    await sw.evaluate(([p, profile]) => chrome.storage.local.set({ linkPort: p, cfg: { vars: {}, profile, rules: [] } }), [LINK_PORT, PROFILE]);

    const page = await ctx.newPage();
    const panel = await ctx.newPage();
    await panel.goto(`chrome-extension://${extId}/sidepanel.html`);

    link.proc = spawn(process.execPath, [resolve(ROOT, 'chat-link/smartfill-link.mjs')], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, SMARTFILL_LINK_PORT: String(LINK_PORT), SMARTFILL_EXTENSION_ID: extId },
    });
    const replies = new Map();
    createInterface({ input: link.proc.stdout }).on('line', (l) => {
      const m = JSON.parse(l);
      replies.get(m.id)?.(m);
    });
    let rpcId = 0;
    const rpc = (method, params) =>
      new Promise((res, rej) => {
        const id = ++rpcId;
        const t = setTimeout(() => rej(new Error(`MCP ${method} timed out`)), 120000);
        replies.set(id, (m) => (clearTimeout(t), res(m)));
        link.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });

    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'meter', version: '1' } });
    link.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const toolList = (await rpc('tools/list', {})).result.tools;
    const toolListChars = JSON.stringify(toolList).length;

    // Pair once; pairing is not counted.
    await panel.waitForFunction(() => !document.querySelector('#pair-card').hidden, null, { timeout: 25000 });
    const unpaired = (await rpc('tools/call', { name: 'smartfill_read_application', arguments: {} })).result;
    const code = /(\d{4}-\d{4})/.exec(unpaired.content[0].text)?.[1];
    if (!code) throw new Error(`no pairing code: ${unpaired.content[0].text}`);
    await panel.locator('#pair-code').fill(code);
    await panel.locator('#pair-btn').click();
    await panel.waitForFunction(() => !document.querySelector('#link-led').hidden, null, { timeout: 10000 });

    // Every counted call: what the AI sent and what it got back.
    const log = [];
    const call = async (name, args = {}) => {
      const r = (await rpc('tools/call', { name, arguments: args })).result;
      const text = r.content.map((c) => c.text).join('\n');
      log.push({ app: current, name, sent: JSON.stringify(args).length, got: text.length });
      if (process.env.METER_DUMP) console.log(`--- ${name}\n${text}`);
      if (r.isError) throw new Error(`${name}: ${text}`);
      return JSON.parse(r.content[r.content.length - 1].text);
    };
    // Approve whatever the chat AI proposes, like a user clicking the panel's button.
    const approve = async (pending) => {
      const shown = panel
        .waitForFunction(() => document.querySelector('#go')?.dataset.mode === 'approve', null, { timeout: 15000 })
        .then(() => panel.locator('#go').click(), () => {});
      const [res] = await Promise.all([pending, Promise.race([shown, pending])]);
      return res;
    };
    const openQuestions = (r) =>
      (r.questions ?? r.still_open ?? []).filter((q) => (!q.status || /^needs answer/.test(q.status)) && q.type !== 'file');

    let current = '';
    const apps = [
      { name: 'job-application (3 pages)', url: `${origin}/job-application.html`, start: '#next1' },
      { name: 'long posting (1 page)', url: `${origin}/long-posting.html` },
    ];
    for (const app of apps) {
      current = app.name;
      await page.goto(app.url, { waitUntil: 'domcontentloaded' });
      if (app.start) await page.locator(app.start).click();
      await page.bringToFront();
      await panel.locator('#scan').click();
      await panel.waitForFunction(() => document.querySelectorAll('.field-card').length > 0, null, { timeout: 10000 });

      let view = await call('smartfill_read_application');
      for (let p = 0; p < 6; p++) {
        const open = openQuestions(view);
        if (open.length) {
          const filled = await approve(call('smartfill_fill_answers', { answers: open.map((q) => ({ id: q.id, answer: answerFor(q) })), remember: false }));
          view = filled;
        }
        const next = await call('smartfill_next_page');
        if (!/^pressed/.test(next.result)) break;
        await panel.waitForTimeout(800);
        view = next.questions ? next : await call('smartfill_read_application');
      }
      if ((await page.evaluate(() => window.__submitted || 0)) !== 0) throw new Error(`${app.name}: the form was submitted`);
    }

    const byApp = {};
    for (const e of log) {
      const a = (byApp[e.app] ??= { calls: 0, got: 0, sent: 0 });
      a.calls++;
      a.got += e.got;
      a.sent += e.sent;
    }
    const total = log.reduce((s, e) => ({ calls: s.calls + 1, got: s.got + e.got, sent: s.sent + e.sent }), { calls: 0, got: 0, sent: 0 });
    // The tool list is resent on every turn the AI takes: one turn per call.
    const perTurnTools = toolListChars * total.calls;
    const summary = {
      toolListChars,
      calls: total.calls,
      replyChars: total.got,
      sentChars: total.sent,
      estTokens: Math.round((total.got + total.sent + perTurnTools) / 4),
      byApp,
    };
    if (JSON_OUT) console.log(JSON.stringify(summary));
    else {
      for (const e of log) console.log(`${e.app.padEnd(28)} ${e.name.padEnd(28)} sent ${String(e.sent).padStart(5)}  got ${String(e.got).padStart(6)}`);
      console.log(`\nTool list: ${toolListChars} chars, sent with each of ${total.calls} turns = ${perTurnTools}`);
      for (const [k, v] of Object.entries(byApp)) console.log(`${k}: ${v.calls} calls, ${v.got} chars back, ${v.sent} chars sent`);
      console.log(`Total: ${total.calls} calls, ${total.got} chars back, ${total.sent} sent, about ${summary.estTokens} tokens with the tool list`);
    }
  } finally {
    link.proc?.kill();
    await ctx.close();
    close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
