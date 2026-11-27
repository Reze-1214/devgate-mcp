import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ansi, shouldUseColor, stripAnsi } from "../src/utils/ansi";
import { ConfigError, loadConfig, parseAndValidateConfig } from "../src/utils/config";
import { parseDurationSec } from "../src/utils/duration";
import {
  SHORT_ID_ALPHABET,
  SHORT_ID_LENGTH,
  generateEventId,
  generateShortId,
} from "../src/utils/id";
import {
  checkConfigPermissions,
  getXdgPaths,
  writeFileRestricted,
} from "../src/utils/paths";
import { RingBuffer } from "../src/utils/ring-buffer";
import {
  buildSystemdUnit,
  getSystemdUnitPath,
  resolveDaemonExecStart,
  writeSystemdUnit,
} from "../src/client/systemd";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devgate-utils-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("RingBuffer", () => {
  test("preserves insertion order within capacity", () => {
    const rb = new RingBuffer(4);
    rb.push("line 1");
    rb.push("line 2");
    rb.push("line 3");

    expect(rb.size).toBe(3);
    expect(rb.toArray()).toEqual(["line 1", "line 2", "line 3"]);
  });

  test("evicts oldest lines when exceeding capacity", () => {
    const rb = new RingBuffer(3);
    rb.pushLines(["a", "b", "c", "d", "e"]);

    expect(rb.size).toBe(3);
    expect(rb.toArray()).toEqual(["c", "d", "e"]);
  });

  test("handles zero capacity and clear cleanly", () => {
    const zero = new RingBuffer(0);
    zero.push("ignored");
    expect(zero.size).toBe(0);
    expect(zero.toArray()).toEqual([]);

    const rb = new RingBuffer(2);
    rb.pushLines(["x", "y"]);
    rb.clear();
    expect(rb.size).toBe(0);
    expect(rb.toArray()).toEqual([]);
  });

  test("rejects negative or non-integer capacities", () => {
    expect(() => new RingBuffer(-1)).toThrow(RangeError);
    expect(() => new RingBuffer(1.5)).toThrow(RangeError);
  });
});

describe("duration parser", () => {
  test("parses seconds, minutes, hours, and bare numbers", () => {
    expect(parseDurationSec("15s")).toBe(15);
    expect(parseDurationSec("2m")).toBe(120);
    expect(parseDurationSec("1h")).toBe(3600);
    expect(parseDurationSec("90")).toBe(90);
    expect(parseDurationSec("0")).toBe(0);
    expect(parseDurationSec(" 5M ")).toBe(300);
  });

  test("rejects negative, empty, or invalid inputs", () => {
    expect(() => parseDurationSec("-5s")).toThrow();
    expect(() => parseDurationSec("-1")).toThrow();
    expect(() => parseDurationSec("")).toThrow();
    expect(() => parseDurationSec("abc")).toThrow();
    expect(() => parseDurationSec("10x")).toThrow();
    expect(() => parseDurationSec("0s", { minSec: 1 })).toThrow();
  });
});

describe("id generator", () => {
  test("generates 4-character IDs from unambiguous alphabet", () => {
    const allowed = new Set(SHORT_ID_ALPHABET.split(""));
    const forbidden = new Set(["0", "O", "1", "I", "L"]);

    for (let i = 0; i < 200; i += 1) {
      const id = generateShortId();
      expect(id.length).toBe(SHORT_ID_LENGTH);
      for (const ch of id) {
        expect(allowed.has(ch)).toBe(true);
        expect(forbidden.has(ch)).toBe(false);
      }
    }
  });

  test("avoids collisions with existing active IDs", () => {
    const first = generateShortId();
    const existing = new Set([first]);
    const second = generateShortId(existing);
    expect(second).not.toBe(first);
  });

  test("generates valid UUID event IDs", () => {
    const eventId = generateEventId();
    expect(eventId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });
});

describe("ansi helpers", () => {
  test("strips ANSI color and control sequences", () => {
    const colored = "\x1b[31merror:\x1b[0m \x1b[1;33mwarning\x1b[0m\x1b[K";
    expect(stripAnsi(colored)).toBe("error: warning");
  });

  test("respects NO_COLOR and non-TTY detection", () => {
    expect(shouldUseColor({ isTTY: true }, {})).toBe(true);
    expect(shouldUseColor({ isTTY: false }, {})).toBe(false);
    expect(shouldUseColor({ isTTY: true }, { NO_COLOR: "1" })).toBe(false);
    expect(shouldUseColor({ isTTY: true }, { TERM: "dumb" })).toBe(false);
    expect(ansi.red("fail", false)).toBe("fail");
    expect(ansi.red("fail", true)).toBe("\x1b[31mfail\x1b[0m");
  });
});

describe("config validation and paths", () => {
  test("parses valid config with defaults applied", () => {
    const cfg = parseAndValidateConfig(`
[telegram]
bot_token = "123456789:ABCDEF_token_value"
allowed_chat_id = "987654321"
`);

    expect(cfg.channel).toBe("telegram");
    expect(cfg.host_label.length).toBeGreaterThan(0);
    expect(cfg.telegram.poll_timeout_sec).toBe(30);
    expect(cfg.defaults.approval_timeout_sec).toBe(300);
    expect(cfg.defaults.ask_timeout_sec).toBe(300);
    expect(cfg.defaults.log_tail_lines).toBe(25);
    expect(cfg.defaults.min_duration_sec).toBe(0);
    expect(cfg.redaction.enabled).toBe(true);
    expect(cfg.redaction.harvest_dotenv).toBe(true);
    expect(cfg.redaction.min_env_secret_length).toBe(8);
    expect(cfg.redaction.entropy_threshold).toBe(3.8);
    expect(cfg.redaction.custom_patterns).toEqual([]);
  });

  test("parses full explicit config including negative group chat ID", () => {
    const cfg = parseAndValidateConfig(`
host_label = "workstation"
channel = "telegram"

[telegram]
bot_token = "123456789:ABCDEF_token_value"
allowed_chat_id = "-1001234567890"
poll_timeout_sec = 45

[defaults]
approval_timeout_sec = 120
ask_timeout_sec = 180
log_tail_lines = 40
min_duration_sec = 5

[redaction]
enabled = false
harvest_dotenv = false
min_env_secret_length = 12
entropy_threshold = 4.2
custom_patterns = ["CUSTOM_[A-Z0-9]{10}"]
`);

    expect(cfg.host_label).toBe("workstation");
    expect(cfg.telegram.allowed_chat_id).toBe("-1001234567890");
    expect(cfg.telegram.poll_timeout_sec).toBe(45);
    expect(cfg.defaults.log_tail_lines).toBe(40);
    expect(cfg.redaction.enabled).toBe(false);
    expect(cfg.redaction.custom_patterns).toEqual(["CUSTOM_[A-Z0-9]{10}"]);
    expect(cfg.commands).toEqual({});
  });

  test("validates [commands] presets and rejects invalid preset names or empty commands", () => {
    const cfg = parseAndValidateConfig(`
[telegram]
bot_token = "123:abc"
allowed_chat_id = "12345"

[commands]
status = "git status -sb"
tests = { cmd = "bun test", cwd = "/tmp", timeout_sec = 90 }
`);
    expect(cfg.commands.status).toEqual({ cmd: "git status -sb", timeout_sec: 60 });
    expect(cfg.commands.tests).toEqual({ cmd: "bun test", cwd: "/tmp", timeout_sec: 90 });

    expect(() =>
      parseAndValidateConfig(`
[telegram]
bot_token = "123:abc"
allowed_chat_id = "12345"

[commands]
"bad name!" = "echo hi"
`),
    ).toThrow(ConfigError);

    expect(() =>
      parseAndValidateConfig(`
[telegram]
bot_token = "123:abc"
allowed_chat_id = "12345"

[commands]
empty = ""
`),
    ).toThrow(ConfigError);
  });

  test("rejects missing required fields, wrong types, negative timeouts, and bad regex", () => {
    expect(() => parseAndValidateConfig(`channel = "telegram"`)).toThrow(ConfigError);
    expect(() =>
      parseAndValidateConfig(`
[telegram]
bot_token = ""
allowed_chat_id = "12345"
`),
    ).toThrow(ConfigError);
    expect(() =>
      parseAndValidateConfig(`
[telegram]
bot_token = "123:abc"
allowed_chat_id = "not-a-number"
`),
    ).toThrow(ConfigError);
    expect(() =>
      parseAndValidateConfig(`
[telegram]
bot_token = "123:abc"
allowed_chat_id = "12345"

[defaults]
approval_timeout_sec = -10
`),
    ).toThrow(ConfigError);
    expect(() =>
      parseAndValidateConfig(`
[telegram]
bot_token = "123:abc"
allowed_chat_id = "12345"
poll_timeout_sec = "30"
`),
    ).toThrow(ConfigError);
    expect(() =>
      parseAndValidateConfig(`
[telegram]
bot_token = "123:abc"
allowed_chat_id = "12345"

[redaction]
custom_patterns = ["[unclosed"]
`),
    ).toThrow(ConfigError);
  });

  test("computes XDG paths and warns on permissive config permissions", () => {
    const xdg = getXdgPaths({
      homeDir: "/home/tester",
      uid: 1000,
      env: {
        XDG_CONFIG_HOME: "/custom/cfg",
        XDG_DATA_HOME: "/custom/data",
        XDG_RUNTIME_DIR: "/run/user/1000",
      },
    });

    expect(xdg.configPath).toBe("/custom/cfg/devgate/config.toml");
    expect(xdg.dbPath).toBe("/custom/data/devgate/audit.db");
    expect(xdg.socketPath).toBe("/run/user/1000/devgate-1000.sock");
    expect(xdg.pidPath).toBe("/run/user/1000/devgate-1000.pid");

    const dir = makeTempDir();
    const cfgPath = path.join(dir, "config.toml");
    writeFileRestricted(
      cfgPath,
      `
[telegram]
bot_token = "123:abc"
allowed_chat_id = "12345"
`,
    );

    const cleanWarnings: string[] = [];
    expect(checkConfigPermissions(cfgPath, { write: (s) => cleanWarnings.push(s) })).toBe(true);
    expect(cleanWarnings).toEqual([]);

    fs.chmodSync(cfgPath, 0o644);
    const warnings: string[] = [];
    const loaded = loadConfig(cfgPath, { write: (s) => warnings.push(s) });
    expect(loaded.telegram.allowed_chat_id).toBe("12345");
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain("0644");
  });
});

describe("systemd unit generator", () => {
  test("computes user unit path and generates valid ExecStart unit file", () => {
    const unitPath = getSystemdUnitPath({
      homeDir: "/home/tester",
      env: { XDG_CONFIG_HOME: "/custom/cfg" },
    });
    expect(unitPath).toBe("/custom/cfg/systemd/user/devgate.service");

    expect(resolveDaemonExecStart("/usr/local/bin/devgate", "/$bunfs/root/devgate")).toBe(
      "/usr/local/bin/devgate daemon run-fg",
    );
    expect(resolveDaemonExecStart("/home/tester/.bun/bin/bun", "src/index.ts")).toContain(
      "src/index.ts daemon run-fg",
    );

    const dir = makeTempDir();
    const outPath = path.join(dir, "systemd", "user", "devgate.service");
    const written = writeSystemdUnit({
      unitPath: outPath,
      execStart: "/usr/local/bin/devgate daemon run-fg",
    });
    expect(written).toBe(outPath);

    const content = fs.readFileSync(outPath, "utf8");
    expect(content).toBe(buildSystemdUnit("/usr/local/bin/devgate daemon run-fg"));
    expect(content).toContain("ExecStart=/usr/local/bin/devgate daemon run-fg");
    expect(content).toContain("WantedBy=default.target");
  });
});
