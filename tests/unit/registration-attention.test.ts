import { describe, expect, it } from 'vitest';
import { classifyRegistration, registrationNeedsAttention } from '../../shared/registration-attention';
const official = 'Não há pendência quanto ao cadastro da UEx, uma vez que o mandato do dirigente está vigente. Entretanto, solicitamos que verifiquem se os dados referentes ao percentual, e-mail e telefone necessitam de atualização.';
describe('classificação cadastral compartilhada', () => {
  it('não converte a recomendação oficial de verificação em pendência', () => {
    expect(classifyRegistration({mandateStatus:'VIGENTE', registrationNote: official})).toBe('ROUTINE_REVIEW');
    expect(registrationNeedsAttention({mandateStatus:'VIGENTE', registrationNote: official})).toBe(false);
  });
  it.each([
    ['VENCIDO', official],
    ['A VENCER', null],
    ['VIGENTE','Há pendência quanto ao cadastro da UEx.'],
    ['VIGENTE','Não há pendência quanto ao mandato. Porém, há pendência no cadastro.'],
    ['VIGENTE','Cadastro desatualizado.'],
    ['VIGENTE','Há pendência de cadastro, sem pendência de mandato.'],
    ['VIGENTE','Há pendência de cadastro e sem pendência de mandato.'],
    ['VIGENTE','Sem pendência de mandato e há pendência de cadastro.'],
    ['VIGENTE','Cadastro desatualizado e mandato não está desatualizado.'],
    ['VIGENTE','Cadastro não está desatualizado e há pendência de mandato.'],
  ])('preserva uma ocorrência real: %s / %s', (mandateStatus,registrationNote) => {
    expect(registrationNeedsAttention({mandateStatus,registrationNote})).toBe(true);
  });
  it('distingue informação ausente ou indeterminada de regularidade', () => {
    expect(classifyRegistration(null)).toBe('UNKNOWN');
    expect(classifyRegistration({mandateStatus:'Indeterminado',registrationNote:'Consultar FNDE'})).toBe('UNKNOWN');
    expect(classifyRegistration({mandateStatus:'VIGENTE',registrationNote:'Sem pendências.'})).toBe('NO_REPORTED_ISSUE');
    expect(classifyRegistration({mandateStatus:'VIGENTE',registrationNote:'Sem pendência cadastral e sem pendência de mandato.'})).toBe('NO_REPORTED_ISSUE');
  });
});
