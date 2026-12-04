"""python3 -I tools/wfirma-faktury/test_wczytaj.py — the loader on a FICTIONAL file (test/linie.txt), with nothing sent."""
import importlib.util, json, os, subprocess, sys, tempfile, unittest

sys.dont_write_bytecode = True  # no __pycache__ next to the tool

TU = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('wczytaj', os.path.join(TU, 'wczytaj.py'))
w = importlib.util.module_from_spec(spec)
spec.loader.exec_module(w)
PLIK = os.path.join(TU, 'test', 'linie.txt')


def kopia(zmien):
    with open(PLIK, encoding='utf-8') as f:
        linie = f.read().splitlines()
    linie = zmien(linie)
    t = tempfile.NamedTemporaryFile('w', suffix='.txt', delete=False, encoding='utf-8')
    t.write('\n'.join(linie) + '\n')
    t.close()
    return t.name


class Wczytaj(unittest.TestCase):
    def test_tresc_proby(self):
        meta, f, bledy = w.czytaj(PLIK)
        self.assertEqual((len(f), bledy, f[0]['numer'], f[1]['nip'], f[2]['stan']), (3, [], 'FV 1/11/2026', None, 'paid'))
        b = w.tresc(meta, f, bledy, real=False)
        self.assertEqual((b['action'], b['dry'], b['dane']['firma'], b['dane']['pelny'], b['dane']['firma_ok'], b['dane']['od'], b['dane']['do']),
                         ('import_panel', True, '767942', True, True, '2024-01', '2026-12'))
        self.assertTrue(w.tresc(meta, f, bledy, real=True)['dry'] is False)

    def test_zla_linia_to_niepelne(self):
        p = kopia(lambda l: l + ['["za","malo"]', '{zepsute'])
        try:
            meta, f, bledy = w.czytaj(p)
            self.assertEqual((len(f), len(bledy)), (3, 2))
            b = w.tresc(meta, f, bledy, real=True)
            self.assertFalse(b['dane']['pelny'])
            self.assertIn('linie odrzucone przez wczytaj.py: 2', b['dane']['uwagi'])
        finally:
            os.unlink(p)

    def test_obca_firma_i_brak_meta(self):
        for zmien in (lambda l: [l[0].replace('"767942"', '"111111"')] + l[1:], lambda l: l[1:], lambda l: [l[0].replace('"nip_zrodlo"]', '"inne"]')] + l[1:]):
            p = kopia(zmien)
            try:
                with self.assertRaises(SystemExit):
                    w.czytaj(p)
            finally:
                os.unlink(p)

    def test_podsumowanie_bez_nazw(self):
        meta, f, bledy = w.czytaj(PLIK)
        s = w.podsumowanie(meta, f, bledy)
        self.assertIn('3 faktur (paid: 1, unpaid: 2)', s)
        self.assertIn('otwarte bez NIP: 1', s)
        self.assertNotIn('Testow', s)

    def test_odpowiedz_same_liczby(self):
        c = {'ok': True, 'wierszy': 3, 'uwagi': ['FV 1/11/2026: brak NIP'], 'roznice': {'nowe': 1, 'nowo_oplacone': {'ile': 1, 'pln': 1230, 'numery': ['FV 1/11/2026']}},
             'sprawdz': {'odblokowane': 0, 'czeka': [{'klient': '9990000020', 'powod': 'x'}]}}
        o = w.same_liczby(c)
        self.assertEqual(o, {'ok': True, 'wierszy': 3, 'uwagi': 1, 'roznice': {'nowe': 1, 'nowo_oplacone': {'ile': 1, 'pln': 1230, 'numery': 1}}, 'sprawdz': {'odblokowane': 0, 'czeka': 1}})
        self.assertNotIn('9990000020', json.dumps(o))

    def test_cli_bez_wysylki(self):
        r = subprocess.run([sys.executable, '-I', os.path.join(TU, 'wczytaj.py'), PLIK, '--bez-wysylki'], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('bez wysyłki', r.stdout)
        self.assertIn('tryb dry', r.stdout)
        for x in ('Alfa', 'Testow', '9990000020', '1234567802', 'FV '):
            self.assertNotIn(x, r.stdout)


if __name__ == '__main__':
    unittest.main()
