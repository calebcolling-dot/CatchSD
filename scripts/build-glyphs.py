#!/usr/bin/env python3
"""Build MapLibre SDF glyph PBFs from a static TTF.

The bitmaps follow the tiny-sdf encoding MapLibre expects. Outfit is already
shipped under the SIL Open Font License in fonts/.
"""

import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

INF = 1e20
FONT_SIZE = 24
BUFFER = 3
RADIUS = 8
CUTOFF = 0.25
FONT_NAME = "Outfit Regular"

ALPHA = np.empty(256, dtype=np.float64)
for i in range(256):
    d = 0.5 - math.pow(i / 255, 1 / 2.2)
    ALPHA[i] = d * abs(d)
ALPHA[255] = -INF


def varint(value):
    out = bytearray()
    value &= 0xFFFFFFFFFFFFFFFF
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def zigzag(value):
    return (value << 1) ^ (value >> 31)


def proto_bytes(tag, payload):
    return varint((tag << 3) | 2) + varint(len(payload)) + payload


def proto_uint(tag, value):
    return varint((tag << 3) | 0) + varint(value)


def proto_sint(tag, value):
    return proto_uint(tag, zigzag(value))


def edt1d(grid, offset, stride, length, f, v, z):
    v[0] = 0
    z[0] = -INF
    z[1] = INF
    f[0] = grid[offset]
    k = 0
    for q in range(1, length):
        fq = float(grid[offset + q * stride])
        f[q] = fq
        q2 = q * q
        while True:
            r = int(v[k])
            s = (fq - f[r] + q2 - r * r) / (q - r) / 2
            if s <= z[k]:
                k -= 1
                if k > -1:
                    continue
            break
        k += 1
        v[k] = q
        z[k] = s
        z[k + 1] = INF
    k = 0
    for q in range(length):
        while z[k + 1] < q:
            k += 1
        r = int(v[k])
        qr = q - r
        grid[offset + q * stride] = f[r] + qr * qr


def edt(grid, x0, y0, width, height, grid_size, skip_cols=0):
    length = max(width, height)
    f = np.empty(length, dtype=np.float64)
    v = np.empty(length, dtype=np.int32)
    z = np.empty(length + 1, dtype=np.float64)
    for x in range(x0 + skip_cols, x0 + width - skip_cols):
        edt1d(grid, y0 * grid_size + x, grid_size, height, f, v, z)
    for y in range(y0, y0 + height):
        edt1d(grid, y * grid_size + x0, 1, width, f, v, z)


def draw_glyph(font, char):
    mask = font.getmask(char, mode="L")
    bbox = font.getbbox(char)
    advance = int(round(font.getlength(char)))
    if mask is None or bbox[2] <= bbox[0] or bbox[3] <= bbox[1]:
        return {"id": ord(char), "advance": advance}

    # Pillow bbox is (left, top, right, bottom) with y down from the baseline
    # for getbbox in recent Pillow: top is negative for ascenders.
    ink_left = bbox[0]
    ink_top = -bbox[1]
    glyph_width = bbox[2] - bbox[0]
    glyph_height = bbox[3] - bbox[1]
    width = glyph_width + 2 * BUFFER
    height = glyph_height + 2 * BUFFER
    image = Image.new("L", (width, height), 0)
    draw = ImageDraw.Draw(image)
    draw.text((BUFFER - ink_left, BUFFER + ink_top), char, font=font, fill=255)
    alpha = np.asarray(image, dtype=np.uint8)
    grid_outer = np.full(width * height, INF, dtype=np.float64)
    grid_inner = np.zeros(width * height, dtype=np.float64)
    for y in range(glyph_height):
        for x in range(glyph_width):
            a = int(alpha[y + BUFFER, x + BUFFER])
            if a == 0:
                continue
            j = (y + BUFFER) * width + (x + BUFFER)
            t = ALPHA[a]
            grid_outer[j] = max(0.0, t)
            grid_inner[j] = max(0.0, -t)
    edt(grid_outer, 0, 0, width, height, width, BUFFER)
    pad = min(BUFFER, 1)
    edt(grid_inner, BUFFER - pad, BUFFER - pad, glyph_width + 2 * pad, glyph_height + 2 * pad, width)
    scale = 255 / RADIUS
    base = 255 * (1 - CUTOFF)
    data = np.empty(width * height, dtype=np.uint8)
    for i in range(width * height):
        dist = math.sqrt(grid_outer[i]) - math.sqrt(grid_inner[i])
        data[i] = max(0, min(255, int(round(base - scale * dist))))
    return {
        "id": ord(char),
        "bitmap": data.tobytes(),
        "width": width,
        "height": height,
        "left": ink_left - BUFFER,
        "top": ink_top + BUFFER,
        "advance": advance,
    }


def encode_glyph(glyph):
    body = proto_uint(1, glyph["id"])
    if "bitmap" in glyph:
        body += proto_bytes(2, glyph["bitmap"])
        body += proto_uint(3, glyph["width"])
        body += proto_uint(4, glyph["height"])
        body += proto_sint(5, glyph["left"])
        body += proto_sint(6, glyph["top"])
    body += proto_uint(7, glyph["advance"])
    return body


def encode_range(glyphs):
    stack = proto_bytes(1, FONT_NAME.encode()) + b"".join(proto_bytes(2, encode_glyph(g)) for g in glyphs)
    return proto_bytes(1, stack)


def main():
    ttf = Path(sys.argv[1])
    out_dir = Path(sys.argv[2])
    out_dir.mkdir(parents=True, exist_ok=True)
    font = ImageFont.truetype(str(ttf), FONT_SIZE, layout_engine=ImageFont.Layout.BASIC)
    for start in (0, 256, 512):
        glyphs = []
        for code in range(start, start + 256):
            if code < 32:
                continue
            glyphs.append(draw_glyph(font, chr(code)))
        path = out_dir / f"{start}-{start + 255}.pbf"
        path.write_bytes(encode_range(glyphs))
        print(path, path.stat().st_size)


if __name__ == "__main__":
    main()
