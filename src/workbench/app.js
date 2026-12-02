const el = id => document.getElementById(id);
const address = ({ sheet, edition, component }) => `${sheet}/${edition}/${component}`;
const svgNS = "http://www.w3.org/2000/svg";

let workspace;
let candidate;
let current;
let previous;
let selected;
let busy = false;
let loadToken = 0;
let hitToken = 0;
let hidden = new Set();
const blockerLabel = {
  review: "Review required",
  clash: "Unresolved clash",
  "missing-reference": "Missing reference",
  "inactive-reference": "Reference edition outside candidate",
  "reference-cycle": "Reference cycle"
};

function node(tag, text) {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
}

function say(message, error = false) {
  const status = el("status");
  status.textContent = message;
  status.classList.toggle("error", error);
}

async function request(path, body) {
  const response = await fetch(path, body === undefined ? undefined : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Request failed");
  return result;
}

function updateButtons() {
  el("sheet").disabled = busy || !workspace;
  el("edition").disabled = busy || !workspace;
  const displayed = current && current.sheet === el("sheet").value && current.edition === el("edition").value;
  const active = displayed && workspace?.active[current.sheet] === current.edition;
  el("reload").disabled = busy;
  el("import-file").disabled = busy || !workspace;
  el("activate").disabled = busy || !displayed || active;
  el("save-review").disabled = busy || !active || !selected;
  el("issue").disabled = busy || !candidate?.canIssue;
  for (const button of el("clashes").querySelectorAll("button")) button.disabled = busy;
}

async function write(command, body, message, onSaved) {
  if (busy || !workspace) return;
  busy = true;
  updateButtons();
  try {
    const result = await request(`/api/${command}`, { ...body, generation: workspace.generation });
    onSaved?.(result);
    await refresh();
    say(typeof message === "function" ? message(result) : message);
  } catch (error) {
    say(error.message, true);
  } finally {
    busy = false;
    updateButtons();
  }
}

function drawShape(target, part, color, isSelected, ghost) {
  const polygon = document.createElementNS(svgNS, "polygon");
  polygon.setAttribute("points", part.siteOutline.map(point => point.join(",")).join(" "));
  polygon.setAttribute("stroke", color);
  polygon.setAttribute("fill", ghost ? "none" : `${color}42`);
  if (isSelected) polygon.setAttribute("data-selected", "");
  const title = document.createElementNS(svgNS, "title");
  title.textContent = part.label;
  polygon.append(title);
  target.append(polygon);
}

function renderPlan() {
  const currentGroup = el("parts");
  const priorGroup = el("prior");
  const controlGroup = el("controls");
  currentGroup.replaceChildren();
  priorGroup.replaceChildren();
  controlGroup.replaceChildren();
  const componentMenu = el("visible-component");
  componentMenu.replaceChildren(new Option("Choose a component", ""));
  if (!current) return;

  const compare = el("overlay").checked && previous;
  const partPoints = [current, ...(compare ? [previous] : [])].flatMap(drawing => drawing.parts.flatMap(part => part.siteOutline));
  const controlPoints = (current.registration?.residuals ?? []).flatMap(check => [check.site, check.fitted]);
  const points = [...partPoints, ...controlPoints];
  const [left, top, width, height] = points.length ? bounds(points) : [0, 0, 200, 130];
  el("plan").setAttribute("viewBox", [left, top, width, height].join(" "));
  for (const [name, value] of Object.entries({ x: left, y: top, width, height })) {
    el("grid-plane").setAttribute(name, value);
  }
  for (const layer of current.layers) {
    if (hidden.has(layer.id)) continue;
    if (compare) for (const part of previous.parts.filter(item => item.layer === layer.id)) {
      drawShape(priorGroup, part, "#c2d3d8", false, true);
    }
    for (const part of current.parts.filter(item => item.layer === layer.id)) {
      drawShape(currentGroup, part, layer.color, selected?.id === part.id, false);
      componentMenu.add(new Option(part.label, part.id));
    }
  }
  componentMenu.value = selected?.id ?? "";
  renderControls(controlGroup);
}

function svgElement(tag, attributes = {}) {
  const item = document.createElementNS(svgNS, tag);
  for (const [name, value] of Object.entries(attributes)) item.setAttribute(name, value);
  return item;
}

function controlLabel(x, y, text, bad) {
  const label = svgElement("text", { x, y, class: `control-label${bad ? " bad-label" : " ok-label"}` });
  label.textContent = text;
  return label;
}

/**
 * Draw survey controls in site coordinates. Consistent controls get a small
 * marker; the single excluded misaligned point gets its measured position as
 * a red diamond, its fitted position as a hollow marker, a deviation connector
 * and a label carrying the measured deviation.
 */
function renderControls(group) {
  const report = current?.registration;
  if (!current || !report) return;
  for (const check of report.residuals) {
    const [fx, fy] = check.fitted;
    const [sx, sy] = check.site;
    if (!check.consistent) {
      group.append(svgElement("line", {
        x1: fx, y1: fy, x2: sx, y2: sy, class: "control-deviation"
      }));
      const expected = svgElement("circle", { cx: fx, cy: fy, r: 2.6, class: "control-expected" });
      expected.append(Object.assign(document.createElementNS(svgNS, "title"), { textContent: `${check.name}: expected registration position` }));
      group.append(expected);
      const radius = 3.4;
      const measured = svgElement("polygon", {
        points: `${sx},${sy - radius} ${sx + radius},${sy} ${sx},${sy + radius} ${sx - radius},${sy}`,
        class: "control-bad"
      });
      measured.append(Object.assign(document.createElementNS(svgNS, "title"), {
        textContent: `${check.name} misaligned: deviation ${check.deviation.toFixed(3)} site units`
      }));
      group.append(measured);
      group.append(controlLabel(sx + 4.5, sy - 4.5, `${check.name} 失准 Δ${check.deviation.toFixed(2)}`, true));
    } else {
      const marker = svgElement("circle", { cx: sx, cy: sy, r: 1.8, class: "control-ok" });
      marker.append(Object.assign(document.createElementNS(svgNS, "title"), {
        textContent: `${check.name}: control agrees (residual ${check.residual.toFixed(4)})`
      }));
      group.append(marker);
      group.append(controlLabel(sx + 2.6, sy - 2.6, check.name, false));
    }
  }
}

function formatNumber(value) {
  return Number(value).toFixed(2);
}

/** Reviewer-facing registration decision, misaligned point and deviation basis. */
function renderRegistration() {
  const box = el("registration");
  box.replaceChildren();
  if (!current) {
    box.append(node("p", "Load an edition to inspect its control points and deviations."));
    return;
  }
  const report = current.registration;
  if (!report) {
    box.append(node("p", "Registration report unavailable for this edition."));
    return;
  }
  const excluded = report.excluded ?? [];
  const status = node("p", excluded.length
    ? `Import accepted with ${excluded.length} misaligned control${excluded.length === 1 ? "" : "s"} excluded. The remaining ${report.basis.consensusCount} controls uniquely determine the consistent registration.`
    : `All ${report.controlCount} control points agree within ${report.tolerance} site units; no exclusion.`);
  status.className = `reg-status ${excluded.length ? "warn" : "ok"}`;
  box.append(status);

  for (const bad of excluded) {
    const card = node("div");
    card.className = "reg-bad";
    card.append(node("strong", `${bad.name} — misaligned control (失准点)`));
    card.append(node("p", `Measured site: (${formatNumber(bad.site[0])}, ${formatNumber(bad.site[1])})`));
    card.append(node("p", `Fitted position: (${formatNumber(bad.fitted[0])}, ${formatNumber(bad.fitted[1])})`));
    const deviation = node("p", `Deviation: ${bad.deviation.toFixed(3)} site units (consistency tolerance ${report.tolerance})`);
    deviation.className = "reg-deviation";
    card.append(deviation);
    card.append(node("p", "This point was excluded from the fit; the edition is registered on the unique consensus of the remaining controls and the decision is frozen into the release package."));
    box.append(card);
  }

  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = "Check basis (校核依据)";
  details.append(summary);
  const basisList = document.createElement("ul");
  basisList.append(node("li", `Method: ${report.basis.method} · tolerance ${report.basis.tolerance} site units`));
  basisList.append(node("li", `Determining pair: ${report.basis.determiningPair.join(" → ")}`));
  basisList.append(node("li", `Consensus controls (${report.basis.consensusCount}): ${report.basis.consensus.join(", ") || "—"}`));
  basisList.append(node("li", `Distinct consensus schemes scored: ${report.basis.candidates.length} · unique: ${report.basis.uniqueConsensus ? "yes" : "no"}`));
  details.append(basisList);

  const table = document.createElement("table");
  const head = document.createElement("thead");
  head.append(document.createElement("tr"));
  for (const heading of ["Control", "Measured site", "Fitted site", "Deviation", "Status"]) {
    const th = document.createElement("th");
    th.textContent = heading;
    head.lastElementChild.append(th);
  }
  table.append(head);
  const body = document.createElement("tbody");
  for (const check of report.residuals) {
    const row = document.createElement("tr");
    row.append(node("td", check.name));
    row.append(node("td", `(${formatNumber(check.site[0])}, ${formatNumber(check.site[1])})`));
    row.append(node("td", `(${formatNumber(check.fitted[0])}, ${formatNumber(check.fitted[1])})`));
    const deviationCell = node("td", check.deviation.toFixed(3));
    deviationCell.className = "num";
    row.append(deviationCell);
    row.append(node("td", check.consistent ? "consistent" : "misaligned · excluded"));
    body.append(row);
  }
  table.append(body);
  details.append(table);
  box.append(details);
}

function bounds(points) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [x, y] of points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  const margin = Math.max(1, Math.max(right - left, bottom - top) * .08);
  return [left - margin, top - margin, right - left + 2 * margin, bottom - top + 2 * margin];
}

function renderComponent() {
  const detail = el("component");
  detail.replaceChildren();
  if (!current || !selected) {
    detail.textContent = "Select a component on the plan.";
  } else {
    const { sheet, edition } = current;
    const ref = { sheet, edition, component: selected.id };
    const row = candidate?.rows.find(item => address(item.target) === address(ref));
    detail.append(node("strong", selected.label), node("p", `${address(ref)} · ${selected.layer}`));
    const basis = row?.review;
    detail.append(node("p", basis
      ? `${basis.decision} · source ${address(basis.target)} #${basis.serial} · ${basis.note}`
      : workspace.active[sheet] === edition ? "Awaiting review" : "Edition outside the release candidate"));
    for (const link of selected.refs) detail.append(node("p", `Reference ${address(link)}`));
    const fingerprint = node("small", `Geometry ${selected.fingerprint}`);
    fingerprint.className = "muted";
    detail.append(fingerprint);
  }
  updateButtons();
}

function renderLayers() {
  const layers = el("layers");
  layers.replaceChildren();
  for (const layer of current.layers) {
    const label = node("label", layer.label);
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !hidden.has(layer.id);
    label.prepend(box, " ");
    box.addEventListener("change", () => {
      hitToken++;
      if (box.checked) hidden.delete(layer.id);
      else hidden.add(layer.id);
      if (selected?.layer === layer.id && !box.checked) selected = undefined;
      renderPlan();
      renderComponent();
    });
    layers.append(label);
  }
}

async function loadDrawing(restoreComponent, token = ++loadToken) {
  hitToken++;
  const query = new URLSearchParams({ sheet: el("sheet").value, edition: el("edition").value });
  const result = await request(`/api/drawing?${query}`);
  if (token !== loadToken) return;
  hitToken++;
  const changed = !current || current.sheet !== result.drawing.sheet || current.edition !== result.drawing.edition;
  if (changed) {
    hidden = new Set();
    el("review").elements.note.value = "";
  }
  ({ drawing: current, previous } = result);
  selected = current.parts.find(part => part.id === restoreComponent && !hidden.has(part.layer));
  renderLayers();
  renderPlan();
  renderComponent();
  renderRegistration();
}

function renderEditions(preferred) {
  const entries = workspace.catalog.filter(drawing => drawing.sheet === el("sheet").value);
  el("edition").replaceChildren(...entries.map(drawing => {
    const excludedCount = drawing.registration?.excluded?.length ?? 0;
    const label = excludedCount ? `${drawing.edition} · ${excludedCount} misaligned control excluded` : drawing.edition;
    return new Option(label, drawing.edition);
  }));
  el("edition").value = preferred && entries.some(entry => entry.edition === preferred)
    ? preferred : workspace.active[el("sheet").value] ?? entries.at(-1)?.edition ?? "";
}

function renderCandidate() {
  el("candidate").textContent = candidate.selected.map(item => `${item.sheet}/${item.edition}`).join(" · ");
  el("blockers").replaceChildren(...candidate.blockers.map(item =>
    node("li", `${blockerLabel[item.kind]} · ${item.path.join(" → ")}`)));
  const list = el("clashes");
  list.replaceChildren();
  for (const clash of candidate.clashes) {
    const row = node("div", clash.ends.map(address).join(" ↔ "));
    row.className = "clash";
    if (clash.resolution) {
      row.append(node("p", clash.resolution.note));
    } else {
      const form = document.createElement("form");
      const input = document.createElement("input");
      input.required = true;
      input.maxLength = 1000;
      input.setAttribute("aria-label", "Clash resolution note");
      const button = node("button", "Record resolution");
      form.append(input, button);
      form.addEventListener("submit", event => {
        event.preventDefault();
        void write("resolve", { clash: clash.id, note: input.value }, "Clash resolution recorded.");
      });
      row.append(form);
    }
    list.append(row);
  }
  updateButtons();
}

function renderArchive() {
  el("archive").replaceChildren(...workspace.packages.map(record => {
    const item = node("li", record.sheets.join(" · "));
    const detail = node("small", `${record.issuedAt} · ${record.id.slice(0, 12)}`);
    const path = `/api/releases/${record.id}`;
    const download = node("a", "Download");
    download.href = path;
    const inspect = node("button", "Evidence");
    inspect.addEventListener("click", async () => {
      try {
        const [rows, packageRecord] = await Promise.all([request(`${path}/evidence`), request(path)]);
        const list = document.createElement("ul");
        for (const row of rows) {
          const refs = row.references.length ? ` · references ${row.references.join(", ")}` : "";
          list.append(node("li", `${row.at} · source ${row.basis ?? "unavailable"}${refs}`));
        }
        const panel = el("evidence");
        panel.replaceChildren(node("h3", `Evidence · ${record.id.slice(0, 12)}`), list);
        const registrations = packageRecord.registrations ?? packageRecord.controlRegistrations ?? [];
        const exclusionItems = [];
        for (const registration of registrations) {
          for (const bad of registration.excluded ?? registration.misaligned ?? []) {
            const pair = registration.basis?.determiningPair?.join(" → ") ?? "—";
            const consensus = registration.basis?.consensus?.join(", ") ?? "";
            exclusionItems.append(node("li",
              `${registration.sheet}/${registration.edition}: excluded ${bad.name} · deviation ${bad.deviation.toFixed(3)} site units · pair ${pair} · consensus ${consensus}`));
          }
        }
        if (exclusionItems.length) {
          const exclusionList = document.createElement("ul");
          exclusionList.replaceChildren(...exclusionItems);
          panel.append(node("h3", "Control exclusions in package (控制点排除依据)"), exclusionList);
        }
      } catch (error) {
        say(error.message, true);
      }
    });
    item.append(document.createElement("br"), detail, document.createElement("br"), download, inspect);
    return item;
  }));
}

async function refresh() {
  const token = ++loadToken;
  const [next, preview] = await Promise.all([request("/api/workspace"), request("/api/preview")]);
  if (token !== loadToken) return;
  if (next.generation !== preview.generation) throw new Error("Workspace changed during reload. Reload again.");
  const sheet = el("sheet").value;
  const edition = el("edition").value;
  const part = selected?.id;
  workspace = next;
  candidate = preview;
  const sheets = new Map(next.catalog.map(item => [item.sheet, `${item.sheet} · ${item.discipline}`]));
  el("sheet").replaceChildren(...[...sheets].map(([id, label]) => new Option(label, id)));
  if (sheets.has(sheet)) el("sheet").value = sheet;
  renderEditions(edition);
  renderCandidate();
  renderArchive();
  await loadDrawing(part, token);
}

el("plan").addEventListener("click", async event => {
  if (!current) return;
  const token = ++hitToken;
  const { sheet, edition, layers } = current;
  const transform = el("plan").getScreenCTM();
  if (!transform) return;
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse());
  const query = new URLSearchParams({ sheet, edition, x: point.x, y: point.y });
  for (const layer of layers) if (!hidden.has(layer.id)) query.append("layer", layer.id);
  try {
    const result = await request(`/api/hit?${query}`);
    if (token !== hitToken) return;
    selected = result.parts[0];
    renderPlan();
    renderComponent();
  } catch (error) {
    if (token === hitToken) say(error.message, true);
  }
});

const report = error => say(error.message, true);
el("sheet").addEventListener("change", () => { renderEditions(); updateButtons(); void loadDrawing().catch(report); });
el("edition").addEventListener("change", () => { updateButtons(); void loadDrawing().catch(report); });
el("overlay").addEventListener("change", renderPlan);
el("visible-component").addEventListener("change", event => {
  hitToken++;
  selected = current?.parts.find(part => part.id === event.target.value);
  renderPlan();
  renderComponent();
});
el("reload").addEventListener("click", () => { void refresh().then(() => say("Workspace reloaded.")).catch(report); });
el("activate").addEventListener("click", () => {
  if (current) void write("select", { sheet: current.sheet, edition: current.edition }, "Release candidate updated.");
});
el("review").addEventListener("submit", event => {
  event.preventDefault();
  if (!selected || !current) return;
  const { sheet, edition } = current;
  const form = new FormData(event.currentTarget);
  void write("review", {
    target: { sheet, edition, component: selected.id }, fingerprint: selected.fingerprint,
    decision: form.get("decision"), note: form.get("note")
  }, "Conclusion recorded.", () => { el("review").elements.note.value = ""; });
});
el("issue").addEventListener("click", () => { void write("issue", {}, "Review package issued."); });
el("import-file").addEventListener("change", async event => {
  const [file] = event.target.files;
  if (!file) return;
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error("Plan payload exceeds 2 MiB");
    const drawing = JSON.parse(await file.text());
    await write("import", { drawing }, result => {
      const excluded = result.import?.registration?.excluded ?? [];
      if (excluded.length) {
        const detail = excluded.map(item => `${item.name} Δ${item.deviation.toFixed(2)}`).join(", ");
        return `Edition loaded with ${excluded.length} misaligned control excluded (${detail}). Open its sheet and edition to inspect the deviation and check basis.`;
      }
      return "Edition loaded. Select its sheet and edition to inspect it.";
    });
  } catch (error) {
    report(error);
  } finally {
    el("import-file").value = "";
  }
});
updateButtons();
void refresh().catch(report);
