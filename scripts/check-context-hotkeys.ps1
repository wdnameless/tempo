# Run with Tempo active and its interview pill visible.
# RegisterHotKey is an OS-level assertion: no UI mocks or source-text checks.
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class TempoHotkeyCheck {
  [DllImport("user32.dll", SetLastError=true)]
  public static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);
  [DllImport("user32.dll")]
  public static extern bool UnregisterHotKey(IntPtr window, int id);
}
"@
if (-not (Get-Process tempo -ErrorAction SilentlyContinue)) { throw 'Start Tempo before running this check' }
$keys = @(@('Escape', 0, 0x1B), @('Ctrl+Left', 2, 0x25), @('Ctrl+Up', 2, 0x26), @('Ctrl+Right', 2, 0x27), @('Ctrl+Down', 2, 0x28))
$failed = 0
$id = 9200
foreach ($key in $keys) {
  $id++
  if ([TempoHotkeyCheck]::RegisterHotKey([IntPtr]::Zero, $id, $key[1], $key[2])) {
    try { Write-Output "$($key[0]) FREE" }
    finally { [TempoHotkeyCheck]::UnregisterHotKey([IntPtr]::Zero, $id) | Out-Null }
  } else {
    Write-Output "$($key[0]) HELD win32=$([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
    $failed++
  }
}
if ($failed) { throw "$failed context keys are exclusively reserved" }
