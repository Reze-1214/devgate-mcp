import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export interface XdgPaths {
  configDir: string;
  configPath: string;
  dataDir: string;
  dbPath: string;
  runtimeDir: string;
  socketPath: string;
  pidPath: string;
}

export interface XdgOptions {
  env?: Record<string, string | undefined>;
  homeDir?: string;
  uid?: number;
}

export interface WritableLog {
  write: (chunk: string) => unknown;
}

export function getXdgPaths(options: XdgOptions = {}): XdgPaths {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0);

  const configHome = nonEmpty(env.XDG_CONFIG_HOME) ?? path.join(homeDir, ".config");
  const dataHome = nonEmpty(env.XDG_DATA_HOME) ?? path.join(homeDir, ".local", "share");
  const runtimeDir = nonEmpty(env.XDG_RUNTIME_DIR) ?? "/tmp";

  const configDir = path.join(configHome, "devgate");
  const dataDir = path.join(dataHome, "devgate");

  return {
    configDir,
    configPath: path.join(configDir, "config.toml"),
    dataDir,
    dbPath: path.join(dataDir, "audit.db"),
    runtimeDir,
    socketPath: path.join(runtimeDir, `devgate-${uid}.sock`),
    pidPath: path.join(runtimeDir, `devgate-${uid}.pid`),
  };
}

export function ensureDir(dirPath: string, mode = 0o700): void {
  fs.mkdirSync(dirPath, { recursive: true, mode });
}

export function writeFileRestricted(filePath: string, content: string, mode = 0o600): void {
  ensureDir(path.dirname(filePath), 0o700);
  fs.writeFileSync(filePath, content, { encoding: "utf8", mode });
  fs.chmodSync(filePath, mode);
}

/**
 * Checks whether config.toml has permissions readable/writable by group or others.
 * Emits a warning to stderr when mode bits outside 0600 (i.e. 0o077) are set.
 */
export function checkConfigPermissions(
  configPath: string,
  stderr: WritableLog = process.stderr,
): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(configPath);
  } catch (err) {
    if (isErrnoException(err) && err.code === "ENOENT") {
      return true;
    }
    throw err;
  }

  if ((stat.mode & 0o077) !== 0) {
    const modeOctal = (stat.mode & 0o777).toString(8).padStart(4, "0");
    stderr.write(
      `warning: ${configPath} has permissive mode ${modeOctal}; run chmod 600 ${configPath}\n`,
    );
    return false;
  }
  return true;
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}
