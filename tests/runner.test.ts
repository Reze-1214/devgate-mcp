import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runWrappedCommand, type RunnerIpc } from "../src/client/runner";
import type { ApprovalRequest, ApprovalResponse, NotifyRequest } from "../src/types/protocol";

function makeFakeIpc(approveResult: ApprovalResponse): {
  ipc: RunnerIpc;
  approvals: ApprovalRequest[];
  notifications: NotifyRequest[];
} {
  const approvals: ApprovalRequest[] = [];
  const notifications: NotifyRequest[] = [];

  const ipc: RunnerIpc = {
    async requestApproval(req) {
      approvals.push(req);
      return approveResult;
    },
    async sendNotify(req) {
      notifications.push(req);
    },
  };

  return { ipc, approvals, notifications };
}

describe("CLI Process Runner", () => {
  test("passes through stdout/stderr and preserves exact child exit codes 0 and 42", async () => {
    const outChunks: string[] = [];
    const errChunks: string[] = [];
    const fake = makeFakeIpc({ id: "AAAA", approved: true, status: "APPROVED", note: null });

    const code0 = await runWrappedCommand({
      command: ["sh", "-c", "echo hi; exit 0"],
      ipc: fake.ipc,
      stdout: { write: (s) => outChunks.push(s) },
      stderr: { write: (s) => errChunks.push(s) },
    });
    expect(code0).toBe(0);
    expect(outChunks.join("")).toContain("hi");
    expect(fake.notifications.length).toBe(1);
    expect(fake.notifications[0]?.level).toBe("success");
    expect(fake.notifications[0]?.exitCode).toBe(0);

    const code42 = await runWrappedCommand({
      command: ["sh", "-c", "echo err >&2; exit 42"],
      ipc: fake.ipc,
      stdout: { write: (s) => outChunks.push(s) },
      stderr: { write: (s) => errChunks.push(s) },
    });
    expect(code42).toBe(42);
    expect(errChunks.join("")).toContain("err");
    expect(fake.notifications.length).toBe(2);
    expect(fake.notifications[1]?.level).toBe("error");
    expect(fake.notifications[1]?.exitCode).toBe(42);
  });

  test("--on-fail suppresses notification on exit 0 and sends on non-zero exit", async () => {
    const fake = makeFakeIpc({ id: "AAAA", approved: true, status: "APPROVED", note: null });

    const okCode = await runWrappedCommand({
      command: ["sh", "-c", "echo ok; exit 0"],
      onFail: true,
      ipc: fake.ipc,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    expect(okCode).toBe(0);
    expect(fake.notifications.length).toBe(0);

    const failCode = await runWrappedCommand({
      command: ["sh", "-c", "echo boom >&2; exit 7"],
      onFail: true,
      ipc: fake.ipc,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    expect(failCode).toBe(7);
    expect(fake.notifications.length).toBe(1);
    expect(fake.notifications[0]?.exitCode).toBe(7);
  });

  test("--min-duration suppresses notification for fast commands", async () => {
    const fake = makeFakeIpc({ id: "AAAA", approved: true, status: "APPROVED", note: null });
    let tick = 1000;

    const code = await runWrappedCommand({
      command: ["sh", "-c", "echo fast"],
      minDurationSec: 5,
      ipc: fake.ipc,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
      now: () => {
        const val = tick;
        tick += 200;
        return val;
      },
    });

    expect(code).toBe(0);
    expect(fake.notifications.length).toBe(0);
  });

  test("--confirm with approved: false does NOT execute command and exits 126", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "devgate-runner-test-"));
    const markerFile = path.join(tmpDir, "should-not-exist");
    const errChunks: string[] = [];
    const fake = makeFakeIpc({
      id: "K7M2",
      approved: false,
      status: "DENIED",
      note: "unsafe",
    });

    try {
      const code = await runWrappedCommand({
        command: ["sh", "-c", `touch ${markerFile}`],
        cwd: tmpDir,
        confirm: true,
        riskLevel: "high",
        ipc: fake.ipc,
        stdout: { write: () => {} },
        stderr: { write: (s) => errChunks.push(s) },
      });

      expect(code).toBe(126);
      expect(fs.existsSync(markerFile)).toBe(false);
      expect(fake.approvals.length).toBe(1);
      expect(fake.approvals[0]?.riskLevel).toBe("high");
      expect(errChunks.join("")).toContain("denied");
      expect(fake.notifications.length).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("--confirm with approved: true executes command and redacts secrets in logs and command", async () => {
    const fake = makeFakeIpc({ id: "K7M2", approved: true, status: "APPROVED", note: null });
    const dummyToken = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2";

    const code = await runWrappedCommand({
      command: ["sh", "-c", `echo "token=${dummyToken}"`],
      confirm: true,
      ipc: fake.ipc,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });

    expect(code).toBe(0);
    expect(fake.approvals[0]?.detail).not.toContain(dummyToken);
    expect(fake.approvals[0]?.detail).toContain("[REDACTED:API_KEY]");
    expect(fake.notifications[0]?.message).toContain("[REDACTED:API_KEY]");
    expect(fake.notifications[0]?.message).not.toContain(dummyToken);
  });
});
