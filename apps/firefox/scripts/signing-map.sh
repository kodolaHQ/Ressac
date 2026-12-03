#!/bin/zsh
# Writes configs/macos/signing/ from the engine, at each engine update, on the Mac: what
# `mach macos-sign -e production-without-restricted -c release` would do, so sign-app.sh signs without the engine tree.
# Review the diff and commit it: whatever lands there gets signed with the Developer ID.
# Usage: scripts/signing-map.sh [staged app] (default: the engine's freshly staged dist/ressac/Ressac.app).
set -euo pipefail
cd "$(dirname "$0")/.."
app_dir=$PWD
engine=$app_dir/engine
out=$app_dir/configs/macos/signing
staged=${1:-$engine/obj-aarch64-apple-darwin/dist/ressac/Ressac.app}
[[ -d $staged ]] || { print -u2 -- "signing-map: no staged app at $staged (run a package first)"; exit 1 }

rm -rf $out/entitlements
mkdir -p $out/entitlements
py=$(mktemp)
trap 'rm -f $py' EXIT
cat > $py <<'EOF'
import importlib.util, json, os, shutil, sys
import yaml

out = sys.argv[1]
# Outside a mach run its command category is unregistered, and the import's @Command would refuse it.
from mach.registrar import Registrar
if "misc" not in Registrar.categories:
    Registrar.register_category("misc", "Misc", "")
# mach's own code for the entitlement paths and the stripping, not a copy of it.
spec = importlib.util.spec_from_file_location("macos_sign", "tools/signing/macos/mach_commands.py")
mc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mc)

with open("taskcluster/config.yml") as f:
    groups = yaml.safe_load(f)["mac-signing"]["hardened-sign-config"]["by-hardened-signing-type"]["production"]

known = {"deep", "runtime", "force", "entitlements", "globs", "only-if-milestone-is-nightly"}
result = []
for g in groups:
    # A key sign-app.sh does not apply would sign differently from mach: stop.
    if set(g) - known:
        sys.exit(f"signing-map: unknown signing group keys {set(g) - known}, update sign-app.sh")
    if not g.get("force"):
        sys.exit("signing-map: a group without force, sign-app.sh always forces: update it")
    if mc.should_skip_on_channel(g, "release"):
        continue
    name = None
    ent = g.get("entitlements")
    if ent is not None:
        # The release lookup of sign_with_codesign (mach_commands.py), inline there so not importable.
        if isinstance(ent, dict):
            ent = ent["by-build-platform"]["default"]["by-project"]["default"]
        stripped = mc.strip_restricted_entitlements(mc.entitlement_repo_path("production", ent))
        name = os.path.splitext(os.path.basename(ent))[0] + ".plist"
        if name in (r["entitlements"] for r in result):
            sys.exit(f"signing-map: two groups would write entitlements/{name}")
        shutil.copyfile(stripped, os.path.join(out, "entitlements", name))
        os.remove(stripped)
    result.append({"deep": bool(g.get("deep")), "runtime": bool(g.get("runtime")), "entitlements": name, "globs": g["globs"]})

with open(os.path.join(out, "map.json"), "w") as f:
    json.dump({"groups": result}, f, indent=2)
    f.write("\n")
EOF
(cd $engine && ./mach python $py $out)

source $app_dir/scripts/sign-app.sh
macho_list $staged > $out/machos.txt
print -r -- "signing-map: wrote $out ($(wc -l < $out/machos.txt | tr -d ' ') Mach-Os); review and commit it"
