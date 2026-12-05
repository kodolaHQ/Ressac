# Ressac's Hyper-V setup for the workshop machine (lima-driver-ressac-hcs), run elevated (host/windows-hyperv.ts asks
# UAC; the uninstaller runs it as itself). Every account Ressac adds to Hyper-V Administrators (S-1-5-32-578) is recorded
# in HKLM\SOFTWARE\Ressac HyperVAdded, and only those are ever removed: an account that was a member before stays one.
#   -Enable -Sid <sid>   Hyper-V and the Virtual Machine Platform on (no restart), <sid> in the group.
#   -Disable -Sid <sid>  <sid> out of the group if Ressac put it there. The features stay (other software may use them).
#   -RemoveAll           The uninstaller: every recorded account out of the group, Ressac's running VMs stopped.
param([switch]$Enable, [switch]$Disable, [switch]$RemoveAll, [string]$Sid)
$ErrorActionPreference = 'Stop'

$key = 'HKLM:\SOFTWARE\Ressac'
$groupSid = 'S-1-5-32-578'

function Get-Recorded { @((Get-ItemProperty $key -Name HyperVAdded -ErrorAction SilentlyContinue).HyperVAdded | Where-Object { $_ }) }
function Set-Recorded([string[]]$sids) {
  if (-not (Test-Path $key)) { New-Item $key -Force | Out-Null }
  if ($sids.Count) { Set-ItemProperty $key -Name HyperVAdded -Value $sids -Type MultiString }
  else { Remove-ItemProperty $key -Name HyperVAdded -ErrorAction SilentlyContinue }
}
# ADSI, not Get-LocalGroupMember: that one fails on a group holding an orphaned SID. The group's name is localized.
function Get-Group {
  $name = (New-Object Security.Principal.SecurityIdentifier $groupSid).Translate([Security.Principal.NTAccount]).Value.Split('\')[-1]
  [ADSI]"WinNT://./$name,group"
}
function Get-Members {
  @((Get-Group).Invoke('Members') | ForEach-Object {
    (New-Object Security.Principal.SecurityIdentifier ([byte[]]$_.GetType().InvokeMember('objectSid', 'GetProperty', $null, $_, $null)), 0).Value
  })
}
function Remove-Member([string]$sid) {
  if ((Get-Members) -contains $sid) { (Get-Group).Remove("WinNT://$sid") }
  Set-Recorded @(Get-Recorded | Where-Object { $_ -ne $sid })
}

if (-not ($Enable -or $Disable -or $RemoveAll)) { throw 'one of -Enable, -Disable, -RemoveAll' }
if (($Enable -or $Disable) -and $Sid -notmatch '^S-1-(5-21|12-1)-\d+-\d+-\d+-\d+$') { throw "not an account's SID: $Sid" }

if ($Enable) {
  Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V-All, VirtualMachinePlatform -All -NoRestart | Out-Null
  if ((Get-Members) -notcontains $Sid) {
    (Get-Group).Add("WinNT://$Sid")
    Set-Recorded @(@(Get-Recorded) + $Sid | Select-Object -Unique)
  }
} elseif ($Disable) {
  if ((Get-Recorded) -contains $Sid) { Remove-Member $Sid }
} else {
  # A VM still running holds the driver's files: Ressac's compute systems (Owner "Ressac") are stopped first.
  # hcsdiag list: the system's id alone on a line, then « VM, Running, <runtime id>, <owner> ».
  hcsdiag list 2>$null | Select-String '^(\S+)\s*$' -Context 0, 1 |
    Where-Object { $_.Context.PostContext -match ',\s*Ressac\s*$' } |
    ForEach-Object { hcsdiag kill $_.Matches[0].Groups[1].Value 2>$null | Out-Null }
  foreach ($s in Get-Recorded) { Remove-Member $s }
}
