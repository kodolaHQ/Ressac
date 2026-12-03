# The dev app is built with the updater: an enterprise policy keeps it from fetching and installing the published release.
# On macOS only dist/Ressac.app gets it (mach package stages from dist/bin, so the packaged app updates itself); on Linux the
# dev app is dist/bin itself, and the packaging writes its own policies.json over this one.
set -e
cd "$(dirname "$0")/.."
. scripts/platform.sh
[[ -d $RESSAC_APP ]] || { print -u2 "dev-policy: $RESSAC_APP is missing, the dev app would update itself"; exit 1; }
mkdir -p $RESSAC_RES/distribution
print '{"policies":{"DisableAppUpdate":true}}' > $RESSAC_RES/distribution/policies.json
