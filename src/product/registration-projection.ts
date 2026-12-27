import { registrationNeedsAttention } from '../../shared/registration-attention';
import type { HumanPortfolio, HumanSchool } from './types';

const REGISTRATION_INDICATOR = 'Cadastro ou mandato requer acompanhamento';

/** Recalculate only derived registration flags using the original published text.
 * Does not mutate the immutable snapshot or any payment/balance/credit fact.
 */
export function projectRegistrationAlerts(portfolio: HumanPortfolio, schools: Record<string, HumanSchool>): HumanPortfolio {
  const indicators = portfolio.indicators.map(indicator => {
    if (indicator.label !== REGISTRATION_INDICATOR) return indicator;
    const units = portfolio.schools.filter(s=>schools[s.inep]
      ? registrationNeedsAttention(schools[s.inep].registration)
      : indicator.units.some(unit=>unit.inep===s.inep))
      .map(({sme,name,inep})=>({sme,name,inep}))
      .sort((a,b)=>a.sme.localeCompare(b.sme)||a.name.localeCompare(b.name,'pt-BR'));
    return {...indicator,units,count:units.length};
  });
  const summaries = portfolio.schools.map(summary => {
    const school = schools[summary.inep];
    // Do not infer a new value for a missing school or an old summary without this flag.
    if (!school || summary.registrationAttention === undefined) return summary;
    const registrationAttention = registrationNeedsAttention(school.registration);
    if (summary.registrationAttention === registrationAttention) return summary;
    return {...summary,registrationAttention,
      ...(summary.pendingCount===undefined?{}:{pendingCount:Math.max(0,summary.pendingCount+Number(registrationAttention)-Number(summary.registrationAttention))})};
  });
  return {...portfolio,schools:summaries,indicators};
}
