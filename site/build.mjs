/**
 * Builds the demo site's generated files from the project's own sources:
 *
 *   node site/build.mjs
 *
 *   site/img/            icons, store screenshots and the link-preview image (share.png) (run `npm run assets` first after UI changes)
 *   site/try.html        the practice application (tests/fixtures/job-application.html with a banner)
 *   site/privacy.html    PRIVACY.md as a page
 *
 * NOT since version 4: privacy.html and the screenshots of index.html are made in the private repository of version 4 and
 * copied here. This script would put those of 3.4 back.
 *
 * site/index.html and site/agent.html (the chat link guide) are written by hand.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SITE = resolve(ROOT, 'site');
mkdirSync(resolve(SITE, 'img'), { recursive: true });

for (const f of ['icon32.png', 'icon128.png']) copyFileSync(resolve(ROOT, 'smartfill/icons', f), resolve(SITE, 'img', f));
for (const f of ['screenshot-1-ready.png', 'screenshot-2-check-ai.png', 'screenshot-3-filled.png', 'screenshot-4-yours.png', 'screenshot-5-my-info.png']) {
  copyFileSync(resolve(ROOT, 'store', f), resolve(SITE, 'img', f));
}
copyFileSync(resolve(ROOT, 'store/share-1200x630.png'), resolve(SITE, 'img/share.png'));

/* The fields script from the artifact host: puts typed values back if a new version reloads the page. */
const HOT = `<script type="module">const h=self.claude?.hot,$=i=>document.getElementById(i),v=e=>/checkbox|radio/.test(e.type)?e.checked:e.value,was={},t={},L=new Promise(r=>addEventListener('DOMContentLoaded',r)).then(()=>document.querySelectorAll('input,textarea,select').forEach(e=>{if(/^[cr]|-o/.test(e.type)||!/[^a-z](file|select-m.*|pass(wd|words?|code|phrase|port)?|pwd|[a-z]*(secret|token)|(api|private)[\\W_]*keys?|cc(n.*)?|(credit|debit)?card(n.*)?|cv[vc]|security[\\W_]*(code|num.*)|ssn|iban|pin(code)?|t?otp|(account|routing)[\\W_]*n(um(ber)?|o)|one-time)[^a-z]/i.test(['',e.type,e.id,e.name,e.autocomplete,e.ariaLabel,e.placeholder,e.labels?.[0]?.textContent,''].join().replace(/[A-Z]+/g,c=>' '+c)))was[e.id]=v(e)}));let n=0;for(const x of['keydown','pointerdown'])addEventListener(x,e=>e.isTrusted&&(n=0),true);addEventListener('input',e=>{t[e.target.id]=1;h?.snapshot(()=>({_:Object.keys(t).filter(i=>i in was&&$(i)).map(i=>[i,was[i],v($(i))]),n:n+1}))},true);h?.ready(async d=>{await L;if((n=d.n|0)<9)d._?.forEach(([i,a,b])=>{const e=$(i),c=e&&v(e);if(e&&was[i]===a&&c!==b)if(b===!!b)e.click();else if(e.value=b,e.value!==b)e.value=c;else for(const x of['input','change'])e.dispatchEvent(new Event(x,{bubbles:true}))})})</script>`;

const BAR_CSS = `<style>
.sf-demo{position:sticky;top:0;z-index:50;display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:8px 16px;background:#c0c0c0;color:#000;font:14px/1.4 Tahoma,Verdana,"Segoe UI",sans-serif;box-shadow:inset 0 1px #fff,0 1px #808080,0 2px #0a0a0a}
.sf-demo p{margin:0;flex:1;min-width:240px}
.sf-demo a{display:inline-flex;align-items:center;min-height:40px;padding:6px 14px;color:#000;text-decoration:none;font-weight:700;box-shadow:inset -1px -1px #0a0a0a,inset 1px 1px #fff,inset -2px -2px #808080,inset 2px 2px #dfdfdf}
.sf-sent{margin:16px 0 0;padding:12px 14px;border-radius:8px;background:#fff7d6;border:1px solid #e8b400}
</style>`;

/* ---------- try.html ---------- */
let app = readFileSync(resolve(ROOT, 'tests/fixtures/job-application.html'), 'utf8');
const swap = (a, b) => {
  if (!app.includes(a)) throw new Error(`practice page: missing ${a.slice(0, 60)}`);
  app = app.replace(a, b);
};
swap(
  /<title>[^<]*<\/title>/.exec(app)[0],
  `<title>Practice application</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="claude:search" content="A practice job application for trying the SmartFill Chrome extension: a made-up company, Acme Robotics, with three steps of deliberately tricky fields such as type-ahead dropdowns, split dates, sliders, toggles, tag inputs and a self-identification page. Nothing typed is sent anywhere. Looks like a modern careers site form.">
<link rel="icon" href="img/icon32.png">`
);
swap('</style>', `</style>\n${BAR_CSS}`);
swap(
  '<body>',
  `<body>
<div class="sf-demo"><p><b>Practice application.</b> Acme Robotics is made up and nothing you type leaves this page. With SmartFill installed, open its side panel and press Fill (the first time, Add my info).</p><a href="index.html">Back to SmartFill</a></div>`
);
swap(
  'onsubmit="event.preventDefault(); window.__submitted = (window.__submitted||0)+1;"',
  ''
);
swap(
  '</body>',
  `<script>
document.getElementById('app').addEventListener('submit', (e) => {
  e.preventDefault();
  let note = document.querySelector('.sf-sent');
  if (!note) {
    note = document.createElement('p');
    note.className = 'sf-sent';
    note.setAttribute('role', 'status');
    document.getElementById('submit').closest('.nav').after(note);
  }
  note.textContent = 'Practice only: nothing was sent. On a real application, this click is yours. SmartFill never makes it.';
});
</script>
${HOT}
</body>`
);
writeFileSync(resolve(SITE, 'try.html'), app);

/* ---------- privacy.html ---------- */
const md = readFileSync(resolve(ROOT, 'PRIVACY.md'), 'utf8')
  .replace(/<!--[\s\S]*?-->\s*/g, '')
  .replace('[your contact email]', "the contact email on SmartFill's Chrome Web Store page");
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
const out = [];
let list = null;
let para = [];
const flushPara = () => {
  if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`);
  para = [];
};
const flushList = () => {
  if (list) out.push(`<ul>${list.map((li) => `<li>${inline(li)}</li>`).join('')}</ul>`);
  list = null;
};
for (const line of md.split(/\r?\n/)) {
  const h = /^(#{1,3}) (.*)$/.exec(line);
  if (h) {
    flushPara();
    flushList();
    out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
  } else if (line.startsWith('- ')) {
    flushPara();
    (list ??= []).push(line.slice(2));
  } else if (list && /^\s{2,}\S/.test(line)) {
    list[list.length - 1] += ' ' + line.trim();
  } else if (!line.trim()) {
    flushPara();
    flushList();
  } else {
    flushList();
    para.push(line.trim());
  }
}
flushPara();
flushList();
writeFileSync(
  resolve(SITE, 'privacy.html'),
  `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SmartFill privacy policy</title>
<meta name="claude:search" content="The privacy policy of the SmartFill Chrome extension: what it stores on the computer, what it sends to an AI only when the user asks, what it never sends, and why it needs each permission. A plain, readable policy page.">
<link rel="icon" href="img/icon32.png">
<style>
:root{color-scheme:light}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:#008080;color:#000;font:17px/1.6 Tahoma,Verdana,"Segoe UI",sans-serif}
.win{max-width:860px;margin:32px auto;background:#c0c0c0;padding:3px;box-shadow:inset -1px -1px #0a0a0a,inset 1px 1px #fff,inset -2px -2px #808080,inset 2px 2px #dfdfdf}
.tb{display:flex;align-items:center;gap:8px;padding:4px 8px;background:linear-gradient(90deg,#000080,#1084d0);color:#fff;font-weight:700}
.tb img{width:16px;height:16px;image-rendering:pixelated}
.tb a{margin-left:auto;color:#fff;font-weight:400;font-size:14px;padding:6px 0}
article{background:#fff;margin:4px;padding:24px clamp(16px,4vw,40px);box-shadow:inset -1px -1px #fff,inset 1px 1px #808080,inset -2px -2px #dfdfdf,inset 2px 2px #0a0a0a}
h1{font-size:clamp(30px,4vw,40px);line-height:1.1;margin:0 0 8px}
h2{font-size:24px;margin:32px 0 8px}
h3{font-size:19px;margin:24px 0 6px}
ul{padding-left:22px}li{margin:4px 0}
code{font-size:15px;background:#eee;padding:0 4px}
@media(max-width:900px){.win{margin:0}}
</style>
</head>
<body>
<div class="win">
  <div class="tb"><img src="img/icon32.png" alt="">Privacy policy<a href="index.html">Back to SmartFill</a></div>
  <article>
${out.join('\n')}
  </article>
</div>
</body>
</html>
`
);
console.log('site: img/, try.html, privacy.html');
