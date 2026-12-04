"""Lines of zbierz.js ("#META {...}" + one JSON array per invoice) -> the action import_panel of the function windykacja.
Usage: uv run python -I tools/wfirma-faktury/wczytaj.py ~/Downloads/wfirma-faktury-YYYYMMDD-HHMM.txt [--real] [--bez-wysylki]
  default       dry run in the function: it plans the load and answers with the counts; nothing is written
  --real        writes windykacja_faktury (and, after a complete collection, runs the windykacja check at once)
  --bez-wysylki reads and checks the file only, sends nothing (no database, no network)
The cron key never leaves the database: the call is made by pg_net with the key from Vault. Only counts are printed, in
both modes (no buyer names, no NIPs, no invoice lines or numbers): whatever reads this terminal sees no personal data.
Delete the file afterwards."""
import json, os, re, secrets, subprocess, sys, tempfile, time

BIURO = '767942'
POLA = ['numer', 'wfirma_id', 'ksef', 'data', 'termin', 'razem', 'zaplacono', 'pozostalo', 'waluta', 'stan', 'nip', 'nabywca', 'typ', 'nip_zrodlo']
URL = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/windykacja'


def czytaj(sciezka):
    """-> (meta, faktury, błędy). Refuses a file without META, of another firm, or with other fields."""
    meta, faktury, bledy = None, [], []
    with open(sciezka, encoding='utf-8') as f:
        for i, l in enumerate(f, 1):
            l = l.strip()
            if not l:
                continue
            if l.startswith('#META '):
                meta = json.loads(l[6:])
                continue
            try:
                a = json.loads(l)
            except ValueError:
                bledy.append(f'linia {i}: nie JSON')
                continue
            if not isinstance(a, list) or len(a) != len(POLA):
                bledy.append(f'linia {i}: {len(a) if isinstance(a, list) else "?"} pól zamiast {len(POLA)}')
                continue
            faktury.append(dict(zip(POLA, a)))
    if not meta:
        raise SystemExit('Brak linii #META — plik nie pochodzi z zbierz.js.')
    if str(meta.get('firma')) != BIURO:
        raise SystemExit(f'Plik z innej firmy niż biuro ({meta.get("firma")}).')
    if meta.get('pola') != POLA:
        raise SystemExit('Inne pola niż oczekuje wczytaj.py — zaktualizuj oba skrypty razem.')
    return meta, faktury, bledy


def tresc(meta, faktury, bledy, real):
    """The request body for import_panel. A collection with bad lines is never complete."""
    dane = {
        'firma': BIURO, 'firma_ok': meta.get('firma_ok') is True, 'pobrano_at': meta.get('pobrano_at'),
        'od': meta.get('od'), 'do': meta.get('do'), 'pelny': meta.get('pelny') is True and not bledy,
        'uwagi': ([f'linie odrzucone przez wczytaj.py: {len(bledy)}'] if bledy else []) + list(meta.get('uwagi') or [])[:20] + list(meta.get('bledy') or [])[:9],
        'faktury': faktury,
    }
    return {'action': 'import_panel', 'dry': not real, 'dane': dane}


def podsumowanie(meta, faktury, bledy):
    stany = {}
    for f in faktury:
        stany[f.get('stan')] = stany.get(f.get('stan'), 0) + 1
    otwarte = [f for f in faktury if f.get('stan') != 'paid']
    zle = [m.get('m') for m in meta.get('miesiace') or [] if not m.get('ok')]
    return (f"plik: {len(faktury)} faktur ({', '.join(f'{k}: {v}' for k, v in sorted(stany.items(), key=lambda x: str(x[0])))}), "
            f"okno {meta.get('od')}–{meta.get('do')}, pełne: {'tak' if meta.get('pelny') and not bledy else 'NIE'}"
            + (f' (miesiące z błędem: {", ".join(zle)})' if zle else '')
            + f", otwarte bez NIP: {sum(1 for f in otwarte if not f.get('nip'))}, złe linie: {len(bledy)}, zebrano: {meta.get('pobrano_at')}")


def same_liczby(o):
    """The function's answer for the terminal: every list becomes its length, so no invoice numbers, notes or NIPs."""
    if isinstance(o, dict):
        return {k: same_liczby(v) for k, v in o.items()}
    if isinstance(o, list):
        return len(o)
    return o


def wyslij(body):
    j = json.dumps(body, ensure_ascii=False)
    tag = '$J' + secrets.token_hex(4) + '$'
    assert tag not in j
    sql = ("select net.http_post(url:='" + URL + "', "
           "headers:=jsonb_build_object('Content-Type','application/json','x-cron-key',(select decrypted_secret from vault.decrypted_secrets where name='cron_key')), "
           "body:=" + tag + j + tag + "::jsonb, timeout_milliseconds:=150000) as id;")
    with tempfile.NamedTemporaryFile('w', suffix='.sql', delete=False, encoding='utf-8') as t:
        t.write(sql)
    try:
        out = subprocess.run(['supabase', 'db', 'query', '--linked', '-f', t.name, '-o', 'json'], capture_output=True, text=True).stdout
    finally:
        os.unlink(t.name)
    m = re.search(r'"id":\s*(\d+)', out)
    if not m:
        raise SystemExit('pg_net nie przyjął żądania: ' + out[:300])
    rid = m.group(1)
    for _ in range(60):
        time.sleep(3)
        r = subprocess.run(['supabase', 'db', 'query', '--linked', f'select status_code, content from net._http_response where id={rid}', '-o', 'json'], capture_output=True, text=True).stdout
        if '"status_code"' not in r:
            continue
        try:
            row = json.loads(r[r.index('{'):r.rindex('}') + 1])['rows'][0]
            c = json.loads(row['content'])
        except Exception:
            print('Nieczytelna odpowiedź funkcji (pg_net id ' + rid + ') — sprawdź logi funkcji windykacja.')
            return None
        print('HTTP', row.get('status_code'))
        print(json.dumps(same_liczby(c), ensure_ascii=False, indent=1)[:6000])
        return c
    raise SystemExit(f'Brak odpowiedzi funkcji po 3 minutach (pg_net id {rid}).')


def main(argv):
    pliki = [a for a in argv[1:] if not a.startswith('--')]
    if len(pliki) != 1:
        raise SystemExit(__doc__)
    real, offline = '--real' in argv, '--bez-wysylki' in argv
    meta, faktury, bledy = czytaj(pliki[0])
    print(podsumowanie(meta, faktury, bledy))
    for b in bledy[:10]:
        print('  ', b)
    body = tresc(meta, faktury, bledy, real)
    if offline:
        print(f"bez wysyłki: {len(json.dumps(body, ensure_ascii=False)) // 1024} KB, tryb {'REAL' if real else 'dry'}")
        return body
    wyslij(body)
    print(f"tryb: {'REAL' if real else 'dry (nic nie zapisano)'}")
    return body


if __name__ == '__main__':
    main(sys.argv)
