// node --test tests/zatrudnienie-zapis.test.cjs
// Saving a change of a worker's data (zatrudnienie-zapis.js) against a stand-in of the database function
// zatrudnienie_payload_zmien with the same rules: only changed fields, loaded values checked, the person decides.
// Fictional people only.
const test = require('node:test'), assert = require('node:assert/strict');
const Z = require('../zatrudnienie-zapis.js');

const ID = '00000000-0000-4000-8000-000000000001';
// the database: one record; `rpc` behaves as the SQL function, `brakFunkcji` as before the migration
function baza(payload, o = {}) {
  const rec = { id: ID, payload: JSON.parse(JSON.stringify(payload)) }, wywolania = [];
  const v = (x) => JSON.stringify(x === undefined ? null : x);
  const sb = {
    wywolania, rec,
    async rpc(fn, b) {
      wywolania.push(b);
      if (o.brakFunkcji) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
      if (o.przed) { o.przed(rec); o.przed = null; }
      if (b.p_id !== ID) return { data: { ok: false, powod: 'brak' }, error: null };
      if (o.odmowa) return { data: { ok: false, powod: 'odmowa' }, error: null };
      const konflikt = {};
      for (const k of Object.keys(b.p_oczekiwane || {})) if (v(rec.payload[k]) !== v(b.p_oczekiwane[k])) konflikt[k] = rec.payload[k] === undefined ? null : rec.payload[k];
      if (Object.keys(konflikt).length) return { data: { ok: false, powod: 'konflikt', konflikt }, error: null };
      for (const k of Object.keys(b.p_zmiany)) { if (b.p_zmiany[k] === null) delete rec.payload[k]; else rec.payload[k] = b.p_zmiany[k]; }
      return { data: { ok: true, id: ID, payload: JSON.parse(JSON.stringify(rec.payload)) }, error: null };
    },
    // the old path (only without the function): select payload, update the whole payload
    from() {
      const q = { _upd: null,
        select() { return q; }, eq() { return q; },
        async single() { return { data: { payload: JSON.parse(JSON.stringify(rec.payload)) }, error: null }; },
        update(x) { q._upd = x; return q; },
      };
      q.select = function () { if (q._upd) return Promise.resolve((rec.payload = q._upd.payload, { data: [{ id: ID }], error: null })); return q; };
      return q;
    },
  };
  return sb;
}

test('różnica: tylko zmienione pola; puste = brak = null = niezaznaczone', () => {
  const przed = { p_badania_do: '2028-01-01', p_karta_bezterm: undefined, k_zus: '2026-01-05', u_bezterminowo: true };
  const r = Z.roznica(przed, { p_badania_do: '2028-01-01', p_karta_do: '', p_karta_bezterm: false, k_zus: '2026-02-01', u_bezterminowo: false, p_paszport_do: '2030-01-01' });
  assert.deepEqual(r.zmiany, { k_zus: '2026-02-01', u_bezterminowo: false, p_paszport_do: '2030-01-01' });
  assert.deepEqual(r.oczekiwane, { k_zus: '2026-01-05', u_bezterminowo: true, p_paszport_do: null });
  assert.deepEqual(Z.roznica({ a: '1' }, { a: '1' }), { zmiany: {}, oczekiwane: {} });
});

test('zapis: tylko zmienione pola z wartościami z chwili otwarcia; reszta rekordu nietknięta', async () => {
  const sb = baza({ p_badania_do: '2028-01-01', z_nip: '5260001246', u_typ: 'praca' });
  const z = await Z.zapisz(sb, ID, { p_badania_do: '2029-06-30' }, { p_badania_do: '2028-01-01' });
  assert.equal(z.ok, true);
  assert.deepEqual(sb.wywolania, [{ p_id: ID, p_zmiany: { p_badania_do: '2029-06-30' }, p_oczekiwane: { p_badania_do: '2028-01-01' } }]);
  assert.deepEqual(sb.rec.payload, { p_badania_do: '2029-06-30', z_nip: '5260001246', u_typ: 'praca' });
  // nothing changed: no call at all
  assert.deepEqual(await Z.zapisz(sb, ID, {}, {}), { ok: true, payload: null, pominiete: [] });
  assert.equal(sb.wywolania.length, 1);
});

test('konflikt: ktoś zmienił pole w międzyczasie — pytanie po polsku; Anuluj zostawia obecne, OK zapisuje moje', async () => {
  // scans wrote 2029-06-30 after the page loaded 2028-01-01; the person typed 2027-12-31
  const pytania = [];
  let sb = baza({ p_badania_do: '2029-06-30', u_typ: 'praca' });
  await assert.rejects(Z.zapisz(sb, ID, { p_badania_do: '2027-12-31' }, { p_badania_do: '2028-01-01' }, { etykiety: { p_badania_do: 'Badania lekarskie do' }, pytaj: (t) => (pytania.push(t), false) }),
    (e) => e.kod === 'konflikt' && /w międzyczasie ktoś zmienił/.test(e.message) && e.konflikt.p_badania_do === '2029-06-30');
  assert.equal(sb.rec.payload.p_badania_do, '2029-06-30');
  assert.match(pytania[0], /Badania lekarskie do: teraz w Rejestrze 30\.06\.2029, Twoja zmiana 31\.12\.2027/);
  sb = baza({ p_badania_do: '2029-06-30' });
  const z = await Z.zapisz(sb, ID, { p_badania_do: '2027-12-31' }, { p_badania_do: '2028-01-01' }, { pytaj: () => true });
  assert.equal(z.ok, true);
  assert.equal(sb.rec.payload.p_badania_do, '2027-12-31');
  // the second attempt expects what the person was shown, so a third change in between would be caught again
  assert.deepEqual(sb.wywolania[1].p_oczekiwane, { p_badania_do: '2029-06-30' });
});

test('konflikt bez sporu: ktoś wpisał już tę samą wartość — zapis reszty bez pytania', async () => {
  const sb = baza({ p_badania_do: '2029-06-30', k_zus: null });
  const z = await Z.zapisz(sb, ID, { p_badania_do: '2029-06-30', k_zus: '2026-11-27' }, { p_badania_do: '2028-01-01', k_zus: null }, { pytaj: () => assert.fail('nie pytać') });
  assert.equal(z.ok, true);
  assert.deepEqual(sb.rec.payload, { p_badania_do: '2029-06-30', k_zus: '2026-11-27' });
});

test('import: pole wypełnione w międzyczasie zostaje, reszta się zapisuje', async () => {
  const sb = baza({ p_pesel: '' }, { przed: (r) => { r.payload.p_pesel = '90010112345'; } });
  const z = await Z.zapisz(sb, ID, { p_pesel: '85020212345', p_adres: 'ul. Testowa 1' }, { p_pesel: '', p_adres: null }, { pomijaj: true });
  assert.deepEqual([z.ok, z.pominiete], [true, ['p_pesel']]);
  assert.deepEqual(sb.rec.payload, { p_pesel: '90010112345', p_adres: 'ul. Testowa 1' });
});

test('brak rekordu, brak uprawnienia — czytelne komunikaty; null usuwa klucz', async () => {
  await assert.rejects(Z.zapisz(baza({}), 'inny', { a: '1' }, {}), (e) => e.kod === 'brak' && /Nie znaleziono/.test(e.message));
  await assert.rejects(Z.zapisz(baza({}, { odmowa: true }), ID, { a: '1' }, {}), (e) => e.kod === 'odmowa' && /brak uprawnienia/.test(e.message));
  const sb = baza({ k_zus: '2026-01-05', x: 1 });
  await Z.zapisz(sb, ID, { k_zus: null }, { k_zus: '2026-01-05' });
  assert.deepEqual(sb.rec.payload, { x: 1 });
});

test('przed migracją (brak funkcji): dotychczasowy zapis, ale z tym samym sprawdzeniem wartości', async () => {
  let sb = baza({ p_badania_do: '2028-01-01', u_typ: 'praca' }, { brakFunkcji: true });
  assert.equal((await Z.zapisz(sb, ID, { p_badania_do: '2029-06-30' }, { p_badania_do: '2028-01-01' })).ok, true);
  assert.deepEqual(sb.rec.payload, { p_badania_do: '2029-06-30', u_typ: 'praca' });
  sb = baza({ p_badania_do: '2030-01-01' }, { brakFunkcji: true });
  await assert.rejects(Z.zapisz(sb, ID, { p_badania_do: '2029-06-30' }, { p_badania_do: '2028-01-01' }, { pytaj: () => false }), (e) => e.kod === 'konflikt');
  assert.equal(sb.rec.payload.p_badania_do, '2030-01-01');
});
