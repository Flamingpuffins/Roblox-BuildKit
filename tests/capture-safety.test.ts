import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it.skipIf(process.platform !== "win32")("selects only a unique Studio place and validates the capture script without grabbing pixels", async () => {
  const script = readFileSync(new URL("../scripts/capture.ps1", import.meta.url), "utf8");
  const selection = script.slice(script.indexOf("$procs ="), script.indexOf("$script:spid ="));
  const check = `
    $ErrorActionPreference = 'Stop'
    function Get-Process { param($Name,$ErrorAction) return @([pscustomobject]@{Id=1;MainWindowTitle='Alpha'},[pscustomobject]@{Id=2;MainWindowTitle='Beta'}) }
    $ProcName = 'MockStudio'
    $Place = 'missing'
    $rejected = $false
    try { ${selection} } catch { $rejected = $true }
    if (-not $rejected) { throw 'Missing place selected another Studio' }
    $Place = ''
    $rejected = $false
    try { ${selection} } catch { $rejected = $true }
    if (-not $rejected) { throw 'Ambiguous Studio selection accepted' }
    $Place = 'beta'
    ${selection}
    if ($proc.Id -ne 2) { throw 'Wrong matching Studio' }
    $tokens = $null; $parseErrors = $null
    [System.Management.Automation.Language.Parser]::ParseFile('${fileURLToPath(new URL("../scripts/capture.ps1", import.meta.url)).replace(/'/g, "''")}', [ref]$tokens, [ref]$parseErrors) | Out-Null
    if ($parseErrors.Count) { throw 'Capture script syntax invalid' }
    Write-Output 'PASS'
  `;
  // Cold Windows runners initialize PowerShell modules on first use. Bound the
  // child itself without blocking Vitest's event loop or relaxing other tests.
  const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(check, "utf16le").toString("base64")], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  expect(stdout).toContain("PASS");
  expect(script).toContain("$fgThread = [WinCap]::GetWindowThreadProcessId");
  expect(script.indexOf("Foreground changed during capture")).toBeLessThan(script.indexOf("$bmp.Save("));
}, 45_000);
