"""Run from the repository root after quarto render."""

import json
import math
import tempfile
import threading
from functools import partial
from hashlib import sha256
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit
from xml.etree import ElementTree

from bs4 import BeautifulSoup
from playwright.sync_api import expect, sync_playwright

site = Path("_site").resolve()
shots = Path(".review")
shots.mkdir(exist_ok=True)
pages = {
    p: BeautifulSoup(p.read_bytes(), "html.parser", from_encoding="utf-8")
    for p in site.rglob("*.html")
}
assert len(pages) == 15
assert not [item for item in site.iterdir() if item.name.startswith(".")]
for page, doc in pages.items():
    assert len(doc.select("h1")) == 1 and doc.html["lang"].startswith("en"), page
    assert doc.select_one("link[rel=canonical]") and doc.select_one(
        "meta[name=description]"
    ), page
    for tag in doc.select("[href], [src]"):
        url = urlsplit(tag.get("href", tag.get("src")))
        if url.scheme or url.netloc:
            continue
        path = unquote(url.path)
        target = (
            (
                site / path.lstrip("/") if path.startswith("/") else page.parent / path
            ).resolve()
            if path
            else page
        )
        if target.is_dir():
            target /= "index.html"
        assert target.is_relative_to(site) and target.is_file(), (page, tag)
        if url.fragment and target in pages:
            assert pages[target].find(id=unquote(url.fragment)), (page, tag)
    for code in doc.select("pre[data-model]"):
        assert (
            code.get_text().strip()
            == (site / "assets/examples" / code["data-model"]).read_text().strip()
        )
assert (
    len(
        {
            entry["href"].split("#")[0]
            for entry in json.loads((site / "search.json").read_bytes())
        }
    )
    == 14
)
assert (site / "sitemap.xml").exists()
names = {
    "don-interlis-" + name + ".svg"
    for name in ["hat-tip", "field-guide", "laptop-transparent"]
}
assert {p.name for p in site.rglob("don-interlis-*")} == names
assert not list(site.rglob("*.zip"))
for name in names:
    path = Path("assets/illustrations") / name
    assert path.read_bytes() == (site / path).read_bytes()
    svg = ElementTree.parse(path).getroot()
    assert svg.get("viewBox") == "0 0 1536 1024"
    for node in svg.iter():
        assert node.tag.split("}")[-1] in {"svg", "path", "g", "rect", "title", "desc"}
        assert all("href" not in k and "url(" not in v for k, v in node.attrib.items())
for line in Path("assets.sha256").read_text().splitlines():
    digest, path = line.split()
    assert sha256(Path(path).read_bytes()).hexdigest() == digest, path
    copies = (
        list(site.rglob(Path(path).name)) if path.endswith(".woff2") else [site / path]
    )
    assert len(copies) == 1 and sha256(copies[0].read_bytes()).hexdigest() == digest, (
        path
    )
print("Static checks passed", flush=True)


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


ThreadingHTTPServer.request_queue_size = 64
server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(site)))
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{server.server_port}/"
with sync_playwright() as p:
    browser = p.chromium.launch()
    tab = browser.new_page()
    tab.set_default_timeout(6000)
    requests, errors, workers = [], [], []
    tab.on("pageerror", lambda err: errors.append(str(err)))
    tab.on("request", lambda r: requests.append((r.url, r.method)))
    tab.on("worker", lambda w: workers.append(w.url))
    tab.on("response", lambda r: errors.append(r.url) if r.status >= 400 else None)
    for asset in list((site / "assets/illustrations").glob("*.svg")) + list(
        site.rglob("*.wasm")
    ):
        response = tab.request.get(base + str(asset.relative_to(site)))
        assert response.ok and response.headers["content-type"].startswith(
            "image/svg+xml" if asset.suffix == ".svg" else "application/wasm"
        )
    loc = tab.locator
    source = loc("#source")

    def success():
        loc("#status .success").wait_for()

    def selection():
        return source.evaluate("e=>e.value.slice(e.selectionStart,e.selectionEnd)")

    def check(text):
        source.fill(text)
        source.press("Control+Enter")
        success()

    def repair_missing_semicolon(line, *, keyboard=False):
        issue = loc(".issue")
        expect(issue).to_have_count(1)
        result = json.loads(loc("#json").text_content())
        assert result["outcome"] == "rejected"
        (diagnostic,) = result["diagnostics"]
        assert diagnostic["code"] == "ILI-SYN-0008"
        assert diagnostic["message"] == "Missing ';' after attribute 'Name'."
        expect(issue).to_have_text(
            f"ERROR · ILI-SYN-0008 — {diagnostic['message']} Line {line}, col 32",
            use_inner_text=True,
        )
        text = source.input_value()
        offset = text.index("TEXT*100") + len("TEXT*100")
        span = diagnostic["range"]
        assert span["startOffset"] == span["endOffset"] == offset
        if keyboard:
            issue.press("Enter")
        else:
            issue.click()
        expect(source).to_be_focused()
        assert source.evaluate("e=>[e.selectionStart,e.selectionEnd]") == [offset, offset]
        tab.keyboard.type(";")
        assert source.input_value() == text[:offset] + ";" + text[offset:]
        loc("#compile").click()
        success()
        expect(issue).to_have_count(0)
        expect(loc("#structure")).to_contain_text("Name : ")
        expect(loc("#structure")).to_contain_text("Height : ")

    tab.goto(base + "tools/compiler/", wait_until="networkidle")
    assert not workers and not any(".wasm" in u for u, m in requests)
    tab.keyboard.press("/")
    loc("input.aa-Input:visible").fill("elevations")
    loc(".aa-Item").first.wait_for()
    tab.keyboard.press("ArrowDown")
    tab.keyboard.press("Enter")
    tab.wait_for_url("**/*html*#*")
    print("Search passed", flush=True)
    tab.goto(base)
    success()
    buildings = source.input_value()
    assert len(workers) == 1
    assert len([u for u, m in requests if u.endswith(".wasm")]) == 1
    for font in ["Recursive", "OpenMono"]:
        assert tab.evaluate(
            'name=>[...document.fonts].some(f=>f.family.includes(name) && f.status==="loaded")',
            font,
        )
    assert "Recursive" in loc("body").evaluate("el=>getComputedStyle(el).fontFamily")
    for heading in loc("main h1, main h2").all():
        expect(heading).to_have_css("font-weight", "700")
        assert "Recursive" in heading.evaluate("el=>getComputedStyle(el).fontFamily")
        assert '"CASL" 0' in heading.evaluate(
            "el=>getComputedStyle(el).fontVariationSettings"
        )
    title = loc(".navbar-title")
    expect(title).to_have_css("font-weight", "800")
    axes = []
    for setting in [0, 1]:
        title.evaluate(
            """(el,v)=>el.style.fontVariationSettings='"CASL" '+v""", setting
        )
        axes.append(title.screenshot())
    assert axes[0] != axes[1]
    title.evaluate("el=>el.style.removeProperty('font-variation-settings')")
    assert "0.34" in title.evaluate("el=>getComputedStyle(el).fontVariationSettings")
    loc("#example").select_option("find-error")
    repair_missing_semicolon(7)
    assert source.input_value() == buildings
    loc("[role=tab]").first.press("ArrowRight")
    loc(".entity").first.press("Enter")
    assert selection() == "Building"
    check(buildings.replace("500.00", "750.00"))
    loc("[role=tab]").first.press("ArrowRight")
    expect(loc("#structure")).to_contain_text("750.00")
    loc("[role=tab]").nth(1).press("ArrowRight")
    assert json.loads(loc("#json").text_content())["outcome"] == "succeeded"
    tab.once("dialog", lambda d: d.dismiss())
    loc("#example").select_option("minimal")
    assert "750.00" in source.input_value()
    loc("#full").click()
    tab.wait_for_url("**/playground/index.html")
    success()
    assert "750.00" in source.input_value()
    assert not tab.evaluate("sessionStorage.getItem('don-interlis-draft')")
    tab.reload()
    success()
    assert source.input_value() == buildings
    before = len(workers)
    loc("#example").select_option("minimal")
    success()
    expect(loc("#structure")).to_contain_text("No classes")
    for key in ["find-error", "minimal", "parcels"]:
        loc("#example").select_option(key)
    expect(loc("#filename")).to_have_text("Parcels.ili")
    success()
    parcels = source.input_value()
    check(
        parcels.replace("Name : TEXT*100;", "Name : TEXT*100;\n      City : TEXT*80;")
    )
    expect(loc("#structure")).to_contain_text("City : TEXT*80")
    loc("#reset").click()
    success()
    assert source.input_value() == parcels and len(workers) == before
    broken = (
        "!! Zürich Überprüfung privateMarker\n"
        + buildings.replace("TEXT*100;", "TEXT*100")
    ).replace("\n", "\r\n")
    with tab.expect_file_chooser() as chooser:
        loc("#open").press("Enter")
    chooser.value.set_files(
        {
            "name": "privateMarker.ili",
            "mimeType": "text/plain",
            "buffer": broken.encode(),
        }
    )
    repair_missing_semicolon(8, keyboard=True)
    with tab.expect_download() as download:
        loc("#save").press("Enter")
    saved = download.value
    assert saved.suggested_filename == "privateMarker.ili"
    saved.save_as(shots / "roundtrip.ili")
    loc("#file").set_input_files(shots / "roundtrip.ili")
    success()
    assert source.input_value() == (shots / "roundtrip.ili").read_text()
    for lesson, key in [
        ("first-model", "buildings"),
        ("compiler-error", "find-error"),
        ("parcel-model", "parcels"),
    ]:
        tab.goto(base + "field-guide/" + lesson + ".html")
        model = loc("pre[data-model]").inner_text().strip()
        tab.evaluate(
            """sessionStorage.setItem('don-interlis-draft', '{"text":"old"}')"""
        )
        loc("main a.primary").click()
        tab.wait_for_url("**/playground/index.html?example=" + key)
        for i in range(2):
            if i:
                tab.reload()
            if key == "find-error":
                repair_missing_semicolon(7)
                assert source.input_value() == buildings
            else:
                success()
                assert source.input_value().strip() == model
        tab.go_back()
        assert lesson in tab.url
    tab.goto(base + "playground/?example=unknown")
    success()
    assert source.input_value() == buildings and loc("#notice").inner_text()
    source.fill(
        'INTERLIS 2.4; MODEL M AT "x" VERSION "1" = '
        'DOMAIN Label=TEXT; Label=BOOLEAN; END M.'
    )
    loc("#compile").click()
    expect(loc(".issue .hint")).to_be_visible()
    (diagnostic,) = json.loads(loc("#json").text_content())["diagnostics"]
    assert diagnostic["code"] == "ILI-SEM-0010"
    expect(loc(".issue")).to_contain_text(diagnostic["message"])
    expect(loc(".issue .hint")).to_have_text(diagnostic["hint"])
    assert not errors, errors
    assert all(
        u.startswith(base) and "privateMarker" not in u and method == "GET"
        for u, method in requests
    )
    print("Compiler, fonts, files, lessons and network passed", flush=True)

    restricted = browser.new_page()
    restricted.add_init_script(
        "Object.defineProperty(window,'sessionStorage',{get(){throw Error()}})"
    )
    restricted.goto(base)
    restricted.locator("#full").click()
    expect(restricted.locator("#notice")).to_contain_text("Save your draft")
    restricted.close()

    # Delay a real response while the source is edited.
    def slow(route):
        from time import sleep

        sleep(0.3)
        route.continue_()

    delayed = browser.new_page()
    delayed.route("**/*.wasm", slow)
    delayed.goto(base + "playground/")
    delayed.locator("#status").get_by_text("Compiling locally…").wait_for()
    delayed.locator("#source").fill("!! changed")
    delayed.wait_for_load_state("networkidle")
    delayed.wait_for_timeout(500)
    expect(delayed.locator("#status")).to_contain_text("Edited")
    delayed.close()
    for asset in ["*.wasm", "worker.js"]:
        failed = browser.new_page()
        failed.route("**/" + asset, lambda r: r.abort())
        failed.goto(base + "playground/")
        failed.locator("#cli").wait_for(timeout=35000)
        failed.locator("#cli").click()
        expect(failed.locator("h1")).to_have_text("INTERLIS Compiler")
        failed.close()
    offline = browser.new_page(
        java_script_enabled=False, viewport={"width": 390, "height": 844}
    )
    offline.goto(base + "field-guide/first-model.html")
    expect(offline.locator("pre[data-model]")).to_be_visible()
    expect(offline.locator("#navbarCollapse")).to_be_visible()
    offline.close()
    print("Stale response, unavailable runtime and no JS passed", flush=True)

    views = {
        "home": "",
        "compiler": "tools/compiler/",
        "lesson": "field-guide/first-model.html",
        "playground": "playground/",
        "guide": "field-guide/",
    }
    for width in [320, 390, 768, 790, 791, 1024, 1440]:
        screen = browser.new_page(
            viewport={"width": width, "height": 844 if width < 700 else 960},
            device_scale_factor=2 if width == 1440 else 1,
        )
        screen.on("pageerror", lambda err: print(err, flush=True))
        screen.on("requestfailed", lambda r: print(r.url, r.failure, flush=True))
        for name, path in views.items():
            screen.goto(base + path, wait_until="networkidle")
            if name == "home":
                screen.evaluate(
                    """document.querySelector('#source').scrollIntoView({block:'center',behavior:'instant'})"""
                )
            if name in ("home", "playground"):
                expect(screen.locator("#status"), f"{name}: compiler").to_contain_text(
                    "Compilation succeeded", timeout=10000
                )
            screen.evaluate("window.scrollTo({top:0,behavior:'instant'})")
            screen.evaluate("document.fonts.ready")
            if name == "home":
                assert screen.locator(".navbar-toggler").is_visible() == (
                    width <= 790
                ), width
                if width in [390, 790]:
                    screen.locator(".navbar-toggler").press("Enter")
                    screen.locator("#navbarCollapse.show").wait_for(timeout=3000)
                    screen.locator(".navbar-toggler").press("Enter")
                    expect(screen.locator("#navbarCollapse")).to_be_hidden()
                    screen.locator(".navbar-toggler").blur()
            if name in ("home", "playground", "guide"):
                art = screen.locator(".art img").first
                assert art.evaluate("img=>img.naturalWidth===1536")
                assert art.is_visible() == (name != "playground" or width > 790)
            assert screen.evaluate(
                "document.documentElement.scrollWidth<=innerWidth"
            ), (width, name)
            if width in [390, 768, 1024, 1440]:
                screen.screenshot(path=shots / f"{name}-{width}.png", full_page=True)
        screen.close()
        print("Layout", width, flush=True)
    browser.close()
    # Use a disposable full Chromium profile for actual browser zoom.
    with tempfile.TemporaryDirectory() as directory:
        profile = Path(directory) / "Default"
        profile.mkdir()
        zoom = math.log(2) / math.log(1.2)
        (profile / "Preferences").write_text(
            json.dumps({"partition": {"default_zoom_level": {"x": zoom}}})
        )
        context = p.chromium.launch_persistent_context(
            directory,
            channel="chromium",
            no_viewport=True,
            args=["--window-size=1440,960"],
        )
        screen = context.pages[0]
        screen.on("pageerror", lambda err: print(err, flush=True))
        screen.on("requestfailed", lambda r: print(r.url, r.failure, flush=True))
        for name, path in views.items():
            screen.goto(base + path, wait_until="networkidle")
            assert screen.evaluate(
                "devicePixelRatio===2 && document.documentElement.scrollWidth<=innerWidth"
            )
            if name == "home":
                assert not screen.workers
                screen.locator("#source").scroll_into_view_if_needed()
                expect(screen.locator("#status"), f"{name}: compiler").to_contain_text(
                    "Compilation succeeded", timeout=10000
                )
                screen.evaluate("window.scrollTo({top:0,behavior:'instant'})")
            screen.screenshot(path=shots / f"{name}-zoom-200.png", full_page=True)
        context.close()
        print("200% zoom passed")
server.shutdown()
