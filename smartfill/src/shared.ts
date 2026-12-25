import type { FieldIR } from './types.ts';

export const GEMINI_FREE_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/interactions';

export const FREE_TIER_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-4-hydrogen',
] as const;

export function assertFreeTierModel(model?: string): string {
  const m = norm(model) || FREE_TIER_MODELS[0];
  if (!(FREE_TIER_MODELS as readonly string[]).includes(m)) {
    throw new Error(
      `Blocked: "${m}" is not in the hardcoded Free Tier list (${FREE_TIER_MODELS.join(', ')}).`
    );
  }
  return m;
}

// Secret fields: the only ones SmartFill never fills and never shows to any AI. Every other question,
// including demographic, legal and sign-off ones, is the user's to fill with SmartFill if they choose
// (AI answers still wait for their approval). Short keywords carry word boundaries so ordinary labels
// ("Spinning up services", "Experience with Swift") are not mistaken for secrets.
/** A whole word or phrase: letters and digits around it don't count, underscores do ("user_pin"). Unicode-aware. */
const W = (alts: string): string => String.raw`(?<![\p{L}\p{N}])(?:${alts})(?![\p{L}\p{N}])`;

const SECRET_WORDS = new RegExp(
  [
    // Credentials (English, Spanish, French, German)
    String.raw`pass(word|phrase|code)|new-password|current-password|secret (access )?key|access key|${W('pin')}`,
    String.raw`security question|secret question|maiden name|recovery (phrase|code|key)|seed phrase`,
    String.raw`contrase(ñ|n)a|clave (de acceso|secreta)|c(ó|o)digo (de acceso|secreto)|pregunta (de seguridad|secreta)|apellido de soltera`,
    String.raw`mot de passe|code (secret|confidentiel)|question secr(è|e)te|nom de jeune fille`,
    String.raw`passwort|kennwort|geheimzahl|sicherheitsfrage|geburtsname der mutter`,
    // One-time codes and CAPTCHA
    String.raw`one.?time.?(code|pass|password|pin|token)|${W('otp|2fa|mfa|totp|m-?tan')}|verification code|authenticat(or|ion) (app )?code`,
    String.raw`c(ó|o)digo de (verificaci(ó|o)n|un solo uso)|code (de v(é|e)rification|(à|a) usage unique|d'authentification)|deux facteurs`,
    String.raw`einmalpasswort|best(ä|a)tigungscode|sicherheits-?tan|captcha|anti-?bot|characters (shown )?in the image`,
    String.raw`caracteres de la imagen|caract(è|e)res (de|dans) l'image|zeichen im bild|sicherheitsabfrage`,
    // Government id numbers
    String.raw`${W('ssn')}|social (security|insurance)|national insurance|${W('ni')} (number|no)|tax ?(payer|file|identification)|tax.?id`,
    String.raw`government.?id|national.?id|passport|driver'?s?.?licen[cs]e|driving licen[cs]e`,
    String.raw`seguridad social|identificaci(ó|o)n fiscal|pasaporte|licencia de conducir|c(é|e)dula`,
    String.raw`s(é|e)curit(é|e) sociale|assurance sociale|num(é|e)ro fiscal|identification fiscale|passeport|permis de conduire`,
    String.raw`steuer-?id|steueridentifikation|steuernummer|sozialversicherung|rentenversicherung|reisepass|f(ü|u)hrerschein|identifikationsnummer|personalausweis`,
    // Money
    String.raw`credit ?card(?! (industry|experience|sales|processing|fraud))|debit card|${W('card (number|no)')}|${W('cvv|cvc|csc')}`,
    String.raw`${W('cc-(number|csc|exp|name|type|given-name|family-name)')}|card security code|security code`,
    String.raw`routing (number|no|code)|aba routing|bank routing|account number|bank account|checking account|savings account|sort code`,
    String.raw`${W('bsb|iban')}|swift.?(code|bic)(?! formatter)|clabe|cuenta bancaria|tarjeta de cr(é|e)dito|compte bancaire|carte bancaire`,
    String.raw`relev(é|e) d'identit(é|e) bancaire|cryptogramme|bankleitzahl|kontonummer|kreditkarte`,
  ].join('|'),
  'iu'
);
// Acronyms that are also ordinary words in some language ("ein", "sin", "nie"): only in capitals.
const SECRET_ACRONYMS = new RegExp(W('EIN|TIN|ITIN|SIN|NIE|NIF|NIR|NAS|DNI|RFC|CURP|NSS|TFN|BLZ|RIB|SWIFT|BIC|IdNr'), 'u');

export const PROTECTED_RE = {
  test: (s: string): boolean => SECRET_WORDS.test(s) || SECRET_ACRONYMS.test(s),
};

/** "Legal First Name", explained as "as shown on your passport": it asks for the name, not for the passport. */
export const isNameTitle = (label: string): boolean =>
  /^(your )?(legal |full |preferred )*(first|last|middle|given|family)?[ _-]?(name|surname)( \((as|legal)[^)]*\))?\W*$/i.test(norm(label.split(' | ')[0]));

export const SUBMIT_CTA_RE =
  /^(submit|check answer|leave this question|return to question|next|finish|confirm|save|pay|sign in|log in|continue|apply)\b/i;

const INVISIBLE_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F­​-‏‪-‮⁠-⁤⁦-⁩﻿]|[\u{E0000}-\u{E007F}]/gu;

/** Collapse whitespace and drop invisible characters, so "Pass\u200Bword" reads as "Password" everywhere. */
export const norm = (s: string | null | undefined): string =>
  (s ?? '').replace(/\s+/g, ' ').replace(INVISIBLE_RE, '').trim();

/**
 * What a page button does. "final" sends or completes the application and is never pressed by SmartFill;
 * "next" moves to the next page of the form. Final words win, so "Save and submit" and "Continue to submit"
 * are final. Anything else ("Save", "Back", "Save draft") is "other" and never pressed either.
 */
export type CtaRole = 'next' | 'final' | 'other';
export const FINAL_CTA_RE = new RegExp(
  W(
    [
      String.raw`submit|send|apply|finish|finali[sz]e|complete|done|place order|pay|purchase|e-?sign|sign(?! (in|up|out|on))`,
      String.raw`agree|accept|acknowledge|certify|attest|authori[sz]e|consent|confirm`,
      // Spanish, French, German
      String.raw`enviar|postular(me)?|aplicar|solicitar|finalizar|firmar|aceptar|confirmar`,
      String.raw`soumettre|envoyer|postuler|valider|terminer|signer|accepter|confirmer`,
      String.raw`absenden|abschicken|senden|einreichen|bewerben|abschlie(ß|ss)en|unterschreiben|akzeptieren|zustimmen|best(ä|a)tigen`,
    ].join('|')
  ),
  'iu'
);
/** Buttons that look like "next" but leave the form, open something else or go back. */
const NOT_NEXT_CTA_RE = new RegExp(
  W(
    [
      String.raw`back|previous|prev|cancel|later|exit|quit|close|log ?in|sign (in|up)|continue with|job details|next job|similar jobs?|view`,
      // Screens that look at or change what was entered, not the next step ("Review my information" opened an edit view).
      String.raw`review (my|your) (information|info|details|profile|resume|cv)|edit|import|preview|add (another|more|new)|upload`,
      String.raw`anterior|atr(á|a)s|volver|pr(é|e)c(é|e)dent|retour|zur(ü|u)ck`,
    ].join('|')
  ),
  'iu'
);
export const NEXT_CTA_RE = new RegExp(
  W(
    [
      String.raw`next|continue|proceed|save (and|&) (next|continue)|go to (the )?next`,
      String.raw`siguiente|continuar|suivant|continuer|weiter|fortfahren|n(ä|a)chste[rs]?`,
    ].join('|')
  ) + String.raw`|^\s*review( (my|your|the))?( application)?\s*$|^\s*(>>|[›»→❯>])\s*$|[›»→❯]\s*$`,
  'iu'
);
/**
 * True when clicking this element would send its form: a submit button (a <button> inside a form is one
 * unless it says otherwise) or a submit/image input. Opening a dropdown must never click one of these.
 */
export function sendsForm(el: Element): boolean {
  const tag = el.tagName;
  if (tag === 'BUTTON') return (el as HTMLButtonElement).type === 'submit' && Boolean((el as HTMLButtonElement).form);
  if (tag === 'INPUT') {
    const t = (el as HTMLInputElement).type;
    return (t === 'submit' || t === 'image') && Boolean((el as HTMLInputElement).form);
  }
  return false;
}

export function ctaRole(text: string): CtaRole {
  const t = norm(text);
  if (!t) return 'other';
  if (FINAL_CTA_RE.test(t)) return 'final'; // even in a long label: a final button is never pressed
  if (t.length > 60) return 'other';
  if (NOT_NEXT_CTA_RE.test(t)) return 'other';
  if (NEXT_CTA_RE.test(t)) return 'next';
  return 'other';
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const NUM = String.raw`\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten`;
/** "Step 2 of 4", "Step: 3/3", "Step #4 of 4", "Page 2 of 2", "Paso 3 de 3", "Étape 3 sur 3", "Schritt 3 von 3". */
const STEP_RE = new RegExp(
  String.raw`(?<![\p{L}])(?:step|page|section|paso|p(?:á|a)gina|secci(?:ó|o)n|(?:é|e)tape|schritt|seite|abschnitt)\s*[:#]?\s*(${NUM})\s*(?:of|\/|de|sur|von|aus)\s*(${NUM})(?![\p{L}\p{N}])`,
  'giu'
);
/** A bare "2 of 4" or "4 / 4" (spaces around): only ever used to stop, never to go on. */
const BARE_STEP_RE = /(?<![\d/])(\d{1,2}) (?:\/|of) (\d{1,2})(?![\d/])/gi;
const FINAL_STEP_WORDS_RE = new RegExp(
  W(
    String.raw`final (step|page|review|confirmation|submission)|last (step|page)|paso final|revisi(ó|o)n final|(é|e)tape finale|validation finale|letzter schritt`
  ),
  'iu'
);

function toNumber(s: string): number {
  return NUMBER_WORDS[s.toLowerCase()] ?? Number(s);
}

/** Every "step N of M" on the page, as [N, M]. */
function stepPositions(pageText: string, bare: boolean): [number, number][] {
  const out: [number, number][] = [];
  for (const m of pageText.matchAll(STEP_RE)) out.push([toNumber(m[1]!), toNumber(m[2]!)]);
  if (bare) for (const m of pageText.matchAll(BARE_STEP_RE)) out.push([Number(m[1]), Number(m[2])]);
  return out.filter(([, total]) => total > 1);
}

/** True when the page says it is an earlier step ("Step 1 of 3") and never the last one. */
export function looksLikeEarlierStep(pageText: string): boolean {
  const steps = stepPositions(pageText, false);
  return steps.length > 0 && steps.every(([n, total]) => n >= 1 && n < total) && !FINAL_STEP_WORDS_RE.test(pageText);
}

/**
 * A page heading that names the last page of an application: "Review & Finalize", "Confirm and submit",
 * "Review your application", a bare "Review". Only headings are checked, never page text, because a stepper
 * that lists every step ("1. Info  2. Experience  3. Review & Submit") is on every page.
 */
const FINAL_HEADING_RE = new RegExp(
  String.raw`^\s*(final )?review\s*$|review (and|&) (finali[sz]e|submit|confirm|send|apply)|confirm (and|&) (submit|finish|finali[sz]e|send|apply)` +
    String.raw`|review (your|the|my) (application|submission|answers)|finish (your|the) application|finali[sz]e (your|the)? ?application` +
    String.raw`|revisar y enviar|r(é|e)viser et (envoyer|soumettre)|pr(ü|u)fen und (absenden|senden)`,
  'iu'
);
export function looksLikeFinalHeading(text: string): boolean {
  return FINAL_HEADING_RE.test(norm(text));
}

/** The last page of a multi-step form, where even a Continue may submit: "Step 3 of 3", "4 / 4", "Final step". */
export function looksLikeLastStep(pageText: string): boolean {
  if (FINAL_STEP_WORDS_RE.test(pageText)) return true;
  return stepPositions(pageText, true).some(([n, total]) => n >= total);
}

const UNIT_ALIASES: Record<string, string[]> = {
  'Ω': ['ohm', 'ohms', 'omega'],
  ohm: ['Ω', 'ohms'],
  ohms: ['Ω', 'ohm'],
  μ: ['u', 'micro'],
  '°': ['deg', 'degree', 'degrees'],
};

export function tokenize(s: string): Set<string> {
  const out = new Set<string>();
  const cleaned = norm(s).toLowerCase();
  for (const raw of cleaned.split(/[^a-z0-9Ωμ°]+/i)) {
    if (!raw) continue;
    out.add(raw);
    for (const alias of UNIT_ALIASES[raw] ?? []) out.add(alias);
  }
  // Also catch single Unicode unit chars embedded without spaces (e.g. "2.00Ω")
  for (const ch of ['Ω', 'μ', '°']) {
    if (s.includes(ch)) {
      out.add(ch);
      for (const alias of UNIT_ALIASES[ch] ?? []) out.add(alias);
    }
  }
  return out;
}

export function expandTemplate(
  raw: string,
  vars: Record<string, string>
): string {
  return String(raw).replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, key: string) => {
    const dm = key.match(/^today([+-]\d+)?$/);
    if (dm) {
      const d = new Date();
      d.setDate(d.getDate() + (dm[1] ? Number(dm[1]) : 0));
      return d.toISOString().slice(0, 10);
    }
    if (key in vars) return vars[key] ?? '';
    // Support dotted paths if vars ever contains flat keys or nested objects
    const parts = key.split('.');
    let cur: unknown = vars;
    for (const p of parts) {
      if (cur && typeof cur === 'object' && p in cur) {
        cur = (cur as Record<string, unknown>)[p];
      } else {
        cur = undefined;
        break;
      }
    }
    return cur == null ? '' : String(cur);
  });
}

export function signatureOf(ir: Pick<FieldIR, 'kind' | 'label' | 'prefix' | 'suffix'>): string {
  const cleanLabel = norm(ir.label).toLowerCase().slice(0, 64);
  const pre = norm(ir.prefix).toLowerCase().slice(0, 24);
  const suf = norm(ir.suffix).toLowerCase().slice(0, 16);
  return `${ir.kind}:${pre}|${cleanLabel}|${suf}`;
}

/**
 * Wait. Chrome slows the timers of a page nobody can see (its window is covered, or its tab is behind another) to
 * one a second, and after five minutes to one a minute. So there the extension's background worker, whose timers are
 * not slowed, keeps the time. Without an answer from it the wait goes by the clock; that keeps the page's process
 * busy, and tabs of one job site share a process, so it is only the way out.
 */
export async function nap(ms: number): Promise<void> {
  if (typeof document === 'undefined' || !document.hidden) return new Promise((r) => setTimeout(r, ms));
  const end = performance.now() + ms;
  if (ms >= 10 && globalThis.chrome?.runtime?.id && !/^chrome-extension:/.test(location.protocol)) {
    const ok = await Promise.race([
      chrome.runtime.sendMessage({ type: 'sf-nap', ms }).then((r: unknown) => r === true, () => false),
      new Promise<boolean>((r) => setTimeout(() => r(true), ms + 1000)),
    ]);
    if (ok) return;
  }
  const { port1, port2 } = new MessageChannel();
  while (performance.now() < end) {
    await new Promise((r) => {
      port1.onmessage = r;
      port2.postMessage(0);
    });
  }
  port1.close();
}

export const memoryKey = (origin: string, sig: string): string => `${origin}::${sig}`;

/**
 * Field ids are positions (sf_0, sf_1, ...), so a question that appears or goes away renumbers
 * the ones after it. This maps each old id to the id the same question has now, matching by
 * signature within a frame. Look-alike questions (rows of a grid that share one label) are
 * matched in page order, and only while their number is unchanged. Questions that are gone, or
 * whose look-alikes were added or removed, are left out: an answer is dropped, never moved onto
 * another question.
 */
export function remapFieldIds(
  prev: { id: string; signature: string }[],
  next: { id: string; signature: string }[]
): Map<string, string> {
  const group = (list: { id: string; signature: string }[]) => {
    const m = new Map<string, string[]>();
    for (const f of list) {
      const frame = f.id.includes(':') ? f.id.slice(0, f.id.indexOf(':')) : '';
      const key = `${frame}|${f.signature}`;
      m.set(key, [...(m.get(key) ?? []), f.id]);
    }
    return m;
  };
  const out = new Map<string, string>();
  const after = group(next);
  for (const [key, olds] of group(prev)) {
    const news = after.get(key) ?? [];
    if (olds.length !== news.length) continue;
    olds.forEach((id, i) => out.set(id, news[i]!));
  }
  return out;
}

export function valuesEquivalent(a: string, b: string, kind: FieldIR['kind']): boolean {
  const na = norm(a);
  const nb = norm(b);
  if (na === nb) return true;
  if (kind === 'choice') {
    const truthy = /^(true|yes|y|checked|on|1)$/i;
    const falsy = /^(false|no|n|unchecked|off|0)$/i;
    if (truthy.test(na) && truthy.test(nb)) return true;
    if (falsy.test(na) && falsy.test(nb)) return true;
  }
  if (kind === 'date') {
    // A date picker shows 05/18/2027 for 2027-05-18.
    const iso = (v: string) => v.replace(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, (_, m: string, d: string, y: string) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`);
    return iso(na) === iso(nb);
  }
  if (kind === 'math') {
    // Strip cosmetic spaces inside math renderings (e.g., "2 . 5" -> "2.5")
    return na.replace(/\s+/g, '') === nb.replace(/\s+/g, '');
  }
  return na.toLowerCase() === nb.toLowerCase();
}

/* =========================================================================
   Checking proposed answers (from Gemini, a chat AI, or a pasted reply)
   ========================================================================= */

export const DATE_PART_RE = /^(month|day|year|mm|dd|yyyy)$/i;
export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Zero-width, bidi-override and tag characters: invisible text that can hide instructions. */

export function cleanText(s: string | null | undefined, max = Infinity): string {
  const t = (s ?? '').replace(INVISIBLE_RE, '');
  return t.length > max ? t.slice(0, max) : t;
}

/** YYYY-MM-DD that exists on the calendar (no 2027-02-30). */
export function isRealDate(v: string): boolean {
  if (!ISO_DATE_RE.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** Longest answer accepted per kind of field. */
const MAX_ANSWER: Partial<Record<FieldIR['kind'], number>> = {
  input: 5000, // <textarea> is an "input" too: essays get the same room as the chat link allows
  editable: 5000,
  combo: 200,
  select: 200,
  choice: 200,
  date: 10,
  spin: 24,
  math: 200,
};

export type ProposalCheck = { ok: true; value: string } | { ok: false; reason: string };

/**
 * Deterministic gate for any machine-proposed answer, whatever the model said:
 * never protected or file fields; choices must be one of the field's options;
 * checkboxes true/false; dates YYYY-MM-DD; numbers numeric; bounded length.
 */
export function checkProposal(f: FieldIR, raw: unknown): ProposalCheck {
  if (f.protected) return { ok: false, reason: 'secret field' };
  if (f.kind === 'file') return { ok: false, reason: 'the user uploads files' };
  const v = cleanText(typeof raw === 'string' ? raw : raw == null ? '' : String(raw)).trim();
  if (!v) return { ok: false, reason: 'empty answer' };
  const max = MAX_ANSWER[f.kind] ?? 1000;
  if (v.length > max) return { ok: false, reason: `too long (at most ${max} characters)` };
  const opts = (f.options ?? []).map((o) => o.trim()).filter(Boolean);
  if (opts.length) {
    const hit = opts.find((o) => o.toLowerCase() === v.toLowerCase());
    if (hit) return { ok: true, value: hit };
    // A group of checkboxes takes several options, separated by ";" or new lines.
    if (f.multi) {
      const parts = v.split(/\s*[;\n]\s*/).filter(Boolean);
      const picked = parts.map((p) => opts.find((o) => o.toLowerCase() === p.toLowerCase()));
      if (parts.length > 1 && picked.every(Boolean)) return { ok: true, value: picked.join('; ') };
    }
    // The list was cut at 200 options: the page itself checks the answer when it is filled.
    if (f.optionsComplete === false) return { ok: true, value: v };
    // A "Month" / "Day" / "Year" dropdown takes the full date and picks its part.
    const part = (f.label.split(' | ')[0] ?? '').trim();
    if (DATE_PART_RE.test(part) && isRealDate(v)) return { ok: true, value: v };
    return { ok: false, reason: `must be one of: ${opts.slice(0, 8).join(', ')}${opts.length > 8 ? ', ...' : ''}` };
  }
  if (f.kind === 'choice') {
    if (/^(true|yes|on|checked|1)$/i.test(v)) return { ok: true, value: 'true' };
    if (/^(false|no|off|unchecked|0)$/i.test(v)) return { ok: true, value: 'false' };
    return { ok: false, reason: 'must be true or false' };
  }
  if (f.kind === 'date' && !isRealDate(v)) return { ok: false, reason: 'must be a real date as YYYY-MM-DD' };
  if (f.kind === 'spin' && !/^-?\d+(\.\d+)?$/.test(v.replace(/[,\s]/g, ''))) return { ok: false, reason: 'must be a number' };
  return { ok: true, value: v };
}

const RESUME_RE = /(?<![a-z])(r[eé]sum[eé]|cv|curriculum vitae)(?![a-z])/i;
const NOT_RESUME_RE = /cover letter|transcript|portfolio|work sample|auto-?\s?fill|parse|import|additional|another|other (file|document)/i;

/** An upload field that asks for the user's resume (not a cover letter, a transcript, or an "autofill from resume" helper). */
export function isResumeField(f: Pick<FieldIR, 'kind' | 'protected' | 'label' | 'prompt'>): boolean {
  if (f.kind !== 'file' || f.protected) return false;
  const label = cleanText(f.label, 300);
  if (RESUME_RE.test(label)) return !NOT_RESUME_RE.test(label);
  // "Attach" / "Upload file" says nothing by itself: the words around it do.
  if (label.trim() && !/^\W*(attach|upload|choose|browse|select|drop|drag|file)/i.test(label)) return false;
  const near = cleanText(f.prompt, 200);
  return RESUME_RE.test(near) && !NOT_RESUME_RE.test(near);
}

/** An upload field for a cover letter. */
export function isLetterField(f: Pick<FieldIR, 'kind' | 'protected' | 'label'>): boolean {
  return f.kind === 'file' && !f.protected && /\bcover letter\b/i.test(f.label) && !RESUME_RE.test(cleanText(f.label.split(' | ')[0], 300));
}

/**
 * "If you selected Other, please specify" under a question answered with something else: nothing to answer. True only
 * when the answer above is known and the follow-up does not name it.
 */
export function followUpIsMoot(title: string, answerAbove: string): boolean {
  if (!answerAbove || !/(?:^\W*(optional\W+)?(if (yes|no|other|so|you (selected|answered|chose|checked)|["\u201c'\u2018])|other\W*$)|(\(|—|–|-|,)\s*(required\s+)?if\s+(yes|no|other|so)\b)/i.test(title)) return false;
  if (/^\W*(optional\W+)?if so\b/i.test(title)) return /^(no|false|none)\b/i.test(answerAbove);
  return !answerAbove.split(/\s*[;,]\s*/).some((a) => containsWord(title, a) || containsWord(title, /^(yes|no|other)\b/i.exec(a)?.[0] ?? ''));
}

const OWNER_RE = new RegExp(
  [
    'certif(y|ies)\\b', 'attest', 'acknowledg', 'i (have read|agree|consent|understand|accept|authorize)\\b', 'agree to', '\\bconsent',
    'signature', '\\be-?sign', 'sign(ed)? (here|below|by)\\b', 'terms (of|and)\\b', 'privacy (policy|notice|statement)', 'text messages?\\b', '\\bsms\\b',
    '\\bgender', '\\bsex\\b', 'sexual', 'pronoun', '\\brace\\b', 'racial', 'ethnic', 'hispanic', 'latin[oax]\\b', 'veteran', 'disabilit', 'disabled',
    'transgender', 'lgbt', 'religio', '\\bage (range|group|bracket)', 'your age\\b', 'criminal', 'convict', 'felony', 'background check', 'drug (test|screen)', 'non-?compete', 'arbitration',
  ].join('|'),
  'i'
);
const DECLINE_RE = /decline to (self|answer|identify|state)|(don.?t|do not) (wish|want) to (answer|disclose|identify)|prefer not to/i;

/**
 * Questions only the user should settle: consent, signatures, attestations and self-identification.
 * Even when the chat AI may fill without asking, its answers to these wait for the user.
 */
export function needsOwner(f: Pick<FieldIR, 'label' | 'options'>): boolean {
  return OWNER_RE.test(cleanText(f.label, 1000)) || Boolean(f.options?.some((o) => DECLINE_RE.test(o) || /^(he|she|they)\s*\/\s*(him|her|them)\b/i.test(o)));
}

export function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Case-insensitive whole-word containment ("no" is in "no, thanks" but not in "not sure"). */
export function containsWord(hay: string, needle: string): boolean {
  if (!needle) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(needle)}($|[^\\p{L}\\p{N}])`, 'iu').test(hay);
}

const US_STATES = new Map(
  (
    'AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,DE Delaware,DC District of Columbia,' +
    'FL Florida,GA Georgia,HI Hawaii,ID Idaho,IL Illinois,IN Indiana,IA Iowa,KS Kansas,KY Kentucky,' +
    'LA Louisiana,ME Maine,MD Maryland,MA Massachusetts,MI Michigan,MN Minnesota,MS Mississippi,MO Missouri,MT Montana,' +
    'NE Nebraska,NV Nevada,NH New Hampshire,NJ New Jersey,NM New Mexico,NY New York,NC North Carolina,ND North Dakota,OH Ohio,' +
    'OK Oklahoma,OR Oregon,PA Pennsylvania,PR Puerto Rico,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas,' +
    'UT Utah,VT Vermont,VA Virginia,WA Washington,WV West Virginia,WI Wisconsin,WY Wyoming'
  )
    .split(',')
    .map((s) => [s.slice(0, 2), s.slice(3)] as const)
);

/**
 * Option matching precedence:
 * 1. Exact case-insensitive normalized match
 * 2. Unique word-bounded prefix match ("No" matches "No, thanks", never "Not applicable")
 * 3. Unique whole-word match
 * Ambiguous or missing matches return an error listing candidate options.
 */
export function pickOptionMatch(
  candidates: string[],
  want: string
): { index: number } | { error: string } {
  const normOpts = candidates.map((c) => norm(c));
  const w = norm(want);
  const wLow = w.toLowerCase();
  if (!wLow) return { error: `No option matches "${want}"` };

  const exactIdx = normOpts.findIndex((o) => o.toLowerCase() === wLow);
  if (exactIdx >= 0) return { index: exactIdx };

  const prefixRe = new RegExp(`^${escapeRe(w)}(?=$|[^\\p{L}\\p{N}])`, 'iu');
  const prefixHits: number[] = [];
  for (let i = 0; i < normOpts.length; i++) {
    if (normOpts[i] && prefixRe.test(normOpts[i]!)) prefixHits.push(i);
  }
  if (prefixHits.length === 1) return { index: prefixHits[0]! };
  if (prefixHits.length > 1) {
    const cands = prefixHits.map((i) => normOpts[i]).slice(0, 6).join(' | ');
    return { error: `Ambiguous option for "${want}": ${cands}` };
  }

  const wordHits: number[] = [];
  for (let i = 0; i < normOpts.length; i++) {
    if (normOpts[i] && containsWord(normOpts[i]!, w)) wordHits.push(i);
  }
  if (wordHits.length === 1) return { index: wordHits[0]! };
  if (wordHits.length > 1) {
    const cands = wordHits.map((i) => normOpts[i]).slice(0, 6).join(' | ');
    return { error: `Ambiguous option for "${want}": ${cands}` };
  }

  // "Hoboken, NJ" and "Hoboken, New Jersey, United States" are the same place.
  const place = /^(.+),\s*([A-Z]{2})$/.exec(w);
  const state = place && US_STATES.get(place[2]!);
  if (state) {
    const long = pickOptionMatch(candidates, `${place[1]}, ${state}`);
    if ('index' in long || long.error.startsWith('Ambiguous')) return long;
  }

  const preview = normOpts.filter(Boolean).slice(0, 8).join(' | ');
  return {
    error: preview ? `No option matches "${want}" (options: ${preview})` : `No option matches "${want}"`,
  };
}

/** Words that tell people what to do in a box, not what it asks. */
export const HINT_ONLY_RE = /^\W*((please )?(type|enter|write|add|start typing|search|select|choose|pick)\b.{0,30}|your (answer|response)|\.*)$/i;

/**
 * What the words around a question add to the question itself: its own title, its choices and "required" marks taken
 * out. Empty when nothing worth reading is left.
 */
export function contextBeyond(prompt: string, title: string, options: string[] = []): string {
  const flat = (s: string) => norm(s.replace(/[*✱]/g, ' '));
  let ctx = flat(prompt);
  const q = flat(title);
  if (q) ctx = ctx.split(q).join(' ');
  // The prompt is cut off at some length: its end can be the first part of a long question.
  for (let n = Math.min(ctx.length, q.length); n >= 20; n--) {
    if (ctx.endsWith(q.slice(0, n))) {
      ctx = ctx.slice(0, -n);
      break;
    }
  }
  for (const o of [...options].map(flat).sort((a, b) => b.length - a.length)) {
    if (o && (ctx.endsWith(o) || o.length > 12)) ctx = ctx.split(o).join(' ');
  }
  ctx = norm(ctx);
  return ctx.replace(/[^\p{L}\p{N}]/gu, '').length >= 6 && !HINT_ONLY_RE.test(ctx) ? ctx : '';
}

/** A list of the world's countries: no need to send it to the chat AI, or to see all of it. */
export const isCountryList = (options: string[]): boolean =>
  options.length > 60 && ['albania', 'canada', 'france'].every((c) => options.some((o) => norm(o).toLowerCase() === c));

/** Lists that usually show a few suggestions first and find the rest as you type. */
const SEARCHED_LIST_RE = /\b(city|town|location|address|school|university|college|major|field of study|company|employer)\b/i;

/** "Location" and "University" are such lists; "Do you plan to go to graduate school?" is a question with a few answers. */
export const isSearchedList = (label: string): boolean => {
  const t = cleanText(label, 200);
  return SEARCHED_LIST_RE.test(t) && t.length <= 60 && !/^(do|does|did|are|is|was|were|will|would|have|has|had|can|could|how (many|much|long))\b/i.test(t);
};

const ROLE_RE = /^\W*(about (the|this) (role|job|position|internship|team)\b.*|(role|position|job) (overview|summary|description)\b.*|overview of the role|what you.?ll (do|get to do|be doing)\b.*|what to expect|(key |general |your )?responsibilities\b.*|the role|in this role\b.*)$/im;
const YEAR_RE = /\b(rising (freshm[ae]n|sophomores?|juniors?|seniors?)|(sophomore|junior|senior)s? (year|standing|or)|(third|fourth|3rd|4th)[- ](or \w+[- ])?year|graduat(e|ing|ion)( date)? (in|between|by|after|before|no later)|(completed|finished)[^.\n]{0,30}\byear|master.?s (student|candidate))\b/i;

/** What an essay needs of a long posting: how the company describes itself, what the job is, and which students it is for. */
export function postingDigest(text: string, about = 450, role = 550): string {
  if (text.length <= about + role + 100) return text;
  const at = ROLE_RE.exec(text)?.index ?? -1;
  const who = text.split('\n').map((l) => l.trim()).find((l) => YEAR_RE.test(l) && l.length < 400);
  const main = at > about ? `${text.slice(0, about)}…\n${text.slice(at, at + role)}…` : `${text.slice(0, about + role)}…`;
  return who && !main.includes(who) ? `${main}\n${who.slice(0, 200)}` : main;
}

/** One question a form asks twice: the text of each stands above the other. */
export function asksTheSame(a: { question: string; context?: string }, b: { question: string; context?: string }): boolean {
  const n = (s?: string) => norm(s ?? '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const [aq, ac, bq, bc] = [n(a.question), n(a.context), n(b.question), n(b.context)];
  // A long text above a question is cut short.
  const same = (q: string, c: string) => q === c || (c.length >= 200 && q.startsWith(c));
  return Boolean(ac && bc) && same(aq, bc) && same(bq, ac) && Math.max(aq.length, bq.length) >= 40;
}

/** "01/2025", "02/2025", ... forty-eight times over: the first, the last, and the rest that is not a month. */
export function shortOptions(options: string[]): string[] {
  const months = options.filter((o) => /^\d{2}\/\d{4}$/.test(o));
  if (months.length < 12) return options;
  return [`${months[0]} to ${months.at(-1)}, every month as MM/YYYY`, ...options.filter((o) => !months.includes(o))];
}

/** A page that says the job is closed or does not exist (a long one is a posting that happens to use such words). */
export const saysJobIsGone = (text: string): boolean =>
  text.length < 1500 &&
  /\b(job|position|posting|role|opening|page|listing)\b[^.\n]{0,40}\b(not found|no longer (open|available|active|accepting)|(is|was|has been) (closed|filled|removed)|does(n.t| not) exist)|no longer accepting applications|couldn.t find (anything|the|this|that)\b/i.test(text);

/** The page's text without the lines that are the form's own questions, choices and buttons: what is left is the posting. */
export function postingOnly(text: string, fields: Pick<FieldIR, 'label' | 'prompt' | 'options'>[]): string {
  const flat = (s: string) => norm(s.replace(/[*✱]/g, ' ')).toLowerCase();
  const form = fields.map((f) => flat(`${f.label} | ${f.prompt} | ${(f.options ?? []).join(' | ')}`));
  const whole = new Set(fields.flatMap((f) => [...f.label.split(' | '), f.prompt, ...(f.options ?? [])].map(flat)));
  const upload = /^(upload( a)? file|attach|browse|choose file|or drag and drop( here)?|submit( your)? application|loading\.*|select\.*)$/;
  // The equal-opportunity notice above the self-identification questions says nothing about the job.
  const legal = /regard to race|equal (employment )?opportunit|self-?identif|federal contractor|voluntary|protected veteran|vevraa|omb control/;
  return text
    .split('\n')
    .filter((l) => {
      const t = flat(l);
      return t && !upload.test(t) && !legal.test(t) && !whole.has(t) && !(t.length >= 20 && form.some((f) => f.includes(t)));
    })
    .join('\n');
}
