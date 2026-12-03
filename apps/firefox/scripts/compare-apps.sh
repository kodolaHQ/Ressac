#!/bin/zsh
# Compares two Ressac.app bundles (e.g. one built on CI, one built locally) and exits 1 on any difference in:
#   1. the file list (ignoring _CodeSignature dirs and CodeResources);
#   2. per Mach-O file: entitlements and codesign flags;
#   3. LC_BUILD_VERSION sdk/minos of Contents/MacOS/ressac and Contents/MacOS/XUL;
#   4. Contents/Resources/ressac-host/LICENSES/third-party.txt.
# Informational only (never fails): how many common files differ in content, grouped by directory under the app.
# Usage: scripts/compare-apps.sh <a.app> <b.app>
set -uo pipefail
(( $# == 2 )) || { print -u2 "usage: $0 <a.app> <b.app>"; exit 2 }
a=${1:A}; b=${2:A}
[[ -d $a && -d $b ]] || { print -u2 "both arguments must be .app directories"; exit 2 }
bad=0
t=$(mktemp -d); trap 'rm -rf $t' EXIT
list() { (cd $1 && find . \( -name _CodeSignature -prune \) -o \( -not -name CodeResources -a ! -type d -print \) | sort) }

print "== 1. file list"
list $a > $t/a; list $b > $t/b
diff $t/a $t/b | sed 's/^/  /' > $t/d; [[ -s $t/d ]] && { cat $t/d; bad=1 }

print "== 2. entitlements and codesign flags (Mach-O)"
sig() { # path of the app, relative file: flags line + entitlements
  codesign -dv $1/$2 2>&1 | grep -E 'flags=' | sed -E 's/.*flags=([^ ]*).*/flags=\1/'
  codesign -d --entitlements - --xml $1/$2 2>/dev/null
}
comm -12 $t/a $t/b | while read -r f; do
  file -b $a/$f | grep -q 'Mach-O' || continue
  [[ "$(sig $a $f)" == "$(sig $b $f)" ]] && continue
  print "  $f: A=[$(sig $a $f | tr '\n' ' ')] B=[$(sig $b $f | tr '\n' ' ')]"
done > $t/d; [[ -s $t/d ]] && { cat $t/d; bad=1 }

print "== 3. LC_BUILD_VERSION"
for f in Contents/MacOS/ressac Contents/MacOS/XUL; do
  v() { otool -l $1/$f | awk '/LC_BUILD_VERSION/{p=1} p&&/(minos|sdk)/{printf "%s=%s ",$1,$2} /LC_BUILD_VERSION/{n++} n&&/cmd /&&!/LC_BUILD_VERSION/{p=0}'; }
  [[ "$(v $a)" == "$(v $b)" ]] || { print "  $f: A=$(v $a) B=$(v $b)"; bad=1 }
done

print "== 4. third-party.txt"
tp=Contents/Resources/ressac-host/LICENSES/third-party.txt
diff $a/$tp $b/$tp | sed 's/^/  /' > $t/d; [[ -s $t/d ]] && { cat $t/d; bad=1 }

print "== info: files whose content differs, by directory (not a failure)"
comm -12 $t/a $t/b | while read -r f; do cmp -s $a/$f $b/$f || print ${${${f#./}%/*}:#${f#./}}; done | sort | uniq -c | sed 's/^/  /'
(( bad )) && print "DIFFERENT" || print "EQUIVALENT"
exit $bad
