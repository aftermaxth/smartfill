# Chrome Web Store listing: SmartFill 3.4.0

Everything to paste into the Developer Dashboard, tab by tab. Keep it in step with the code and `PRIVACY.md`.

**Upload:** `dist/smartfill-3.4.0.zip` (made by `npm run dist`; `manifest.json` sits at the zip's root).

## Order of work

1. Fill in the contact line in `PRIVACY.md` and publish it at a public URL (a public GitHub gist named `PRIVACY.md` works).
2. Developer account: turn on 2-Step Verification, register at https://chrome.google.com/webstore/devconsole (one-time fee), then in Account set the publisher name, verify the contact email and answer the trader question.
3. `npm run dist`, then **Add new item** and upload the zip. The item id appears right away.
4. Fill in the tabs below, **Save draft** on each, then **Submit for review**.
5. After approval: put the id in `PUBLISHED_EXTENSION_ID` (`chat-link/smartfill-link.mjs`). For updates: bump `version` in `smartfill/manifest.json`, run `npm run dist`, upload the new zip in the Package tab and submit again. Every update is reviewed.

---

## Store listing tab

**Name and summary** come from the manifest: "SmartFill", and
"Fills job applications from info you save once. AI help is optional and you approve every answer. Never submits forms." (118 of 132 characters)

**Description** (one paragraph; the link is the demo site on GitHub Pages):

```
SmartFill fills in job applications from information you type once, including the tricky parts that break normal autofill: dropdowns that load as you type, dates split into month, day and year, sliders, toggles and multi-step forms. Open the side panel, press Fill, and SmartFill checks that every answer stuck; anything it can't answer is listed for you and remembered for next time. It never submits a form, and it never touches passwords, card or ID numbers, or one-time codes; every other question is yours to fill. AI help is optional: use your own Gemini key or paste the questions into any chat AI, and you approve every answer before it's filled. Your info stays in Chrome on your computer, with no account and no tracking. See it in action and play the interactive demo at https://aftermaxth.github.io/smartfill/
```

**Category:** Productivity > Workflow & Planning (or Productivity > Tools; pick from the dashboard's list).
**Language:** English.

**Graphic assets** (all in `store/`):

| Field | File | Required? |
|---|---|---|
| Store icon (128x128) | `store-icon-128.png` | Yes |
| Screenshot 1 | `screenshot-1-ready.png` | Yes (at least one) |
| Screenshot 2 | `screenshot-2-check-ai.png` | |
| Screenshot 3 | `screenshot-3-filled.png` | |
| Screenshot 4 | `screenshot-4-yours.png` | |
| Screenshot 5 | `screenshot-5-my-info.png` | |
| Small promo tile (440x280) | `promo-small-440x280.png` | Optional |
| Marquee promo tile (1400x560) | `marquee-1400x560.png` | Optional, used if the store features the item |
| Global promo video | none (needs a YouTube link) | Optional |

Screenshots and tiles are 24-bit PNGs without alpha, as the dashboard asks. `npm run assets` makes them all again.

**Additional fields:**
- **Official URL:** leave empty (it needs a site verified in Google Search Console).
- **Homepage URL:** https://aftermaxth.github.io/smartfill/
- **Support URL:** https://github.com/aftermaxth/smartfill/issues
- **Mature content:** off.

---

## Privacy practices tab

**Single purpose description:**

```
SmartFill helps people fill in web forms, mainly job applications, from information they save in the extension. It shows any AI-suggested answer to the user for approval before filling it, and never submits forms.
```

**Permission justifications** (one box per permission):

| Permission | Justification |
|---|---|
| `storage` | Keeps the user's saved info, saved answers, rules and settings on their own device (chrome.storage.local), and the optional chat-link session token for the current browser session only (chrome.storage.session). |
| `scripting` | Injects SmartFill's own packaged form-filling script into tabs and frames that were already open before installation, or that the declared content script didn't reach, so the questions on the current application can be found and filled. |
| `webNavigation` | Uses webNavigation.getAllFrames to list the frames in the current tab. Many hiring platforms put the application form inside an iframe; SmartFill needs the frame ids to find and fill it. |
| `sidePanel` | SmartFill's interface is a side panel that stays open next to the application while the user moves through multi-step forms. |
| Host permission `<all_urls>` (and the content scripts) | Job applications are hosted on thousands of different domains (company career sites and many hiring platforms), so the sites can't be listed in advance. The content script runs only SmartFill's packaged code: it reads forms locally to list their questions and to notice when a multi-step form moves on, fills only answers the user asks for or approves, and checks each field. No page content leaves the browser unless the user uses the optional AI features, and SmartFill never submits forms. |

**Remote code:** "No, I am not using remote code." (All JavaScript ships in the package. Gemini returns data, never code.)

**Data usage: what the item handles.** The User Data FAQ counts data kept only on the device too, so tick:

| Category | Why |
|---|---|
| Personally identifiable information | Name, email, phone, city and similar details the user saves in My info (stored on the device only). |
| Authentication information | The user's own Gemini API key, stored on the device and sent only to Google to authenticate the user's requests. |
| Website content | Question texts and options (and, for the optional chat link, the page's visible text) are sent to the AI the user chooses. |
| Web history | Site memory stores the websites where the user saved answers, so they refill there. |

Leave the others unticked (health, financial and payment, personal communications, location, user activity).

**Certifications:** tick all three (no selling or transferring data outside the approved use cases, no use unrelated to the single purpose, no creditworthiness or lending use).

**Privacy policy URL:** the public URL where `PRIVACY.md` is published.

---

## Distribution tab

- **Payments:** free.
- **Visibility:** Public. Or Unlisted for a quiet first release (installable only by people with the link).
- **Regions:** All regions.

---

## Test instructions (if the dashboard offers the tab)

```
No account or login is needed. Open any job application form (for example a Greenhouse or Lever job posting), click the SmartFill toolbar icon and open the side panel. Add some details under "My info", go back, and press Fill. SmartFill fills what it can, lists the rest, and never submits the form. The AI features are optional: they need the user's own Google Gemini API key, and every AI answer is shown for approval before it is filled.
```
