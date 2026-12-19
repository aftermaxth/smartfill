# SmartFill chat link

Connects a big chat AI (Claude Code, Claude Desktop, or any MCP client) to the SmartFill side panel.
The chat AI does the heavy lifting: it reads the job posting and the open questions, and writes answers
from what it knows about you. SmartFill does the filling: it puts each answer into the real widget,
checks it stuck, and its small built-in AI (optional Gemini key) covers anything still empty.

## Set up (once)

Claude Desktop, the easy way: **Settings → Extensions → Advanced settings → Install unpacked extension**, and pick
this `chat-link` folder. Its `manifest.json` makes it a Claude Desktop extension, so there's no config file to edit.
If you use an unpacked copy of SmartFill, paste that copy's id into the extension's setting; leave it empty for the
Chrome Web Store version.

Several chats can have the link on at once. Each starts its own copy of this program; the first one gets the
port and talks to the panel, and the others pass their calls through it. If that chat closes, the next call from
another chat takes over. After updating this folder, install it again in Claude Desktop so it uses the new copy.

Or add it by hand.


Claude Code:

    claude mcp add --scope user smartfill -- node "<path-to-repo>/chat-link/smartfill-link.mjs"

Claude Desktop: add to `claude_desktop_config.json` under `mcpServers`:

    "smartfill": { "command": "node", "args": ["<path-to-repo>/chat-link/smartfill-link.mjs"] }

**Using an unpacked build of SmartFill?** The link only accepts the Chrome Web Store version of SmartFill
(id `bfbbhglppelhiagpaddmbhmiecmndpah`). For a copy loaded with "Load unpacked", copy its id from
`chrome://extensions` and pass it in `SMARTFILL_EXTENSION_ID`:

    claude mcp add --scope user -e SMARTFILL_EXTENSION_ID=<your-unpacked-id> smartfill -- node "<path-to-repo>/chat-link/smartfill-link.mjs"

or, for Claude Desktop, add `"env": { "SMARTFILL_EXTENSION_ID": "<your-unpacked-id>" }` next to `"args"`.

Then open a job application in Chrome and open the SmartFill side panel, and ask your chat:
"fill the application open in SmartFill".

**The first time in each chat session you link once:** the chat shows a one-time code like `1234-5678`; type it
into the **Link your chat AI** box in the panel. A green **Chat** light in the panel's title bar means it is linked.
The link lasts until you close the chat session or the browser, or press **Unlink chat AI** in My info.

**You approve every answer.** What the chat suggests appears in the panel under "Check before filling". Edit any
answer, clear one to skip it, then press the Fill button (it says how many, for example **Fill these 2 answers**), or **Discard** them all.
The chat waits up to a minute for you; after that the answers stay in the panel for you to approve later.

## Tools the chat AI gets

| Tool | What it does |
|---|---|
| `smartfill_read_application` | Questions on the open page (id, type, options, status) and the page's visible text, usually the job posting. No form values; your contact details are blanked out of the text; secret fields (passwords, card and ID numbers, codes) are only counted. |
| `smartfill_fill_answers` | Proposes answers by exact question id. Each must fit its question (one of the options, a YYYY-MM-DD date, true/false for a checkbox, a length limit). You approve them in the panel; then SmartFill fills and checks them and reports back. Refuses secret fields (passwords, card and ID numbers, codes) and file uploads. Never submits. |
| `smartfill_next_page` | Presses the page's one Next / Continue button to reach the next page. Never a final button (Submit, Apply, Finish, Send); refuses on the last step or when it's unclear which button moves on. |
| `smartfill_set_context` | Proposes notes for later pages (your background, the role). Saved only if you approve them; then SmartFill's small AI (Gemini) can use them. |

## No MCP? Copy and paste

In the side panel's "Left for you" group, **Ask a chat AI** copies the open questions, the job posting and an
"About me" section (the work and education lines from My info, salary only if you allow it) as a prompt for any
chat (ChatGPT, Claude, Gemini). Paste the chat's reply anywhere on the panel's main page (not inside My info): its
answers are checked the same way and wait for your approval before anything is filled.

The button is hidden while a chat AI is linked (ask that chat instead) and when the only open questions are file
uploads.

## Safety

* Listens on `127.0.0.1:47321` only. To change the port, set `SMARTFILL_LINK_PORT` for the server and the same number as `linkPort` in the extension's storage (default `DEFAULT_LINK_PORT` in `smartfill/src/chatlink.ts`; release builds' content security policy allows only 47321).
* Only the SmartFill extension can talk to it: every request is a POST with the `X-SmartFill-Link` header and a `chrome-extension://` Origin (requests without an Origin, and web pages, are refused), and the Host must be localhost.
* Pairing: a one-time 8-digit code, shown only through your chat, is traded once for a random session token. Five wrong tries burn the code. After pairing, only the extension that paired is accepted; for the store release, `PUBLISHED_EXTENSION_ID` pins the published id.
* The panel trusts the link only after it proves it holds the session token (an HMAC over a fresh random challenge), so another program on the port can't pose as it.
* Tool arguments are checked against each tool's schema before anything reaches the panel, and the panel checks every answer again.
* Page text handed to the chat AI is labelled as untrusted data. Hidden text (zero opacity, tiny fonts, off-screen) and invisible characters are removed first.
* Remaining risk: the code is short, so if some other program already holds the port when you type a code, it could accept it. Chrome Native Messaging (planned) removes the open port altogether.
