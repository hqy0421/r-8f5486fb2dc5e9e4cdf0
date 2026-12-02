import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/server/http.ts";
import { compile, digest } from "../src/drawings/catalog.ts";
import type { EditionInput } from "../src/drawings/catalog.ts";
import { transform } from "../src/geometry/plan.ts";
import { planRegistration, RegistrationAmbiguityError } from "../src/geometry/registration.ts";
import { Store } from "../src/server/store.ts";
import type { Seed } from "../src/server/store.ts";
import type { Workspace } from "../src/server/store.ts";
import { prepare } from "../src/release/package.ts";

const seed: Seed = JSON.parse(await readFile(new URL("../fixtures/north-hall.json", import.meta.url), "utf8"));
const r2Input = seed.drawings.find(drawing => drawing.sheet === "A101" && drawing.edition === "r2")!;
const r2 = compile(r2Input);

/** Clone A101 r2 as a new edition with one extra survey checkpoint G4 that is misaligned. */
function outlierA101Edition(edition: string, shift: [number, number] = [6, -3], badName = "G4", prependBad = false): EditionInput {
  const input = structuredClone(r2Input);
  input.edition = edition;
  const trueSite = transform(r2.matrix, [50, 100]);
  const bad = { name: badName, local: [50, 100] as [number, number], site: [trueSite[0] + shift[0], trueSite[1] + shift[1]] as [number, number] };
  if (prependBad) input.controls = [bad, ...input.controls];
  else input.controls.push(bad);
  return input;
}

function minimalEdition(controls: EditionInput["controls"], edition = "c2"): EditionInput {
  return {
    sheet: "TST",
    edition,
    title: "Minimal registration sheet",
    discipline: "ARC",
    controls,
    layers: [{ id: "walls", label: "Walls", color: "#65d4cf" }],
    parts: [{
      id: "wall", label: "Test wall", layer: "walls", occupancy: true, refs: [],
      outline: [[10, 10], [40, 10], [40, 20], [10, 20]]
    }]
  };
}

const minimalSeed: Seed = {
  drawings: [minimalEdition([
    { name: "G1", local: [0, 0], site: [0, 0] },
    { name: "G2", local: [100, 0], site: [100, 0] },
    { name: "G3", local: [0, 100], site: [0, 100] }
  ], "c1")],
  active: { TST: "c1" },
  accepted: [{ sheet: "TST", edition: "c1", component: "wall" }]
};

test("four controls with one misaligned point import with the exclusion and exact deviation basis", () => {
  const drawing = compile(outlierA101Edition("r3"));
  const report = drawing.registration;
  assert.equal(report.status, "single-misaligned-excluded");
  assert.equal(report.excluded.length, 1);
  const [bad] = report.excluded;
  assert.equal(bad.name, "G4");
  assert.equal(bad.excluded, true);
  assert.equal(bad.reason, "out-of-tolerance");
  assert.ok(Math.abs(bad.deviation - Math.hypot(6, 3)) < 1e-9, `deviation ${bad.deviation}`);
  assert.ok(Math.abs(bad.residual - bad.deviation) < 1e-12);
  // The consensus matrix is exactly the matrix the good G1/G2 pair defines,
  // so compiled geometry and fingerprints stay identical to the clean r2.
  assert.deepEqual(drawing.matrix, r2.matrix);
  assert.equal(drawing.parts.find(part => part.id === "wall-n")!.fingerprint,
    r2.parts.find(part => part.id === "wall-n")!.fingerprint);
  assert.deepEqual(report.basis.determiningPair, ["G1", "G2"]);
  assert.deepEqual(report.basis.consensus, ["G1", "G2", "G3"]);
  assert.equal(report.basis.consensusCount, 3);
  assert.equal(report.basis.uniqueConsensus, true);
  assert.equal(report.tolerance, 0.001);
  // Every control carries a check row the reviewer can inspect.
  assert.deepEqual(report.residuals.map(check => check.name), ["G1", "G2", "G3", "G4"]);
  assert.ok(report.residuals.filter(check => check.consistent).length === 3);
  assert.match(report.decision, /G4/);
  assert.equal(drawing.controlReport.decision, report.decision);
});

test("the misaligned point is detected regardless of its position in the upload order", () => {
  const drawing = compile(outlierA101Edition("r4", [9, 2], "GB", true));
  const report = drawing.registration;
  assert.equal(report.status, "single-misaligned-excluded");
  assert.equal(report.excluded[0].name, "GB");
  assert.ok(Math.abs(report.excluded[0].deviation - Math.hypot(9, 2)) < 1e-9);
  assert.deepEqual(report.basis.determiningPair, ["G1", "G2"]);
  assert.deepEqual(drawing.matrix, r2.matrix);
  assert.equal(drawing.parts.find(part => part.id === "core")!.fingerprint,
    r2.parts.find(part => part.id === "core")!.fingerprint);
});

test("four mutually consistent controls use the strict registration with no exclusion", () => {
  const input = structuredClone(r2Input);
  input.edition = "r3";
  // r2's frame is a rotated similarity; the extra checkpoint must use its true site position.
  const extraLocal: [number, number] = [100, 65];
  const extraSite = transform(r2.matrix, extraLocal);
  input.controls.push({ name: "G4", local: extraLocal, site: [extraSite[0], extraSite[1]] });
  const drawing = compile(input);
  assert.equal(drawing.registration.status, "all-consistent");
  assert.equal(drawing.registration.excluded.length, 0);
  assert.equal(drawing.registration.misaligned.length, 0);
  assert.deepEqual(drawing.matrix, r2.matrix);
  assert.ok(drawing.registration.residuals.every(check => check.consistent));
});

test("three controls with one inconsistent point keep the baseline strict error", () => {
  const input = minimalEdition([
    { name: "G1", local: [0, 0], site: [0, 0] },
    { name: "G2", local: [200, 0], site: [200, 0] },
    { name: "G3", local: [0, 130], site: [1, 130] }
  ]);
  assert.throws(() => compile(input), /Survey control G3 is inconsistent/);
  assert.throws(() => planRegistration(input.controls), /Survey control G3 is inconsistent/);
});

test("competing or unreconcilable controls throw a typed ambiguity error and import nothing", () => {
  // Four controls where two points contradict the frame: no unique n-1 consensus.
  const ambiguous = minimalEdition([
    { name: "C1", local: [0, 0], site: [0, 0] },
    { name: "C2", local: [100, 0], site: [100, 0] },
    { name: "C3", local: [0, 100], site: [500, 500] },
    { name: "C4", local: [100, 100], site: [999, 999] }
  ], "bad");
  let thrown: unknown;
  try {
    compile(ambiguous);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown instanceof RegistrationAmbiguityError, `expected RegistrationAmbiguityError, got ${String(thrown)}`);
  const error = thrown as RegistrationAmbiguityError;
  assert.equal(error.registrationCode, "COMPETING_REGISTRATION");
  assert.match(error.message, /[Cc]ompeting/);
  assert.ok(error.candidates.length > 0);

  // Five controls with two misaligned checkpoints likewise cannot pick one exclusion.
  const twoBad = outlierA101Edition("r9", [40, 0]);
  twoBad.controls.push({
    name: "G5", local: [70, 80],
    site: [transform(r2.matrix, [70, 80])[0] - 30, transform(r2.matrix, [70, 80])[1] + 12]
  });
  assert.throws(() => compile(twoBad), RegistrationAmbiguityError);
});

test("HTTP import of a competing upload is rejected and the original candidate is retained", async t => {
  const folder = await mkdtemp(join(tmpdir(), "sheetverdict-reg-"));
  const file = join(folder, "workspace.json");
  const app = createApp(file);
  await new Promise<void>(resolve => app.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => app.close(error => (error ? reject(error) : resolve())));
    await rm(folder, { recursive: true, force: true });
  });
  const bound = app.address();
  assert.ok(bound && typeof bound === "object");
  const origin = `http://127.0.0.1:${bound.port}`;
  const get = (path: string) => fetch(origin + path).then(response => response.json());
  const post = (path: string, body: object) => fetch(origin + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });

  const before = await get("/api/workspace");
  assert.equal(before.catalog.length, seed.drawings.length);
  const ambiguous = outlierA101Edition("r9", [40, 0]);
  ambiguous.controls.push({
    name: "G5", local: [70, 80],
    site: [transform(r2.matrix, [70, 80])[0] - 30, transform(r2.matrix, [70, 80])[1] + 12]
  });
  const response = await post("/api/import", { generation: before.generation, drawing: ambiguous });
  assert.equal(response.status, 400);
  const failure = await response.json() as { error: string };
  assert.match(failure.error, /[Cc]ompeting/);

  const after = await get("/api/workspace");
  assert.equal(after.catalog.length, seed.drawings.length, "no new catalog entry on competing schemes");
  assert.equal(after.generation, before.generation, "generation must not advance on failed import");
  assert.equal(after.active.A101, "r2", "the original release candidate stays selected");
  assert.ok(!after.catalog.some((item: { edition: string }) => item.edition === "r9"));
});

test("accepted outlier import exposes the misaligned point and deviation and preserves inheritance", async t => {
  const folder = await mkdtemp(join(tmpdir(), "sheetverdict-ok-"));
  const file = join(folder, "workspace.json");
  const app = createApp(file);
  await new Promise<void>(resolve => app.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise<void>((resolve, reject) => app.close(error => (error ? reject(error) : resolve())));
    await rm(folder, { recursive: true, force: true });
  });
  const bound = app.address();
  assert.ok(bound && typeof bound === "object");
  const origin = `http://127.0.0.1:${bound.port}`;
  const get = (path: string) => fetch(origin + path).then(response => response.json());
  const post = (path: string, body: object) => fetch(origin + path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  let generation = (await get("/api/workspace")).generation;

  const imported = outlierA101Edition("r3");
  const importResponse = await post("/api/import", { generation, drawing: imported });
  assert.equal(importResponse.status, 200);
  const importResult = await importResponse.json() as {
    generation: number;
    import: { registration: { status: string; excluded: { name: string; deviation: number }[] } };
  };
  generation = importResult.generation;
  assert.equal(importResult.import.registration.status, "single-misaligned-excluded");
  assert.equal(importResult.import.registration.excluded[0].name, "G4");
  assert.ok(Math.abs(importResult.import.registration.excluded[0].deviation - Math.hypot(6, 3)) < 1e-9);

  // The drawing endpoint returns the full report with every check.
  const drawingResponse = await get("/api/drawing?sheet=A101&edition=r3") as {
    drawing: {
      matrix: unknown;
      registration: ReturnType<typeof planRegistration>;
      parts: { id: string; fingerprint: string }[];
    };
  };
  const report = drawingResponse.drawing.registration;
  assert.equal(report.excluded[0].name, "G4");
  assert.ok(Math.abs(report.excluded[0].deviation - Math.hypot(6, 3)) < 1e-9);
  assert.deepEqual(drawingResponse.drawing.matrix, r2.matrix);
  assert.equal(drawingResponse.drawing.parts.find(part => part.id === "wall-n")!.fingerprint,
    r2.parts.find(part => part.id === "wall-n")!.fingerprint);

  // Workspace catalog summary carries the exclusion for the edition picker.
  const workspace = await get("/api/workspace") as {
    catalog: { sheet: string; edition: string; registration: { excluded: { name: string; deviation: number }[] } | null }[];
  };
  const summary = workspace.catalog.find(item => item.sheet === "A101" && item.edition === "r3")!;
  assert.ok(summary.registration);
  assert.equal(summary.registration!.excluded[0].name, "G4");

  // Use the verified edition for release.
  const selectResponse = await post("/api/select", { generation, sheet: "A101", edition: "r3" });
  assert.equal(selectResponse.status, 200);
  generation = (await selectResponse.json() as { generation: number }).generation;

  const preview = await get("/api/preview") as {
    blockers: { kind: string; at: string }[];
    rows: { target: { sheet: string; edition: string; component: string }; review?: { target: { edition: string } } }[];
  };
  // Stable-position components keep inheriting the existing accepted basis:
  // only the two split service-core halves need new conclusions.
  const reviewBlockers = preview.blockers.filter(blocker => blocker.kind === "review").map(blocker => blocker.at).sort();
  assert.deepEqual(reviewBlockers, ["A101/r3/core", "A101/r3/core-e"]);
  const wallRow = preview.rows.find(row => row.target.component === "wall-n" && row.target.edition === "r3")!;
  assert.equal(wallRow.review?.target.edition, "r1");
});

test("issued package carries the exclusion decision and check basis and stays verifiable on reopen", async t => {
  const folder = await mkdtemp(join(tmpdir(), "sheetverdict-pkg-"));
  const file = join(folder, "workspace.json");
  t.after(() => rm(folder, { recursive: true, force: true }));

  const store = new Store(file, minimalSeed);
  let generation = store.snapshot().generation;
  const outlier = minimalEdition([
    { name: "G1", local: [0, 0], site: [0, 0] },
    { name: "G2", local: [100, 0], site: [100, 0] },
    { name: "G3", local: [0, 100], site: [0, 100] },
    { name: "G4", local: [50, 50], site: [58, 50] }
  ], "c2");
  generation = store.apply("import", { generation, drawing: outlier }).generation;
  generation = store.apply("select", { generation, sheet: "TST", edition: "c2" }).generation;

  const preview = prepare(store.snapshot(), store.snapshot().generation);
  assert.equal(preview.canIssue, true, JSON.stringify(preview.blockers));

  const issued = store.apply("issue", { generation });
  assert.ok(issued.issued);
  const workspace = store.snapshot() as Workspace;
  const pkg = workspace.packages.find(item => item.id === issued.issued)!;

  assert.equal(pkg.registrations.length, 1);
  const registration = pkg.registrations[0];
  assert.equal(registration.sheet, "TST");
  assert.equal(registration.edition, "c2");
  assert.equal(registration.status, "single-misaligned-excluded");
  assert.equal(registration.excluded[0].name, "G4");
  assert.ok(Math.abs(registration.excluded[0].deviation - 8) < 1e-9);
  assert.deepEqual(registration.basis.determiningPair, ["G1", "G2"]);
  assert.deepEqual(registration.basis.consensus, ["G1", "G2", "G3"]);
  assert.equal(registration.basis.uniqueConsensus, true);
  assert.ok(registration.residuals.some(check => check.name === "G4" && !check.consistent));
  // The same decision is reachable through the package's frozen drawings and alias.
  assert.equal(pkg.drawings[0].registration.excluded[0].name, "G4");
  assert.equal(pkg.controlRegistrations[0].excluded[0].name, "G4");

  // Package id remains the digest of the full evidence including registration basis.
  const { id, ...evidence } = pkg;
  assert.equal(id, digest(evidence));

  // Reopening the persisted workspace keeps the package and the imported report.
  const reopened = new Store(file, minimalSeed);
  const reopenedState = reopened.snapshot();
  assert.equal(reopenedState.packages[0].id, id);
  assert.equal(reopenedState.active.TST, "c2");
  const reopenedDrawing = reopenedState.catalog.find(item => item.sheet === "TST" && item.edition === "c2")!;
  assert.equal(reopenedDrawing.registration.excluded[0].name, "G4");
  assert.equal(reopenedState.packages[0].registrations[0].excluded[0].deviation, 8);

  // The exclusion decision and basis are directly queryable from the release.
  const app = createApp(file);
  await new Promise<void>(resolve => app.listen(0, "127.0.0.1", resolve));
  try {
    const bound = app.address();
    assert.ok(bound && typeof bound === "object");
    const origin = `http://127.0.0.1:${bound.port}`;
    const traceResponse = await fetch(`${origin}/api/releases/${id}/registrations`);
    assert.equal(traceResponse.status, 200);
    const trace = await traceResponse.json() as {
      sheet: string; edition: string; status: string;
      excluded: { name: string; deviation: number }[];
      basis: { determiningPair: [string, string]; consensus: string[] };
    }[];
    assert.equal(trace.length, 1);
    assert.equal(trace[0].sheet, "TST");
    assert.equal(trace[0].edition, "c2");
    assert.equal(trace[0].status, "single-misaligned-excluded");
    assert.equal(trace[0].excluded[0].name, "G4");
    assert.ok(Math.abs(trace[0].excluded[0].deviation - 8) < 1e-9);
    assert.deepEqual(trace[0].basis.determiningPair, ["G1", "G2"]);
    assert.deepEqual(trace[0].basis.consensus, ["G1", "G2", "G3"]);

    // The component evidence index keeps its existing array shape.
    const evidence = await fetch(`${origin}/api/releases/${id}/evidence`).then(response => response.json());
    assert.ok(Array.isArray(evidence));
    assert.equal((evidence as unknown[]).length, 1);

    const missing = await fetch(`${origin}/api/releases/${"a".repeat(64)}/registrations`);
    assert.equal(missing.status, 404);
  } finally {
    await new Promise<void>((resolve, reject) => app.close(error => (error ? reject(error) : resolve())));
  }
});

test("the shipped demo fixture control-outlier-a101-r3.json imports with the documented G4 deviation", async () => {
  const fixture = JSON.parse(
    await readFile(new URL("../fixtures/control-outlier-a101-r3.json", import.meta.url), "utf8"),
  ) as EditionInput;
  const drawing = compile(fixture);
  assert.equal(drawing.sheet, "A101");
  assert.equal(drawing.edition, "r3");
  assert.equal(drawing.registration.status, "single-misaligned-excluded");
  assert.equal(drawing.registration.excluded[0].name, "G4");
  assert.ok(Math.abs(drawing.registration.excluded[0].deviation - Math.hypot(6, 3)) < 1e-9);
  assert.match(drawing.registration.decision, /G4/);
  // The documented fixture must define exactly the same consensus frame as the
  // helper-built outlier edition used by the HTTP/inheritance tests.
  assert.deepEqual(drawing.matrix, compile(outlierA101Edition("r3")).matrix);
  assert.deepEqual(drawing.registration.basis.consensus, ["G1", "G2", "G3"]);
});
