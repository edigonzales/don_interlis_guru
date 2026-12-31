"""Import a complete local browser build after checking the upstream manifest."""

import hashlib
import json
import shutil
import sys
import tempfile
from pathlib import Path

src = Path(sys.argv[1]).resolve()
manifest = json.loads((src / "build-manifest.json").read_bytes())
print(manifest["webGitCommit"], manifest["versions"])
dest = Path("assets/browser")
with tempfile.TemporaryDirectory() as tmp:
    for name, info in manifest["resources"].items():
        if Path(name).is_absolute() or ".." in Path(name).parts:
            raise ValueError(name)
        path = (src / name).resolve()
        path.relative_to(src)
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != info["sha256"]:
            raise ValueError(name)
        if name in ("index.html", "client.js", "browser-client-contract.js"):
            continue  # upstream demo and its test harness
        target = Path(tmp) / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    shutil.copy(src / "build-manifest.json", tmp)
    for required in [
        "worker.js",
        "compiler-client.js",
        "interlis-compiler.wasm",
        "interlis-compiler.wasm-runtime.js",
        "LICENSE",
    ]:
        if not (Path(tmp) / required).is_file():
            raise ValueError(required)
    if dest.exists():
        shutil.rmtree(dest)
    shutil.copytree(tmp, dest)
