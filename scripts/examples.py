from pathlib import Path

folder = Path("assets/examples")
model = (folder / "Buildings.ili").read_bytes()
if model.count(b"TEXT*100;") != 1:
    raise ValueError("Expected exactly one TEXT*100; in Buildings.ili")
target = folder / "FindError.ili"
broken = model.replace(b"TEXT*100;", b"TEXT*100")
if not target.exists() or target.read_bytes() != broken:
    target.write_bytes(broken)
