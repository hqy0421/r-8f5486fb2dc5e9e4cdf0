import { digest, key } from "../drawings/catalog.ts";
import { closure } from "../review/assessment.ts";
import type { ReviewState } from "../review/assessment.ts";
import { planRegistration } from "../geometry/registration.ts";
import type { RegistrationReport } from "../geometry/registration.ts";

export function prepare(state: ReviewState, generation: number) {
  const result = closure(state);
  return { generation, ...result, canIssue: result.selected.length > 0 && result.blockers.length === 0 };
}

/**
 * Registration decisions and their check basis for every drawing in the
 * candidate. When a survey upload excluded a misaligned control, the decision
 * (which point, deviation, tolerance, consensus and determining pair) travels
 * with the frozen package so a reviewer can trace it after release. Each
 * entry flattens the full {@link RegistrationReport} together with its sheet
 * address; the report is also embedded verbatim on every frozen drawing.
 */
export function registrationEvidence(selected: { sheet: string; edition: string; controls: Parameters<typeof planRegistration>[0]; registration?: RegistrationReport; controlReport?: RegistrationReport }[]) {
  return selected.map(drawing => {
    const registration = drawing.registration ?? drawing.controlReport ?? planRegistration(drawing.controls);
    return { sheet: drawing.sheet, edition: drawing.edition, ...registration };
  });
}

export function issue(state: ReviewState, generation: number, issuedAt: string) {
  const candidate = prepare(state, generation);
  if (!candidate.canIssue) throw new Error("Review closure has blockers");
  const registrations = registrationEvidence(candidate.selected);
  const evidence = {
    format: "sheetverdict/release-1",
    generation,
    issuedAt,
    drawings: candidate.selected,
    registrations,
    controlRegistrations: registrations,
    components: candidate.rows.map(row => ({
      target: row.target,
      siteOutline: row.part.siteOutline,
      fingerprint: row.part.fingerprint,
      references: row.part.refs,
      review: row.review
    })),
    clashes: candidate.clashes
  };
  return { id: digest(evidence), ...structuredClone(evidence) };
}

export type IssuedPackage = ReturnType<typeof issue>;

export function manifest(packages: IssuedPackage[]) {
  return packages.map(({ id, issuedAt, generation, drawings }) => ({
    id, issuedAt, generation, sheets: drawings.map(drawing => `${drawing.sheet}/${drawing.edition}`)
  }));
}

export function evidenceIndex(record: IssuedPackage) {
  return record.components.map(component => ({
    at: key(component.target),
    basis: component.review ? key(component.review.target) : null,
    references: component.references.map(key)
  }));
}
