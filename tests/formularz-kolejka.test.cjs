// node --test tests/formularz-kolejka.test.cjs
// Sending the worker form and keeping it on the device while the server does not answer (formularz-kolejka.js),
// against a stand-in of the server with the rules of formularz_idempotencja.sql: one row per id, a file already in
// its place answered "Duplicate", the debt block refused with hint td_obsluga_wstrzymana. Fictional people only.
const test = require('node:test'), assert = require('node:assert/strict');
const K = require('../formularz-kolejka.js');

const DATA = { p_imiona: 'Jan', p_nazwisko: 'Testowy', z_nip: '1234567890', z_email: 'firma@example.com' };
const plik = (name, type = 'image/jpeg', size = 10) => { const b = new Blob([new Uint8Array(size)], { type }); b.name = name; return b; };
const rec = () => K.rekord('00000000-0000-4000-8000-0000000000aa', JSON.parse(JSON.stringify(DATA)),
  [{ cat: 'tozsamosc', label: 'Paszport', file: plik('pass.JPG') }, { cat: 'pobyt', label: 'Pobyt', file: plik('karta', '') }], new Date('2026-12-04T10:00:00Z'));

// the server: rows by id, files by path; `awaria` = no answer (thrown, like a timeout) / a status for the next calls
function serwer(o = {}) {
  const s = { wiersze: new Map(), pliki: new Set(), wywolania: [], powiadom: 0, awaria: o.awaria || null, poZapisie: o.poZapisie || null, blokada: !!o.blokada, rpc: o.rpc !== false };
  const odp = (status, body) => ({ status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
  s.fetch = async (url, init) => {
    const u = new URL(url), sciezka = u.pathname;
    s.wywolania.push(sciezka);
    if (sciezka.endsWith('/functions/v1/powiadom')) { s.powiadom++; return odp(200, { ok: true }); }
    if (s.awaria && s.awaria.ile > 0) { s.awaria.ile--; if (s.awaria.status) return odp(s.awaria.status, { message: 'upstream' }); throw new TypeError('Failed to fetch'); }
    if (sciezka.endsWith('/rpc/zz_zgloszenie_przyjete')) {
      if (!s.rpc) return odp(404, { code: 'PGRST202', message: 'Could not find the function' });
      return odp(200, s.wiersze.has(JSON.parse(init.body).p_id));
    }
    if (sciezka.includes('/storage/v1/object/zatrudnienie-dokumenty/')) {
      const p = sciezka.split('/zatrudnienie-dokumenty/')[1];
      assert.ok(init.body instanceof FormData);
      if (s.pliki.has(p)) return odp(400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
      s.pliki.add(p); return odp(200, { Key: p });
    }
    if (sciezka.endsWith('/rest/v1/zatrudnienie_zgloszenia')) {
      const b = JSON.parse(init.body);
      // a_zgl_idempotencja fires before windykacja_formularz
      if (s.wiersze.has(b.id)) return odp(409, { code: '23505', message: 'To zgłoszenie zostało już przyjęte.', hint: 'td_zgloszenie_przyjete' });
      if (s.blokada) return odp(400, { code: 'P0001', message: 'Przyjmowanie zgłoszeń dla tej firmy jest obecnie wstrzymane.', hint: 'td_obsluga_wstrzymana' });
      s.wiersze.set(b.id, b);
      if (s.poZapisie) { const f = s.poZapisie; s.poZapisie = null; return f(); } // the answer is lost
      return odp(201);
    }
    return odp(404, {});
  };
  return s;
}
function pamiec() {
  const m = new Map();
  return { m, zapisz: async (r) => { m.set(r.klucz, r); }, usun: async (k) => { m.delete(k); }, lista: async () => [...m.values()] };
}

test('klasyfikuj: 2xx ok, 409/23505 duplikat, sieć/408/429/5xx ponów, inne 4xx błąd', () => {
  assert.equal(K.klasyfikuj(201, {}), 'ok');
  assert.equal(K.klasyfikuj(409, { code: '23505' }), 'duplikat');
  for (const s of [0, 408, 429, 500, 502, 503, 504, 522, 544]) assert.equal(K.klasyfikuj(s, {}), 'ponow', String(s));
  assert.equal(K.klasyfikuj(400, { code: 'P0001', hint: 'td_obsluga_wstrzymana' }), 'blad');
  assert.equal(K.klasyfikuj(403, { code: '42501' }), 'blad');
  // too many submissions: shown at the first send, waited out for a submission already kept
  assert.equal(K.klasyfikuj(400, { message: 'Za dużo zgłoszeń w krótkim czasie.' }), 'blad');
  assert.equal(K.klasyfikuj(400, { message: 'Za dużo zgłoszeń w krótkim czasie.' }, true), 'ponow');
});

test('rekord: ścieżki w folderze klucza, typ dla pliku bez typu', () => {
  const r = rec();
  assert.deepEqual(r.pliki.map((p) => p.path), ['00000000-0000-4000-8000-0000000000aa/tozsamosc/1.jpg', '00000000-0000-4000-8000-0000000000aa/pobyt/2.karta']);
  assert.equal(r.pliki[1].blob.type, 'image/jpeg');
  // the shape the insert policy allows
  r.pliki.forEach((p) => assert.match(p.path, /^([0-9a-f-]{36}|[0-9]{10,16})\/[a-z_]{2,20}\/[0-9]{1,3}\.[^/]{1,80}$/));
  assert.match(K.nowyKlucz(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('wysłanie bez kłopotów: 2 pliki, wiersz z id = klucz, jedno powiadomienie', async () => {
  const s = serwer(), r = rec();
  const w = await K.wyslij(r, { fetch: s.fetch });
  assert.equal(w.stan, 'ok');
  assert.equal(s.pliki.size, 2);
  const row = s.wiersze.get(r.klucz);
  assert.equal(row.status, 'nowe'); assert.equal(row.worker_name, 'Jan Testowy'); assert.deepEqual(row.doc_paths, r.pliki.map((p) => p.path));
  assert.equal(s.powiadom, 1);
  assert.ok(!s.wywolania.some((x) => x.includes('/rpc/')), 'the first send does not ask');
});

test('brak sieci przy drugim pliku: ponów, pierwszy plik zapamiętany jako wysłany', async () => {
  const s = serwer(), r = rec();
  let n = 0; const f = (u, i) => (u.includes('/storage/') && ++n === 2 ? Promise.reject(new TypeError('Failed to fetch')) : s.fetch(u, i));
  const w = await K.wyslij(r, { fetch: f });
  assert.equal(w.stan, 'ponow');
  assert.deepEqual(r.wgrane, [r.pliki[0].path]);
  assert.equal(s.wiersze.size, 0);
});

test('limit czasu: brak odpowiedzi = ponów (AbortController)', async () => {
  const r = rec();
  const wisi = (u, init) => new Promise((_, nie) => init.signal.addEventListener('abort', () => nie(new DOMException('aborted', 'AbortError'))));
  const w = await K.wyslij({ ...r, pliki: [] }, { fetch: wisi, limit: 30 });
  assert.equal(w.stan, 'ponow');
});

test('502/503/504/522/544 przy zapisie wiersza: ponów, nic nie zapisane', async () => {
  for (const st of [502, 503, 504, 522, 544]) {
    const s = serwer(), r = rec();
    const f = (u, i) => (u.endsWith('/zatrudnienie_zgloszenia') ? Promise.resolve({ status: st, text: async () => '<html>' }) : s.fetch(u, i));
    assert.equal((await K.wyslij(r, { fetch: f })).stan, 'ponow', String(st));
    assert.equal(s.wiersze.size, 0);
  }
});

test('blokada windykacyjna i zły plik: błąd jak dotąd, nie do kolejki', async () => {
  const s = serwer({ blokada: true });
  const w = await K.wyslij(rec(), { fetch: s.fetch });
  assert.equal(w.stan, 'blad'); assert.equal(w.blad.hint, 'td_obsluga_wstrzymana');
  assert.equal(s.powiadom, 0);
  const f = async (u) => (u.includes('/storage/') ? { status: 400, text: async () => JSON.stringify({ statusCode: '415', error: 'invalid_mime_type', message: 'mime type image/svg+xml is not supported' }) } : { status: 201, text: async () => '' });
  const w2 = await K.wyslij(rec(), { fetch: f });
  assert.equal(w2.stan, 'blad'); assert.match(w2.blad.message, /nie został przyjęty — dozwolone są zdjęcia i PDF do 20 MB/);
});

test('odpowiedź zgubiona po zapisie: ponowienie z kolejki nie tworzy drugiego wiersza', async () => {
  const s = serwer({ poZapisie: () => { throw new TypeError('Failed to fetch'); } }), r = rec();
  assert.equal((await K.wyslij(r, { fetch: s.fetch })).stan, 'ponow');
  assert.equal(s.wiersze.size, 1);
  // the queue asks first: stored -> ok, no file sent again
  const przed = s.pliki.size, wyw = s.wywolania.length;
  const w = await K.wyslij(r, { fetch: s.fetch, sprawdz: true, zKolejki: true });
  assert.equal(w.stan, 'ok'); assert.equal(w.juz, true);
  assert.equal(s.pliki.size, przed); assert.equal(s.wiersze.size, 1);
  assert.deepEqual(s.wywolania.slice(wyw).filter((x) => !x.endsWith('/powiadom')), ['/rest/v1/rpc/zz_zgloszenie_przyjete']);
});

test('bez funkcji sprawdzającej (przed migracją): pliki "Duplicate" i wiersz 23505 = przyjęte', async () => {
  const s = serwer({ rpc: false, poZapisie: () => { throw new TypeError('Failed to fetch'); } }), r = rec();
  await K.wyslij(r, { fetch: s.fetch });
  r.wgrane = []; // as if the device forgot which files went out
  const w = await K.wyslij(r, { fetch: s.fetch, sprawdz: true, zKolejki: true });
  assert.equal(w.stan, 'ok'); assert.equal(s.wiersze.size, 1);
  // and with the block switched on meanwhile, the stored submission is still "przyjęte", not "wstrzymane"
  s.blokada = true;
  assert.equal((await K.wyslij(r, { fetch: s.fetch, zKolejki: true })).stan, 'ok');
});

test('kolejka: zapis, ponowienia z przerwą, wysłanie i usunięcie z urządzenia', async () => {
  let t = Date.parse('2026-12-04T10:00:00Z');
  const s = serwer({ awaria: { ile: 1000 } }), baza = pamiec(), zdarzenia = [];
  const q = K.Kolejka({ baza, teraz: () => t, wyslij: (r, o) => K.wyslij(r, { ...o, fetch: s.fetch }),
    onWyslane: (r) => zdarzenia.push('wyslane ' + r.klucz), onProba: (r) => zdarzenia.push('proba ' + r.proby) });
  const r = rec(); r.utworzono = t;
  await q.zapisz(r);
  await q.ponow(false); // the first retry waits a minute
  assert.deepEqual(zdarzenia, []);
  t += 60000; await q.ponow(false);
  assert.deepEqual(zdarzenia, ['proba 1']);
  t += 60000; await q.ponow(false);
  assert.deepEqual(zdarzenia, ['proba 1', 'proba 2']);
  t += 60000; await q.ponow(false); // back-off: 2 minutes after the 2nd try
  assert.deepEqual(zdarzenia, ['proba 1', 'proba 2']);
  s.awaria = null; // the connection is back: "online" forces a try
  await q.ponow(true);
  assert.deepEqual(zdarzenia, ['proba 1', 'proba 2', 'wyslane ' + r.klucz]);
  assert.equal(baza.m.size, 0, 'deleted after success');
  assert.equal(s.wiersze.size, 1); assert.equal(s.powiadom, 1);
});

test('kolejka: odrzucone (4xx) i starsze niż 7 dni są usuwane', async () => {
  const t = Date.parse('2026-12-11T10:00:01Z'), baza = pamiec(), z = [];
  const s = serwer({ blokada: true });
  const q = K.Kolejka({ baza, teraz: () => t, wyslij: (r, o) => K.wyslij(r, { ...o, fetch: s.fetch }),
    onOdrzucone: (r, e) => z.push('odrzucone ' + e.hint), onWygasle: (r) => z.push('wygasle ' + r.klucz) });
  const stary = rec(); stary.klucz = 'stary'; stary.utworzono = Date.parse('2026-12-04T10:00:00Z');
  const nowy = rec(); nowy.klucz = '00000000-0000-4000-8000-0000000000bb'; nowy.utworzono = t - 1000;
  await baza.zapisz(stary); await baza.zapisz(nowy);
  await q.ponow(true);
  assert.deepEqual(z, ['wygasle stary', 'odrzucone td_obsluga_wstrzymana']);
  assert.equal(baza.m.size, 0);
  assert.ok(!s.wywolania.some((x) => x.includes('stary')));
});

test('opóźnienie: 1, 2, 4… min, najwyżej 15 min', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(K.opoznienie), [60000, 120000, 240000, 480000, 900000, 900000]);
});
