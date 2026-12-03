# Sourced (zsh): the few commands that differ between macOS and the Linux runner that cross-compiles the app.
# RESSAC_UNAME overrides `uname` so a test can take the Linux branches on a Mac.
_portable_os() { print -r -- ${RESSAC_UNAME:-$(uname)}; }

# sha256_of <file>: prints the hex digest.
sha256_of() {
  if [[ $(_portable_os) == Darwin ]]; then shasum -a 256 "$1" | cut -d' ' -f1; else sha256sum "$1" | cut -d' ' -f1; fi
}
# sha256_check <sha256> <file>: exit 0 when the file has that digest, silent.
sha256_check() { [[ -n $1 && $(sha256_of "$2" 2>/dev/null) == $1 ]]; }

# sed_inplace <expr> <file>: no backup file on either sed.
sed_inplace() {
  if [[ $(_portable_os) == Darwin ]]; then sed -i '' -e "$1" "$2"; else sed -i -e "$1" "$2"; fi
}

# copy_tree <src> <dst>: keeps symlinks, modes and (on the Mac) resource forks.
copy_tree() {
  if [[ $(_portable_os) == Darwin ]]; then ditto "$1" "$2"; else mkdir -p "$2" && cp -a "$1"/. "$2"/; fi
}

# file_size <file>: bytes.
file_size() {
  if [[ $(_portable_os) == Darwin ]]; then stat -f %z "$1"; else stat -c %s "$1"; fi
}

# otool_cmd: prints the otool to run on Mach-O files (the Mac's, or the bootstrap's llvm-otool on the Linux runner).
otool_cmd() {
  local c
  if [[ $(_portable_os) == Darwin ]]; then print -r -- otool; return; fi
  for c in otool llvm-otool; do
    if (( $+commands[$c] )); then print -r -- $c; return; fi
  done
  # The engine bootstrap's clang ships llvm-otool off PATH (cctools-port has no otool).
  c=(${HOME}/.mozbuild/clang/bin/llvm-otool(N) ${HOME}/mac-cross/cctools/bin/*otool(N))
  if [[ -n $c ]]; then print -r -- $c[1]; return; fi
  print -u2 -- "no otool, llvm-otool, ~/.mozbuild/clang/bin/llvm-otool or ~/mac-cross/cctools/bin/*otool found"
  return 1
}

# leak_check <app> <path>...: prints the files under <app> that contain any of the paths; exit 1 if there are some,
# 2 if <app> is missing or grep itself fails (never "clean" on an error).
leak_check() {
  local app=$1 p hits rc=0
  shift
  [[ -d $app ]] || { print -u2 -- "leak_check: $app is not a directory"; return 2 }
  local -a args
  for p in "$@"; do args+=(-e "$p"); done
  hits=$(grep -rlF --binary-files=text $args "$app") || rc=$?
  # grep: 0 = matches, 1 = none, more = error
  if (( rc > 1 )); then print -u2 -- "leak_check: grep failed ($rc)"; return 2; fi
  [[ -z $hits ]] && return 0
  print -r -- $hits
  return 1
}
