#!/usr/bin/env python3
"""Puts Ressac's logo in a copy of Mozilla's 7-Zip self-extractor (the installer file's own icon, shown in Explorer).

  installer-icon.py <7zSD.Win32.sfx> <branding dir> <out>

The stub is prebuilt (other-licenses/7zstub), with Firefox's icon at 16, 32, 48 and 256 px. Each image is replaced in
place by the logo's PNG of that size (Windows reads PNG icon entries since Vista): a resource cannot grow without
rebuilding the file, so each must fit its slot. The 256 px one keeps 7 bits per colour to fit, a change no eye sees.
Only those bytes change: pefile's own write re-serializes the structures it parsed and breaks the stub (it then crashes
at start, measured).
"""
import io
import struct
import sys

import pefile
from PIL import Image

RT_ICON, RT_GROUP_ICON = 3, 14
stub, branding, out = sys.argv[1:]


def logo(size):
    im = Image.open(f"{branding}/logo{size}.png").convert("RGBA")
    if size == 256:
        r, g, b, a = im.split()
        im = Image.merge("RGBA", [c.point(lambda v: v & 0xFE) for c in (r, g, b)] + [a])
    buf = io.BytesIO()
    im.save(buf, "PNG", optimize=True)
    return buf.getvalue()


def leaves(pe, kind):
    for t in pe.DIRECTORY_ENTRY_RESOURCE.entries:
        if t.id == kind:
            for e in t.directory.entries:
                for lang in e.directory.entries:
                    yield e.id, lang.data.struct


pe = pefile.PE(stub)
image = bytearray(open(stub, "rb").read())
icons = dict(leaves(pe, RT_ICON))
[(_, group)] = list(leaves(pe, RT_GROUP_ICON))
raw = bytearray(pe.get_data(group.OffsetToData, group.Size))
count = struct.unpack_from("<H", raw, 4)[0]
written = {}
for i in range(count):
    at = 6 + 14 * i
    w, h, colors, _, planes, bits, _, ident = struct.unpack_from("<BBBBHHIH", raw, at)
    size = w or 256
    data = logo(size)
    slot = icons[ident]
    if len(data) > slot.Size:
        sys.exit(f"installer-icon: the {size} px logo ({len(data)} bytes) does not fit the stub's slot ({slot.Size})")
    at_data = pe.get_offset_from_rva(slot.OffsetToData)
    image[at_data : at_data + len(data)] = data
    # IMAGE_RESOURCE_DATA_ENTRY: OffsetToData, then Size.
    struct.pack_into("<I", image, slot.get_file_offset() + 4, len(data))
    struct.pack_into("<BBBBHHIH", raw, at, w, h, 0, 0, 1, 32, len(data), ident)
    written[ident] = data
at_group = pe.get_offset_from_rva(group.OffsetToData)
image[at_group : at_group + len(raw)] = raw
open(out, "wb").write(image)

# Read back: only the resource section changed, and every icon entry is the logo.
original = open(stub, "rb").read()
rsrc = next(sec for sec in pe.sections if sec.Name.rstrip(b"\0") == b".rsrc")
lo, hi = rsrc.PointerToRawData, rsrc.PointerToRawData + rsrc.SizeOfRawData
assert len(image) == len(original) and image[:lo] == original[:lo] and image[hi:] == original[hi:], "bytes outside .rsrc changed"
check = pefile.PE(out)
for ident, slot in leaves(check, RT_ICON):
    assert check.get_data(slot.OffsetToData, slot.Size) == written[ident], f"icon {ident} not written"
print(f"installer-icon: {count} images replaced in {out}")
