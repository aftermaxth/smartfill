import type { Config, Rule } from './types.ts';

/**
 * The job seeker's own info, typed once in "My info" and turned into fill rules.
 * `match` is tested (case-insensitive) against each field's label and nearby text.
 */
export interface ProfileField {
  key: string;
  label: string;
  match: string;
  group: 'You' | 'Contact' | 'Work' | 'Common questions' | 'Education';
  input?: 'text' | 'email' | 'tel' | 'url' | 'date' | 'yesno' | 'textarea';
  placeholder?: string;
  type?: Rule['type'];
}

export const PROFILE_FIELDS: ProfileField[] = [
  { key: 'firstName', label: 'First name', group: 'You', match: 'first[ _-]?name|given name|forename' },
  { key: 'lastName', label: 'Last name', group: 'You', match: 'last[ _-]?name|surname|family name' },
  { key: 'fullName', label: 'Full name', group: 'You', match: '^(your |full |legal )?name\\b|full name|legal name', placeholder: 'Optional' },
  { key: 'email', label: 'Email', group: 'Contact', input: 'email', match: 'e-?mail' },
  { key: 'phone', label: 'Phone', group: 'Contact', input: 'tel', match: 'phone|mobile|cell(ular)?\\b|telephone' },
  { key: 'country', label: 'Country', group: 'Contact', match: '^country|country code|country of residence', placeholder: 'e.g. United States' },
  { key: 'city', label: 'City', group: 'Contact', match: '\\bcity\\b|location|where are you (based|located)', placeholder: 'e.g. Hoboken, NJ' },
  { key: 'linkedin', label: 'LinkedIn URL', group: 'Contact', input: 'url', match: 'linkedin' },
  { key: 'website', label: 'Website or portfolio', group: 'Contact', input: 'url', match: 'website|portfolio|personal (site|url)|github|\\bblog\\b' },
  { key: 'currentCompany', label: 'Current company', group: 'Work', match: 'current (company|employer)|company name|^employer' },
  { key: 'currentTitle', label: 'Current job title', group: 'Work', match: 'current (job )?title|current (role|position)|job title' },
  { key: 'yearsExperience', label: 'Years of experience', group: 'Work', match: 'years of (\\w+ )?experience|how many years', placeholder: 'e.g. 7' },
  { key: 'salary', label: 'Desired salary', group: 'Work', match: 'salary|compensation|pay expectation|desired pay', placeholder: 'e.g. $120,000' },
  { key: 'startDate', label: 'Earliest start date', group: 'Work', input: 'date', type: 'date', match: 'start date|earliest (start|availability)|when can you start|available to start|availability date' },
  { key: 'workAuth', label: 'Authorized to work in the country you apply in?', group: 'Common questions', input: 'yesno', match: 'authori[sz]ed to work|legally (authori[sz]ed|eligible|able) to work|work authori[sz]ation|eligible to work' },
  { key: 'sponsorship', label: 'Need visa sponsorship?', group: 'Common questions', input: 'yesno', match: 'sponsor' },
  { key: 'relocate', label: 'Willing to relocate?', group: 'Common questions', input: 'yesno', match: 'relocat' },
  { key: 'hearAbout', label: 'How you usually hear about jobs', group: 'Common questions', match: 'how did you (hear|find|learn)|where did you (hear|find|see)|referral source|how you heard', placeholder: 'e.g. LinkedIn' },
  { key: 'coverLetter', label: 'Cover letter', group: 'Common questions', input: 'textarea', match: 'cover letter' },
  { key: 'school', label: 'School or university', group: 'Education', match: '\\bschool\\b|university|college|institution' },
  { key: 'degree', label: 'Degree', group: 'Education', match: '\\bdegree\\b', placeholder: 'e.g. B.S.' },
  { key: 'major', label: 'Field of study', group: 'Education', match: '\\bmajor\\b|field of study|discipline' },
  { key: 'gradYear', label: 'Graduation year', group: 'Education', match: 'graduation (date|year)|year of graduation', placeholder: 'e.g. 2018' },
];

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The rules SmartFill actually runs: hand-written rules first, then answers the user
 * saved for specific questions, then the general profile. Higher priority runs first.
 */
export function effectiveConfig(cfg: Config): Config {
  const profile = cfg.profile ?? {};
  const answerRules: Rule[] = (cfg.answers ?? [])
    .filter((a) => a.question.trim() && a.answer.trim())
    .map((a) => ({ match: escapeRegex(a.question.trim()), value: a.answer, priority: -0.5 }));
  const profileRules: Rule[] = PROFILE_FIELDS.filter((f) => (profile[f.key] ?? '').trim()).map((f) => ({
    match: f.match,
    value: profile[f.key]!,
    type: f.type,
    priority: -1,
  }));
  return {
    ...cfg,
    vars: { ...profile, ...(cfg.vars ?? {}) },
    rules: [...(cfg.rules ?? []), ...answerRules, ...profileRules],
  };
}

export function profileIsEmpty(cfg: Config): boolean {
  return !Object.values(cfg.profile ?? {}).some((v) => v && v.trim());
}
