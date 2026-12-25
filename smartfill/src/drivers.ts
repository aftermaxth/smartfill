import { dialCodeForCountry } from './profile.ts';
import { comboDisplayValue, controlledOptionRoots, isBoxVisible, isVirtualizedOptions, listScroller, looksLikeTagInput, MATH_WRAPPER_SEL, isPicked, noteDriverWrite, optionLabel, queryAllDeep, tagChips, type SensedField } from './sense.ts';
import { nap, norm, sendsForm, SUBMIT_CTA_RE, valuesEquivalent, containsWord, escapeRe, pickOptionMatch, isSearchedList } from './shared.ts';
import type { FieldKind, Rule } from './types.ts';

/** Clicks for filling only: never the page's own Submit / Apply / Next button, whatever a value says. */
function safeClick(el: HTMLElement): void {
  const isSubmit =
    (el instanceof HTMLButtonElement && el.type === 'submit') ||
    (el instanceof HTMLInputElement && (el.type === 'submit' || el.type === 'image'));
  const text = norm(el.textContent || (el as HTMLInputElement).value || el.getAttribute('aria-label') || '');
  if (isSubmit && SUBMIT_CTA_RE.test(text)) throw new Error('Refused: that control submits the form');
  el.click();
}

const BRIDGE_EVENT = '__sf_bridge_req__';
const BRIDGE_RES_ATTR = 'data-sf-bridge-res';

const sleep = nap;

function callBridge(
  el: Element,
  action: 'reactReset' | 'mathWrite' | 'mathRead',
  value?: string
): { ok: boolean; handled?: boolean; value?: string } {
  const token = crypto.randomUUID();
  el.setAttribute('data-sf-target', token);
  document.documentElement.removeAttribute(BRIDGE_RES_ATTR);
  try {
    el.dispatchEvent(
      new CustomEvent(BRIDGE_EVENT, {
        bubbles: true,
        composed: true,
        detail: { token, action, value },
      })
    );
    const raw = document.documentElement.getAttribute(BRIDGE_RES_ATTR);
    if (!raw) return { ok: false };
    return JSON.parse(raw) as { ok: boolean; handled?: boolean; value?: string };
  } catch {
    return { ok: false };
  } finally {
    el.removeAttribute('data-sf-target');
    document.documentElement.removeAttribute(BRIDGE_RES_ATTR);
  }
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, val: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  callBridge(el, 'reactReset', val);
  setter?.call(el, val);
  for (const t of ['input', 'change']) {
    el.dispatchEvent(new Event(t, { bubbles: true }));
  }
}

function emitKeys(el: Element, key: string): void {
  for (const t of ['keydown', 'keypress', 'keyup'] as const) {
    el.dispatchEvent(new KeyboardEvent(t, { key, code: key, bubbles: true, cancelable: true }));
  }
}

function tryPaste(el: Element, text: string): boolean {
  try {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    const evt = new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    });
    return el.dispatchEvent(evt);
  } catch {
    return false;
  }
}

function tryBeforeInput(el: Element, text: string, inputType = 'insertText'): void {
  try {
    el.dispatchEvent(
      new InputEvent('beforeinput', {
        inputType,
        data: text,
        bubbles: true,
        cancelable: true,
      })
    );
    el.dispatchEvent(
      new InputEvent('input', {
        inputType,
        data: text,
        bubbles: true,
      })
    );
  } catch {
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

function focusEl(el: Element): void {
  if (!(el instanceof HTMLElement)) return;
  let told = false;
  const heard = () => (told = true);
  el.addEventListener('focus', heard, { once: true });
  el.focus({ preventScroll: true });
  el.removeEventListener('focus', heard);
  // Chrome moves the focus in a page behind others, but does not tell the page: dropdowns that open on focus wait for it.
  if (told || document.hasFocus()) return;
  el.dispatchEvent(new FocusEvent('focus'));
  el.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
}

const COMBO_OPT_SEL = '[role="option"], [role="menuitem"], [data-option], .select__option';

/** Look-alikes that were on the page before a dropdown was opened (Yes / No buttons of other questions): not its choices. */
let shownBefore: Set<Element> | null = null;

function visibleComboOptions(scopeRoot?: Element | null): Element[] {
  return comboOptionsIn(scopeRoot).filter((o) => !shownBefore?.has(o));
}

/** "No options", "Loading...", "Searching majors...": what a list says while its choices are on their way, not a choice. */
const isNotice = (o: Element): boolean => {
  if (/no-options|menu-notice|loading/i.test(o.getAttribute('class') ?? '')) return true;
  const t = norm(o.textContent);
  return (
    /^(no (options|results|matches)( found)?( for\b.*)?|nothing found|type (more|at least|to search)\b.*)\W*$/i.test(t) ||
    /^(loading|searching|finding|fetching)(\s+\w+){0,2}\s*(\.{2,}|…)$/i.test(t) ||
    /^(loading|searching)\W*$/i.test(t)
  );
};

function comboOptionsIn(scopeRoot?: Element | null): Element[] {
  const raw = (
    scopeRoot
      ? [...scopeRoot.querySelectorAll(COMBO_OPT_SEL)]
      : queryAllDeep(COMBO_OPT_SEL)
  ).filter((o) => isBoxVisible(o) && !isNotice(o));
  const leaf = raw.filter((o) => !raw.some((other) => other !== o && o.contains(other)));
  if (leaf.length) return leaf;
  const fb = (
    scopeRoot
      ? [...scopeRoot.querySelectorAll('[class*="option"]')]
      : queryAllDeep('[class*="option"]')
  ).filter((o) => isBoxVisible(o) && !isNotice(o));
  // A form's own radio buttons and checkboxes are often called "option" too: those belong to other questions.
  const list = fb.filter((o) => !o.closest('label') && !o.matches('input, select, textarea') && !o.querySelector('input, select, textarea, label'));
  return list.filter((o) => !list.some((other) => other !== o && o.contains(other)));
}

const TYPEAHEAD_MS = 3000;

const listText = (opts: Element[]): string => opts.map((o) => norm(o.textContent)).join('|');

function waitForOptionList(
  want: string,
  scopeContainer?: Element | null,
  timeoutMs = 700,
  stale?: string,
  waitForMatch = false
): Promise<Element[]> {
  const readNow = (): Element[] => {
    const scoped = scopeContainer ? visibleComboOptions(scopeContainer) : [];
    const opts = scoped.length ? scoped : visibleComboOptions();
    return opts;
  };
  const hasAny = (opts: Element[]): boolean => {
    if (!opts.length) return false;
    const hit = pickOptionMatch(
      opts.map((o) => norm(o.textContent)),
      want
    );
    // The list from before the typing says nothing about what the site finds.
    // When waitForMatch is true (an earlier query may reply out of order), keep waiting for a match.
    return 'index' in hit || (!waitForMatch && listText(opts) !== stale);
  };

  const immediate = readNow();
  if (hasAny(immediate)) return Promise.resolve(immediate);

  return new Promise((resolve) => {
    let done = false;
    const finish = (opts: Element[]) => {
      if (done) return;
      done = true;
      obs.disconnect();
      resolve(opts);
    };
    const obs = new MutationObserver(() => {
      const opts = readNow();
      if (hasAny(opts)) finish(opts);
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
    // Not one long wait: in a page nobody can see, that would keep the clock busy after the list has come.
    void (async () => {
      for (const end = performance.now() + timeoutMs; !done && performance.now() < end; ) await nap(Math.min(50, timeoutMs));
      if (!done) finish(readNow());
    })();
  });
}

/** Thrown when there is nothing to pick, so applyDriver can fail without readback retries. */
class NoMatchError extends Error {}

function choiceTexts(m: Element): string[] {
  return [
    optionLabel(m),
    m.closest('label')?.textContent,
    (m as HTMLInputElement).value,
    m.getAttribute('aria-label'),
    m.textContent,
  ]
    .map((t) => norm(t).toLowerCase())
    .filter(Boolean);
}

function parseNumber(val: string): number | null {
  const t = norm(val).toLowerCase().replace(/[,\s$€£]/g, '');
  const m = t.match(/^(-?\d+(?:\.\d+)?)(k)?/);
  if (!m) return null;
  return Number(m[1]) * (m[2] ? 1000 : 1);
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** The number a number box should hold. In a day, month or year box a whole date gives its part, never its first digits. */
function numberFor(f: SensedField, val: string): number | null {
  const t = norm(val);
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(t);
  const el = f.el;
  const lbl = `${f.ir.label.split(' | ')[0]} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('placeholder') ?? ''}`.toLowerCase();
  const part = /\bmonth\b|\bmm\b/.test(lbl) ? 2 : /\bday\b|\bdd\b/.test(lbl) ? 3 : /\byear\b|\byyyy\b/.test(lbl) ? 1 : 0;
  let n: number | null;
  if (iso) n = part ? Number(iso[part]) : null;
  else {
    const named = part === 2 ? MONTHS.findIndex((m) => t.length >= 3 && m.startsWith(t.toLowerCase())) : -1;
    n = named >= 0 ? named + 1 : parseNumber(t);
  }
  const max = el.getAttribute('role') === 'spinbutton' ? Number(el.getAttribute('aria-valuemax')) : 0;
  return n !== null && max > 0 && n > max ? null : n;
}

/** Which part of a date a <select> holds, from its label or its options. */
function datePartOf(f: SensedField, sel: HTMLSelectElement): 'month' | 'day' | 'year' | null {
  const lbl = `${f.ir.label} ${sel.getAttribute('aria-label') ?? ''} ${sel.name}`.toLowerCase();
  if (/\bmonth|\bmm\b/.test(lbl)) return 'month';
  if (/\bday\b|\bdd\b/.test(lbl)) return 'day';
  if (/\byear|\byyyy\b/.test(lbl)) return 'year';
  const texts = [...sel.options].map((o) => norm(o.text).toLowerCase());
  if (texts.some((t) => MONTHS.some((m) => t.startsWith(m.slice(0, 3))))) return 'month';
  if (texts.some((t) => /^(19|20)\d\d$/.test(t))) return 'year';
  if (texts.filter((t) => /^\d{1,2}$/.test(t)).length >= 28) return 'day';
  return null;
}

function pickDatePartOption(sel: HTMLSelectElement, part: 'month' | 'day' | 'year', iso: string): HTMLOptionElement | null {
  const [y, m, d] = iso.split('-');
  const opts = [...sel.options].filter((o) => o.value !== '' || o.index > 0);
  if (part === 'year') return opts.find((o) => norm(o.text) === y || o.value === y) ?? null;
  const num = Number(part === 'month' ? m : d);
  if (part === 'month') {
    const name = MONTHS[num - 1]!;
    const hit = opts.find((o) => norm(o.text).toLowerCase().startsWith(name.slice(0, 3)));
    if (hit) return hit;
  }
  return opts.find((o) => Number(o.value) === num || Number(norm(o.text)) === num) ?? null;
}

export interface DriverResult {
  ok: boolean;
  driver: string;
  actual: string;
  reason?: string;
}

interface Driver {
  id: string;
  score: (f: SensedField, ruleType?: Rule['type']) => number;
  read: (f: SensedField) => string;
  /** May return what read() should show afterwards when that differs from the raw value. */
  write: (f: SensedField, val: string) => Promise<void | string>;
}

function readMath(f: SensedField): string {
  const br = callBridge(f.el, 'mathRead');
  if (br.handled && br.value !== undefined) return norm(br.value);
  const disp = f.el.querySelector('.mq-root-block, [data-math-display]');
  if (disp) return norm(disp.textContent);
  const proxy = f.el.querySelector('textarea, input') as
    | HTMLInputElement
    | HTMLTextAreaElement
    | null;
  if (proxy && norm(proxy.value)) return norm(proxy.value);
  // Fallback for obfuscated math wrappers: read rendered text excluding icon/palette buttons
  const clone = f.el.cloneNode(true) as Element;
  clone.querySelectorAll('button, [role="button"], svg, textarea, input').forEach((n) => n.remove());
  const rendered = norm(clone.textContent);
  if (rendered) return rendered;
  return norm((f.el as HTMLInputElement).value ?? '');
}

/** +1 is the code of two dozen countries: the country in My info says which. */
function pickDial(texts: string[], dial: string, country?: string): number {
  const mine = texts.flatMap((t, i) => (new RegExp(`(^|\\D)${escapeRe(dial)}(\\D|$)`).test(t) ? [i] : []));
  const byName = country ? pickOptionMatch(mine.map((i) => texts[i]!), country) : { error: '' };
  if ('index' in byName) return mine[byName.index]!;
  const pick = pickOptionMatch(texts, dial);
  return 'index' in pick ? pick.index : -1;
}

async function applyPhoneCountry(countryEl: Element, dial: string, country?: string): Promise<void> {
  const shown =
    countryEl instanceof HTMLSelectElement
      ? norm(countryEl.selectedOptions[0]?.textContent || countryEl.value)
      : norm(countryEl.textContent);
  const esc = escapeRe(dial);
  if (new RegExp(`(^|\\D)${esc}(\\D|$)`).test(shown)) return;
  if (countryEl instanceof HTMLSelectElement) {
    const opts = [...countryEl.options].filter((o) => !o.disabled);
    const at = pickDial(opts.map((o) => norm(o.text)), dial, country);
    if (at >= 0) setNativeValue(countryEl, opts[at]!.value);
    return;
  }
  const trigger = countryEl as HTMLElement;
  focusEl(trigger);
  trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  if (!sendsForm(trigger)) trigger.click?.();
  await sleep(20);
  const scope = trigger.closest('.iti__country-container, .iti, .phone, .select__container');
  let opts = visibleComboOptions(scope);
  if (!opts.length) emitKeys(trigger.querySelector('input') ?? trigger, 'ArrowDown');
  for (const end = performance.now() + 800; !(opts = visibleComboOptions(scope)).length && performance.now() < end; ) await nap(30);
  if (!opts.length) return;
  const at = pickDial(opts.map((o) => norm(o.textContent)), dial, country);
  if (at >= 0) {
    const hit = opts[at]!;
    hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    if (!sendsForm(hit)) (hit as HTMLElement).click?.();
    await sleep(20);
  } else {
    trigger.dispatchEvent(new KeyboardEvent('Escape', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  }
}

/** Is this inside something laid over the page, like an open menu? */
function floats(el: Element): boolean {
  for (let cur: Element | null = el, i = 0; cur && i < 5; cur = cur.parentElement, i++) {
    if (/^(absolute|fixed)$/.test(getComputedStyle(cur).position)) return true;
  }
  return false;
}

/** Pick one choice in a dropdown: open it, find the option, click it (never a button that sends the form). */
async function writeComboOne(f: SensedField, val: string): Promise<string | void> {
  const isOpen = [f.el, f.el.querySelector('input')].some((x) => x?.getAttribute('aria-expanded') === 'true');
  const inner = (f.el.matches('input') ? f.el : f.el.querySelector('input')) as HTMLInputElement | null;
  const box = f.el.closest('.select__container, .ef-combo, [class*="combobox"]') ?? f.anchor;
  const controlled = controlledOptionRoots(f.el, f.anchor, inner);
  const inOwnPortal = (o: Element) => controlled.some((r) => r.contains(o));
  const hasOwnAriaRef = [f.el, f.anchor, inner].some((x) => x?.hasAttribute('aria-controls') || x?.hasAttribute('aria-owns'));
  const otherPortals = new Set<Element>();
  for (const c of queryAllDeep('[role="combobox"], [aria-haspopup="listbox"]')) {
    if (c === f.el || box.contains(c) || f.el.contains(c) || c.contains(f.el)) continue;
    for (const r of controlledOptionRoots(c, c, null)) {
      if (!controlled.includes(r)) otherPortals.add(r);
    }
  }
  const inOtherPortal = (o: Element) => [...otherPortals].some((r) => r.contains(o));
  // Other questions' buttons, labels, and already-open foreign portal options are never this dropdown's choices,
  // nor is text that only has "option" in its class ("autofill-options" in a page header), unless it floats
  // like a menu. Left open by an earlier try, its own list is showing already: then whatever floats may be it,
  // and only what is part of the page is ruled out.
  shownBefore = new Set(
    queryAllDeep(`${COMBO_OPT_SEL}, [class*="option"], button[data-option], [aria-pressed]`).filter((o) => {
      if (!isBoxVisible(o) || box.contains(o) || inOwnPortal(o)) return false;
      if (inOtherPortal(o)) return true;
      if (o.matches('[role="option"], [role="menuitem"], .select__option') || o.closest('[role="listbox"], [role="menu"]')) {
        return !isOpen && hasOwnAriaRef;
      }
      return (!isOpen && o.matches('button, label, [aria-pressed]')) || !floats(o);
    })
  );
  try {
    return await pickInCombo(f, val);
  } finally {
    shownBefore = null;
  }
}

async function pickInCombo(f: SensedField, val: string): Promise<string | void> {
  const trigger = f.el;
  const inner = (trigger.matches('input') ? trigger : trigger.querySelector('input')) as HTMLInputElement | null;
  const scopeContainer = trigger.closest('.select__container, .ef-combo, .iti__country-container, [class*="combobox"]');
  const closeCombo = () => {
    for (const t of ['keydown', 'keyup'] as const) {
      (inner ?? trigger).dispatchEvent(
        new KeyboardEvent(t, { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
      );
    }
    const blurTarget = inner ?? trigger;
    if (blurTarget instanceof HTMLElement) blurTarget.blur();
  };
  const clickOpt = async (opt: Element) => {
    const txt = norm(opt.textContent);
    opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    if (!sendsForm(opt)) (opt as HTMLElement).click?.();
    await sleep(20);
    return txt;
  };

  const readOwnedOptions = (): Element[] => {
    for (const r of controlledOptionRoots(trigger, f.anchor, inner)) {
      const hits = visibleComboOptions(r);
      if (hits.length) return hits;
    }
    return visibleComboOptions(scopeContainer);
  };

  focusEl(inner ?? trigger);
  // Try opening without mutating .value first so non-filtered/already-open options can be matched exactly.
  let opts = readOwnedOptions();
  if (!opts.length) {
    if (inner) {
      emitKeys(inner, 'ArrowDown');
      opts = readOwnedOptions();
      if (!opts.length) {
        const clickTarget = (trigger.closest('.select__control') ?? trigger) as HTMLElement;
        clickTarget.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        if (!sendsForm(clickTarget)) clickTarget.click?.();
        opts = readOwnedOptions();
      }
    } else {
      const clickTarget = (trigger.closest('.select__control') ?? trigger) as HTMLElement;
      if (!sendsForm(clickTarget)) clickTarget.click?.();
      emitKeys(trigger, 'ArrowDown');
      opts = readOwnedOptions();
    }
  }
  if (!opts.length) opts = visibleComboOptions();
  // Its choices are known from the scan, so a list is coming: some pages draw it a moment later.
  if (!opts.length && f.ir.options?.length) opts = await waitForOptionList(val, scopeContainer, 500);

  const scrollVirtualCombo = async (): Promise<Element | null> => {
    const readCur = () => {
      const owned = readOwnedOptions();
      return owned.length ? owned : visibleComboOptions();
    };
    const initial = readCur();
    const scroller = listScroller(initial);
    if (!scroller || !isVirtualizedOptions(initial)) return null;
    const step = Math.max(scroller.clientHeight * 0.8, 120);
    scroller.scrollTop = 0;
    for (let i = 0; i < 80; i++) {
      await nap(25);
      const list = readCur();
      const hit = pickOptionMatch(list.map((o) => norm(o.textContent)), val);
      if ('index' in hit) return list[hit.index]!;
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) break;
      scroller.scrollTop = Math.min(scroller.scrollHeight, scroller.scrollTop + step);
    }
    return null;
  };

  if (opts.length) {
    const pick = pickOptionMatch(
      opts.map((o) => norm(o.textContent)),
      val
    );
    if ('index' in pick) return clickOpt(opts[pick.index]!);
    if (!inner && !pick.error.startsWith('Ambiguous')) {
      const scrolled = await scrollVirtualCombo();
      if (scrolled) return clickOpt(scrolled);
    }
    if (pick.error.startsWith('Ambiguous') || !inner || f.ir.optionsComplete !== false) {
      closeCombo();
      throw new NoMatchError(pick.error);
    }
  }

  if (inner) {
    // Only the start of a long list was there (schools): the site looks up the rest while the old list is still showing.
    const stale = opts.length ? listText(opts) : undefined;
    setNativeValue(inner, val);
    if (!visibleComboOptions(scopeContainer).length) emitKeys(inner, 'ArrowDown');
    // A type-ahead (city, school, company) often asks a server for its list: that takes longer than opening a menu.
    const typeahead =
      !f.ir.options?.length &&
      (/list|both/.test(inner.getAttribute('aria-autocomplete') ?? '') || isSearchedList(f.ir.label));
    // Some keep only suggestions with the very words typed: "Hoboken, NJ" hides "Hoboken, New Jersey, United States".
    const city = typeahead ? /^([^,]{3,}),\s*\S/.exec(val)?.[1] : undefined;
    let waited = await waitForOptionList(val, scopeContainer, typeahead ? (city ? 1500 : TYPEAHEAD_MS) : stale ? TYPEAHEAD_MS : undefined, stale);
    if (city && !waited.length) {
      setNativeValue(inner, city);
      waited = await waitForOptionList(val, scopeContainer, TYPEAHEAD_MS, undefined, true);
    }
    if (waited.length) {
      const pick = pickOptionMatch(
        waited.map((o) => norm(o.textContent)),
        val
      );
      if ('index' in pick) return clickOpt(waited[pick.index]!);
      setNativeValue(inner, '');
      closeCombo();
      throw new NoMatchError(pick.error);
    }
    if (f.ir.options?.length) {
      const pick = pickOptionMatch(f.ir.options, val);
      setNativeValue(inner, '');
      closeCombo();
      throw new NoMatchError('error' in pick ? pick.error : `No option matches "${val}"`);
    }
    // The site looked and found nothing: the words left in the box would not count as an answer, and its list would stay open.
    const expanded = inner.getAttribute('aria-expanded') === 'true' || trigger.getAttribute('aria-expanded') === 'true';
    if ((typeahead || expanded) && queryAllDeep('[role="listbox"], [class*="menu"]').some((l) => isBoxVisible(l) && isNotice(l))) {
      setNativeValue(inner, '');
      // The whole list may word it shorter: "Black or African American" for "Black or African American (Not Hispanic or Latino)".
      const whole = await waitForOptionList(val, scopeContainer, 500);
      const pick = pickOptionMatch(whole.map((o) => norm(o.textContent)), val.replace(/\s*\([^()]*\)\s*$/, ''));
      if ('index' in pick) return clickOpt(whole[pick.index]!);
      closeCombo();
      throw new NoMatchError(`The site's list has nothing for "${val}"`);
    }
    emitKeys(inner, 'Enter');
    if (trigger.closest('.select__control')) {
      // This kind empties its box when something is picked: text still in it was only typed, and the site has no answer.
      await sleep(20);
      if (inner.value && [norm(val), city].includes(norm(inner.value))) {
        setNativeValue(inner, '');
        closeCombo();
        throw new NoMatchError('its list did not open');
      }
    }
    return;
  }

  const waited = await waitForOptionList(val, scopeContainer);
  if (waited.length) {
    const pick = pickOptionMatch(
      waited.map((o) => norm(o.textContent)),
      val
    );
    if ('index' in pick) return clickOpt(waited[pick.index]!);
    if (!pick.error.startsWith('Ambiguous')) {
      const scrolled = await scrollVirtualCombo();
      if (scrolled) return clickOpt(scrolled);
    }
    closeCombo();
    throw new NoMatchError(pick.error);
  }
  throw new NoMatchError(`No option matches "${val}"`);
}

const SUGGEST_SEL = '[class*="dropdown"], [class*="suggest"], [class*="autocomplete"], [class*="typeahead"], [role="listbox"]';

/** The list a plain text box fills with suggestions as you type (no ARIA on it), or null. */
function suggestBox(inp: Element): Element | null {
  for (let cur = inp.parentElement, i = 0; cur && i < 2; cur = cur.parentElement, i++) {
    if (cur.querySelectorAll('input:not([type="hidden"]), textarea, select').length !== 1) return null;
    const box = [...cur.querySelectorAll(SUGGEST_SEL)].find((b) => !b.contains(inp) && !b.matches('button, a, svg, svg *'));
    if (box) return box;
  }
  return null;
}

/**
 * Pick from such a list. Sites like Lever search on a key press and empty the box when you leave it without
 * picking, so typed text alone is lost. Returns the picked text, or null when no suggestion fits.
 */
async function pickSuggestion(inp: HTMLInputElement, box: Element, val: string): Promise<string | null> {
  emitKeys(inp, val.slice(-1));
  for (const started = performance.now(); performance.now() - started < TYPEAHEAD_MS; ) {
    await sleep(60);
    const leaves = [...box.querySelectorAll('*')].filter((o) => !o.children.length && norm(o.textContent) && isBoxVisible(o));
    const pick = pickOptionMatch(leaves.map((o) => norm(o.textContent)), val);
    if ('index' in pick) {
      const opt = leaves[pick.index]!;
      const txt = norm(opt.textContent);
      opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      if (!sendsForm(opt)) (opt as HTMLElement).click?.();
      await sleep(20);
      return txt;
    }
    if (pick.error.startsWith('Ambiguous')) return null;
  }
  return null;
}

async function pickCalendarPopupDate(inp: HTMLInputElement, iso: string): Promise<string> {
  const [yStr, mStr, dStr] = iso.split('-');
  const wantY = Number(yStr);
  const wantM = Number(mStr) - 1;
  const wantD = Number(dStr);
  const before = new Set(queryAllDeep('[role="dialog"]').filter(isBoxVisible));
  const findDialog = (): Element | null => {
    const ctrlId = inp.getAttribute('aria-controls');
    if (ctrlId) {
      const c = document.getElementById(ctrlId);
      if (c && isBoxVisible(c)) return c;
    }
    const local = inp.parentElement?.querySelector('[role="dialog"]');
    if (local && isBoxVisible(local)) return local;
    return queryAllDeep('[role="dialog"]').find((d) => isBoxVisible(d) && !before.has(d)) ?? null;
  };
  let dialog = findDialog();
  if (!dialog) {
    safeClick(inp);
    for (const end = performance.now() + 300; !dialog && performance.now() < end; ) {
      await sleep(20);
      dialog = findDialog();
    }
  }
  if (!dialog) throw new NoMatchError('Calendar popup did not open');

  const monthIdx = (name: string) => MONTHS.findIndex((m) => m.startsWith(name.toLowerCase().slice(0, 3)));
  const readMonthYear = (root: Element): { y: number; m: number } | null => {
    const cands = [
      ...root.querySelectorAll('[class*="title"], [class*="header"], [class*="head"], [role="heading"], h1, h2, h3'),
      root,
    ];
    for (const el of cands) {
      const t = norm(el.textContent);
      let hit = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{4})\b/i.exec(t);
      if (hit) {
        const mi = monthIdx(hit[1]!);
        if (mi >= 0) return { m: mi, y: Number(hit[2]) };
      }
      hit = /\b(\d{4})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i.exec(t);
      if (hit) {
        const mi = monthIdx(hit[2]!);
        if (mi >= 0) return { m: mi, y: Number(hit[1]) };
      }
    }
    return null;
  };

  for (let step = 0; step < 60; step++) {
    const cur = readMonthYear(dialog);
    if (!cur) break;
    if (cur.y === wantY && cur.m === wantM) {
      const byAttr = dialog.querySelector(`[data-date="${CSS.escape(iso)}"]`) as HTMLElement | null;
      const btns = [...dialog.querySelectorAll('button, [role="gridcell"]')].filter(
        (b) =>
          isBoxVisible(b) &&
          !(b as HTMLButtonElement).disabled &&
          b.getAttribute('aria-disabled') !== 'true' &&
          !/outside|other-month|muted|disabled/i.test(String(b.getAttribute('class') ?? ''))
      );
      const dayEl =
        (byAttr && isBoxVisible(byAttr) && !(byAttr as HTMLButtonElement).disabled ? byAttr : null) ??
        (btns.find((b) => norm(b.textContent) === String(wantD)) as HTMLElement | undefined);
      if (!dayEl) break;
      safeClick(dayEl);
      await sleep(20);
      return iso;
    }
    const delta = wantY * 12 + wantM - (cur.y * 12 + cur.m);
    const navBtns = [...dialog.querySelectorAll('button, [role="button"]')].filter(
      (b) => isBoxVisible(b) && !(b as HTMLButtonElement).disabled && b.getAttribute('aria-disabled') !== 'true'
    ) as HTMLElement[];
    const navLabel = (b: Element) => norm(b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent).toLowerCase();
    const target = navBtns.find((b) =>
      delta < 0 ? /\b(prev|previous|back|last month)\b|^[<‹←]$/.test(navLabel(b)) : /\b(next|forward)\b|^[>›→]$/.test(navLabel(b))
    );
    if (!target) break;
    safeClick(target);
    await sleep(10);
  }
  emitKeys(inp, 'Escape');
  throw new NoMatchError(`Could not pick ${iso} from calendar`);
}

const DRIVERS: Driver[] = [
  {
    id: 'math',
    score: (f, rt) => (f.ir.kind === 'math' || f.el.matches(MATH_WRAPPER_SEL) || rt === 'math' ? 100 : 0),
    read: readMath,
    write: async (f, val) => {
      const proxy =
        (f.el.querySelector('textarea, input, [contenteditable="true"]') as Element | null) ?? f.el;
      focusEl(proxy);

      // Tier 1: MAIN-world native widget API (MathQuill / MathLive / exposed controller)
      const br = callBridge(f.el, 'mathWrite', val);
      if (br.handled) {
        if (valuesEquivalent(readMath(f), val, 'math')) return;
        await sleep(10);
        if (valuesEquivalent(readMath(f), val, 'math')) return;
      }

      // Clear proxy safely before fallback attempts
      const clearProxy = () => {
        if (proxy instanceof HTMLInputElement || proxy instanceof HTMLTextAreaElement) {
          setNativeValue(proxy, '');
        } else if ((proxy as HTMLElement).isContentEditable) {
          proxy.textContent = '';
        }
      };

      // Tier 2: Paste into hidden/visible math proxy
      clearProxy();
      focusEl(proxy);
      tryPaste(proxy, val);
      if (valuesEquivalent(readMath(f), val, 'math')) return;
      await sleep(15);
      if (valuesEquivalent(readMath(f), val, 'math')) return;

      // Tier 3: beforeinput + input sequence
      clearProxy();
      focusEl(proxy);
      tryBeforeInput(proxy, val, 'insertText');
      if (valuesEquivalent(readMath(f), val, 'math')) return;
      await sleep(15);
      if (valuesEquivalent(readMath(f), val, 'math')) return;

      // Tier 4: per-character key stream + native proxy setter
      clearProxy();
      focusEl(proxy);
      for (const ch of val) {
        emitKeys(proxy, ch);
        tryBeforeInput(proxy, ch, 'insertText');
      }
      if (proxy instanceof HTMLInputElement || proxy instanceof HTMLTextAreaElement) {
        if (!valuesEquivalent(readMath(f), val, 'math')) setNativeValue(proxy, val);
      }
      proxy.dispatchEvent(new Event('blur', { bubbles: true }));
    },
  },
  {
    id: 'combo',
    score: (f) => (f.ir.kind === 'combo' ? 90 : 0),
    read: (f) => {
      const inner = (f.el.matches('input') ? f.el : f.el.querySelector('input')) as HTMLInputElement | null;
      if (inner && inner.value) return norm(inner.value);
      return comboDisplayValue(f.el) || norm(f.el.textContent);
    },
    write: async (f, val) => {
      // A multi-select takes each choice in turn ("Python; Rust"), then is checked against all of them.
      if (f.ir.multi) {
        const picked: string[] = [];
        for (const item of val.split(/\s*[;\n]\s*/).map((s) => s.trim()).filter(Boolean)) {
          const shown = await writeComboOne(f, item);
          picked.push(typeof shown === 'string' ? shown : item);
          await sleep(40);
        }
        return picked.join(', ');
      }
      return writeComboOne(f, val);
    },
  },
  {
    id: 'spin',
    score: (f) => (f.ir.kind === 'spin' ? 88 : 0),
    read: (f) => norm((f.el as HTMLInputElement).value ?? f.el.getAttribute('aria-valuenow')),
    write: async (f, val) => {
      const n = numberFor(f, val);
      if (n === null) throw new NoMatchError(`"${val}" is not a number this box takes`);
      const el = f.el as HTMLInputElement;
      if (!el.readOnly && 'value' in el) {
        focusEl(el);
        setNativeValue(el, String(n));
        if (Number(el.value) === n) return String(n);
      }
      // Read-only stepper: press its +/- buttons until it shows the number.
      const box = el.parentElement ?? el;
      const btns = [...box.querySelectorAll('button, [role="button"]')] as HTMLElement[];
      const label = (b: Element) => `${b.getAttribute('aria-label') ?? ''} ${b.textContent ?? ''}`.toLowerCase();
      const inc = btns.find((b) => /increase|increment|plus|more|up|\+/.test(label(b)));
      const dec = btns.find((b) => /decrease|decrement|minus|less|down|−|-/.test(label(b)));
      const cur = () => Number(el.value ?? el.getAttribute('aria-valuenow'));
      for (let i = 0; i < 200 && Number.isFinite(cur()) && cur() !== n; i++) {
        const b = cur() < n ? inc : dec;
        if (!b) break;
        const before = cur();
        safeClick(b);
        if (cur() === before) break; // hit a limit
      }
      return String(n);
    },
  },
  {
    id: 'select',
    score: (f) => (f.ir.kind === 'select' || f.el.tagName === 'SELECT' ? 85 : 0),
    read: (f) => {
      const sel = f.el as HTMLSelectElement;
      return norm(sel.selectedOptions[0]?.textContent || sel.value);
    },
    write: async (f, val) => {
      const sel = f.el as HTMLSelectElement;
      const part = /^\d{4}-\d{2}-\d{2}$/.test(val) ? datePartOf(f, sel) : null;
      if (part) {
        const opt = pickDatePartOption(sel, part, val);
        if (!opt) throw new NoMatchError(`No ${part} option for ${val}`);
        focusEl(sel);
        setNativeValue(sel, opt.value);
        sel.dispatchEvent(new Event('blur', { bubbles: true }));
        return norm(opt.textContent);
      }
      const want = norm(val).toLowerCase();
      const readOpts = () =>
        [...sel.options].filter(
          (o, i) =>
            !o.disabled &&
            !(
              i === 0 &&
              (o.getAttribute('value') === '' ||
                (!o.getAttribute('value') && /^(choose|select|pick|--+|none|loading)\b/i.test(norm(o.textContent))))
            )
        );
      let opts = readOpts();
      const looksLoading = () =>
        opts.length === 0 || (opts.length === 1 && /\bloading|fetching|updating\b/i.test(norm(opts[0]!.textContent)));
      if (looksLoading()) {
        for (const end = performance.now() + 2000; looksLoading() && performance.now() < end; ) {
          await nap(60);
          opts = readOpts();
        }
      }
      let opt: HTMLOptionElement | undefined = opts.find((o) => o.value.toLowerCase() === want);
      if (!opt || norm(opt.text).toLowerCase() !== want) {
        const pick = pickOptionMatch(
          opts.map((o) => norm(o.text)),
          val
        );
        if ('index' in pick) {
          opt = opts[pick.index]!;
        } else if (!opt) {
          throw new NoMatchError(pick.error);
        }
      }
      focusEl(sel);
      setNativeValue(sel, opt.value);
      sel.dispatchEvent(new Event('blur', { bubbles: true }));
      return norm(opt.textContent);
    },
  },
  {
    id: 'choice',
    score: (f) => (f.ir.kind === 'choice' ? 80 : 0),
    read: (f) => {
      const members = f.groupEls ?? [f.el];
      if (members.length > 1 || (f.el as HTMLInputElement).type === 'radio' || f.el.getAttribute('role') === 'radiogroup') {
        const isCheckboxGroup =
          members.length > 1 &&
          members.every((m) => (m as HTMLInputElement).type === 'checkbox' || m.getAttribute('role') === 'checkbox');
        const hits = members.filter(
          (m) => isPicked(m)
        );
        if (!hits.length) return '';
        const labels = hits
          .map(optionLabel)
          .filter(Boolean);
        return isCheckboxGroup ? labels.join(', ') : labels[0] ?? '';
      }
      const checked = isPicked(f.el);
      return checked ? 'true' : 'false';
    },
    write: async (f, val) => {
      const members = f.groupEls ?? [f.el];
      const want = norm(val).toLowerCase();
      const yes = /^(true|yes|y|checked|on|1)$/i.test(want);
      const isSingleCheckbox =
        members.length === 1 &&
        ((f.el as HTMLInputElement).type === 'checkbox' || ['checkbox', 'switch'].includes(f.el.getAttribute('role') ?? ''));
      if (isSingleCheckbox) {
        const cur = isPicked(f.el);
        if (cur !== yes) safeClick(f.el as HTMLElement);
        return;
      }
      const isCheckboxGroup =
        members.length > 1 &&
        members.every((m) => (m as HTMLInputElement).type === 'checkbox' || m.getAttribute('role') === 'checkbox');
      const primaryLabel = (m: Element) =>
        optionLabel(m);
      const primaryLabels = members.map(primaryLabel);
      const findMember = (q: string): { hit: Element | null; error?: string } => {
        const res = pickOptionMatch(primaryLabels, q);
        if ('index' in res) return { hit: members[res.index]! };
        if (res.error.startsWith('Ambiguous')) return { hit: null, error: res.error };
        const texts = members.map((m) => choiceTexts(m));
        const exact = texts.findIndex((ts) => ts.includes(q.toLowerCase()));
        if (exact >= 0) return { hit: members[exact]! };
        const wordHits = texts.reduce<number[]>((acc, ts, idx) => (ts.some((t) => containsWord(t, q)) ? [...acc, idx] : acc), []);
        if (wordHits.length === 1) return { hit: members[wordHits[0]!]! };
        return { hit: null, error: res.error };
      };
      const single = findMember(norm(val));
      if (single.error && single.error.startsWith('Ambiguous')) throw new NoMatchError(single.error);
      if (single.hit) {
        if (isCheckboxGroup) {
          for (const m of members) {
            const cur = isPicked(m);
            if (cur !== (m === single.hit)) safeClick(m as HTMLElement);
          }
          return primaryLabel(single.hit);
        }
        const already = isPicked(single.hit);
        if (!already) safeClick(single.hit as HTMLElement);
        return;
      }
      if (isCheckboxGroup) {
        const rawParts = /[;\n]/.test(val)
          ? val.split(/\s*[;\n]\s*/)
          : val.split(/\s*,\s*/);
        const parts = rawParts.map((p) => norm(p)).filter(Boolean);
        const found = parts.length > 1 ? parts.map((p) => findMember(p)) : [];
        if (found.length > 1 && found.every((r) => r.hit)) {
          const pickedSet = new Set(found.map((r) => r.hit!));
          for (const m of members) {
            const cur = isPicked(m);
            if (cur !== pickedSet.has(m)) safeClick(m as HTMLElement);
          }
          return [...pickedSet].map(primaryLabel).join(', ');
        }
      }
      throw new NoMatchError(single.error ?? `No option matches "${val}"`);
    },
  },
  {
    id: 'date',
    score: (f, rt) => (f.ir.kind === 'date' || rt === 'date' ? 75 : 0),
    read: (f) => norm((f.el as HTMLInputElement).value),
    write: async (f, val) => {
      const inp = f.el as HTMLInputElement;
      if (inp.readOnly && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
        return pickCalendarPopupDate(inp, val);
      }
      focusEl(inp);
      let formatted = val;
      if (inp.type === 'month' && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
        formatted = val.slice(0, 7);
      } else if (inp.type !== 'date' && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
        const [y, m, d] = val.split('-');
        const ph = (inp.placeholder || '').toLowerCase();
        if (/^mm\s*[/.-]\s*yyyy\b/.test(ph) || (!ph.startsWith('dd') && !ph.startsWith('mm/dd') && !ph.startsWith('yyyy') && /(?<![a-z0-9/.-])mm\s*[/.-]\s*yyyy\b/i.test(f.ir.label))) {
          formatted = `${m}/${y}`;
        } else {
          formatted = ph.startsWith('dd') ? `${d}/${m}/${y}` : ph.startsWith('yyyy') ? val : `${m}/${d}/${y}`;
        }
      }
      setNativeValue(inp, formatted);
      // The calendar opened with the box: left open, it covers the questions below.
      if (inp.type !== 'date' && inp.type !== 'month') emitKeys(inp, 'Escape');
      inp.dispatchEvent(new Event('blur', { bubbles: true }));
      return formatted;
    },
  },
  {
    id: 'editable',
    score: (f) => (f.ir.kind === 'editable' || (f.el as HTMLElement).isContentEditable ? 65 : 0),
    read: (f) => norm(f.el.textContent),
    write: async (f, val) => {
      const el = f.el as HTMLElement;
      focusEl(el);

      const selectContents = () => {
        const sel = window.getSelection();
        if (!sel) return;
        const r = document.createRange();
        r.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(r);
      };

      // Tier 1: Modern beforeinput replacement (ProseMirror/Lexical/Slate-friendly)
      selectContents();
      tryBeforeInput(el, val, 'insertReplacementText');
      if (valuesEquivalent(norm(el.textContent), val, 'editable')) return;
      await sleep(10);
      if (valuesEquivalent(norm(el.textContent), val, 'editable')) return;

      // Tier 2: Paste event
      selectContents();
      tryPaste(el, val);
      if (valuesEquivalent(norm(el.textContent), val, 'editable')) return;
      await sleep(10);
      if (valuesEquivalent(norm(el.textContent), val, 'editable')) return;

      // Tier 3: execCommand fallback for native browser contenteditable
      document.execCommand('selectAll', false);
      document.execCommand('insertText', false, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      if (valuesEquivalent(norm(el.textContent), val, 'editable')) return;

      // Tier 4: Keystroke simulation for custom [role="textbox"] listeners
      for (const ch of val) {
        emitKeys(el, ch);
        tryBeforeInput(el, ch, 'insertText');
      }
      if (valuesEquivalent(norm(el.textContent), val, 'editable')) return;

      // Tier 5: Direct textContent only if safe (won't clobber child icon/palette buttons)
      if (el.isContentEditable && el.querySelectorAll('button, svg, [role="button"]').length === 0) {
        el.textContent = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
      }
    },
  },
  {
    // Tag boxes: type each item and press Enter, like a person, then check the chips appeared.
    id: 'tags',
    score: (f) =>
      f.ir.kind === 'input' && looksLikeTagInput(f.el, `${f.ir.label} ${f.ir.prompt}`) ? 60 : 0,
    read: (f) => {
      const inp = f.el as HTMLInputElement;
      const chips = tagChips(inp);
      const typed = norm(inp.value);
      if (!chips.length) return typed;
      // Text still sitting in the box was not made into a chip: it must not read as filled.
      return typed ? `${chips.join(', ')} (+ typed: ${typed})` : chips.join(', ');
    },
    write: async (f, val) => {
      const inp = f.el as HTMLInputElement;
      const before = tagChips(inp);
      const seen = new Set(before.map((c) => c.toLowerCase()));
      const items: string[] = [];
      for (const raw of val.split(/\s*[,;\n]\s*/)) {
        const item = raw.trim();
        if (item && !seen.has(item.toLowerCase())) {
          seen.add(item.toLowerCase());
          items.push(item);
        }
      }
      let commitKey = 'Enter'; // a script-made Enter never submits a form
      for (const [i, item] of items.entries()) {
        focusEl(inp);
        setNativeValue(inp, item);
        emitKeys(inp, commitKey);
        await sleep(30);
        if (i === 0 && tagChips(inp).length === before.length) {
          // Some boxes make a chip on a comma instead.
          emitKeys(inp, ',');
          await sleep(30);
          if (tagChips(inp).length > before.length) commitKey = ',';
          else {
            // Neither made a chip: it's an ordinary text box after all.
            setNativeValue(inp, val);
            inp.dispatchEvent(new Event('blur', { bubbles: true }));
            await sleep(120);
            return;
          }
        }
      }
      // Let the site's own checks run (limits, duplicates, validation on blur), then compare the chips with
      // what was asked for: the old chips plus every new item. Never with the chips themselves.
      inp.dispatchEvent(new Event('blur', { bubbles: true }));
      await sleep(150);
      return [...before, ...items].join(', ');
    },
  },
  {
    id: 'input',
    score: () => 50,
    read: (f) => norm((f.el as HTMLInputElement).value),
    write: async (f, val) => {
      const inp = f.el as HTMLInputElement | HTMLTextAreaElement;
      let targetVal = val;
      if (f.phoneCountryEl) {
        const raw = val.trim();
        const knownDial = dialCodeForCountry(f.phoneCountryName);
        const sepMatch = /^(\+\d{1,3})[\s-]+(.+)$/.exec(raw);
        if (sepMatch) {
          await applyPhoneCountry(f.phoneCountryEl, sepMatch[1]!, f.phoneCountryName);
          targetVal = sepMatch[2]!;
        } else if (knownDial && raw.startsWith(knownDial) && raw.slice(knownDial.length).replace(/\D/g, '').length >= 7) {
          await applyPhoneCountry(f.phoneCountryEl, knownDial, f.phoneCountryName);
          targetVal = raw.slice(knownDial.length).replace(/^[\s\-()]+/, '');
        } else {
          const dialDigits = knownDial.replace(/^\+/, '');
          const digitsOnly = raw.replace(/\D/g, '');
          if (dialDigits === '1' && digitsOnly.length === 11 && digitsOnly.startsWith('1')) {
            await applyPhoneCountry(f.phoneCountryEl, '+1', f.phoneCountryName);
            targetVal = raw.replace(/^1[\s\-]?/, '');
          }
        }
      }
      if (inp.maxLength > 0 && targetVal.length > inp.maxLength && (inp.type === 'tel' || /\b(phone|mobile|cell)/i.test(f.ir.label.split(' | ')[0]!))) {
        // A phone box with room for the digits only.
        const digits = targetVal.replace(/\D/g, '');
        const plus = targetVal.trim().startsWith('+');
        const forms = [plus ? `+${digits}` : digits, ...(/^1\d{10}$/.test(digits) ? [digits.slice(1)] : [])];
        targetVal = forms.find((x) => x.length >= 7 && x.length <= inp.maxLength) ?? targetVal;
      }
      if (inp.maxLength > 0 && targetVal.length > inp.maxLength) {
        throw new NoMatchError(`Too long for this box (${targetVal.length} chars, max ${inp.maxLength})`);
      }
      if (inp instanceof HTMLInputElement && (inp.type === 'range' || inp.type === 'number')) {
        // "$120,000" or "120k" -> 120000; sliders then snap to their step.
        const n = numberFor(f, targetVal);
        if (n === null) throw new NoMatchError(`"${targetVal}" is not a number`);
        focusEl(inp);
        setNativeValue(inp, String(n));
        inp.dispatchEvent(new Event('blur', { bubbles: true }));
        return inp.value;
      }
      focusEl(inp);
      setNativeValue(inp, targetVal);
      const box = inp instanceof HTMLInputElement ? suggestBox(inp) : null;
      const picked = box && (await pickSuggestion(inp as HTMLInputElement, box, targetVal));
      if (picked) return picked;
      inp.dispatchEvent(new Event('blur', { bubbles: true }));
      if (box) {
        // Nothing fitted: say so if the site emptied the box, rather than type it in again.
        await sleep(200);
        return targetVal;
      }
      if (valuesEquivalent(norm(inp.value), targetVal, 'input')) return targetVal;
      await sleep(10);
      if (valuesEquivalent(norm(inp.value), targetVal, 'input')) return targetVal;

      // Fallback if framework intercepts paste/beforeinput instead of .value
      focusEl(inp);
      tryPaste(inp, targetVal);
      tryBeforeInput(inp, targetVal, 'insertText');
      inp.dispatchEvent(new Event('blur', { bubbles: true }));
      return targetVal;
    },
  },
];

function pickDriver(f: SensedField, ruleType?: Rule['type']): Driver {
  let best = DRIVERS[DRIVERS.length - 1]!;
  let bestScore = -1;
  for (const d of DRIVERS) {
    const s = d.score(f, ruleType);
    if (s > bestScore) {
      bestScore = s;
      best = d;
    }
  }
  return best;
}

function equivalentExpected(actual: string, target: string, kind: FieldKind, ruleType?: Rule['type']): boolean {
  if (valuesEquivalent(actual, target, kind)) return true;
  if ((kind === 'date' || ruleType === 'date') && /^\d{4}-\d{2}-\d{2}$/.test(target)) {
    const [y, m, d] = target.split('-');
    return [`${d}/${m}/${y}`, `${m}/${d}/${y}`, target].includes(norm(actual));
  }
  if (kind === 'choice') {
    const a = norm(actual).toLowerCase();
    const t = norm(target).toLowerCase();
    if (a === t || containsWord(a, t)) return true;
    const parts = t.split(/\s*,\s*/).filter(Boolean);
    return parts.length > 1 && parts.every((p) => containsWord(a, p));
  }
  if (kind === 'combo' || kind === 'select') {
    const a = norm(actual).toLowerCase();
    const t = norm(target);
    if (!t) return false;
    return (
      a === t.toLowerCase() ||
      new RegExp(`^${escapeRe(t)}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(a) ||
      containsWord(a, t)
    );
  }
  // Masked inputs (phone numbers) reformat what was typed; the same digits count as a match.
  if (/^[\d\s()+.-]+$/.test(target)) {
    const da = actual.replace(/\D/g, '');
    const dt = target.replace(/\D/g, '');
    if (dt.length >= 7 && (da === dt || (da.length >= 7 && dt.endsWith(da)))) return true;
  }
  return false;
}

export async function applyDriver(
  f: SensedField,
  value: string,
  ruleType?: Rule['type']
): Promise<DriverResult> {
  noteDriverWrite();
  const driver = pickDriver(f, ruleType);
  try {
    const shown = await driver.write(f, value);
    noteDriverWrite();
    const target = typeof shown === 'string' ? shown : value;
    const same = (a: string) =>
      equivalentExpected(a, target, f.ir.kind, ruleType) || equivalentExpected(a, value, f.ir.kind, ruleType);
    let actual = driver.read(f);
    let ok = same(actual);
    if (!ok) {
      await sleep(15);
      actual = driver.read(f);
      ok = same(actual);
    }
    // A date picker that made another date of it: a wrong date must not stay behind.
    if (!ok && driver.id === 'date' && actual) setNativeValue(f.el as HTMLInputElement, '');
    return ok
      ? { ok: true, driver: driver.id, actual }
      : {
          ok: false,
          driver: driver.id,
          actual,
          reason: `Readback mismatch (wanted "${value}", got "${actual}")`,
        };
  } catch (err) {
    let actual = '';
    try {
      actual = driver.read(f);
    } catch {
      /* element may have been detached by the page */
    }
    return {
      ok: false,
      driver: driver.id,
      actual,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
