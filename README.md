# SheetVerdict

SheetVerdict is a local coordination workbench for reviewing synthetic architectural, structural and mechanical plan sheets. It registers vector outlines to site coordinates, ties conclusions to edition-specific geometry, and issues a reproducible review package after cross-sheet checks.

## Run

Requires Node.js 22.18 or later. The application and tests use Node built-ins and run without dependency downloads.

```sh
npm start
npm test
```

Open http://127.0.0.1:4177/ after starting the application. The server listens on loopback. Use one process per workspace state file. Writes go to `var/workspace.json` by default. Set `SHEETVERDICT_STATE` to a different file to start a clean workspace, or `PORT` to change the listener.

## Try the North Hall review

1. Choose A101 r2. Toggle **Previous edition** to compare its rotated local drawing against r1 in site coordinates. Click the North partition or select it from **Visible component** to see its r1 approval basis. Hiding Partitions removes those parts from hit testing.
2. Select each half of the divided service core, add a review note, and accept it. The west half carries the original `core` ID and requires a new conclusion.
3. Read each unresolved cross-discipline clash and enter a resolution note. The default candidate contains two clashes. Switch to M101 r2 to inspect the reroute. Preview state follows the edition explicitly chosen with **Use for release**.
4. Issue the complete candidate. **Evidence** shows which exact review supplied each conclusion and which addresses were used as references. **Download** delivers the frozen drawing geometry, controls and review evidence. Selecting a different live edition leaves prior packages usable.

## Drawing input

**Load vector edition** imports one JSON object in the shape of each member of `fixtures/north-hall.json` → `drawings`. Control points give local and site coordinates in site plotting units. The baseline accepts convex vector outlines with finite coordinates, named layers and positive-scale similarity registration. Reference addresses carry sheet, edition and component. An existing sheet/edition cannot be overwritten. Import creates a catalog entry. **Use for release** selects it for the candidate.

### Control-point outlier rule

A registration is strict while every control agrees with the pair-determined similarity within `0.001` site units. For uploads with **four or more** controls, a failed strict check triggers consensus scoring: every control pair proposes a similarity and each scheme is scored by the controls it fits within tolerance.

- Import proceeds with an exclusion **only** when the best consensus covers exactly `n − 1` controls and that consensus set is unique — i.e. exactly one misaligned point and the remaining points uniquely determine one consistent registration. The imported drawing keeps the consensus matrix; the report (`drawing.registration`, also aliased `controlReport`) records every control's measured/fitted position and deviation, the excluded point, the determining pair, the consensus names, the tolerance and all scored schemes. The workbench draws the misaligned point as a red diamond with its expected position, a deviation connector and the Δ value, and the **Control registration** panel lists the full check basis. The import reply and `/api/workspace` catalog summary carry the same exclusion summary.
- If several consensus schemes compete (more than one plausible best set, or no unique `n − 1` consensus — e.g. two bad points), the import is rejected with `400` and a `COMPETING_REGISTRATION` ambiguity error. Nothing is written: the catalog, generation and the active release candidate stay exactly as they were, so the original candidate is retained and no new version is imported.
- When an exclusion is applied, the decision and its verification basis are frozen into the issued package as top-level `registrations` (and `controlRegistrations`) and inside each selected `drawings[].registration`; `GET /api/releases/<id>/registrations` returns that trace directly (the full package record at `GET /api/releases/<id>` carries the same data), and the package **Evidence** view lists the excluded points with deviations and consensus basis. Because the consensus matrix is the same similarity the good controls define, components at stable positions keep identical site fingerprints and continue to inherit approval through the existing one-to-one overlap/fingerprint/reference rules in `src/review/assessment.ts`.

`fixtures/control-outlier-a101-r3.json` is a ready-made four-control upload (A101 r3) with one misaligned `G4` (6.708 unit deviation) you can load through **Load vector edition** to see the reviewer flow.

Layer order and component order determine the top hit. Only positive-area intersections of occupancy outlines across different disciplines count as clashes. Contact along an edge is allowed. Approval inheritance uses a one-to-one overlap with the preceding edition and matching site fingerprints, occupancy and reference addresses. A locally recorded conclusion takes precedence. Release follows exact active references and blocks cycles, missing or inactive references, unresolved clashes and components without acceptance. The workspace generation prevents an old preview or review write from silently replacing newer state.
