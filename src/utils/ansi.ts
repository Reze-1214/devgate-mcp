// Matches OSC sequences, CSI sequences, and 2-byte ESC sequences.
const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_PATTERN, "");
}

export function shouldUseColor(
  stream: { isTTY?: boolean } = process.stdout,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") {
    return false;
  }
  if (env.TERM === "dumb") {
    return false;
  }
  return Boolean(stream.isTTY);
}

function wrap(code: string, text: string, enabled: boolean): string {
  if (!enabled) return text;
  return `\x1b[${code}m${text}\x1b[0m`;
}

export const ansi = {
  bold: (text: string, enabled = shouldUseColor()): string => wrap("1", text, enabled),
  dim: (text: string, enabled = shouldUseColor()): string => wrap("2", text, enabled),
  red: (text: string, enabled = shouldUseColor()): string => wrap("31", text, enabled),
  green: (text: string, enabled = shouldUseColor()): string => wrap("32", text, enabled),
  yellow: (text: string, enabled = shouldUseColor()): string => wrap("33", text, enabled),
  cyan: (text: string, enabled = shouldUseColor()): string => wrap("36", text, enabled),
};
