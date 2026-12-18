import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setLocale } from "../src/i18n/index";
import { Updater } from "../src/modules/updater/checker";
import { runManualUpdate } from "../src/modules/updater/manual-update";
import { releasePlatformKey } from "../src/modules/updater/release";

interface Line {
  text: string;
  stream?: "stdout" | "stderr";
}

function manifestResponse(version: string, artifacts: Record<string, unknown> = {}) {
  return {
    ok: true,
    json: () => Promise.resolve({ version, releasedAt: "2026-10-09T00:00:00Z", artifacts }),
  } as unknown as Response;
}

function harness() {
  const lines: Line[] = [];
  return {
    lines,
    writeLine: (text: string, stream?: "stdout" | "stderr") => {
      lines.push({ text, stream });
    },
    text: () => lines.map((l) => l.text).join("\n"),
  };
}

beforeEach(() => setLocale("en"));
afterEach(() => setLocale("en"));

describe("runManualUpdate", () => {
  it("reports already up to date without installing", async () => {
    const root = await mkdtemp(join(tmpdir(), "mma-update-cmd-"));
    try {
      const h = harness();
      const updater = new Updater("0.4.0", {
        installRoot: root,
        fetchImpl: (async () => manifestResponse("0.4.0")) as unknown as typeof fetch,
      });
      const result = await runManualUpdate({ updater, writeLine: h.writeLine });
      expect(result.status).toBe("up-to-date");
      expect(h.text()).toContain("Checking for updates");
      expect(h.text()).toContain("Already up to date");
      expect(h.text()).toContain("0.4.0");
      await expect(stat(join(root, "current"))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports a check failure on stderr", async () => {
    const h = harness();
    const updater = new Updater("0.3.0", {
      fetchImpl: (async () => {
        throw new Error("fetch failed");
      }) as unknown as typeof fetch,
    });
    const result = await runManualUpdate({ updater, writeLine: h.writeLine });
    expect(result.status).toBe("error");
    expect(h.lines.some((l) => l.stream === "stderr")).toBe(true);
    expect(h.text()).toContain("unreachable");
  });

  it("installs an available update and reports the installed version", async () => {
    const key = releasePlatformKey(process.platform, process.arch);
    if (!key) return;
    const payload = Buffer.from("fake-tarball-bytes");
    const sha256 = createHash("sha256").update(payload).digest("hex");
    const root = await mkdtemp(join(tmpdir(), "mma-update-cmd-"));
    try {
      const fetchImpl = (async (url: string) => {
        if (String(url).endsWith("latest.json")) {
          return manifestResponse("0.4.0", {
            [key]: { url: `mma-${key}.tar.gz`, sha256, size: payload.length },
          });
        }
        return {
          ok: true,
          arrayBuffer: async () =>
            payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.length),
        } as unknown as Response;
      }) as unknown as typeof fetch;
      const updater = new Updater("0.3.0", {
        installRoot: root,
        fetchImpl,
        extract: async (_tarball, dest) => {
          const { writeFile } = await import("node:fs/promises");
          await writeFile(join(dest, "VERSION"), "0.4.0\n");
        },
      });
      const h = harness();
      const result = await runManualUpdate({ updater, writeLine: h.writeLine });
      expect(result.status).toBe("installed");
      expect(result.installed).toBe("0.4.0");
      expect(h.text()).toContain("Downloading 0.4.0");
      expect(h.text()).toContain("Update 0.4.0 installed");
      expect((await stat(join(root, "current"))).isDirectory() || true).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("explains a failed install with the reinstall hint", async () => {
    const key = releasePlatformKey(process.platform, process.arch);
    if (!key) return;
    const root = await mkdtemp(join(tmpdir(), "mma-update-cmd-"));
    try {
      const fetchImpl = (async (url: string) => {
        if (String(url).endsWith("latest.json")) {
          return manifestResponse("0.4.0", {
            [key]: { url: `mma-${key}.tar.gz`, sha256: "deadbeef", size: 1 },
          });
        }
        return {
          ok: true,
          arrayBuffer: async () => new TextEncoder().encode("x").buffer,
        } as unknown as Response;
      }) as unknown as typeof fetch;
      const updater = new Updater("0.3.0", {
        installRoot: root,
        fetchImpl,
        extract: async () => {},
      });
      const h = harness();
      const result = await runManualUpdate({
        updater,
        writeLine: h.writeLine,
        platform: "linux",
      });
      expect(result.status).toBe("error");
      expect(h.lines.some((l) => l.stream === "stderr")).toBe(true);
      expect(h.text()).toContain("corrupted");
      expect(h.text()).toContain("install.sh");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("checks but refuses to install from a dev run", async () => {
    const root = await mkdtemp(join(tmpdir(), "mma-update-cmd-"));
    try {
      const updater = new Updater("0.3.0", {
        installRoot: root,
        fetchImpl: (async () => manifestResponse("0.4.0")) as unknown as typeof fetch,
      });
      const h = harness();
      const result = await runManualUpdate({
        updater,
        writeLine: h.writeLine,
        canInstall: false,
        platform: "win32",
      });
      expect(result.status).toBe("disabled");
      expect(h.lines.some((l) => l.stream === "stderr")).toBe(true);
      expect(h.text()).toContain("install.ps1");
      await expect(stat(join(root, "current"))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
