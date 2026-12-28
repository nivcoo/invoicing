"""Rebuild the bundled label fonts with fonttools 4.69.1. Not part of runtime or the normal build."""
from io import BytesIO
from pathlib import Path
import sys
from urllib.request import urlopen
from urllib.parse import quote
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

root = Path(__file__).parent
revision = "99c71a05dd6b9e1224bd42d3ecef52ad91f72f65"
sources = {
    "zh": ("sc", "SC"), "ja": ("jp", "JP"), "ko": ("kr", "KR"),
    "ar": ("arabic", "Arabic"), "hi": ("devanagari", "Devanagari"), "bn": ("bengali", "Bengali"),
}
labels = "".join(f.read_text(encoding="utf-8") for f in (root.parent / "src/locales").glob("*.ts"))
labels += " 　。、（）ー「」東京都大阪市日本会社株式会社中国上海北京市有限公司서울특별시대한민국주식회사"

def fetch(suffix, filename, local):
    if len(sys.argv) > 1:
        return (Path(sys.argv[1]) / (suffix + local)).read_bytes()
    base = f"https://raw.githubusercontent.com/google/fonts/{revision}/ofl/notosans{suffix}/"
    return urlopen(base + quote(filename), timeout=90).read()

notices = []
for code, (suffix, name) in sources.items():
    asian = code in ("zh", "ja", "ko")
    axes = "[wght]" if asian else "[wdth,wght]"
    raw = fetch(suffix, f"NotoSans{name}{axes}.ttf", ".ttf")
    license = [line.rstrip() for line in fetch(suffix, "OFL.txt", ".txt").decode().splitlines()]
    if license[0] not in notices:
        notices.append(license[0])
    font = TTFont(BytesIO(raw), recalcTimestamp=False)
    options = subset.Options()
    options.hinting = False
    options.name_IDs += [13, 14]
    reduced = subset.Subsetter(options)
    reduced.populate(text=labels if asian else "", unicodes=[32] if asian else list(font.getBestCmap()))
    reduced.subset(font)
    instantiateVariableFont(font, {axis.axisTag: axis.defaultValue if axis.axisTag != "wght" else 400
                                  for axis in font["fvar"].axes}, inplace=True)
    family = "Invoice Sans " + code.upper()
    for entry in font["name"].names:
        if entry.nameID in (1, 3, 4, 6, 16):
            entry.string = (family.replace(" ", "") if entry.nameID == 6 else family).encode(entry.getEncoding())
    font.save(root / (code + ".ttf"))
    print(code, len(font.getBestCmap()))
(root / "OFL.txt").write_text("\n".join(notices + license[1:]) + "\n", encoding="utf-8")
