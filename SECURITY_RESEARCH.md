# SmartFill & Chat-Link Public Release Security Research

**Target Scope:** SmartFill Chrome Extension v3.1.0 (`smartfill/`) and `chat-link` MCP Companion (`chat-link/smartfill-link.mjs`)  
**Release Channels:** Chrome Web Store (CWS) + public npm registry (`chat-link`)  
**Audit Basis:** Static read-only audit of `smartfill/`, `chat-link/`, `package.json`, `build.mjs`, `.gitignore`, and current Chrome Web Store, Chrome MV3, Google AI Studio, OWASP, MCP, and npm platform guidance (`smartfill.pem` untouched and uninspected).

---

## Executive Summary

SmartFill already incorporates several sound baseline security choices: it never ships a developer Gemini API key (relying on Bring-Your-Own-Key), excludes `protected` and `file` inputs from AI/MCP autofill, verifies Host headers against classic DNS rebinding on `127.0.0.1:47321`, enforces MV3's default `script-src 'self'` extension CSP, uses zero runtime dependencies in `chat-link/smartfill-link.mjs`, and never auto-clicks form submit buttons. A root `.gitignore` excluding `smartfill.pem`, `*.pem`, `smartfill.crx`, and `node_modules/` was also recently added.

However, shipping SmartFill publicly to the Chrome Web Store and `chat-link` to npm in their current state exposes users to **immediate local hijacking, cross-AI prompt injection exfiltration, silent CWS policy non-compliance, and supply-chain leaks**:

1. **Unauthenticated Localhost MCP Bridge (`chat-link/smartfill-link.mjs`, `smartfill/src/chatlink.ts`):** Port `47321` accepts missing `Origin` headers, accepts *any* installed Chrome extension (`PIN_ID` defaults to `''`), and authenticates solely with a static header (`X-SmartFill-Link: 1`). Any local process or sibling extension can read job applications or inject unreviewed answers/context.
2. **Unconfirmed AI/MCP DOM Writes & Prompt Injection ("Lethal Trifecta"):** Untrusted DOM labels, options, and visually hidden `document.body.innerText` flow into Gemini (`resolveWithAi`) and external MCP agents (`linkRead` -> Claude Code/Desktop). Both `fillAll()` and `linkFill()` immediately write returned values into the live page DOM (and `linkFill()` persists them into `cfg.answers`) without human pre-approval, while `options[]` allowlists are not enforced in code and `PROTECTED_RE` ignores `field.prompt`.
3. **Code-to-Disclosure Mismatch & CWS Policy Exposure:** Extension UI (`sidepanel.html:44`, `popup.html:45`) promises *"Only your notes, work and education info and your chat AI's notes are sent; contact details and protected questions never are,"* yet `aiFillGaps()` (`panel.ts:538`) / `resolveWithAi()` (`engine.ts:362`) transmit `cfg.vars` in full (alongside `salary`), `linkRead()` (`panel.ts:589-590`) exposes `yours`/protected question titles, and `manifest.json` requests static `<all_urls>` + `all_frames: true` `world: "MAIN"` injection with no public Privacy Policy URL.
4. **Plaintext Storage of PII & API Keys (`chrome.storage.local`):** User profile fields (`PROFILE_FIELDS`), saved answers, up to 20,000 chars of `chatContext`, site `memory`, and `aiKey` sit unencrypted on disk in the Chrome profile.
5. **Unauthenticated `MAIN`-World Bridge & Missing `sender` Checks:** `bridge.ts` and `drivers.ts` use predictable event/attribute names (`__sf_bridge_req__`, `data-sf-bridge-res`) and `Math.random()` tokens in page-shared `MAIN` world, while `background.ts`, `content.ts`, and `panel.ts` skip strict `sender.id`/`sender.tab`/`sender.origin` checks.
6. **Packaging & Key Hygiene:** `smartfill.pem` and legacy `smartfill.crx` still sit in the project root alongside `package.json`, `build.mjs` builds in-place into `smartfill/` (retaining `src/*.ts`, `HANDOFF.md`, `test.html`), `.gitignore` does not yet ignore `dist/` or `*.zip`, and `chat-link/` lacks a hardened `package.json` (`files` allowlist, `bin`, OIDC provenance).

| # | Domain | Release Risk | Key Files / Symbols | Effort |
|---|---|---|---|---|
| 1 | Data at Rest (`chrome.storage.local`) | Medium-High | `panel.ts` (`persist`, `init`), `engine.ts` (`learnField`), `profile.ts` | M–L |
| 2 | Gemini API Keys | High | `engine.ts` (`resolveWithAi`), `shared.ts` (`assertFreeTierModel`), `panel.ts` (`saveAdvancedJson`) | S |
| 3 | Localhost / MCP Link | Critical | `chat-link/smartfill-link.mjs`, `chatlink.ts` (`startChatLink`) | M (L for Native Messaging) |
| 4 | Prompt Injection | Critical | `engine.ts`, `panel.ts` (`fillAll`, `linkRead`, `linkFill`, `linkContext`), `sense.ts`, `shared.ts` (`PROTECTED_RE`) | M (L for Dual-LLM) |
| 5 | Extension Hardening | High | `manifest.json`, `bridge.ts`, `drivers.ts` (`callBridge`), `content.ts`, `background.ts`, `panel.ts` | M–L |
| 6 | Chrome Web Store Compliance | Critical (Launch Blocker) | `manifest.json`, `sidepanel.html`, `popup.html`, `panel.ts`, `engine.ts` | S–M |
| 7 | Distribution & Supply Chain | Critical (Launch Blocker) | `.gitignore`, `build.mjs`, `package.json`, `chat-link/`, `smartfill.pem`, `smartfill.crx` | S |

---

## Architecture & Attack-Surface Map

SmartFill operates across **four trust boundaries**: untrusted web pages (DOM + arbitrary page JavaScript), the extension's isolated content scripts, the privileged extension UI/service worker + storage, and external/local processes (Gemini API + `chat-link` localhost MCP bridge).

```mermaid
flowchart LR
    subgraph Z1["Zone 1: Untrusted Web Page (Host Origin)"]
        DOM["Page DOM / Hidden Text / Form Labels"]
        PageJS["Host Page JS & Prototypes (world: MAIN)"]
        Bridge["bridge.js (world: MAIN, all_frames)"]
    end

    subgraph Z2["Zone 2: Isolated Content World"]
        Content["content.js (sense.ts, drivers.ts)"]
    end

    subgraph Z3["Zone 3: Privileged Extension Context"]
        Panel["sidepanel.html / popup.html (panel.js, engine.js, chatlink.js)"]
        BG["background.js (Service Worker)"]
        LocalStore[("chrome.storage.local (Plaintext PII, aiKey, cfg)")]
        SessStore[("chrome.storage.session (lastTargetTabId)")]
    end

    subgraph Z4["Zone 4: External & Local Endpoints"]
        Gemini["Gemini API / Custom ai.endpoint"]
        LinkHTTP["smartfill-link.mjs HTTP (127.0.0.1:47321)"]
        MCP["MCP Client (Claude Code / Desktop + Local Tools)"]
    end

    DOM -->|"DOM reads (innerText, labels, options)"| Content
    Content <-->|"CustomEvent __sf_bridge_req__ + data-sf-bridge-res"| Bridge
    PageJS <-->|"Shared window, prototypes, DOM clobbering"| Bridge
    Content <-->|"chrome.tabs.sendMessage / runtime.sendMessage"| Panel
    Panel <-->|"sf-open-sidepanel"| BG
    BG -->|"tabs.onActivated / onUpdated"| SessStore
    Panel <-->|"Unencrypted read/write"| LocalStore
    Panel -->|"POST x-goog-api-key or Bearer"| Gemini
    Panel <-->|"HTTP GET/POST + X-SmartFill-Link: 1"| LinkHTTP
    LinkHTTP <-->|"JSON-RPC 2.0 over stdio"| MCP
```

### Trust-Boundary & Interface Inventory

| Boundary | Interface / Entrypoint | Exact Symbols & Files | Current Control | Key Gap |
|---|---|---|---|---|
| **Web Page <-> `MAIN` World** | Static `content_scripts` (`all_frames: true`) + DOM/JS globals | `manifest.json:11-18`; `bridge.ts:4-132` (`__sfBridgeInstalled`, `MathQuill`, `findMathApi`, `reactReset`) | Idempotency flag; `isMq` class/attr check | Runs on `<all_urls>`; vulnerable to DOM clobbering, prototype pollution, `setValue`/`__mockMQ` spoofing |
| **`ISOLATED` <-> `MAIN` Bridge** | `CustomEvent` + DOM attributes | `drivers.ts:5-35` (`callBridge`, `BRIDGE_EVENT`, `BRIDGE_RES_ATTR`); `bridge.ts:8-9,89-132` | Random-looking `Math.random()` token; cleanup in `finally` | Predictable event/attr names; unauthenticated `detail.value` interceptable by capture listeners; `readMath` trusts `br.value` |
| **Content <-> Panel / Background** | `chrome.tabs.sendMessage` & `chrome.runtime.onMessage` | `engine.ts:57-76` (`ensureInjected`, `sendToFrame`); `content.ts:219-274`; `background.ts:20-31`; `panel.ts:966,979-983` | `panel.ts:981` filters `sender.tab?.id` if `currentScan` set | `content.ts:236` & `background.ts:20` ignore `sender.id` and `sender.tab`; no `sender.origin` check |
| **Extension UI <-> Storage** | `chrome.storage.local` & `chrome.storage.session` | `panel.ts:48-58,874-884,915,920`; `engine.ts:41-46,293-305`; `background.ts:6,16` | `persist()` blanks `cfg.ai.apiKey`; `session` holds only `lastTargetTabId` | All `cfg` (23 `PROFILE_FIELDS`, `answers`, `profileText`, `chatContext`, `vars`, `rules`), `aiKey`, and `memory` stored plaintext on disk |
| **Extension <-> AI Providers** | `fetch()` from `panel.js` | `engine.ts:329-443` (`resolveWithAi`, `AI_MATCH_SCHEMA`); `shared.ts:3-21` (`GEMINI_FREE_ENDPOINT`, `assertFreeTierModel`); `panel.ts:514-561,856-859` | Excludes `f.protected` & `file`; checks `sentIds.has(m.fieldId)` | Sends `cfg.vars` & `salary`; single concatenated `input` string; allows HTTP `127.0.0.1` or arbitrary `openai` URLs; no `options[]` validation; auto-writes DOM before HITL |
| **Extension <-> Localhost MCP** | HTTP long-poll on `127.0.0.1:47321` + stdio JSON-RPC | `chatlink.ts:7-68` (`startChatLink`); `smartfill-link.mjs:25-311` (`originAllowed`, `cors`, `callPanel`, `TOOLS`); `panel.ts:576-661,939-950` | Loopback bind (`127.0.0.1`); `Host` regex; `chrome-extension://` Origin regex; `X-SmartFill-Link: 1` | `!origin` passes; `PIN_ID` empty (any extension passes); static header auth; `linkRead` sends hidden `innerText` + protected titles; `linkFill` auto-writes DOM + saves `cfg.answers` without HITL |

---

## 1. Data at Rest in `chrome.storage.local`

### (a) The Threat (Plain Words)
Everything stored in `chrome.storage.local` is written unencrypted inside the user's local Chrome profile directory on disk. SmartFill saves the user's personal profile (23 fields in `PROFILE_FIELDS` across `smartfill/src/profile.ts:17-41`—including `fullName`, `email`, `phone`, `city`, `linkedin`, `salary`, `workAuth`, `sponsorship`, and `coverLetter`), `answers` (`SavedAnswer[]`), `profileText` ("Notes for AI"), up to 20,000 characters of `chatContext`, `vars`, `rules`, site-specific autofill `memory` (`${origin}::${signature}` mapped to historical answers across visited job portals), and the plaintext Gemini/OpenAI API key (`aiKey`, `panel.ts:48-50,874-884`). Anyone with access to a filesystem backup, cloud-synced profile folder, shared OS account, or commodity infostealer malware can extract all job-application PII, browsing-linked form history, and API credentials directly from disk.

### (b) Recommended Approach
Implement a **passphrase-wrapped Data Encryption Key (DEK) vault using native WebCrypto (`PBKDF2-HMAC-SHA-256` >= 600,000 iterations + `AES-256-GCM`)**, storing wrapped keys and ciphertext in `chrome.storage.local` and keeping the unlocked DEK strictly in **`chrome.storage.session`** (default `TRUSTED_CONTEXTS`):

1. **Key Hierarchy & MV3 Serialization:**
   - Because `chrome.storage.session` only accepts **JSON-serializable values** (raw `CryptoKey` instances serialize to `{}` and break), generate a random 256-bit AES-GCM **DEK** (`extractable: true`).
   - Derive a non-extractable **Key Encryption Key (KEK)** (`extractable: false`) from the user's passphrase via `crypto.subtle.deriveKey` using `PBKDF2` (`SHA-256`, random 16-byte salt, `>= 600,000` iterations per OWASP).
   - Wrap (`wrapKey` / AES-GCM encrypt) the DEK using the KEK and store `{ wrappedDek, salt, iterations, kdf: 'PBKDF2-SHA256', v: 1 }` in `chrome.storage.local`.
   - On unlock, derive the KEK, unwrap the DEK, export the DEK (JWK/base64 raw bytes) into `chrome.storage.session` (RAM-only, automatically cleared on browser exit), and re-import it as a `CryptoKey` in `panel.ts` (`sidepanel.html` and `popup.html` share `chrome.storage.session` seamlessly). Wrapping a separate DEK also makes passphrase rotation instantaneous without re-encrypting `cfg` and `memory`.
2. **Authenticated Encryption Discipline:**
   - Encrypt sensitive records (`cfg` profile/answers/notes/chatContext/vars/rules, `aiKey`, and `memory`—preserving only non-sensitive flags like `watch` or `vaultMeta` in plaintext) using `AES-GCM` with a fresh 96-bit (12-byte) `crypto.getRandomValues` IV on every write (`persist()` in `panel.ts:48-58`, `learnField()` in `engine.ts:293-305`).
   - Bind **Additional Authenticated Data (AAD)** (e.g., storage key name + schema version) so ciphertext blocks cannot be swapped between `aiKey` and `cfg`.
   - Fail closed on `OperationError` (never silently fall back to empty config on decryption/tag mismatch—surface an unlock/corrupted-vault error instead of overwriting data).
   - Clean up legacy `raw.ai?.apiKey` migration (`panel.ts:881`) during vault migration and immediately scrub plaintext legacy keys from `chrome.storage.local`.
3. **Storage Access Level Isolation:**
   - Keep `chrome.storage.session` at Chrome's default `TRUSTED_CONTEXTS` access level. **Never** call `chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })`, ensuring content scripts (`content.js`) and compromised web renderers cannot read the unlocked DEK or session secrets.
4. **Unlock UX Lifecycle & Recovery:**
   - Prompt the user to create a vault passphrase when first saving PII (`My info`) or an `aiKey` (or allow explicit "Enable Vault Lock" in onboarding while clearly warning if unencrypted mode is chosen).
   - Add an explicit **Lock** control in `sidepanel.html` / `popup.html`, plus a configurable idle auto-lock timer (`chrome.alarms` or timestamp check clearing `chrome.storage.session` and zeroing/clearing in-memory `cfg`, `aiKey`, `currentMemory` in `panel.ts:32-35`).
   - While locked, `chatlink.ts` (`startChatLink`) must return a clear non-secret status error (e.g., `"SmartFill vault is locked; unlock SmartFill in Chrome to continue"`) to `smartfill-link.mjs`.
   - Offer **two explicit recovery paths** in UI copy: (i) zero-knowledge **"Reset & wipe vault"** (deletes ciphertext and starts fresh), and (ii) optional one-time printable **Recovery Key** (a second high-entropy random key wrapping the same DEK, kept offline by the user).
5. **Explicit Threat Limits (What Encryption at Rest Does NOT Stop):**
   - **Unlocked Runtime / OS Memory:** Once unlocked, the DEK sits in `chrome.storage.session` and plaintext `cfg`/`aiKey` sit in `panel.js` heap memory; OS-level malware/debuggers running under the same OS user can inspect Chrome process memory.
   - **Extension-Context XSS & Supply Chain:** Encryption at rest does not protect data once decrypted if malicious code executes inside `sidepanel.html` / `popup.html` (e.g., via an `innerHTML` XSS bug or compromised build/npm dependency).
   - **Compromised Renderer Abuse:** While Chromium Site Isolation and `TRUSTED_CONTEXTS` prevent web pages from directly reading `chrome.storage.*`, unvalidated `runtime.onMessage` handlers can still be abused across IPC if sender checks are missing (see Section 5).

### (c) Other Options, with Tradeoffs
| Option | How It Works | Tradeoffs vs. Recommended |
|---|---|---|
| **Argon2id (WASM) instead of PBKDF2** | Bundle a WASM Argon2id module (`>= 19 MiB` memory, `t=2`, `p=1` per OWASP) for passphrase key derivation. | **Pros:** Memory-hard; far stronger resistance against GPU/ASIC brute-forcing of weak passphrases.<br>**Cons:** WebCrypto lacks native Argon2id; requires relaxing MV3 CSP in `manifest.json` (`'wasm-unsafe-eval'`), introduces external WASM/npm runtime dependencies (`package.json` currently has zero), and increases bundle size. PBKDF2 (`600,000+` iterations) preserves strict `'self'` CSP with zero dependencies. |
| **Passphrase-less `IndexedDB` non-extractable `CryptoKey`** | Generate a random AES-GCM `CryptoKey` (`extractable: false`) and store it in extension `IndexedDB` (Structured Clone supports `CryptoKey`), avoiding passphrase prompts. | **Pros:** Zero unlock UX friction.<br>**Cons:** Chrome writes `IndexedDB` files into the exact same local OS user profile directory. Anyone with disk/profile access can launch or hijack that profile to decrypt via Chrome's own extension context—stopping casual JSON viewing, not true local-disk compromise. |
| **Session-only `aiKey` (no full vault)** | Store `aiKey` solely in `chrome.storage.session` (never persisted to `chrome.storage.local`), leaving `cfg` plaintext. | **Pros:** Minimal code change (`S` effort); key never hits disk.<br>**Cons:** Forces users to re-paste their Gemini key every Chrome restart, and leaves all PII (`PROFILE_FIELDS`, `answers`, `chatContext`, `memory`) unencrypted on disk. |

### (d) Rough Effort
**M** — PBKDF2-HMAC-SHA-256 + wrapped DEK + AES-GCM ciphertext helpers + `chrome.storage.session` caching + lock/unlock/wipe UI + locked state handling in `chatlink.ts`.  
**L** — If adding Argon2id WASM (`'wasm-unsafe-eval'`), printable Recovery Key wrapping, and automatic legacy-plaintext migration across `cfg`, `aiKey`, and `memory`.

### (e) Source Links
- Chrome Extensions `chrome.storage` API (`local` vs `session` and `setAccessLevel`): https://developer.chrome.com/docs/extensions/reference/api/storage
- MDN `StorageArea.setAccessLevel()`: https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/storage/StorageArea/setAccessLevel
- Chrome MV3 Content Security Policy (`'wasm-unsafe-eval'` vs default `'self'`): https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy
- MDN Web Crypto API (`SubtleCrypto`, `deriveKey`, `encrypt`): https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto | https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/deriveKey | https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/encrypt
- OWASP Password Storage Cheat Sheet (PBKDF2 >= 600k, Argon2id 19 MiB / `t=2` / `p=1`): https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
- OWASP Key Management Cheat Sheet (AES-GCM IV uniqueness / NIST SP 800-38D): https://cheatsheetseries.owasp.org/cheatsheets/Key_Management_Cheat_Sheet.html
- Chromium Compromised Renderers Security Model: https://chromium.googlesource.com/chromium/src/+/master/docs/security/compromised-renderers.md
- Chrome Extensions Security Best Practices: https://developer.chrome.com/docs/extensions/develop/migrate/improve-security

---

## 2. Gemini API Keys

### (a) The Threat (Plain Words)
Any API key (`AIza...`) embedded inside a published Chrome extension bundle is public: anyone can download and unpack the `.crx`/`.zip` and extract the key within seconds, running arbitrary Gemini workloads on the developer's account. SmartFill wisely avoids bundling a developer key (`aiKey` defaults to `''`) and uses a Bring-Your-Own-Key (BYOK) model (`panel.ts:48-50,921-924`, `engine.ts:369-384`), which isolates financial blast radius to each user's own key.

Even with BYOK, three concrete risks remain in the current implementation:
1. **Arbitrary / Cleartext Key Forwarding (`engine.ts:366-368,402`, `panel.ts:856-859`):** `saveAdvancedJson()` lets imported JSON overwrite `cfg.ai.provider` and `cfg.ai.endpoint` (and even ingest `parsed.ai.apiKey`). In `resolveWithAi()`, `provider === 'gemini'` swaps `GEMINI_FREE_ENDPOINT` for any `http://127.0.0.1` or `http://localhost` URL (sending `x-goog-api-key` over cleartext HTTP), while `provider === 'openai'` sends `Authorization: Bearer ${ai.apiKey}` to **any** user/JSON-configured `ai.endpoint` URL—creating a silent key-exfiltration vector if a user pastes untrusted rules JSON.
2. **Plaintext Key Persistence:** `aiKey` is stored unencrypted in `chrome.storage.local` (`panel.ts:50`).
3. **Billing Blast Radius & Delayed Revocation:** `assertFreeTierModel()` (`shared.ts:13-21`) validates only the model string (when `provider === 'gemini'`), not whether the user's AI Studio GCP project has billing attached. As Truffle Security's Feb 2026 disclosure showed (2,863 exposed `AIza` keys resulting in $10k–$82k+ billing spikes and full GCP project suspensions), standard GCP budget alerts notify *after* spend occurs and do not stop runaway traffic, and key deletion can have brief propagation delays.

### (b) Recommended Approach
1. **Preserve Strict BYOK (Never Bundle a Developer Key):** Continue requiring users to supply their own key when enabling AI gap-filling (`aiFillGaps`, `panel.ts:530-547`), and never embed an `AIza` key in source or built bundles.
2. **Pin Endpoints & Lock Down `saveAdvancedJson()`:**
   - In `engine.ts:365-422`, pin production builds strictly to HTTPS `GEMINI_FREE_ENDPOINT` (`https://generativelanguage.googleapis.com/v1beta/interactions`). Gate the `http://127.0.0.1|localhost` endpoint override (`L366-368`) behind a build-time dev/test flag so production extensions never send `x-goog-api-key` over cleartext HTTP.
   - Remove or strictly gate custom `ai.provider` / `ai.endpoint` merging in `saveAdvancedJson()` (`panel.ts:856-859`)—do not allow pasted JSON rules in `#cfg` to redirect `aiKey` to arbitrary third-party domains (or remove the undocumented `openai` arbitrary-endpoint branch from the CWS build unless behind a separate, explicit high-warning advanced toggle and matching CSP `connect-src`).
3. **Encrypt `aiKey` at Rest & Never Log It:** Store `aiKey` inside the Section 1 AES-GCM vault (never plaintext `chrome.storage.local`, and never echo `aiKey` in `setLog()`/`out`).
4. **Update UI Onboarding for Current Google AI Studio Rules (`sidepanel.html:43-59`, `popup.html:44-60`):**
   - Document Google AI Studio's **Authorization Keys** model: Google AI Studio issues keys bound to a dedicated service account and scoped to the Generative Language API by default (while standard unrestricted keys are rejected by the Gemini API and known leaked keys are actively blocked with `403 PERMISSION_DENIED`).
   - Instruct users to create a **dedicated AI Studio project** (isolated from any production GCP billing/services), remain on the Free Tier or set a **hard monthly Spend Cap** in AI Studio (unlike passive GCP budget alerts, AI Studio Spend Caps actively halt paid requests once reached), and keep the key private (revoking immediately in AI Studio if exposed).

### (c) Other Options, with Tradeoffs
| Option | How It Works | Tradeoffs vs. Recommended |
|---|---|---|
| **Developer-Hosted Backend Proxy** | Extension signs in users and calls a developer-hosted server (Cloud Run / Cloudflare Worker) holding a developer Gemini key in Secret Manager. | **Pros:** Zero API key management for users; server holds key securely.<br>**Cons:** Transfers 100% of token billing cost, abuse/bot DDoS mitigation, uptime operations, and privacy/GDPR processor liability (user resumes, job postings, and form data transit developer servers) onto the maintainer. |
| **Firebase AI Logic + App Check / Ephemeral Tokens** | Route requests via Firebase AI Logic with App Check attestation, or mint short-lived Gemini ephemeral tokens (`/v1beta/auth_tokens`) on a backend. | **Pros:** Avoids static key in extension code.<br>**Cons:** Chrome extensions lack mobile hardware attestation (`App Attest` / `Play Integrity`), requiring fragile web reCAPTCHA Enterprise flows inside popups/sidepanels; still bills the developer's GCP project; ephemeral tokens currently target Live API WebSockets rather than REST Interactions calls. |
| **Google OAuth via `chrome.identity`** | Authenticate the user with Google OAuth in the extension to call Gemini under their Google account without copy-pasting an API key. | **Pros:** Eliminates manual key copy-paste.<br>**Cons:** Requires `"identity"` permission, Google OAuth verification/consent screen review, and still requires users to have an eligible GCP/AI Studio project. |

### (d) Rough Effort
**S** — Pin `GEMINI_FREE_ENDPOINT` in `engine.ts`, stop `saveAdvancedJson()` from merging arbitrary `ai.endpoint`/`provider` overrides, encrypt `aiKey` via Section 1, and update `sidepanel.html`/`popup.html` setup guidance.  
**L** — If building and operating an authenticated backend proxy with abuse/quota controls.

### (e) Source Links
- Google AI Studio API Keys (Authorization keys, unrestricted key rejection, leaked-key enforcement, Spend Caps): https://aistudio.google.com/docs/api-key
- Truffle Security (Feb 2026 Gemini API key privilege escalation & Google fix): https://trufflesecurity.com/blog/google-fixes-the-gemini-api-key-privilege-escalation-issue
- Google Cloud Blog ("API Keys Are Open Secrets"): https://cloud.google.com/blog/topics/developers-practitioners/api-keys-are-open-secrets
- Firebase AI Logic + App Check: https://firebase.google.com/docs/ai-logic
- Google AI Studio Live API Ephemeral Tokens: https://aistudio.google.com/docs/live-api/ephemeral-tokens

---

## 3. Localhost / MCP Link

### (a) The Threat (Plain Words)
`chat-link/smartfill-link.mjs` runs a local HTTP server on `127.0.0.1:47321` (`L25,181`) while `smartfill/src/chatlink.ts` (`startChatLink`) polls `http://127.0.0.1:47321/link/{hello,next,reply}`. Although it restricts the `Host` header (`L113`, stopping classic DNS rebinding like `Host: evil.com:47321`), three major vulnerabilities allow local or sibling-extension takeover:

1. **Missing `Origin` Bypass (`smartfill-link.mjs:83`):** `originAllowed()` explicitly returns `true` when `Origin` is absent (`if (!origin) return true;`). Any local script, CLI tool, malware, or second user on a multi-user machine can omit `Origin`, send the hardcoded constant header `X-SmartFill-Link: 1` (`L121`, `chatlink.ts:20`), poll `/link/next` to steal MCP tool jobs (`fill_answers`, `set_context`), or forge `/link/reply` responses to exfiltrate data back to the user's MCP client.
2. **Sibling Extension Impersonation (`smartfill-link.mjs:27-28,84-85`):** `PUBLISHED_EXTENSION_ID` / `PIN_ID` defaults to `''`. When `Origin` is present, `/^chrome-extension:\/\/([a-p]{32})$/` matches **any** installed Chrome extension. A malicious or compromised browser extension can silently intercept job applications or push unauthorized `fill_answers` / `set_context` jobs to `smartfill-link`.
3. **Port Hijacking & No Server-to-Panel Auth:** Port `47321` is static and unauthenticated on the server side (`chatlink.ts:36` trusts any `200 OK` from `/link/hello`). Another local process binding `127.0.0.1:47321` first (or racing Windows socket binding) can impersonate `smartfill-link`, capture `linkRead()` payloads (job posting + open questions), and push arbitrary `fill_answers` or `set_context` instructions into the panel.
4. **PNA -> Chrome Local Network Access (LNA) Transition:** `cors()` (`smartfill-link.mjs:94`) emits legacy `Access-Control-Allow-Private-Network: true`, whereas Chrome is replacing Private Network Access with **Local Network Access (LNA)** permissions (`local-network` / `loopback-network` in Chrome 145+). Extension pages (`sidepanel.html` / `popup.html`) bypass web LNA prompts when granted explicit host permissions—so if `<all_urls>` is removed in Section 5, `manifest.json` must retain `http://127.0.0.1/*` (or move to Native Messaging).

### (b) Recommended Approach
1. **Immediate Launch-Blocking Hardening (Keep HTTP + Stdio MCP, Eliminate Impersonation):**
   - **Per-Session CSPRNG Token + Interactive Pairing:** Replace static `X-SmartFill-Link: 1` with a cryptographically random token (`crypto.randomBytes(32).toString('hex')`) generated on server startup—or a short-lived **6–8 digit one-time pairing code** displayed via MCP / `stderr` (`smartfill-link.mjs`) and entered once in the SmartFill panel to exchange (over a single-use `/link/pair` endpoint) for an ephemeral session bearer token (`Authorization: Bearer <token>` or `X-SmartFill-Token`). Store the token only in `chrome.storage.session` / memory, never `chrome.storage.local`.
   - **Reject Missing `Origin` (`smartfill-link.mjs:83`):** Change `if (!origin) return true;` to `if (!origin) return false;`! MCP clients communicate strictly over `stdin`/`stdout`; only the browser extension should ever speak HTTP to `smartfill-link`.
   - **Enforce `PUBLISHED_EXTENSION_ID` (`smartfill-link.mjs:27-28`):** Pin `PUBLISHED_EXTENSION_ID` to the production CWS Extension ID before release (allowing `SMARTFILL_EXTENSION_ID` override only when an explicit dev mode/flag is intended), rejecting all other `chrome-extension://` origins.
   - **Mutual Server Authentication & Port Binding:** Have `smartfill-link.mjs` prove possession of the pairing secret/HMAC challenge on `/link/hello` (preventing a rogue local process on `47321` from masquerading as the MCP server), support ephemeral port selection (`SMARTFILL_LINK_PORT` or fallback range), and validate `Host` (`127.0.0.1:${PORT}` / `localhost:${PORT}` / `[::1]:${PORT}` if IPv6 bound) *before* reading request bodies. Keep `OPTIONS` strictly non-mutating and require non-simple custom headers so web pages cannot execute simple-request CSRF.
   - **Server-Side MCP Argument Validation (`smartfill-link.mjs:270-281`):** Validate `tools/call` `params.arguments` against `TOOLS[].inputSchema` in Node before calling `callPanel()`.
2. **Medium-Term Architectural Upgrade — Chrome Native Messaging:**
   - Replace TCP port `47321` entirely with `nativeMessaging` (`chrome.runtime.connectNative`), eliminating open localhost sockets, CORS/LNA prompts, DNS rebinding, and sibling-extension access via OS stdio pipes and Native Messaging host manifests restricted to `allowed_origins: ["chrome-extension://<published-id>/"]`.

### (c) Other Options, with Tradeoffs
| Option | How It Works | Tradeoffs vs. Recommended |
|---|---|---|
| **Chrome Native Messaging + Local Broker (Now vs. Later)** | Chrome spawns a native host on demand via stdio (32-bit length prefix; 1 MiB host->ext, 64 MiB ext->host limits), bridged to the MCP stdio server over a `0600` Unix domain socket or Windows Named Pipe with user-only NTFS ACL. | **Pros:** Strongest OS-enforced isolation (`allowed_origins`), zero listening TCP ports, no LNA/CORS complexity.<br>**Cons:** Claude Desktop/Code also spawn their own stdio MCP server, requiring a small dual-sided broker + OS installer/Windows Registry key (`HKCU\Software\Google\Chrome\NativeMessagingHosts\...`) instead of a zero-install `npx` command. |
| **Unix Domain Socket / Windows Named Pipe Directly from Extension** | Bind an ACL-restricted pipe/socket instead of `127.0.0.1:47321`. | **Pros:** OS filesystem/NTFS ACL protection.<br>**Cons:** Extension JS in Chrome cannot connect to Unix sockets or Windows Named Pipes directly without Native Messaging. |
| **Shared `0600` Secret File Read by Extension** | Server writes a random secret to a user-only file on disk; extension reads it automatically. | **Pros:** No manual pairing step.<br>**Cons:** Chrome extensions cannot read arbitrary local files without Native Messaging or user file selection; interactive pairing / one-time token paste is simpler and zero-install for pure HTTP. |

### (d) Rough Effort
**M** — Ephemeral CSPRNG bearer token / pairing-code exchange, strict `Origin` rejection (`!origin -> 403`), pinned `PUBLISHED_EXTENSION_ID`, server challenge/HMAC verification, and MCP schema validation across `smartfill-link.mjs` and `chatlink.ts` + panel UI.  
**L** — Full migration to Chrome Native Messaging + local socket/pipe broker + cross-platform manifest installer.

### (e) Source Links
- Chrome Local Network Access Guide: https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access
- Chrome Local Network Access Blog (PNA superseding & rollout): https://developer.chrome.com/blog/local-network-access
- Chrome Status — LNA Split Permissions (`local-network` / `loopback-network`): https://chromestatus.com/feature/5152728072060928
- MCP Security Best Practices (DNS rebinding, Origin/Host, localhost): https://modelcontextprotocol.io/docs/draft/tutorials/security/security_best_practices
- MCP Local Server Security: https://modelcontextprotocol.io/docs/draft/tutorials/security/local-server-security
- Chrome Native Messaging Documentation: https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
- OWASP DNS Rebinding (WSTG): https://wstg.owasp.org/latest/15-Client-side/19-DNS_Rebinding/
- OWASP CSRF Prevention Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html

---

## 4. Prompt Injection

### (a) The Threat (Plain Words)
Malicious web pages or attacker-crafted job postings can embed hidden instructions inside form `<label>`s, surrounding `prompt` paragraphs, dropdown `options`, or visually concealed page text (`opacity: 0`, `font-size: 1px`, white-on-white, off-screen positioning—all extracted by `document.body.innerText` in `content.ts:252`). SmartFill feeds this untrusted web content into **two** LLM pipelines:

1. **Built-In Gemini (`engine.ts:329-443`, `panel.ts:514-561`):** `resolveWithAi()` concatenates `systemPrompt` and raw `safeFields` inside a single `input` string (`engine.ts:378`) alongside `profileText`, `Work`/`Education` (including `salary`, `profile.ts:30`), `chatContext`, and **`cfg.vars`** (`engine.ts:362`, contradicting the UI claim in `sidepanel.html:44`). An injected field label can instruct Gemini to dump `profileText`, `chatContext`, or `vars` into an attacker-monitored text box, and `fillAll()` (`panel.ts:550-552`) immediately writes Gemini's output into the page DOM (`run(false)`) before user review—exposing it instantly to page `input`/`change` listeners.
2. **External Chat AI over MCP (`chat-link/smartfill-link.mjs`, `panel.ts:576-661`, `copyForChat` `L664-695`):** `linkRead()` mixes untrusted `page.text` (up to 8,000 chars), `questions`/`context`/`options`, and a plain `rules` string in one JSON blob. When connected to Claude Code or Claude Desktop—which hold access to local repositories, `.env` files, SSH keys, and shell/MCP tools—this creates Simon Willison's **"Lethal Trifecta"** (private data access + untrusted content exposure + external write/exfiltration sink):
   - A prompt-injected job posting can hijack Claude to read local secrets and write them straight into attacker page inputs via `smartfill_fill_answers` (which `linkFill()`, `panel.ts:633-634`, executes immediately via `run(false)` AND persists into `cfg.answers` when `remember !== false`, while also accepting title-based fallback matching at `L622`), or copy-paste via the `paste` handler (`panel.ts:939-950`).
   - It can also poison `cfg.chatContext` (up to 20,000 chars via `smartfill_set_context`, `panel.ts:656`) so Gemini executes malicious instructions on *later* sites.
   - `waitForOptions()` (`drivers.ts:101-109,302-305`) uses `queryAllDeep('[role="option"], [role="menuitem"], [class*="option"], [data-option]')` across the entire document and calls `.click()` on substring text matches (`includes`), risking unintended clicks if an attacker plants decoy elements or an LLM emits partial option text.
3. **Sensitive Field Guard Gaps (`shared.ts:25-26`, `sense.ts:561-563`):** `PROTECTED_RE` is tested only against `${label} ${typeAttr} ${autoAttr} ${prefix} ${suffix}` (`sense.ts:563`)—**ignoring `field.prompt`**—so sensitive questions phrased in a paragraph above an unlabeled input have `protected: false`. `PROTECTED_RE` also lacks tokens for `pin`, `iban`, `swift`, `tax id`/`tin`/`ein`/`itin`, `passport`, `driver's license`, `national id`, `security question`, `maiden name`, `criminal`/`felony`/`conviction`, `citizenship`, `mfa`/`totp`/`verification code`, `bday*`, `cc-name`/`cc-type`, `new-password`, and `current-password`. Additionally, `questionFor()` (`panel.ts:589-590`) still leaks protected field titles (`yours`) to the MCP client.

### (b) Recommended Approach
Deploy layered, deterministic defenses that break the Lethal Trifecta regardless of model compliance:

1. **Separate Instructions from Untrusted DOM Data:**
   - **Gemini (`engine.ts:376-384`):** Move `systemPrompt` out of `input` into the Interactions API's dedicated top-level `system_instruction` parameter, and wrap untrusted `safeFields` inside randomized XML/nonce delimiters (e.g., `<untrusted_dom_fields nonce="<uuid>">...</untrusted_dom_fields>`), explicitly instructing the model in `system_instruction` to treat contents strictly as passive form metadata and ignore any imperatives inside. Stop passing `cfg.vars` into `resolveWithAi` (`engine.ts:362`, `panel.ts:538`).
   - **MCP (`panel.ts:599-610`, `smartfill-link.mjs:187-244`):** Keep behavioral instructions strictly in MCP `initialize.instructions` / tool descriptions rather than inside `linkRead()`'s `rules` field alongside untrusted `page.text`. Wrap `page.text` and `questions` in untrusted-data delimiters/warnings, strip zero-width / bidirectional / control Unicode characters, enforce tighter `label` / `options` length caps in `FieldIR` extraction (`sense.ts:558`), and filter visually hidden elements (`opacity: 0`, `font-size < 2px`, zero-area or off-screen clipped elements) when collecting `smartfill-page-text` (`content.ts:250-255`).
2. **Enforce Deterministic Schema & Application-Layer Allowlists:**
   - Tighten `AI_MATCH_SCHEMA` (`engine.ts:309-327`) with `additionalProperties: false` on root and match item objects, and add strict application-layer validation in **both** `resolveWithAi()` (`engine.ts:433-442`) and `linkFill()` (`panel.ts:612-653`):
     - Require exact composite `fieldId` matches against eligible (`!protected && kind !== 'file'`) `left` fields—remove the loose `rows.find(x => x.title.toLowerCase() === key.toLowerCase())` fallback (`panel.ts:622`) on MCP fills.
     - **Enforce `options[]` allowlists:** Whenever a field exposes `options`, reject any AI or MCP value not matching an allowed option verbatim (closing arbitrary secret exfiltration into `<select>` / combo / radio fields).
     - Enforce format and length caps by `FieldIR.kind` (`YYYY-MM-DD` for `date`, `'true'|'false'` for boolean `choice`, bounded character limits per kind).
3. **Mandatory Human-in-the-Loop (HITL) Confirmation Gate (Break the Trifecta):**
   - **Never** write Gemini or MCP-supplied values directly into the live page DOM or `cfg.answers` (`fillAll()` `panel.ts:550-552`, `linkFill()` `panel.ts:633-634`, `paste` handler `panel.ts:947`).
   - Instead, stage AI/MCP proposals solely as **unapplied drafts inside SmartFill's side panel** (`overrides` + `aiDrafts` / `chatDrafts`), displaying `(Question -> Proposed Answer)` previews and requiring an explicit user click (e.g., **"Approve & Fill"**) before calling `run(false)` or `saveAnswers()`. Similarly, flag or require confirmation before `linkContext()` (`panel.ts:655-661`) updates `cfg.chatContext` used by Gemini.
4. **Strengthen Sensitive Field Guards & Combo Scoping:**
   - Include `prompt` (`sense.ts:563`) in `PROTECTED_RE.test(...)` and expand `PROTECTED_RE` (`shared.ts:25-26`) to cover `pin`, `iban`, `swift`, `tax.?id`, `\b(tin|ein|itin)\b`, `passport`, `driver'?s? licen[cs]e`, `national id`, `security question`, `maiden name`, `criminal|felony|conviction`, `citizenship`, `mfa|totp|verification code`, `bday(?:-(?:day|month|year))?`, `cc-(?:name|type|given-name|family-name)`, `new-password`, and `current-password`.
   - Omit sensitive titles from `questionFor()` (`panel.ts:589-590`) when `r.state === 'yours'` (return only `{ id, status: 'only the user', redacted: true }` or a summary count).
   - Scope `waitForOptions()` (`drivers.ts:101-109`) to the trigger's `aria-controls` / `aria-owns` / active listbox container when present, and prefer exact option matches over loose `.includes()` matching (`L107`).

### (c) Other Options, with Tradeoffs
| Option | How It Works | Tradeoffs vs. Recommended |
|---|---|---|
| **Dual-LLM / Quarantined Reader (CaMeL Pattern)** | Route raw untrusted `page.text` and DOM labels through a separate, tool-less, secret-less LLM that extracts sanitized structured facts before any privileged assistant sees them. | **Pros:** Strongest structural protection against arbitrary prose prompt injection.<br>**Cons:** Doubles LLM cost and latency, complicates BYOK setup, and adds UX complexity for a client-side extension. |
| **Disable `page.text` & `chatContext` Bridging** | Remove `smartfill-page-text` (`content.ts:250-255`) and `smartfill_set_context` (`panel.ts:655-661`), sending only individual field labels. | **Pros:** Small (`S`) change; eliminates hidden job-description prose injection and cross-AI `chatContext` poisoning.<br>**Cons:** Noticeably reduces AI answer quality when essay questions depend on job-posting context or conversation background. |
| **Regex / Classifier Jailbreak Pre-Filtering** | Scan DOM text for phrases like `"ignore previous instructions"` before calling the LLM. | **Pros:** Easy to add.<br>**Cons:** Trivial to evade via paraphrasing, Unicode homoglyphs, or encoding; OWASP warns against relying on input-filter regexes as a primary prompt-injection defense. |

### (d) Rough Effort
**M** — `system_instruction` + XML nonce isolation, dropping `cfg.vars`, `options[]`/format allowlist checks, HITL draft-approval gating for `fillAll`/`linkFill`/`paste`, `PROTECTED_RE` + `prompt` fix, and `questionFor` title redaction.  
**L** — Adding CSS-visibility-aware `page.text` filtering and/or Dual-LLM quarantine.

### (e) Source Links
- OWASP LLM Prompt Injection Prevention Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html
- OWASP MCP Security Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html
- OWASP AI Agent Security Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/AI_Agent_Security_Cheat_Sheet.html
- OWASP MCP03 Tool Poisoning: https://owasp.org/www-project-mcp-top-10/2025/MCP03-2025%E2%80%93Tool-Poisoning
- Google Cloud Agentic Prompt Engineering (XML delimiters): https://docs.cloud.google.com/gemini/docs/discover/engineer-agentic-prompts
- Google AI Studio Interactions API (`system_instruction`, `system_input`, `response_format`): https://aistudio.google.com/docs/interactions-overview
- Google AI Studio Structured Outputs (schema vs. application-layer validation): https://aistudio.google.com/docs/structured-output
- MCP Specification — Server Tools (HITL & untrusted output): https://modelcontextprotocol.io/specification/2025-11-25/server/tools
- MCP Local Server Security: https://modelcontextprotocol.io/docs/draft/tutorials/security/local-server-security
- Simon Willison ("Lethal Trifecta" / GitHub MCP Exploited): https://simonwillison.net/2025/May/26/github-mcp-exploited/

---

## 5. Extension Hardening

### (a) The Threat (Plain Words)
1. **Always-On `<all_urls>` + `world: "MAIN"` Injection (`manifest.json:6-25`):** SmartFill declares `host_permissions: ["<all_urls>"]` and injects **both** `bridge.js` (`world: "MAIN"`) and `content.js` (`ISOLATED`) statically into every frame (`all_frames: true`) on every website the user visits—including banking, healthcare, and email—rendering `activeTab` redundant and displaying Chrome's broadest install warning (*"Read and change all your data on all websites"*).
2. **Hostile `MAIN`-World Execution (`bridge.ts:1-133`, `drivers.ts:10-35,207-209`):** Because `bridge.js` runs in the page's JavaScript context under the host page's CSP, untrusted page JS shares every global and prototype with it:
   - **DOM Clobbering:** `<div id="__sfBridgeInstalled"></div>` clobbers `window.__sfBridgeInstalled` (`bridge.ts:5`), disabling the bridge; `<a id="MathQuill">` shadows `g.MathQuill` (`L67`).
   - **Prototype Pollution & Controller Spoofing:** Page JS can tamper with `Object.prototype`, `CustomEvent.prototype.detail`, `Event.prototype.composedPath`, `JSON.stringify`/`toJSON`, or attach malicious `setValue`/`getValue`/`__mockMQ`/`__mathquill` hooks (`bridge.ts:32-60`). `drivers.ts:207-209` (`readMath`) trusts `br.value` from `data-sf-bridge-res` without validation.
   - **`CustomEvent` & Attribute Spoofing:** Predictable names (`__sf_bridge_req__`, `data-sf-bridge-res`) and a `Math.random().toString(36).slice(2)` token (`drivers.ts:15`) let capture-phase page listeners read `detail.value` (exfiltrating values being filled), call `stopPropagation()`, or forge `data-sf-bridge-res`.
3. **Unvalidated Extension Messaging (`content.ts:236`, `background.ts:20-31`, `panel.ts:979-983`):** `content.ts:236` ignores `_sender`; `background.ts:20` handles `sf-open-sidepanel` without checking `sender.id === chrome.runtime.id` or `!sender.tab`; and `panel.ts:980-981` accepts `sf-dom-changed` without verifying `sender.id === chrome.runtime.id`, `sender.tab`, or `sender.origin` (allowing any iframe in `currentScan.tabId`—or unguarded senders when `currentScan` is null—to trigger rescans).
4. **Unrestricted `connect-src` & `innerHTML` Sinks (`manifest.json`, `panel.ts`):** Omitting `content_security_policy` leaves `connect-src` wide open for exfiltration if an attacker compromises `ai.endpoint` or triggers XSS in `panel.ts` (`L249-268,280,333,737,788,796` use `innerHTML`, currently relying on `esc()`).

### (b) Recommended Approach
1. **Minimize Host Permissions (`manifest.json`):**
   - Remove `<all_urls>` from static `content_scripts` and `host_permissions`.
   - Narrow `permissions` to `["storage", "activeTab", "scripting", "sidePanel"]` and move broad site access to `"optional_host_permissions": ["https://*/*", "http://*/*"]`, keeping explicit `"host_permissions"` only for required external/local endpoints (`["https://generativelanguage.googleapis.com/*", "http://127.0.0.1/*"]` if keeping HTTP Chat Link).
   - Because `activeTab` only grants temporary access on explicit user gestures (clicking the toolbar button or action within the extension) and does not persist across page navigations, use `activeTab` + programmatic `chrome.scripting.executeScript` for one-click scan/fill, and offer an explicit per-site **"Enable auto-watch on this site"** prompt using `chrome.permissions.request({ origins: [originPattern] })` + `chrome.scripting.registerContentScripts` for multi-page ATS flows. Drop `webNavigation` if `chrome.scripting.executeScript({ target: { tabId, allFrames: true } })` satisfies frame scanning.
2. **Replace or Harden the `MAIN`-World Bridge (`bridge.ts`, `drivers.ts`, `engine.ts:57-64`):**
   - **Preferred (Eliminate Persistent Bridge):** Stop injecting `bridge.js` statically on all pages. Instead, perform `reactReset`, `mathWrite`, and `mathRead` on demand using parameterized `chrome.scripting.executeScript({ target: { tabId, frameId }, world: 'MAIN', func, args })` (or only inject when `sense.ts` detects a React input / math widget). This completely eliminates persistent `__sf_bridge_req__` / `data-sf-bridge-res` eavesdropping and spoofing.
   - **If Retaining Synchronous DOM Bridge:** Inject per-session `crypto.randomUUID()` event/attribute names into closure scope (never `window.__sfBridgeInstalled` or static `__sf_bridge_req__`), use `Object.create(null)` and `WeakMap` instead of plain objects, verify `!(g.MathQuill instanceof Element)` against DOM clobbering, remove test hooks (`__mockMQ`) in production builds, and strictly validate `br` types/lengths in `drivers.ts`.
3. **Strict `runtime.onMessage` Sender Validation:**
   - Validate `sender.id === chrome.runtime.id` on **every** `chrome.runtime.onMessage` listener (`content.ts:236`, `background.ts:20`, `panel.ts:979`).
   - On `sf-open-sidepanel` (`background.ts:20`), also enforce `!sender.tab` so content scripts / compromised renderers cannot open extension UI.
   - On `content.ts:236`, require `!sender.tab` (messages originate only from extension UI/background).
   - On `sf-dom-changed` (`panel.ts:979`), require `Boolean(currentScan && sender.tab?.id === currentScan.tabId)` and verify `sender.origin` matches the scanned frame/page context.
4. **Explicit Strict MV3 CSP & Safer DOM Rendering:**
   - Declare an explicit `content_security_policy.extension_pages` in `manifest.json`:
     `"script-src 'self'; object-src 'self'; connect-src 'self' https://generativelanguage.googleapis.com http://127.0.0.1:47321; base-uri 'none'; form-action 'none';"` (matching exact configured ports/endpoints).
   - Replace `innerHTML` calls in `panel.ts` (`L249-268,280,333,737,788,796`) with `document.createElement` + `textContent` / `replaceChildren` so there are zero HTML injection sinks in privileged extension pages.

### (c) Other Options, with Tradeoffs
| Option | How It Works | Tradeoffs vs. Recommended |
|---|---|---|
| **`activeTab` Only (No `optional_host_permissions`)** | Remove both `<all_urls>` and `optional_host_permissions`; rely strictly on user clicks to scan/fill. | **Pros:** Zero host permission install warnings; fastest CWS review.<br>**Cons:** Breaks `watch` auto-rescan across multi-step applications and SPA redirects unless the user clicks the extension icon on each navigation. |
| **Keep Hardened `CustomEvent` Bridge vs. `executeScript({ world: 'MAIN', func })`** | Keep `bridge.js` injected on active tabs with randomized closure channels instead of calling `executeScript` per field. | **Pros:** Synchronous, lowest latency for pages with dozens of math/React inputs.<br>**Cons:** Retains a `MAIN`-world listener exposed to page prototype pollution; `executeScript({ world: 'MAIN', func, args })` batched per frame removes the channel entirely at minor IPC cost. |

### (d) Rough Effort
**M** — Strict `sender` validation, explicit CSP, removing `innerHTML` in `panel.ts`, and hardening or replacing `bridge.ts` via on-demand `executeScript`.  
**M–L** — Migrating `<all_urls>` to `activeTab` + per-origin `optional_host_permissions` + `registerContentScripts` UX across `sidepanel.html` / `popup.html`.

### (e) Source Links
- Chrome `activeTab` Concept: https://developer.chrome.com/docs/extensions/develop/concepts/activeTab
- Chrome `permissions` API & Optional Permissions: https://developer.chrome.com/docs/extensions/reference/api/permissions
- Chrome Declare Permissions: https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions
- Chrome `chrome.scripting` API (`world: "MAIN"`, `registerContentScripts`): https://developer.chrome.com/docs/extensions/reference/api/scripting
- Chrome Content Scripts & Isolated Worlds: https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts
- Chrome MV3 Content Security Policy: https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy
- Chrome `runtime` API (`MessageSender`: `id`, `origin`, `tab`): https://developer.chrome.com/docs/extensions/reference/api/runtime
- Chrome Improve Extension Security: https://developer.chrome.com/docs/extensions/develop/migrate/improve-security
- OWASP Prototype Pollution Prevention Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Prototype_Pollution_Prevention_Cheat_Sheet.html
- OWASP DOM Clobbering Prevention Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/DOM_Clobbering_Prevention_Cheat_Sheet.html

---

## 6. Chrome Web Store Compliance

### (a) The Threat (Plain Words)
Submitting SmartFill to the Chrome Web Store in its current state risks immediate rejection or post-publish removal under CWS's User Data, Limited Use, Single Purpose, Minimum Permission, and 2026 AI/Privacy policies:
1. **UI Disclosure Contradicts Actual Egress (Direct User Data Policy Violation):** `sidepanel.html:44` and `popup.html:45` state: *"Only your notes, work and education info and your chat AI's notes are sent; contact details and protected questions never are."* In reality:
   - `aiFillGaps()` (`panel.ts:538`) / `resolveWithAi()` (`engine.ts:362`) transmits **`cfg.vars` in full** to Gemini (exposing any user-defined template variables stored in `cfg.vars` via Advanced JSON `#cfg`), alongside `salary` (`profile.ts:30`) in `aiNotes()` (`panel.ts:517`). Note also that `effectiveConfig()` (`profile.ts:64`, called by `runtimeConfig()` at `panel.ts:61-63`) returns a new object with `vars: { ...profile, ...(cfg.vars ?? {}) }`, so while `aiFillGaps()` currently passes raw `cfg.vars ?? {}` rather than `runtimeConfig().vars`, any future refactor passing `runtimeConfig().vars` to `resolveWithAi()` would immediately leak all contact details in `cfg.profile`.
   - `linkRead()` (`panel.ts:589-590,599-610`) sends `yours`/protected question **titles** plus up to 8,000 chars of `document.body.innerText` (`content.ts:252`) to `127.0.0.1:47321` (which forwards them to external/cloud MCP clients such as Claude).
   Under CWS User Data & 2026 Disclosure rules, inaccurate data-egress statements or missing prominent in-product consent before transmitting page/form data to external AI APIs are automatic policy violations.
2. **Excessive Permissions (`<all_urls>`, static `content_scripts`, `webNavigation`):** Requesting `<all_urls>` when `activeTab` + `optional_host_permissions` can cover autofill triggers manual CWS review and violates CWS's minimum-permission policy.
3. **Missing Public Privacy Policy & Dashboard Declarations (2026 Updates):** Every public CWS listing now requires a valid public Privacy Policy URL, exact Developer Dashboard Privacy tab disclosures covering web history/form contents/user info transmitted to third-party AI APIs (Google Gemini, plus optional local MCP bridge), and **Limited Use** certification (no ad targeting, no data brokering, no human reading).
4. **AI Guardrail & Single-Purpose Rules:** Under the 2026 Malicious & Prohibited Products policy updates, extensions must maintain one clear single purpose (*adaptive form & application autofill*) and must not bypass AI safety guardrails or automate anti-bot/CAPTCHA bypasses (SmartFill properly marks `captcha` via `PROTECTED_RE` and never auto-submits, which must be preserved and documented).

### (b) Recommended Approach
1. **Fix Code-to-Disclosure Parity Before Submission:**
   - Stop transmitting `cfg.vars` to `resolveWithAi()` (`engine.ts:362`, `panel.ts:538`), make `salary` (`profile.ts:30`) explicitly opt-in or excluded from `aiNotes()` (`panel.ts:517`), and redact `yours`/protected titles in `questionFor()` (`panel.ts:589-590`).
   - Add an explicit **Prominent Disclosure & First-Use Consent** gate in `sidepanel.html` / `popup.html` before enabling either Gemini AI gap-filling (`aiKey`) or the Chat Link MCP bridge (`startChatLink`), detailing exactly what leaves Chrome (form labels, non-protected question text, page text, `profileText`, Work/Education notes) and to which party (Google Gemini API or user's chosen local MCP AI client).
   - Remove arbitrary `openai` / custom `ai.endpoint` overrides (`engine.ts:366,402`) from the public CWS build (or clearly isolate/document them) to avoid undeclared third-party data transfer flags during CWS code review.
2. **Publish a Matching Public Privacy Policy & Dashboard Declarations:**
   - Host a clear Privacy Policy (e.g., in the public GitHub repo / docs site) matching exact storage (`chrome.storage.local` + optional vault encryption) and transmission behavior, declare data types in the CWS Privacy tab, and certify **Limited Use** compliance.
3. **Narrow Permissions (Section 5) & Prepare Per-Permission Reviewer Justifications (<= 1,000 chars each):**
   - `activeTab`: *When the user triggers Scan or Fill in the SmartFill popup or side panel, `activeTab` grants temporary access solely to the active tab to read form labels and insert user-provided answers. No background browsing history is read or collected.*
   - `optional_host_permissions` (`https://*/*`, `http://*/*`): *Requested only per origin when the user explicitly opts into multi-step auto-watch on a specific job portal so SmartFill can detect dynamic pages without repeated clicks.* (If `<all_urls>` is temporarily kept instead, explain that applicant tracking systems span arbitrary customer subdomains and confirm zero background telemetry/collection.)
   - `scripting`: *Programmatically injects the bundled local content script (and on-demand `MAIN`-world framework adapter) into user-authorized tabs/frames to sense and populate React/custom/math inputs; no remote code is loaded.*
   - `sidePanel`: *Renders the persistent SmartFill checklist and "My info" editor next to multi-page forms so the user reviews every filled value and submits manually.*
   - `storage`: *Stores user-entered profile info, saved answers, rules, site field-mapping memory, and optional user-supplied Gemini API key locally in `chrome.storage.local` (and active tab ID / unlocked session state in `chrome.storage.session`); never sold or sent to developer servers.*
   - `webNavigation` (only if retained after Section 5): *Calls `getAllFrames` during user-triggered scans to identify embedded form iframes on the current tab; never monitors or transmits browsing history.*
   - `http://127.0.0.1/*` (or `nativeMessaging` if migrated): *Permits opt-in communication with the user's locally installed `smartfill-link` MCP companion so their chosen local chat assistant can draft non-protected answers for user approval.*

### (c) Other Options, with Tradeoffs
| Option | How It Works | Tradeoffs vs. Recommended |
|---|---|---|
| **Submit With `<all_urls>` + Static Content Scripts** | Retain current `manifest.json` host permissions and argue universal ATS portal coverage in CWS reviewer notes. | **Pros:** Zero refactoring of `engine.ts` / `manifest.json`.<br>**Cons:** High probability of CWS rejection under minimum-permission enforcement, extended manual review turnaround, and alarming browser install warning. |
| **Ship Two Variants (Pure Offline Autofill vs. AI/MCP Companion)** | Keep CWS core strictly offline (zero external AI calls) or make Gemini/Chat-Link opt-in modules with explicit consent gates. | **Pros:** Pure-offline review is fastest and requires minimal privacy disclosures.<br>**Cons:** Splitting builds hurts UX; keeping AI + MCP strictly opt-in behind first-use consent preserves full functionality in one listing. |

### (d) Rough Effort
**S–M** — Removing `cfg.vars` leak / redacting protected titles, adding first-use consent UI + accurate disclosure text in `sidepanel.html`/`popup.html`, publishing the Privacy Policy, and writing CWS dashboard justifications (assuming Section 5 permission narrowing is implemented alongside).

### (e) Source Links
- Chrome Web Store Program Policies: https://developer.chrome.com/docs/webstore/program-policies
- Chrome Web Store Policies (AI Guardrails & Disclosures): https://developer.chrome.com/docs/webstore/program-policies/policies
- Chrome Web Store Limited Use Policy: https://developer.chrome.com/docs/webstore/program-policies/limited-use
- Chrome Web Store Dashboard Privacy Practices: https://developer.chrome.com/docs/webstore/cws-dashboard-privacy
- Chrome Web Store Policy Updates 2026: https://developer.chrome.com/blog/cws-policy-updates-2026
- Chrome Web Store Dashboard & Privacy Policy Updates (Dec 2026): https://developer.chrome.com/blog/cws-updates-dec-2026?hl=en
- Chrome Permission Warnings & Minimization: https://developer.chrome.com/docs/extensions/develop/concepts/permission-warnings
- Chrome `sidePanel` API Documentation: https://developer.chrome.com/docs/extensions/reference/api/sidePanel

---

## 7. Distribution & Supply Chain

### (a) The Threat (Plain Words)
1. **Private Key & Dev Artifact Exposure:** Although `.gitignore` now exists in the workspace root (`smartfill.pem`, `*.pem`, `smartfill.crx`, `node_modules/`), **no `.git` repository exists yet**, and `smartfill.pem` plus legacy v1.0.0 `smartfill.crx` still sit directly inside the workspace root alongside `package.json`. Meanwhile, `build.mjs` compiles `smartfill/src/*.ts` in-place directly into `smartfill/`, leaving `smartfill/src/*.ts`, `smartfill/HANDOFF.md`, and `smartfill/test.html` inside the extension directory. A manual recursive zip for CWS upload, an `npm publish`, or a `git init` misconfiguration risks leaking `smartfill.pem` or shipping test/dev files in production packages.
2. **Unpackaged `chat-link` Distribution:** `chat-link/README.md:12,16` currently instructs users to clone the repo and run `node "<path-to-repo>/chat-link/smartfill-link.mjs"`. Publishing `chat-link` to npm without **OIDC Trusted Publishing / Sigstore provenance**, an explicit **`"files"` allowlist**, **`npm ci` lockfile enforcement**, and **zero runtime dependencies** exposes maintainers to long-lived `NPM_TOKEN` theft and users to dependency hijacking or tampered tarballs.
3. **Extension Signing Key Loss / Rotation Impact:** `smartfill/manifest.json` lacks a `"key"` field (and `PIN_ID` in `smartfill-link.mjs:27-28` defaults to `''`), causing unpacked installs to generate random Extension IDs. Furthermore, on CWS, omitting **Verified CRX Uploads** allows anyone who compromises the CWS Developer Dashboard Google account to upload malicious updates without the signing key. Conversely, losing a local `.crx` signing `.pem` prevents updating sideloaded/enterprise `.crx` builds under the same Extension ID (breaking `PIN_ID`, Native Messaging `allowed_origins`, and storage isolation); on CWS, Google manages the production signing key (preserving `View public key`), while rotating a compromised **Verified Uploads** key requires CWS Developer Support intervention.

### (b) Recommended Approach
1. **Immediate Workspace, `.gitignore`, & Build Output Hygiene:**
   - **Move `smartfill.pem` and `smartfill.crx` out of the project directory** into an offline encrypted vault / password manager / CI secret (only keep `smartfill.pem` if it corresponds to the intended extension ID; never store it in any project folder). Expand `.gitignore` to also ignore `dist/`, `*.zip`, and `.env*`. If initializing git, run a pre-commit / history check confirming zero `.pem` files ever entered version control.
   - **Update `build.mjs`** to emit a clean release directory (`dist/smartfill/`) containing **only** production runtime assets (`manifest.json`, `background.js`, `bridge.js`, `content.js`, `panel.js`, `panel.css`, `popup.html`, `sidepanel.html`, icons)—excluding `smartfill/src/*.ts`, `HANDOFF.md`, `test.html`, `.pem`, and `.crx`—and generate the CWS submission `.zip` strictly from `dist/smartfill/`.
2. **Publish `chat-link` Safely on npm (`chat-link/package.json`):**
   - Keep **zero runtime dependencies** (`"dependencies": {}`—`smartfill-link.mjs` uses only `node:http`, `node:process`, and `node:crypto`).
   - Add an explicit `package.json` allowlist: `"files": ["smartfill-link.mjs", "README.md", "LICENSE"]` and `"bin": { "smartfill-link": "./smartfill-link.mjs" }`, verify contents with `npm pack --dry-run` before every publish, and update `chat-link/README.md` to reference `npx` / pinned version or package bin.
   - Maintain committed `package-lock.json` for build/test `devDependencies` (`esbuild`, `typescript`, `playwright`, `@types/*`) and run `npm ci` exclusively in CI so SHA-512 SRI integrity hashes are verified.
   - Configure **npm Trusted Publishing (OIDC)** on `npmjs.com` bound to a dedicated GitHub Actions release workflow (`permissions: { id-token: write }`, `npm >= 11.5.1`, zero long-lived `NPM_TOKEN` secrets), automatically generating **Sigstore provenance attestations** for public releases.
3. **CWS Extension ID Pinning & Verified CRX Uploads:**
   - Once registered on CWS, retrieve **Package > View public key** from the CWS Developer Dashboard. Use that **public** `"key"` in dev builds (or inject during `--dev` in `build.mjs`, stripping `"key"` if desired for CWS zip packaging) so local unpacked installs share the exact Extension ID pinned in `smartfill-link.mjs` (`PUBLISHED_EXTENSION_ID`).
   - Enable **Verified CRX Uploads** in the CWS Developer Dashboard using a 2048+ bit RSA upload key stored exclusively in encrypted offline backup + GitHub Actions release secrets, preventing stolen Dashboard credentials alone from shipping rogue updates.

### (c) Other Options, with Tradeoffs
| Option | How It Works | Tradeoffs vs. Recommended |
|---|---|---|
| **Granular `NPM_TOKEN` in GitHub Secrets** | Publish via CI using a short-lived or scoped npm automation token instead of OIDC Trusted Publishing. | **Pros:** Works on older npm CLI versions (`< 11.5.1`) or private registries.<br>**Cons:** Introduces a long-lived secret that must be rotated and can be leaked or abused. |
| **Distribute `chat-link` via GitHub Releases Only** | Ship a single `.mjs` + `.sha256` checksum on GitHub Releases instead of publishing to npm. | **Pros:** Removes npm account takeover surface entirely.<br>**Cons:** Breaks one-line `npx` setup UX (`claude mcp add ... npx ...`), increasing onboarding friction for Claude Desktop/Code users. |
| **Keep `"key"` Permanently in `smartfill/manifest.json`** | Commit the CWS public key directly in `manifest.json`. | **Pros:** Safe (it is a public key, never `.pem`) and guarantees stable dev Extension IDs without build flags.<br>**Cons:** CWS strips/manages its own store signing key; injecting `"key"` in `--dev` builds and omitting it in `dist/smartfill/` keeps CWS upload warnings minimal. |

### (d) Rough Effort
**S** — Moving `smartfill.pem`/`smartfill.crx` out of workspace, adding `dist/` & `*.zip` to `.gitignore`, updating `build.mjs` for clean `dist/smartfill/` output, creating `chat-link/package.json` (`files`, `bin`, zero deps) + OIDC GitHub release workflow, and enabling CWS Verified Uploads.

### (e) Source Links
- npm Trusted Publishers (OIDC): https://docs.npmjs.com/trusted-publishers/
- npm Generating Provenance Statements (Sigstore): https://docs.npmjs.com/generating-provenance-statements/
- npm `package-lock.json` & Integrity: https://docs.npmjs.com/cli/v8/configuring-npm/package-lock-json/
- Chrome Manifest `key` & Dashboard Public Key: https://developer.chrome.com/docs/extensions/reference/manifest/key
- Chrome Web Store Verified Uploads: https://developer.chrome.com/blog/verified-uploads-cws?hl=en

---

## Prioritized Public-Release To-Do List

### P0: Launch Blockers (Must Complete Before Public CWS + npm Release)

| ID | Action Item | Target File(s) & Symbol(s) | Effort | Area |
|---|---|---|---|---|
| P0-1 | Move `smartfill.pem` and `smartfill.crx` out of the project root into secure offline storage/CI secrets; add `dist/`, `*.zip`, `.env*` to `.gitignore`. | `.gitignore`, workspace root | S | Distribution |
| P0-2 | Update build script to output clean release artifacts to `dist/smartfill/` excluding `src/*.ts`, `HANDOFF.md`, `test.html`, `.pem`, `.crx`. | `build.mjs` | S | Distribution |
| P0-3 | Create `chat-link/package.json` with zero runtime dependencies, explicit `files` allowlist, `bin`, `npm ci` CI check, and GitHub Actions OIDC Trusted Publishing + Sigstore provenance; update `chat-link/README.md`. | `chat-link/package.json`, `chat-link/README.md` | S | Distribution |
| P0-4 | Reject missing `Origin` (`!origin -> 403`), replace static `X-SmartFill-Link: 1` with per-session CSPRNG token / interactive pairing code + server HMAC/challenge auth, validate MCP `tools/call` arguments against `TOOLS[].inputSchema`, and pin `PUBLISHED_EXTENSION_ID`. | `chat-link/smartfill-link.mjs` (`originAllowed`, `server`, `handle`), `smartfill/src/chatlink.ts` (`startChatLink`) | M | Localhost Link |
| P0-5 | Break the Lethal Trifecta: require explicit HITL approval in the panel before `fillAll()`, `linkFill()`, or `paste` writes to the page DOM or `cfg.answers`; remove loose title fallback in `linkFill()`; enforce strict `options[]` allowlists + type/length caps in `resolveWithAi()` and `linkFill()`. | `smartfill/src/panel.ts` (`fillAll`, `linkFill`, `saveAnswers`, `paste`), `smartfill/src/engine.ts` (`resolveWithAi`, `AI_MATCH_SCHEMA`) | M | Prompt Injection |
| P0-6 | Isolate untrusted DOM data from instructions (`system_instruction` + XML nonce tags in Gemini; keep MCP instructions out of `linkRead()` JSON); stop passing `cfg.vars` to `resolveWithAi()`; evaluate `PROTECTED_RE` against `field.prompt` and expand sensitive patterns; redact `yours` field titles in `questionFor()`. | `smartfill/src/engine.ts` (`resolveWithAi`), `smartfill/src/panel.ts` (`aiFillGaps`, `questionFor`, `linkRead`), `smartfill/src/sense.ts`, `smartfill/src/shared.ts` (`PROTECTED_RE`) | M | Prompt Injection & CWS |
| P0-7 | Pin `resolveWithAi()` strictly to HTTPS `GEMINI_FREE_ENDPOINT` in production builds and prevent `saveAdvancedJson()` from merging arbitrary `ai.endpoint`/`provider` overrides. | `smartfill/src/engine.ts` (`resolveWithAi`), `smartfill/src/panel.ts` (`saveAdvancedJson`) | S | Gemini API Keys |
| P0-8 | Fix UI disclosure parity (exclude/opt-in `salary`, stop `vars` egress, document MCP sharing), add prominent first-use consent UI, publish public Privacy Policy URL, and finalize CWS Dashboard Limited Use + permission justifications. | `smartfill/sidepanel.html`, `smartfill/popup.html`, `smartfill/src/panel.ts` (`aiNotes`), CWS Dashboard | S–M | CWS Compliance |
| P0-9 | Enforce `sender.id === chrome.runtime.id` (plus `!sender.tab` / `sender.origin` checks) on all `runtime.onMessage` handlers; add explicit strict MV3 `content_security_policy`; replace `innerHTML` with DOM APIs in `panel.ts`. | `smartfill/src/background.ts`, `smartfill/src/content.ts`, `smartfill/src/panel.ts`, `smartfill/manifest.json` | M | Extension Hardening |

### P1: High-Priority Hardening (Complete Prior to Broad Promotion / v3.2)

| ID | Action Item | Target File(s) & Symbol(s) | Effort | Area |
|---|---|---|---|---|
| P1-1 | Encrypt `cfg`, `aiKey`, and `memory` at rest using WebCrypto (`PBKDF2-HMAC-SHA-256` >= 600k iterations + wrapped DEK + `AES-256-GCM` with 12-byte IV & AAD), cache unlocked DEK only in `chrome.storage.session` (`TRUSTED_CONTEXTS`), add Lock/idle auto-lock/wipe UX, and handle locked state in `chatlink.ts`. | `smartfill/src/panel.ts` (`persist`, `init`), `smartfill/src/engine.ts` (`learnField`), `smartfill/src/chatlink.ts`, `smartfill/sidepanel.html`, `smartfill/popup.html` | M | Data at Rest |
| P1-2 | Drop static `<all_urls>` `host_permissions` and `content_scripts`; migrate to `activeTab` + `optional_host_permissions` + per-origin `registerContentScripts` opt-in for auto-watch (and evaluate removing `webNavigation`). | `smartfill/manifest.json`, `smartfill/src/engine.ts` (`getFrameIds`, `ensureInjected`), `smartfill/src/panel.ts` | M–L | Extension Hardening & CWS |
| P1-3 | Eliminate persistent `CustomEvent` + `data-sf-bridge-res` DOM bridge via on-demand `chrome.scripting.executeScript({ world: 'MAIN', func, args })` (or harden `bridge.ts` with randomized closure channels, `Object.create(null)`, DOM-clobbering checks, and removal of `__mockMQ` in prod); scope `waitForOptions()` to `aria-controls`/`aria-owns`. | `smartfill/src/bridge.ts`, `smartfill/src/drivers.ts` (`callBridge`, `readMath`, `waitForOptions`), `smartfill/src/engine.ts` | M | Extension Hardening |
| P1-4 | Filter visually concealed DOM nodes (`opacity: 0`, tiny fonts, clipped/off-screen rects) and invisible Unicode characters in `smartfill-page-text`; require user review/confirmation before `linkContext()` writes `cfg.chatContext`. | `smartfill/src/content.ts`, `smartfill/src/panel.ts` (`linkContext`) | M | Prompt Injection |
| P1-5 | Enable **Verified CRX Uploads** on CWS and inject CWS public `"key"` into `--dev` builds so unpacked dev IDs match `PUBLISHED_EXTENSION_ID`. | CWS Dashboard, `build.mjs`, `smartfill/manifest.json` | S | Distribution |

### P2: Medium-Term Architectural Upgrades

| ID | Action Item | Target File(s) & Symbol(s) | Effort | Area |
|---|---|---|---|---|
| P2-1 | Replace localhost HTTP port `47321` with **Chrome Native Messaging** (`nativeMessaging` + `chrome.runtime.connectNative` + ACL-protected local socket/pipe broker + cross-platform host installer). | `smartfill/manifest.json`, `smartfill/src/chatlink.ts`, `chat-link/` | L | Localhost Link |
| P2-2 | Upgrade KDF to Argon2id WASM (requiring `'wasm-unsafe-eval'` CSP) and add optional printable offline Recovery Key wrapping the vault DEK. | `smartfill/manifest.json`, `smartfill/src/panel.ts`, `package.json` | L | Data at Rest |
| P2-3 | Implement Dual-LLM / quarantined reader (CaMeL pattern) separating untrusted job-page parsing from privileged planning context. | `smartfill/src/engine.ts`, `chat-link/smartfill-link.mjs` | L | Prompt Injection |
