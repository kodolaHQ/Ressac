#!/bin/zsh
# Real-VM check of lima-driver-ressac-vz's save on stop and restore on start (not run by CI).
# Usage: [PAUSE_CHECK_MEMORY=1.5GiB] zsh scripts/vm/pause-check.sh <image.raw>   (VM size, default 3GiB; the decompressed ressac-vm-*.raw; build the driver first:
# corepack pnpm --filter firefox-ressac run vm-driver). Prints one ok/FAIL line per check, exits 1 on any FAIL.
# Everything lives on a throwaway 4 GB sparse APFS image mounted at /private/tmp/claude-501/rvz (the full-disk check
# needs a small volume), deleted at the end. Never touches ~/.ressac-vm or ~/Ressac. Needs no sudo on the Mac.
set -u
zmodload zsh/datetime
raw=${1:?usage: pause-check.sh <image.raw>}
raw=${raw:A}
here=${0:A:h}
app=${here:h:h}
source "$app/scripts/vm-tools.sh"
cache=$app/dist/cache/vm-tools
limactl=$cache/lima-$lima_version/bin/limactl
podman=$cache/podman-$podman_version/podman
export LIMA_DRIVERS_PATH=$cache/ressac-vz/lima-driver-ressac-vz
[[ -x $limactl && -x $podman && -x $LIMA_DRIVERS_PATH ]] || { print -u2 "limactl, podman or the driver missing under $cache"; exit 1 }

base=/private/tmp/claude-501/rvz
sparse=$base.sparseimage
[[ -e $base || -e $sparse ]] && { print -u2 "$base or $sparse exists: remove it first"; exit 1 }
hdiutil create -quiet -type SPARSE -fs APFS -size 4g -volname rvz $sparse || exit 1
hdiutil attach -quiet -nobrowse -mountpoint $base $sparse || { rm -f $sparse; exit 1 }
export LIMA_HOME=$base/l
inst=$LIMA_HOME/ressac
log=$base/check.log
keep=$base-logs
cleanup() {
  [[ -n ${sampler:-} ]] && kill $sampler 2>/dev/null
  rm -rf $keep; mkdir -p $keep; cp $log $inst/*.log(N) $keep/ 2>/dev/null
  $limactl stop --force ressac >/dev/null 2>&1
  $limactl delete --force ressac >/dev/null 2>&1
  # The machine's processes must be gone before the volume can go.
  for _ in {1..20}; do lsof +D $base >/dev/null 2>&1 || break; sleep 0.5; done
  hdiutil detach -quiet $base || hdiutil detach -quiet -force $base
  rm -f $sparse
}
trap cleanup EXIT INT TERM
mkdir -p $LIMA_HOME $base/root $base/engine

# The yaml as machine.ts renders it on an arm64 Mac (render(): comments dropped first, ressac-vz and its usernet DNS).
sed -e '/^#/d' -e '/^{{DNS}}$/d' \
  -e "s|{{IMAGE}}|$raw|; s|{{RESSAC_ROOT}}|$base/root|; s|{{ENGINE}}|$base/engine|; s|{{CPUS}}|2|; s|{{MEMORY}}|${PAUSE_CHECK_MEMORY:-3GiB}|" \
  -e 's|{{VMTYPE}}|ressac-vz|; s|{{ARCH}}|aarch64|; s|{{MOUNT_TYPE}}|virtiofs|; s|{{DATA_POINT}}||; s|{{ENGINE_POINT}}||' \
  $here/lima.yaml >$base/ressac.yaml
print 'hostResolver: {enabled: false}\ndns: [192.168.5.2]' >>$base/ressac.yaml
left=$(grep -o '{{[A-Z_]*}}' $base/ressac.yaml | head -1)
[[ -n $left ]] && { print -u2 "lima.yaml has a placeholder this script does not fill: $left"; exit 1 }

fails=0
ok() { print -r -- "ok    $*" }
fail() { print -r -- "FAIL  $*"; fails=$((fails + 1)) }
info() { print -r -- "info  $*" }
elapsed() { printf '%.2f' $((EPOCHREALTIME - $1)) }
g() { $limactl shell --workdir / ressac sh -c "$1" 2>>$log }
lstatus() { $limactl list --format '{{.Status}}' ressac 2>>$log }
statefiles() { print -l $inst/ressac-vz.state*(N:t) }
vzpid() { lsof -t $inst/disk 2>/dev/null | head -1 }
driverlog() { grep -h "$1" $inst/driver.stderr.log 2>/dev/null | tail -1 }
start() {
  local what=(ressac); [[ -d $inst ]] || what=(--name ressac $base/ressac.yaml)
  t0=$EPOCHREALTIME; $limactl start --tty=false $what >>$log 2>&1; startrc=$?; startwall=$(elapsed $t0)
}
stop() { t0=$EPOCHREALTIME; $limactl stop ressac >>$log 2>&1; stoprc=$?; stopwall=$(elapsed $t0) }
save() { touch $inst/ressac-vz.save; stop }
# A loop that only a restored guest still runs: after a cold boot its PID is gone.
TICK='while :; do date +%s >/tmp/tick; sleep 1; done'
tick() { g "setsid sh -c '$TICK' </dev/null >/dev/null 2>&1 & echo \$!" }
ticking() { g "grep -q tmp/tick /proc/$tickpid/cmdline" }
# Memory of the VZ process, in MB: phys_footprint (what top, Activity Monitor and jetsam read; after a restore VZ also
# counts each guest page once more on its first write, without taking RAM) and vmmap's dirty total (the RAM taken).
# footprint's headline is the dirty sum, not phys_footprint, after a restore.
mb() { awk -v v="$1" 'BEGIN { n = v + 0; u = toupper(substr(v, match(v, /[KMGkmg]/), 1)); print int(u == "G" ? n * 1024 : u == "K" ? n / 1024 : n) }' }
memnums() {
  local p=$(vzpid)
  [[ -z $p ]] && return 1
  local f=$(footprint $p 2>/dev/null | awk '$1 == "phys_footprint:" { print $2 $3; exit }')
  local d=$(vmmap --summary $p 2>/dev/null | awk '$1 == "TOTAL" && $2 != "minus" { print $4; exit }')
  [[ -n $f && -n $d ]] && print "$(mb $f) $(mb $d)"
}
mem() { local n=($(memnums)); (( $#n == 2 )) && print "phys_footprint $n[1] MB, dirty $n[2] MB" || print "no vz process" }

# 1. Cold start, a tick loop and a 300 MB node buffer in a container.
start
if [[ $startrc == 0 && $(lstatus) == Running ]]; then
  ok "1 cold start: Running in ${startwall} s"
else
  fail "1 cold start: rc $startrc, status $(lstatus) (log $log)"; exit 1
fi
tickpid=$(tick)
g "sudo podman run -d --rm --name pc-node --entrypoint node ressac-workshop:1 -e 'const b=Buffer.alloc(300<<20,1);setInterval(()=>b[0]++,1000)' >/dev/null"
sleep 3
node=$(g "sudo podman ps -q --filter name=pc-node")
[[ -n $tickpid && -n $node ]] && ok "1 tick loop pid $tickpid, node container $node" || fail "1 tick loop '$tickpid' / node container '$node'"
print "      before the save: $(mem)"

# 2. Stop with the save request.
save
holders=$(lsof -t $inst/disk 2>/dev/null)
files=$(statefiles | tr '\n' ' ')
if [[ $stoprc == 0 && $(lstatus) == Stopped && ${stopwall%.*} -lt 5 && -f $inst/ressac-vz.state && -f $inst/ressac-vz.state.json \
  && ! -e $inst/ressac-vz.save && -z $holders ]]; then
  ok "2 save on stop: Stopped in ${stopwall} s, $(ls -lh $inst/ressac-vz.state | awk '{print $5}') state, $(driverlog 'saved the machine state' | sed 's/.*msg="//; s/"$//')"
else
  fail "2 save on stop: rc $stoprc, status $(lstatus), ${stopwall} s, files [$files], save request $([[ -e $inst/ressac-vz.save ]] && print left || print gone), disk held by [$holders]"
fi

# 3. Restore after 20 s.
sleep 20
start
: >$base/mem.txt
deflates=$(grep -c 'deflating the balloon' $inst/driver.stderr.log)
(sleep 2; print "+2 s: $(mem)" >>$base/mem.txt; sleep 13; print "+15 s: $(mem)" >>$base/mem.txt; sleep 45; print "+60 s: $(mem)" >>$base/mem.txt) &
sampler=$!
if [[ $startrc == 0 && $(lstatus) == Running ]]; then ok "3 restore: Running in ${startwall} s ($(driverlog 'restored the machine state' | sed 's/.*msg="//; s/"$//'))"
else fail "3 restore: rc $startrc, status $(lstatus)"; fi
ticking && ok "3 tick loop pid $tickpid survived" || fail "3 tick loop pid $tickpid gone (cold boot?)"
a=$(g "cat /tmp/tick"); sleep 2; b=$(g "cat /tmp/tick")
[[ -n $a && $b -gt $a ]] && ok "3 /tmp/tick advances ($a → $b)" || fail "3 /tmp/tick does not advance ($a → $b)"
[[ -n $(g "sudo podman ps -q --filter name=pc-node") ]] && ok "3 node container still running" || fail "3 node container gone"
g "echo restored-$a >$base/root/probe"
[[ $(cat $base/root/probe 2>/dev/null) == restored-$a ]] && ok "3 virtiofs: a guest write is read on the Mac" || fail "3 virtiofs: guest write not seen on the Mac"
info=""
for _ in {1..30}; do info=$($podman --url unix://$inst/sock/podman.sock info --format '{{.Version.Version}}' 2>/dev/null) && break; sleep 1; done
[[ -n $info ]] && ok "3 podman info over the forwarded socket: $info" || fail "3 podman info does not answer"
[[ -z $(statefiles) ]] && ok "3 state files gone after the restore" || fail "3 state files left: $(statefiles | tr '\n' ' ')"

# 4. Guest clock, before and after hwclock.
d1=$(( $(g "date +%s") - $(date +%s) ))
hw=$($limactl shell --workdir / ressac sh -c 'sudo hwclock -s -u; echo rc=$?' 2>&1)
d2=$(( $(g "date +%s") - $(date +%s) ))
(( d2 >= -1 && d2 <= 1 )) && ok "4 clock: guest − Mac ${d1} s before hwclock -s -u, ${d2} s after" || fail "4 clock: ${d1} s before, ${d2} s after hwclock [$hw] rtc [$(g 'sudo hwclock -r -u')]"

# 5. Memory of the VZ process after the restore, the balloon held at max(memory/2, 768 MiB) (times from the start's end).
wait $sampler; sampler=
info "5 memory (${PAUSE_CHECK_MEMORY:-3GiB}), balloon held: $(tr '\n' ';' <$base/mem.txt | sed 's/;$//; s/;/; /g')"
held=$([[ $(grep -c 'deflating the balloon' $inst/driver.stderr.log) == $deflates ]] && print yes || print no)
avail=$(g "awk '/^MemAvailable:/ { print int(\$2 / 1024) }' /proc/meminfo")
# The guest is not short here: a deflate already would mean the balloon was not held.
[[ $held == yes ]] && ok "5 balloon still held at +60 s, guest MemAvailable ${avail} MiB" \
  || fail "5 balloon deflated within 60 s with nothing allocated (guest MemAvailable ${avail} MiB)"

# 5b. The guest runs short (MemAvailable − 150 MiB in a tmpfs): the driver deflates within ~10 s, the write completes.
if [[ $held == yes ]] && (( avail > 200 )); then
  n=$(( avail - 150 ))
  t0=$EPOCHREALTIME
  wrote=$(g "sudo mkdir -p /mnt/pc && sudo mount -t tmpfs -o size=4g tmpfs /mnt/pc && sudo dd if=/dev/zero of=/mnt/pc/f bs=1M count=$n 2>/dev/null && echo done")
  wrotein=$(elapsed $t0); t1=$EPOCHREALTIME
  for _ in {1..30}; do [[ $(grep -c 'deflating the balloon' $inst/driver.stderr.log) != $deflates ]] && break; sleep 0.5; done
  deflatedin=$(elapsed $t1)
  t2=$EPOCHREALTIME; alive=$(g "echo alive"); alivein=$(elapsed $t2)
  if [[ $wrote == done && $alive == alive && $(grep -c 'deflating the balloon' $inst/driver.stderr.log) != $deflates ]] && (( ${deflatedin%.*} < 10 )); then
    ok "5b ${n} MiB written in ${wrotein} s, deflated ${deflatedin} s later ($(driverlog 'deflating the balloon' | sed 's/.*msg="//; s/"$//')), guest answers in ${alivein} s"
  else
    fail "5b write '$wrote' in ${wrotein} s, deflate after ${deflatedin} s, guest '$alive' in ${alivein} s"
  fi
  sleep 3
  info "5b after the deflate: $(mem)"
  g "sudo umount /mnt/pc"
else
  info "5b skipped: balloon held $held, MemAvailable ${avail} MiB"
fi

# 6. A corrupt commit marker: cold boot, nothing left.
tickpid=$(tick); save
print '{' >$inst/ressac-vz.state.json
start
[[ $startrc == 0 && $(lstatus) == Running ]] && ! ticking && [[ -z $(statefiles) ]] \
  && ok "6 corrupt marker: cold boot in ${startwall} s, state files gone" || fail "6 corrupt marker: rc $startrc, tick $(ticking && print alive || print gone), files [$(statefiles | tr '\n' ' ')]"

# 6b. A state VZ refuses (header overwritten, same size): the driver falls back to a cold boot.
tickpid=$(tick); save
dd if=/dev/urandom of=$inst/ressac-vz.state bs=64k count=1 conv=notrunc 2>/dev/null
start
[[ $startrc == 0 && $(lstatus) == Running ]] && ! ticking && [[ -z $(statefiles) ]] \
  && ok "6b refused state: cold boot in ${startwall} s ($(driverlog 'restore failed' | sed 's/.*msg="//; s/"$//' | cut -c1-120))" \
  || fail "6b refused state: rc $startrc, tick $(ticking && print alive || print gone), files [$(statefiles | tr '\n' ' ')]"

# 7. The disk moved on after the save: cold boot.
tickpid=$(tick); save
touch -m $inst/disk
start
[[ $startrc == 0 && $(lstatus) == Running ]] && ! ticking && [[ -z $(statefiles) ]] \
  && ok "7 disk touched: cold boot in ${startwall} s" || fail "7 disk touched: rc $startrc, tick $(ticking && print alive || print gone)"

# 8. Save on a full disk: VZ's save fails, the VM resumes, the stock shutdown runs, next start cold.
tickpid=$(tick)
# Fill the volume, then free a 20 MB reserve: what df reports free on APFS is not what can be written.
mkfile 20m $base/reserve
dd if=/dev/zero of=$base/filler bs=1m 2>/dev/null
rm -f $base/reserve
save
left=$(print -l $inst/ressac-vz.state.json(N) $inst/*.part(N))
[[ $stoprc == 0 && $(lstatus) == Stopped && -z $left ]] \
  && ok "8 full disk: Stopped by shutdown in ${stopwall} s, no marker nor .part ($(driverlog 'save failed' | sed 's/.*msg="//; s/"$//' | cut -c1-120))" \
  || fail "8 full disk: rc $stoprc, status $(lstatus), ${stopwall} s, left [$left]"
rm -f $base/filler
start
[[ $startrc == 0 && $(lstatus) == Running ]] && ! ticking && ok "8 next start cold in ${startwall} s" || fail "8 next start: rc $startrc, tick $(ticking && print alive || print gone)"

# 9. A stop without the request: the stock shutdown, no state.
stop
[[ $stoprc == 0 && $(lstatus) == Stopped && -z $(statefiles) ]] && ok "9 plain stop: shutdown in ${stopwall} s, no state" \
  || fail "9 plain stop: rc $stoprc, status $(lstatus), files [$(statefiles | tr '\n' ' ')]"

# 10. The restored guest cannot be marked ready (its ssh-ready file pinned to /dev/null): the driver stops it and
# limactl start fails in seconds, not Lima's 10 minutes; the next start (machine.ts does it) is cold.
start
tickpid=$(tick)
g "sudo mount --bind /dev/null /run/lima-ssh-ready"
save
start
first=$startrc firstwall=$startwall
start
[[ $first != 0 && -n $(driverlog 'could not mark the restored guest ready') ]] && (( ${firstwall%.*} < 60 )) && [[ $startrc == 0 && $(lstatus) == Running ]] && ! ticking && [[ -z $(statefiles) ]] \
  && ok "10 unready restore: start failed in ${firstwall} s ($(driverlog 'could not mark' | sed 's/.*msg="//; s/"$//' | cut -c1-100)), next start cold in ${startwall} s" \
  || fail "10 unready restore: first start rc $first in ${firstwall} s, then rc $startrc, status $(lstatus), tick $(ticking && print alive || print gone)"

# 11. Three save/restore cycles in a row cost the same: a restore's balloon is emptied before the next save, so every
# restore inflates afresh (a state saved inflated used to restore with the whole guest RAM charged, every other time).
g "sudo podman run -d --rm --name pc-node --entrypoint node ressac-workshop:1 -e 'const b=Buffer.alloc(300<<20,1);setInterval(()=>b[0]++,1000)' >/dev/null"
sleep 3
cycles=() restored=0
for c in 1 2 3; do
  tickpid=$(tick); save; s1=$stopwall
  start
  # Only a restore counts: the tick loop started before the save must still run.
  [[ $startrc == 0 ]] && ticking && restored=$((restored + 1))
  sleep 10 # the balloon inflates within a few seconds of the restore
  n=($(memnums))
  info "11 restore $c: stop with save ${s1} s ($(driverlog 'saved the machine state' | sed 's/.*msg="//; s/"$//')), start ${startwall} s, phys_footprint $n[1] MB, dirty $n[2] MB"
  cycles+=("$n[1] $n[2]")
done
same=$(print -l $cycles | awk 'NR == 1 { p = $1; d = $2 } { if ($1 > p * 1.1 || $1 < p * 0.9 || $2 > d * 1.1 || $2 < d * 0.9) bad = 1 } END { print (NR == 3 && !bad) ? "yes" : "no" }')
[[ $same == yes && $restored == 3 ]] && ok "11 three restores in a row within 10 % (phys_footprint, dirty)" || fail "11 restores ${restored}/3, figures: $(print -l $cycles | tr '\n' ';')"

print "$fails failed (logs copied to $keep at exit)"
(( fails == 0 ))
