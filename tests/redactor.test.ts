import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { calculateShannonEntropy } from "../src/security/entropy";
import { redactText } from "../src/security/redactor";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "devgate-redactor-test-"));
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

describe("Secret Redaction Engine", () => {
  test("1. redacts GitHub classic and fine-grained PATs", () => {
    const classic = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2";
    const fine = "github_pat_" + "11ABCDEFG_0123456789abcdef";
    const res = redactText(`git push https://${classic}@github.com/org/repo and ${fine}`);

    expect(res.sanitized).toBe(
      "git push https://[REDACTED:API_KEY]@github.com/org/repo and [REDACTED:API_KEY]",
    );
    expect(res.sanitized).not.toContain(classic);
    expect(res.sanitized).not.toContain(fine);
    expect(res.hits).toEqual([{ ruleType: "API_KEY", count: 2 }]);
    expect(res.totalRedacted).toBe(2);
  });

  test("2. redacts AWS access keys (AKIA and ASIA)", () => {
    const akia = "AKIA" + "IOSFODNN7EXAMPLE";
    const asia = "ASIA" + "Q3XYZ1234567890A";
    const res = redactText(`AWS_ACCESS_KEY_ID=${akia} TEMP=${asia}`);

    expect(res.sanitized).toBe("AWS_ACCESS_KEY_ID=[REDACTED:API_KEY] TEMP=[REDACTED:API_KEY]");
    expect(res.totalRedacted).toBe(2);
  });

  test("3. redacts OpenAI, Anthropic, and Stripe secret keys", () => {
    const openai = "sk-proj-" + "AbCdEfGhIjKlMnOpQrStUvWxYz";
    const anthropic = "sk-ant-" + "api03_AbCdEfGhIjKlMnOpQrSt";
    const stripe = "sk-live-" + "1234567890AbCdEfGhIjKlMn";
    const res = redactText(`${openai} | ${anthropic} | ${stripe}`);

    expect(res.sanitized).toBe("[REDACTED:API_KEY] | [REDACTED:API_KEY] | [REDACTED:API_KEY]");
    expect(res.totalRedacted).toBe(3);
  });

  test("4. redacts Google API keys", () => {
    const gKey = "AIza" + "SyDaGmWKa4JsXZ-HjGw7ISLn_3456789012";
    const res = redactText(`GOOGLE_API_KEY=${gKey}`);

    expect(res.sanitized).toBe("GOOGLE_API_KEY=[REDACTED:API_KEY]");
    expect(res.hits).toEqual([{ ruleType: "API_KEY", count: 1 }]);
  });

  test("5. redacts Telegram bot tokens standalone and in API URLs", () => {
    const tgToken = "123456789:" + "AAH_1234567890abcdefghijKLMNOPQRSTU";
    const res = redactText(
      `curl https://api.telegram.org/bot${tgToken}/getMe && echo ${tgToken}`,
    );

    expect(res.sanitized).toBe(
      "curl https://api.telegram.org/bot[REDACTED:API_KEY]/getMe && echo [REDACTED:API_KEY]",
    );
    expect(res.totalRedacted).toBe(2);
  });

  test("6. redacts JWT tokens", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9." +
      "eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIn0." +
      "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const res = redactText(`token=${jwt}`);

    expect(res.sanitized).toBe("token=[REDACTED:JWT]");
    expect(res.hits).toEqual([{ ruleType: "JWT", count: 1 }]);
  });

  test("7. redacts Authorization Bearer headers", () => {
    const res = redactText("Authorization: Bearer super_secret_bearer_token_12345==");

    expect(res.sanitized).toBe("Authorization: Bearer [REDACTED:BEARER_TOKEN]");
    expect(res.hits).toEqual([{ ruleType: "BEARER_TOKEN", count: 1 }]);
  });

  test("8. redacts password in postgres:// and postgresql:// URLs while keeping scheme and user", () => {
    const res = redactText(
      "psql postgres://appuser:s3cr3tPass!@db.example.com:5432/app postgresql://admin:pw2@10.0.0.1/main",
    );

    expect(res.sanitized).toBe(
      "psql postgres://appuser:[REDACTED:DB_URL]@db.example.com:5432/app postgresql://admin:[REDACTED:DB_URL]@10.0.0.1/main",
    );
    expect(res.hits).toEqual([{ ruleType: "DB_URL", count: 2 }]);
  });

  test("9. redacts password in mysql://, mongodb+srv://, and redis:// URLs", () => {
    const res = redactText(
      "mysql://root:mySqlPass99@localhost/db redis://default:redisSecret12@cache:6379 mongodb+srv://srv:mongoPass!@cluster.net/app",
    );

    expect(res.sanitized).toBe(
      "mysql://root:[REDACTED:DB_URL]@localhost/db redis://default:[REDACTED:DB_URL]@cache:6379 mongodb+srv://srv:[REDACTED:DB_URL]@cluster.net/app",
    );
    expect(res.totalRedacted).toBe(3);
  });

  test("10. redacts multiline PEM private key blocks", () => {
    const pem = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7M",
      "b9xR9xR9xR9xR9xR9xR9xR9xR9xR9xR9xR9xR9xR9xR9xR9x",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");
    const res = redactText(`key:\n${pem}\ndone`);

    expect(res.sanitized).toBe("key:\n[REDACTED:PRIVATE_KEY]\ndone");
    expect(res.hits).toEqual([{ ruleType: "PRIVATE_KEY", count: 1 }]);
  });

  test("11. harvests and redacts secrets from .env, .env.local, and .env.production", () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, ".env"), 'STRIPE_WEBHOOK="whsec_test_9988776655"\n');
    fs.writeFileSync(path.join(dir, ".env.local"), "export LOCAL_SIGNING='local_sign_xyz_999'\n");
    fs.writeFileSync(path.join(dir, ".env.production"), "PROD_SALT=prod_salt_value_777\n");

    const res = redactText(
      "Using whsec_test_9988776655 with local_sign_xyz_999 and prod_salt_value_777",
      { cwd: dir },
    );

    expect(res.sanitized).toBe(
      "Using [REDACTED:ENV_MATCH] with [REDACTED:ENV_MATCH] and [REDACTED:ENV_MATCH]",
    );
    expect(res.hits).toEqual([{ ruleType: "ENV_MATCH", count: 3 }]);
  });

  test("12. sorts .env secrets longest-to-shortest to prevent partial substring collisions", () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, ".env"),
      "SHORT_KEY=secret_alpha\nLONG_KEY=secret_alpha_extended_token\n",
    );

    const res = redactText("val=secret_alpha_extended_token and short=secret_alpha", { cwd: dir });
    expect(res.sanitized).toBe("val=[REDACTED:ENV_MATCH] and short=[REDACTED:ENV_MATCH]");
    expect(res.totalRedacted).toBe(2);
  });

  test("13. ignores non-secret generic values and short values in .env", () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, ".env"),
      [
        "HOST=localhost",
        "LOOPBACK=127.0.0.1",
        "DEV_URL=http://localhost:3000",
        "NODE_ENV=development",
        "PROD_ENV=production",
        "FEATURE_FLAG=true",
        "PORT=3000",
        "SHORT_VAL=abc123",
      ].join("\n"),
    );

    const input =
      "Serving http://localhost:3000 on localhost (127.0.0.1) in development or production mode: true port 3000 abc123";
    const res = redactText(input, { cwd: dir });

    expect(res.sanitized).toBe(input);
    expect(res.totalRedacted).toBe(0);
    expect(res.hits).toEqual([]);
  });

  test("14. fails silently when .env files are absent in cwd", () => {
    const dir = makeTempDir();
    const res = redactText("echo hello world", { cwd: dir });
    expect(res.sanitized).toBe("echo hello world");
    expect(res.totalRedacted).toBe(0);
  });

  test("15. redacts high-entropy secrets on sensitive assignments", () => {
    const highEntropy = "k9M!pQ2xL7vR4wZ8nB5tY1cD3fG6hJ";
    expect(calculateShannonEntropy(highEntropy)).toBeGreaterThanOrEqual(3.8);

    const res = redactText(`api_secret=${highEntropy}\n"client_secret": "${highEntropy}"`);
    expect(res.sanitized).toBe(
      'api_secret=[REDACTED:HIGH_ENTROPY]\n"client_secret": "[REDACTED:HIGH_ENTROPY]"',
    );
    expect(res.hits).toEqual([{ ruleType: "HIGH_ENTROPY", count: 2 }]);
  });

  test("16. zero false positives on 40-char git commit SHAs, normal URLs, and TypeScript code", () => {
    const sample = [
      "git checkout a94a8fe5ccb19ba61c4c0873d391e987982fbbd3",
      "commit=9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      "const endpoint = 'https://api.example.com/v1/workspaces/proj_1234567890/deployments';",
      "const configPath = '/home/user/projects/devgate/src/security/redactor.ts';",
    ].join("\n");

    const res = redactText(sample);
    expect(res.sanitized).toBe(sample);
    expect(res.totalRedacted).toBe(0);
    expect(res.hits).toEqual([]);
  });

  test("17. zero false positives on low-entropy values even in sensitive assignments", () => {
    const lowEntropy = "aaaaaaaaaaaaaaaaaaaa";
    expect(calculateShannonEntropy(lowEntropy)).toBe(0);

    const res = redactText(`password=${lowEntropy}`);
    expect(res.sanitized).toBe(`password=${lowEntropy}`);
    expect(res.totalRedacted).toBe(0);
  });

  test("18. applies custom patterns and never leaks raw secret text in hit metadata", () => {
    const customSecret = "INTERNAL_KEY_998877665544";
    const res = redactText(`sending ${customSecret}`, {
      config: {
        custom_patterns: ["INTERNAL_KEY_[0-9]{12}"],
      },
    });

    expect(res.sanitized).toBe("sending [REDACTED:CUSTOM_PATTERN]");
    expect(res.hits).toEqual([{ ruleType: "CUSTOM_PATTERN", count: 1 }]);
    expect(JSON.stringify(res)).not.toContain(customSecret);
  });

  test("19. returns untouched text when redaction is disabled", () => {
    const secret = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2";
    const res = redactText(secret, { config: { enabled: false } });

    expect(res.sanitized).toBe(secret);
    expect(res.totalRedacted).toBe(0);
    expect(res.hits).toEqual([]);
  });

  test("20. is idempotent when called repeatedly on already sanitized output", () => {
    const first = redactText(
      "api_secret=k9M!pQ2xL7vR4wZ8nB5tY1cD3fG6hJ postgres://u:p123@db/app",
    );
    const second = redactText(first.sanitized);

    expect(second.sanitized).toBe(first.sanitized);
    expect(second.totalRedacted).toBe(0);
    expect(second.hits).toEqual([]);
  });
});
