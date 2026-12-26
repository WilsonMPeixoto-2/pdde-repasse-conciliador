import { expect, it } from 'vitest';
import { projectRegistrationAlerts } from '../../src/product/registration-projection';
import type { HumanPortfolio, HumanSchool } from '../../src/product/types';
it('reprojeta somente alertas antigos, sem mudar atributos financeiros nem original', () => {
  const unit={sme:'0431001',name:'EM Teste',inep:'33069247'};
  const indicator={label:'Cadastro ou mandato requer acompanhamento',count:1,units:[unit]};
  const other={label:'Outro indicador',count:1,units:[unit]};
  const summary={...unit,registrationAttention:true,pendingCount:3,paymentInformedCents:10000,knownBalanceCents:4000};
  const portfolio={schools:[summary],indicators:[indicator,other]} as HumanPortfolio;
  const school={registration:{mandateStatus:'VIGENTE',registrationNote:'Não há pendência quanto ao cadastro. Entretanto, verifiquem se os dados necessitam de atualização.'}} as HumanSchool;
  const next=projectRegistrationAlerts(portfolio,{[unit.inep]:school});
  expect(next.schools[0]).toEqual({...summary,registrationAttention:false,pendingCount:2});
  expect(next.indicators).toEqual([{...indicator,count:0,units:[]},other]);
  expect(portfolio.schools[0]).toEqual(summary);
  expect(portfolio.indicators[0]).toEqual(indicator);
  expect(projectRegistrationAlerts(next,{[unit.inep]:school})).toEqual(next);
});
