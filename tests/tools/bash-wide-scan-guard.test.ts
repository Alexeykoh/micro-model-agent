import { describe, expect, it } from "vitest";
import { mkdtempSync } from "fs";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { isWideFilesystemScan } from "../../src/tools/bash-scan-guard";
import { bashTool } from "../../src/tools/bash";

const project = mkdtempSync(join(tmpdir(), "mma-scan-guard-"));

describe("bash wide-scan guard", () => {
  it("blocks recursive scans of drive roots and home", () => {
    expect(isWideFilesystemScan("Get-ChildItem -Path 'C:\\','E:\\' -Recurse", project, project)).toBe(true);
    expect(isWideFilesystemScan('dir /b /s "C:\\"', project, project)).toBe(true);
    expect(isWideFilesystemScan("dir /b /s %USERPROFILE% 2>nul", project, project)).toBe(true);
    expect(isWideFilesystemScan("Get-ChildItem -Path ~ -Recurse", project, project)).toBe(true);
    expect(isWideFilesystemScan("where /r C:\\ *.pem", project, project)).toBe(true);
    expect(isWideFilesystemScan("where /r C:\\ *.pem 2>&1 | find /c /v \"\"", project, project)).toBe(true);
    expect(isWideFilesystemScan('findstr /s /m "token" C:\\*.*', project, project)).toBe(true);
    expect(isWideFilesystemScan("tree /f C:\\", project, project)).toBe(true);
    expect(isWideFilesystemScan("robocopy C:\\ out /L /S", project, project)).toBe(true);
    expect(isWideFilesystemScan("Get-ChildItem -Path $env:USERPROFILE -Recurse", project, project)).toBe(true);
    expect(isWideFilesystemScan("Get-ChildItem -Path $env:APPDATA -Recurse", project, project)).toBe(true);
    expect(isWideFilesystemScan("Get-ChildItem -Path $env:LOCALAPPDATA -Recurse", project, project)).toBe(true);
    expect(isWideFilesystemScan("Get-ChildItem -Path $env:USERPROFILE\\* -Recurse", project, project)).toBe(true);
    expect(isWideFilesystemScan("grep -r token ~", project, project)).toBe(true);
    expect(isWideFilesystemScan("grep -r token ~/", project, project)).toBe(true);
  });

  it("blocks recursive '.' scans from a home/container workdir", () => {
    const home = homedir();
    expect(isWideFilesystemScan("dir /b /s . 2>nul", home, home)).toBe(true);
    expect(isWideFilesystemScan("Get-ChildItem -Recurse", home, project)).toBe(true);
    expect(isWideFilesystemScan('grep -r "token" .', home, project)).toBe(true);
  });

  it("allows scoped searches inside a project folder", () => {
    expect(isWideFilesystemScan('dir /b /s "Launcher"', project, project)).toBe(false);
    expect(isWideFilesystemScan("Get-ChildItem -Recurse -Filter *.ts src", project, project)).toBe(false);
    expect(isWideFilesystemScan('dir /b /s "C:\\Users\\Alexe\\projects\\app"', project, project)).toBe(false);
    expect(isWideFilesystemScan("grep -r foo src", project, project)).toBe(false);
    expect(isWideFilesystemScan('where /r "C:\\Users\\Alexe\\projects\\app" *.ts', project, project)).toBe(false);
    expect(isWideFilesystemScan("echo hi", project, project)).toBe(false);
    // Узкие подкаталоги под домашними переменными — не «весь дом» (ses_myeteja8).
    expect(
      isWideFilesystemScan(
        'Get-ChildItem -Path "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\" -Recurse -Depth 2',
        project,
        project,
      ),
    ).toBe(false);
    expect(
      isWideFilesystemScan('Get-ChildItem -Path "$env:USERPROFILE\\Desktop\\" -Recurse -Depth 2', project, project),
    ).toBe(false);
    expect(
      isWideFilesystemScan("Get-ChildItem -Path $env:LOCALAPPDATA\\tequila-n -Recurse -Depth 2", project, project),
    ).toBe(false);
    expect(isWideFilesystemScan("grep -r foo ~/project", project, project)).toBe(false);
  });

  it("bash handler rejects a wide scan before spawning a process", async () => {
    const ctx = {
      baseDir: project,
      config: { security: { enabled: false }, execution: { profile: "local-trusted" } },
      logger: { info: () => {}, error: () => {}, debug: () => {}, warn: () => {} },
    } as any;
    const res = await bashTool.handler(ctx, { command: "dir /b /s C:\\" });
    expect(res.success).toBe(false);
    expect(res.output).toContain("Blocked");
    expect(res.output).toContain("list_dir");
  });
});
