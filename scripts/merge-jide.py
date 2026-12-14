"""
Build assets/jide-merged.otf: the original Jide (assets/jide.otf) with the
capitals, digits and extra symbols of Jide2 (assets/Jide2-Regular.otf).

Kept from jide.otf: lowercase letters, punctuation, quotes, spacing.
Taken from Jide2:   A-Z (replacing jide's small capitals), 0-9 and % & + - @
                    (which jide.otf doesn't have).
Kerning for the replaced capitals is dropped (it was for the old shapes).

Jide2 is drawn on a different baseline and at a larger size, so its glyphs
are scaled and moved to stand on jide's baseline, with capitals about
1.5x the height of jide's lowercase (CAP_TO_LOWER).

Needs fontTools:  python3 -m pip install fonttools
Run from the repo root:  python3 scripts/merge-jide.py
"""
import statistics
import string
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

BASE = "assets/jide.otf"
EXTRA = "assets/Jide2-Regular.otf"
OUT = "assets/jide-merged.otf"

base = TTFont(BASE)
extra = TTFont(EXTRA)
assert base["head"].unitsPerEm == extra["head"].unitsPerEm, "fonts must share units per em"

base_cmap = base.getBestCmap()
extra_cmap = extra.getBestCmap()
wanted = set(map(ord, string.ascii_uppercase))
wanted |= {c for c in extra_cmap if c not in base_cmap}  # digits and new symbols

# Capital height ÷ lowercase height in the result.
CAP_TO_LOWER = 1.5


def bounds(font: TTFont, chars: str) -> tuple[float, float]:
    """Median bottom and top of the given characters' glyphs."""
    glyphs, cmap = font.getGlyphSet(), font.getBestCmap()
    boxes = []
    for ch in chars:
        pen = BoundsPen(glyphs)
        glyphs[cmap[ord(ch)]].draw(pen)
        boxes.append(pen.bounds)
    return statistics.median(b[1] for b in boxes), statistics.median(b[3] for b in boxes)


lower_bottom, lower_top = bounds(base, "acemnorsuvwxz")
cap_bottom, cap_top = bounds(extra, string.ascii_uppercase)
scale = (lower_top - lower_bottom) * CAP_TO_LOWER / (cap_top - cap_bottom)
shift = lower_bottom - cap_bottom * scale  # Jide2's capitals stand where jide's lowercase does
extra_glyphs = extra.getGlyphSet()


def moved(source: str):
    """A Jide2 glyph, scaled and shifted onto jide's baseline."""
    pen = TTGlyphPen(None)
    extra_glyphs[source].draw(TransformPen(pen, (scale, 0, 0, scale, 0, shift)))
    glyph = pen.glyph()
    glyph.recalcBounds(None)
    return glyph


glyf, hmtx = base["glyf"], base["hmtx"]
order = base.getGlyphOrder()
replaced = set()
for code in sorted(wanted):
    source = extra_cmap[code]
    name = base_cmap.get(code) or f"j2_{source}"
    if name in base_cmap.values():
        replaced.add(name)
    else:
        order.append(name)
    glyph = moved(source)
    glyf[name] = glyph
    advance = round(extra["hmtx"][source][0] * scale)
    hmtx[name] = (advance, getattr(glyph, "xMin", 0))
    for table in base["cmap"].tables:
        if table.isUnicode():
            table.cmap[code] = name
base.setGlyphOrder(order)
glyf.glyphOrder = order

# Drop kerning that involves a replaced capital.
for lookup in base["GPOS"].table.LookupList.Lookup:
    if lookup.LookupType != 2:
        continue
    for sub in lookup.SubTable:
        if sub.Format == 1:
            for i, first in enumerate(sub.Coverage.glyphs):
                pairs = sub.PairSet[i].PairValueRecord
                sub.PairSet[i].PairValueRecord = [] if first in replaced else [p for p in pairs if p.SecondGlyph not in replaced]
                sub.PairSet[i].PairValueCount = len(sub.PairSet[i].PairValueRecord)
        elif sub.Format == 2:
            for name in replaced:
                sub.ClassDef1.classDefs.pop(name, None)
                sub.ClassDef2.classDefs.pop(name, None)
            # A glyph in class 0 of ClassDef1 still pairs through class-0 values,
            # so take the replaced capitals out of the coverage entirely.
            sub.Coverage.glyphs = [g for g in sub.Coverage.glyphs if g not in replaced]

base["OS/2"].sCapHeight = round(cap_top * scale + shift)

base["maxp"].numGlyphs = len(order)
base.save(OUT)
print(f"wrote {OUT}: {len(wanted)} glyphs from Jide2 ({len(replaced)} replaced), scaled {scale:.3f}, shifted {shift:+.0f}")
