import { applyDriver } from './drivers.ts';
import { COOKIE_RE, inspectDom, readSlowLists, sensePage, type SenseResult } from './sense.ts';
import { cleanText, ctaRole, looksLikeEarlierStep, looksLikeFinalHeading, looksLikeLastStep, nap, remapFieldIds } from './shared.ts';

const SKIP_TEXT_IN = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'SELECT', 'OPTION', 'SVG', 'IFRAME']);

/**
 * Text a person can see on the page. Drops text hidden with opacity, visibility, display,
 * tiny fonts, clipping, or off-screen positioning: places pages hide instructions for AIs.
 */
function visiblePageText(max: number): string {
  const root = document.body;
  if (!root) return '';
  const concealed = new Map<Element, boolean>();
  const isConcealed = (el: Element): boolean => {
    const hit = concealed.get(el);
    if (hit !== undefined) return hit;
    let v = SKIP_TEXT_IN.has(el.tagName.toUpperCase()) || (el.matches('[role="dialog"]') && COOKIE_RE.test(`${el.id} ${el.className} ${(el.textContent ?? '').slice(0, 300)}`));
    if (!v && el instanceof HTMLElement) {
      const cv = (el as unknown as { checkVisibility?: (o: object) => boolean }).checkVisibility;
      if (cv && !cv.call(el, { checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true })) v = true;
      if (!v) {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        v =
          parseFloat(cs.fontSize) < 7 ||
          parseFloat(cs.opacity) < 0.05 ||
          // Transparent text is hidden, unless it is a gradient heading painted through background-clip: text.
          (/^rgba\(\d+, \d+, \d+, 0\)$|^transparent$/.test(cs.color) && !/text/.test(cs.backgroundClip || cs.getPropertyValue('-webkit-background-clip'))) ||
          /inset\(\s*(4\d|[5-9]\d|100)(\.\d+)?%|circle\(\s*0(px|%)?\s*[)a]|polygon\(\s*(0(px|%)?\s+0(px|%)?\s*,?\s*)+\)/.test(cs.clipPath) ||
          r.left + window.scrollX > Math.max(document.documentElement.scrollWidth, window.innerWidth) + 200 ||
          /rect\(\s*0(px)?[ ,]+0(px)?[ ,]+0(px)?[ ,]+0(px)?\s*\)/.test(cs.clip) ||
          (cs.overflow === 'hidden' && (r.width < 2 || r.height < 2)) ||
          r.right + window.scrollX < 0 ||
          r.bottom + window.scrollY < 0;
      }
    }
    if (!v && el.parentElement && el.parentElement !== root) v = isConcealed(el.parentElement);
    concealed.set(el, v);
    return v;
  };
  const parts: string[] = [];
  let len = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n && len < max; n = walker.nextNode()) {
    const t = cleanText(n.nodeValue).replace(/\s+/g, ' ').trim();
    if (!t || !n.parentElement || isConcealed(n.parentElement)) continue;
    parts.push(t);
    len += t.length + 1;
  }
  return parts.join('\n').slice(0, max);
}
import type { ApplyRequest, FillOutcome, ResumeFile, ScanSnapshot } from './types.ts';

(() => {
  const g = window as unknown as { __smartfillV2?: boolean };
  if (g.__smartfillV2) return;
  g.__smartfillV2 = true;

  const pageId = crypto.randomUUID();

  const savedOutlines = new WeakMap<Element, string>();
  const highlighted = new Set<Element>();
  // Outline values SmartFill itself wrote. MutationObserver callbacks run after the
  // synchronous write finishes, so a depth counter alone cannot hide these from the observer.
  const ownOutline = new WeakMap<Element, string>();
  let lastSense: SenseResult | null = null;
  let lastFingerprint = '';
  let mutTimer: number | null = null;
  let internalWriteDepth = 0;

  // Hard rule: nothing SmartFill does ever submits a form. Clicking a choice that happens to be a
  // submit button (a <button> in a form defaults to type=submit) fires "submit": cancel it while
  // SmartFill is writing and for a moment after, since page handlers may submit asynchronously.
  // Attached again before every fill: document.open() (which some pages use) drops window listeners,
  // and adding the same function twice is a no-op.
  let guardUntil = 0;
  const blockSubmit = (e: Event): void => {
    if (internalWriteDepth > 0 || performance.now() < guardUntil) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };
  window.addEventListener('submit', blockSubmit, true);

  function setOutline(el: Element, outline: string): void {
    if (!(el instanceof HTMLElement)) return;
    if (!savedOutlines.has(el)) savedOutlines.set(el, el.style.outline || '');
    internalWriteDepth++;
    try {
      el.style.outline = outline;
      ownOutline.set(el, el.style.outline);
      highlighted.add(el);
    } finally {
      internalWriteDepth--;
    }
  }

  function clearOutlines(): void {
    internalWriteDepth++;
    try {
      for (const el of highlighted) {
        if (el instanceof HTMLElement) {
          el.style.outline = savedOutlines.get(el) ?? '';
          ownOutline.set(el, el.style.outline);
        }
        savedOutlines.delete(el);
      }
      highlighted.clear();
    } finally {
      internalWriteDepth--;
    }
  }

  function fingerprint(snap: ScanSnapshot): string {
    return `${snap.hasModal ? 'M' : 'P'}:${snap.fields
      .map((f) => `${f.signature}=${f.value ? 1 : 0}`)
      .join(',')}|${snap.ctas.map((c) => `${c.text}:${c.disabled ? 0 : 1}`).join(',')}`;
  }

  /** What the panel gets for this frame: the sensed page plus whether Next would press a button now. */
  function snapshotOf(sensed: SenseResult): ScanSnapshot {
    const choice = chooseNext(sensed);
    const next = choice.ok ? { ok: true, text: choice.text } : { ok: false, reason: choice.reason };
    return { ...sensed.snapshot, pageId, next };
  }

  function doScan(): ScanSnapshot {
    lastSense = sensePage();
    lastFingerprint = fingerprint(lastSense.snapshot);
    for (const f of lastSense.fields) {
      if (f.ir.protected) setOutline(f.anchor, '2px solid #f5c400');
    }
    return snapshotOf(lastSense);
  }

  let slowLists: Promise<boolean> | null = null;
  async function scanWithLists(): Promise<ScanSnapshot> {
    const first = doScan();
    internalWriteDepth++;
    try {
      slowLists ??= readSlowLists(lastSense!.fields).finally(() => (slowLists = null));
      return (await slowLists) ? doScan() : first;
    } catch {
      return first;
    } finally {
      internalWriteDepth--;
    }
  }

  async function doApply(req: ApplyRequest): Promise<{
    outcomes: FillOutcome[];
    snapshot: ScanSnapshot;
    stale?: boolean;
    /** Where each field id went in the snapshot: filling can add or remove questions and renumber the rest. */
    renumbered?: Record<string, string>;
  }> {
    if (mutTimer) {
      clearTimeout(mutTimer);
      mutTimer = null;
    }
    window.addEventListener('submit', blockSubmit, true);
    internalWriteDepth++;
    try {
      let sensed = lastSense ?? sensePage();
      if (req.expectSignatures) {
        // Plan came from the panel's cached scan: make sure the page still looks the same.
        sensed = sensePage();
        lastSense = sensed;
        const sigs = sensed.fields.map((f) => f.ir.signature);
        const same =
          sigs.length === req.expectSignatures.length &&
          sigs.every((s, i) => s === req.expectSignatures![i]);
        if (!same) return { outcomes: [], snapshot: { ...sensed.snapshot, pageId }, stale: true };
      }
      // If the page re-rendered since the scan, re-sense each detached field; fall back to unique (kind, humanLabel) when IDs regenerated.
      const humanOf = (label: string) => label.split(' | ')[0]!.trim().toLowerCase();
      const liveTarget = (f: SenseResult['fields'][number]) => {
        if (f.el.isConnected && f.anchor.isConnected) return f;
        const fresh = sensePage().fields;
        const exact = fresh.filter((x) => x.ir.signature === f.ir.signature && !usedEls.has(x.el));
        if (exact.length === 1) return exact[0]!;
        const want = humanOf(f.ir.label);
        if (want) {
          const same = fresh.filter((x) => x.ir.kind === f.ir.kind && humanOf(x.ir.label) === want && !usedEls.has(x.el));
          if (same.length === 1) return same[0]!;
        }
        return f;
      };
      const planMap = new Map(req.items.map((i) => [i.fieldId, i]));
      /** The element each field was written through (a re-rendered field has a new one). */
      const wroteTo = new Map<string, Element>();
      const usedEls = new Set<Element>();

      const outcomes: FillOutcome[] = [];
      for (const f of sensed.fields) {
        if (f.ir.protected) {
          setOutline(f.anchor, '2px solid #f5c400');
          outcomes.push({
            id: f.ir.id,
            label: f.ir.label,
            kind: f.ir.kind,
            value: '',
            status: 'protected',
          });
          continue;
        }

        const item = planMap.get(f.ir.id);
        if (!item) {
          if (f.ir.required) setOutline(f.anchor, '2px solid #f5c400');
          outcomes.push({
            id: f.ir.id,
            label: f.ir.label,
            kind: f.ir.kind,
            value: '',
            status: 'unmatched',
          });
          continue;
        }

        const hasVal = Boolean(f.ir.value) && f.ir.kind !== 'choice';
        if (hasVal && !req.overwrite && !item.overwrite) {
          outcomes.push({
            id: f.ir.id,
            label: f.ir.label,
            kind: f.ir.kind,
            value: f.ir.value,
            status: 'skipped',
            reason: 'Already filled',
          });
          continue;
        }

        if (req.dryRun) {
          setOutline(f.anchor, '2px dashed #3b82f6');
          outcomes.push({
            id: f.ir.id,
            label: f.ir.label,
            kind: f.ir.kind,
            value: item.value,
            status: 'preview',
            source: item.source,
          });
          continue;
        }

        const target = liveTarget(f);
        if (!target.el.isConnected) {
          outcomes.push({
            id: f.ir.id,
            label: f.ir.label,
            kind: f.ir.kind,
            value: '',
            status: 'failed',
            source: item.source,
            reason: 'Field disappeared before filling',
          });
          continue;
        }
        wroteTo.set(f.ir.id, target.el);
        usedEls.add(target.el);
        target.phoneCountryName = item.country;
        const res = await applyDriver(target, item.value, item.type);
        if (res.ok) {
          setOutline(target.anchor, '2px solid #2e9e5b');
          outcomes.push({
            id: f.ir.id,
            label: f.ir.label,
            kind: f.ir.kind,
            value: res.actual,
            status: 'verified',
            driver: res.driver,
            source: item.source,
          });
        } else {
          setOutline(target.anchor, '2px solid #dc2626');
          outcomes.push({
            id: f.ir.id,
            label: f.ir.label,
            kind: f.ir.kind,
            value: res.actual,
            status: 'failed',
            driver: res.driver,
            source: item.source,
            reason: res.reason,
          });
        }
      }

      const fresh = sensePage();
      lastSense = fresh;
      const snap = snapshotOf(fresh);
      lastFingerprint = fingerprint(snap);
      // Same element, same question: follow each field to its id in the new snapshot. Fields whose element
      // was replaced fall back to matching by signature, which drops anything it cannot tell apart.
      const byEl = new Map<Element, string>();
      for (const x of fresh.fields) {
        byEl.set(x.el, x.ir.id);
        if (!byEl.has(x.anchor)) byEl.set(x.anchor, x.ir.id);
      }
      const renumbered: Record<string, string> = {};
      const claimed = new Set<string>();
      const left: { id: string; signature: string }[] = [];
      for (const f of sensed.fields) {
        const w = wroteTo.get(f.ir.id);
        const to = byEl.get(f.el) ?? byEl.get(f.anchor) ?? (w ? byEl.get(w) : undefined);
        if (to !== undefined && !claimed.has(to)) {
          renumbered[f.ir.id] = to;
          claimed.add(to);
        } else left.push(f.ir);
      }
      const bySig = remapFieldIds(left, fresh.fields.map((x) => x.ir).filter((x) => !claimed.has(x.id)));
      for (const [from, to] of bySig) renumbered[from] = to;
      return { outcomes, snapshot: snap, renumbered };
    } finally {
      internalWriteDepth--;
      guardUntil = performance.now() + 2000;
    }
  }

  /**
   * Put the user's resume into an upload field, as if they had picked it. Attached when the field keeps the file,
   * or when the page shows its name (many sites upload at once and empty the field again).
   */
  async function attachFile(fieldId: string, signature: string, file: ResumeFile): Promise<{ ok: boolean; reason?: string }> {
    const hit = (lastSense ?? sensePage()).fields.find((f) => f.ir.id === fieldId && f.ir.signature === signature);
    const el = hit?.el;
    if (!hit || !(el instanceof HTMLInputElement) || el.type !== 'file' || !el.isConnected) return { ok: false, reason: 'the upload field changed' };
    if (el.disabled) return { ok: false, reason: 'the upload field is turned off' };
    const ext = (/\.[a-z0-9]+$/i.exec(file.name)?.[0] ?? '').toLowerCase();
    const takes = el.accept.split(',').map((a) => a.trim().toLowerCase()).filter(Boolean);
    const fits = (a: string) => (a.startsWith('.') ? a === ext : a.endsWith('/*') ? file.type.startsWith(a.slice(0, -1)) : a === file.type);
    if (takes.length && !takes.includes('*/*') && !takes.some(fits)) return { ok: false, reason: `this site takes only ${takes.slice(0, 6).join(', ')}` };
    const bytes = Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], file.name, { type: file.type }));
    const shown = () => (document.body?.innerText ?? '').includes(file.name);
    const before = shown();
    // "Analyzing resume...": what the site types into the form comes after this goes away.
    const reading = () => (document.body?.innerText ?? '').split('\n').filter((l) => /^\s*(analy[sz]ing|parsing|reading|uploading|processing|scanning)\b[^.…]{0,40}(\.{1,3}|…)?\s*$/i.test(l)).length;
    const readingBefore = reading();
    window.addEventListener('submit', blockSubmit, true);
    internalWriteDepth++;
    try {
      el.files = dt.files;
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      const started = performance.now();
      for (;;) {
        await nap(150);
        const waited = performance.now() - started;
        if (waited < 12000 && reading() > readingBefore) continue;
        const kept = el.isConnected && Boolean(el.files?.length);
        if ((!before && shown()) || (kept && waited > 1000)) {
          setOutline(hit.anchor, '2px solid #2e9e5b');
          return { ok: true };
        }
        if (waited > 6000) return { ok: false, reason: 'the site did not show the file' };
      }
    } finally {
      internalWriteDepth--;
      guardUntil = performance.now() + 2000;
    }
  }

  function styleMinusOutline(css: string | null | undefined): string {
    return (css ?? '')
      .split(';')
      .map((d) => d.trim())
      .filter((d) => d && !/^outline(-[a-z]+)?\s*:/i.test(d))
      .join(';');
  }

  // Watch dynamic SPAs (Part A -> Part B reveals, modals, async inputs)
  const observer = new MutationObserver((muts) => {
    if (internalWriteDepth > 0) return;
    const relevant = muts.some((m) => {
      if (m.type === 'childList') return true;
      if (m.attributeName?.startsWith('data-sf-')) return false;
      // Ignore style changes that are only our own outline writes.
      if (m.attributeName === 'style' && m.target instanceof HTMLElement) {
        const mine = ownOutline.get(m.target);
        if (mine !== undefined && m.target.style.outline === mine && styleMinusOutline(m.oldValue) === styleMinusOutline(m.target.getAttribute('style'))) {
          return false;
        }
      }
      return true;
    });
    if (!relevant) return;
    if (mutTimer) clearTimeout(mutTimer);
    mutTimer = window.setTimeout(() => {
      if (internalWriteDepth > 0) return;
      const snap = sensePage().snapshot;
      const fp = fingerprint(snap);
      if (fp !== lastFingerprint) {
        lastFingerprint = fp;
        chrome.runtime
          .sendMessage({ type: 'sf-dom-changed', url: location.href })
          .catch(() => {});
      }
    }, 250);
  });

  if (document.documentElement) {
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ['class', 'style', 'disabled', 'hidden', 'open', 'aria-modal', 'aria-hidden'],
    });
  }

  /**
   * Where a visual stepper ("1. My Info  2. Experience  3. Review") marks the current step with aria-current:
   * 'last' when the current item is the stepper's last one, 'earlier' when more come after it.
   */
  function stepperPosition(): 'last' | 'earlier' | null {
    let result: 'last' | 'earlier' | null = null;
    for (const cur of document.querySelectorAll('[aria-current="step"], [aria-current="true"]')) {
      const item = cur.closest('li') ?? cur;
      const parent = item.parentElement;
      if (!parent) continue;
      const items = [...parent.children].filter((c) => c.tagName === item.tagName);
      if (items.length < 2) continue;
      if (items[items.length - 1] === item) return 'last';
      result = 'earlier';
    }
    return result;
  }

  /** Would clicking this element submit a <form>? (A <button> inside a form submits unless type="button".) */
  function submitsForm(el: Element): boolean {
    if (el instanceof HTMLButtonElement) return el.type === 'submit' && el.form !== null;
    if (el instanceof HTMLInputElement) return (el.type === 'submit' || el.type === 'image') && el.form !== null;
    return false;
  }

  /**
   * Go to the next page of the form: press its one clear Next / Continue button. Never a final button
   * (Submit, Apply, Finish...), never on the last step, never when it's unclear which button moves on.
   */
  /** Shown on screen: laid out and not hidden by CSS. */
  function onScreen(el: Element): boolean {
    if (!el.getClientRects().length) return false;
    const cv = (el as unknown as { checkVisibility?: (o: object) => boolean }).checkVisibility;
    return cv ? cv.call(el, { checkOpacity: true, checkVisibilityCSS: true }) : getComputedStyle(el).visibility !== 'hidden';
  }

  /** A visible page heading that names the last page ("Review & Finalize"), outside any stepper or nav list. */
  function headingSaysFinal(): boolean {
    for (const el of document.querySelectorAll('h1, h2, h3, h4, legend, [role="heading"]')) {
      if (el.closest('li, nav, [role="tablist"], [role="navigation"], [aria-current]')) continue;
      if (!onScreen(el)) continue;
      if (looksLikeFinalHeading(el.textContent ?? '')) return true;
    }
    return false;
  }

  /** Visible links (not buttons) that read as Next: another way forward the button scan doesn't list. */
  function nextLinks(): Element[] {
    return [...document.querySelectorAll('a[href]')].filter(
      (a) => !a.matches('[role="button"]') && ctaRole(a.textContent ?? '') === 'next' && onScreen(a)
    );
  }

  type NextChoice = { ok: true; el: HTMLElement; text: string; sendsForm: boolean } | { ok: false; reason: string };

  /**
   * Which button SmartFill's Next would press, without pressing it. The panel shows "Next page" only when this
   * says yes, so the button it offers and the one it presses never disagree.
   */
  function chooseNext(sensed: SenseResult): NextChoice {
    const buttons = sensed.snapshot.ctas.map((c, i) => ({ c, el: sensed.ctaEls[i] as HTMLElement }));
    const nexts = buttons.filter((b) => b.c.role === 'next' && !b.c.disabled);
    const kinds = new Set(nexts.map((b) => b.c.text.toLowerCase()));
    if (!nexts.length) {
      return {
        ok: false,
        reason: buttons.some((b) => b.c.role === 'final')
          ? 'This looks like the last page: the way forward is a final button (Submit, Apply...). The user presses that.'
          : 'No Next or Continue button on this page.',
      };
    }
    if (kinds.size > 1) return { ok: false, reason: `More than one way forward (${[...kinds].join(', ')}). The user picks.` };
    const pageText = visiblePageText(4000);
    const stepper = stepperPosition();
    if (stepper === 'last' || looksLikeLastStep(pageText) || headingSaysFinal()) {
      return { ok: false, reason: 'This is the last step of the form. The user submits it.' };
    }
    // The same label twice (a top bar and a footer, a script button next to the form's submit button): take one
    // that doesn't send the form. If every copy sends it, it's unclear which one is the step's own Next.
    const plain = nexts.filter((b) => !submitsForm(b.el));
    if (nexts.length > 1 && !plain.length) {
      return { ok: false, reason: `More than one "${nexts[0]!.c.text}" button sends the form. The user picks.` };
    }
    const { c, el } = plain[0] ?? nexts[0]!;
    // A button that sends its <form> could be the final submit whatever its label says ("Continue" on a review
    // page). Press it only when the page itself says this is an earlier step ("Step 1 of 3"), and only when it is
    // the one way forward: a Next link beside it means the form's submit button may not be the step's Next.
    const sendsForm = submitsForm(el);
    if (sendsForm && !(stepper === 'earlier' || (stepper === null && looksLikeEarlierStep(pageText)))) {
      return {
        ok: false,
        reason: `The "${c.text}" button sends the form, and nothing on the page shows this isn't the last step. The user presses it.`,
      };
    }
    if (sendsForm && nextLinks().length) {
      return { ok: false, reason: `There is a "${c.text}" link and a "${c.text}" button that sends the form. The user picks.` };
    }
    return { ok: true, el, text: c.text, sendsForm };
  }

  function pressNext(): { ok: boolean; clicked?: string; reason?: string } {
    const choice = chooseNext(sensePage());
    if (!choice.ok) return { ok: false, reason: choice.reason };
    // Only a Next that sends this step (on a page that says it's an earlier step) may get past the submit guard.
    // A plain button that sends the form from a script is still stopped.
    window.addEventListener('submit', blockSubmit, true);
    guardUntil = choice.sendsForm ? 0 : performance.now() + 2000;
    choice.el.scrollIntoView({ block: 'center' });
    choice.el.click();
    return { ok: true, clicked: choice.text };
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    // Only SmartFill's own panel / service worker may drive this script (never another tab's script).
    if (sender.id !== chrome.runtime.id || sender.tab || !msg?.type) return;
    if (msg.type === 'smartfill-ping') {
      reply({ pageId, url: location.href });
      return false;
    }
    if (msg.type === 'smartfill-scan') {
      scanWithLists().then(reply);
      return true;
    }
    if (msg.type === 'smartfill-inspect') {
      reply(inspectDom());
      return false;
    }
    if (msg.type === 'smartfill-apply') {
      doApply(msg.payload as ApplyRequest).then(reply);
      return true;
    }
    if (msg.type === 'smartfill-attach') {
      attachFile(msg.fieldId as string, msg.signature as string, msg.file as ResumeFile).then(reply, () =>
        reply({ ok: false, reason: 'the site refused the file' })
      );
      return true;
    }
    if (msg.type === 'smartfill-next') {
      reply(pressNext());
      return false;
    }
    if (msg.type === 'smartfill-page-text') {
      // Readable page text (usually the job posting): only text a person can actually see,
      // without invisible characters. Never form values.
      reply({ title: cleanText(document.title, 200), url: location.origin + location.pathname, text: visiblePageText(8000) });
      return false;
    }
    if (msg.type === 'smartfill-clear') {
      clearOutlines();
      reply({ ok: true });
      return false;
    }
    if (msg.type === 'smartfill-highlight') {
      let hit = (lastSense ?? sensePage()).fields.find((f) => f.ir.id === msg.fieldId);
      if (hit && !hit.anchor.isConnected) {
        const sig = hit.ir.signature;
        hit = sensePage().fields.find((f) => f.ir.signature === sig);
      }
      if (hit) {
        hit.anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
        setOutline(hit.anchor, '3px solid #7c3aed');
      }
      reply({ ok: Boolean(hit) });
      return false;
    }
  });
})();
