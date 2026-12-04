# Sourced (zsh) by scripts/sign.sh: the DMG with its styled Finder window (background, icon positions).
# Finder writes the layout into the volume's .DS_Store, so it is laid out on a read-write image, then compressed.
# Needs the terminal to be allowed to control Finder (System Settings › Privacy & Security › Automation), asked once.

# make_dmg <folder> <volume name> <background tiff> <out.dmg> <scratch dir>: <folder> holds Ressac.app and the
# Applications link. Returns non-zero (after printing why) if any step fails; never leaves an unstyled DMG at <out.dmg>.
make_dmg() {
  local src=$1 volname=$2 bg=$3 out=$4 tmp=$5
  local mnt="/Volumes/$volname" rw=$tmp/rw.dmg attach i
  # A DMG from an earlier run of this version must not survive a failure here next to this run's MAR (publish pairs them).
  rm -f $out
  mkdir -p $src/.background
  cp $bg $src/.background/background.tiff || return 1
  # Volumes of the same name (an earlier run or check, mounted as « $volname », « $volname 1 »…): Finder resolves
  # both `disk "<name>"` and a mount-point path to one of them, so it could lay out the wrong one. Detach, never force.
  for i in /Volumes/$volname(|\ <->)(N); do
    hdiutil detach $i >/dev/null || { print -u2 -- "dmg: « $i » is mounted and busy, eject it and package again"; return 1 }
  done
  rm -f $rw
  hdiutil create -volname $volname -srcfolder $src -fs HFS+ -format UDRW -ov $rw >/dev/null || return 1
  attach=$(hdiutil attach $rw -readwrite -noverify -noautoopen) || return 1
  # Ours must be the only one of that name: if another appeared meanwhile, ours is « $volname 1 ».
  [[ $attach == *"	$mnt" ]] || { print -u2 -- "dmg: the image did not mount at $mnt:\n$attach"; hdiutil detach $(print -r -- $attach | awk 'NR==1{print $1}') -force; return 1 }
  rm -f $mnt/.DS_Store
  # hdiutil returns once the volume mounts; Finder can list it a moment later (« Can't get disk », -1728).
  for i in {1..20}; do
    [[ $(osascript -e 'on run a' -e 'tell application "Finder" to exists disk (item 1 of a)' -e 'end run' $volname 2>/dev/null) == true ]] && break
    sleep 0.5
  done
  # Positions are icon centres in the window's content (700×432, the background's size); bounds include the title bar.
  local err
  if ! err=$(osascript - $volname 2>&1 >/dev/null <<'APPLESCRIPT'
on run argv
  set volName to item 1 of argv
  tell application "Finder"
    tell disk volName
      open
      set w to container window
      set current view of w to icon view
      set toolbar visible of w to false
      set statusbar visible of w to false
      set pathbar visible of w to false
      set bounds of w to {200, 120, 900, 580}
      set opts to icon view options of w
      set arrangement of opts to not arranged
      set icon size of opts to 128
      set text size of opts to 13
      set shows item info of opts to false
      set background picture of opts to file ".background:background.tiff"
      set position of item "Ressac.app" of w to {180, 202}
      set position of item "Applications" of w to {520, 202}
      update without registering applications
      delay 1
      close
    end tell
  end tell
end run
APPLESCRIPT
  ); then
    hdiutil detach $mnt -force >/dev/null
    # -1743: the terminal may not send Apple events to Finder (denied, or the prompt was never answered).
    if [[ $err == *-174[34]* ]]; then
      print -u2 -- "dmg: Finder refused the layout: allow your terminal to control Finder in System Settings › Privacy & Security › Automation, then package again"
    else
      print -u2 -- "dmg: Finder could not lay out the window: $err"
    fi
    return 1
  fi
  # Finder writes .DS_Store after the window closes, possibly in several writes: wait until its size holds for 1 s.
  local size= prev=
  for i in {1..20}; do
    size=$(stat -f %z $mnt/.DS_Store 2>/dev/null)
    [[ -n $size && $size != 0 && $size == $prev ]] && break
    prev=$size; sleep 1
  done
  [[ -s $mnt/.DS_Store ]] || { hdiutil detach $mnt -force >/dev/null; print -u2 -- "dmg: Finder wrote no .DS_Store"; return 1 }
  # Created by the read-write mount; Finder hides dot files, but not when it is set to show them.
  rm -rf $mnt/.fseventsd $mnt/.Trashes
  chflags hidden $mnt/.background || { hdiutil detach $mnt -force >/dev/null; return 1 }
  sync
  for i in {1..10}; do hdiutil detach $mnt >/dev/null 2>&1 && break; sleep 1; done
  [[ ! -e $mnt ]] || { hdiutil detach $mnt -force >/dev/null; print -u2 -- "dmg: $mnt would not detach"; return 1 }
  # The image can stay busy a moment after the detach ("Resource temporarily unavailable" on CI Macs): retry.
  local tries
  for tries in 1 2 3; do
    rm -f $out
    hdiutil convert $rw -format UDZO -imagekey zlib-level=9 -o $out >/dev/null && break
    (( tries < 3 )) || return 1
    sleep 10
  done
  rm -f $rw
}
