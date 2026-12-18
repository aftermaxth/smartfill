import { expandTemplate, memoryKey, norm, tokenize } from './shared.ts';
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
  tokens: Set<string>;
  unitTokens: Set<string> | null;
}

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
      return {
        rule,
        re,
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

function fuzzyScore(allRuleTokens: Set<string>, allFieldTokens: Set<string>): number {
  const ruleTokens = meaningful(allRuleTokens);
  const fieldTokens = meaningful(allFieldTokens);
  if (ruleTokens.size === 0) return 0;
  let hits = 0;
  for (const t of ruleTokens) if (fieldTokens.has(t)) hits++;
  const ratio = hits / ruleTokens.size;
  return ratio >= 0.65 && hits >= 1 ? 0.55 + ratio * 0.25 : 0;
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

  const mem = memory[memoryKey(origin, field.signature)];
  if (mem && mem.value !== '') {
    return { fieldId: field.id, value: mem.value, source: 'memory', confidence: 0.98 };
  }

  const unitHave = tokenize(`${field.suffix} ${field.prompt}`);
  const haystack = norm(`${field.prefix} ${field.label} ${field.suffix}`);
  const fullHaystack = norm(`${haystack} ${field.prompt}`);

  for (const [targetText, conf] of [
    [haystack, 0.92],
    [fullHaystack, 0.8],
  ] as const) {
    for (const cr of compiled) {
      if (!cr.re || !unitOk(cr, unitHave)) continue;
      if (!cr.re.test(targetText)) continue;
      const value = expandTemplate(cr.rule.value, config.vars ?? {});
      if (!value) continue;
      return { fieldId: field.id, value, type: cr.rule.type, source: 'rule', confidence: conf };
    }
  }

  // Fuzzy token fallback for adaptive matching when labels vary slightly
  const fieldTokens = tokenize(`${field.label} ${field.prefix} ${field.suffix}`);
  let best: { rule: Rule; score: number } | null = null;
  for (const cr of compiled) {
    if (!unitOk(cr, unitHave)) continue;
    const score = fuzzyScore(cr.tokens, fieldTokens);
    if (score > (best?.score ?? 0)) best = { rule: cr.rule, score };
  }
  if (best) {
    const value = expandTemplate(best.rule.value, config.vars ?? {});
    if (value) {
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
