const $ = (id) => document.getElementById(id);
const editor = $("source");
const select = $("example");
const full = !!document.querySelector(".play");
const files = new Map([
  ["buildings", "Buildings.ili"],
  ["parcels", "Parcels.ili"],
  ["minimal", "Minimal.ili"],
  ["find-error", "FindError.ili"],
]);
const transferKey = "don-interlis-draft";
let original = "",
  selected = "buildings",
  revision = 0;
let queue = Promise.resolve();

const tabs = [...document.querySelectorAll(".lab [role=tab]")];
function show(active) {
  for (const tab of tabs) {
    const chosen = tab === active;
    tab.setAttribute("aria-selected", chosen);
    tab.tabIndex = chosen ? 0 : -1;
    $(tab.getAttribute("aria-controls")).hidden = !chosen;
  }
}
tabs.forEach((tab, index) => {
  tab.onclick = () => show(tab);
  tab.onkeydown = (event) => {
    const next = {
      ArrowRight: (index + 1) % 3,
      ArrowLeft: (index + 2) % 3,
      Home: 0,
      End: 2,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      tabs[next].focus();
      show(tabs[next]);
    }
  };
});

function element(tag, text, cls) {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = cls;
  return node;
}

// Keep the native textarea responsible for selection, scrolling and keyboard input.
function syncScroll() {
  $("paint").scrollTop = $("numbers").scrollTop = editor.scrollTop;
  $("paint").scrollLeft = editor.scrollLeft;
}
editor.onscroll = syncScroll;
function paint() {
  const text = editor.value;
  const tokens =
    /!![^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|\b(?:INTERLIS|MODEL|END|AT|VERSION|TOPIC|CLASS|STRUCTURE|DOMAIN|ASSOCIATION|IMPORTS|EXTENDS|MANDATORY|TEXT|UNIQUE|OID|BOOLEAN)\b|\b\d+(?:\.\d+)?\b/g;
  const layer = document.createDocumentFragment();
  let last = 0;
  for (const match of text.matchAll(tokens)) {
    const word = match[0];
    const cls = /^["!\/]/.test(word)
      ? "literal"
      : /^\d/.test(word)
        ? "number"
        : "keyword";
    layer.append(text.slice(last, match.index), element("span", word, cls));
    last = match.index + word.length;
  }
  layer.append(text.slice(last) + "\n");
  $("paint").replaceChildren(layer);
  $("numbers").textContent =
    text
      .split("\n")
      .map((_, i) => i + 1)
      .join("\n") + "\n";
  syncScroll();
}
function locationLink(container, label, range, cls) {
  if (!range || range.source !== "memory:/model.ili") {
    container.append(element("div", label, cls));
    return;
  }
  const before = editor.value.slice(0, range.startOffset);
  const line = before.split("\n").length;
  const column = before.length - before.lastIndexOf("\n");
  const button = element("button", label, cls);
  button.append(
    element("small", "Line " + line + ", col " + column, "position"),
  );
  button.onclick = () => {
    editor.focus();
    editor.setSelectionRange(range.startOffset, range.endOffset);
    editor.scrollTop =
      (line - 1) * parseFloat(getComputedStyle(editor).lineHeight) -
      editor.clientHeight / 3;
    const measure = document.createRange();
    measure.selectNodeContents($("numbers").firstChild);
    measure.setEnd($("numbers").firstChild, 1);
    editor.scrollLeft =
      (column - 1) * measure.getBoundingClientRect().width -
      editor.clientWidth / 3;
    syncScroll();
  };
  container.append(button);
}
function diagnostic(d) {
  const args = Object.fromEntries(
    (d.arguments || []).map((a) => [a.name, a.value]),
  );
  if (d.messageKey === "diagnostic.syntax.unexpected") {
    return (
      "Unexpected " +
      args.actual +
      ". Expected " +
      args.expected +
      ". Check the preceding declaration."
    );
  }
  const description =
    d.message ||
    d.messageKey?.replace(/^diagnostic\./, "").replace(/[._]/g, " ") ||
    d.phase;
  return [
    description,
    ...Object.entries(args).map(([k, v]) => k + " = " + v),
  ].join(" · ");
}
function render({ result, diagram }, elapsed) {
  const ok = result.outcome === "succeeded";
  const count = result.diagnostics.length;
  const title = ok ? "✓ Compilation succeeded" : "⚠ Compilation failed";
  $("status").replaceChildren(
    element("strong", title, ok ? "success" : "failure"),
    element(
      "div",
      elapsed + " ms · " + count + " diagnostic" + (count === 1 ? "" : "s"),
      "metrics",
    ),
  );
  for (const d of result.diagnostics) {
    locationLink(
      $("diagnostics"),
      d.severity + " · " + d.code + " — " + diagnostic(d),
      d.range,
      "issue",
    );
  }
  $("json").textContent = JSON.stringify(result, null, 2);
  $("structure").textContent = !ok
    ? "Resolve the diagnostics and compile again."
    : !diagram
      ? "Compilation succeeded, but the structure is unavailable."
      : !diagram.nodes.length
        ? "No classes or domains in this model."
        : "";
  for (const node of diagram?.nodes || []) {
    locationLink(
      $("structure"),
      node.kind + " · " + node.canonicalName,
      node.anchor?.nameRange,
      "entity",
    );
    for (const group of node.compartments) {
      for (const m of group.members) {
        locationLink(
          $("structure"),
          [m.label, m.typeLabel].filter(Boolean).join(" : "),
          m.anchor?.nameRange,
          "member",
        );
      }
    }
  }
}
function clear(message) {
  revision++;
  show(tabs[0]);
  $("status").textContent = message;
  $("diagnostics").replaceChildren();
  $("json").textContent = $("structure").textContent = "No current result.";
  $("cli").hidden = true;
}
function run() {
  observer?.disconnect();
  clear("Compiling locally…");
  const ticket = revision;
  const text = editor.value;
  queue = queue.then(async () => {
    if (ticket !== revision) return;
    try {
      const start = performance.now();
      const { compile } = await import("./compiler.js");
      const response = await compile(text);
      if (ticket === revision)
        render(response, Math.round(performance.now() - start));
    } catch {
      if (ticket !== revision) return;
      clear(
        "⚠ Compiler unavailable. Check browser support for WebAssembly GC, worker permissions and the local runtime files.",
      );
      $("cli").hidden = false;
    }
  });
}
editor.oninput = () => {
  select.value = selected;
  observer?.disconnect();
  clear("Edited · Compile to refresh results.");
  paint();
};
editor.onkeydown = (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    run();
  }
};
$("compile").onclick = run;
const observer = full
  ? null
  : new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) run();
      },
      { rootMargin: "160px" },
    );

function setSource(id, name, text, initial = false) {
  selected = select.value = id;
  $("filename").textContent = name;
  editor.value = text;
  original = editor.value;
  editor.setSelectionRange(0, 0);
  editor.scrollTop = editor.scrollLeft = 0;
  paint();
  if (initial && observer) observer.observe(editor);
  else run();
}
function mayReplace() {
  return (
    editor.value === original ||
    confirm("Discard your edits? Cancel to save the file first.")
  );
}
async function load(id, file, initial = false) {
  if (!mayReplace()) {
    select.value = selected;
    return;
  }
  clear("Loading source…");
  const ticket = revision;
  const name = file ? file.name : files.get(id);
  try {
    let text;
    if (file) text = await file.text();
    else {
      const response = await fetch(
        new URL("../examples/" + name, import.meta.url),
      );
      if (!response.ok) throw Error();
      text = await response.text();
    }
    if (ticket === revision) setSource(id, name, text, initial);
  } catch {
    if (ticket === revision)
      clear(
        "⚠ Could not read the model. Open a UTF-8 .ili file or choose another example.",
      );
  } finally {
    if (select.value === id) select.value = selected;
  }
}
select.onchange = () => load(select.value);
$("reset").onclick = () =>
  setSource(selected, $("filename").textContent, original);
$("open").onclick = () => $("file").click();
$("file").onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  if (!/\.ili$/i.test(file.name)) {
    $("notice").textContent =
      "Choose an INTERLIS model with the .ili extension.";
    return;
  }
  $("notice").textContent = "";
  load("local", file);
};
$("save").onclick = () => {
  const link = document.createElement("a");
  link.download = $("filename").textContent || "Model.ili";
  link.href = URL.createObjectURL(
    new Blob([editor.value], { type: "text/plain;charset=utf-8" }),
  );
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
$("full").onclick = (e) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  try {
    sessionStorage.setItem(
      transferKey,
      JSON.stringify({ text: editor.value, name: $("filename").textContent }),
    );
  } catch {
    e.preventDefault();
    $("notice").textContent =
      "Storage unavailable. Save your draft, then use Playground in the navigation and Open .ili.";
  }
};
function start() {
  const id = full ? new URLSearchParams(location.search).get("example") : null;
  if (full) {
    try {
      const data = sessionStorage.getItem(transferKey);
      sessionStorage.removeItem(transferKey);
      if (id === null && data) {
        const draft = JSON.parse(data);
        setSource("local", draft.name, draft.text);
        return;
      }
    } catch {
      /* Storage is optional for direct visits. */
    }
  }
  if (id !== null && !files.has(id))
    $("notice").textContent = "Unknown example. Showing Buildings.";
  load(files.has(id) ? id : "buildings", null, true);
}
start();
