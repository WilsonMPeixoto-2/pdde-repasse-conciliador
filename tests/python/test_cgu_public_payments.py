import importlib.util
from pathlib import Path
import io
import csv
import json
import unittest
import zipfile

spec = importlib.util.spec_from_file_location('cgu', Path(__file__).resolve().parents[2] / 'scripts/verify-cgu-public-payments.py')
cgu = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cgu)

DATE='2026-09-17'
CNPJ='04500463000173'
DOC='153173152532026OB024298'
LIST='153173152532026LC501219'
PAYMENT=['Código Pagamento','Código Pagamento Resumido','Data Emissão','Código Órgão','Tipo Documento','Código Favorecido','Valor do Pagamento Convertido pra R$']
FINAL=['Código Pagamento','Código Lista','Data Emissão','Código Favorecido','Valor do Pagamento em R$']
FACT={'inep':'33069247','cnpj':CNPJ,'programCode':'02','action':'PDDE Básico','installment':'2ª Parcela','date':DATE,'order':'024298','amountCents':418500}


def make_zip(payments=None, finals=None, header=FINAL):
    if payments is None:
        payments=[[DOC,'2026OB024298','17/09/2026','26298','Ordem Bancária','00000000000000','900.000,00']]
    if finals is None:
        finals=[[DOC,LIST,'17/09/2026',CNPJ,'4.185,00']]
    target=io.BytesIO()
    with zipfile.ZipFile(target,'w') as z:
        for name,cols,rows in [('Pagamento',PAYMENT,payments),('Pagamento_FavorecidosFinais',header,finals)]:
            buf=io.StringIO();w=csv.writer(buf,delimiter=';',lineterminator='\n');w.writerow(cols);w.writerows(rows)
            z.writestr('20260917_Despesas_'+name+'.csv',buf.getvalue().encode('latin1'))
    return target.getvalue()


def snapshot():
    return {'portfolio':{'metrics':{'paymentInformedCents':418500}}, 'schools':{'33069247':{
        'school':{'inep':'33069247','cnpj':CNPJ},
        'programs':[{'programCode':'02','name':'PDDE Básico','installments':[{
            'installment':'2ª Parcela','paymentInformedCents':418500,'sigefPaymentDate':DATE,'sigefOrderBank':'024298'
        }]}]}}}


class CguTests(unittest.TestCase):
    def test_final_creditor_list_not_total_order(self):
        b=cgu.verify_day(DATE,[FACT],make_zip())
        self.assertEqual(b['records'][0]['status'],'MATCHED')
        self.assertEqual(b['records'][0]['evidence'],{'document':DOC,'listCode':LIST,'kind':'LIST','amountCents':418500})

    def test_wrong_amount_duplicate_and_wrong_cnpj(self):
        for finals,status in [
            ([[DOC,LIST,'17/09/2026',CNPJ,'900.000,00']],'AMBIGUOUS'),
            ([[DOC,LIST,'17/09/2026',CNPJ,'4.185,00']]*2,'AMBIGUOUS'),
            ([[DOC,LIST,'17/09/2026','04017619000160','4.185,00']],'NOT_FOUND'),
        ]:
            r=cgu.verify_day(DATE,[FACT],make_zip(finals=finals))['records'][0]
            self.assertEqual(r['status'],status);self.assertIsNone(r['evidence'])

    def test_wrong_authority_and_wrong_order(self):
        for org,short in [('26299','2026OB024298'),('26298','2026OB024299')]:
            doc=DOC[:-6]+short[-6:]
            a=cgu.verify_day(DATE,[FACT],make_zip(payments=[[doc,short,'17/09/2026',org,'Ordem Bancária',CNPJ,'4.185,00']],finals=[]))
            self.assertEqual(a['records'][0]['status'],'NOT_FOUND')

    def test_invalid_contract_never_looks_like_no_records(self):
        with self.assertRaises(ValueError):cgu.verify_day(DATE,[FACT],make_zip(header=FINAL[:-1]))
        with self.assertRaises(ValueError):cgu.verify_day(DATE,[FACT],make_zip(finals=[[DOC,LIST,'16/09/2026',CNPJ,'4.185,00']]))
        with self.assertRaises(zipfile.BadZipFile):cgu.verify_day(DATE,[FACT],b'<html>not a zip</html>')
        self.assertIsNone(cgu.money_cents('4.185'));self.assertIsNone(cgu.money_cents('4,185.00'))

    def test_report_reuses_complete_exact_batch_retries_unlisted(self):
        report=cgu.build_report(snapshot(),{'workflowRunId':1},fetch=lambda u,n:make_zip(),get_dates=lambda:{DATE})
        self.assertEqual(report['summary']['matched'],1)
        def no_fetch(*_):raise AssertionError('should reuse exact confirmed batch')
        reused=cgu.build_report(snapshot(),{'workflowRunId':2},previous=report,fetch=no_fetch,get_dates=lambda:{DATE})
        self.assertEqual(reused['summary']['matched'],1)
        self.assertEqual(reused['batches'][0],report['batches'][0])
        unlisted=cgu.build_report(snapshot(),{},fetch=no_fetch,get_dates=lambda:set())
        self.assertEqual(unlisted['summary']['statusCounts'],{'NOT_LISTED':1})
        again=cgu.build_report(snapshot(),{},previous=unlisted,fetch=lambda u,n:make_zip(),get_dates=lambda:{DATE})
        self.assertEqual(again['summary']['matched'],1)
        failed=cgu.build_report(snapshot(),{},fetch=no_fetch,get_dates=lambda:{DATE})
        self.assertEqual(failed['summary']['statusCounts'],{'INCONCLUSIVE':1})

    def test_missing_order_and_snapshot_mismatch(self):
        s=snapshot();s['schools']['33069247']['programs'][0]['installments'][0]['sigefPaymentDate']=None
        r=cgu.build_report(s,{},get_dates=lambda:set())
        self.assertEqual(r['summary']['statusCounts'],{'MISSING_ORDER':1})
        s['portfolio']['metrics']['paymentInformedCents']=1
        with self.assertRaises(ValueError):cgu.expected_facts(s)

    def test_same_cnpj_order_value_twice_is_refused(self):
        s=snapshot();rows=s['schools']['33069247']['programs'][0]['installments'];rows.append(dict(rows[0]));s['portfolio']['metrics']['paymentInformedCents']=837000
        with self.assertRaisesRegex(ValueError,'duplicate'):cgu.expected_facts(s)

    def test_real_published_snapshot_identity(self):
        s,prov=cgu.load_snapshot(Path('public/data'))
        rows=cgu.expected_facts(s)
        self.assertEqual(len(s['schools']),163)
        self.assertEqual(sum(r['amountCents'] for r in rows),s['portfolio']['metrics']['paymentInformedCents'])
        self.assertEqual(len(prov['snapshotDigest']),64)

if __name__=='__main__':unittest.main()
