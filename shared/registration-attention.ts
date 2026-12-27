/** A reported issue is not the same thing as a routine request to verify data.
 * Keep the original FNDE text; this classification is only for derived alerts.
 */
export type RegistrationClassification = 'REPORTED_ISSUE' | 'ROUTINE_REVIEW' | 'NO_REPORTED_ISSUE' | 'UNKNOWN';
type Registration = { mandateStatus?: string | null; registrationNote?: string | null };
function normalized(value: string | null | undefined): string {
  return (value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
}
export function classifyRegistration(registration: Registration | null | undefined): RegistrationClassification {
  const status = normalized(registration?.mandateStatus);
  const note = normalized(registration?.registrationNote);
  if (/\b(?:VENCID[OA]S?|A VENCER|VENCER|EXPIRAD[OA]S?|NAO VIGENTE)\b/.test(status)) return 'REPORTED_ISSUE';
  // Separate contrasting clauses so a negative statement cannot hide a subsequent real issue.
  const clauses = note.split(/[,.;!?\n]+|\b(?:MAS|POREM|ENTRETANTO|TODAVIA|CONTUDO)\b/).map(s => s.trim()).filter(Boolean);
  let explicitNegative = false;
  let routine = false;
  for (const clause of clauses) {
    // Remove just the explicit negative occurrences; another issue in the
    // same clause (including a conjunction without punctuation) stays visible.
    const positiveRemainder = clause.replace(
      /\b(?:NAO (?:HA|EXISTE[M]?|FOI IDENTIFICAD[OA]|FORAM IDENTIFICAD[OA]S)|SEM|NENHUM[AO]?)\s+(?:QUALQUER\s+)?PENDENCIA[S]?\b|\bNAO (?:ESTA[M]?|SE ENCONTRA[M]?) DESATUALIZAD[OA]S?\b/g,
      () => { explicitNegative = true; return ' '; },
    );
    if (/\b(?:PENDENCIA[S]?|DESATUALIZAD[OA]S?)\b/.test(positiveRemainder)) return 'REPORTED_ISSUE';
    if (/\b(?:VERIFIQUEM|VERIFICAR|CONFERIR|CONFIRMEM|ATUALIZACAO)\b/.test(clause)) routine = true;
  }
  if (routine) return 'ROUTINE_REVIEW';
  if (explicitNegative) return 'NO_REPORTED_ISSUE';
  return 'UNKNOWN';
}
export function registrationNeedsAttention(registration: Registration | null | undefined): boolean {
  return classifyRegistration(registration) === 'REPORTED_ISSUE';
}
