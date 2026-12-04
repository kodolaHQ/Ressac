# Sourced (zsh) by scripts/package.sh and scripts/ui.sh: the llama.cpp llama-server that runs the search model (EmbeddingGemma).
# The version is also read by scripts/paths.ts (the dev build's path).
llama_version=b12430
# The release asset and its SHA-256 (github.com/ggml-org/llama.cpp) for each system: macOS arm64, Linux x86_64 and
# aarch64 (the CPU builds: the search model is small). shortcut: Windows' asset (bin-win-cpu-x64.zip) when it is ported.
typeset -A llama_assets llama_sha256s
llama_assets=(Darwin-arm64 macos-arm64 Linux-x86_64 ubuntu-x64 Linux-aarch64 ubuntu-arm64)
llama_sha256s=(
  macos-arm64 7c806ac0f2257ca93590b01497f76082692d6fd5049d5f5e10cc0ad038fe765c
  ubuntu-x64 9ea3b26a5d3374db98b9c5501df7dc84ba97e84efac5e16e1348e2e59adaa592
  ubuntu-arm64 1c6a9885ee2031410bc90a064081169325cc64f219ff2bd6c4de20cebba0bae4
)

# llama_deps <dir> <file>: the libraries <file> links that sit in <dir>, by the name it links them by. macOS: its
# @rpath entries (the rpath is @loader_path); Linux: its NEEDED entries (the runpath is $ORIGIN).
llama_deps() {
  local dir=$1 f=$2
  if [[ $(uname -s) == Darwin ]]; then
    otool -L $dir/$f | sed -n 's|^[[:space:]]*@rpath/\([^[:space:]]*\).*|\1|p'
  else
    local d
    for d in ${(f)"$(readelf -d $dir/$f | sed -n 's/.*(NEEDED).*\[\(.*\)\]/\1/p')"}; do [[ -e $dir/$d ]] && print -r -- $d; done
  fi
}

# fetch_llama <cache> [arch]: makes <cache>/llama-<version>/ (llama-<version>-<arch> for another architecture than this
# machine's, `uname -m` names) hold llama-server, the llama.cpp libraries it links (followed, copied under the names it
# links them by), on Linux the CPU backends ggml loads at run time (libggml-cpu-*.so, one per processor family), and
# LICENSE. Downloads and checks the archive once; a no-op when already there for this asset.
fetch_llama() {
  # Called as `fetch_llama … || fail`, where zsh turns set -e off: a failed step still ends the function.
  setopt localoptions errreturn
  local cache=$1 arch=${2:-$(uname -m)}
  local machine=$(uname -m)
  [[ $machine == arm64 ]] && machine=aarch64
  [[ $arch == arm64 ]] && arch=aarch64
  local key=$(uname -s)-$arch
  [[ $key == Darwin-aarch64 ]] && key=Darwin-arm64
  local asset=$llama_assets[$key]
  [[ -n $asset ]] || { print -u2 -- "no llama-server for $key"; return 1 }
  local out=$cache/llama-$llama_version
  [[ $arch == $machine ]] || out=$out-$arch
  # The asset name says which system the folder is for (a checkout copied from a Mac holds the macOS one).
  if [[ -x $out/llama-server && $(cat $out/asset 2>/dev/null) == $asset ]]; then return 0; fi
  local tgz=llama-$llama_version-bin-$asset.tar.gz
  mkdir -p $cache
  if [[ ! -f $cache/$tgz ]]; then
    curl -fL --retry 3 -o $cache/$tgz.part https://github.com/ggml-org/llama.cpp/releases/download/$llama_version/$tgz || { print -u2 -- "could not download $tgz"; return 1 }
    mv $cache/$tgz.part $cache/$tgz
  fi
  # sha256sum (coreutils) on Linux, where Perl's shasum may be missing; shasum on macOS.
  local check=(sha256sum -c -)
  (( $+commands[sha256sum] )) || check=(shasum -a 256 -c -)
  (( $+commands[$check[1]] )) || { print -u2 -- "neither sha256sum nor shasum is installed"; return 1 }
  print -r -- "$llama_sha256s[$asset]  $cache/$tgz" | $check >/dev/null || { print -u2 -- "$tgz does not match its SHA-256, delete it from $cache and retry"; return 1 }
  local x
  x=$(mktemp -d)
  tar -xzf $cache/$tgz -C $x || { print -u2 -- "could not extract $tgz"; return 1 }
  local src=$x/llama-$llama_version
  local -a todo seen
  local f d
  todo=(llama-server)
  [[ $(uname -s) == Linux ]] && todo+=(${src}/libggml-cpu-*.so(N:t))
  while (( $#todo )); do
    f=$todo[1]
    shift todo
    if (( $seen[(Ie)$f] )); then continue; fi
    seen+=($f)
    for d in ${(f)"$(llama_deps $src $f)"}; do
      if [[ -n $d && $d != $f ]]; then todo+=($d); fi
    done
  done
  rm -rf $out.part
  mkdir -p $out.part
  for f in $seen; do cp -L $src/$f $out.part/$f; done
  cp $src/LICENSE $out.part/LICENSE
  print -r -- $asset > $out.part/asset
  rm -rf $x
  rm -rf $out
  mv $out.part $out
}
