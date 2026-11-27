"""Lines "nip;wfirma_id;Nazwisko Imię;U;od;do" (from zbierz.js) -> the JSON of wfirma-zgodnosc -> load it.
Usage: uv run python tools/wfirma-sverka/wczytaj.py LINES_FILE [--real]   (default: dry run)
The cron key never leaves the database: the call is made by pg_net with the key from Vault."""
import json, subprocess, sys, time, datetime, re, tempfile, os
src, real = sys.argv[1], '--real' in sys.argv
firmy = {}
for l in open(src, encoding='utf-8'):
    p = l.rstrip('\n').split(';')
    if len(p) != 6: continue
    nip, fid, name, u, od, do = p
    f = firmy.setdefault(nip, {'nip': nip, 'nazwa': None, 'wfirma_id': fid or None, 'pracownicy': []})
    f['pracownicy'].append({'nazwisko_imie': name, 'umowa': u if u in 'PZDO?' else '?', 'od': od or None, 'do': do or None})
dane = {'pobrano_at': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'firmy': list(firmy.values())}
body = {'action': 'wczytaj', 'dry': not real, 'dane': dane}
if real: body['kto'] = 'system: cotygodniowa zgodność z wFirma'
j = json.dumps(body, ensure_ascii=False)
assert '$J$' not in j
sql = ("select net.http_post(url:='https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/wfirma-zgodnosc', "
       "headers:=jsonb_build_object('Content-Type','application/json','x-cron-key',(select decrypted_secret from vault.decrypted_secrets where name='cron_key')), "
       "body:=$J$" + j + "$J$::jsonb, timeout_milliseconds:=120000) as id;")
with tempfile.NamedTemporaryFile('w', suffix='.sql', delete=False, encoding='utf-8') as t: t.write(sql)
out = subprocess.run(['supabase', 'db', 'query', '--linked', '-f', t.name], capture_output=True, text=True).stdout
os.unlink(t.name)
rid = re.search(r'"id":\s*(\d+)', out).group(1)
for _ in range(40):
    time.sleep(3)
    r = subprocess.run(['supabase', 'db', 'query', '--linked', f'select status_code, content from net._http_response where id={rid}'], capture_output=True, text=True).stdout
    m = re.search(r'"content":\s*"(.*)",\s*\n\s*"status_code":\s*(\d+)', r, re.S) or re.search(r'"status_code":\s*(\d+)', r)
    if '"status_code"' in r:
        try:
            c = json.loads(json.loads(r[r.index('{'):])['rows'][0]['content'])
            c.pop('plan', None)
            print(json.dumps(c, ensure_ascii=False, indent=1)[:4000])
        except Exception:
            print(r[:4000])
        break
print(f"firm: {len(firmy)}, osób: {sum(len(f['pracownicy']) for f in firmy.values())}, tryb: {'REAL' if real else 'dry'}")
