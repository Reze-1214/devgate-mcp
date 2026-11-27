import type { RedactionConfig } from "../types/config";
import type { RedactionHit, RedactionResult, RedactionRuleType } from "../types/domain";
import { redactHighEntropyAssignments } from "./entropy";
import { harvestEnvSecrets, redactEnvSecrets } from "./env-harvester";
import { redactKnownPatterns } from "./patterns";

export interface RedactOptions {
  cwd?: string;
  config?: Partial<RedactionConfig>;
  envSecrets?: readonly string[];
}

const RULE_ORDER: readonly RedactionRuleType[] = [
  "PRIVATE_KEY",
  "DB_URL",
  "BEARER_TOKEN",
  "JWT",
  "API_KEY",
  "CUSTOM_PATTERN",
  "ENV_MATCH",
  "HIGH_ENTROPY",
];

export function redactText(input: string, options: RedactOptions = {}): RedactionResult {
  const enabled = options.config?.enabled ?? true;
  if (!enabled || input.length === 0) {
    return { sanitized: input, hits: [], totalRedacted: 0 };
  }

  const harvestDotenv = options.config?.harvest_dotenv ?? true;
  const minEnvLen = options.config?.min_env_secret_length ?? 8;
  const entropyThreshold = options.config?.entropy_threshold ?? 3.8;
  const customPatterns = options.config?.custom_patterns ?? [];

  // Layer 1: curated secret patterns and user-configured regexes.
  const layer1 = redactKnownPatterns(input, customPatterns);
  const counts: Partial<Record<RedactionRuleType, number>> = { ...layer1.counts };
  let sanitized = layer1.text;

  // Layer 2: literal secrets harvested from project .env files.
  let envCandidates: readonly string[] = options.envSecrets ?? [];
  if (envCandidates.length === 0 && harvestDotenv && options.cwd !== undefined) {
    envCandidates = harvestEnvSecrets({ cwd: options.cwd, minSecretLength: minEnvLen });
  }
  const layer2 = redactEnvSecrets(sanitized, envCandidates);
  sanitized = layer2.text;
  if (layer2.count > 0) {
    counts.ENV_MATCH = layer2.count;
  }

  // Layer 3: context-aware Shannon entropy on sensitive assignments.
  const layer3 = redactHighEntropyAssignments(sanitized, entropyThreshold);
  sanitized = layer3.text;
  if (layer3.count > 0) {
    counts.HIGH_ENTROPY = layer3.count;
  }

  const hits: RedactionHit[] = [];
  let totalRedacted = 0;
  for (const ruleType of RULE_ORDER) {
    const count = counts[ruleType] ?? 0;
    if (count > 0) {
      hits.push({ ruleType, count });
      totalRedacted += count;
    }
  }

  return { sanitized, hits, totalRedacted };
}

export function mergeRedactionHits(
  ...lists: ReadonlyArray<readonly RedactionHit[]>
): RedactionHit[] {
  const map = new Map<RedactionRuleType, number>();
  for (const list of lists) {
    for (const hit of list) {
      if (hit.count > 0) {
        map.set(hit.ruleType, (map.get(hit.ruleType) ?? 0) + hit.count);
      }
    }
  }
  return Array.from(map.entries()).map(([ruleType, count]) => ({ ruleType, count }));
}
