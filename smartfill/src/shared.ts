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
export const PROTECTED_RE = new RegExp(
  [
    // Credentials and one-time codes
    String.raw`password|passcode|new-password|current-password|\bpin\b|security question|maiden name`,
    String.raw`\bone.?time\b|\botp\b|\b2fa\b|\bmfa\b|\btotp\b|verification code|captcha`,
    // Government id numbers and money
    String.raw`\bssn\b|social security|tax.?id|\b(tin|ein|itin)\b|passport|driver'?s?.?licen[cs]e|national.?id`,
    String.raw`credit ?card|card number|\bcc-(number|csc|exp|name|type|given-name|family-name)|\bcvv\b|\bcvc\b`,
    String.raw`routing|account number|\biban\b|swift.?(code|bic)|\bbic\b`,
  ].join('|'),
  'i'
);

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
export const FINAL_CTA_RE =
  /\b(submit|send|apply|finish|finali[sz]e|complete|done|place order|pay|purchase|sign and|e-?sign|agree and)\b/i;
export const NEXT_CTA_RE =
  /\b(next|continue|proceed|save (and|&) (next|continue)|go to (the )?next|review)\b|^\s*[›»→>]\s*$|[›»→]\s*$/i;
export function ctaRole(text: string): CtaRole {
  const t = norm(text);
  if (!t || t.length > 60) return 'other';
  if (FINAL_CTA_RE.test(t)) return 'final';
  if (NEXT_CTA_RE.test(t)) return 'next';
  return 'other';
}

/** "Step 3 of 3" or "Step 3/3": the last page of a multi-step form, where even a Continue may submit. */
/** True when the page says it is an earlier step ("Step 1 of 3") and never the last one. */
export function looksLikeEarlierStep(pageText: string): boolean {
  let earlier = false;
  for (const m of pageText.matchAll(/\bstep\s*(\d{1,2})\s*(?:of|\/)\s*(\d{1,2})\b/gi)) {
    const n = Number(m[1]);
    const total = Number(m[2]);
    if (total < 2) continue;
    if (n >= total) return false;
    if (n >= 1) earlier = true;
  }
  return earlier;
}

export function looksLikeLastStep(pageText: string): boolean {
  for (const m of pageText.matchAll(/\bstep\s*(\d{1,2})\s*(?:of|\/)\s*(\d{1,2})\b/gi)) {
    if (Number(m[1]) >= Number(m[2]) && Number(m[2]) > 1) return true;
  }
  return false;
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

export const memoryKey = (origin: string, sig: string): string => `${origin}::${sig}`;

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
