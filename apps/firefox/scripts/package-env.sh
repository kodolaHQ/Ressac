# Sourced (zsh) by stage.sh, sign.sh, mar.sh and package.sh: the paths, the version and the update key they share.
# The caller has cd'd to apps/firefox.
app_dir=$PWD
repo_root=${app_dir:h:h}
engine=$app_dir/engine
objdist=$engine/obj-aarch64-apple-darwin/dist
work=$app_dir/dist/package
app=$work/Ressac.app
res=$app/Contents/Resources
host=$res/ressac-host

# What no shipped file may name: this machine's home and checkout. On a CI runner, the checkout and the tool cache
# (setup-node, Rust, Go: /opt/hostedtoolcache on GitHub's runners): its home is not personal, about:buildconfig names the
# bootstrapped SDK under ~/.mozbuild, and upstream's prebuilt Podman names its own runner's /home/runner/work/podman.
if [[ -n ${GITHUB_ACTIONS:-} ]]; then
  leak_paths=("$repo_root" "${RUNNER_TOOL_CACHE:-/opt/hostedtoolcache}")
else
  leak_paths=("$HOME" "$repo_root")
fi

step() { print -r -- "==> $*" }
fail() { print -u2 -- "package: $*"; exit 1 }

# The Ressac version lives in package.json (the UI bakes it in); surfer.json's displayVersion only moves with the engine.
version=$(node -p 'require("./package.json").version')
[[ -n $version ]] || fail "no version in package.json"

# RESSAC_UPDATE_KEY names the feed's secret folder, updates.getressac.app/updates/<key>/ (scripts/publish.sh): a beta
# DMG only goes to invited testers, so its feed and downloads are not at a path written in this public code.
# read_update_key: sets update_key, empty with a warning when unset.
read_update_key() {
  update_key=${RESSAC_UPDATE_KEY:-}
  [[ -z $update_key || $update_key =~ '^[a-z0-9]{24,64}$' ]] || fail "RESSAC_UPDATE_KEY must be 24 to 64 lowercase letters or digits"
  [[ -n $update_key ]] || print -ru2 -- "warning: RESSAC_UPDATE_KEY is empty, packaging without updates"
}
