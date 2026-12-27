#!/usr/bin/env python3
"""Cross-check published SIGEF releases against CGU public daily documents.

No credentials, no financial mutation. The report is a separate documented
observation about an exact published snapshot, not evidence of bank credit.
"""
import argparse
import base64
import collections
import concurrent.futures
import csv
import datetime as dt
import decimal
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import urllib.parse
import urllib.request
import zipfile

ROOT = 'https://portaldatransparencia.gov.br/download-de-dados/despesas'
SOURCE = 'CGU_PUBLIC_DOCUMENTS'
MAX_ZIP = 70_000_000
MAX_CSV = 200_000_000
MAX_SNAPSHOT = 50_000_000
HOSTS = {'portaldatransparencia.gov.br', 'dadosabertos-download.cgu.gov.br'}
STATUS = {'MATCHED', 'NOT_LISTED', 'NOT_FOUND', 'AMBIGUOUS', 'INCONCLUSIVE', 'MISSING_ORDER'}


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')


def digits(s):
    return re.sub(r'\D', '', str(s or ''))


def calendar_date(s):
    if not isinstance(s, str) or not re.fullmatch(r'2026-\d{2}-\d{2}', s):
        raise ValueError('expected calendar date in 2026')
    if dt.date.fromisoformat(s).isoformat() != s:
        raise ValueError('invalid calendar date')
    return s


def money_cents(s):
    if not isinstance(s, str) or not re.fullmatch(r'(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}', s.strip()):
        return None
    return int(decimal.Decimal(s.replace('.', '').replace(',', '.')) * 100)


def load_snapshot(data_dir):
    manifest = json.loads((data_dir / 'pdde-2026-snapshot.json').read_text())
    source = manifest['source']
    if manifest['encoding'] != 'gzip-base64-parts' or source['artifactName'] != 'sigef-full-163-2026':
        raise ValueError('invalid snapshot manifest/encoding')
    if any(type(source[k]) is not int or source[k] <= 0 for k in ('workflowRunId', 'artifactId')):
        raise ValueError('invalid snapshot provenance')
    parts = manifest['parts']
    if not 1 <= len(parts) <= 64 or len(set(parts)) != len(parts):
        raise ValueError('invalid snapshot parts')
    encoded = []
    total = 0
    for part in parts:
        if not re.fullmatch(r'/data/pdde-2026-snapshot\.part\d+\.txt', part):
            raise ValueError('invalid snapshot part name')
        b = (data_dir / Path(part).name).read_bytes()
        total += len(b)
        if total > 20_000_000:
            raise ValueError('snapshot encoded size exceeds limit')
        encoded.append(b)
    with gzip.GzipFile(fileobj=io.BytesIO(base64.b64decode(b''.join(encoded), validate=True))) as f:
        raw = f.read(MAX_SNAPSHOT+1)
    if len(raw) > MAX_SNAPSHOT:
        raise ValueError('snapshot exceeds size limit')
    snapshot = json.loads(raw)
    if snapshot['source'] != source or snapshot['publishedAt'] != manifest['publishedAt']:
        raise ValueError('snapshot manifest mismatch')
    if snapshot['portfolio']['fiscalYear'] != 2026 or snapshot['portfolio']['schoolCount'] != 163 or len(snapshot['schools']) != 163:
        raise ValueError('snapshot outside 163-school 2026 coverage')
    portfolio_ids = {x['inep'] for x in snapshot['portfolio']['schools']}
    if portfolio_ids != set(snapshot['schools']):
        raise ValueError('school coverage mismatch')
    return snapshot, {**source, 'publishedAt': manifest['publishedAt'], 'snapshotDigest': hashlib.sha256(raw).hexdigest()}


def expected_facts(snapshot):
    facts = []
    keys = set()
    for inep, school in sorted(snapshot['schools'].items()):
        if school['school']['inep'] != inep or not re.fullmatch(r'\d{8}', inep):
            raise ValueError('school INEP mismatch')
        cnpj = digits(school['school']['cnpj'])
        for program in school['programs']:
            for row in program['installments']:
                amount = row['paymentInformedCents']
                if type(amount) is not int or amount < 0:
                    raise ValueError('invalid payment cents')
                if amount == 0:
                    continue
                day, ob = row.get('sigefPaymentDate'), row.get('sigefOrderBank')
                if not re.fullmatch(r'\d{14}', cnpj):
                    raise ValueError('paid school has no valid UEx identity')
                if day:
                    calendar_date(day)
                if ob and not re.fullmatch(r'\d{6}', ob):
                    raise ValueError('invalid SIGEF order')
                fact = {'inep': inep, 'cnpj': cnpj, 'programCode': program.get('programCode') or '',
                        'action': program['name'], 'installment': row.get('installment'),
                        'date': day or None, 'order': ob or None, 'amountCents': amount}
                if day and ob:
                    key = (cnpj, day, ob, amount)
                    if key in keys:
                        raise ValueError('ambiguous duplicate paid fact in published snapshot')
                    keys.add(key)
                facts.append(fact)
    if not facts:
        raise ValueError('no paid records in published snapshot')
    if sum(f['amountCents'] for f in facts) != snapshot['portfolio']['metrics']['paymentInformedCents']:
        raise ValueError('paid-record sum does not match published portfolio')
    return facts


class SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        url = urllib.parse.urlsplit(newurl)
        if url.scheme != 'https' or url.hostname not in HOSTS or url.username or url.password or url.port not in (None, 443):
            raise ValueError('redirect outside official CGU hosts')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download(url, limit):
    if urllib.parse.urlsplit(url).hostname not in HOSTS:
        raise ValueError('not an official CGU host')
    opener = urllib.request.build_opener(SafeRedirect())
    req = urllib.request.Request(url, headers={'User-Agent': 'PDDE-4CRE-CGU-Verification/1.0', 'Accept': '*/*'})
    with opener.open(req, timeout=40) as response:
        if response.status != 200:
            raise ValueError(f'HTTP {response.status}')
        if int(response.headers.get('Content-Length', '0') or 0) > limit:
            raise ValueError('official response exceeds size cap')
        data = response.read(limit+1)
    if len(data) > limit:
        raise ValueError('response exceeds size cap')
    return data


def published_dates():
    page = download(ROOT, 2_000_000).decode('utf8', errors='strict')
    dates = set('-'.join(x) for x in re.findall(
        r'"ano"\s*:\s*"(\d{4})",\s*"mes"\s*:\s*"(\d{2})",\s*"dia"\s*:\s*"(\d{2})"', page))
    if not dates:
        raise ValueError('CGU daily catalogue missing or incompatible')
    return dates


def day_url(day):
    return ROOT + '/' + calendar_date(day).replace('-', '')


def csv_rows(z, filename, required):
    entries = [i for i in z.infolist() if i.filename == filename]
    if len(entries) != 1 or entries[0].file_size > MAX_CSV:
        raise ValueError('missing/ambiguous/oversized official CSV')
    with z.open(entries[0]) as f, io.TextIOWrapper(f, encoding='latin1', newline='') as stream:
        rows = csv.DictReader(stream, delimiter=';')
        if not rows.fieldnames or len(set(rows.fieldnames)) != len(rows.fieldnames) or not required.issubset(rows.fieldnames):
            raise ValueError('official CSV schema changed')
        for row in rows:
            if None in row or any(v is None for v in row.values()):
                raise ValueError('malformed CSV row')
            yield row


def verify_day(day, facts, b):
    """Read only the payment and final creditor CSVs; do not retain unrelated rows."""
    filename = day.replace('-', '')
    date_br = dt.date.fromisoformat(day).strftime('%d/%m/%Y')
    cn = {f['cnpj'] for f in facts}
    required = {'Código Pagamento', 'Código Pagamento Resumido', 'Data Emissão', 'Código Órgão', 'Tipo Documento', 'Código Favorecido', 'Valor do Pagamento Convertido pra R$'}
    final_required = {'Código Pagamento', 'Código Lista', 'Data Emissão', 'Código Favorecido', 'Valor do Pagamento em R$'}
    documents = {}
    observed = collections.defaultdict(list)
    payment_count = final_count = 0
    with zipfile.ZipFile(io.BytesIO(b)) as z:
        for row in csv_rows(z, filename+'_Despesas_Pagamento.csv', required):
            payment_count += 1
            if row['Data Emissão'] != date_br:
                raise ValueError('payment file date mismatch')
            if row['Código Órgão'] != '26298' or row['Tipo Documento'] != 'Ordem Bancária':
                continue
            doc, short = row['Código Pagamento'], row['Código Pagamento Resumido']
            if not re.fullmatch(r'\d+2026OB\d{6}', doc) or not re.fullmatch(r'2026OB\d{6}', short) or not doc.endswith(short):
                raise ValueError('invalid FNDE payment document')
            if doc in documents:
                raise ValueError('duplicate FNDE payment document')
            documents[doc] = short[-6:]
            c = digits(row['Código Favorecido'])
            if c in cn:
                value = money_cents(row['Valor do Pagamento Convertido pra R$'])
                if value is None:
                    raise ValueError('invalid payment value for target CNPJ')
                observed[(c, short[-6:])].append({'document': doc, 'listCode': None, 'kind': 'DIRECT', 'amountCents': value})
        for row in csv_rows(z, filename+'_Despesas_Pagamento_FavorecidosFinais.csv', final_required):
            final_count += 1
            if row['Data Emissão'] != date_br:
                raise ValueError('final creditor file date mismatch')
            c, doc = digits(row['Código Favorecido']), row['Código Pagamento']
            if c not in cn or doc not in documents:
                continue
            value = money_cents(row['Valor do Pagamento em R$'])
            if value is None or not re.fullmatch(r'\d+2026LC\d{6}', row['Código Lista']):
                raise ValueError('invalid target final creditor value/list identity')
            observed[(c, documents[doc])].append({'document': doc, 'listCode': row['Código Lista'], 'kind': 'LIST', 'amountCents': value})
    rows = []
    for f in facts:
        candidates = observed[(f['cnpj'], f['order'])]
        exact = [e for e in candidates if e['amountCents'] == f['amountCents']]
        # One and only one matching creditor row; refuse a duplicated or mixed-value
        # order for the same CNPJ instead of selecting/adding amounts.
        if len(exact) == 1 and len(candidates) == 1:
            status, evidence = 'MATCHED', exact[0]
        elif candidates:
            status, evidence = 'AMBIGUOUS', None
        else:
            status, evidence = 'NOT_FOUND', None
        rows.append({**f, 'status': status, 'evidence': evidence})
    return {'date': day, 'url': day_url(day), 'checkedAt': now(), 'status': 'CHECKED',
            'zipSha256': hashlib.sha256(b).hexdigest(), 'zipBytes': len(b),
            'paymentRows': payment_count, 'finalRows': final_count, 'records': rows}


def unverified_day(day, facts, status, error=None):
    return {'date': day, 'url': day_url(day), 'checkedAt': now(), 'status': status,
            'zipSha256': None, 'zipBytes': None, 'paymentRows': None, 'finalRows': None,
            'error': error, 'records': [{**f, 'status': status, 'evidence': None} for f in facts]}


def fact_key(row):
    return tuple(row.get(k) for k in ('inep', 'cnpj', 'programCode', 'action', 'installment', 'date', 'order', 'amountCents'))


def reusable(batch, facts):
    """Reuse only a fully matched exact batch; all unresolved dates are retried."""
    if not batch or batch.get('status') != 'CHECKED' or not re.fullmatch(r'[a-f0-9]{64}', batch.get('zipSha256') or ''):
        return False
    if batch.get('date')!=facts[0]['date'] or batch.get('url')!=day_url(facts[0]['date']) or not isinstance(batch.get('checkedAt'),str):
        return False
    if any(type(batch.get(k)) is not int or batch[k]<0 for k in ('zipBytes','paymentRows','finalRows')) or not batch['zipBytes']:
        return False
    records = batch.get('records', [])
    if len(records) != len(facts) or sorted(map(fact_key, records), key=str) != sorted(map(fact_key, facts), key=str):
        return False
    for row in records:
        e = row.get('evidence') or {}
        doc = e.get('document') or ''
        if row.get('status') != 'MATCHED' or e.get('amountCents') != row['amountCents'] or not re.fullmatch(r'\d+2026OB'+row['order'], doc):
            return False
        if e.get('kind') == 'LIST':
            if not re.fullmatch(r'\d+2026LC\d{6}', e.get('listCode') or ''):
                return False
        elif e.get('kind') != 'DIRECT' or e.get('listCode') is not None:
            return False
    return True


def build_report(snapshot, provenance, previous=None, refresh_all=False, fetch=download, get_dates=published_dates):
    facts = expected_facts(snapshot)
    groups = collections.defaultdict(list)
    missing = []
    for f in facts:
        if f['date'] and f['order']:
            groups[f['date']].append(f)
        else:
            missing.append({**f, 'status': 'MISSING_ORDER', 'evidence': None})
    previous_batches = {b['date']: b for b in (previous or {}).get('batches', [])} if (previous or {}).get('sourceId') == SOURCE else {}
    try:
        dates = get_dates()
        catalogue_error = None
    except Exception as e:
        dates = None
        catalogue_error = str(e)[:200]

    def one(pair):
        day, group = pair
        old = previous_batches.get(day)
        if not refresh_all and reusable(old, group):
            return old
        if dates is None:
            return unverified_day(day, group, 'INCONCLUSIVE', 'Catálogo CGU indisponível')
        if day not in dates:
            return unverified_day(day, group, 'NOT_LISTED')
        try:
            return verify_day(day, group, fetch(day_url(day), MAX_ZIP))
        except Exception as e:
            # Only bounded diagnostic; no unrelated raw data or tokens.
            return unverified_day(day, group, 'INCONCLUSIVE', type(e).__name__ + ': ' + str(e)[:180])

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        batches = list(pool.map(one, sorted(groups.items())))
    rows = missing + [row for b in batches for row in b['records']]
    counts = collections.Counter(row['status'] for row in rows)
    if len(rows) != len(facts) or set(counts) - STATUS:
        raise ValueError('verification coverage mismatch')
    matched = [row for row in rows if row['status'] == 'MATCHED']
    return {'schemaVersion': 1, 'sourceId': SOURCE, 'fiscalYear': 2026, 'snapshot': provenance,
            'generatedAt': now(), 'catalogueLastDate': max(dates) if dates else None,
            'catalogueError': catalogue_error, 'summary': {
                'expected': len(facts), 'matched': len(matched),
                'matchedSchools': len({row['inep'] for row in matched}),
                'matchedAmountCents': sum(row['amountCents'] for row in matched),
                'statusCounts': dict(counts)},
            'missingOrder': missing, 'batches': batches}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--data-dir', type=Path, default=Path('public/data'))
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--previous', type=Path)
    parser.add_argument('--refresh-all', action='store_true')
    args = parser.parse_args()
    snapshot, provenance = load_snapshot(args.data_dir)
    previous = None
    if args.previous and args.previous.is_file():
        try:
            previous = json.loads(args.previous.read_text())
        except (ValueError, OSError):
            pass
    report = build_report(snapshot, provenance, previous, args.refresh_all)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    # Do not write a timestamp-only diff when all evidence is unchanged.
    if previous and {k:v for k,v in previous.items() if k!='generatedAt'} == {k:v for k,v in report.items() if k!='generatedAt'}:
        report = previous
    tmp = args.output.with_suffix('.tmp')
    tmp.write_text(json.dumps(report, ensure_ascii=False, separators=(',', ':'))+'\n', encoding='utf8')
    tmp.replace(args.output)
    print(json.dumps({'snapshot': report['snapshot'], 'summary': report['summary']}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
