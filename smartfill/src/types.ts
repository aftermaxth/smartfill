export type FieldKind =
  | 'math'
  | 'combo'
  | 'select'
  | 'choice'
  | 'date'
  | 'editable'
  | 'spin'
  | 'file'
  | 'input';

export interface FieldIR {
  id: string;
  frameId?: number;
  kind: FieldKind;
  label: string;
  prefix: string;
  suffix: string;
  prompt: string;
  options?: string[];
  /** False when a dropdown/choice list exceeded 200 options and was capped. */
  optionsComplete?: boolean;
  /** True when a choice field represents a multi-select checkbox group. */
  multi?: boolean;
  /** Current country/dial text when an intl-tel country picker is paired with a Phone input. */
  phoneCountry?: string;
  /** Zero-based index when a field belongs to a repeating sibling block (e.g. "Add another" education/work). */
  repeatIndex?: number;
  value: string;
  required: boolean;
  protected: boolean;
  signature: string;
}

export interface Rule {
  match: string;
  value: string;
  type?: 'date' | 'math' | 'choice';
  unit?: string;
  priority?: number;
  /** Optional negative regex tested against the full field text; skips the rule when matched. */
  excludeMatch?: string;
  /** Optional semantic key (e.g. PROFILE_FIELDS key or '__answer__') for context-aware adaptation. */
  key?: string;
}

export interface AiConfig {
  enabled: boolean;
  provider?: 'gemini';
  /** Development builds only: a local test server (see geminiEndpoint). Ignored in release builds. */
  endpoint?: string;
  apiKey: string;
  model: string;
}

export interface SavedAnswer {
  question: string;
  answer: string;
}

export interface Config {
  vars: Record<string, string>;
  /** "My info": keyed by PROFILE_FIELDS[].key */
  profile?: Record<string, string>;
  /** Answers the user typed for specific questions, reused on later applications. */
  answers?: SavedAnswer[];
  profileText?: string;
  /** Summary handed over by the user's chat AI (SmartFill link); used by the small AI for gaps. */
  chatContext?: string;
  /** When the user agreed to send data to Gemini (first-use consent), as a timestamp. */
  aiConsentAt?: number;
  /** Desired salary is sent to the AI only if the user turns this on. */
  shareSalaryWithAi?: boolean;
  /** The user lets the linked chat AI fill its answers without an approval each time (off unless they tick it). */
  autoChat?: boolean;
  rules: Rule[];
  ai?: AiConfig;
}

export interface SiteMemoryEntry {
  value: string;
  updatedAt: number;
  hits: number;
}

export type SiteMemoryMap = Record<string, SiteMemoryEntry>;

export interface FillPlanItem {
  fieldId: string;
  value: string;
  type?: Rule['type'];
  source: 'override' | 'memory' | 'rule' | 'fuzzy' | 'ai';
  confidence: number;
  /** Replace what is in the field: the site wrote it there itself (from an uploaded resume), not the user. */
  overwrite?: boolean;
  /** For a phone number: the user's country, to tell apart countries that share a dialing code. */
  country?: string;
}

/** The resume the user keeps in My info, attached to resume upload fields. Never sent to an AI. */
export interface ResumeFile {
  name: string;
  type: string;
  /** base64 */
  data: string;
}

export interface FillOutcome {
  id: string;
  frameId?: number;
  label: string;
  kind: FieldKind;
  value: string;
  status: 'verified' | 'preview' | 'skipped' | 'protected' | 'unmatched' | 'failed';
  driver?: string;
  source?: FillPlanItem['source'];
  reason?: string;
}

export interface CtaState {
  text: string;
  disabled: boolean;
  role: 'next' | 'final' | 'other';
}

export interface ScanSnapshot {
  pageId?: string;
  url: string;
  origin: string;
  frameId?: number;
  hasModal: boolean;
  modalTitle?: string;
  fields: FieldIR[];
  ctas: CtaState[];
  /** Whether SmartFill's Next would press a button on this frame now, and which one (same check as pressing). */
  next?: { ok: boolean; text?: string; reason?: string };
}

export interface ApplyRequest {
  items: FillPlanItem[];
  overwrite: boolean;
  dryRun: boolean;
  /**
   * Signatures (in field order) of the scan the plan was built from. When present, the
   * content script re-senses and refuses with `stale: true` if the page no longer matches.
   */
  expectSignatures?: string[];
}
