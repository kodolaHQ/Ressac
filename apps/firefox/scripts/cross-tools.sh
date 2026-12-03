#!/bin/bash
# Linux runner only: fetches Mozilla's cctools (Mach-O linker and friends) for the macOS cross build.
# Run from apps/firefox, after engine:import. configs/macos/mozconfig puts ~/mac-cross/cctools/bin on PATH.
set -euo pipefail
[[ $(uname) != Darwin ]] || { echo "cross-tools.sh runs on Linux only: a Mac builds natively" >&2; exit 1; }
cd "$(dirname "$0")/../engine"
./mach artifact toolchain --from-build linux64-cctools-port
mkdir -p ~/mac-cross && rm -rf ~/mac-cross/cctools && mv cctools ~/mac-cross/
ls ~/mac-cross/cctools/bin/aarch64-apple-darwin-ld
rustup target add aarch64-apple-darwin
