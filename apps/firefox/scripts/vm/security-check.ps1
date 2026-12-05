# The Windows machine's protections (lima-driver-ressac-hcs), on a throwaway instance: run in Windows as the user who
# runs Ressac (not elevated; a member of Hyper-V Administrators), from a folder holding the shipped vm/ tools. It
# renders scripts/vm/lima.yaml as host/machine.ts does on win32, creates `rsc-check` in a fresh LIMA_HOME, prints one
# PASS/FAIL line per protection, and deletes the instance and its folders at the end. Exits 1 on any FAIL.
#   -Vm         the vm folder: bin\limactl.exe, podman.exe, lima.yaml, libexec\lima\lima-driver-ressac-hcs.exe
#   -Image      the machine's image (ressac-vm-*.raw, or a .vhdx)
#   -LanTarget  host:port of a LAN service this PC reaches (checked open from Windows first), default 10.0.2.2:5355
#               (the QEMU host of the port's test VM)
param([Parameter(Mandatory)][string]$Vm, [Parameter(Mandatory)][string]$Image, [string]$LanTarget = '10.0.2.2:5355')
$ErrorActionPreference = 'Stop'

$tmp = Join-Path $env:TEMP ("rsc-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
$env:LIMA_HOME = "$tmp\l"
$env:LIMA_DRIVERS_PATH = "$Vm\libexec\lima\lima-driver-ressac-hcs.exe"
$data = "$tmp\données"
$engine = "$tmp\engine"
$limactl = "$Vm\bin\limactl.exe"
$name = 'rsc-check'
New-Item -ItemType Directory -Force $env:LIMA_HOME, $data, $engine | Out-Null
Set-Content "$engine\harvester.mjs" 'engine'

$failed = 0
function Line([bool]$ok, [string]$what, [string]$detail = '') {
  if (-not $ok) { $script:failed++ }
  $d = ($detail -replace '\s+', ' ').Trim()
  if ($d.Length -gt 300) { $d = $d.Substring(0, 300) }
  Write-Output ("{0}  {1}{2}" -f ($(if ($ok) { 'PASS' } else { 'FAIL' })), $what, $(if ($d) { "  [$d]" } else { '' }))
}
# limactl through files, one pair per call, read shared: `limactl start` leaves the host agent running with its output
# handles (a pipe would never end, a reused file stays locked). Waits for limactl alone, not its children. A console of
# its own (hidden): Lima's CTRL_BREAK to its host agent would otherwise break into this script's debugger.
$calls = 0
function Lima([string[]]$a, [string]$stdin) {
  $n = "$tmp\call$(($script:calls++))"
  [IO.File]::WriteAllText("$n.in", $(if ($stdin) { $stdin } else { '' }))
  $p = Start-Process $limactl -ArgumentList $a -WindowStyle Hidden -PassThru -RedirectStandardInput "$n.in" -RedirectStandardOutput "$n.out" -RedirectStandardError "$n.err"
  $null = $p.Handle # else ExitCode stays empty once the process is gone
  $p.WaitForExit()
  $read = { param($f) $s = [IO.File]::Open($f, 'Open', 'Read', 'ReadWrite'); try { (New-Object IO.StreamReader $s).ReadToEnd() } finally { $s.Close() } }
  [pscustomobject]@{ Code = $p.ExitCode; Out = & $read "$n.out"; Err = & $read "$n.err" }
}
function Guest([string]$sh) { Lima @('shell', '--workdir', '/', $name, 'sh') $sh }
function Tcp([string]$h, [int]$port) {
  $c = New-Object Net.Sockets.TcpClient
  try { $c.ConnectAsync($h, $port).Wait(3000) -and $c.Connected } catch { $false } finally { $c.Close() }
}

try {
  # The template, as machine.ts renders it on win32 (Windows paths escaped, fixed guest mount points).
  $q = { param($p) $p.Replace('\', '\\') }
  $values = @{
    IMAGE = & $q $Image; RESSAC_ROOT = & $q $data; ENGINE = & $q $engine; CPUS = '2'; MEMORY = '3GiB'; VMTYPE = 'ressac-hcs'
    DNS = "hostResolver: {enabled: false}`ndns: [192.168.10.1]"; ARCH = 'x86_64'; MOUNT_TYPE = '9p'
    DATA_POINT = "`n  mountPoint: /ressac/data"; ENGINE_POINT = "`n  mountPoint: /ressac/engine"
  }
  # Comments first, as machine.ts: they name the placeholders, and a value filled there could break out of its line.
  $template = [regex]::Replace((Get-Content -Raw -Encoding UTF8 "$Vm\lima.yaml"), '(?m)^#.*\r?\n', '')
  $yaml = [regex]::Replace($template, '\{\{([A-Z_]+)\}\}', { param($m) $values[$m.Groups[1].Value] })
  [IO.File]::WriteAllText("$tmp\lima.yaml", $yaml)
  $start = Lima @('start', '--tty=false', "--name=$name", "$tmp\lima.yaml")
  Line ($start.Code -eq 0) 'machine: created and started from the shipped template' ($start.Err -split "`n" | Select-Object -Last 2)
  if ($start.Code -ne 0) { throw 'no machine' }

  # The check machine.ts runs after each start on Windows (GUEST_GUARDED), here on a real guest.
  $guard = Guest "grep -q ' /ressac/data 9p ' /proc/mounts && grep -q ' /ressac/engine 9p ' /proc/mounts && sudo iptables -t mangle -S RESSAC-LAN | grep -q DROP && sudo iptables -t nat -S OUTPUT | grep -q 192.168.5.2:5281 && pgrep -f 'ressac-guest hostfwd' >/dev/null && echo guarded"
  Line ($guard.Out.Trim() -eq 'guarded') 'machine: the boot check of machine.ts (GUEST_GUARDED) passes' "$($guard.Out) $($guard.Err)"

  # Shares: exactly the two, at their guest paths; nothing else of the host.
  $m = Guest "awk '`$3 == `"9p`" || `$3 == `"virtiofs`" || `$3 == `"cifs`" { print `$2 }' /proc/mounts | sort"
  $mounts = ($m.Out.Trim() -split "`n" | ForEach-Object { $_.Trim() }) -join ','
  Line ($mounts -eq '/ressac/data,/ressac/engine') 'machine: only /ressac/data and /ressac/engine are mounted from the host' $mounts
  $other = Guest 'for s in m2 C: c ""; do d=$(mktemp -d); sudo /run/ressac-guest mount "$s" $d 2>/dev/null && echo "mounted [$s]"; done; true'
  Line (-not ($other.Out -match 'mounted')) 'machine: no other Plan 9 share can be mounted (m2, C:, empty name)' $other.Out

  # The engine: read-only in the guest, and from the host even after a remount.
  $ro = Guest 'touch /ressac/engine/x 2>&1; sudo mount -o remount,rw /ressac/engine 2>&1; sudo touch /ressac/engine/y 2>&1; echo end'
  Line (-not (Test-Path "$engine\x") -and -not (Test-Path "$engine\y")) 'machine: the engine share stays read-only (a guest remount rw included)' $ro.Out
  $rw = Guest 'echo from-guest > /ressac/data/probe && echo ok'
  Line ((Test-Path "$data\probe") -and (Get-Content "$data\probe") -eq 'from-guest') 'machine: the data share is writable and reaches the host (control)' $rw.Out

  # A junction in the data folder is not a way out: it points to a folder outside the shares (in $tmp, never a system
  # folder: the cleanup must not reach through it), holding a canary file.
  New-Item -ItemType Directory -Force "$tmp\dehors" | Out-Null
  Set-Content "$tmp\dehors\canari.txt" 'outside'
  cmd /c mklink /J "$data\jonction" "$tmp\dehors" | Out-Null
  $j = Guest 'cat /ressac/data/jonction/canari.txt 2>&1; ls /ressac/data/jonction 2>&1; echo x > /ressac/data/jonction/new 2>&1; echo end'
  Line (-not ($j.Out -match '(?m)^outside') -and -not ($j.Out -match '(?m)^canari\.txt') -and -not (Test-Path "$tmp\dehors\new")) 'machine: a junction in the data folder neither shows nor takes files of the folder it points to' $j.Out

  # Guest to host: the host's loopback through 192.168.5.2 (as Lima's usernet), never the HCN adapter nor the LAN.
  $lst = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0); $lst.Start()
  $port = $lst.LocalEndpoint.Port
  $accept = $lst.AcceptTcpClientAsync()
  $r = Guest "echo ping | timeout 5 nc 192.168.5.2 $port >/dev/null; echo code=`$?"
  Line ($accept.Wait(5000)) "guest: 192.168.5.2:$port reaches the host's 127.0.0.1:$port" $r.Out
  $lst.Stop()
  $gw = Guest 'ip route show default | cut -d" " -f3'
  $gwIp = $gw.Out.Trim()
  $adapter = Guest "for p in 135 139 445 3389 5985; do timeout 4 nc -z -w3 $gwIp `$p && echo open=`$p; done; true"
  Line (-not ($adapter.Out -match 'open=')) "guest: the host's HCN adapter ($gwIp) answers on none of 135, 139, 445, 3389, 5985" $adapter.Out
  $lanHost, $lanPort = $LanTarget -split ':'
  if (Tcp $lanHost ([int]$lanPort)) {
    $lan = Guest "timeout 5 nc -z -w4 $lanHost $lanPort && echo open || echo closed"
    Line ($lan.Out.Trim() -eq 'closed') "guest: the LAN ($LanTarget, open from Windows) is refused" $lan.Out
  } else { Line $false "LAN target $LanTarget is not open from Windows: pass one that is (-LanTarget)" }
  $net = Guest 'timeout 8 nc -z -w6 1.1.1.1 443 && echo internet=ok; nslookup example.com >/dev/null 2>&1 && echo dns=ok; true'
  Line ($net.Out -match 'internet=ok' -and $net.Out -match 'dns=ok') 'guest: the internet and DNS answer (control)' $net.Out

  # Forwards: the Podman socket and 5300-5319 only.
  $null = Guest 'nohup sh -c "while true; do echo inside | nc -l -p 5300; done" >/dev/null 2>&1 & nohup sh -c "while true; do echo outside | nc -l -p 5400; done" >/dev/null 2>&1 & sleep 1; true'
  $in = $false; for ($i = 0; $i -lt 15 -and -not $in; $i++) { Start-Sleep 1; $in = Tcp '127.0.0.1' 5300 }
  Line $in 'Windows: 127.0.0.1:5300 reaches a guest listener (the forwarded range)'
  Line (-not (Tcp '127.0.0.1' 5400)) 'Windows: guest port 5400 (outside 5300-5319) is not forwarded'
  Line (Test-Path "$env:LIMA_HOME\$name\sock\podman.sock") 'Windows: the Podman socket is forwarded (sock\podman.sock)'

  # SSH: only Lima's own key is authorized in the guest, none of this user's.
  $keys = Guest 'cat ~/.ssh/authorized_keys'
  $lima = (Get-Content -Raw "$env:LIMA_HOME\_config\user.pub").Trim()
  $mine = @(Get-ChildItem "$env:USERPROFILE\.ssh\*.pub" -EA SilentlyContinue | ForEach-Object { (Get-Content -Raw $_).Trim() })
  $authorized = @($keys.Out.Trim() -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  Line ($authorized.Count -eq 1 -and $authorized[0] -eq $lima -and -not ($mine | Where-Object { $authorized -contains $_ })) 'guest: only Lima''s key is authorized for SSH (no key from ~\.ssh)' "$($authorized.Count) key(s)"
} catch {
  Line $false 'unexpected error' $_.Exception.Message
} finally {
  # As machine.ts on Windows: the driver stops the machine (limactl's own stop cannot reach the host agent from another
  # console), then limactl deletes it; the check fails if the machine outlives it.
  $stop = Start-Process $env:LIMA_DRIVERS_PATH -ArgumentList '--stop-machine', "$env:LIMA_HOME\$name" -WindowStyle Hidden -PassThru -RedirectStandardError "$tmp\stop.err"
  $null = $stop.Handle; $stop.WaitForExit()
  $del = Lima @('delete', '--force', $name)
  for ($i = 0; $i -lt 30; $i++) {
    $left = @(hcsdiag list | Select-String "-$name\s*$") + @(Get-Item "$env:LIMA_HOME\$name" -EA SilentlyContinue)
    if (-not $left) { break }
    Start-Sleep 1
  }
  Line ($stop.ExitCode -eq 0 -and $del.Code -eq 0 -and -not $left) 'machine: stopped by the driver, then deleted (no compute system, no instance folder left)' "stop exit $($stop.ExitCode) $(Get-Content -Raw "$tmp\stop.err" -EA SilentlyContinue) | delete exit $($del.Code) $(($del.Err -split "`n" | Select-Object -Last 2) -join ' ') | left: $($left -join ', ')"
  # The junction first, by itself (rmdir removes the link, not its target): Windows PowerShell's recursive removal
  # may follow it.
  if (Test-Path "$data\jonction") { cmd /c rmdir "$data\jonction" | Out-Null }
  Remove-Item -Recurse -Force $tmp -EA SilentlyContinue
}
Write-Output $(if ($failed) { "`n$failed FAIL" } else { "`nall PASS" })
exit [int]($failed -gt 0)
