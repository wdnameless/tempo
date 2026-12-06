# Run with Tempo active and its interview pill visible.
# RegisterHotKey is an OS-level assertion: no UI mocks or source-text checks.
# FREE = Tempo must NOT hold the key (games/editors keep it).
# HELD = Tempo's own PTT default must be registered.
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
# Must stay FREE: every global removed by no-global-hotkeys (R01).
$free = @(@('Escape', 0, 0x1B), @('Ctrl+Q', 2, 0x51), @('Ctrl+S', 2, 0x53), @('Ctrl+I', 2, 0x49), @('Alt+S', 1, 0x53), @('Alt+R', 1, 0x52), @('PrintScreen', 0, 0x2C), @('Ctrl+Alt+Space', 3, 0x20), @('Ctrl+Backslash', 2, 0xDC), @('Ctrl+Shift+D', 6, 0x44))
# Must stay HELD while Tempo runs: the exotic PTT default (R02 control).
$held = @(@('PTT-default Ctrl+Alt+Shift+D', 7, 0x44))
$failed = 0
$id = 9200
foreach ($key in $free) {
  $id++
  if ([TempoHotkeyCheck]::RegisterHotKey([IntPtr]::Zero, $id, $key[1], $key[2])) {
    try { Write-Output "$($key[0]) FREE" }
    finally { [TempoHotkeyCheck]::UnregisterHotKey([IntPtr]::Zero, $id) | Out-Null }
  } else {
    Write-Output "$($key[0]) HELD win32=$([Runtime.InteropServices.Marshal]::GetLastWin32Error())"
    $failed++
  }
}
foreach ($key in $held) {
  $id++
  if ([TempoHotkeyCheck]::RegisterHotKey([IntPtr]::Zero, $id, $key[1], $key[2])) {
    try { Write-Output "$($key[0]) FREE (expected HELD)" }
    finally { [TempoHotkeyCheck]::UnregisterHotKey([IntPtr]::Zero, $id) | Out-Null }
    $failed++
  } else {
    Write-Output "$($key[0]) HELD"
  }
}
if ($failed) { throw "$failed hotkey expectations violated" }
