"""Subset Noto Sans for the RN Notes PDF export (jsPDF embeds TTF).

Usage: python -I scripts/subset-pdf-font.py <folder with NotoSans-{Regular,Bold,Italic,BoldItalic}.ttf>
Writes shared/fonts/pdf/NotoSans-*.ttf and prints the code points kept, so the
app's PDF sanitizer can map only the characters the subset lacks.
Source fonts: https://github.com/notofonts/notofonts.github.io (fonts/NotoSans/unhinted/ttf and
fonts/NotoSansMath/unhinted/ttf), SIL OFL 1.1. Noto Sans has no >= <= != ~= or arrows, so those
glyphs are copied in from NotoSansMath-Regular.ttf (same 1000 UPM; one weight serves all four styles).
"""
import os, sys
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.pens.ttGlyphPen import TTGlyphPen

SRC = sys.argv[1]
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'shared', 'fonts', 'pdf')
RANGES = [(0x20, 0x7E), (0xA0, 0x17F), (0x192, 0x192), (0x2C6, 0x2C7), (0x2D8, 0x2DD),
          (0x391, 0x3C9), (0x2010, 0x2027), (0x2030, 0x203A), (0x2070, 0x209F), (0x20AC, 0x20AC),
          (0x2116, 0x2116), (0x2122, 0x2122), (0x2150, 0x215F), (0x2190, 0x21FF), (0x2200, 0x22FF),
          (0x2713, 0x2718), (0x26A0, 0x26A0)]
cps = [c for a, b in RANGES for c in range(a, b + 1)]
FROM_MATH = [0x2264, 0x2265, 0x2260, 0x2248, 0x2190, 0x2191, 0x2192, 0x2193, 0x2194, 0x21D2, 0x2197, 0x2198]
MATH = TTFont(os.path.join(SRC, 'NotoSansMath-Regular.ttf'))
MATH_CMAP, MATH_GS = MATH.getBestCmap(), MATH.getGlyphSet()

def add_math_glyphs(font):
    cmap = font.getBestCmap()
    order = list(font.getGlyphOrder())
    glyf, hmtx = font['glyf'], font['hmtx']
    added = {}
    for cp in FROM_MATH:
        if cp in cmap or cp not in MATH_CMAP:
            continue
        src = MATH_CMAP[cp]
        pen = TTGlyphPen(MATH_GS)
        MATH_GS[src].draw(pen)            # decomposes any components
        g = pen.glyph()
        name = 'uni%04X' % cp
        order.append(name)
        font.setGlyphOrder(order)
        glyf[name] = g
        g.recalcBounds(glyf)
        hmtx[name] = (MATH['hmtx'][src][0], getattr(g, 'xMin', 0))
        added[cp] = name
    for t in font['cmap'].tables:
        if t.isUnicode():
            t.cmap.update(added)
    return added

os.makedirs(OUT, exist_ok=True)
for style in ('Regular', 'Bold', 'Italic', 'BoldItalic'):
    font = TTFont(os.path.join(SRC, 'NotoSans-%s.ttf' % style))
    opts = subset.Options()
    opts.layout_features = []          # jsPDF does no shaping or kerning
    opts.hinting = False
    opts.name_IDs = ['*']              # keep copyright + OFL licence names
    opts.notdef_outline = True
    s = subset.Subsetter(opts)
    s.populate(unicodes=cps)
    s.subset(font)
    dest = os.path.join(OUT, 'NotoSans-%s.ttf' % style)
    add_math_glyphs(font)
    font.save(dest)
    kept = sorted(font.getBestCmap().keys())
    print(style, os.path.getsize(dest), 'bytes,', len(kept), 'code points')
missing = [c for c in cps if c not in kept]
print('KEPT_NON_LATIN1', ''.join('\\u%04X' % c for c in kept if c > 0xFF and c < 0x2200 or c >= 0x2200))
