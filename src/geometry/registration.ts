import { EPSILON, register, transform } from "./plan.ts";
import type { Control, Matrix, Point } from "./plan.ts";

/**
 * Site-coordinate residual (plotting units) within which a control is treated
 * as agreeing with a similarity registration. This is the same threshold the
 * strict {@link register} verification has always used.
 */
export const CONTROL_TOLERANCE = 0.001;

/** A single control's measured-vs-fitted check result. */
export interface ControlCheck {
  name: string;
  /** Control coordinates in the drawing's local frame. */
  local: Point;
  /** Surveyed coordinates in site plotting units (the uploaded measurement). */
  site: Point;
  /** Site coordinates predicted by the chosen registration. */
  fitted: Point;
  /** Euclidean distance between surveyed and fitted positions (site units). */
  residual: number;
  /** Same value as {@link residual}; the deviation shown to the reviewer. */
  deviation: number;
  /** True when the control sits within {@link CONTROL_TOLERANCE} of the fit. */
  consistent: boolean;
}

/** A control that was identified as the single misaligned point and excluded. */
export interface MisalignedControl extends ControlCheck {
  excluded: true;
  reason: "out-of-tolerance";
}

/** One scored registration hypothesis / consensus scheme. */
export interface RegistrationCandidate {
  /** Control pair used to construct the similarity matrix. */
  pair: [string, string];
  /** Control names whose residuals are within tolerance under this scheme. */
  inliers: string[];
  inlierCount: number;
  /** Largest residual (site units) among the inliers. */
  maxResidual: number;
}

/** The verification basis ("校核依据") for the registration decision. */
export interface RegistrationBasis {
  method: "pair-similarity-consensus";
  tolerance: number;
  /** Pair whose similarity matrix became the imported registration. */
  determiningPair: [string, string];
  /** Controls that agree with the chosen scheme. */
  consensus: string[];
  consensusCount: number;
  /** Every distinct consensus scheme found while scoring pair hypotheses. */
  candidates: RegistrationCandidate[];
  /** True when exactly one consensus scheme explains the controls. */
  uniqueConsensus: boolean;
}

export type RegistrationStatus = "all-consistent" | "single-misaligned-excluded";

/**
 * Full registration decision carried with a drawing and with release packages
 * so a reviewer can trace an exclusion and the checks behind it.
 */
export interface RegistrationReport {
  /** Decision kind. `mode` is an alias kept for callers. */
  status: RegistrationStatus;
  mode: RegistrationStatus;
  /** Matrix used to map the drawing's local geometry into site coordinates. */
  matrix: Matrix;
  tolerance: number;
  controlCount: number;
  /** Per-control residuals for every uploaded control. */
  residuals: ControlCheck[];
  /** Alias of {@link residuals}. */
  checks: ControlCheck[];
  /** The excluded misaligned control(s); at most one in an accepted import. */
  excluded: MisalignedControl[];
  /** Alias of {@link excluded}. */
  misaligned: MisalignedControl[];
  /** Whether the accepted scheme was the unique consistent solution. */
  unique: boolean;
  /** Human-readable decision summary (also used in package evidence). */
  decision: string;
  basis: RegistrationBasis;
}

/**
 * Thrown when four-or-more controls cannot be reduced to exactly one
 * misaligned point with a unique consistent remainder: several competing
 * consensus schemes exist (or the data is too inconsistent to choose). The
 * import must be rejected so the existing candidate stays in place.
 */
export class RegistrationAmbiguityError extends Error {
  readonly registrationCode = "COMPETING_REGISTRATION" as const;
  readonly candidates: RegistrationCandidate[];

  constructor(message: string, candidates: RegistrationCandidate[]) {
    super(message);
    this.name = "RegistrationAmbiguityError";
    this.candidates = candidates;
  }
}

interface Hypothesis {
  i: number;
  j: number;
  matrix: Matrix;
  residuals: number[];
  inliers: number[];
}

/**
 * Build the positive-scale orientation-preserving similarity that maps pair
 * `a` onto its site correspondence, using the same convention as
 * {@link register}. Returns null for coincident / zero-scale pairs.
 */
function similarityForPair(a: Control, b: Control): Matrix | null {
  const [x, y] = a.local;
  const [u, v] = a.site;
  const dx = b.local[0] - x;
  const dy = b.local[1] - y;
  const du = b.site[0] - u;
  const dv = b.site[1] - v;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared < EPSILON) return null;
  const localLength = Math.hypot(dx, dy);
  const siteLength = Math.hypot(du, dv);
  if (!(siteLength / localLength > EPSILON)) return null;
  const scaleA = (du * dx + dv * dy) / lengthSquared;
  const scaleB = (dv * dx - du * dy) / lengthSquared;
  return [
    scaleA, scaleB, -scaleB, scaleA,
    u - scaleA * x + scaleB * y,
    v - scaleB * x - scaleA * y
  ];
}

function checkControls(matrix: Matrix, controls: readonly Control[], tolerance: number): ControlCheck[] {
  return controls.map(control => {
    const fitted = transform(matrix, control.local);
    const residual = Math.hypot(fitted[0] - control.site[0], fitted[1] - control.site[1]);
    return {
      name: control.name,
      local: control.local,
      site: control.site,
      fitted,
      residual,
      deviation: residual,
      consistent: residual <= tolerance
    };
  });
}

function summarize(hypothesis: Hypothesis, controls: readonly Control[]): RegistrationCandidate {
  const inliers = hypothesis.inliers.map(index => controls[index].name);
  const maxResidual = Math.max(...hypothesis.inliers.map(index => hypothesis.residuals[index]), 0);
  return {
    pair: [controls[hypothesis.i].name, controls[hypothesis.j].name],
    inliers,
    inlierCount: inliers.length,
    maxResidual
  };
}

function enumerateHypotheses(controls: readonly Control[], tolerance: number): Hypothesis[] {
  const hypotheses: Hypothesis[] = [];
  for (let i = 0; i < controls.length; i += 1) {
    for (let j = i + 1; j < controls.length; j += 1) {
      const matrix = similarityForPair(controls[i], controls[j]);
      if (!matrix) continue;
      const residuals = controls.map(control => {
        const fitted = transform(matrix, control.local);
        return Math.hypot(fitted[0] - control.site[0], fitted[1] - control.site[1]);
      });
      const inliers = residuals
        .map((residual, index) => (residual <= tolerance ? index : -1))
        .filter(index => index >= 0);
      hypotheses.push({ i, j, matrix, residuals, inliers });
    }
  }
  return hypotheses;
}

function buildReport(init: {
  status: RegistrationStatus;
  matrix: Matrix;
  controls: readonly Control[];
  residuals: ControlCheck[];
  determiningPair: [string, string];
  consensusIndices: number[];
  candidates: RegistrationCandidate[];
  uniqueConsensus: boolean;
  excluded: MisalignedControl[];
  decision: string;
}): RegistrationReport {
  const { residuals, excluded } = init;
  return {
    status: init.status,
    mode: init.status,
    matrix: init.matrix,
    tolerance: CONTROL_TOLERANCE,
    controlCount: init.controls.length,
    residuals,
    checks: residuals,
    excluded,
    misaligned: excluded,
    unique: init.uniqueConsensus,
    decision: init.decision,
    basis: {
      method: "pair-similarity-consensus",
      tolerance: CONTROL_TOLERANCE,
      determiningPair: init.determiningPair,
      consensus: init.consensusIndices.map(index => init.controls[index].name),
      consensusCount: init.consensusIndices.length,
      candidates: init.candidates,
      uniqueConsensus: init.uniqueConsensus
    }
  };
}

/**
 * Plan the control-point registration for an uploaded edition.
 *
 * For two/three controls (or any set where the canonical registration already
 * verifies) this is exactly the strict {@link register} result, preserving the
 * baseline behaviour and error messages.
 *
 * With four or more controls, a strict failure triggers consensus analysis:
 * every control pair defines a candidate similarity; candidates are scored by
 * the controls they fit within tolerance. Import with a single exclusion is
 * allowed only when the best consensus covers exactly n-1 controls and that
 * consensus set is unique. Any other outcome is an ambiguous / competing
 * scheme and throws {@link RegistrationAmbiguityError} so the caller can keep
 * the existing candidate and skip the new edition entirely.
 */
export function planRegistration(controls: readonly Control[]): RegistrationReport {
  if (!Array.isArray(controls) || controls.length < 2) {
    throw new Error("Distinct survey controls required");
  }
  if (new Set(controls.map(control => control.name)).size !== controls.length) {
    throw new Error("Distinct survey controls required");
  }

  // Fast path / baseline-compatible strict registration.
  let strictMatrix: Matrix | undefined;
  let strictError: unknown;
  try {
    strictMatrix = register(controls);
  } catch (error) {
    strictError = error;
  }
  if (strictMatrix) {
    const residuals = checkControls(strictMatrix, controls, CONTROL_TOLERANCE);
    const candidate: RegistrationCandidate = {
      pair: [controls[0].name, controls[1].name],
      inliers: controls.map(control => control.name),
      inlierCount: controls.length,
      maxResidual: Math.max(...residuals.map(check => check.residual), 0)
    };
    return buildReport({
      status: "all-consistent",
      matrix: strictMatrix,
      controls,
      residuals,
      determiningPair: candidate.pair,
      consensusIndices: controls.map((_, index) => index),
      candidates: [candidate],
      uniqueConsensus: true,
      excluded: [],
      decision: `All ${controls.length} control points agree with the registration within ${CONTROL_TOLERANCE} site units; no control excluded.`
    });
  }

  // The single-outlier allowance is only defined for four or more controls:
  // after excluding one point at least three remain, so the remainder can be
  // checked against a pair-determined similarity rather than assumed.
  if (controls.length < 4) {
    throw strictError instanceof Error ? strictError : new Error("Survey control registration is inconsistent");
  }

  const hypotheses = enumerateHypotheses(controls, CONTROL_TOLERANCE);
  if (hypotheses.length === 0) {
    throw strictError instanceof Error ? strictError : new Error("Distinct survey controls required");
  }

  // One representative scheme per distinct inlier set, in pair-enumeration order.
  const groups = new Map<string, { indices: number[]; hypothesis: Hypothesis; candidate: RegistrationCandidate }>();
  for (const hypothesis of hypotheses) {
    const key = hypothesis.inliers.join(",");
    if (groups.has(key)) continue;
    const candidate = summarize(hypothesis, controls);
    groups.set(key, { indices: hypothesis.inliers, hypothesis, candidate });
  }
  const schemes = [...groups.values()];
  const candidates = schemes.map(scheme => scheme.candidate)
    .sort((a, b) => b.inlierCount - a.inlierCount || a.pair.join("|").localeCompare(b.pair.join("|")));

  const largestSupport = Math.max(...schemes.map(scheme => scheme.indices.length));

  // A scheme fitting every control (possible when the canonical first pair is
  // degenerate) is still a clean, unique registration.
  const fullScheme = schemes.find(scheme => scheme.indices.length === controls.length);
  if (fullScheme) {
    const residuals = checkControls(fullScheme.hypothesis.matrix, controls, CONTROL_TOLERANCE);
    return buildReport({
      status: "all-consistent",
      matrix: fullScheme.hypothesis.matrix,
      controls,
      residuals,
      determiningPair: fullScheme.candidate.pair,
      consensusIndices: fullScheme.indices,
      candidates,
      uniqueConsensus: true,
      excluded: [],
      decision: `All ${controls.length} control points agree with the registration within ${CONTROL_TOLERANCE} site units; no control excluded.`
    });
  }

  const bestSchemes = schemes.filter(scheme => scheme.indices.length === largestSupport);
  const uniqueSingleExclusion = largestSupport === controls.length - 1 && bestSchemes.length === 1;

  if (!uniqueSingleExclusion) {
    const description = bestSchemes
      .map(scheme => scheme.indices.map(index => controls[index].name).join("+"))
      .join(" / ");
    const reason = bestSchemes.length > 1
      ? `multiple competing consistent control sets (${description})`
      : `no unique consistent set of ${controls.length - 1} controls (best support ${largestSupport} of ${controls.length})`;
    throw new RegistrationAmbiguityError(
      `Competing survey registration solutions: ${reason}. Exactly one misaligned control with a unique consistent remainder is required; the existing candidate is retained and the new edition was not imported.`,
      candidates
    );
  }

  const winner = bestSchemes[0];
  const consensusIndices = winner.indices;
  const excludedIndex = controls.findIndex((_, index) => !consensusIndices.includes(index));
  if (excludedIndex < 0) {
    throw new RegistrationAmbiguityError("Competing survey registration solutions: exclusion could not be identified.", candidates);
  }

  const matrix = winner.hypothesis.matrix;
  const residuals = checkControls(matrix, controls, CONTROL_TOLERANCE);
  const excludedCheck = residuals[excludedIndex];
  if (consensusIndices.some(index => residuals[index].residual > CONTROL_TOLERANCE)) {
    throw new RegistrationAmbiguityError(
      "Competing survey registration solutions: the remaining controls do not determine a stable consistent scheme.",
      candidates
    );
  }

  const excluded: MisalignedControl[] = [{
    ...excludedCheck,
    excluded: true,
    reason: "out-of-tolerance"
  }];
  const pairNames: [string, string] = [controls[winner.hypothesis.i].name, controls[winner.hypothesis.j].name];
  const deviationText = excludedCheck.deviation.toFixed(3);
  const consensusNames = consensusIndices.map(index => controls[index].name).join(", ");

  return buildReport({
    status: "single-misaligned-excluded",
    matrix,
    controls,
    residuals,
    determiningPair: pairNames,
    consensusIndices,
    candidates,
    uniqueConsensus: true,
    excluded,
    decision: `Import accepted with one misaligned control excluded: ${excludedCheck.name} deviates by ${deviationText} site units; the remaining ${consensusIndices.length} controls (${consensusNames}) uniquely determine the consistent registration from pair ${pairNames.join(" → ")}.`,
  });
}

/** Convenience alias naming the decision entry point after the domain action. */
export const registerControls = planRegistration;
