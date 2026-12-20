#!/usr/bin/env python3
"""v1.4.0 cu12a known-picture test pictures (design docs/v1.4.0/cu0-computer-use-design.md section 8 item 3).

Writes a 24-bit BMP (no libraries: Paint opens it as it is) with a 3-colour bar and the word under it, and a blank white
picture of the same size for the control run (the picture withheld). The file names say nothing about the content
(pic-<n>.bmp), so the window title cannot give the answer away.

  picture.py <out-dir> <plan.json>    writes pic-1.bmp .. pic-6.bmp for p1..p5 and c1 from plan.json's colour orders
"""
import json
import os
import random
import struct
import sys

W, H = 660, 320
BAR = (30, 30, 600, 140)  # x, y, width, height
WORD_TOP = 210
SCALE = 8
RGB = {"red": (255, 0, 0), "green": (0, 160, 0), "blue": (0, 0, 255)}
# 5x7 glyphs, one string per row, '#' = ink
FONT = {
    "K": ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
    "H": ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
    "E": ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
    "I": ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "#####"],
    "R": ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
    "A": [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
    "-": [".....", ".....", ".....", "#####", ".....", ".....", "....."],
    "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
    "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
    "4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
}


def _canvas():
    return [[(255, 255, 255)] * W for _ in range(H)]


def _save(path, px):
    stride = (W * 3 + 3) & ~3
    body = bytearray()
    for y in range(H - 1, -1, -1):  # BMP rows go bottom up
        row = bytearray()
        for r, g, b in px[y]:
            row += bytes((b, g, r))
        body += row + b"\0" * (stride - len(row))
    head = b"BM" + struct.pack("<IHHI", 14 + 40 + len(body), 0, 0, 54)
    info = struct.pack("<IiiHHIIiiII", 40, W, H, 1, 24, 0, len(body), 2835, 2835, 0, 0)
    with open(path, "wb") as f:
        f.write(head + info + body)


def write_picture(path, order, word):
    px = _canvas()
    x0, y0, bw, bh = BAR
    for i, name in enumerate(order):
        for y in range(y0, y0 + bh):
            for x in range(x0 + i * bw // 3, x0 + (i + 1) * bw // 3):
                px[y][x] = RGB[name]
    gw = 6 * SCALE  # 5 columns of ink and one of space
    left = (W - len(word) * gw + SCALE) // 2
    for n, ch in enumerate(word):
        for gy, line in enumerate(FONT[ch]):
            for gx, cell in enumerate(line):
                if cell != "#":
                    continue
                for y in range(WORD_TOP + gy * SCALE, WORD_TOP + (gy + 1) * SCALE):
                    for x in range(left + n * gw + gx * SCALE, left + n * gw + (gx + 1) * SCALE):
                        px[y][x] = (0, 0, 0)
    _save(path, px)


def write_blank(path):
    _save(path, _canvas())


def make_plan(labels, seed=None):
    """A colour order per picture label; consecutive labels never share an order."""
    rnd = random.Random(seed)
    orders = [["red", "green", "blue"], ["red", "blue", "green"], ["green", "red", "blue"],
              ["green", "blue", "red"], ["blue", "red", "green"], ["blue", "green", "red"]]
    out, last = {}, None
    for label in labels:
        o = rnd.choice([x for x in orders if x != last])
        out[label], last = list(o), o
    return out


def write_set(out_dir, plan):
    """pic-1..: one per label in plan['pictures'] (a control label, c*, gets the blank picture). Returns {label: file name}."""
    names = {}
    for n, (label, order) in enumerate(plan["pictures"].items(), 1):
        name = f"pic-{n}.bmp"
        if label.startswith("c"):
            write_blank(os.path.join(out_dir, name))
        else:
            write_picture(os.path.join(out_dir, name), order, plan["word"])
        names[label] = name
    return names


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    with open(sys.argv[2], encoding="utf-8") as f:
        print(json.dumps(write_set(sys.argv[1], json.load(f))))
