#!/bin/zsh
# Environment for surfer and mach commands: Python >= 3.10, GNU tar; on macOS, the 27.2 SDK (Rust: ~/.cargo/bin on PATH).
export PATH="$HOME/.cargo/bin:$PATH"
if [[ $(uname -s) == Darwin ]]; then
  export PATH="/opt/homebrew/opt/python@3.12/libexec/bin:$PATH"
  # Firefox 162 requires the 27.2 SDK at least.
  export MACOS_SDK_DIR=/Library/Developer/CommandLineTools/SDKs/MacOSX27.2.sdk
  command -v gtar >/dev/null || { echo "GNU tar missing: brew install gnu-tar" >&2; exit 1; }
  python3 -c 'import sys; sys.exit(sys.version_info < (3, 10))' || { echo "Python 3.10+ missing: brew install python@3.12" >&2; exit 1; }
else
  tar --version 2>/dev/null | grep -q 'GNU tar' || { echo "GNU tar missing" >&2; exit 1; }
  python3 -c 'import sys; sys.exit(sys.version_info < (3, 10))' || { echo "Python 3.10+ missing" >&2; exit 1; }
fi
exec "$@"
