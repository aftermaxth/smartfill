import type { Config, Rule } from './types.ts';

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

export const PROFILE_FIELDS: ProfileField[] = [
  { key: 'firstName', label: 'First name', group: 'You', match: 'first[ _-]?name|given name|forename' },
  { key: 'lastName', label: 'Last name', group: 'You', match: 'last[ _-]?name|surname|family name' },
  { key: 'fullName', label: 'Full name', group: 'You', match: '^(your |full |legal )?name\\b|full name|legal name', placeholder: 'Optional' },
  { key: 'email', label: 'Email', group: 'Contact', input: 'email', match: 'e-?mail' },
  {
    key: 'phoneCountryCode',
    label: 'Phone country code',
    group: 'Contact',
    match: 'phone\\s*country\\s*code|country\\s*(dial|calling)?\\s*code|dial(ing)?\\s*code|calling\\s*code',
    placeholder: 'e.g. +1',
  },
  { key: 'phone', label: 'Phone', group: 'Contact', input: 'tel', match: 'phone|mobile|cell(ular)?\\b|telephone' },
  {
    key: 'country',
    label: 'Country',
    group: 'Contact',
    match: '^(select |your |which )?country\\b|country\\s*/\\s*region|country of residence|country of work|\\bcountry\\b(?!\\s*(code|of\\s+citizenship|citizenship|where))',
    excludeMatch: '\\b(citizenship|phone\\s*country\\s*code|dial\\s*code|authorized|legally|eligible|permitted|allowed|sponsor|job is located|position is located)\\b',
    placeholder: 'e.g. United States',
  },
  { key: 'city', label: 'City', group: 'Contact', match: '\\bcity\\b|location|where are you (based|located)', placeholder: 'e.g. Hoboken, NJ' },
  { key: 'linkedin', label: 'LinkedIn URL', group: 'Contact', input: 'url', match: 'linkedin' },
  { key: 'website', label: 'Website or portfolio', group: 'Contact', input: 'url', match: 'website|portfolio|personal (site|url)|github|\\bblog\\b' },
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
    excludeMatch: '\\bcitizen(ship)?\\b|16 years of age|age of majority',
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
    match: 'how did you (hear|find|learn)|where did you (hear|find|see|learn)|come across|referral source|application source|recruiting source|how you heard',
    excludeMatch: 'referred by an? (employee|current)|open source|employee referral name',
    placeholder: 'e.g. LinkedIn',
  },
  { key: 'coverLetter', label: 'Cover letter', group: 'Common questions', input: 'textarea', match: 'cover letter' },
  { key: 'school', label: 'School or university', group: 'Education', match: '\\bschool\\b|university|college|institution' },
  { key: 'degree', label: 'Degree', group: 'Education', match: '\\bdegree\\b|education level|highest level of education', placeholder: 'e.g. B.S.' },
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
  { key: 'gradYear', label: 'Graduation year', group: 'Education', match: 'graduation (date|year)|year of graduation|expected graduation', placeholder: 'e.g. 2018' },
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
    match: f.match,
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
