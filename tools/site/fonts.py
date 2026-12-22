"""Cuts the three open-licence fonts down to what the site uses.

Usage: python3 -I tools/site/fonts.py <folder with the unpacked Fontsource packages> websites/fonts

The sources are the Latin, variable WOFF2 files from the Fontsource packages (OFL 1.1):
@fontsource-variable/anybody, -atkinson-hyperlegible-next and -atkinson-hyperlegible-mono.
The headline face is pinned to one width and weight. The text and code faces keep a short
weight range. All three keep only the characters the page can show.
"""
import glob, os, shutil, sys
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset

SRC, OUT = sys.argv[1], sys.argv[2]
KEEP = list(range(0x20, 0x7F)) + [0xA0, 0xB7, 0xD7, 0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2026]
JOBS = [
    ('anybody', 'anybody-latin-standard-normal.woff2', {'wdth': 135, 'wght': 760}, 'anybody-wide.woff2', 'OFL-Anybody.txt'),
    ('atkinson-hyperlegible-next', 'atkinson-hyperlegible-next-latin-wght-normal.woff2', {'wght': (400, 700)}, 'atkinson-next.woff2', 'OFL-Atkinson-Hyperlegible-Next.txt'),
    ('atkinson-hyperlegible-mono', 'atkinson-hyperlegible-mono-latin-wght-normal.woff2', {'wght': (400, 600)}, 'atkinson-mono.woff2', 'OFL-Atkinson-Hyperlegible-Mono.txt'),
]
for pkg, name, axes, out, licence in JOBS:
    folder = glob.glob(os.path.join(SRC, f'fontsource-variable-{pkg}-*', 'package'))[0]
    font = instancer.instantiateVariableFont(TTFont(os.path.join(folder, 'files', name)), axes)
    opts = subset.Options()
    opts.layout_features = ['kern', 'liga', 'tnum', 'zero', 'case', 'mark', 'mkmk', 'ccmp', 'locl']
    opts.name_IDs = [1, 2, 4, 6]
    opts.notdef_outline = True
    opts.flavor = 'woff2'
    if 'gvar' in font:  # a glyph that never varies has no entry, and the subsetter expects one
        for glyph in font.getGlyphOrder():
            if glyph not in font['gvar'].variations:
                font['gvar'].variations[glyph] = []
    sub = subset.Subsetter(opts)
    sub.populate(unicodes=KEEP)
    sub.subset(font)
    font.flavor = 'woff2'
    path = os.path.join(OUT, out)
    font.save(path)
    shutil.copyfile(os.path.join(folder, 'LICENSE'), os.path.join(OUT, licence))
    hhea, upm = font['hhea'], font['head'].unitsPerEm
    print(f"{out}: {os.path.getsize(path)} bytes, {len(font.getGlyphOrder())} glyphs, ascent {hhea.ascent / upm:.4f}, descent {-hhea.descent / upm:.4f}, gap {hhea.lineGap / upm:.4f}")
