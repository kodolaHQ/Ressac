#!/bin/zsh
# Builds test/tools/docker.exe (test/tools/docker-shim), the fake docker of the e2e and fixed-data quality sessions on
# Windows: Windows runs neither the shebang of test/tools/docker nor a .cmd without a shell. Run on the build machine,
# next to `SURFER_PLATFORM=win32 build:ui`; the Go is vm-tools' (dist/cache/vm-tools), fetched if missing.
set -e
source ${0:A:h}/vm-tools.sh
cache=$vm_tools_app/dist/cache/vm-tools
fetch_go $cache
src=$vm_tools_app/test/tools/docker-shim
(cd $src && env GOTOOLCHAIN=local GOOS=windows GOARCH=amd64 CGO_ENABLED=0 $cache/go-$go_version/bin/go build -trimpath -ldflags "-s -w" -o ../docker.exe.part .)
mv $src/../docker.exe.part $src/../docker.exe
print -r -- "built ${src:h}/docker.exe"
