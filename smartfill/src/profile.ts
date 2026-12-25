import { norm } from './shared.ts';
import type { Config, FieldIR, Rule } from './types.ts';

/**
 * The job seeker's own info, typed once in "My info" and turned into fill rules.
 * `match` is tested (case-insensitive) against each field's label and nearby text.
 */
export interface ProfileField {
  key: string;
  label: string;
  match: string;
  excludeMatch?: string;
  group: 'You' | 'Contact' | 'Work' | 'Common questions' | 'Education';
  input?: 'text' | 'email' | 'tel' | 'url' | 'date' | 'yesno' | 'textarea';
  placeholder?: string;
  type?: Rule['type'];
}

export const COUNTRY_DIAL_CODES: Record<string, string> = {
  'united states': '+1',
  'united states of america': '+1',
  us: '+1',
  usa: '+1',
  canada: '+1',
  'united kingdom': '+44',
  uk: '+44',
  'great britain': '+44',
  germany: '+49',
  france: '+33',
  india: '+91',
  japan: '+81',
  australia: '+61',
  brazil: '+55',
  mexico: '+52',
  finland: '+358',
  sweden: '+46',
  norway: '+47',
  denmark: '+45',
  switzerland: '+41',
  netherlands: '+31',
  ireland: '+353',
  spain: '+34',
  italy: '+39',
  poland: '+48',
  singapore: '+65',
  'south korea': '+82',
  israel: '+972',
  'new zealand': '+64',
  taiwan: '+886',
};

export function dialCodeForCountry(country?: string): string {
  const c = (country ?? '').trim().toLowerCase();
  if (!c) return '';
  if (/^\+\d{1,3}$/.test(c)) return c;
  return COUNTRY_DIAL_CODES[c] ?? '';
}

/** Questions about where the user found the job: their answers name a source, never the user's own URL. */
const SOURCE_QUESTION =
  'how did you|where did you|hear(d)? about|find out about|learn(ed)? about|come across|(referral|application|recruiting|lead|job) source|source of (this|your) application';

/**
 * Questions about someone else (a reference, a manager, whoever referred the user, an emergency
 * contact): the user's own name, email, phone and links never go there.
 */
const SOMEONE_ELSE =
  "\\b(references?|referee|referr(er|er's|ing)|referred (you|by)|referral('s)? (name|e-?mail|phone|contact)|recommender|emergency|next of kin|(current|previous|former|direct|line|your) (manager|supervisor|boss)|(manager|supervisor|boss)('s)? (name|e-?mail|phone|contact|reference))\\b";

/** Signature / e-sign fields must never be auto-filled from the user's name without explicit user action. */
const SIGNATURE = "\\b(e-?sign|signature|initial(s)? here|to sign|sign (here|below|by))\\b";

export const PROFILE_FIELDS: ProfileField[] = [
  { key: 'firstName', label: 'First name', group: 'You', match: 'first[ _-]?name|given name|forename', excludeMatch: `${SOMEONE_ELSE}|${SIGNATURE}` },
  { key: 'lastName', label: 'Last name', group: 'You', match: 'last[ _-]?name|surname|family name', excludeMatch: `${SOMEONE_ELSE}|${SIGNATURE}` },
  { key: 'fullName', label: 'Full name', group: 'You', match: '^(your |full |legal )?name\\b|full name|legal name', excludeMatch: `${SOMEONE_ELSE}|${SIGNATURE}`, placeholder: 'Optional' },
  { key: 'email', label: 'Email', group: 'Contact', input: 'email', match: 'e-?mail', excludeMatch: SOMEONE_ELSE },
  {
    key: 'phoneCountryCode',
    label: 'Phone country code',
    group: 'Contact',
    match: 'phone\\s*country\\s*code|country\\s*(dial|calling)?\\s*code|dial(ing)?\\s*code|calling\\s*code',
    excludeMatch: SOMEONE_ELSE,
    placeholder: 'e.g. +1',
  },
  { key: 'phone', label: 'Phone', group: 'Contact', input: 'tel', match: 'phone|mobile|cell(ular)?\\b|telephone', excludeMatch: `${SOMEONE_ELSE}|(?:^|[\\s_-])(?:extension|ext)(?=$|[\\s_.-])(?!\\s*optional)` },
  {
    key: 'country',
    label: 'Country',
    group: 'Contact',
    match: '^(select |your |which )?country\\b|country\\s*/\\s*region|country of residence|country of work|\\bcountry\\b(?!\\s*(code|of\\s+citizenship|citizenship|where))',
    excludeMatch: '\\b(citizens?|citizenship|phone\\s*country\\s*code|dial\\s*code|authorized|legally|eligible|permitted|allowed|sponsor|job is located|position is located)\\b',
    placeholder: 'e.g. United States',
  },
  { key: 'city', label: 'City', group: 'Contact', match: '\\bcity\\b|location|where are you (based|located)', placeholder: 'e.g. Hoboken, NJ',
    // Where the job is, or where the user would like to work, is a choice about this job.
    excludeMatch: `appl(y|ying) (for|to)|prefer|interested|(office|job|work|site|role|position|posting|internship) locations?|locations? (availab|you)|willing|relocat|${SOMEONE_ELSE}` },
  // "How did you hear about us? (LinkedIn, Company website...)" asks for a source, not the user's own URL.
  { key: 'linkedin', label: 'LinkedIn URL', group: 'Contact', input: 'url', match: 'linkedin', excludeMatch: `${SOURCE_QUESTION}|${SOMEONE_ELSE}` },
  {
    key: 'website',
    label: 'Website or portfolio',
    group: 'Contact',
    input: 'url',
    match: 'website|portfolio|personal (site|url|link|page)|homepage|\\bblog\\b',
    excludeMatch: `${SOURCE_QUESTION}|${SOMEONE_ELSE}`,
  },
  { key: 'currentCompany', label: 'Current company', group: 'Work', match: 'current (company|employer)|company name|^employer' },
  { key: 'currentTitle', label: 'Current job title', group: 'Work', match: 'current (job )?title|current (role|position)|job title' },
  { key: 'yearsExperience', label: 'Years of experience', group: 'Work', match: 'years of (\\w+ )?experience|how many years', placeholder: 'e.g. 7' },
  { key: 'salary', label: 'Desired salary', group: 'Work', match: 'salary|compensation|pay expectation|desired pay', placeholder: 'e.g. $120,000' },
  {
    key: 'startDate',
    label: 'Earliest start date',
    group: 'Work',
    input: 'date',
    type: 'date',
    match: 'earliest (start|availability)|when can you start|available to start|availability date|\\bstart date\\b',
    excludeMatch: '\\b(education|academic|school|university|college|degree|discipline|major|graduation|grad|employer|employment|work history|previous|former)\\b|\\bstart date (month|year)\\b',
  },
  {
    key: 'endDate',
    label: 'Availability end date',
    group: 'Work',
    input: 'date',
    type: 'date',
    match: 'latest (end|availability)|availability end|available until|end of availability',
    excludeMatch: '\\b(education|academic|school|university|college|degree|discipline|major|graduation)\\b',
  },
  {
    key: 'workAuth',
    label: 'Authorized to work in the country you apply in?',
    group: 'Common questions',
    input: 'yesno',
    match: 'authori[sz]ed to work|legally (authori[sz]ed|eligible|able|permitted|allowed) to work|work authori[sz]ation|eligible to work|right to work|unrestricted work',
    excludeMatch: '\\bcitizen(ship)?\\b|16 years of age|age of majority|^\\W*(do|does|will|would) you\\b[^?]{0,60}\\b(require|need)\\b[^?]{0,25}\\bsponsor',
  },
  {
    key: 'sponsorship',
    label: 'Need visa sponsorship?',
    group: 'Common questions',
    input: 'yesno',
    match: 'sponsor|visa sponsorship|immigration sponsorship|require (employer|company) to sponsor|\\b(h-?1b|opt|cpt)\\b.*sponsor',
  },
  { key: 'relocate', label: 'Willing to relocate?', group: 'Common questions', input: 'yesno', match: 'relocat' },
  {
    key: 'hearAbout',
    label: 'How you usually hear about jobs',
    group: 'Common questions',
    match:
      'how did you (hear|find|learn|discover)|where did you (hear|find|see|learn|discover)|come across|referral source|application source|' +
      'recruiting (source|channel)|how you heard|(job|candidate|lead) source|^\\s*source\\s*$',
    excludeMatch: 'referred by an? (employee|current)|open source|employee referral name',
    placeholder: 'e.g. LinkedIn',
  },
  { key: 'coverLetter', label: 'Cover letter', group: 'Common questions', input: 'textarea', match: 'cover letter' },
  { key: 'school', label: 'School or university', group: 'Education', match: '\\bschool\\b|university|college|institution',
    excludeMatch: '\\b(when|begin|began|start(ed)?|return(ing)?|dates?|year|month|gpa|clubs?|groups?|membership|high school|employees?|relatives?)\\b' },
  { key: 'degree', label: 'Degree', group: 'Education', match: '\\bdegree\\b|education level|highest level of education',
    excludeMatch: '\\b(when|begin|began|start(ed)?|dates?|year|month|gpa|major|specify)\\b', placeholder: 'e.g. B.S.' },
  { key: 'major', label: 'Field of study', group: 'Education', match: '\\bmajor\\b|field of study|discipline|area of study|concentration' },
  {
    key: 'eduStartDate',
    label: 'Education start date',
    group: 'Education',
    input: 'date',
    type: 'date',
    match: '(education|academic|school|university|college).*start\\s*(date|month|year)|\\bstart date (month|year)\\b',
  },
  {
    key: 'eduEndDate',
    label: 'Education end date',
    group: 'Education',
    input: 'date',
    type: 'date',
    match: '(education|academic|school|university|college).*end\\s*(date|month|year)|\\bend date (month|year)\\b',
  },
  { key: 'gradYear', label: 'Graduation year', group: 'Education', match: 'graduation (date|year)|year of graduation|expected graduation|when (will|do|are) you (\\w+ (to )?)?graduat|what year[^?]*(graduat|(finish|complet)[^?]*degree)|what date[^?]*(complet|finish)[^?]*degree', placeholder: 'e.g. 2018' },
];

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The rules SmartFill actually runs: hand-written rules first, then answers the user
 * saved for specific questions, then the general profile. Higher priority runs first.
 */
export function effectiveConfig(cfg: Config): Config {
  const rawProfile = cfg.profile ?? {};
  const profile: Record<string, string> = { ...rawProfile };
  if (!(profile.fullName ?? '').trim() && profile.firstName?.trim() && profile.lastName?.trim()) {
    profile.fullName = `${profile.firstName.trim()} ${profile.lastName.trim()}`;
  }
  if (!(profile.phoneCountryCode ?? '').trim() && profile.country?.trim()) {
    const inferredDial = dialCodeForCountry(profile.country);
    if (inferredDial) profile.phoneCountryCode = inferredDial;
  }

  const answerRules: Rule[] = (cfg.answers ?? [])
    .filter((a) => a.question.trim() && a.answer.trim())
    .map((a) => ({
      match: escapeRegex(a.question.trim()),
      value: a.answer,
      priority: -0.5,
      key: '__answer__',
    }));

  const profileRules: Rule[] = PROFILE_FIELDS.filter((f) => (profile[f.key] ?? '').trim()).map((f) => ({
    // A GitHub question gets the website only if that is a GitHub address.
    match: f.key === 'website' && /github\.com/i.test(profile.website!) ? `${f.match}|github` : f.match,
    excludeMatch: f.excludeMatch,
    value: profile[f.key]!,
    type: f.type,
    priority: -1,
    key: f.key,
  }));

  if (!(profile.eduEndDate ?? '').trim() && (profile.gradYear ?? '').trim()) {
    profileRules.push({
      match: '(education|academic|school|university|college).*end\\s*(date\\s*)?year|\\bend date year\\b',
      value: profile.gradYear!.trim(),
      priority: -1.1,
      key: 'gradYear',
    });
  }

  return {
    ...cfg,
    profile,
    vars: { ...profile, ...(cfg.vars ?? {}) },
    rules: [...(cfg.rules ?? []), ...answerRules, ...profileRules],
  };
}

export function profileIsEmpty(cfg: Config): boolean {
  return !Object.values(cfg.profile ?? {}).some((v) => v && v.trim());
}

/**
 * Returns true when a My info profile appears to hold demo/sample persona data
 * (such as RFC 2606 example.com addresses or the built-in Ada Lovelace / Sam Rivera demos).
 * Returns false for empty profiles and for real or non-example test profiles.
 */
export function looksLikeSample(profile?: Record<string, string> | null): boolean {
  if (!profile || typeof profile !== 'object') return false;
  const vals = Object.values(profile).map((v) => (typeof v === 'string' ? v.trim() : ''));
  if (!vals.some(Boolean)) return false;

  const get = (k: string) => (typeof profile[k] === 'string' ? profile[k]!.trim().toLowerCase() : '');
  const email = get('email');
  const first = get('firstName');
  const last = get('lastName');
  const full = get('fullName');
  const phone = get('phone');
  const linkedin = get('linkedin');
  const website = get('website');
  const company = get('currentCompany');

  if (email && /@([a-z0-9-]+\.)*example\.(com|org|net)$/i.test(email)) return true;
  if ((first === 'ada' && last === 'lovelace') || full === 'ada lovelace') return true;
  if ((first === 'sam' && last === 'rivera') || full === 'sam rivera') return true;
  if (company === 'analytical engines') return true;

  const hasSampleUrl =
    /(^|\/\/|\.)example\.(com|org|net)(\/|$)/i.test(linkedin) ||
    /(^|\/\/|\.)example\.(com|org|net)(\/|$)/i.test(website) ||
    /linkedin\.com\/in\/ada\b/i.test(linkedin);
  const hasSamplePhone = ['555-123-4567', '(555) 123-4567', '201-555-0123'].includes(phone);
  if (hasSampleUrl && (first === 'ada' || first === 'sam' || hasSamplePhone || !first)) return true;

  return false;
}

/**
 * Returns ProfileField definitions asked for by `questions` that are missing from `cfg`
 * (or all matching ProfileFields when `cfg` is omitted, e.g. when passed unanswered questions).
 * Skips protected fields, file upload widgets, and (when `cfg` is provided) already-filled fields.
 */
export function missingProfileFields(
  questions: FieldIR[],
  cfg?: Config | Record<string, string>
): ProfileField[] {
  let profile: Record<string, string> | undefined;
  if (cfg) {
    if ('rules' in cfg || 'vars' in cfg || 'profile' in cfg || 'answers' in cfg) {
      profile = (cfg as Config).profile ?? {};
    } else {
      profile = cfg as Record<string, string>;
    }
  }

  const hasValue = (key: string): boolean => {
    if (!profile) return false;
    if ((profile[key] ?? '').trim()) return true;
    if (key === 'fullName' && (profile.firstName ?? '').trim() && (profile.lastName ?? '').trim()) {
      return true;
    }
    if (key === 'phoneCountryCode' && (profile.country ?? '').trim() && dialCodeForCountry(profile.country)) {
      return true;
    }
    return false;
  };

  const compiled = PROFILE_FIELDS.map((field) => ({
    field,
    re: new RegExp(field.match, 'i'),
    excludeRe: field.excludeMatch ? new RegExp(field.excludeMatch, 'i') : null,
  }));

  const missing: ProfileField[] = [];
  const seen = new Set<string>();

  for (const q of questions) {
    if (q.protected || q.kind === 'file') continue;
    if (cfg !== undefined && norm(q.value) !== '') continue;

    const haystack = norm(`${q.prefix} ${q.label} ${q.suffix}`);
    const fullHaystack = norm(`${haystack} ${q.prompt}`);
    const isYesNo =
      Boolean(q.options?.length) &&
      q.options!.every((o) => /^(yes|no)\b/i.test(norm(o)));

    let matched: ProfileField | null = null;
    for (const target of [haystack, fullHaystack]) {
      for (const { field, re, excludeRe } of compiled) {
        if (isYesNo && field.input !== 'yesno') continue;
        if (excludeRe && excludeRe.test(fullHaystack)) continue;
        if (re.test(target)) {
          matched = field;
          break;
        }
      }
      if (matched) break;
    }

    if (matched && !hasValue(matched.key) && !seen.has(matched.key)) {
      seen.add(matched.key);
      missing.push(matched);
    }
  }

  return missing;
}
