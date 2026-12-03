# Sourced (zsh): sign_app <app> <identity> signs Ressac.app from the committed signing map, without the engine tree.
# The map (configs/macos/signing, written by signing-map.sh at each engine update) is what `mach macos-sign
# -e production-without-restricted -c release` would do. RESSAC_SIGNING_DIR overrides its folder (tests).
_sign_app_scripts=${${(%):-%x}:A:h}

# The bundled host's Mach-Os, app-relative: signed here, outside the map (mach does not know them).
_sign_app_host=Contents/Resources/ressac-host
_sign_app_host_bins=(
  $_sign_app_host/node_modules/node-pty/prebuilds/darwin-arm64/pty.node
  $_sign_app_host/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper
  $_sign_app_host/node
  $_sign_app_host/llama/llama-server
  $_sign_app_host/vm/bin/limactl
  $_sign_app_host/vm/libexec/lima/lima-driver-ressac-vz
  $_sign_app_host/vm/podman
)

# macho_list <app>: every Mach-O file under <app>, app-relative, sorted.
macho_list() {
  setopt localoptions pipefail
  local app=${1:A} line listing
  local -a out
  # file -0 ends the name with a NUL, so a ": " in a name cannot split it wrong; a universal binary's
  # per-architecture lines carry no NUL and are skipped.
  listing=$(find $app -type f -print0 | xargs -0 file -0 --) || { print -u2 -- "macho_list: find or file failed"; return 1 }
  for line in ${(f)listing}; do
    # Fail closed: file exits 0 on a file it cannot read, which would hide a Mach-O from the check.
    [[ $line == *$'\0'": "(cannot open|ERROR)* ]] && { print -u2 -r -- "macho_list: ${line//$'\0'/}"; return 1 }
    [[ $line == *$'\0'*Mach-O* ]] && out+=(${${line%%$'\0'*}#$app/})
  done
  print -rl -- $out | LC_ALL=C sort
}

sign_app() {
  local app=${1:A} identity=$2 signing=${RESSAC_SIGNING_DIR:-$_sign_app_scripts/../configs/macos/signing}
  local map=$signing/map.json p i j n glob ents
  local -a found listed extra missing rt cmd paths
  [[ -d $app && -n $identity ]] || { print -u2 -- "usage: sign_app <app> <identity>"; return 2 }

  # Refuse before signing anything: a Mach-O nobody reviewed must not get the Developer ID.
  local found_list
  found_list=$(macho_list $app) || return 1
  found=(${(f)found_list})
  listed=(${(f)"$(<$signing/machos.txt)"})
  local -a host_found=(${(M)found:#$_sign_app_host/*}) host_allowed=($_sign_app_host_bins)
  # shortcut: any dylib next to llama-server is allowed (no entitlement); list them if llama's set gets stable.
  host_allowed+=(${(M)host_found:#$_sign_app_host/llama/*.dylib})
  extra=(${found:|listed})
  extra=(${extra:|host_allowed})
  missing=(${listed:|found})
  (( ${#host_found} )) && missing+=(${host_allowed:|host_found})
  if (( ${#extra} )); then
    print -u2 -l -- "sign_app: Mach-O not in the signing map:" $extra
    return 1
  fi
  if (( ${#missing} )); then
    print -u2 -l -- "sign_app: Mach-O in the signing map but not in the app (stale map: rerun scripts/signing-map.sh):" $missing
    return 1
  fi

  # Ad hoc keeps package.sh's old behaviour: no hardened runtime (ad hoc code has no team ID for library validation).
  [[ $identity == - ]] || rt=(--options runtime)
  # As mach: no extended attributes left for codesign to trip on.
  xattr -cr $app

  # The host first, so the app's seal below covers it in one pass (package.sh signed it after mach, then resealed).
  if (( ${#host_found} )); then
    local h=$app/$_sign_app_host pty=$app/$_sign_app_host/node_modules/node-pty/prebuilds/darwin-arm64
    codesign --force --timestamp --pagesize 16384 $rt --sign $identity $pty/pty.node $pty/spawn-helper || return 1
    codesign --force --timestamp --pagesize 16384 $rt --entitlements $_sign_app_scripts/node-entitlements.plist --sign $identity $h/node || return 1
    # The dylibs before the binary that loads them; no entitlement: llama-server only maps the model and serves on 127.0.0.1.
    codesign --force --timestamp --pagesize 16384 $rt --sign $identity $h/llama/*.dylib(N) || return 1
    codesign --force --timestamp --pagesize 16384 $rt --sign $identity $h/llama/llama-server || return 1
    codesign --force --timestamp --pagesize 16384 $rt --entitlements $_sign_app_scripts/limactl-entitlements.plist --sign $identity $h/vm/bin/limactl || return 1
    codesign --force --timestamp --pagesize 16384 $rt --entitlements $_sign_app_scripts/limactl-entitlements.plist --sign $identity $h/vm/libexec/lima/lima-driver-ressac-vz || return 1
    codesign --force --timestamp --pagesize 16384 $rt --sign $identity $h/vm/podman || return 1
  fi

  # 16 KB code pages (Apple silicon), like a Mac signs by default: an Intel CI Mac would use 4 KB.
  # The map's groups, in mach's order (helpers, then libraries, then the app itself, glob "/").
  n=$(plutil -extract groups raw -o - $map) || return 1
  for (( i = 0; i < n; i++ )); do
    cmd=(codesign --force --timestamp --pagesize 16384)
    [[ $(plutil -extract groups.$i.deep raw -o - $map) == true ]] && cmd+=(--deep)
    [[ $(plutil -extract groups.$i.runtime raw -o - $map) == true ]] && cmd+=($rt)
    if [[ $(plutil -type groups.$i.entitlements $map) == string ]]; then
      ents=$signing/entitlements/$(plutil -extract groups.$i.entitlements raw -o - $map)
      [[ -f $ents ]] || { print -u2 -- "sign_app: missing entitlements file $ents"; return 1 }
      cmd+=(--entitlements $ents)
    fi
    paths=()
    for (( j = 0; j < $(plutil -extract groups.$i.globs raw -o - $map); j++ )); do
      glob=$(plutil -extract groups.$i.globs.$j raw -o - $map)
      if [[ $glob == / ]]; then paths+=($app); else paths+=($app${~glob}(N)); fi
    done
    # As mach: a glob that matches nothing is skipped, a group that matches nothing fails.
    (( ${#paths} )) || { print -u2 -- "sign_app: group $i matches nothing in $app"; return 1 }
    $cmd --sign $identity $paths || return 1
  done

  # Ad hoc: package.sh's old ad hoc pass; it keeps the entitlements just given (limactl needs virtualization).
  if [[ $identity == - ]]; then
    codesign --force --deep --preserve-metadata=entitlements --sign - $app || return 1
  fi
}
