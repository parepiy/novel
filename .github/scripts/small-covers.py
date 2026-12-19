#!/usr/bin/env python3
"""Small cover copies for the app's cards, shelf and lists.

  covers-sm/<cover's own path>.webp   e.g. "12%.png" -> "covers-sm/12%.png.webp",
                                            "covers/a.jpg" -> "covers-sm/covers/a.jpg.webp"

The whole original name (extension included) is kept, so two covers can never share a
small copy (X.png and X.jpg -> X.png.webp and X.jpg.webp). Each copy is at most 360 px
wide (never enlarged), same shape, WebP quality 75. The originals are only read, never
changed. If a copy is missing the app simply shows the original.

Run from the repo root (needs Pillow: pip install pillow):
    python3 .github/scripts/small-covers.py
Safe to run again: a copy is only written when it is new or its picture changed.
"""
import io
import os
import sys

from PIL import Image, ImageOps

OUT = 'covers-sm'
WIDTH = 360
QUALITY = 75
EXTS = ('.png', '.jpg', '.jpeg', '.webp', '.gif')
ICONS = {'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'}   # app icons, not covers


def sources(root):
    for d in ('', 'covers'):
        folder = os.path.join(root, d)
        if not os.path.isdir(folder):
            continue
        for name in sorted(os.listdir(folder)):
            rel = os.path.join(d, name) if d else name
            if name.lower().endswith(EXTS) and rel not in ICONS and os.path.isfile(os.path.join(root, rel)):
                yield rel


def small_copy(path):
    with Image.open(path) as im:
        im = ImageOps.exif_transpose(im)
        alpha = im.mode in ('RGBA', 'LA') or (im.mode == 'P' and 'transparency' in im.info)
        im = im.convert('RGBA' if alpha else 'RGB')
        if im.width > WIDTH:
            im = im.resize((WIDTH, max(1, round(im.height * WIDTH / im.width))), Image.LANCZOS)
        buf = io.BytesIO()
        im.save(buf, 'WEBP', quality=QUALITY, method=6)
        return buf.getvalue()


def main(root='.'):
    made = same = failed = 0
    for rel in sources(root):
        dst = os.path.join(root, OUT, rel + '.webp')
        try:
            data = small_copy(os.path.join(root, rel))
        except Exception as e:   # a broken picture: skip it, the app shows the original
            print('skip', rel, '-', e, file=sys.stderr)
            failed += 1
            continue
        if os.path.isfile(dst):
            with open(dst, 'rb') as f:
                if f.read() == data:
                    same += 1
                    continue
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(dst, 'wb') as f:
            f.write(data)
        made += 1
    print(f'{made} written, {same} unchanged, {failed} skipped')


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else '.')
