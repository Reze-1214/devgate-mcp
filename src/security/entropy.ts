const SENSITIVE_ASSIGNMENT_RE =
  /((?:token|secret|password|passwd|pwd|api[_-]?key|access[_-]?key|auth[_-]?key|client[_-]?secret|private[_-]?key)["']?\s*[:=]\s*["']?)([^\s"']{16,})(["']?)/gi;

export function calculateShannonEntropy(value: string): number {
  if (value.length === 0) return 0;

  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }

  let entropy = 0;
  const len = value.length;
  for (const count of counts.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function redactHighEntropyAssignments(
  input: string,
  threshold = 3.8,
): { text: string; count: number } {
  let count = 0;
  const text = input.replace(
    SENSITIVE_ASSIGNMENT_RE,
    (full, prefix: string, value: string, suffix: string) => {
      if (value.startsWith("[REDACTED:")) {
        return full;
      }
      if (calculateShannonEntropy(value) >= threshold) {
        count += 1;
        return `${prefix}[REDACTED:HIGH_ENTROPY]${suffix}`;
      }
      return full;
    },
  );

  return { text, count };
}
