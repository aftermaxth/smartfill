import { dialCodeForCountry } from './profile.ts';
import { expandTemplate, isCountryList, isRealDate, isSearchedList, memoryKey, norm, pickOptionMatch, tokenize } from './shared.ts';
import type {
  Config,
  FieldIR,
  FillPlanItem,
  Rule,
  SiteMemoryMap,
} from './types.ts';

interface CompiledRule {
  rule: Rule;
  re: RegExp | null; // null when the user's regex is invalid
  excludeRe: RegExp | null;
  tokens: Set<string>;
  unitTokens: Set<string> | null;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const SHORT_MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

const DEGREE_GROUPS: RegExp[] = [
  /\b(associate|a\.?s\.?|a\.?a\.?)\b/i,
  /\b(bachelor(?:'s)?|b\.?s\.?|b\.?a\.?|b\.?eng\.?|b\.\s?e\.?|undergraduate)\b/i,
  /\b(master(?:'s)?|m\.?s\.?|m\.?a\.?|m\.?eng\.?|mba)\b/i,
  /\b(doctor(?:ate)?|ph\.?d\.?|d\.?phil\.?)\b/i,
];

/** "BE" is a degree, "to be completed" is not: only the capitals count. */
const degreeText = (s: string): string => s.replace(/\bBE\b/g, 'B.E.').replace(/’/g, "'");

const DEGREE_SUBGROUPS: RegExp[] = [
  /\b(b\.?s\.?(?:c\.?)?|bachelor of science)\b/i,
  /\b(b\.?a\.?|bachelor of arts)\b/i,
  /\b(b\.?eng\.?|b\.\s?e\.?|bachelor of engineering)\b/i,
  /\b(m\.?s\.?(?:c\.?)?|master of science)\b/i,
  /\b(m\.?a\.?|master of arts)\b/i,
  /\b(m\.?eng\.?|master of engineering)\b/i,
  /\bmba\b/i,
  /\b(ph\.?d\.?|d\.?phil\.?|doctor of philosophy)\b/i,
];

/** Sort by priority and compile regexes/tokens once per plan instead of once per field. */
function compileRules(rules: Rule[] = []): CompiledRule[] {
  return [...rules]
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
    .map((rule) => {
      let re: RegExp | null = null;
      try {
        re = new RegExp(rule.match, 'i');
      } catch {
        re = null;
      }
      let excludeRe: RegExp | null = null;
      if (rule.excludeMatch) {
        try {
          excludeRe = new RegExp(rule.excludeMatch, 'i');
        } catch {
          excludeRe = null;
        }
      }
      return {
        rule,
        re,
        excludeRe,
        tokens: tokenize(String(rule.match ?? '').replace(/[\\^$.*+?()[\]{}|]/g, ' ')),
        unitTokens: rule.unit ? tokenize(rule.unit) : null,
      };
    });
}

function unitOk(cr: CompiledRule, have: Set<string>): boolean {
  if (!cr.unitTokens) return true;
  for (const t of cr.unitTokens) if (have.has(t)) return true;
  return false;
}

// Filler words carry no meaning for matching: "authorized to work" must not match
// "why do you want to work here" just because both contain "to" and "work".
const STOPWORDS = new Set(
  'a an and are as at be by can do does for from have how i if in is it me my of on or our please the this to was we what when where which who why will with would you your'.split(' ')
);

function meaningful(tokens: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const t of tokens) if (!STOPWORDS.has(t) && t.length > 1) out.add(t);
  return out;
}

function canonicalizeAnswerQuestion(s: string): string {
  return norm(s)
    .toLowerCase()
    .replace(/\b(at|for|with|to join)\s+[a-z0-9][a-z0-9\s.&'-]{1,40}\??$/i, '')
    .replace(/\binterested in (working|interning|joining)\b/g, 'want work')
    .replace(/\bwould you like to work\b/g, 'want work')
    .replace(/\bjoining\b/g, 'want work')
    .replace(/\byears of age or older\b/g, 'or older')
    .replace(/\byears old or older\b/g, 'or older')
    .replace(/\bat least (\d+)\b/g, '$1')
    .replace(/\b(in the past|ever|previously|before)\b/g, 'previously')
    .replace(/\b(screening|check)\b/g, 'check')
    .replace(/\b(authorised|eligible|permitted|allowed)\b/g, 'authorized');
}

const ANSWER_INTENT_WORDS = new Set(['why', 'previously', 'willing', 'older']);

function answerTokens(raw: string): Set<string> {
  const base = tokenize(canonicalizeAnswerQuestion(raw));
  const out = meaningful(base);
  for (const w of ANSWER_INTENT_WORDS) if (base.has(w)) out.add(w);
  return out;
}

function fuzzyScore(allRuleTokens: Set<string>, allFieldTokens: Set<string>): number {
  const ruleTokens = meaningful(allRuleTokens);
  const fieldTokens = meaningful(allFieldTokens);
  if (ruleTokens.size === 0) return 0;
  let hits = 0;
  for (const t of ruleTokens) if (fieldTokens.has(t)) hits++;
  const ratio = hits / ruleTokens.size;
  return ratio >= 0.65 && hits >= 1 ? 0.55 + ratio * 0.25 : 0;
}

function answerFuzzyScore(ruleMatchRaw: string, fieldText: string): number {
  const ruleTokens = answerTokens(ruleMatchRaw.replace(/\\(.)/g, '$1'));
  const fieldTokens = answerTokens(fieldText);
  if (ruleTokens.size === 0) return 0;
  let hits = 0;
  for (const t of ruleTokens) if (fieldTokens.has(t)) hits++;
  const ratio = hits / ruleTokens.size;
  return ratio >= 0.65 && hits >= 1 ? 0.62 + ratio * 0.22 : 0;
}

function parseIsoUtc(iso?: string): number | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso.trim())) return null;
  const [y, m, d] = iso.trim().split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!);
}

function parseSingleDateToken(raw: string, fallbackYear: number): { ts: number; hasYear: boolean } | null {
  const s = norm(raw).replace(/^(mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?,?\s+/i, '');
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return { ts: Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])), hasYear: true };

  m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(s);
  if (m) {
    const mon = Number(m[1]);
    const day = Number(m[2]);
    let yr = m[3] ? Number(m[3]) : fallbackYear;
    if (yr < 100) yr += 2000;
    if (mon >= 1 && mon <= 12 && day >= 1 && day <= 31) {
      return { ts: Date.UTC(yr, mon - 1, day), hasYear: Boolean(m[3]) };
    }
  }

  m = /^([a-z]{3,9})\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?$/i.exec(s);
  if (m) {
    const mon = SHORT_MONTHS[m[1]!.toLowerCase()];
    const day = Number(m[2]);
    const yr = m[3] ? Number(m[3]) : fallbackYear;
    if (mon && day >= 1 && day <= 31) {
      return { ts: Date.UTC(yr, mon - 1, day), hasYear: Boolean(m[3]) };
    }
  }
  return null;
}

function parseDateRangeOption(opt: string, fallbackYear: number): { start: number; end: number } | null {
  const cleaned = norm(opt).replace(/\(.*?\)/g, '').trim();
  const sep = /\s+(?:-|–|—|to|through)\s+|(?<=\d)\s*[-–—]\s*(?=\d)|(?<=\d{4})\s*[-–—]\s*(?=[a-z])/i;
  const parts = cleaned.split(sep).map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 2) return null;
  const s = parseSingleDateToken(parts[0]!, fallbackYear);
  const e = parseSingleDateToken(parts[1]!, fallbackYear);
  if (!s || !e) return null;
  let endTs = e.ts;
  if (endTs < s.ts && !e.hasYear) {
    const dt = new Date(endTs);
    endTs = Date.UTC(dt.getUTCFullYear() + 1, dt.getUTCMonth(), dt.getUTCDate());
  }
  return { start: s.ts, end: endTs };
}

function resolveAvailabilityWindow(
  field: FieldIR,
  fullHaystack: string,
  profile?: Record<string, string>
): string | null {
  if (!field.options || field.options.length < 2) return null;
  if (!['choice', 'select', 'combo'].includes(field.kind)) return null;
  if (!/\b(availab|window|cohort|session|term|internship|dates?|schedule)\b/i.test(fullHaystack)) return null;
  const availStart = parseIsoUtc(profile?.startDate);
  const availEnd = parseIsoUtc(profile?.endDate);
  if (availStart === null && availEnd === null) return null;

  const refYear = new Date((availStart ?? availEnd)!).getUTCFullYear();
  const parsed = field.options.map((opt) => ({ opt, range: parseDateRangeOption(opt, refYear) }));
  const validCount = parsed.filter((p) => p.range !== null).length;
  if (validCount < 2) return null;

  const fits = parsed
    .filter(
      (p) =>
        p.range &&
        (availStart === null || p.range.start >= availStart) &&
        (availEnd === null || p.range.end <= availEnd)
    )
    .map((p) => p.opt);

  if (fits.length === 0 || fits.length >= validCount) return null;
  if (fits.length === 1) return fits[0]!;
  return field.multi ? fits.join(', ') : null;
}

const GRADUATION_RE = /graduat|(complete|finish|earn|receive)[^?]*\bdegree\b|\bdegree\b[^?]*(complet|finish|conferr)/i;
const longDate = (iso: string): string => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m! - 1]} ${d}, ${y}`;
};

function adaptRuleValue(
  rule: Rule,
  rawValue: string,
  field: FieldIR,
  haystack: string,
  fullHaystack: string,
  profile?: Record<string, string>
): string {
  let value = rawValue;

  if (rule.key === 'sponsorship' && /\bwithout\b[\w\s,]{0,24}\bsponsor/i.test(fullHaystack)) {
    if (/^no$/i.test(value.trim())) value = 'Yes';
    else if (/^yes$/i.test(value.trim())) value = 'No';
  }

  if (rule.key === 'phone' && field.phoneCountry && !/^\+/.test(value.trim())) {
    const dial = norm(profile?.phoneCountryCode || dialCodeForCountry(profile?.country));
    if (/^\+\d{1,3}$/.test(dial)) {
      const escapedDial = dial.replace('+', '\\+');
      if (!new RegExp(`(^|\\D)${escapedDial}(\\D|$)`).test(field.phoneCountry)) {
        value = `${dial} ${value.trim()}`;
      }
    }
  }

  if (rule.key === 'phoneCountryCode' && field.options?.length) {
    const country = norm(profile?.country);
    const dial = norm(profile?.phoneCountryCode || dialCodeForCountry(country));
    const hasCountryAndDial = field.options.some((o) => /[a-z]{3,}/i.test(o) && /\+\d+/.test(o));
    const hasPureDial = field.options.some((o) => /^\+\d+/.test(norm(o)));
    if (hasCountryAndDial && country) value = country;
    else if (hasPureDial && dial) value = dial;
    else if (country) value = country;
  }

  // "What is your location?" with a list of countries.
  if (rule.key === 'city' && field.options?.length && 'error' in pickOptionMatch(field.options, value)) {
    const country = norm(profile?.country);
    if (country && (isCountryList(field.options) || field.options.some((o) => norm(o).toLowerCase() === country.toLowerCase()))) value = country;
  }

  if (rule.key === 'degree' && field.options?.length) {
    const low = value.trim().toLowerCase();
    const direct = field.options.some((o) => o.trim().toLowerCase() === low);
    if (!direct) {
      const sub = DEGREE_SUBGROUPS.find((re) => re.test(degreeText(value)));
      if (sub) {
        const subHits = field.options.filter((o) => sub.test(degreeText(o)));
        if (subHits.length === 1) value = subHits[0]!;
        else {
          const grp = DEGREE_GROUPS.find((re) => re.test(degreeText(value)));
          // The one choice of this level that does not name another degree: "Bachelor's Degree (or equivalent)", "Undergraduate".
          const level = grp && !subHits.length
            ? field.options.filter((o) => grp.test(degreeText(o)) && !DEGREE_SUBGROUPS.some((re) => re.test(degreeText(o))))
            : [];
          const generic = grp
            ? field.options.filter(
                (o) =>
                  /^bachelor(?:['’]s)?(?:\s+degree)?$|^master(?:['’]s)?(?:\s+degree)?$|^associate(?:['’]s)?(?:\s+degree)?$|^doctor(?:ate)?$/i.test(norm(o)) &&
                  grp.test(o.replace(/’/g, "'"))
              )
            : [];
          if (level.length === 1) value = level[0]!;
          else if (generic.length === 1) value = generic[0]!;
          // Never look for the bare letters among the choices: "BE" is in "to be completed".
          else if (/^b\.?\s?e\.?$/i.test(value.trim())) value = 'Bachelor of Engineering';
        }
      } else {
        const grp = DEGREE_GROUPS.find((re) => re.test(degreeText(value)));
        const grpHits = grp ? field.options.filter((o) => grp.test(degreeText(o))) : [];
        if (grpHits.length === 1) value = grpHits[0]!;
      }
    }
  }

  const title = norm(field.label.split(' | ')[0]);
  // A calendar box takes a whole date: "May 2029" is not one, the saved end of the education is.
  const eduEnd = norm(profile?.eduEndDate);
  if (field.kind === 'date' && !isRealDate(value.trim()) && isRealDate(eduEnd) && GRADUATION_RE.test(title)) value = eduEnd;

  // One text box that asks for several things: "University, major", "What degree and field of study", "dates to start and finish".
  if (field.kind === 'input' && !field.options?.length && title.length < 120) {
    if (/^(school|degree|major)$/.test(rule.key ?? '')) {
      const asked = ([['degree', /\bdegree\b|\bundergrad/i], ['major', /\bmajor\b|field of study|discipline|area of study/i], ['school', /\b(school|university|college|institution)\b/i]] as const)
        .filter(([k, re]) => re.test(title) && norm(profile?.[k]));
      if (asked.length > 1) value = asked.map(([k]) => norm(profile![k])).join(', ');
    } else if (rule.key === 'startDate' && /\bstart\b.*\b(end|finish)\b/i.test(title) && isRealDate(norm(profile?.endDate)) && isRealDate(value.trim())) {
      return `${longDate(value.trim())} to ${longDate(norm(profile!.endDate))}`;
    }
  }

  if (rule.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) && field.kind !== 'select' && field.kind !== 'date') {
    const [year, monStr] = value.trim().split('-');
    const monthName = MONTHS[Number(monStr) - 1] ?? '';
    const isMonthField =
      /\bmonth\b/i.test(haystack) ||
      Boolean(field.options?.some((o) => /^january$/i.test(o.trim())));
    const isYearField = /\byear\b/i.test(haystack) || /^\s*yyyy\s*$/i.test(field.label);
    if (isMonthField && monthName) {
      if (field.options?.length) {
        const match =
          field.options.find((o) => o.trim().toLowerCase() === monthName.toLowerCase()) ??
          field.options.find((o) => o.trim().toLowerCase().startsWith(monthName.slice(0, 3).toLowerCase())) ??
          field.options.find((o) => Number(o.trim()) === Number(monStr));
        if (match) value = match;
        else value = monthName;
      } else {
        value = monthName;
      }
    } else if (isYearField && year) {
      value = year;
    }
  }

  return value;
}

/** Follow-ups to another answer, and questions that want a piece of writing: never a line from My info. */
const FOLLOW_UP_RE =
  /^\W*(optional\W+)?if (yes|no|so|other|you (selected|answered|chose|checked)|["“'‘])|(\(|—|–|-|,)\s*(required\s+)?if\s+(yes|no|so|other|you (selected|answered|chose|checked))\b/i;
const WRITING_RE =
  /\b(tell us|describe|explain|elaborate|expand on|comments?|accomplishments?|achievements?|in your own words|why (do|did|are|would|should)|what (about|excites|interests|motivates|draws))\b/i;

/** "If citizenship status is Other, please explain": only an answer meant for the other case belongs here, not the status itself. */
const IF_OTHER_RE =
  /(?:^\W*(optional\W+)?if|\(|—|–|-|,)\s*[^?]{0,60}\bother\b[^?]*\b(explain|specify|describe)\b|\b(explain|specify|describe)\b[^?]{0,60}\bif\s+other\b/i;

const NEGATION_RE =
  /\b(?:not(?!\s+(?:applicable|only)\b)|never|no longer|don['’]?t|do not|doesn['’]?t|does not|didn['’]?t|did not|aren['’]?t|are not|isn['’]?t|is not|won['’]?t|will not|can['’]?t|cannot|unable to|neither)\b/i;

/** Only the question itself counts, not a remark after it ("This role does not offer sponsorship.") or a condition ("if you are not local"). */
function hasNegation(text: string): boolean {
  const asked = text.match(/[^.?!]*\?/g)?.join(' ') ?? text;
  const cleaned = asked.replace(/\b(?:whether or not|(?:even )?if\b[^,?]*|unless\b[^,?]*)/gi, '');
  return NEGATION_RE.test(cleaned);
}

/** Skip profile/saved-answer yes/no values when the question negates the saved wording. */
function negationMismatch(rule: Rule, title: string): boolean {
  if (!rule.key) return false;
  const ruleText = rule.key === '__answer__' ? rule.match.replace(/\\(.)/g, '$1') : '';
  return hasNegation(title) !== hasNegation(ruleText);
}

/** May this rule answer this question at all? My info only; the user's own rules and saved answers say what they mean. */
function profileMayAnswer(rule: Rule, title: string): boolean {
  if (IF_OTHER_RE.test(title) && !/\bother\b|\bif\b|specify|explain/i.test(rule.match.replace(/\\[bW]/g, ' '))) return false;
  if (!rule.key || rule.key === '__answer__' || rule.key === 'coverLetter') return true;
  return !FOLLOW_UP_RE.test(title) && !WRITING_RE.test(title);
}

/** "Please list your countries of citizenship" in a text box: a saved Yes or No is the answer to some other question. */
const NAMES_SOMETHING_RE = /\b(please|kindly) (list|name|provide|specify|enter|state)\b|^\W*(list|name|which|what|how many|when|where)\b/i;
const saysNothing = (field: FieldIR, title: string, value: string): boolean =>
  /^(yes|no)$/i.test(value.trim()) &&
  ((field.kind === 'input' && !field.options?.length && NAMES_SOMETHING_RE.test(title)) || (field.kind === 'combo' && isSearchedList(title)));

/** A value for a question with fixed choices must be one of them; otherwise the question is better left open. */
function fitsOptions(field: FieldIR, rule: Rule, value: string): boolean {
  if (field.kind === 'date' && !isRealDate(value.trim())) return false;
  const opts = (field.options ?? []).filter((o) => norm(o));
  // A choice between spans of dates is settled by both ends (resolveAvailabilityWindow), never by one day.
  if (rule.type === 'date' && opts.length > 1 && opts.every((o) => parseDateRangeOption(o, 2000))) return false;
  if (rule.key === '__answer__' || rule.type === 'date' || opts.length < 2 || field.optionsComplete === false) return true;
  const fits = (v: string) => 'index' in pickOptionMatch(opts, v);
  return fits(value) || (Boolean(field.multi) && value.split(/\s*[;,\n]\s*/).filter(Boolean).every(fits));
}

export function resolveField(
  field: FieldIR,
  origin: string,
  config: Config,
  memory: SiteMemoryMap,
  overrides: Record<string, string> = {},
  compiled: CompiledRule[] = compileRules(config.rules)
): FillPlanItem | null {
  // Protected fields and uploads are always the user's to do.
  if (field.protected || field.kind === 'file') return null;

  const ov = overrides[field.id];
  if (ov !== undefined && ov !== '') {
    return { fieldId: field.id, value: ov, source: 'override', confidence: 1 };
  }

  const isRepeat = (field.repeatIndex ?? 0) > 0;
  if (!isRepeat) {
    const mem = memory[memoryKey(origin, field.signature)];
    if (mem && mem.value !== '') {
      return { fieldId: field.id, value: mem.value, source: 'memory', confidence: 0.98 };
    }
  }

  const unitHave = tokenize(`${field.suffix} ${field.prompt}`);
  const haystack = norm(`${field.prefix} ${field.label} ${field.suffix}`);
  const fullHaystack = norm(`${haystack} ${field.prompt}`);

  const title = norm(field.label.split(' | ')[0]);
  const isYesNoQuestion =
    Boolean(field.options?.length) &&
    field.options!.every((o) => /^(yes|no)\b/i.test(norm(o)));

  const tryRules = (minPriority: number, maxPriority: number, where: 'own words' | 'words around it'): FillPlanItem | null => {
    for (const [targetText, conf] of [where === 'own words' ? ([haystack, 0.92] as const) : ([fullHaystack, 0.8] as const)]) {
      for (const cr of compiled) {
        const p = cr.rule.priority ?? 0;
        if (p < minPriority || p > maxPriority) continue;
        if (!cr.re || !unitOk(cr, unitHave)) continue;
        if (cr.excludeRe && cr.excludeRe.test(fullHaystack)) continue;
        if (!cr.re.test(targetText) || !profileMayAnswer(cr.rule, title)) continue;
        if (isYesNoQuestion && negationMismatch(cr.rule, title)) continue;
        const expanded = expandTemplate(cr.rule.value, config.vars ?? {});
        if (!expanded) continue;
        const value = adaptRuleValue(cr.rule, expanded, field, haystack, fullHaystack, config.profile);
        if (isYesNoQuestion && !/^(yes|no|true|false)\b/i.test(norm(value))) continue;
        if (!fitsOptions(field, cr.rule, value) || saysNothing(field, title, value)) continue;
        const country = cr.rule.key === 'phone' && field.phoneCountry ? (config.profile?.country || config.profile?.phoneCountryCode) : undefined;
        return { fieldId: field.id, value, type: cr.rule.type, source: 'rule', confidence: conf, ...(country ? { country } : {}) };
      }
    }
    return null;
  };

  // Hand-written rules and saved answers run first.
  const explicitOrAnswer = tryRules(-0.99, Infinity, 'own words');
  if (explicitOrAnswer) return explicitOrAnswer;

  // Date-range availability window matching (using saved startDate/endDate).
  const availMatch = isRepeat ? null : resolveAvailabilityWindow(field, fullHaystack, config.profile);
  if (availMatch) {
    return { fieldId: field.id, value: availMatch, type: 'choice', source: 'rule', confidence: 0.9 };
  }

  // General profile rules (first entry only for repeating "Add another" blocks).
  // What the question itself says comes before what stands around it, whoever wrote the rule.
  const profileHit = isRepeat
    ? tryRules(-0.99, Infinity, 'words around it')
    : (tryRules(-Infinity, -1, 'own words') ?? tryRules(-0.99, Infinity, 'words around it') ?? tryRules(-Infinity, -1, 'words around it'));
  if (profileHit) return profileHit;

  // Fuzzy token fallback (prioritizing reworded saved answers before generic rules).
  const fieldTokens = tokenize(`${field.label} ${field.prefix} ${field.suffix}`);
  let best: { rule: Rule; score: number } | null = null;
  for (const cr of compiled) {
    if (isRepeat && (cr.rule.priority ?? 0) <= -1) continue;
    if (!unitOk(cr, unitHave)) continue;
    // "^date" means a question that starts with it: one common word must not reach "What date will you complete your degree?".
    if (/^\^/.test(cr.rule.match) && meaningful(cr.tokens).size < 2) continue;
    if ((cr.excludeRe && cr.excludeRe.test(fullHaystack)) || !profileMayAnswer(cr.rule, title)) continue;
    if (isYesNoQuestion && negationMismatch(cr.rule, title)) continue;
    const score =
      cr.rule.key === '__answer__'
        ? answerFuzzyScore(cr.rule.match, `${field.label} ${field.prefix} ${field.suffix}`)
        : fuzzyScore(cr.tokens, fieldTokens);
    if (score <= (best?.score ?? 0)) continue;
    const expanded = expandTemplate(cr.rule.value, config.vars ?? {});
    if (!expanded) continue;
    const adapted = adaptRuleValue(cr.rule, expanded, field, haystack, fullHaystack, config.profile);
    if (isYesNoQuestion && !/^(yes|no|true|false)\b/i.test(norm(adapted))) continue;
    if (!fitsOptions(field, cr.rule, adapted) || saysNothing(field, title, adapted)) continue;
    best = { rule: cr.rule, score };
  }
  if (best) {
    const expanded = expandTemplate(best.rule.value, config.vars ?? {});
    if (expanded) {
      const value = adaptRuleValue(best.rule, expanded, field, haystack, fullHaystack, config.profile);
      return {
        fieldId: field.id,
        value,
        type: best.rule.type,
        source: 'fuzzy',
        confidence: best.score,
      };
    }
  }

  return null;
}

export function buildFillPlan(
  fields: FieldIR[],
  origin: string,
  config: Config,
  memory: SiteMemoryMap,
  overrides: Record<string, string> = {}
): FillPlanItem[] {
  const plan: FillPlanItem[] = [];
  const compiled = compileRules(config.rules);
  for (const f of fields) {
    const item = resolveField(f, origin, config, memory, overrides, compiled);
    if (item) plan.push(item);
  }
  return plan;
}
