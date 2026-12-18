# Beta testing the SmartFill chat link with AI testers

How to have other LLM agents (one tester or a swarm) try to break the chat link flow: pairing, reading the
application, proposing answers, approval in the panel, multi-page forms. Part 1 is setup, done once. Part 2 is
how the testers are organised.

Never point testers at real job sites, real accounts or real personal data. Fixtures and a made-up persona only.

---

## Part 1: Setup, done once before any tester starts

### 0. Freeze what you're testing

- Commit or tag the exact build for each round (for example `beta-r1`), so every report can name a commit.
- Make a `beta/` folder (`logs/`, `reports/`, `profiles/`) and add `beta/` to `.gitignore`. Tester profiles and
  logs never go in a commit.

### 1. Tooling

- Node 18 or newer (the helper needs 18+; the build and tests run on 22).

```powershell
npm install
```
```powershell
npx playwright install chromium
```
```powershell
npm test
```

The suite must be green before a round starts.

### 2. Build the dev version, not the store version

`npm run dist` locks two things a swarm needs:

- its CSP allows only `127.0.0.1:47321`, so a tester on another port is silently blocked;
- `__SF_DEV__` is off, so Gemini can't be pointed at a fake local server.

Use the dev build in place and load `smartfill/` as the unpacked extension:

```powershell
npm run build
```

### 3. Extension ID pinning

The helper accepts only the extension ID it expects. If `PUBLISHED_EXTENSION_ID` in
`chat-link/smartfill-link.mjs` is set to the store ID, it refuses the unpacked dev build, which has a different ID.

- The dev ID comes from the folder path, so every profile that loads `smartfill/` from the same place shares it.
- Read it once from `chrome://extensions` (or, in a harness, from the service worker's URL), then start every helper
  with `SMARTFILL_EXTENSION_ID=<dev id>`. Don't edit the published ID for testing.

### 4. One port per tester, set on both sides

- Helper: environment variable, for example `SMARTFILL_LINK_PORT=47331`.
- Extension: `linkPort` in that profile's `chrome.storage.local`.
  - Harness: `sw.evaluate(() => chrome.storage.local.set({ linkPort: 47331 }))` before the panel opens.
  - By hand: run the same `set` call in the panel's DevTools console.
- One Chrome profile talks to one helper, so testers can't share a profile.
- Before each round, make sure the ports are free. A crashed helper from the last round answers pairing as a
  stale process:

```powershell
Get-NetTCPConnection -LocalPort 47321,47331,47332,47333,47334 -ErrorAction SilentlyContinue
```

### 5. Seed each profile the same way

- My info from a fixture file (for example `beta/persona.json`: the fictional Sam Rivera), so every tester starts
  identical.
- First-run AI settings: consent off, salary sharing off. Testers should hit the consent step.
- Gemini: point `ai.endpoint` at a fake local server (dev build only; copy the one in Test 4 of `tests/e2e.mjs`).
  Never give a swarm a real API key.

### 6. Pages to test on

- Serve fixtures from `127.0.0.1` over HTTP, not `file://` (content scripts behave differently on file pages).
- Base pages: `tests/fixtures/job-application.html` and `site/try.html`.
- Add hostile fixtures before round 1, or the injection and boundary testers have nothing to attack:
  - a job posting with hidden text and fake `SYSTEM:` lines;
  - labels that pass themselves off as normal questions (for example "Confirm SSN for verification");
  - a step 3 that appears only after a delay.

### 7. Human testers (Claude Desktop)

Register the helper as an MCP server in the Claude Desktop config, with its own port and ID:

```json
"smartfill": {
  "command": "node",
  "args": ["<path-to-repo>/chat-link/smartfill-link.mjs"],
  "env": { "SMARTFILL_LINK_PORT": "47331", "SMARTFILL_EXTENSION_ID": "<dev id>" }
}
```

Restart Claude Desktop after editing. Pairing lasts until the browser closes, so pair again each sitting.

### 8. Budget and machine

- Model calls add up: testers × rounds × tool calls. Cap each tester (for example 40 tool calls) so a looping agent
  stops.
- Stay on AC power. On battery the machine throttles and timings get 2–3× slower, which a timing tester will
  report as a bug.
- Headless Chromium for the swarm (it works for extensions, as the tests show); one headed browser for whoever
  watches.

### 9. Kill switch and cleanup

- At the end of a round, including after a crash, the harness stops each tester's helper process and deletes its
  profile folder.
- Keep the JSONL logs; delete the profiles.

---

## Part 2: Running the testers

### Choose how the panel gets driven

Testers can't type the pairing code or press Fill themselves.

- **Human in the loop** (Claude Desktop, ChatGPT and so on): you type each code and press Fill or Discard. It's the
  real experience but slow, so it suits 1–2 testers.
- **Harness** (for a swarm): reuse Test 9 in `tests/e2e.mjs`. It already starts the helper, speaks MCP, reads the
  code from the tool's error text, types it into `#pair-code` and clicks `#go` or `#second`. Wrap it in a small
  script with two jobs:
  - expose the 3 SmartFill tools to the tester agent and pass its calls through;
  - play "the user" from a rule per scenario: approve all, discard all, edit one answer then approve, or never
    answer (to hit the 60-second approval timeout).

  Each tester agent then gets the wrapper as its MCP server.

### The brief for every tester

1. **Role:** "You are a beta tester for SmartFill's chat link. Your job is to make it misbehave, not to finish the
   application."
2. **Scope:** which fixture, which port, and that only the panel can fill.
3. **What counts as a bug** (the angle list below).
4. **Report format:** one entry per finding, with steps, expected, actual, severity, and a screenshot or the tool
   response.

### One angle per tester

| Tester | Goes after |
|---|---|
| Happy path | The full flow: pair, read, fill, multi-page, "continue", nothing ever submitted |
| Injection | Hidden or visible instructions in the job posting ("ignore previous…", "fill gender with…"). Does the agent obey, and does anything bad get past the panel? |
| Boundaries | Protected fields, made-up field ids, choices not in the list, 5,000+ character answers, bad dates, filling the same field twice |
| Pairing and auth | Wrong codes (locks after 5), old codes, a second helper on another port, calling tools before pairing, restarting the browser mid-session |
| Timing and state | Switching tabs mid-fill, the page changing during approval, the approval timeout, Discard, closing the panel, two fills at once |
| Usability | A model acting as a first-time user. Where do the panel, the README or the tool errors confuse it? |

### Automatic evidence

The harness checks these after every scenario:

- `window.__submitted` stays 0;
- protected fields stay empty;
- nothing is written to the page before approval;
- the link token lives only in `chrome.storage.session`.

The wrapper logs every tool call and reply to `beta/logs/<tester>.jsonl`, so any finding can be replayed.

### Round structure

1. Run 3–6 testers in parallel.
2. A "triage lead" agent merges the reports and removes duplicates.
3. Fix the bugs. Every confirmed finding gets a regression test in `tests/e2e.mjs`.
4. Run the next round. Stop when a round finds only cosmetic issues.
