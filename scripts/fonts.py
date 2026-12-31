"""Refresh local fonts from fixed upstream revisions."""

from io import BytesIO
from pathlib import Path
from subprocess import check_output

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

recursive = "arrowtype/recursive/6d491202cea5cf6a493ef710cbef2527b9b08939/"
atkinson = "google/fonts/d50d12f162efc7bde4ce60f64b03949c56c9f317/ofl/atkinsonhyperlegiblenext/"
source = "google/fonts/d50d12f162efc7bde4ce60f64b03949c56c9f317/ofl/sourcesans3/"
mono = (
    "anomalyco/opencode/50c886a41f9b559290ed779ad8bf5e076d32f646/packages/desktop/apps/"
)
out = Path("assets/fonts")


def fetch(path):
    return check_output(
        ["curl", "-gfLsS", "--retry", "3", "https://raw.githubusercontent.com/" + path]
    )


def check(font):
    axes = {a.axisTag for a in font["fvar"].axes} if "fvar" in font else set()
    print(font["name"].getDebugName(1), axes)
    assert all(ord(c) in font.getBestCmap() for c in "ÄÖÜäöüß")
    return axes


for name, url in [
    (
        "Recursive",
        recursive
        + "fonts/ArrowType-Recursive-1.085/Recursive_Desktop/Recursive_VF_1.085.ttf",
    ),
    ("SourceSans3", source + "SourceSans3[wght].ttf"),
    ("Atkinson", atkinson + "AtkinsonHyperlegibleNext[wght].ttf"),
    ("OpenMono-Regular", mono + "web/fonts/OpenMono-Regular.woff2"),
    ("OpenMono-Bold", mono + "web/fonts/OpenMono-Bold.woff2"),
]:
    data = fetch(url)
    font = TTFont(BytesIO(data), recalcTimestamp=False)
    axes = check(font)
    dest = out / (name + ".woff2")
    if name == "Recursive":
        assert {"MONO", "CASL", "wght"} <= axes
        instantiateVariableFont(font, {"MONO": 0, "slnt": 0, "CRSV": 0.5}, inplace=True)
    if name == "SourceSans3":
        instantiateVariableFont(font, {"wght": 700}, inplace=True, updateFontNames=True)
    if url.endswith(".ttf"):
        font.flavor = "woff2"
        font.save(dest)
    else:
        dest.write_bytes(data)
    axes = check(TTFont(dest))
    if name == "Recursive":
        assert {"CASL", "wght"} <= axes

for name, url in [
    ("SourceSans3", source + "OFL.txt"),
    ("Recursive", recursive + "OFL.txt"),
    ("Atkinson", atkinson + "OFL.txt"),
    ("OpenMono", mono + "desktop/assets/fonts/OpenMono-OFL.txt"),
]:
    (out / (name + "-OFL.txt")).write_bytes(fetch(url))
