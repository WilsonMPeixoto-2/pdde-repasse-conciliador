import { useEffect, useState } from 'react';
import { loadPublishedCguVerification } from '../api';
import { cguRecords, type CguReport, type CguRecord } from '../cgu-verification';
import { formatDate, formatMoney } from '../format';

const LABEL: Record<CguRecord['status'],string>={
  MATCHED:'Documento confirmado',NOT_LISTED:'Data ainda não publicada',NOT_FOUND:'Não localizado na consulta',
  AMBIGUOUS:'Correspondência não unívoca',INCONCLUSIVE:'Consulta inconclusiva',MISSING_ORDER:'Ordem SIGEF não disponível',
};

export function useCguEvidence(enabled:boolean): CguReport|null {
  const [report,setReport]=useState<CguReport|null>(null);
  useEffect(()=>{
    let active=true;
    if(enabled) loadPublishedCguVerification().then(r=>{if(active)setReport(r);});
    else setReport(null);
    return ()=>{active=false;};
  },[enabled]);
  return enabled?report:null;
}

export function CguEvidencePanel({report,ineps,schoolName}: {report:CguReport;ineps?:readonly string[];schoolName?:string}) {
  const subset=ineps?new Set(ineps):null;
  const all=cguRecords(report).filter(r=>!subset||subset.has(r.inep));
  const matched=all.filter(r=>r.status==='MATCHED');
  const shown=schoolName||subset&&subset.size<=5?all:all.filter(r=>r.status!=='MATCHED');
  return <section className="section" aria-label="Verificação documental do Portal da Transparência">
    <div className="section-heading"><div><div className="eyebrow">Evidência complementar · CGU</div><h2>Ordens bancárias verificadas</h2></div></div>
    <p className="lead"><strong>{matched.length} de {all.length} liberações</strong> com correspondência documental por CNPJ, ordem, data e valor. {matched.length>0?<>Montante documental confirmado: {formatMoney(matched.reduce((n,r)=>n+r.amountCents,0))}.</>:'Nenhum montante documental confirmado neste recorte.'}</p>
    <p>Relatório: {new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Sao_Paulo'}).format(new Date(report.generatedAt))} (Brasília){report.catalogueLastDate?' · Último lote anunciado: '+report.catalogueLastDate.split('-').reverse().join('/') : ' · Catálogo indisponível'}.</p>
    <p>O documento de pagamento é um controle adicional do SIGEF. Não comprova crédito na conta, saldo ou rendimento. A ausência de documento não comprova ausência de repasse.</p>
    <p><a href="/data/pdde-2026-cgu-verification.json" download>Baixar relatório de evidência e proveniência (JSON)</a> · <a href="https://portaldatransparencia.gov.br/download-de-dados/despesas" target="_blank" rel="noreferrer">Fonte oficial CGU</a></p>
    {shown.length>0?<div className="data-table-shell"><table className="data-table">
      <thead><tr><th>INEP / ação</th><th>Ordem e data</th><th>Valor da UEx</th><th>Verificação documental</th></tr></thead>
      <tbody>{shown.map((r,index)=><tr key={r.inep+'-'+r.action+'-'+r.installment+'-'+index}>
        <td>{r.inep}<small>{r.action} · {r.installment??'Parcela não informada'}</small></td>
        <td>{r.order??'—'}<small>{formatDate(r.date)}</small></td><td>{formatMoney(r.amountCents)}</td>
        <td><strong>{LABEL[r.status]}</strong>{r.evidence?<small>{r.evidence.document}<br/>{r.evidence.listCode??'Pagamento direto'}</small>:null}
          {r.date&&['MATCHED','AMBIGUOUS','NOT_FOUND'].includes(r.status)?<small><a href={'https://portaldatransparencia.gov.br/download-de-dados/despesas/'+r.date.replaceAll('-','')} target="_blank" rel="noreferrer">Lote de {formatDate(r.date)}</a></small>:null}</td>
      </tr>)}</tbody></table></div>:null}
    {!schoolName&&(!subset||subset.size>5)?<p>Use a busca de escolas para consultar as ordens individuais; o relatório completo preserva todos os documentos e hashes.</p>:null}
  </section>;
}
