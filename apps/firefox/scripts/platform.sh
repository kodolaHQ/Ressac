# Sourced (zsh) by the build scripts: where the engine build puts things on this platform. Run from apps/firefox.
#   RESSAC_OBJ    the object folder (engine/obj-<target>)
#   RESSAC_APP    the dev app: Ressac.app on macOS, dist/bin on Linux and Windows (no bundle there)
#   RESSAC_RES    the app's resources folder (the one holding distribution/, browser/, …)
#   RESSAC_EXE    the binary to launch
# RESSAC_ARCH (Linux only: x86_64 or aarch64) picks a cross build; default: this machine's.
#   RESSAC_SYSTEM the system built for (Darwin, Linux or Windows): SURFER_PLATFORM's, as surfer's own mozconfig choice
#                 (the release's Linux runner builds the Mac app with SURFER_PLATFORM=darwin, Windows is built on Linux
#                 with SURFER_PLATFORM=win32), else this machine's.
case ${SURFER_PLATFORM:-} in
  darwin) RESSAC_SYSTEM=Darwin ;;
  linux) RESSAC_SYSTEM=Linux ;;
  win32) RESSAC_SYSTEM=Windows ;;
  *) RESSAC_SYSTEM=$(uname -s) ;;
esac
case $RESSAC_SYSTEM in
  Darwin)
    RESSAC_OBJ=engine/obj-aarch64-apple-darwin
    RESSAC_APP=$RESSAC_OBJ/dist/Ressac.app
    RESSAC_RES=$RESSAC_APP/Contents/Resources
    RESSAC_EXE=$RESSAC_APP/Contents/MacOS/ressac
    ;;
  Linux)
    case ${RESSAC_ARCH:-$(uname -m)} in
      x86_64) RESSAC_OBJ=engine/obj-x86_64-pc-linux-gnu ;;
      aarch64|arm64) RESSAC_OBJ=engine/obj-aarch64-unknown-linux-gnu ;;
      *) print -u2 "platform.sh: unsupported architecture ${RESSAC_ARCH:-$(uname -m)}"; return 1 ;;
    esac
    RESSAC_APP=$RESSAC_OBJ/dist/bin
    RESSAC_RES=$RESSAC_APP
    RESSAC_EXE=$RESSAC_APP/ressac
    ;;
  Windows)
    RESSAC_OBJ=engine/obj-x86_64-pc-windows-msvc
    RESSAC_APP=$RESSAC_OBJ/dist/bin
    RESSAC_RES=$RESSAC_APP
    RESSAC_EXE=$RESSAC_APP/ressac.exe
    ;;
  *) print -u2 "platform.sh: unsupported system $RESSAC_SYSTEM"; return 1 ;;
esac
