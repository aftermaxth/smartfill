import { comboDisplayValue, isBoxVisible, looksLikeTagInput, MATH_WRAPPER_SEL, noteDriverWrite, queryAllDeep, tagChips, type SensedField } from './sense.ts';
import { norm, SUBMIT_CTA_RE, valuesEquivalent } from './shared.ts';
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

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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
  if (el instanceof HTMLElement) el.focus({ preventScroll: true });
}

function waitForOptions(want: string, timeoutMs = 700): Promise<Element | null> {
  const match = (): Element | null => {
    const opts = queryAllDeep(
      '[role="option"], [role="menuitem"], [class*="option"], [data-option]'
    ).filter(isBoxVisible);
    const w = norm(want).toLowerCase();
    return (
      opts.find((o) => norm(o.textContent).toLowerCase() === w) ??
      opts.find((o) => norm(o.textContent).toLowerCase().includes(w)) ??
      null
    );
  };

  const immediate = match();
  if (immediate) return Promise.resolve(immediate);

  return new Promise((resolve) => {
    let done = false;
    const finish = (hit: Element | null) => {
      if (done) return;
      done = true;
      obs.disconnect();
      clearTimeout(timer);
      resolve(hit);
    };
    const obs = new MutationObserver(() => {
      const hit = match();
      if (hit) finish(hit);
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
    const timer = setTimeout(() => finish(match()), timeoutMs);
  });
}

/** Thrown when there is nothing to pick, so applyDriver can fail without readback retries. */
class NoMatchError extends Error {}

function choiceTexts(m: Element): string[] {
  return [
    m.closest('label')?.textContent,
    (m as HTMLInputElement).value,
    m.getAttribute('aria-label'),
    m.textContent,
  ]
    .map((t) => norm(t).toLowerCase())
    .filter(Boolean);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Case-insensitive whole-word containment ("no" is in "no, thanks" but not in "not sure"). */
export function containsWord(hay: string, needle: string): boolean {
  if (!needle) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(needle)}($|[^\\p{L}\\p{N}])`, 'iu').test(hay);
}

function parseNumber(val: string): number | null {
  const t = norm(val).toLowerCase().replace(/[,\s$€£]/g, '');
  const m = t.match(/^(-?\d+(?:\.\d+)?)(k)?/);
  if (!m) return null;
  return Number(m[1]) * (m[2] ? 1000 : 1);
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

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
      const trigger = f.el;
      const inner = (trigger.matches('input') ? trigger : trigger.querySelector('input')) as HTMLInputElement | null;
      focusEl(inner ?? trigger);
      if (inner) {
        setNativeValue(inner, val);
        if (!queryAllDeep('[role="option"], [role="menuitem"]').some(isBoxVisible)) {
          emitKeys(inner, 'ArrowDown');
        }
      } else {
        (trigger as HTMLElement).click?.();
        emitKeys(trigger, 'ArrowDown');
      }
      const hit = await waitForOptions(val);
      if (hit) {
        hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        (hit as HTMLElement).click?.();
        await sleep(20);
      } else if (inner) {
        emitKeys(inner, 'Enter');
      }
    },
  },
  {
    id: 'spin',
    score: (f) => (f.ir.kind === 'spin' ? 88 : 0),
    read: (f) => norm((f.el as HTMLInputElement).value ?? f.el.getAttribute('aria-valuenow')),
    write: async (f, val) => {
      const n = parseNumber(val);
      if (n === null) throw new NoMatchError(`"${val}" is not a number`);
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
      const opt =
        [...sel.options].find((o) => norm(o.text).toLowerCase() === want || o.value.toLowerCase() === want) ??
        [...sel.options].find((o) => norm(o.text).toLowerCase().includes(want));
      if (!opt) throw new NoMatchError(`No option matches "${val}"`);
      focusEl(sel);
      setNativeValue(sel, opt.value);
      sel.dispatchEvent(new Event('blur', { bubbles: true }));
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
          (m) => (m as HTMLInputElement).checked || m.getAttribute('aria-checked') === 'true'
        );
        if (!hits.length) return '';
        const labels = hits
          .map((m) => norm(m.closest('label')?.textContent || m.getAttribute('aria-label') || (m as HTMLInputElement).value || m.textContent))
          .filter(Boolean);
        return isCheckboxGroup ? labels.join(', ') : labels[0] ?? '';
      }
      const checked = (f.el as HTMLInputElement).checked || f.el.getAttribute('aria-checked') === 'true';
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
        const cur = (f.el as HTMLInputElement).checked || f.el.getAttribute('aria-checked') === 'true';
        if (cur !== yes) safeClick(f.el as HTMLElement);
        return;
      }
      const isCheckboxGroup =
        members.length > 1 &&
        members.every((m) => (m as HTMLInputElement).type === 'checkbox' || m.getAttribute('role') === 'checkbox');
      // Prefer an exact option, then a whole-word match, so "No" never picks "Not applicable".
      const texts = members.map((m) => choiceTexts(m));
      const findMember = (q: string) => {
        const exact = texts.findIndex((ts) => ts.includes(q));
        if (exact >= 0) return members[exact]!;
        const word = texts.findIndex((ts) => ts.some((t) => containsWord(t, q)));
        return word >= 0 ? members[word]! : null;
      };
      const singleHit = findMember(want);
      if (singleHit) {
        if (isCheckboxGroup) {
          for (const m of members) {
            const cur = (m as HTMLInputElement).checked || m.getAttribute('aria-checked') === 'true';
            if (cur !== (m === singleHit)) safeClick(m as HTMLElement);
          }
          return norm(singleHit.closest('label')?.textContent || singleHit.getAttribute('aria-label') || (singleHit as HTMLInputElement).value || singleHit.textContent);
        }
        const already = (singleHit as HTMLInputElement).checked || singleHit.getAttribute('aria-checked') === 'true';
        if (!already) safeClick(singleHit as HTMLElement);
        return;
      }
      if (isCheckboxGroup) {
        const rawParts = /[;\n]/.test(val)
          ? val.split(/\s*[;\n]\s*/)
          : val.split(/\s*,\s*/);
        const parts = rawParts.map((p) => norm(p).toLowerCase()).filter(Boolean);
        const hits = parts.length > 1 ? parts.map((p) => findMember(p)) : [];
        if (hits.length > 1 && hits.every(Boolean)) {
          const pickedSet = new Set(hits as Element[]);
          for (const m of members) {
            const cur = (m as HTMLInputElement).checked || m.getAttribute('aria-checked') === 'true';
            if (cur !== pickedSet.has(m)) safeClick(m as HTMLElement);
          }
          return [...pickedSet]
            .map((m) => norm(m.closest('label')?.textContent || m.getAttribute('aria-label') || (m as HTMLInputElement).value || m.textContent))
            .join(', ');
        }
      }
      throw new NoMatchError(`No option matches "${val}"`);
    },
  },
  {
    id: 'date',
    score: (f, rt) => (f.ir.kind === 'date' || rt === 'date' ? 75 : 0),
    read: (f) => norm((f.el as HTMLInputElement).value),
    write: async (f, val) => {
      const inp = f.el as HTMLInputElement;
      focusEl(inp);
      let formatted = val;
      if (inp.type !== 'date' && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
        const [y, m, d] = val.split('-');
        const ph = (inp.placeholder || '').toLowerCase();
        formatted = ph.startsWith('dd') ? `${d}/${m}/${y}` : ph.startsWith('yyyy') ? val : `${m}/${d}/${y}`;
      }
      setNativeValue(inp, formatted);
      inp.dispatchEvent(new Event('blur', { bubbles: true }));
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
      return chips.length ? chips.join(', ') : norm(inp.value);
    },
    write: async (f, val) => {
      const inp = f.el as HTMLInputElement;
      const items = val.split(/\s*[,;\n]\s*/).map((s) => s.trim()).filter(Boolean);
      const before = tagChips(inp).length;
      for (const [i, item] of items.entries()) {
        focusEl(inp);
        setNativeValue(inp, item);
        emitKeys(inp, 'Enter'); // a script-made Enter never submits a form
        await sleep(30);
        if (i === 0 && tagChips(inp).length === before) {
          // Enter didn't make a chip: it's an ordinary text box after all.
          setNativeValue(inp, val);
          inp.dispatchEvent(new Event('blur', { bubbles: true }));
          return;
        }
      }
      return tagChips(inp).join(', ');
    },
  },
  {
    id: 'input',
    score: () => 50,
    read: (f) => norm((f.el as HTMLInputElement).value),
    write: async (f, val) => {
      const inp = f.el as HTMLInputElement | HTMLTextAreaElement;
      if (inp instanceof HTMLInputElement && (inp.type === 'range' || inp.type === 'number')) {
        // "$120,000" or "120k" -> 120000; sliders then snap to their step.
        const n = parseNumber(val);
        if (n === null) throw new NoMatchError(`"${val}" is not a number`);
        focusEl(inp);
        setNativeValue(inp, String(n));
        inp.dispatchEvent(new Event('blur', { bubbles: true }));
        return inp.value;
      }
      focusEl(inp);
      setNativeValue(inp, val);
      inp.dispatchEvent(new Event('blur', { bubbles: true }));
      if (valuesEquivalent(norm(inp.value), val, 'input')) return;
      await sleep(10);
      if (valuesEquivalent(norm(inp.value), val, 'input')) return;

      // Fallback if framework intercepts paste/beforeinput instead of .value
      focusEl(inp);
      tryPaste(inp, val);
      tryBeforeInput(inp, val, 'insertText');
      inp.dispatchEvent(new Event('blur', { bubbles: true }));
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
    return a === t || containsWord(a, t);
  }
  if (kind === 'combo' || kind === 'select') {
    return norm(actual).toLowerCase().includes(norm(target).toLowerCase());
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
