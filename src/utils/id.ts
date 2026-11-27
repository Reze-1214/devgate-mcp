export const SHORT_ID_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const SHORT_ID_LENGTH = 4;

// Rejection threshold eliminates modulo bias across 256 possible byte values.
const MAX_UNBIASED_BYTE = Math.floor(256 / SHORT_ID_ALPHABET.length) * SHORT_ID_ALPHABET.length;

export function generateShortId(existingIds?: ReadonlySet<string>): string {
  const maxAttempts = 64;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidate = sampleShortId();
    if (!existingIds || !existingIds.has(candidate)) {
      return candidate;
    }
  }
  throw new Error("Unable to allocate unique 4-character ID after 64 attempts");
}

export function generateEventId(): string {
  return crypto.randomUUID();
}

function sampleShortId(): string {
  const chars: string[] = [];
  const bytes = new Uint8Array(8);

  while (chars.length < SHORT_ID_LENGTH) {
    crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length && chars.length < SHORT_ID_LENGTH; i += 1) {
      const byte = bytes[i];
      if (byte === undefined || byte >= MAX_UNBIASED_BYTE) continue;
      const ch = SHORT_ID_ALPHABET[byte % SHORT_ID_ALPHABET.length];
      if (ch !== undefined) {
        chars.push(ch);
      }
    }
  }

  return chars.join("");
}
