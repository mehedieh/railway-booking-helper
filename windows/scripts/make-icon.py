#!/usr/bin/env python3
"""Generate assets/icon.png + icon.ico from the extension icon (binary icons
are not committed; CI runs this before building). Usage:
  python scripts/make-icon.py [source.png]   # default ../extension/icons/icon128.png
Requires Pillow:  python -m pip install pillow
"""
import pathlib, sys
from PIL import Image
root = pathlib.Path(__file__).resolve().parent.parent
src = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else root.parent / "extension" / "icons" / "icon128.png"
im = Image.open(src).convert("RGBA").resize((256, 256), Image.LANCZOS)
out = root / "assets"; out.mkdir(exist_ok=True)
im.save(out / "icon.png")
im.save(out / "icon.ico", sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])
print(f"icons written from {src}")
