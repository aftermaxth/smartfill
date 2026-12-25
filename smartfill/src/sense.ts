import { nap, HINT_ONLY_RE, cleanText, ctaRole, isNameTitle, isSearchedList, norm, PROTECTED_RE, sendsForm, signatureOf, SUBMIT_CTA_RE } from './shared.ts';
import type { CtaState, FieldIR, FieldKind, ScanSnapshot } from './types.ts';

export const MATH_WRAPPER_SEL =
  'math-field, .mq-editable-field, .mathquill-editable, [data-math-editor], [data-math-field], [class*="math-input"], [class*="equation-editor"], [class*="mathquill"]';

const CONTROL_SEL =
  `${MATH_WRAPPER_SEL}, input, textarea, select, [contenteditable], [role="textbox"], [role="combobox"], [role="radiogroup"], [role="radio"], [role="checkbox"], [role="switch"], [role="spinbutton"]`;
/** Things that count as "a separate question" when deciding how far nearby text belongs to a field. */
const QUESTION_CONTROL_SEL =
  'input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea, select, [contenteditable="true"], [role="combobox"], [role="radiogroup"], [role="switch"], [role="spinbutton"], [role="textbox"]';
const DIALOG_SEL = '[role="dialog"], dialog[open], [aria-modal="true"]';
const BUTTON_SEL = 'button, [role="button"], input[type="submit"], input[type="button"]';
const ANY_INTEREST_SEL = `${CONTROL_SEL}, ${DIALOG_SEL}, ${BUTTON_SEL}`;

/** contains() that also crosses shadow-root boundaries (host -> shadow tree). */
function composedContains(ancestor: Element, node: Element): boolean {
  let cur: Node | null = node;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parentNode ?? (cur instanceof ShadowRoot ? cur.host : null);
  }
  return false;
}

const AFFIX_CONTROL_SEL = 'input:not([type="hidden"]), textarea, select, [role="combobox"], [role="radiogroup"]';
const PROXY_CONTROL_SEL = 'input:not([type="hidden"]), textarea, select';

// Per-scan cache: neighbouring fields ask about the same ancestors many times.
let controlCounts: Map<string, WeakMap<Element, number>> | null = null;
function countControls(el: Element, sel: string): number {
  if (!controlCounts) return el.querySelectorAll(sel).length;
  let m = controlCounts.get(sel);
  if (!m) controlCounts.set(sel, (m = new WeakMap()));
  let n = m.get(el);
  if (n === undefined) m.set(el, (n = el.querySelectorAll(sel).length));
  return n;
}

function rescueHiddenProxyWrapper(el: Element): Element | null {
  if (el.closest('.select__container, .select__control, [class*="react-select"]')) return null;
  let cur: Element | null = el.parentElement;
  for (let i = 0; i < 4 && cur && !cur.matches('form, body, html, section, article, main'); i++) {
    const controls = countControls(cur, PROXY_CONTROL_SEL);
    if (controls > 1) break;
    if (isBoxVisible(cur)) {
      const r = cur.getBoundingClientRect();
      if (r.width >= 20 && r.width <= 700 && r.height >= 14 && r.height <= 220) {
        return cur;
      }
    }
    cur = cur.parentElement;
  }
  return null;
}

function rescueHiddenFileWrapper(el: HTMLInputElement): Element | null {
  let cur: Element | null = el.parentElement;
  for (let i = 0; i < 5 && cur && !cur.matches('form, body, html, section, article, main'); i++) {
    const nonFile = cur.querySelectorAll(
      'input:not([type="hidden"]):not([type="file"]), textarea, select, [role="combobox"], [role="radiogroup"]'
    ).length;
    const files = cur.querySelectorAll('input[type="file"]').length;
    if (nonFile > 0 || files > 1) break;
    if (isBoxVisible(cur)) {
      const r = cur.getBoundingClientRect();
      if (r.width >= 20 && r.width <= 960 && r.height >= 14 && r.height <= 360) {
        return cur;
      }
    }
    cur = cur.parentElement;
  }
  return null;
}

function reactSelectBox(el: Element): Element | null {
  return (
    el.closest('.select__container, .select__control, [class*="react-select"]') ??
    (el.matches('.select__input, [id^="react-select-"][id$="-input"]') ? el.parentElement?.parentElement ?? null : null)
  );
}

function findIntlTelGroup(
  el: Element
): { box: Element; telEl: HTMLInputElement; countryEl?: Element; extras: Element[] } | null {
  const explicit = el.closest('.iti, .intl-tel-input, [class*="intl-tel"], .phone, .phone-input, .phone-field');
  if (explicit) {
    const tels = [...explicit.querySelectorAll('input[type="tel"], input[autocomplete="tel"]')].filter(
      (x) => isBoxVisible(x) && !(x as HTMLInputElement).disabled && !(x as HTMLInputElement).readOnly
    ) as HTMLInputElement[];
    if (tels.length !== 1) return null;
    const telEl = tels[0]!;
    const extras = [
      ...explicit.querySelectorAll('input:not([type="hidden"]), select, [role="combobox"], [aria-haspopup="listbox"]'),
    ];
    const countryEl = extras.find(
      (c) => c !== telEl && c.matches('[role="combobox"], [aria-haspopup="listbox"], select')
    );
    return { box: explicit, telEl, countryEl, extras };
  }
  const row = el.closest('.q, .field, .form-group');
  if (!row || row.matches('form, section, article, main, body')) return null;
  const tels = [...row.querySelectorAll('input[type="tel"], input[autocomplete="tel"]')].filter(
    (x) => isBoxVisible(x) && !(x as HTMLInputElement).disabled && !(x as HTMLInputElement).readOnly
  ) as HTMLInputElement[];
  if (tels.length !== 1) return null;
  const telEl = tels[0]!;
  const extras = [
    ...row.querySelectorAll('input:not([type="hidden"]), select, [role="combobox"], [aria-haspopup="listbox"]'),
  ];
  if (extras.length < 2 || extras.length > 4) return null;
  const isDialOrSearch = (c: Element) =>
    c === telEl ||
    /country\s*code|dial|calling|phone\s*country|selected\s*country|\+\d+/i.test(
      `${c.getAttribute('aria-label') ?? ''} ${typeof c.className === 'string' ? c.className : ''} ${norm(c.textContent)}`
    ) ||
    (c instanceof HTMLInputElement && !c.id && !c.name);
  if (!extras.every(isDialOrSearch)) return null;
  const countryEl = extras.find(
    (c) => c !== telEl && c.matches('[role="combobox"], [aria-haspopup="listbox"], select')
  );
  return { box: row, telEl, countryEl, extras };
}

const NON_CHECKBOX_CONTROL_SEL =
  'input:not([type="checkbox"]):not([type="hidden"]), textarea, select, [role="combobox"], [role="radio"], [role="radiogroup"]';

function findCheckboxGroup(el: Element): { container: Element; members: Element[] } | null {
  const isCheckedBox = (c: Element) =>
    isBoxVisible(c) &&
    !(c as HTMLInputElement).disabled &&
    c.getAttribute('aria-disabled') !== 'true';
  const groupBox = el.closest('[role="group"], fieldset');
  if (groupBox && isBoxVisible(groupBox) && groupBox.querySelectorAll(NON_CHECKBOX_CONTROL_SEL).length === 0) {
    const members = [...groupBox.querySelectorAll('input[type="checkbox"], [role="checkbox"]')].filter(isCheckedBox);
    if (members.length >= 2) return { container: groupBox, members };
  }
  const rootNode = el.getRootNode() as Document | ShadowRoot;
  if (el instanceof HTMLInputElement && el.type === 'checkbox' && el.name && 'querySelectorAll' in rootNode) {
    const groupScope: Node = el.form ?? rootNode;
    const Q_BOX = 'fieldset, [role="group"], .q, .field, [data-question], [data-part]';
    /** A wrapper around one choice of a list holds nothing but that choice's own label: it is not a question. */
    const wrapsOneChoice = (b: Element, x: Element) =>
      b.querySelectorAll('input, select, textarea').length === 1 &&
      norm(b.textContent) === norm((x.closest('label') ?? (x as HTMLInputElement).labels?.[0])?.textContent);
    const qBoundary = (x: Element) => {
      let b = x.closest(Q_BOX);
      while (b && wrapsOneChoice(b, x)) b = b.parentElement?.closest(Q_BOX) ?? null;
      return b;
    };
    const splitByHeading = (a: Element, b: Element, scope: Node): boolean => {
      const up = (x: Element) => {
        const r: Element[] = [];
        for (let c: Element | null = x; c && c !== scope; c = c.parentElement) r.push(c);
        return r;
      };
      const ca = up(a);
      const cb = up(b);
      let i = ca.length - 1;
      let j = cb.length - 1;
      while (i >= 0 && j >= 0 && ca[i] === cb[j]) { i--; j--; }
      const HEAD = 'h1, h2, h3, h4, h5, h6, legend, [class*="question-title"]';
      return Boolean(ca[i]?.querySelector(HEAD) || cb[j]?.querySelector(HEAD));
    };
    const sameName = [...rootNode.querySelectorAll(`input[type="checkbox"][name="${CSS.escape(el.name)}"]`)].filter(
      // Boxes of two questions can share a name ("Yes" under each of two statements, Ashby): each question keeps its own.
      (c) =>
        ((c as HTMLInputElement).form ?? rootNode) === groupScope &&
        qBoundary(c) === qBoundary(el) &&
        !splitByHeading(c, el, groupScope) &&
        isCheckedBox(c)
    );
    if (sameName.length >= 2) {
      let container = el.closest('fieldset, [role="group"], .q, .field') ?? el.parentElement ?? el;
      // Each choice in a box of its own: the question is around all of them.
      if (container.matches('.q, .field') && wrapsOneChoice(container, el)) {
        while (container.parentElement && !sameName.every((m) => container.contains(m))) container = container.parentElement;
      }
      return { container, members: sameName };
    }
  }
  const qBox = el.closest('.q, .field, [data-question], [data-part]');
  if (qBox && isBoxVisible(qBox) && qBox.querySelectorAll(NON_CHECKBOX_CONTROL_SEL).length === 0) {
    const members = [...qBox.querySelectorAll('input[type="checkbox"], [role="checkbox"]')].filter(isCheckedBox);
    if (members.length >= 2) return { container: qBox, members };
  }
  return null;
}

function sectionHeading(anchor: Element): string {
  let cur: Element | null = anchor.parentElement;
  for (let i = 0; i < 6 && cur && !cur.matches('form, main, body, html'); i++, cur = cur.parentElement) {
    if (cur.hasAttribute('data-step') || /^step\d+$/i.test(cur.id)) continue;
    if (
      !cur.matches(
        'section, [class*="edu"], [class*="education"], [class*="employment"], [class*="work-history"], [class*="experience"]'
      )
    ) {
      continue;
    }
    const aria = norm(cur.getAttribute('aria-label'));
    const h = cur.querySelector(':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6, :scope > legend');
    const heading = aria || norm(h?.textContent);
    if (
      heading &&
      /\b(education|academic|school|university|employment|work\s+history|career\s+history)\b/i.test(heading) &&
      !/questions/i.test(heading)
    ) {
      return heading;
    }
  }
  return '';
}

/** One title over a month list and a year list, by a <label for> the box around both (Ashby education): "Start Date month". */
function datePartTitle(el: Element): string {
  if (!(el instanceof HTMLSelectElement)) return '';
  const root = el.getRootNode() as Document | ShadowRoot;
  let box: Element | null = el.parentElement;
  for (let i = 0; i < 4 && box; i++, box = box.parentElement) {
    const title = box.id ? norm(root.querySelector(`label[for="${CSS.escape(box.id)}"]`)?.textContent) : '';
    if (!title) continue;
    const texts = [...el.options].map((o) => norm(o.text));
    const part = texts.includes('January')
      ? 'month'
      : texts.some((t) => /^(19|20)\d\d$/.test(t))
      ? 'year'
      : texts.filter((t) => /^\d{1,2}$/.test(t)).length >= 28
      ? 'day'
      : '';
    return part && box.querySelectorAll('select').length <= 3 ? `${title.replace(/\s*\*$/, '')} ${part}` : '';
  }
  return '';
}

function singleQuestionHeading(anchor: Element, ownEls: Element[]): string {
  const own = new Set(ownEls);
  let cur: Element | null = anchor.parentElement;
  for (let i = 0; i < 2 && cur && !cur.matches('form, section, article, main, body, [data-question], [data-part], [role="dialog"]'); i++) {
    const others = [...cur.querySelectorAll(QUESTION_CONTROL_SEL)].some(
      (c) => !own.has(c) && !ownEls.some((o) => o.contains(c))
    );
    if (others) break;
    const heading = [...cur.querySelectorAll('.t, label, legend, h1, h2, h3, h4, h5, h6, [class*="label"], [class*="title"]')].find(
      (h) => !anchor.contains(h) && !h.contains(anchor) && norm(h.textContent)
    );
    if (heading) return norm(heading.textContent);
    cur = cur.parentElement;
  }
  return '';
}

/** Is this choice taken? Radio buttons, ARIA choices and pressed Yes / No buttons. */
export const isPicked = (m: Element): boolean =>
  (m as HTMLInputElement).checked === true || m.getAttribute('aria-checked') === 'true' || m.getAttribute('aria-pressed') === 'true';

/** A question answered with a pair of Yes / No buttons (Ashby): those buttons, or null for any other button. */
function yesNoButtons(el: Element): Element[] | null {
  if (!el.matches('button[type="button"][aria-pressed]') || !el.parentElement) return null;
  const pair = [...el.parentElement.children].filter((b) => b.matches('button[type="button"][aria-pressed]'));
  const said = pair.map((b) => norm(b.textContent).toLowerCase());
  return pair.length <= 4 && said.includes('yes') && said.includes('no') ? pair : null;
}

/** What a choice says: its own <label> (around it or by for=), else its aria-label, text or value. */
export function optionLabel(m: Element): string {
  const root = m.getRootNode() as Document | ShadowRoot;
  const own = m.closest('label') ?? (m.id ? root.querySelector?.(`label[for="${CSS.escape(m.id)}"]`) : null);
  return norm(own?.textContent) || norm(m.getAttribute('aria-label')) || norm(m.textContent) || norm((m as HTMLInputElement).value);
}

const TITLE_SEL =
  'label, legend, h1, h2, h3, h4, h5, h6, .t, [class*="label"], [class*="title"], [class*="heading"], [class*="question"], [class*="text"]';

/**
 * The question written above a field or a group of choices, in a box that holds nothing else to answer. Lever and
 * Ashby write it as a plain block or as a <label> tied to nothing, so only its place says what it belongs to.
 */
function titleAbove(ownEls: Element[]): string {
  const first = ownEls[0]!;
  const isOwn = (c: Element) => ownEls.some((o) => o === c || o.contains(c) || c.contains(o));
  let cur: Element | null = first;
  while (cur && !ownEls.every((o) => cur!.contains(o))) cur = cur.parentElement;
  if (cur === first && !cur.matches('fieldset, [role="radiogroup"], [role="group"]')) cur = cur.parentElement;
  for (let i = 0; i < 5 && cur && !cur.matches('form, section, article, main, body, html, [role="dialog"]'); i++, cur = cur.parentElement) {
    if ([...cur.querySelectorAll(QUESTION_CONTROL_SEL)].some((c) => !isOwn(c))) break;
    const title = [...cur.querySelectorAll(TITLE_SEL)].find(
      (h) =>
        !h.contains(first) &&
        Boolean(h.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        !ownEls.some((o) => o.id && (h as HTMLLabelElement).htmlFor === o.id) &&
        !h.closest('button, a, [role="option"]') &&
        isBoxVisible(h) &&
        norm(h.textContent)
    );
    if (title) return norm(title.textContent);
  }
  return '';
}

/** The visible words in a box before its first choice; nothing when the box starts with the choice or the words run long. */
function textBefore(box: Element, first: Element): string {
  const start = first.closest('label') ?? first;
  if (!box.contains(start)) return '';
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  let out = '';
  for (let n = walker.nextNode(); n && n.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING; n = walker.nextNode()) {
    const p = n.parentElement;
    if (p && !p.closest('script, style, button, option') && isBoxVisible(p)) out += ` ${n.textContent}`;
  }
  const words = norm(out);
  return words.length <= 300 ? words : '';
}

const REQ_CLASS_RE = /(?:^|[\s_-])(?:is-)?required(?:$|[\s_-])/i;
const NOT_REQ_CLASS_RE = /(?:^|[\s_-])(?:not|non|un)[\s_-]?required|(?:^|[\s_-])required[\s_-]?(?:note|msg|message|error|hint|text|icon|mark|star)(?:$|[\s_-])/i;
const REQ_WORD_RE = /\brequired\b/i;
const NOT_REQ_WORD_RE = /\b(?:not|never|no longer)\s+required\b/i;
/** A hint that says this box is required, not "Only required if you are a student" or "No degree required". */
const saysRequired = (hint: string): boolean =>
  hint.split(/[.;!\n]|\s[-–—]\s/).some(
    (s) =>
      /^\W*(?:(?:this|the) )?(?:(?:is )?(?:an? )?required(?: (?:field|question|answer))?|(?:field|question|answer|this) is (?:an? )?required\b.*|[\w ]{1,40} is required)\W*$/i.test(s) &&
      !/\b(?:not|no|only|if|when|unless|never)\b/i.test(s)
  ) || /\(\s*required\s*\)/i.test(hint);

function hasRequiredClass(node: Element): boolean {
  const cls = typeof node.className === 'string' ? node.className : '';
  return REQ_CLASS_RE.test(cls) && !NOT_REQ_CLASS_RE.test(cls);
}

/** Required marks shown via Ashby title class, generic required classes, CSS pseudo-elements, aria-describedby, or "(required)" hints. */
function markedRequired(el: Element, humanLabels: string[] = [], prompt = ''): boolean {
  const box = el.closest('.ashby-application-form-field-entry, fieldset');
  if (box?.querySelector('.ashby-application-form-question-title[class*="_required_"]')) return true;
  const root = el.getRootNode() as Document | ShadowRoot;
  const labels: Element[] = [];
  if (el.id && 'querySelector' in root) {
    const l = root.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (l) labels.push(l);
  }
  const wrap = el.closest('label');
  if (wrap) labels.push(wrap);
  const singleBox = el.closest('.field, .q, [data-question], [data-part], fieldset, [role="group"]');
  const ownBox = singleBox && countControls(singleBox, QUESTION_CONTROL_SEL) <= 1 ? singleBox : null;
  if ([el, ...labels, ...(ownBox ? [ownBox] : [])].some(hasRequiredClass)) return true;
  for (const lbl of labels) {
    for (const n of [lbl, ...lbl.querySelectorAll('*')].slice(0, 6)) {
      for (const pseudo of ['::before', '::after']) {
        const c = getComputedStyle(n, pseudo).content;
        if (c && c !== 'none' && c !== 'normal') {
          const t = c.replace(/^["']|["']$/g, '');
          if (/[*✱]/.test(t) || (REQ_WORD_RE.test(t) && !NOT_REQ_WORD_RE.test(t))) return true;
        }
      }
    }
  }
  const desc = el.getAttribute('aria-describedby');
  if (desc && 'getElementById' in root) {
    if (desc.split(/\s+/).some((id) => saysRequired(root.getElementById(id)?.textContent ?? ''))) return true;
  }
  return /\(\s*required\s*\)/i.test([...humanLabels, prompt].join(' '));
}

/** The nearest heading before a field, for a question that only says "Select one" under it. */
function headingBefore(el: Element): string {
  for (let cur: Element | null = el, i = 0; cur && i < 8 && !cur.matches('form, main, body, html'); cur = cur.parentElement, i++) {
    for (let sib = cur.previousElementSibling; sib; sib = sib.previousElementSibling) {
      if (sib.matches('h1, h2, h3, h4, h5, h6') && isBoxVisible(sib) && norm(sib.textContent)) return norm(sib.textContent);
      if (sib.matches(QUESTION_CONTROL_SEL) || sib.querySelector(QUESTION_CONTROL_SEL)) return '';
    }
  }
  return '';
}

export interface SensedField {
  /** The user's country (My info), for a phone question with a list of dialing codes. */
  phoneCountryName?: string;
  ir: FieldIR;
  el: Element;       // primary driver target (wrapper for math/radiogroup)
  anchor: Element;   // visible box for geometry & highlight
  groupEls?: Element[];
  phoneCountryEl?: Element;
}

export interface SenseResult {
  snapshot: ScanSnapshot;
  fields: SensedField[];
  /** The buttons behind snapshot.ctas, same order. */
  ctaEls: Element[];
}

export function walkElements(
  root: Document | ShadowRoot | Element,
  visit: (el: Element) => void
): void {
  const stack: Element[] = [];
  if (root instanceof Document) {
    if (root.documentElement) stack.push(root.documentElement);
  } else if (root instanceof ShadowRoot) {
    for (let i = root.children.length - 1; i >= 0; i--) {
      const c = root.children[i];
      if (c) stack.push(c);
    }
  } else {
    stack.push(root);
  }
  while (stack.length) {
    const el = stack.pop()!;
    visit(el);
    if (el.shadowRoot) {
      for (let i = el.shadowRoot.children.length - 1; i >= 0; i--) {
        const c = el.shadowRoot.children[i];
        if (c) stack.push(c);
      }
    }
    for (let i = el.children.length - 1; i >= 0; i--) {
      const c = el.children[i];
      if (c) stack.push(c);
    }
  }
}

export function queryAllDeep(sel: string, root: Document | ShadowRoot | Element = document): Element[] {
  const out: Element[] = [];
  walkElements(root, (el) => {
    if (el.matches(sel)) out.push(el);
  });
  return out;
}

export function isBoxVisible(el: Element): boolean {
  if (el.closest('[hidden], [inert]')) return false;
  if (el instanceof HTMLElement && typeof el.checkVisibility === 'function') {
    if (!el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) return false;
  } else {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 1 && rect.height > 1;
}

/**
 * Label text for a field, split into what a person would read (label, aria, placeholder,
 * legend) and machine names (name/id). `skipOwnLabel` drops the option's own <label>,
 * which is what radio buttons have; their question lives in the legend or group.
 */
function labelParts(el: Element, skipOwnLabel = false): { human: string[]; machine: string[] } {
  const bits: string[] = [];
  const root = el.getRootNode() as Document | ShadowRoot;
  // A <label> around its field also holds the field's options, buttons and hidden messages: keep the words only.
  const words = (l: Element) => (l.contains(el) && cleanNodeText(l, el, 600)) || (l as HTMLElement).innerText || l.textContent || '';
  if (!skipOwnLabel && el.id && 'querySelector' in root) {
    const lbl =
      root.querySelector(`label[for="${CSS.escape(el.id)}"]`) ??
      // A light-DOM <label slot=...> shown through the shadow root's <slot>.
      (root instanceof ShadowRoot ? root.host.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null);
    if (lbl) bits.push(words(lbl));
  }
  const wrap = skipOwnLabel ? null : el.closest('label');
  if (wrap) bits.push(words(wrap));
  const lb = el.getAttribute('aria-labelledby');
  if (lb && 'getElementById' in root) {
    for (const id of lb.split(/\s+/)) {
      const n = root.getElementById(id);
      if (n) bits.push((n as HTMLElement).innerText || n.textContent || '');
    }
  }
  if (!skipOwnLabel) bits.push(el.getAttribute('aria-label') ?? '', (el as HTMLInputElement).placeholder ?? '');
  const fs = el.closest('fieldset');
  const legend = fs?.querySelector('legend');
  if (legend) bits.push(legend.innerText || legend.textContent || '');
  const grp = el.closest('[role="group"], [role="radiogroup"]');
  if (grp) {
    bits.push(grp.getAttribute('aria-label') ?? '');
    const glb = grp.getAttribute('aria-labelledby');
    if (glb && grp !== el && 'getElementById' in root) {
      for (const id of glb.split(/\s+/)) {
        const n = root.getElementById(id);
        if (n) bits.push((n as HTMLElement).innerText || n.textContent || '');
      }
    }
  }
  const human: string[] = [];
  for (const b of bits.map((x) => norm(x))) if (b && !human.includes(b)) human.push(b);
  const machine = [el.getAttribute('name') ?? '', el.id ?? ''].map((x) => norm(x)).filter((x) => x && !human.includes(x));
  return { human, machine };
}

/**
 * Words only the eye sees around a field: image alt text and CSS ::before / ::after content in its labels, and a
 * short caption in a box that holds only this field. Used only to spot a secret field, never sent anywhere.
 */
function secretHints(el: Element, anchor: Element): string {
  const out: string[] = [];
  const boxes: Element[] = [];
  const root = el.getRootNode() as Document | ShadowRoot;
  if (el.id) {
    const sel = `label[for="${CSS.escape(el.id)}"]`;
    const l = root.querySelector?.(sel) ?? (root instanceof ShadowRoot ? root.host.querySelector(sel) : null);
    if (l) boxes.push(l);
  }
  const own = el.closest('label');
  if (own) boxes.push(own);
  const box = anchor.parentElement;
  if (box && !box.matches('form, body, html') && countControls(box, PROXY_CONTROL_SEL) <= 1) {
    boxes.push(box);
    out.push(cleanNodeText(box, el, 120));
  }
  for (const b of boxes) {
    for (const n of [b, ...b.querySelectorAll('*')].slice(0, 12)) {
      if (n instanceof HTMLImageElement) out.push(n.alt);
      for (const pseudo of ['::before', '::after']) {
        const c = getComputedStyle(n, pseudo).content;
        if (c && c !== 'none' && c !== 'normal') out.push(c.replace(/^["']|["']$/g, ''));
      }
    }
  }
  return out.join(' ');
}

function explicitLabel(el: Element): string {
  const { human, machine } = labelParts(el);
  return [...human, ...machine].join(' | ');
}

const SKIP_TEXT_SEL =
  'script, style, option, button, [role="button"], select, textarea, input, [role="listbox"], .select__menu, .select__placeholder, .select__indicators, .select__single-value, .select__multi-value';

/**
 * Visible-ish text of `el`, skipping controls/buttons, the `exclude` subtree, and labels
 * that belong to other controls. Rejects whole element subtrees instead of calling
 * closest() per text node, and stops early once `maxLen` characters are collected
 * (callers only ever use a bounded prefix or a "> N chars" check).
 */
/** Per-scan cache: prompt and label text walks visit the same elements for neighbouring fields. */
let textHiddenCache: WeakMap<Element, boolean> | null = null;
function textHidden(e: Element): boolean {
  const known = textHiddenCache?.get(e);
  if (known !== undefined) return known;
  let v = Boolean((e as HTMLElement).hidden) || e.hasAttribute('inert');
  if (!v) {
    const cv = (e as unknown as { checkVisibility?: (o: object) => boolean }).checkVisibility;
    v = Boolean(cv && !cv.call(e, { checkOpacity: true, checkVisibilityCSS: true }));
  }
  textHiddenCache?.set(e, v);
  return v;
}

function cleanNodeText(el: Element, exclude?: Element, maxLen = Infinity): string {
  if (el.closest(SKIP_TEXT_SEL)) return '';
  const parts: string[] = [];
  let len = 0;
  const w = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      const e = node as Element;
      if (exclude && e === exclude) return NodeFilter.FILTER_REJECT;
      if (e.matches(SKIP_TEXT_SEL)) return NodeFilter.FILTER_REJECT;
      // Text nobody can see (display:none, hidden, inert, faded to nothing) is not part of the question.
      if (textHidden(e)) return NodeFilter.FILTER_REJECT;
      // Skip other controls' labels, but keep the field's own <label for=...>.
      if (
        exclude &&
        e.tagName === 'LABEL' &&
        !e.contains(exclude) &&
        !((e as HTMLLabelElement).htmlFor && (e as HTMLLabelElement).htmlFor === exclude.id)
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_SKIP;
    },
  });
  let n: Node | null;
  while ((n = w.nextNode())) {
    const t = norm(n.textContent);
    if (!t) continue;
    parts.push(t);
    len += t.length + 1;
    if (len > maxLen) break;
  }
  return norm(parts.join(' '));
}

function spatialAffixes(anchor: Element, fieldRect: DOMRect): { prefix: string; suffix: string } {
  const ownLabel = anchor.closest('label');
  let row: Element | null = ownLabel ?? anchor.parentElement;
  if (!ownLabel) {
    for (let i = 0; i < 3 && row?.parentElement; i++) {
      const parent = row.parentElement;
      const txtLen = norm(row.textContent).length;
      const parentControls = countControls(parent, AFFIX_CONTROL_SEL);
      if (txtLen > 0 && txtLen <= 160 && parentControls <= 1 && !row.matches('form, section, article, main, body')) {
        if (row.matches('p, li, td, tr, .row, [class*="equation"], [class*="input"]')) break;
        row = parent;
      } else {
        break;
      }
    }
  }
  if (!row) return { prefix: '', suffix: '' };

  const left: { x: number; t: string }[] = [];
  const right: { x: number; t: string }[] = [];
  const range = document.createRange();
  const fieldCy = (fieldRect.top + fieldRect.bottom) / 2;
  const band = Math.max(24, fieldRect.height);

  const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = w.nextNode())) {
    const p = node.parentElement;
    if (!p || anchor.contains(p)) continue;
    const lbl = p.closest('label');
    if (lbl && lbl !== ownLabel && !lbl.contains(anchor)) continue;
    // A dropdown's chosen value ("Company website") is an answer, not words around the question.
    if (p.closest('button, [role="button"], select, script, style, [aria-hidden="true"], [role="listbox"], .select__menu, .select__placeholder, .select__indicators, .select__single-value, .select__multi-value')) continue;
    const t = norm(node.textContent);
    if (!t) continue;
    range.selectNodeContents(node);
    const r = range.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const cy = (r.top + r.bottom) / 2;
    if (Math.abs(cy - fieldCy) > band) continue;
    if (r.right <= fieldRect.left + 6 && fieldRect.left - r.right <= 140) {
      left.push({ x: r.left, t });
    } else if (r.left >= fieldRect.right - 6 && r.left - fieldRect.right <= 100) {
      right.push({ x: r.left, t });
    }
  }
  left.sort((a, b) => a.x - b.x);
  right.sort((a, b) => a.x - b.x);
  return {
    prefix: norm(left.map((x) => x.t).join(' ')).slice(-48),
    suffix: norm(right.map((x) => x.t).join(' ')).slice(0, 32),
  };
}

/**
 * Text around a field that describes it. Climbs ancestors but stops before one that also
 * holds a different question, so a section full of questions never lends its words to
 * every field in it ("years" from one question matching the "Skills" box). Only when the
 * field has no text of its own does a shared card (multi-part problem) supply the prompt.
 */
function promptContext(anchor: Element, groupEls?: Element[], hasOwnLabel = false): string {
  let cur: Element | null = anchor.parentElement;
  let best = '';
  let overflowed = false;
  const own = new Set<Element>(groupEls ?? []);
  own.add(anchor);
  anchor.querySelectorAll(QUESTION_CONTROL_SEL).forEach((c) => own.add(c));
  const ownInside = (c: Element) => {
    for (const o of own) if (o === c || o.contains(c)) return true;
    return false;
  };
  for (let i = 0; i < 6 && cur && !cur.matches('body, html'); i++) {
    const isCard = cur.matches('[role="dialog"], section, article, [data-question], [data-part]');
    if (!isCard && cur.matches('form')) break;
    // Stop before an ancestor that also holds other questions. A field with no text of its
    // own may still borrow a shared card's text (multi-part problems), unless it has a label.
    if ((best || hasOwnLabel || !isCard) && countControls(cur, QUESTION_CONTROL_SEL) > own.size) {
      // Cheap count says there may be other questions here; confirm precisely.
      const others = [...cur.querySelectorAll(QUESTION_CONTROL_SEL)].some((c) => !ownInside(c));
      if (others && (!isCard || best || hasOwnLabel)) break;
    }
    // Ancestors only ever hold more text, so once a level passes 800 chars no higher
    // non-card level can become `best`; only a card ancestor still matters.
    if (overflowed && !isCard) {
      cur = cur.parentElement;
      continue;
    }
    // Only a 600-char prefix or a "<= 800 chars" check is ever used, so cap the walk.
    const txt = cleanNodeText(cur, anchor, 801);
    if (txt.length > 800) overflowed = true;
    if (txt.length >= 10 && txt.length <= 800) best = txt;
    if (isCard) {
      if (txt.length >= 8) return txt.slice(0, 600);
      break;
    }
    cur = cur.parentElement;
  }
  return best.slice(0, 600);
}

function detectKind(el: Element): FieldKind {
  if (el.matches(MATH_WRAPPER_SEL)) return 'math';
  if (el instanceof HTMLInputElement && el.type === 'file') return 'file';
  if (el.getAttribute('role') === 'spinbutton') return 'spin';
  if (el.getAttribute('role') === 'switch') return 'choice';
  if (el.getAttribute('role') === 'combobox' || el.getAttribute('aria-haspopup') === 'listbox') {
    return 'combo';
  }
  if (el.tagName === 'SELECT') return 'select';
  if (
    el instanceof HTMLInputElement &&
    (el.type === 'radio' || el.type === 'checkbox')
  ) {
    return 'choice';
  }
  if (el.matches('[role="radiogroup"], [role="radio"], [role="checkbox"]')) return 'choice';
  if (el instanceof HTMLInputElement && (el.type === 'date' || el.type === 'month' || isDatePicker(el))) return 'date';
  if ((el as HTMLElement).isContentEditable || el.getAttribute('role') === 'textbox') return 'editable';
  return 'input';
}

/** A text box with a calendar behind it: it turns anything but a whole date into a date of its own choosing ("2029" into 12/31/2028). */
function isDatePicker(el: HTMLInputElement): boolean {
  if (el.type !== 'text' || /\bto\b|[-–]\s*(mm|dd|end)/i.test(el.placeholder)) return false;
  return Boolean(el.closest('.react-datepicker__input-container')) || /^((pick|select|choose) (a )?date|mm\s*[/.-]\s*dd\s*[/.-]\s*yyyy|dd\s*[/.-]\s*mm\s*[/.-]\s*yyyy|mm\s*[/.-]\s*yyyy)\b/i.test(el.placeholder.trim());
}

/** An empty-valued first option ("Month", "Select...", "--") or a disabled one is a placeholder, not a choice. */
function isPlaceholderOption(o: HTMLOptionElement, index: number): boolean {
  if (o.disabled) return true;
  if (index !== 0) return false;
  return o.getAttribute('value') === '' || (!o.getAttribute('value') && /^(choose|select|pick|--+|none|loading)\b/i.test(norm(o.textContent)));
}

/**
 * A search box that keeps what was picked in a hidden input next to it (Lever's city). A resume attached later
 * empties the hidden one while the box still shows the city: the site would receive nothing.
 */
const pickWasLost = (el: Element): boolean => {
  const kept = el.nextElementSibling;
  return el instanceof HTMLInputElement && kept instanceof HTMLInputElement && kept.type === 'hidden' && !kept.value && /selected|picked/i.test(`${kept.id} ${kept.name}`);
};

function readInitialValue(el: Element, kind: FieldKind, groupEls?: Element[]): string {
  if (kind === 'math') {
    const disp = el.querySelector('.mq-root-block, [data-math-display]');
    if (disp) return norm(disp.textContent);
    const proxy = el.querySelector('textarea, input, [contenteditable]');
    if (proxy) return norm((proxy as HTMLInputElement).value ?? proxy.textContent);
    return norm((el as HTMLInputElement).value ?? el.textContent);
  }
  if (kind === 'choice') {
    const members = groupEls ?? [el];
    if (members.length > 1 || el.getAttribute('role') === 'radiogroup' || (el as HTMLInputElement).type === 'radio') {
      const isCheckboxGroup =
        members.length > 1 &&
        members.every((m) => (m as HTMLInputElement).type === 'checkbox' || m.getAttribute('role') === 'checkbox');
      const checked = members.filter(
        (m) => isPicked(m)
      );
      if (!checked.length) return '';
      const labels = checked
        .map(optionLabel)
        .filter(Boolean);
      return isCheckboxGroup ? labels.join(', ') : labels[0] ?? '';
    }
    const isChecked = isPicked(el);
    return isChecked ? 'true' : '';
  }
  if (kind === 'file') return (el as HTMLInputElement).files?.length ? 'attached' : '';
  if (kind === 'spin') {
    const v = norm((el as HTMLInputElement).value ?? el.getAttribute('aria-valuenow'));
    const min = el.getAttribute('aria-valuemin') ?? (el as HTMLInputElement).min ?? '';
    return v === '' || v === norm(min) ? '' : v;
  }
  if (kind === 'combo') {
    const inner = (el.matches('input') ? el : el.querySelector('input')) as HTMLInputElement | null;
    if (inner) return norm(inner.value) || comboDisplayValue(el);
    const rsShown = el.closest('.select__control') ? comboDisplayValue(el) : '';
    if (rsShown) return rsShown;
    if (el.closest('.select__control') && el.querySelector('.select__placeholder')) return '';
    const txt = norm(el.textContent);
    const ph = norm(el.getAttribute('placeholder') || el.getAttribute('data-placeholder'));
    if (!txt || txt === ph || /^(choose|select|pick|--+|none)\b/i.test(txt)) return '';
    return txt;
  }
  if (kind === 'select') {
    const sel = el as HTMLSelectElement;
    const opt = sel.selectedOptions[0];
    const txt = norm(opt?.textContent);
    if (!opt || isPlaceholderOption(opt, sel.selectedIndex)) {
      return '';
    }
    return txt || sel.value || '';
  }
  if (kind === 'editable') return norm(el.textContent);
  // A slider always has some value; only count it as answered once it moved off its default.
  if (el instanceof HTMLInputElement && el.type === 'range' && el.value === (el.getAttribute('value') ?? el.min)) return '';
  // A tag box ("press Enter after each"): its answer is the chips, not the empty box.
  if (el instanceof HTMLInputElement && !el.value.trim()) {
    const chips = tagChips(el);
    if (chips.length) return chips.join(', ');
  }
  if (pickWasLost(el)) return '';
  if ('value' in el) return String((el as HTMLInputElement).value ?? '');
  return norm(el.textContent);
}

const CHIP_CLASS_RE = /(^|[\s_-])(chips?|tags?|tokens?|pills?)($|[\s_-])/i;

/** The chips already made next to a tag box ("Python", "ROS"), without their remove "×". */
export function tagChips(inp: HTMLInputElement): string[] {
  const box = inp.parentElement;
  if (!box) return [];
  return [...box.children]
    .filter((c) => c !== inp && !c.contains(inp) && CHIP_CLASS_RE.test(c.getAttribute('class') ?? ''))
    .map((c) => norm(c.textContent).replace(/\s*[×✕✖]$/, ''))
    .filter(Boolean);
}

/** A text box that turns each entry into a chip when Enter is pressed. */
export function looksLikeTagInput(el: Element, labelText: string): boolean {
  if (!(el instanceof HTMLInputElement) || !/^(text|search)?$/.test(el.getAttribute('type') ?? '')) return false;
  if (/press enter|enter after each|hit enter|\btags?\b/i.test(`${labelText} ${el.placeholder}`)) return true;
  const box = el.parentElement;
  return !!box && (CHIP_CLASS_RE.test(box.getAttribute('class') ?? '') || tagChips(el).length > 0);
}

/**
 * What a custom dropdown shows as its chosen value when its text box is empty
 * (react-select and friends clear the input and render the choice in a sibling).
 */
/** A dropdown that keeps several choices as chips (react-select isMulti, aria-multiselectable). */
export function isMultiCombo(el: Element): boolean {
  if (el.closest('[aria-multiselectable="true"]')) return true;
  const box = el.closest('.select__container, .select__control, [class*="react-select"]');
  return Boolean(box?.querySelector('[class*="value-container--is-multi"], [class*="multi-value"]'));
}

const MULTI_LABEL_SEL = '[class*="multi-value__label"], [class*="multiValue__label"], [class*="multiValueLabel"]';

export function comboDisplayValue(el: Element): string {
  // Several chosen values (chips): all of them, in order.
  const multiBox = el.closest('.select__container, .select__control, [class*="react-select"]');
  if (multiBox) {
    const chips = [...multiBox.querySelectorAll(MULTI_LABEL_SEL)].map((c) => norm(c.textContent)).filter(Boolean);
    if (chips.length) return chips.join(', ');
  }
  const SHOWN =
    '[class*="single-value"], [class*="singleValue"], [class*="selected-value"], [class*="selectedValue"], [class*="value-label"]';
  // Look a few levels up for the widget's "chosen value" element.
  let host: Element | null = el.parentElement;
  for (let i = 0; i < 4 && host && !host.matches('form, body'); i++, host = host.parentElement) {
    const shown = host.querySelector(SHOWN) as HTMLElement | null;
    if (!shown) continue;
    const t = shown.hidden ? '' : norm(shown.textContent);
    return /^(choose|select|pick|--+|none)\b/i.test(t) ? '' : t;
  }
  return '';
}

const MAX_OPTIONS = 200;
const COMBO_OPTION_SEL = '[role="option"], [role="menuitem"], [data-option], .select__option';

/** A dropdown that showed no options (options load as you type) is not opened again for a while. */
const EMPTY_PROBE_RETRY_MS = 10000;
const comboOptionCache = new WeakMap<Element, { options: string[]; optionsComplete?: boolean; at: number }>();
let lastDriverWriteAt = 0;

export function noteDriverWrite(): void {
  lastDriverWriteAt = performance.now();
}

export function controlledOptionRoots(el: Element, anchor: Element, inputTarget: Element | null): Element[] {
  const rootNode = el.getRootNode() as Document | ShadowRoot;
  if (!('getElementById' in rootNode)) return [];
  const ids = new Set<string>();
  for (const node of [el, anchor, inputTarget]) {
    if (!node) continue;
    for (const attr of ['aria-controls', 'aria-owns']) {
      const v = node.getAttribute(attr);
      if (v) for (const id of v.split(/\s+/)) if (id) ids.add(id);
    }
  }
  const out: Element[] = [];
  for (const id of ids) {
    const target = rootNode.getElementById(id);
    if (target && isBoxVisible(target)) out.push(target);
  }
  return out;
}

function extractUniqueOptionTexts(els: Element[]): string[] {
  const visible = els.filter(isBoxVisible);
  const topLevel = visible.filter((o) => !visible.some((other) => other !== o && other.contains(o)));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const o of topLevel) {
    const t = norm(o.textContent);
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

export function listScroller(opts: Element[]): HTMLElement | null {
  if (!opts.length) return null;
  for (let cur = opts[0]!.parentElement, i = 0; cur && i < 4; cur = cur.parentElement, i++) {
    if (cur instanceof HTMLElement && cur.scrollHeight > cur.clientHeight + 40 && /(auto|scroll)/.test(getComputedStyle(cur).overflowY)) {
      return cur;
    }
  }
  return null;
}

export function isVirtualizedOptions(opts: Element[]): boolean {
  if (opts.length < 2) return false;
  if (opts.some((o) => { const n = Number(o.getAttribute('aria-setsize')); return Number.isFinite(n) && n > opts.length; })) return true;
  const scroller = listScroller(opts);
  if (!scroller) return false;
  let minTop = Infinity;
  let maxBottom = -Infinity;
  for (const o of opts) {
    const r = o.getBoundingClientRect();
    if (r.height > 0) { minTop = Math.min(minTop, r.top); maxBottom = Math.max(maxBottom, r.bottom); }
  }
  const span = maxBottom - minTop;
  return span > 0 && scroller.scrollHeight > span * 1.8;
}

function probeComboOptions(
  el: Element,
  anchor: Element
): { options?: string[]; optionsComplete?: boolean } {
  const cached = comboOptionCache.get(el);
  const now = performance.now();
  if (
    cached &&
    (cached.options.length > 0 || now - cached.at < EMPTY_PROBE_RETRY_MS || now - lastDriverWriteAt < 1200)
  ) {
    return cached.options.length ? { options: cached.options, optionsComplete: cached.optionsComplete } : {};
  }

  const prevFocus = document.activeElement;
  const inputTarget = (el.matches('input') ? el : el.querySelector('input')) as HTMLInputElement | null;
  // Never poke a dropdown the user is using right now: Escape would wipe what they are typing.
  const userBox = el.closest('.select__container, .ef-combo, [class*="combobox"]') ?? anchor;
  if (prevFocus && prevFocus !== document.body && (el === prevFocus || el.contains(prevFocus) || userBox.contains(prevFocus))) {
    return cached?.options.length ? { options: cached.options, optionsComplete: cached.optionsComplete } : {};
  }
  const prevInputVal = inputTarget ? inputTarget.value : '';
  const rsContainer = el.closest('.select__container, .ef-combo, [class*="combobox"], [class*="select"]');
  const controlled = controlledOptionRoots(el, anchor, inputTarget);

  let sawVirtualized = false;
  const takeTexts = (els: Element[]) => {
    const vis = els.filter(isBoxVisible);
    if (!sawVirtualized && isVirtualizedOptions(vis)) sawVirtualized = true;
    return extractUniqueOptionTexts(vis);
  };

  const readControlled = () => {
    if (!controlled.length) return [];
    const hits: Element[] = [];
    for (const r of controlled) hits.push(...r.querySelectorAll(COMBO_OPTION_SEL));
    return takeTexts(hits);
  };

  let raw: string[] = [];
  const alreadyOpen =
    el.getAttribute('aria-expanded') === 'true' ||
    inputTarget?.getAttribute('aria-expanded') === 'true' ||
    readControlled().length > 0;

  if (alreadyOpen) {
    raw = readControlled();
    if (!raw.length && rsContainer) {
      raw = takeTexts([...rsContainer.querySelectorAll(COMBO_OPTION_SEL)]);
    }
  } else {
    const beforeSet = new Set(queryAllDeep(COMBO_OPTION_SEL).filter(isBoxVisible));
    const readNewlyOpened = () => {
      const ctrlTexts = readControlled();
      if (ctrlTexts.length) return ctrlTexts;
      if (rsContainer) {
        const scoped = [...rsContainer.querySelectorAll(COMBO_OPTION_SEL)].filter(
          (o) => isBoxVisible(o) && !beforeSet.has(o)
        );
        if (scoped.length) return takeTexts(scoped);
      }
      const globalNew = queryAllDeep(COMBO_OPTION_SEL).filter((o) => isBoxVisible(o) && !beforeSet.has(o));
      return takeTexts(globalNew);
    };

    const keyTarget = (inputTarget ?? el) as HTMLElement;
    const clickTarget = (el.closest('.select__control') ?? el) as HTMLElement;
    let wasClicked = false;
    try {
      keyTarget.focus?.({ preventScroll: true });
      for (const t of ['keydown', 'keyup'] as const) {
        keyTarget.dispatchEvent(new KeyboardEvent(t, { key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true }));
      }
      raw = readNewlyOpened();
      if (!raw.length) {
        wasClicked = true;
        clickTarget.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        if (!sendsForm(clickTarget)) clickTarget.click?.();
        raw = readNewlyOpened();
      }
    } finally {
      const active = document.activeElement;
      for (const target of new Set([active, el, inputTarget])) {
        if (!target) continue;
        for (const t of ['keydown', 'keyup'] as const) {
          target.dispatchEvent(new KeyboardEvent(t, { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        }
      }
      if (wasClicked && !(el instanceof HTMLInputElement) && readNewlyOpened().length > 0) {
        if (!sendsForm(clickTarget)) clickTarget.click?.();
      }
      const curActive = document.activeElement;
      if (
        curActive instanceof HTMLElement &&
        curActive !== prevFocus &&
        (curActive === el || el.contains(curActive) || anchor.contains(curActive) || rsContainer?.contains(curActive))
      ) {
        curActive.blur();
      }
      if (prevFocus instanceof HTMLElement && prevFocus !== document.activeElement && prevFocus.isConnected) {
        prevFocus.focus({ preventScroll: true });
      } else if ((!prevFocus || prevFocus === document.body) && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
        document.activeElement.blur();
      }
      if (inputTarget && inputTarget.value !== prevInputVal) {
        inputTarget.value = prevInputVal;
      }
    }
  }

  const truncated = raw.length > MAX_OPTIONS;
  const options = truncated ? raw.slice(0, MAX_OPTIONS) : raw;
  const optionsComplete = truncated || sawVirtualized ? false : undefined;
  comboOptionCache.set(el, { options, optionsComplete, at: performance.now() });
  return options.length ? { options, optionsComplete } : {};
}

/** When the user last pressed a key or clicked on this page: script-made events are not trusted ones. */
let lastUserInputAt = -Infinity;
for (const t of ['keydown', 'pointerdown'] as const) {
  globalThis.document?.addEventListener(t, (e) => { if (e.isTrusted) lastUserInputAt = performance.now(); }, { capture: true, passive: true });
}

/** How often a list was looked for: a page still starting up answers nothing the first time. */
const slowListTries = new WeakMap<Element, { n: number; at: number }>();
const SLOW_LIST_TRIES = 3;

/**
 * Some pages draw a dropdown's list a moment after it opens (React), too late for the look during a scan. Open each
 * list that showed nothing once more and wait for it, so its choices are known before anything is filled. A few times
 * per dropdown at most, and never while the user is in a field. Returns true when a list was found: scan again.
 */
export async function readSlowLists(fields: SensedField[]): Promise<boolean> {
  let found = false;
  for (const f of fields) {
    if (f.ir.kind !== 'combo' || f.ir.options?.length || f.ir.value || f.ir.protected) continue;
    const tried = slowListTries.get(f.el);
    if (tried && (tried.n >= SLOW_LIST_TRIES || performance.now() - tried.at < 1000)) continue;
    // Closing a list can hand the focus back to its box a moment later: that is this script's doing, not the user's.
    const active = document.activeElement;
    const ours = Boolean(active && fields.some((x) => x.ir.kind === 'combo' && (x.el === active || x.el.contains(active)) && (comboOptionCache.get(x.el)?.at ?? -Infinity) > lastUserInputAt));
    if (!f.el.isConnected || (active && active !== document.body && !ours)) return found;
    slowListTries.set(f.el, { n: (tried?.n ?? 0) + 1, at: performance.now() });
    const input = (f.el.matches('input') ? f.el : f.el.querySelector('input')) as HTMLInputElement | null;
    const target = (input ?? f.el) as HTMLElement;
    const opener = (f.el.closest('.select__control') ?? f.el) as HTMLElement;
    // The look during the scan opened every dropdown for a moment, and a page may only now be drawing those lists. A list
    // that shows up while another dropdown says it is open is that one's, never this one's.
    const openOthers = () => fields.filter((x) => x !== f && x.ir.kind === 'combo' && [x.el, x.el.querySelector('input')].some((b) => b?.getAttribute('aria-expanded') === 'true'));
    for (const end = performance.now() + 200; openOthers().length && performance.now() < end; ) await nap(15);
    const stuck = new Set(openOthers());
    const before = new Set(queryAllDeep(COMBO_OPTION_SEL).filter(isBoxVisible));
    const shown = () => (openOthers().some((x) => !stuck.has(x)) ? [] : queryAllDeep(COMBO_OPTION_SEL).filter((o) => isBoxVisible(o) && !before.has(o)));
    const wait = async (ms: number, done: () => boolean) => {
      for (const end = performance.now() + ms; performance.now() < end && !done(); ) await nap(15);
      return done();
    };
    const key = (k: string) => {
      for (const t of ['keydown', 'keyup'] as const) target.dispatchEvent(new KeyboardEvent(t, { key: k, code: k, bubbles: true, cancelable: true }));
    };
    target.focus?.({ preventScroll: true });
    key('ArrowDown');
    if (!(await wait(120, () => shown().length > 0))) {
      opener.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      if (!sendsForm(opener)) opener.click?.();
      await wait(180, () => shown().length > 0);
    }
    const shownEls = shown();
    const all = extractUniqueOptionTexts(shownEls);
    const virtualized = isVirtualizedOptions(shownEls);
    key('Escape');
    await wait(120, () => !shown().length);
    target.blur?.();
    if (!all.length) continue;
    found = true;
    const partial = all.length > MAX_OPTIONS || virtualized || isSearchedList(f.ir.label);
    comboOptionCache.set(f.el, { options: all.slice(0, MAX_OPTIONS), ...(partial ? { optionsComplete: false } : {}), at: performance.now() });
  }
  return found;
}

let shadowControlCounts: WeakMap<ShadowRoot, number> | null = null;
function isSingleControlShadow(root: ShadowRoot): boolean {
  const known = shadowControlCounts?.get(root);
  if (known !== undefined) return known === 1;
  let n = 0;
  walkElements(root, (node) => {
    if (n <= 1 && node.matches(QUESTION_CONTROL_SEL)) n++;
  });
  shadowControlCounts?.set(root, n);
  return n === 1;
}

/** Outermost enclosing open shadow host when `el` is the sole control inside each crossed shadow tree. */
function singleControlShadowHost(el: Element): Element | null {
  let host: Element | null = null;
  let root = el.getRootNode();
  while (root instanceof ShadowRoot) {
    if (!isSingleControlShadow(root)) break;
    host = root.host;
    root = host.getRootNode();
  }
  return host;
}

export function sensePage(scopeRoot?: Element): SenseResult {
  controlCounts = new Map();
  concealedCache = new WeakMap();
  textHiddenCache = new WeakMap();
  shadowControlCounts = new WeakMap();
  try {
    return sensePageInner(scopeRoot);
  } finally {
    controlCounts = null;
    concealedCache = null;
    textHiddenCache = null;
    shadowControlCounts = null;
  }
}

/** Per-scan cache: neighbouring fields share most of their ancestors. */
let concealedCache: WeakMap<Element, boolean> | null = null;
const parentOf = (el: Element): Element | null =>
  el.parentElement ?? ((el.getRootNode() as ShadowRoot).host as Element | undefined) ?? null;

/** This element hides what is inside it from the eye: faded to nothing, clipped away, collapsed, or off the page. */
function concealsContents(el: Element): boolean {
  const cs = getComputedStyle(el);
  if (parseFloat(cs.opacity) < 0.05) return true;
  if (/inset\(\s*([5-9]\d|100)(\.\d+)?%|circle\(\s*0(px|%)?\s*[)a]|polygon\(\s*(0(px|%)?\s+0(px|%)?\s*,?\s*)+\)/.test(cs.clipPath)) return true;
  if (cs.position === 'absolute' || cs.position === 'fixed') {
    if (/rect\(\s*0(px)?[ ,]+0(px)?[ ,]+0(px)?[ ,]+0(px)?\s*\)/.test(cs.clip)) return true;
  }
  const r = el.getBoundingClientRect();
  if ((cs.overflow === 'hidden' || cs.overflow === 'clip') && (r.width < 2 || r.height < 2)) return true;
  const docW = Math.max(document.documentElement.scrollWidth, window.innerWidth);
  return r.right + window.scrollX < 0 || r.bottom + window.scrollY < 0 || r.left + window.scrollX > docW + 200;
}

function hiddenByAncestor(el: Element): boolean {
  const chain: Element[] = [];
  let hidden = false;
  for (let cur = parentOf(el); cur && cur !== document.body && cur !== document.documentElement; cur = parentOf(cur)) {
    const known = concealedCache?.get(cur);
    if (known !== undefined) {
      hidden = known;
      break;
    }
    chain.push(cur);
    if (concealsContents(cur)) {
      hidden = true;
      break;
    }
  }
  // Everything below a hiding ancestor is hidden too; below a clear chain, clear.
  for (const c of chain) concealedCache?.set(c, hidden);
  return hidden;
}

/** A box a person types into (not a checkbox, file, dropdown or math editor, whose real input is often hidden). */
function isTypedBox(el: Element): boolean {
  if (el.closest('.select__container, .select__control, [class*="react-select"], [role="combobox"]') || el.closest(MATH_WRAPPER_SEL)) {
    return false;
  }
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return /^(text|email|tel|url|number|search|)$/.test(el.getAttribute('type') ?? '');
  return false;
}

export const COOKIE_RE = /cookie|gdpr|onetrust|consent-?(banner|manager)|\bcc-(window|banner)\b/i;
const CHAT_RE = /\b(live[- ]?chat|chat with (us|recruiting|support)|intercom|drift|zendesk|messenger|support[- ]widget|help[- ]desk)\b/i;
const OWN_NAME_RE = /^(your |applicant(['’]s)? |candidate(['’]s)? )?(full |legal |preferred |official )+name\b/i;
const SIGNIN_RE = /\b(sign[- ]?in|log[- ]?in|create (an )?account|verify your (email|account))\b/i;

/**
 * A dialog that is not in the way of the form: a cookie notice (even with a vendor search box),
 * a non-modal chat bubble, a sign-in overlay over a real form, or an empty side box. Treating it
 * as "the" dialog would hide every question behind it and risk filling overlay email inputs.
 */
function besideTheForm(d: Element, controls: Element[]): boolean {
  const inside = controls.filter((c) => composedContains(d, c));
  const outsideCount = controls.length - inside.length;
  const meta = `${d.id} ${d.className} ${d.getAttribute('aria-label') ?? ''} ${norm(d.textContent).slice(0, 300)}`;
  if (COOKIE_RE.test(meta)) {
    return !inside.some((c) => isTypedBox(c) && !(c instanceof HTMLInputElement && c.type === 'search'));
  }
  const blocks = d.getAttribute('aria-modal') === 'true' || d.matches(':modal');
  if (!blocks && (!inside.length || (outsideCount >= 2 && CHAT_RE.test(meta)))) return true;
  const hasPassword = inside.some((c) => c instanceof HTMLInputElement && c.type === 'password');
  if (outsideCount >= 2 && hasPassword && SIGNIN_RE.test(meta)) return true;
  return false;
}

function sensePageInner(scopeRoot?: Element): SenseResult {
  // Single pass over document (+ open shadow roots) to find active modal, controls, and CTAs
  let modal: Element | null = null;
  let modalZ = -Infinity;
  const allDialogs: Element[] = [];
  let rawNodes: Element[] = [];
  let rawButtons: Element[] = [];
  // One walk collects dialogs, controls and buttons. Most elements match none of them,
  // so test the union selector once and only classify the hits.
  walkElements(scopeRoot ?? document, (el) => {
    if (!el.matches(ANY_INTEREST_SEL)) return;
    if (!scopeRoot && el.matches(DIALOG_SEL)) allDialogs.push(el);
    if (el.matches(CONTROL_SEL) || yesNoButtons(el)) rawNodes.push(el);
    if (el.matches(BUTTON_SEL)) rawButtons.push(el);
  });
  for (const d of allDialogs) {
    if (!isBoxVisible(d)) continue;
    if (besideTheForm(d, rawNodes)) {
      // Its "Accept" or "Continue" is not the form's way forward, and its cookie boxes are not the form's questions.
      rawNodes = rawNodes.filter((n) => !composedContains(d, n));
      rawButtons = rawButtons.filter((b) => !composedContains(d, b));
      continue;
    }
    const z = Number.parseInt(getComputedStyle(d).zIndex, 10);
    const rank = Number.isFinite(z) ? z : 0;
    if (rank >= modalZ) {
      modalZ = rank;
      modal = d;
    }
  }
  if (modal) {
    const m = modal;
    rawNodes = rawNodes.filter((el) => composedContains(m, el));
    rawButtons = rawButtons.filter((el) => composedContains(m, el));
  }

  const claimed = new WeakSet<Element>();
  // Radio groups are scoped per tree (document or shadow root) and per form, as in HTML.
  const seenRadioGroups = new Map<Node, Set<string>>();

  // Pass 1: collect logical targets & compute layout rects in a single read batch
  const pending: {
    el: Element;
    anchor: Element;
    kind: FieldKind;
    rect: DOMRect;
    groupEls?: Element[];
    phoneCountryEl?: Element;
    options?: string[];
    optionsComplete?: boolean;
    /** The hidden <input> a visible wrapper stands in for: its label, type and autocomplete still count. */
    hiddenInput?: HTMLInputElement | HTMLTextAreaElement;
  }[] = [];

  for (const el of rawNodes) {
    if (claimed.has(el)) continue;
    if (el.getAttribute('contenteditable') === 'false') continue;

    if (el instanceof HTMLInputElement) {
      if (['hidden', 'submit', 'button', 'reset', 'image'].includes(el.type)) continue;
      // Steppers often use a read-only box driven by +/- buttons; calendar popup triggers open a month grid.
      if (el.disabled || (el.readOnly && el.getAttribute('role') !== 'spinbutton' && !isDatePicker(el))) continue;
      if (el.getAttribute('aria-hidden') === 'true' && !el.closest(MATH_WRAPPER_SEL)) continue;
    }
    // Anti-spam "honeypot" boxes sit in a container nobody can see (faded out, clipped away, off the page). A person
    // never fills them, and filling one can get the application thrown out. (aria-hidden and inert are not used:
    // popover and modal libraries put them on the rest of the page while a dropdown is open.)
    if (isTypedBox(el) && hiddenByAncestor(el)) continue;
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      if (el.disabled || (el as HTMLTextAreaElement).readOnly) continue;
    }
    if (el.getAttribute('aria-disabled') === 'true') continue;

    const kind = detectKind(el);

    if (kind === 'math') {
      if (!isBoxVisible(el)) continue;
      el.querySelectorAll('input, textarea, [contenteditable]').forEach((d) => claimed.add(d));
      pending.push({ el, anchor: el, kind, rect: el.getBoundingClientRect() });
      continue;
    }

    // Merge intl-tel country picker / nameless search input + tel input into one Phone question.
    const telGroup = findIntlTelGroup(el);
    if (telGroup) {
      telGroup.extras.forEach((x) => claimed.add(x));
      if (telGroup.countryEl) {
        const rs = reactSelectBox(telGroup.countryEl);
        rs?.querySelectorAll('input').forEach((d) => claimed.add(d));
      }
      pending.push({
        el: telGroup.telEl,
        anchor: telGroup.box,
        kind: 'input',
        rect: telGroup.box.getBoundingClientRect(),
        phoneCountryEl: telGroup.countryEl,
      });
      continue;
    }

    // Skip internal search/dummy inputs inside react-select containers when a dropdown trigger owns it.
    if (el instanceof HTMLInputElement && kind !== 'combo') {
      const rsBox = reactSelectBox(el);
      if (rsBox) {
        const owner = [...rsBox.querySelectorAll('[role="combobox"], [aria-haspopup="listbox"], select')].find(
          (c) => c !== el && !c.contains(el)
        );
        if (owner || el.matches('.select__input, [id^="react-select-"][id$="-input"]')) {
          if (owner) continue;
        }
      }
    }

    if (kind === 'editable' || kind === 'combo') {
      if (!isBoxVisible(el)) continue;
      if (kind === 'combo') {
        el.querySelectorAll('input').forEach((d) => claimed.add(d));
        const rsBox = reactSelectBox(el);
        rsBox?.querySelectorAll('input').forEach((d) => claimed.add(d));
      } else {
        el.querySelectorAll('[contenteditable], input, textarea').forEach((d) => claimed.add(d));
      }
      const rsAnchor = kind === 'combo' ? el.closest('.select__control') : null;
      const anchor = rsAnchor && isBoxVisible(rsAnchor) ? rsAnchor : el;
      const probed = kind === 'combo' ? probeComboOptions(el, anchor) : {};
      pending.push({
        el,
        anchor,
        kind,
        rect: anchor.getBoundingClientRect(),
        ...(probed.options ? { options: probed.options } : {}),
        ...(probed.optionsComplete === false ? { optionsComplete: false } : {}),
      });
      continue;
    }

    const pair = yesNoButtons(el);
    if (pair) {
      const box = el.parentElement!;
      if (!isBoxVisible(el) || pair.every((b) => (b as HTMLButtonElement).disabled)) continue;
      // The box can also hold a hidden checkbox that mirrors the answer.
      [...pair, ...box.querySelectorAll('input')].forEach((b) => claimed.add(b));
      pending.push({ el, anchor: box, kind: 'choice', rect: box.getBoundingClientRect(), groupEls: pair, options: pair.map(optionLabel) });
      continue;
    }

    if (el.matches('[role="radiogroup"]')) {
      if (!isBoxVisible(el)) continue;
      const radios = [...el.querySelectorAll('[role="radio"], input[type="radio"]')];
      radios.forEach((r) => claimed.add(r));
      const options = radios.map((r) => norm(r.textContent) || optionLabel(r));
      pending.push({ el, anchor: el, kind: 'choice', rect: el.getBoundingClientRect(), groupEls: radios, options });
      continue;
    }

    if (el instanceof HTMLInputElement && el.type === 'radio') {
      const rootNode = el.getRootNode() as Document | ShadowRoot;
      const groupScope: Node = el.form ?? rootNode;
      if (el.name) {
        // Key by the actual scope node: every ShadowRoot's nodeName is "#document-fragment",
        // so a string key merged same-named groups from different shadow roots.
        let seen = seenRadioGroups.get(groupScope);
        if (!seen) seenRadioGroups.set(groupScope, (seen = new Set()));
        if (seen.has(el.name)) continue;
        seen.add(el.name);
      }
      if (!isBoxVisible(el)) continue;
      const groupEls = el.name
        ? [...rootNode.querySelectorAll(`input[type="radio"][name="${CSS.escape(el.name)}"]`)].filter(
            (r) => ((r as HTMLInputElement).form ?? rootNode) === groupScope
          )
        : [el];
      groupEls.forEach((r) => claimed.add(r));
      const options = groupEls.map(optionLabel);
      pending.push({ el, anchor: el, kind: 'choice', rect: el.getBoundingClientRect(), groupEls, options });
      continue;
    }

    if ((el instanceof HTMLInputElement && el.type === 'checkbox') || el.matches('[role="checkbox"]')) {
      if (!isBoxVisible(el)) continue;
      const cbGroup = findCheckboxGroup(el);
      if (cbGroup) {
        cbGroup.members.forEach((m) => claimed.add(m));
        const options = cbGroup.members.map(optionLabel);
        pending.push({
          el: cbGroup.members[0]!,
          anchor: cbGroup.container,
          kind: 'choice',
          rect: cbGroup.container.getBoundingClientRect(),
          groupEls: cbGroup.members,
          options,
        });
        continue;
      }
    }

    if (!isBoxVisible(el)) {
      if (el instanceof HTMLInputElement && el.type === 'file') {
        const wrap = rescueHiddenFileWrapper(el);
        if (wrap && !claimed.has(wrap)) {
          claimed.add(wrap);
          claimed.add(el);
          pending.push({ el, anchor: wrap, kind: 'file', rect: wrap.getBoundingClientRect() });
        }
        continue;
      }
      // Rescue visually hidden proxy <input>/<textarea> inside a visible custom/math wrapper (e.g. Pearson equation box)
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        const wrap = rescueHiddenProxyWrapper(el);
        if (wrap && !claimed.has(wrap)) {
          claimed.add(wrap);
          claimed.add(el);
          wrap.querySelectorAll('input, textarea, [contenteditable]').forEach((d) => claimed.add(d));
          const hasMathHint =
            wrap.matches(MATH_WRAPPER_SEL) ||
            /math|mq-|equation|formula|katex/i.test(`${wrap.className} ${el.className}`) ||
            Boolean(wrap.querySelector('button, [role="button"], svg'));
          pending.push({
            el: wrap,
            anchor: wrap,
            kind: hasMathHint ? 'math' : 'input',
            rect: wrap.getBoundingClientRect(),
            hiddenInput: el,
          });
        }
      }
      continue;
    }

    const options =
      kind === 'select'
        ? [...(el as HTMLSelectElement).options]
            .filter((o, i) => !isPlaceholderOption(o, i))
            .map((o) => norm(o.text))
        : undefined;
    pending.push({ el, anchor: el, kind, rect: el.getBoundingClientRect(), options });
  }

  // Pass 2: build semantic FieldIR descriptors
  const fields: SensedField[] = pending.map((item, idx) => {
    const { el, anchor, kind, rect, groupEls, phoneCountryEl, options, optionsComplete: probedComplete, hiddenInput } = item;
    const { prefix, suffix } = spatialAffixes(anchor, rect);
    // Radio/checkbox groups: the question is the legend/group label, not the first option's label.
    const isGroup = Boolean(groupEls && groupEls.length > 1);
    let parts = labelParts(el, isGroup);
    // A wrapper standing in for a hidden input is labelled by that input (<label for>, aria-label, name).
    if (hiddenInput) {
      const own = labelParts(hiddenInput, isGroup);
      parts = { human: own.human.length ? own.human : parts.human, machine: [...own.machine, ...parts.machine] };
    }
    if (!parts.human.length && anchor !== el) parts = labelParts(anchor, isGroup);
    const labelHost = !parts.human.length ? singleControlShadowHost(el) : null;
    if (!parts.human.length && labelHost) {
      const hostHuman: string[] = [];
      for (let r = el.getRootNode(); r instanceof ShadowRoot && isSingleControlShadow(r); r = r.host.getRootNode()) {
        for (const h of labelParts(r.host, false).human) {
          if (h && !hostHuman.includes(h)) hostHuman.push(h);
        }
      }
      if (hostHuman.length) parts = { human: hostHuman, machine: parts.machine };
    }
    const labelAnchor = labelHost ?? anchor;
    const isCheckboxGroup = Boolean(
      groupEls &&
        groupEls.length > 1 &&
        groupEls.every((m) => (m as HTMLInputElement).type === 'checkbox' || m.getAttribute('role') === 'checkbox')
    );
    const phoneCountry = phoneCountryEl
      ? phoneCountryEl instanceof HTMLSelectElement
        ? norm(phoneCountryEl.selectedOptions[0]?.textContent || phoneCountryEl.value)
        : norm(phoneCountryEl.textContent) || norm(phoneCountryEl.getAttribute('aria-label')) || 'none picked'
      : undefined;
    const rawPrompt = promptContext(labelAnchor, groupEls, parts.human.length > 0);
    const secHead = sectionHeading(anchor);
    const prompt =
      secHead && !rawPrompt.toLowerCase().includes(secHead.toLowerCase())
        ? rawPrompt
          ? `${secHead} — ${rawPrompt}`
          : secHead
        : rawPrompt;
    let human = parts.human;
    const datePart = human.length ? '' : datePartTitle(el);
    if (datePart) human = [datePart];
    // A question with one box to tick says it in its title; the box itself may only say "Yes" or "Fall 2027".
    const oneBox = kind === 'choice' && !isGroup && (el as HTMLInputElement).type === 'checkbox' ? el.closest('fieldset') : null;
    if (oneBox && countControls(oneBox, QUESTION_CONTROL_SEL) === 1) {
      const title = titleAbove([el]);
      const says = optionLabel(el);
      if (title && says && title !== says) human = [`${title} (${says})`];
    }
    // "X = [box] ohm" already says what goes in the box: the words beside it win over a heading above.
    if (human.every((x) => HINT_ONLY_RE.test(x)) && (human.length || isGroup || !prefix)) {
      const above = titleAbove(yesNoButtons(el) ? [anchor] : groupEls?.length ? groupEls : [labelAnchor]);
      const head = HINT_ONLY_RE.test(above) ? headingBefore(groupEls?.[0] ?? labelAnchor) : '';
      if (head || above) human = [head || above];
    }
    // Choices with the question in a plain paragraph above them, inside the same box.
    if (!human.length && isCheckboxGroup) {
      const above = textBefore(anchor, groupEls![0]!);
      if (above) human = [above];
    }
    if (!human.length) {
      const heading = singleQuestionHeading(labelAnchor, [el, anchor, labelAnchor, ...(groupEls ?? []), ...(phoneCountryEl ? [phoneCountryEl] : [])]);
      if (heading) human = [heading];
    }
    if (!human.length) {
      // No real label (floating labels, bare inputs): use the words drawn next to it,
      // then the question text around it, before falling back to name/id.
      const inside = kind === 'file' ? cleanNodeText(anchor, el, 121).slice(0, 120) : '';
      const near = inside || norm(`${prefix} ${suffix}`) || (prompt.length <= 600 ? prompt : '');
      if (near) human = [near];
    }
    const label = [...human, ...parts.machine].join(' | ') || `${kind}_${idx + 1}`;
    const typeAttr = (hiddenInput as HTMLInputElement | undefined)?.type ?? (el as HTMLInputElement).type ?? '';
    const autoAttr = [el, hiddenInput].map((x) => x?.getAttribute('autocomplete') ?? '').join(' ');
    // A wrapper around a hidden secret input is a secret too: the words inside the wrapper ("Password") count.
    const wrapText = hiddenInput ? norm(anchor.textContent).slice(0, 200) : '';
    const isProt =
      typeAttr === 'password' ||
      PROTECTED_RE.test(cleanText(isNameTitle(label) ? `${label} ${typeAttr} ${autoAttr}` : `${label} ${typeAttr} ${autoAttr} ${prefix} ${suffix} ${prompt} ${wrapText}`)) ||
      PROTECTED_RE.test(cleanText(secretHints(hiddenInput ?? el, anchor)));
    const required =
      (el as HTMLInputElement).required ||
      el.getAttribute('aria-required') === 'true' ||
      anchor.getAttribute('aria-required') === 'true' ||
      markedRequired(el, human, prompt) ||
      Boolean(groupEls?.some((g) => (g as HTMLInputElement).required || g.getAttribute('aria-required') === 'true'));

    const cappedOptions = options && options.length > MAX_OPTIONS ? options.slice(0, MAX_OPTIONS) : options;
    const optionsComplete = probedComplete === false || Boolean(options && options.length > MAX_OPTIONS) ? false : undefined;

    // Page text is untrusted: bound what any one field can carry.
    const irBase = {
      id: `sf_${idx}`,
      kind,
      label: label.slice(0, 600),
      prefix: prefix.slice(0, 200),
      suffix: suffix.slice(0, 200),
      prompt: prompt.slice(0, 600),
      options: cappedOptions,
      ...(optionsComplete === false ? { optionsComplete: false } : {}),
      ...(isCheckboxGroup || (kind === 'combo' && isMultiCombo(el)) ? { multi: true } : {}),
      ...(phoneCountry ? { phoneCountry } : {}),
      value: readInitialValue(el, kind, groupEls),
      required,
      protected: isProt,
    };
    const ir: FieldIR = { ...irBase, signature: signatureOf(irBase) };
    return { ir, el, anchor, groupEls, phoneCountryEl };
  });

  // Detect repeating sibling blocks ("Add another" education/work) purely structurally so
  // profile defaults and site memory fill only the first block (repeatIndex === 0).
  const byParent = new Map<Element, Map<Element, SensedField[]>>();
  for (const f of fields) {
    for (let cur: Element | null = f.anchor; cur && cur.parentElement && !cur.matches('form, body, html'); cur = cur.parentElement) {
      const parent = cur.parentElement;
      if (parent.matches('body, html')) break;
      let children = byParent.get(parent);
      if (!children) byParent.set(parent, (children = new Map()));
      let bucket = children.get(cur);
      if (!bucket) children.set(cur, (bucket = []));
      bucket.push(f);
    }
  }
  const assigned = new Set<SensedField>();
  const keyOf = (list: SensedField[]) =>
    list.map((f) => `${f.ir.kind}:${(f.ir.label.split(' | ')[0] ?? '').trim().toLowerCase()}`).join('|');
  for (const children of byParent.values()) {
    const groups = new Map<string, SensedField[][]>();
    for (const [block, list] of children) {
      // The applicant's name asked twice ("Contact", then "Your legal name") is not another entry.
      const head = norm(block.querySelector('h1,h2,h3,h4,h5,h6,legend,[role="heading"]')?.textContent);
      if (OWN_NAME_RE.test(head) && list.every((f) => /^(legal |preferred )?(first|middle|last|full|given|family) name\W*$/i.test(norm(f.ir.label.split(' | ')[0])))) continue;
      if (list.length < 2 || list.some((f) => assigned.has(f))) continue;
      const k = keyOf(list);
      let g = groups.get(k);
      if (!g) groups.set(k, (g = []));
      g.push(list);
    }
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      g.forEach((list, idx) => {
        for (const f of list) {
          f.ir.repeatIndex = idx;
          assigned.add(f);
        }
      });
    }
  }

  // Pass 3: collect visible CTA states (never clicked, observed for verification)
  const ctas: CtaState[] = [];
  const ctaEls: Element[] = [];
  for (const btn of rawButtons) {
    if (!isBoxVisible(btn)) continue;
    // The accessible name first: an aria-label says what an icon button ("›", an <svg>) really does.
    const text =
      norm(btn.getAttribute('aria-label')) ||
      norm(btn instanceof HTMLInputElement ? btn.value : '') ||
      norm(btn.textContent);
    const role = ctaRole(text);
    if (!text || (role === 'other' && !SUBMIT_CTA_RE.test(text))) continue;
    const disabled =
      (btn as HTMLButtonElement).disabled || btn.getAttribute('aria-disabled') === 'true';
    ctas.push({ text, disabled, role });
    ctaEls.push(btn);
  }

  const modalTitle = modal
    ? norm(
        modal.querySelector('h1,h2,h3,[role="heading"]')?.textContent ||
          cleanNodeText(modal, undefined, 91).slice(0, 90)
      )
    : undefined;

  return {
    snapshot: {
      url: location.href,
      origin: location.origin,
      hasModal: Boolean(modal),
      modalTitle,
      fields: fields.map((f) => f.ir),
      ctas,
    },
    fields,
    ctaEls,
  };
}

export interface DomDiagItem {
  tag: string;
  id: string;
  cls: string;
  role: string;
  ce: string;
  tabIdx: string;
  rect: [number, number];
  vis: boolean;
  inShadow: boolean;
  parent: string;
}

export function inspectDom(): { url: string; totalNodes: number; shadowHosts: number; candidates: DomDiagItem[] } {
  let totalNodes = 0;
  let shadowHosts = 0;
  const candidates: DomDiagItem[] = [];
  walkElements(document, (el) => {
    totalNodes++;
    if (el.shadowRoot) shadowHosts++;
    const isCustom = el.tagName.includes('-');
    const hasTab = el.hasAttribute('tabindex') && !el.matches('button, a, [role="button"], [role="link"]');
    if (el.matches('input, textarea, select, [contenteditable], [role="textbox"], [role="combobox"]') || isCustom || hasTab) {
      if (candidates.length >= 35) return;
      const r = el.getBoundingClientRect();
      const p = el.parentElement;
      candidates.push({
        tag: el.tagName.toLowerCase(),
        id: el.id || '',
        cls: typeof el.className === 'string' ? el.className.slice(0, 60) : '',
        role: el.getAttribute('role') || '',
        ce: el.getAttribute('contenteditable') ?? '',
        tabIdx: el.getAttribute('tabindex') ?? '',
        rect: [Math.round(r.width), Math.round(r.height)],
        vis: isBoxVisible(el),
        inShadow: el.getRootNode() instanceof ShadowRoot,
        parent: p ? `${p.tagName.toLowerCase()}.${typeof p.className === 'string' ? p.className.split(' ')[0] : ''}` : '',
      });
    }
  });
  return { url: location.href, totalNodes, shadowHosts, candidates };
}
