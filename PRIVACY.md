<!-- Keep this in step with the code: it matches the version after 3.4.1. Fill in the contact line, publish it at a
     stable public URL, and put that URL in the Chrome Web Store dashboard (Privacy practices tab). -->
# SmartFill privacy policy

Last updated: 24 December 2026

SmartFill is a Chrome extension that helps you fill in job applications. It never submits a form for you.
The SmartFill developers do not run a server and receive none of your data: no account, no analytics, no tracking,
no advertising, and no sale or transfer of data. SmartFill loads no remote code.

## What SmartFill keeps on your computer

Stored in Chrome's extension storage (`chrome.storage.local`) on this device only:

- **My info**: the details you type once (name, contact details, work, education, common answers).
- **Saved answers**: answers you typed or approved for specific questions, so they fill themselves next time.
- **Notes for AI** and **notes from your chat AI** that you approved.
- **Rules** you wrote in Advanced, and **site memory** (values remembered per website, stored with that website's
  address).
- **Your Gemini API key**, if you add one.
- **Your resume file**, if you choose one in My info. SmartFill puts it in the resume field of a form you fill, which
  gives it to that website as if you had uploaded it. It is never given to a chat AI or to Google.

This storage is not encrypted by SmartFill (encryption with a passphrase is planned). Anyone who can use your
Windows, macOS or Linux account can read it. Remove it at any time: clear My info, remove the resume there, use "Forget" on saved answers,
"Forget site memory" in Advanced, or remove the extension.

The link to a chat AI uses a session token kept in `chrome.storage.session`, which Chrome deletes when the
browser closes.

## What leaves your computer, and when

Only in these three cases, each one started by you:

### 1. Google Gemini (optional)

Only if you add your own Gemini API key **and** allow AI drafts (SmartFill asks the first time). When you press
the button to draft answers, SmartFill sends Google:

- the text and choices of the questions on the current page that your info does not cover;
- your notes for AI, your work and education info (desired salary only if you allow it), and the notes from your
  chat AI that you approved;
- your API key, to authenticate the request.

It never sends your contact details, your saved answers, answers already on the page, the page's other text,
or secret fields (passwords, card, bank and government ID numbers, one-time codes and CAPTCHAs). Google processes the request under its own terms and privacy policy for the
Gemini API. Suggested answers are shown to you first; nothing is filled until you approve it.

### 2. A chat AI through the SmartFill link (optional)

Only if you install the separate SmartFill link program in a chat AI (for example Claude) **and** link it by typing
the one-time code it shows you. While linked, and when the chat AI asks, SmartFill gives it:

- the questions on the current page (text, type, choices, and whether each still needs an answer);
- the page's visible text, usually the job posting, with your email address, phone number and the contact details
  from My info blanked out;
- the number of secret fields (passwords, card, bank and ID numbers, codes), but not what they say.

It never gives the chat AI your saved info, the values already in the form, or anything about secret fields.
Answers the chat AI suggests are shown to you first; nothing is filled until you approve it.

You can turn that step off with "Let my chat AI fill without asking me each time" in My info (off unless you tick it).
Then the chat AI's answers, your saved info and your resume go into the form when the chat AI fills it, and the chat AI
is told what was filled, still without your contact details or the values in the form. Consent, signature and
self-identification answers still wait for you, and SmartFill still never submits. The link runs only
on your own computer (`127.0.0.1`); what the chat AI does with the information is covered by that AI provider's
terms and privacy policy.

### 3. Copy for a chat AI (optional)

"Ask a chat AI" copies the open questions, your work and education info and the page's visible text (contact
details blanked out) to your clipboard. Nothing is sent anywhere until you paste it yourself.

## Permissions SmartFill asks for

- **Read and change data on websites**: to find the questions on whichever site your application is on, notice
  when a multi-step form moves on so the panel stays current, fill the answers you ask for or approve, and check
  each one stuck. This all happens inside your browser.
- **Storage**: to keep your info on this device.
- **Scripting and web navigation**: to reach forms inside frames, and pages that were already open when you
  installed SmartFill.
- **Side panel**: to show SmartFill next to the application.

SmartFill's use of the data it handles complies with the Chrome Web Store User Data Policy, including the Limited
Use requirements.

## Changes to this policy

If a new version of SmartFill handles data differently, this page is updated before that version is released, and
the date at the top changes.

## Contact

Questions or requests: [your contact email]
