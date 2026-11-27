import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ensureDir } from "../utils/paths";

export interface SystemdPathOptions {
  env?: Record<string, string | undefined>;
  homeDir?: string;
}

export function getSystemdUnitPath(options: SystemdPathOptions = {}): string {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const configHome = env.XDG_CONFIG_HOME?.trim() || path.join(homeDir, ".config");
  return path.join(configHome, "systemd", "user", "devgate.service");
}

export function resolveDaemonExecStart(
  execPath = process.execPath,
  entryScript = process.argv[1],
): string {
  const isBunRuntime = path.basename(execPath).startsWith("bun");
  if (isBunRuntime && entryScript !== undefined && !entryScript.startsWith("/$bunfs/")) {
    return `${quoteSystemdArg(execPath)} ${quoteSystemdArg(path.resolve(entryScript))} daemon run-fg`;
  }
  return `${quoteSystemdArg(execPath)} daemon run-fg`;
}

export function buildSystemdUnit(execStart: string): string {
  return [
    "[Unit]",
    "Description=devgate local approval and notification daemon",
    "After=network-online.target",
    "Wants=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${execStart}`,
    "Restart=on-failure",
    "RestartSec=5",
    "NoNewPrivileges=true",
    "PrivateTmp=true",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

export function writeSystemdUnit(options: {
  unitPath?: string;
  execStart?: string;
} = {}): string {
  const unitPath = options.unitPath ?? getSystemdUnitPath();
  const execStart = options.execStart ?? resolveDaemonExecStart();
  const content = buildSystemdUnit(execStart);

  ensureDir(path.dirname(unitPath), 0o755);
  fs.writeFileSync(unitPath, content, { encoding: "utf8", mode: 0o644 });
  fs.chmodSync(unitPath, 0o644);
  return unitPath;
}

function quoteSystemdArg(arg: string): string {
  if (/^[A-Za-z0-9_./:-]+$/.test(arg)) {
    return arg;
  }
  return `"${arg.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}
