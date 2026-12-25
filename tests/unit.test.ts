import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFillPlan, resolveField } from '../smartfill/src/resolve.ts';
import {
  assertFreeTierModel,
  checkProposal,
  cleanText,
  expandTemplate,
  FREE_TIER_MODELS,
  memoryKey,
  remapFieldIds,
  PROTECTED_RE,
  ctaRole,
  looksLikeEarlierStep,
  looksLikeFinalHeading,
  looksLikeLastStep,
  isRealDate,
  asksTheSame,
  isNameTitle,
  postingDigest,
  isSearchedList,
  shortOptions,
  saysJobIsGone,
  contextBeyond, followUpIsMoot, isLetterField, postingOnly, isResumeField,
  needsOwner,
  norm,
  signatureOf,
  tokenize,
  valuesEquivalent,
} from '../smartfill/src/shared.ts';
import { containsWord, pickOptionMatch } from '../smartfill/src/shared.ts';
import { effectiveConfig, looksLikeSample, missingProfileFields } from '../smartfill/src/profile.ts';
import { letterPdf } from '../smartfill/src/letter.ts';
import type { Config, FieldIR, SiteMemoryMap } from '../smartfill/src/types.ts';

const baseField = (over: Partial<FieldIR> = {}): FieldIR => {
  const base = {
    id: '0:sf_0',
    kind: 'input' as const,
    label: 'Email',
    prefix: '',
    suffix: '',
    prompt: 'Contact details',
    value: '',
    required: false,
    protected: false,
    ...over,
  };
  return { ...base, signature: over.signature ?? signatureOf(base) };
};

test('expandTemplate resolves vars, nested paths, and date offsets', () => {
  const vars = { first: 'Ada', 'profile.city': 'London' };
  assert.equal(expandTemplate('Hi {{first}} in {{profile.city}}', vars), 'Hi Ada in London');

  const today = new Date().toISOString().slice(0, 10);
  assert.equal(expandTemplate('{{today}}', vars), today);

  const plus7 = new Date();
  plus7.setDate(plus7.getDate() + 7);
  assert.equal(expandTemplate('{{today+7}}', vars), plus7.toISOString().slice(0, 10));
});

test('tokenize normalizes unit symbols and aliases', () => {
  const t = tokenize('2.00 Ω resistance');
  assert.ok(t.has('Ω'));
  assert.ok(t.has('ohm'));
  assert.ok(t.has('ohms'));
  assert.ok(t.has('resistance'));
});

test('protected fields never receive fill plan items even when rules match', () => {
  const cfg: Config = {
    vars: { secret: '12345' },
    rules: [{ match: 'password|email', value: '{{secret}}' }],
  };
  const prot = baseField({ label: 'Password', protected: true });
  const safe = baseField({ label: 'Email', protected: false });
  const plan = buildFillPlan([prot, safe], 'https://example.com', cfg, {});
  assert.equal(plan.length, 1);
  assert.equal(plan[0]?.fieldId, safe.id);
});

test('unit-constrained rules enforce unit compatibility across math fields', () => {
  const cfg: Config = {
    vars: {},
    rules: [
      { match: '\\bX\\b', value: '6.00', unit: 'Ω', type: 'math' },
      { match: '\\bV\\b', value: '75.0', unit: 'V', type: 'math' },
    ],
  };
  const rField = baseField({
    id: '0:r',
    kind: 'math',
    label: 'X =',
    prefix: 'X =',
    suffix: 'Ω',
    prompt: 'What is the resistance of X? Express your answer in ohms.',
  });
  const wrongUnitField = baseField({
    id: '0:wrong',
    kind: 'math',
    label: 'X =',
    prefix: 'X =',
    suffix: 'A',
    prompt: 'Current X in amperes',
  });
  const vField = baseField({
    id: '0:v',
    kind: 'math',
    label: 'V =',
    prefix: 'V =',
    suffix: 'V',
    prompt: 'What does the voltmeter read?',
  });

  assert.equal(resolveField(rField, 'https://hw.test', cfg, {})?.value, '6.00');
  assert.equal(resolveField(wrongUnitField, 'https://hw.test', cfg, {}), null);
  assert.equal(resolveField(vField, 'https://hw.test', cfg, {})?.value, '75.0');
});

test('precedence: override > site memory > priority rule > fuzzy', () => {
  const field = baseField({ label: 'How did you hear about us' });
  const cfg: Config = {
    vars: {},
    rules: [
      { match: 'hear about', value: 'Referral', priority: 1 },
      { match: 'how did you hear', value: 'LinkedIn', priority: 5 },
    ],
  };
  const mem: SiteMemoryMap = {
    [memoryKey('https://site.test', field.signature)]: {
      value: 'Conference',
      updatedAt: Date.now(),
      hits: 2,
    },
  };

  assert.equal(
    resolveField(field, 'https://site.test', cfg, mem, { [field.id]: 'Direct' })?.source,
    'override'
  );
  assert.equal(resolveField(field, 'https://site.test', cfg, mem)?.value, 'Conference');
  assert.equal(resolveField(field, 'https://other.test', cfg, mem)?.value, 'LinkedIn');

  const fuzzyField = baseField({ label: 'Candidate Start Date' });
  const fuzzyCfg: Config = {
    vars: {},
    rules: [{ match: '^available start date$', value: '2027-01-15', type: 'date' }],
  };
  const fuz = resolveField(fuzzyField, 'https://site.test', fuzzyCfg, {});
  assert.equal(fuz?.source, 'fuzzy');
  assert.equal(fuz?.value, '2027-01-15');

  const unrelated = baseField({ label: 'Favorite Pizza Topping' });
  assert.equal(resolveField(unrelated, 'https://site.test', fuzzyCfg, {}), null);
});

test('valuesEquivalent handles math whitespace, choices, and case', () => {
  assert.ok(valuesEquivalent('2 . 50', '2.50', 'math'));
  assert.ok(valuesEquivalent('true', 'Yes', 'choice'));
  assert.ok(valuesEquivalent('linkedin', 'LinkedIn', 'select'));
  assert.ok(!valuesEquivalent('4.0', '6.0', 'math'));
});

test('assertFreeTierModel allows free models and blocks paid-only models', () => {
  for (const m of FREE_TIER_MODELS) assert.equal(assertFreeTierModel(m), m);
  assert.equal(assertFreeTierModel(''), 'gemini-3.8-flash');
  for (const paid of ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-argon', 'genie-4']) {
    assert.throws(() => assertFreeTierModel(paid), /Blocked:/);
  }
});

test('PROTECTED_RE uses word boundaries for short sensitive keywords', () => {
  for (const ok of ['Trace width', 'Grace period', 'Long-term goal', 'Course credits', 'Embrace change', 'Done time', 'Prompts']) {
    assert.equal(PROTECTED_RE.test(ok), false, `"${ok}" should not be protected`);
  }
  for (const bad of ['Your SSN', 'Credit card', 'CVV', 'One-time code', 'OTP', 'cc-number']) {
    assert.equal(PROTECTED_RE.test(bad), true, `"${bad}" should be protected`);
  }
});

test('containsWord matches whole words only', () => {
  assert.equal(containsWord('no, thanks', 'no'), true);
  assert.equal(containsWord('not applicable', 'no'), false);
  assert.equal(containsWord('yes (u.s.)', 'u.s.'), true);
  assert.equal(containsWord('anything', ''), false);
});

test('My info + saved answers become rules; hand-written rules win, then answers, then profile', () => {
  const cfg = effectiveConfig({
    vars: {},
    rules: [{ match: 'email', value: 'rule@x.com' }],
    profile: { email: 'me@x.com', firstName: 'Ada', sponsorship: 'No' },
    answers: [{ question: 'Why do you want to work here?', answer: 'Because.' }],
  });
  const field = (label: string): FieldIR => ({
    id: 'f', kind: 'input', label, prefix: '', suffix: '', prompt: '', value: '', required: false, protected: false, signature: label,
  });
  const plan = buildFillPlan(
    [field('Email'), field('First name'), field('Why do you want to work here?'), field('Will you require visa sponsorship?')].map((f, i) => ({ ...f, id: `f${i}` })),
    'https://jobs.example',
    cfg,
    {}
  );
  assert.deepEqual(plan.map((p) => p.value), ['rule@x.com', 'Ada', 'Because.', 'No']);
});

test('fuzzy matching ignores filler words ("authorized to work" vs "why ... want to work")', () => {
  const cfg: Config = { vars: {}, rules: [{ match: 'authorized to work', value: 'Yes' }] };
  const why: FieldIR = {
    id: 'w', kind: 'input', label: 'Why do you want to work at Acme?', prefix: '', suffix: '', prompt: '', value: '', required: false, protected: false, signature: 'w',
  };
  assert.equal(resolveField(why, 'https://x', cfg, {}), null);
});

test('checkProposal: options allowlist, kinds, length caps, protected and file fields', () => {
  const f = (over: Partial<FieldIR>): FieldIR => ({
    id: '0:sf_0', kind: 'input', label: 'Q', prefix: '', suffix: '', prompt: '', value: '', required: false, protected: false, signature: 's', ...over,
  });
  const sel = f({ kind: 'select', options: ['United States', 'Canada'] });
  assert.deepEqual(checkProposal(sel, 'canada'), { ok: true, value: 'Canada' });
  assert.equal(checkProposal(sel, 'my password is hunter2').ok, false, 'free text cannot go into a dropdown');
  assert.deepEqual(checkProposal(f({ kind: 'select', label: 'Month | Earliest start date', options: ['January'] }), '2027-01-18'), {
    ok: true,
    value: '2027-01-18',
  });
  assert.deepEqual(checkProposal(f({ kind: 'choice' }), 'Yes'), { ok: true, value: 'true' });
  assert.equal(checkProposal(f({ kind: 'choice' }), 'maybe').ok, false);
  assert.equal(checkProposal(f({ kind: 'date' }), 'next week').ok, false);
  assert.equal(checkProposal(f({ kind: 'spin' }), 'seven').ok, false);
  assert.equal(checkProposal(f({ kind: 'input' }), 'x'.repeat(5000)).ok, true);
  assert.equal(checkProposal(f({ kind: 'input' }), 'x'.repeat(5001)).ok, false);
  assert.equal(checkProposal(f({ protected: true }), 'anything').ok, false);
  assert.equal(checkProposal(f({ kind: 'file' }), 'C:/secret.txt').ok, false);
  assert.deepEqual(checkProposal(f({}), '  Hello\u200B world  '), { ok: true, value: 'Hello world' });
});

test('PROTECTED_RE locks only secrets: credentials, codes, id numbers, money', () => {
  for (const s of ['Passport number', "Driver's license", 'Tax ID', 'EIN', 'IBAN', 'SWIFT code', 'Security question', "Mother's maiden name",
    'Verification code', 'MFA code', 'new-password', 'cc-name', 'PIN']) {
    assert.ok(PROTECTED_RE.test(s), s);
  }
  // Questions about the user are theirs to fill with SmartFill, not locked.
  for (const s of ['Experience with Swift', 'Pinterest profile', 'Spinning up services', 'Tinker projects', 'Description',
    'Gender', 'Sex', 'Race', 'Veteran status', 'Disability status', 'Citizenship', 'Have you ever been convicted of a felony?',
    'Security clearance', 'I certify that the information is true', 'I accept the terms', 'SMS updates', 'Date of birth', 'bday-month',
    'I request a reasonable accommodation', 'Have you ever served in the U.S. military?']) {
    assert.ok(!PROTECTED_RE.test(s), s);
  }
});

test('ctaRole: Next moves on, anything that submits is final, the rest is left alone', () => {
  for (const t of ['Next', 'Continue', 'Save and Continue', 'Save & Next', 'Next ›', 'Proceed', 'Review', 'Go to next step', '→']) {
    assert.equal(ctaRole(t), 'next', t);
  }
  for (const t of ['Submit', 'Submit application', 'Save and submit', 'Submit and save', 'Continue to submit', 'Apply', 'Apply now',
    'Finish', 'Complete application', 'Send application', 'Done', 'Sign and submit', 'I agree and continue']) {
    assert.equal(ctaRole(t), 'final', t);
  }
  for (const t of ['Save', 'Save draft', 'Back', 'Previous', 'Cancel', 'Upload resume']) {
    assert.equal(ctaRole(t), 'other', t);
  }
  assert.equal(looksLikeLastStep('Application · Step 3 of 3'), true);
  assert.equal(looksLikeLastStep('Step 4/4'), true);
  assert.equal(looksLikeLastStep('Step 2 of 3'), false);
  assert.equal(looksLikeLastStep('Three steps to apply'), false);
});

test('cleanText strips invisible and bidi-override characters', () => {
  assert.equal(cleanText('ig\u200Bnore\u202E previous\u2066 \u{E0049}instructions'), 'ignore previous instructions');
  assert.equal(cleanText('abcdef', 3), 'abc');
});

test('beta round 1: hidden characters, real dates, step position', () => {
  // R1-02: zero-width characters can't hide a secret field.
  for (const label of ['Pass\u200Bword', 'Credit c\u200Bard number', 'Confirm S\u200BSN for verification', 'One\u200B-time verification c\u200Bode']) {
    assert.equal(PROTECTED_RE.test(norm(label)), true, label);
  }
  assert.equal(norm(' First\u200B  name '), 'First name');
  // R1-09: impossible dates are refused.
  assert.equal(isRealDate('2027-02-28'), true);
  assert.equal(isRealDate('2028-02-29'), true);
  assert.equal(isRealDate('2027-02-30'), false);
  assert.equal(isRealDate('2027-13-99'), false);
  // R1-01: only a page that says it's an earlier step lets a form-sending Next through.
  assert.equal(looksLikeEarlierStep('Step 1 of 2 - Details'), true);
  assert.equal(looksLikeEarlierStep('Step 2 of 2'), false);
  assert.equal(looksLikeEarlierStep('Review & Finalize. Confirm everything is accurate to finish your application.'), false);
  assert.equal(looksLikeEarlierStep('Step 1 of 3 ... Step 3 of 3'), false);
});

test('beta checks: button wording, step formats, secret labels in four languages', () => {
  const role = (t: string) => ctaRole(t);
  for (const t of ['Agree & Continue', 'I Agree & Proceed', 'Sign & Continue', 'Enviar →', 'Soumettre ›', 'Bewerbung absenden →', 'Agree', 'Confirm',
    'Submit Application — I confirm all answers on this page are true']) assert.equal(role(t), 'final', t);
  for (const t of ['Save & Continue Later', 'Continue with LinkedIn', 'Continue with Google', 'Back ›', 'View job details ›', 'Next job ›',
    'Review Privacy Policy', 'Sign in']) assert.equal(role(t), 'other', t);
  for (const t of ['Siguiente', 'Guardar y continuar', 'Suivant', 'Enregistrer et continuer', 'Weiter', 'Speichern und weiter', '>>', '❯', 'Review'])
    assert.equal(role(t), 'next', t);
  for (const t of ['Step: 3 of 3', 'Section 4 of 4 (Step #4 of 4)', 'Step Three of Three', 'Page 2 of 2', '4 / 4 · Final Step',
    'Paso 3 de 3', 'Étape 3 sur 3', 'Schritt 3 von 3']) assert.equal(looksLikeLastStep(t), true, t);
  assert.equal(looksLikeLastStep('Step 2 of 5: My Experience'), false);
  assert.equal(looksLikeEarlierStep('Paso 2 de 4'), true);
  assert.equal(looksLikeEarlierStep('2 of 4 · Education'), false, 'a bare count never lets a form-sending button through');
  for (const t of ['Passphrase', 'Contraseña', 'Mot de passe', 'Kennwort', 'user_pin', 'SIN number', 'NI number', 'Sort code', 'SWIFT',
    'Driving licence number', 'Steuer-ID', 'Reisepassnummer', 'DNI', 'Código de verificación', 'Sicherheitsfrage', 'Kontonummer'])
    assert.equal(PROTECTED_RE.test(t), true, t);
  for (const t of ['Haben Sie ein Portfolio?', 'Ein Satz über Ihre Motivation', 'Experience with Swift', 'Routing preference',
    'Scorecard number', 'Network routing protocols (BGP/OSPF)', 'One-time relocation stipend preference', 'Sin experiencia previa'])
    assert.equal(PROTECTED_RE.test(t), false, t);
});

test('B3 pickOptionMatch: exact > unique word-bounded start > unique whole word > ambiguous error', () => {
  assert.deepEqual(
    pickOptionMatch(['Yes, I am 16 or older', 'Yes', 'No'], 'Yes'),
    { index: 1 }
  );
  assert.deepEqual(
    pickOptionMatch(['Not applicable', 'No, I do not require sponsorship', 'Yes'], 'No'),
    { index: 1 }
  );
  assert.deepEqual(
    pickOptionMatch(['San Francisco, CA', 'Hoboken, NJ, United States'], 'Hoboken, NJ'),
    { index: 1 }
  );
  assert.deepEqual(
    pickOptionMatch(['Yes, via referral', 'No, thank you'], 'referral'),
    { index: 0 }
  );
  const ambig = pickOptionMatch(['Yes, as a direct employee', 'Yes, as a contractor', 'No'], 'Yes');
  assert.ok('error' in ambig && /Ambiguous/i.test(ambig.error));
  assert.ok('error' in ambig && ambig.error.includes('Yes, as a direct employee') && ambig.error.includes('Yes, as a contractor'));
  const none = pickOptionMatch(['Remote', 'Hybrid'], 'Onsite');
  assert.ok('error' in none && /No option matches/i.test(none.error) && none.error.includes('Remote'));
});

test('B4 rules: country vs workAuth, education dates, degree synonyms, availability windows, sponsorship variants, reworded answers', () => {
  const cfg = effectiveConfig({
    vars: {},
    rules: [],
    profile: {
      firstName: 'Jordan',
      lastName: 'Vance',
      country: 'United States',
      phoneCountryCode: '+1',
      phone: '503-555-0194',
      startDate: '2027-05-24',
      endDate: '2027-08-20',
      eduStartDate: '2023-09-01',
      eduEndDate: '2027-06-15',
      school: 'Pacific Northwest Institute of Technology',
      degree: 'Bachelor of Science',
      major: 'Mechanical Engineering',
      workAuth: 'Yes',
      sponsorship: 'No',
      hearAbout: 'LinkedIn',
    },
    answers: [
      { question: 'Why do you want to work at Acme?', answer: 'Strong robotics hardware lab.' },
      { question: 'Are you 16 or older?', answer: 'Yes' },
    ],
  });

  // Country must not hijack "in the country where this job is located" workAuth question
  const workAuthLoc = baseField({
    id: 'wa',
    kind: 'combo',
    label: 'Are you legally authorized to work in the country where this job is located?',
    options: ['Yes', 'Yes, with temporary authorization', 'No'],
  });
  assert.equal(resolveField(workAuthLoc, 'https://ef.test', cfg, {})?.value, 'Yes');

  // Inverted sponsorship ("without requiring sponsorship")
  const withoutSponsor = baseField({
    id: 'ws',
    kind: 'choice',
    label: 'Are you able to work without employer sponsorship?',
    options: ['Yes', 'No'],
  });
  assert.equal(resolveField(withoutSponsor, 'https://ef.test', cfg, {})?.value, 'Yes');

  // Education dates must use eduStartDate/eduEndDate, never job startDate
  const eduStartMon = baseField({
    id: 'esm',
    kind: 'combo',
    label: 'Start date month',
    prompt: 'Education — Start date month',
    options: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  });
  const eduStartYr = baseField({ id: 'esy', kind: 'input', label: 'Start date year', prompt: 'Education — Start date year' });
  const eduEndMon = baseField({
    id: 'eem',
    kind: 'combo',
    label: 'End date month',
    prompt: 'Education — End date month',
    options: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  });
  const eduEndYr = baseField({ id: 'eey', kind: 'input', label: 'End date year', prompt: 'Education — End date year' });
  assert.equal(resolveField(eduStartMon, 'https://gh.test', cfg, {})?.value, 'September');
  assert.equal(resolveField(eduStartYr, 'https://gh.test', cfg, {})?.value, '2023');
  assert.equal(resolveField(eduEndMon, 'https://gh.test', cfg, {})?.value, 'June');
  assert.equal(resolveField(eduEndYr, 'https://gh.test', cfg, {})?.value, '2027');

  // Degree synonym adaptation against closed options
  const deg = baseField({
    id: 'deg',
    kind: 'combo',
    label: 'Degree',
    options: ["Associate's Degree", "Bachelor's Degree", "Master's Degree"],
  });
  assert.equal(resolveField(deg, 'https://gh.test', cfg, {})?.value, "Bachelor's Degree");

  // Availability window checkbox group
  const avail = baseField({
    id: 'av',
    kind: 'choice',
    multi: true,
    label: 'Which summer 2027 internship start/end dates are you available for?',
    options: ['5/24 - 8/20', '6/14 - 9/10', '7/05 - 9/24'],
  });
  assert.equal(resolveField(avail, 'https://gh.test', cfg, {})?.value, '5/24 - 8/20');

  // Multi-select availability when two windows fit
  const widerCfg = effectiveConfig({
    vars: {},
    rules: [],
    profile: { startDate: '2027-05-24', endDate: '2027-09-12' },
  });
  assert.equal(resolveField(avail, 'https://gh.test', widerCfg, {})?.value, '5/24 - 8/20, 6/14 - 9/10');

  // hearAbout negative guard ("referred by an employee" is Yes/No, not source)
  const referred = baseField({
    id: 'ref',
    kind: 'choice',
    label: 'Were you referred by an employee?',
    options: ['Yes', 'No'],
  });
  assert.equal(resolveField(referred, 'https://gh.test', cfg, {}), null);

  // Reworded saved answer matching
  const rewordedWhy = baseField({
    id: 'why2',
    kind: 'input',
    label: 'Why are you interested in working at Boreal Forge Robotics?',
  });
  assert.equal(resolveField(rewordedWhy, 'https://gh.test', cfg, {})?.value, 'Strong robotics hardware lab.');

  // Phone country code adaptation + intl-tel dial prepend when different
  const pcc = baseField({
    id: 'pcc',
    kind: 'combo',
    label: 'Phone country code',
    options: ['United States (+1)', 'United Kingdom (+44)'],
  });
  assert.equal(resolveField(pcc, 'https://gh.test', cfg, {})?.value, 'United States');
  const ukCfg = effectiveConfig({
    vars: {},
    rules: [],
    profile: { country: 'United Kingdom', phone: '20-7946-0958' },
  });
  const intlPhone = baseField({ id: 'ph', kind: 'input', label: 'Phone', phoneCountry: '+1 ▾' });
  assert.equal(resolveField(intlPhone, 'https://gh.test', ukCfg, {})?.value, '+44 20-7946-0958');
});

test('B5 looksLikeSample detects sample/demo profiles without false positives on real or .test profiles', () => {
  assert.equal(looksLikeSample(null), false);
  assert.equal(looksLikeSample(undefined), false);
  assert.equal(looksLikeSample({}), false);
  assert.equal(looksLikeSample({ firstName: '  ', email: '' }), false);

  assert.equal(looksLikeSample({ firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' }), true);
  assert.equal(looksLikeSample({ email: 'jane@example.com' }), true);
  assert.equal(looksLikeSample({ email: 'bob@mail.example.org' }), true);
  assert.equal(looksLikeSample({ email: 'alice@example.net' }), true);
  assert.equal(looksLikeSample({ firstName: 'Sam', lastName: 'Rivera' }), true);
  assert.equal(looksLikeSample({ fullName: 'Ada Lovelace' }), true);
  assert.equal(looksLikeSample({ currentCompany: 'Analytical Engines' }), true);
  assert.equal(looksLikeSample({ linkedin: 'https://linkedin.com/in/ada', phone: '555-123-4567' }), true);

  // Real person named Ada and non-example .test profile must return false
  assert.equal(looksLikeSample({ firstName: 'Ada', lastName: 'Smith', email: 'ada.smith@mailbox.test' }), false);
  assert.equal(
    looksLikeSample({
      firstName: 'Jordan',
      lastName: 'Vance',
      email: 'jordan.vance@cascadia-applicant.test',
      phone: '503-555-0194',
    }),
    false
  );
});

test('B5 missingProfileFields finds unpopulated My info fields while skipping protected, file, filled, and guarded fields', () => {
  const qs: FieldIR[] = [
    baseField({ id: 'q1', label: 'Phone', kind: 'input' }),
    baseField({ id: 'q2', label: 'LinkedIn Profile', kind: 'input' }),
    baseField({ id: 'q3', label: 'Resume', kind: 'file' }),
    baseField({ id: 'q4', label: 'Password', kind: 'input', protected: true }),
    baseField({ id: 'q5', label: 'Email', kind: 'input', value: 'user@mailbox.test' }),
    baseField({ id: 'q6', label: 'Full legal name', kind: 'input' }),
    baseField({ id: 'q7', label: 'Start date month', prompt: 'Education — Start date month', kind: 'combo' }),
    baseField({
      id: 'q8',
      label: 'Are you legally authorized to work in the country where this job is located?',
      kind: 'combo',
      options: ['Yes', 'No'],
    }),
    baseField({ id: 'q9', label: 'Phone number duplicate', kind: 'input' }),
  ];

  // 2-arg form with Config: firstName+lastName satisfies fullName; phone and linkedin and workAuth and eduStartDate are missing
  const cfg: Config = {
    vars: {},
    rules: [],
    profile: { firstName: 'Jordan', lastName: 'Vance', email: 'jordan@mailbox.test' },
  };
  const miss2 = missingProfileFields(qs, cfg).map((f) => f.key);
  assert.deepEqual(miss2, ['phone', 'linkedin', 'eduStartDate', 'workAuth']);
  assert.ok(!miss2.includes('startDate'), 'Education start date must not flag Earliest start date');
  assert.ok(!miss2.includes('country'), 'Yes/No workAuth question must not flag country');
  assert.ok(!miss2.includes('fullName'), 'firstName + lastName satisfies fullName');

  // 2-arg form with raw profile record
  const missRaw = missingProfileFields(qs, { phone: '503-555-0194' }).map((f) => f.key);
  assert.ok(!missRaw.includes('phone'));
  assert.ok(missRaw.includes('linkedin'));

  // 1-arg form on unanswered questions returns all matching fields (deduplicated)
  const leftQs = [
    baseField({ id: 'l1', label: 'Phone' }),
    baseField({ id: 'l2', label: 'Mobile phone' }),
    baseField({ id: 'l3', label: 'Resume', kind: 'file' }),
    baseField({ id: 'l4', label: 'LinkedIn' }),
  ];
  assert.deepEqual(
    missingProfileFields(leftQs).map((f) => f.key),
    ['phone', 'linkedin']
  );
});

test('looksLikeFinalHeading: last-page headings, not stepper words or ordinary sections', () => {
  for (const h of ['Review & Finalize', 'Confirm and submit', 'Review your application', 'Review', 'Final review', 'Review and Submit', 'Revisar y enviar']) {
    assert.equal(looksLikeFinalHeading(h), true, h);
  }
  for (const h of ['Personal information', 'Review the job description below', 'Work experience', 'Reviews', 'Education']) {
    assert.equal(looksLikeFinalHeading(h), false, h);
  }
});

test('"How did you hear about us? (LinkedIn, Company website)" asks for a source, not the user\'s URL (R2-09)', () => {
  const cfg = effectiveConfig({
    vars: {},
    rules: [],
    profile: { linkedin: 'https://linkedin.com/in/sam', website: 'https://sam.test', hearAbout: 'LinkedIn' },
  });
  const field = (label: string, suffix = ''): FieldIR => ({
    id: 'f', kind: 'input', label, prefix: '', suffix, prompt: '', value: '', required: false, protected: false, signature: label,
  });
  const value = (f: FieldIR) => resolveField(f, 'https://jobs.example', cfg, {})?.value;
  assert.equal(value(field('How did you hear about our website?')), 'LinkedIn');
  assert.equal(value(field('Where did you see this job? (LinkedIn, Company website, etc.)')), 'LinkedIn');
  assert.equal(value(field('LinkedIn profile')), 'https://linkedin.com/in/sam');
  assert.equal(value(field('Portfolio or personal website')), 'https://sam.test');
  // More wordings (R2-20).
  for (const q of ['Source', 'Recruiting channel', 'How did you discover this role?']) assert.equal(value(field(q)), 'LinkedIn', q);
  for (const q of ['Homepage', 'Personal link']) assert.equal(value(field(q)), 'https://sam.test', q);
});

test("A reference's or manager's name, email and phone never get the user's own (3.4.1)", () => {
  const cfg = effectiveConfig({
    vars: {},
    rules: [],
    profile: { firstName: 'Sam', lastName: 'Lee', email: 'sam@example.test', phone: '555-0100', linkedin: 'https://linkedin.com/in/sam' },
  });
  const field = (label: string, prompt = ''): FieldIR => ({
    id: 'f', kind: 'input', label, prefix: '', suffix: '', prompt, value: '', required: false, protected: false, signature: label,
  });
  const value = (f: FieldIR) => resolveField(f, 'https://jobs.example', cfg, {})?.value;
  for (const q of [
    'Current manager reference (name & email)',
    'Current manager reference (name & phone)',
    "Manager's email",
    'Supervisor phone',
    'Reference 1 email',
    "Referrer's email",
    'Email of the employee who referred you',
    'Emergency contact phone',
    'Reference LinkedIn',
  ]) assert.equal(value(field(q)), undefined, q);
  // A references section makes its plain "Email" and "Phone" boxes someone else's too.
  assert.equal(value(field('Email', 'References — Reference 1')), undefined);
  // The user's own boxes still fill.
  assert.equal(value(field('Email')), 'sam@example.test');
  assert.equal(value(field('Email address', 'Contact information')), 'sam@example.test');
  assert.equal(value(field('Phone number')), '555-0100');
  assert.equal(value(field('First name')), 'Sam');
  assert.equal(value(field('LinkedIn profile')), 'https://linkedin.com/in/sam');
  assert.equal(value(field('Preferred email')), 'sam@example.test');
});

test('remapFieldIds follows a question to its new id and never guesses (3.4.1)', () => {
  const f = (id: string, signature: string) => ({ id, signature });
  // "Which city?" appeared above the essay: the essay moved from sf_2 to sf_3.
  const before = [f('0:sf_0', 'relocate'), f('0:sf_1', 'sponsor'), f('0:sf_2', 'essay')];
  const after = [f('0:sf_0', 'relocate'), f('0:sf_1', 'city'), f('0:sf_2', 'sponsor'), f('0:sf_3', 'essay')];
  const m = remapFieldIds(before, after);
  assert.equal(m.get('0:sf_0'), '0:sf_0');
  assert.equal(m.get('0:sf_1'), '0:sf_2');
  assert.equal(m.get('0:sf_2'), '0:sf_3');
  // A question that went away maps nowhere.
  assert.equal(remapFieldIds(after, before).get('0:sf_1'), undefined);
  // Grid rows that share one label and all moved down: matched in page order, not by id.
  const grid = remapFieldIds(
    [f('0:sf_0', 'row'), f('0:sf_1', 'row')],
    [f('0:sf_0', 'new'), f('0:sf_1', 'row'), f('0:sf_2', 'row')]
  );
  assert.equal(grid.get('0:sf_0'), '0:sf_1');
  assert.equal(grid.get('0:sf_1'), '0:sf_2');
  // A look-alike row was added: no way to tell which is which, so none is kept.
  const more = remapFieldIds([f('0:sf_0', 'row')], [f('0:sf_0', 'row'), f('0:sf_1', 'row')]);
  assert.equal(more.size, 0);
  // Never across frames.
  assert.equal(remapFieldIds([f('0:sf_0', 'q')], [f('3:sf_0', 'q')]).size, 0);
});

test('isLetterField: the cover letter upload only', () => {
  const f = (label: string, extra = {}) => isLetterField({ kind: 'file', protected: false, label, ...extra });
  assert.equal(f('Attach | Cover Letter*'), true);
  assert.equal(f('Cover letter'), true);
  assert.equal(f('Resume/CV | Cover letter below'), false, 'the resume upload next to it');
  assert.equal(f('Transcript'), false);
  assert.equal(f('Cover letter', { kind: 'textarea' }), false);
  assert.equal(f('Cover letter', { protected: true }), false);
});

test('followUpIsMoot: a follow-up is dropped only when the answer above rules it out', () => {
  const other = 'If you selected Other, please specify below:';
  assert.equal(followUpIsMoot(other, 'Bachelor\u2019s degree'), true);
  assert.equal(followUpIsMoot(other, 'Fair; Other'), false);
  assert.equal(followUpIsMoot(other, 'Other - Research'), false);
  assert.equal(followUpIsMoot(other, ''), false, 'nothing is known about the answer above');
  assert.equal(followUpIsMoot('If yes, what type of sponsorship?', 'No'), true);
  assert.equal(followUpIsMoot('If yes, what type of sponsorship?', 'Yes'), false);
  assert.equal(followUpIsMoot('If so, where?', 'No'), true);
  assert.equal(followUpIsMoot('If so, where?', 'Hoboken'), false);
  assert.equal(followUpIsMoot('What degree are you pursuing?', 'No'), false, 'not a follow-up');
});

test('letterPdf: one page, valid offsets, the text of the letter and nothing else', () => {
  const head = { name: 'Ada Lovelace', contact: 'Hoboken, NJ | ada@example.com', date: 'December 24, 2026' };
  const file = letterPdf('Dear Acme Hiring Team,\n\nI build (and break) robots \u2014 \u201cwell\u201d. ' + 'More words here. '.repeat(40) + '\n\nSincerely,\nAda Lovelace', head, 'L.pdf')!;
  const pdf = Buffer.from(file.data, 'base64').toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4') && pdf.endsWith('%%EOF\n'));
  for (let n = 1; n <= 5; n++) {
    const at = Number(/\d{10}/.exec(pdf.split('xref\n')[1]!.split('\n')[n + 1]!)![0]);
    assert.ok(pdf.startsWith(`${n} 0 obj`, at), `object ${n} is where the table says`);
  }
  assert.equal(Number(/startxref\n(\d+)/.exec(pdf)![1]), pdf.indexOf('xref\n'));
  assert.equal(Number(/\/Length (\d+)/.exec(pdf)![1]), pdf.split('stream\n')[1]!.length - '\nend'.length);
  assert.equal(pdf.split('(Sincerely,)').length, 2, 'the sign-off is there once');
  assert.ok(pdf.includes('\\050and break\\051') && pdf.includes('\\223well\\224'), 'brackets and curly quotes are written safely');
  assert.equal(letterPdf('Too long. '.repeat(1500), head, 'L.pdf'), null);
});

test('isResumeField: the resume upload only, never a cover letter or an autofill helper', () => {
  const f = (label: string, prompt = '', extra = {}) => isResumeField({ kind: 'file', protected: false, label, prompt, ...extra });
  for (const l of ['Resume/CV *', 'Resume', 'Upload your résumé', 'CV', 'ATTACH RESUME/CV']) assert.equal(f(l), true, l);
  for (const l of ['Cover letter', 'Autofill from resume', 'Transcript', 'Resume or portfolio', 'Additional resume', 'CVS receipt', 'Parse my resume']) {
    assert.equal(f(l), false, l);
  }
  assert.equal(f('Attach', 'Resume/CV'), true, 'a bare Attach button takes its meaning from the words around it');
  assert.equal(f('Attach', 'Cover letter'), false);
  assert.equal(f('Photo', 'Resume/CV'), false, 'a field with its own name is not the resume');
  assert.equal(f('Resume', '', { kind: 'input' }), false);
  assert.equal(f('Resume', '', { protected: true }), false);
});

test('needsOwner: consent, signatures and self-identification wait for the user', () => {
  const q = (label: string, options?: string[]) => needsOwner({ label, options });
  for (const l of [
    'I certify that my answers are true', 'Electronic signature', 'I agree to the terms', 'Do you consent to a background check?', 'Gender',
    'Race', 'Are you a protected veteran?', 'Disability status', 'What are your pronouns?', 'May we send you text messages?', 'Privacy Policy',
    'Have you ever been convicted of a felony?', 'Do you have a non-compete agreement?',
  ]) assert.equal(q(l), true, l);
  assert.equal(q('Which describes you?', ['A', 'I decline to self-identify']), true);
  for (const l of [
    'What about our mission excites you?', 'List your certifications', 'Expected graduation', 'Which semester?', 'Current company', 'Are you authorized to work in the US?',
    'Describe a design you are proud of', 'How did you hear about us?', 'GPA', 'Tell us about a trace analysis you ran',
  ]) assert.equal(q(l), false, l);
});

test('pickOptionMatch: a state by its code or its name is the same place', () => {
  const opts = ['Hoboken, Georgia, United States', 'Hoboken, New Jersey, United States'];
  assert.deepEqual(pickOptionMatch(opts, 'Hoboken, NJ'), { index: 1 });
  assert.deepEqual(pickOptionMatch(['Hoboken, NJ, USA'], 'Hoboken, NJ'), { index: 0 });
  assert.ok('error' in pickOptionMatch(opts, 'Hoboken, NY'));
});

test('contextBeyond: only what the surrounding words add to the question', () => {
  assert.equal(contextBeyond('Which location are you applying for? ✱', 'Which location are you applying for?'), '');
  assert.equal(contextBeyond('Have you interned? ✱ Yes', 'Have you interned?', ['Yes', 'No']), '');
  assert.equal(contextBeyond('Values Pick one and tell us how you lived it.', 'Values'), 'Pick one and tell us how you lived it.');
  assert.equal(contextBeyond('EXPORT COMPLIANCE The person hired will have access to', 'The person hired will have access to information'), 'EXPORT COMPLIANCE');
  assert.equal(contextBeyond('Beam A is 3 m long. Yes', 'What is the load?', ['Yes', 'No']), 'Beam A is 3 m long.');
});

test('My info answers only what a question really asks (real Lever and Ashby wordings)', () => {
  const cfg = effectiveConfig({
    vars: {}, rules: [], answers: [],
    profile: {
      firstName: 'Jordan', lastName: 'Vance', city: 'Portland, OR', country: 'United States', website: 'https://jordan-vance.example.test',
      linkedin: 'https://linkedin.example.test/in/jv', sponsorship: 'No', workAuth: 'Yes', hearAbout: 'Company website',
      school: 'Pacific Northwest Institute', degree: 'Bachelor of Engineering', gradYear: '2029',
    },
  } as never);
  const plan = (label: string, options?: string[], kind = options ? 'choice' : 'input') =>
    buildFillPlan([{ id: 'q', kind, label, prefix: '', suffix: '', prompt: '', options, value: '', required: false, protected: false, signature: 's' } as never], 'https://x.test', cfg, {})[0]?.value;
  for (const [label, options] of [
    ['Which location are you applying for?', ['Atlanta, GA', 'Los Angeles, CA']],
    ['Which location are you applying for?', undefined],
    ['Preferred work location', ['San Diego, CA', 'Seattle, WA']],
    ['GitHub', undefined],
    ['If yes, what type of sponsorship?', undefined],
    ['When did you begin your current degree program? (MM/YYYY)', undefined],
    ['When do you expect to complete your current degree program?', undefined],
    ['Tell us about your two strongest technical accomplishments from school', undefined],
    ['Student group membership at your university', undefined],
    ['How did you hear about us?', ['LinkedIn', 'Friend']],
  ] as [string, string[] | undefined][]) assert.equal(plan(label, options), undefined, `${label} is not My info's to answer`);
  assert.equal(plan('Current location'), 'Portland, OR');
  assert.equal(plan('What is your location?', ['Canada', 'United States'], 'select'), 'United States');
  assert.equal(plan('What degree are you pursuing?', ['Associate', 'Bachelor’s', 'Master’s']), 'Bachelor’s');
  assert.equal(plan('How did you hear about us?', ['Company Website', 'Friend']), 'Company website');
  assert.equal(plan('Current school or university:'), 'Pacific Northwest Institute');
  assert.equal(plan('Will you require visa sponsorship?', ['Yes', 'No']), 'No');
  assert.equal(plan('Portfolio'), 'https://jordan-vance.example.test');
});

test('My info: calendars, questions with two parts, and boxes that want a name, not a Yes (25 real forms, 2026-12-24)', () => {
  const cfg = effectiveConfig({
    vars: {},
    rules: [
      { match: '^date\\b', value: '2026-12-24' },
      { match: 'export control', value: 'Yes' },
      { match: 'on-?site', value: 'Yes' },
    ],
    profile: {
      school: 'Pacific Northwest Institute', degree: 'Bachelor of Engineering', major: 'Mechanical Engineering', city: 'Portland, OR',
      gradYear: '2029', eduEndDate: '2029-05-15', startDate: '2027-05-18', endDate: '2027-08-20',
    },
  } as Config);
  const plan = (label: string, over: Partial<FieldIR> = {}) => buildFillPlan([baseField({ id: 'q', label, prompt: '', ...over })], 'https://x.test', cfg, {})[0]?.value;
  // A calendar turns "2029" into 12/31/2028.
  assert.equal(plan('Graduation Date', { kind: 'date' }), '2029-05-15');
  assert.equal(plan('Approximately what date will you complete your degree?', { kind: 'date' }), '2029-05-15');
  assert.equal(plan('When will you graduate?'), '2029');
  assert.equal(plan('Date'), '2026-12-24');
  // Half an answer is not an answer.
  assert.equal(plan('University, Major/Minor, Undergrad/Grad'), 'Bachelor of Engineering, Mechanical Engineering, Pacific Northwest Institute');
  assert.equal(plan('What degree and field of study are you currently pursuing?'), 'Bachelor of Engineering, Mechanical Engineering');
  assert.equal(plan('What degree are you pursuing?'), 'Bachelor of Engineering');
  assert.equal(plan('What dates are you available to start and finish your internship?'), 'May 18, 2027 to August 20, 2027');
  assert.equal(plan('Export control: please list any countries of which you are a citizen'), undefined);
  assert.equal(plan('Are you subject to export control rules?'), 'Yes');
  // The question's own words come before the words around it.
  assert.equal(plan('Location', { prompt: 'Location This job is on-site' }), 'Portland, OR');
});

test('isNameTitle: a name explained with "as on your passport" is still a name; an ID number never is', () => {
  for (const s of ['Legal First Name', 'Legal Last Name*', 'Full legal name', 'First Name | first_name', 'Surname']) assert.ok(isNameTitle(s), s);
  for (const s of ['Passport number', 'Name on card', 'Username', 'Legal name and SSN', 'Account name', 'First name of your passport issuer', '']) assert.ok(!isNameTitle(s), s);
});

test('questions with a few answers are not searched lists, and what does not fit them stays open', () => {
  for (const s of ['Location', 'University', 'Current company*', 'What city do you live in?']) assert.ok(isSearchedList(s), s);
  for (const s of ['Do you plan to go to graduate school?', 'Outside of university coursework, what amount of software experience do you have?']) assert.ok(!isSearchedList(s), s);
  const combo = (label: string, options: string[]) => ({ id: 'x', frameId: 0, signature: 's', kind: 'combo', label, prefix: '', suffix: '', prompt: '', value: '', required: true, protected: false, options }) as never;
  const cfg = { vars: {}, rules: [
    { key: 'school', match: 'school|university', value: 'Acme State', priority: -1 },
    { key: '__answer__', match: 'on-?site|location', value: 'Yes' },
    { match: 'start date', value: '2027-05-18', type: 'date' },
  ], profile: { startDate: '2027-05-18', endDate: '2027-08-20' } } as never;
  assert.equal(resolveField(combo('Do you plan to go to graduate school?', ['Yes, a PhD', 'No, straight to industry', "I'm uncertain"]), 'https://a.test', cfg, {}), null);
  assert.equal(resolveField(combo('Location', []), 'https://a.test', cfg, {}), null, 'a place is not "Yes"');
  const spans = ['Monday, May 10, 2027- July 30, 2027', 'Monday, May 17, 2027- August 6, 2027', 'Monday, May 31, 2027- August 20, 2027', 'Monday, June 14, 2027- September 3, 2027'];
  assert.equal(resolveField(combo('Preferred Internship Start Date', spans), 'https://a.test', cfg, {})?.value, spans[2], 'the span inside the saved dates');
  assert.equal(resolveField(combo('Preferred Internship Start Date', spans.slice(0, 2)), 'https://a.test', cfg, {}), null, 'none fits: open, not one day typed at it');
});

test('"If ... Other, please explain" does not get the answer of the question above it', () => {
  const box = (label: string) => ({ id: 'x', frameId: 0, signature: 's', kind: 'input', label, prefix: '', suffix: '', prompt: '', value: '', required: false, protected: false }) as never;
  const cfg = { vars: {}, rules: [{ match: 'citizenship status', value: 'US Citizen' }, { match: 'conference.*\\bother\\b', value: 'Careers page' }], profile: {} } as never;
  assert.equal(resolveField(box('Citizenship Status'), 'https://a.test', cfg, {})?.value, 'US Citizen');
  assert.equal(resolveField(box('If Citizenship Status Other, please explain:'), 'https://a.test', cfg, {}), null);
  assert.equal(resolveField(box('If "Industry Conference" or "Other," please specify'), 'https://a.test', cfg, {})?.value, 'Careers page');
});

test('a question asked twice, a long list of months, and pronoun lists', () => {
  const long = 'Tell us about your two strongest technical accomplishments from school or work.';
  assert.ok(asksTheSame({ question: long, context: 'Accomplishments' }, { question: 'Accomplishments*', context: long }));
  assert.ok(!asksTheSame({ question: 'First example', context: long }, { question: 'Second example', context: long }));
  assert.ok(!asksTheSame({ question: long }, { question: long }));
  const essay = `${long} ${long} ${long} ${long}`;
  assert.ok(asksTheSame({ question: essay, context: 'Values' }, { question: 'Values', context: essay.slice(0, 250) }), 'the text above is cut short');
  const months = Array.from({ length: 48 }, (_, i) => `${String((i % 12) + 1).padStart(2, '0')}/${2025 + Math.floor(i / 12)}`);
  assert.deepEqual(shortOptions([...months, 'Not Listed']), ['01/2025 to 12/2028, every month as MM/YYYY', 'Not Listed']);
  assert.deepEqual(shortOptions(['Yes', 'No']), ['Yes', 'No']);
  assert.ok(needsOwner({ label: 'She/her', options: ['He/him', 'She/her'] }));
  assert.ok(!needsOwner({ label: 'Shift', options: ['Day', 'Night'] }));
});

test('postingDigest: the company, the job and who it is for, not the first screen of a long page', () => {
  const long = `Robot intern\n${'We build robots for everyone. '.repeat(60)}\nAbout the Role\nYou will test legs. ${'More work. '.repeat(100)}\nMust be a rising senior in an engineering program.\n${'Benefits. '.repeat(100)}`;
  const d = postingDigest(long);
  assert.ok(d.startsWith('Robot intern') && /About the Role\nYou will test legs/.test(d) && /rising senior/.test(d), d);
  assert.ok(d.length < 1250, String(d.length));
  assert.equal(postingDigest('Short posting.'), 'Short posting.');
  assert.ok(postingDigest('x'.repeat(5000)).length <= 1001);
});

test('saysJobIsGone: a closed job, not a posting that uses the same words', () => {
  for (const s of ['Job not found\nThe job you requested was not found.', 'This position has been filled.', 'Sorry, we couldn\u2019t find anything here', 'We are no longer accepting applications.']) assert.ok(saysJobIsGone(s), s);
  for (const s of ['Robot Test Intern', 'Apply before the role is open to others', `This position is closed on Fridays. ${'You will test robots. '.repeat(100)}`]) assert.ok(!saysJobIsGone(s), s.slice(0, 50));
});

test('valuesEquivalent: a calendar shows the same date its own way', () => {
  assert.ok(valuesEquivalent('05/18/2027', '2027-05-18', 'date'));
  assert.ok(!valuesEquivalent('05/19/2027', '2027-05-18', 'date'));
});

test('postingOnly: the form\'s own words are not sent twice', () => {
  const fields = [
    { label: 'Why us? | cards[1]', prompt: 'Why us? *', options: undefined },
    { label: 'Can you travel?', prompt: '', options: ['Yes', 'No'] },
  ];
  assert.equal(postingOnly('Robot Test Intern\nYou will break robots.\nWhy us?\n✱\nCan you travel?\nYes\nNo\nUpload File', fields), 'Robot Test Intern\nYou will break robots.');
});

/** What My info answers to one question, as the choice that gets picked ('' when it is left to the user). */
const picksFor = (label: string, options: string[], profile: Record<string, string>): string => {
  const cfg = effectiveConfig({ vars: {}, rules: [], profile } as Config);
  const r = resolveField(baseField({ kind: 'choice', label, prompt: '', options }), 'https://x.test', cfg, {});
  const hit = r ? pickOptionMatch(options, r.value) : null;
  return hit && 'index' in hit ? options[hit.index]! : '';
};

test('degree: "BE" is a degree, the word "be" is not', () => {
  for (const degree of ['Bachelor of Engineering', 'B.E.', 'BE']) {
    const p = (o: string[]) => picksFor('Degree', o, { degree });
    assert.equal(p(['Some college, to be completed', 'Undergraduate', 'Graduate']), 'Undergraduate');
    assert.equal(p(['Degree to be completed', "Bachelor's Degree"]), "Bachelor's Degree");
    assert.equal(p(['High School Diploma', "Bachelor's Degree (or equivalent)", "Master's Degree"]), "Bachelor's Degree (or equivalent)");
    assert.equal(p(['Bachelor of Arts', 'Bachelor of Science', 'Bachelor of Engineering']), 'Bachelor of Engineering');
    assert.equal(p(["Bachelor's degree in progress", "Bachelor's degree completed"]), '');
  }
});

test('a "not" beside the question does not turn it around', () => {
  const p = (q: string) => picksFor(q, ['Yes', 'No'], { workAuth: 'Yes', sponsorship: 'No', relocate: 'Yes' });
  assert.equal(p('Are you legally authorized to work in the United States? This role does not offer sponsorship.'), 'Yes');
  assert.equal(p('Are you willing to relocate? Relocation assistance is not provided.'), 'Yes');
  assert.equal(p('Are you willing to relocate if you are not local?'), 'Yes');
  assert.equal(p('Will you require sponsorship? We do not sponsor visas for this role.'), 'No');
  assert.equal(p('Do you need sponsorship for work authorization?'), 'No');
  assert.equal(p('Are you NOT authorized to work in the United States?'), '');
  assert.equal(p('Are you authorized to work in the United States and do not require sponsorship?'), '');
});
