#!/bin/sh
# Run by scripts/package-appimage.sh in a throwaway Ubuntu 22.04 container (glibc 2.35, the AppImage's floor), mounts:
# /src (node-pty and node-addon-api, symlinks resolved), /node (the Node release the app ships: headers, npm's node-gyp),
# /out. Writes to /out what the AppImage ships of this system rather than the build machine's:
#   pty.node: node-pty built against this glibc (the build machine's may be far newer);
#   libgomp.so.1: GCC's OpenMP runtime, which ggml links, for a baseline CPU (a distro's own may target x86-64-v3);
#   libgomp-copyright, GPL-3: its license (GPL-3.0 with the GCC Runtime Library Exception, in Debian's copyright file);
#   versions.txt: the packages they came from.
set -eu
export DEBIAN_FRONTEND=noninteractive PATH=/node/bin:$PATH
apt-get update -qq >/dev/null
apt-get install -y -qq --no-install-recommends g++ make python3 libgomp1 >/dev/null
# In a node_modules folder, so that node-pty's binding.gyp resolves node-addon-api next to it.
mkdir -p /tmp/b
cp -R /src /tmp/b/node_modules
cd /tmp/b/node_modules/node-pty
rm -rf build
node /node/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js rebuild --nodedir=/node >/tmp/gyp.log 2>&1 || { cat /tmp/gyp.log; exit 1; }
cp build/Release/pty.node /out/
cp -L "/usr/lib/$(gcc -dumpmachine)/libgomp.so.1" /out/libgomp.so.1
cp /usr/share/doc/libgomp1/copyright /out/libgomp-copyright
cp /usr/share/common-licenses/GPL-3 /out/GPL-3
dpkg-query -W libc6 libgomp1 g++ >/out/versions.txt
