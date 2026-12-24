# SmartFill

A Chrome extension that fills in job applications from information you type once, including the parts that break
normal autofill: dropdowns that load as you type, dates split into month, day and year, sliders, toggles, tag inputs,
forms inside frames and multi-step applications. It checks that every answer stuck and never submits a form. Every question
can be filled, with your approval for anything an AI suggests; only secrets (passwords, card and ID numbers,
one-time codes) are never touched.

**Try the demo:** https://aftermaxth.github.io/smartfill/ (a playable demo, plus a practice application to try the
real extension on).

![SmartFill filling a practice application](store/screenshot-1-ready.png)

## Install

Get SmartFill from the [Chrome Web Store](https://chromewebstore.google.com/detail/smartfill/bfbbhglppelhiagpaddmbhmiecmndpah).

To run it from source instead:

1. Install [Node.js](https://nodejs.org) 18 or later, then run `npm install` and `npm run build` in this folder.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the `smartfill/` folder.
3. Open a job application, click the SmartFill icon and open the side panel. Add your details under **My info**,
   then press **Fill**.

## How it works

- **Save your info once** in the side panel. It stays in Chrome's extension storage on your computer.
- **Press Fill.** SmartFill finds the questions on the page (including shadow DOM and iframes), fills what it knows
  with a driver for each kind of widget, and reads every field back to make sure the answer stuck.
- **Next page.** On multi-page forms, the panel's **Next page** button (or the chat AI) presses the form's Next /
  Continue button. Buttons are sorted by what they do: anything that submits, applies, sends or finishes ("Save and
  submit" included) is final and is never pressed, nor is anything on a "Step 3 of 3" page or when two buttons could
  move on. The final Submit is always yours.
- **Answer what's left.** Questions it can't answer are listed for you; answers you type are remembered for next
  time. Secret fields (passwords, card and ID numbers, one-time codes) are only pointed out, never filled.
- **Optional AI.** Your own Google Gemini key drafts answers to open questions, or "Ask a chat AI" copies them for any
  chat assistant. Every AI answer is shown to you for approval before anything is filled. The optional
  [chat link](chat-link/README.md) connects an MCP client such as Claude to the panel.
- **Filling without asking (off by default).** Tick "Let my chat AI fill without asking me each time" under My info and
  a linked chat AI fills the open application by itself: its answers, your info and your saved resume. Consent,
  signature and self-identification questions still wait for you, and so does Submit.

What leaves your computer, and when, is spelled out in the [privacy policy](PRIVACY.md).

## Develop

```
npm test          # typecheck, build, unit tests, then real-browser tests in Playwright Chromium
npm run build     # rebuild smartfill/*.js from smartfill/src/
npm run dist      # release build and Chrome Web Store zip in dist/
npm run assets    # icons, store screenshots and banners in store/
node site/build.mjs   # regenerate the demo site's practice form, privacy page and images
```

| Folder | What's in it |
| --- | --- |
| `smartfill/` | The extension (load this folder unpacked). Sources in `smartfill/src/`; developer notes in `smartfill/HANDOFF.md`. |
| `chat-link/` | The optional local MCP helper that links a chat AI to the panel. |
| `tests/` | Unit tests and the Playwright suite, with hostile form fixtures. |
| `site/` | The demo site, deployed to GitHub Pages by `.github/workflows/pages.yml`. |
| `store/` | Chrome Web Store listing text and images. |

`SECURITY_RESEARCH.md` is the security review that the 3.2 hardening worked from; `smartfill/HANDOFF.md` tracks
which items are done.

## License

[MIT](LICENSE)
