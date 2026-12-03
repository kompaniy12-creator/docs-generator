// node --test tests/zus-termin.test.cjs
// The ZUS registration deadline (zus-termin.js): u_od + 7 days moved past Saturdays and statutory days off,
// and the warning state for a form sent at a given moment (office Mon–Fri 9–17 Warsaw, short = fewer than 8 office hours).
const test = require('node:test'), assert = require('node:assert/strict');
const Z = require('../zus-termin.js');

// a Warsaw wall-clock moment (winter +01:00, summer +02:00)
const zima = (s) => new Date(s + ':00+01:00'), lato = (s) => new Date(s + ':00+02:00');

test('termin: zwykły dzień roboczy — u_od + 7 dni', () => {
  assert.equal(Z.termin('2027-01-12'), '2027-01-19'); // Tue -> Tue
  const s = Z.stan('2027-01-12', zima('2027-01-14T10:00'));
  assert.equal(s.stan, 'ok'); assert.equal(s.termin, '2027-01-19');
});

test('termin w sobotę -> poniedziałek (art. 115 KC)', () => {
  assert.equal(Z.termin('2027-01-09'), '2027-01-18'); // 16.01.2027 is a Saturday
});

test('termin w święto: 1 XI, 11 XI, 24–26 XII, poniedziałek wielkanocny 2027', () => {
  assert.equal(Z.termin('2027-10-25'), '2027-11-02'); // 1.11.2027 Monday
  assert.equal(Z.termin('2027-11-04'), '2027-11-12'); // 11.11.2027 Thursday
  assert.equal(Z.termin('2026-12-18'), '2026-12-28'); // 25.12 Fri, 26.12 Sat, 27.12 Sun
  assert.equal(Z.termin('2026-12-17'), '2026-12-28'); // 24.12 (day off since 2025), then 25–27
  assert.equal(Z.termin('2027-03-22'), '2027-03-30'); // Easter Monday 29.03.2027
});

test('wysłane w dniu terminu o 18:00 — 0 godzin biura, krótki termin', () => {
  const s = Z.stan('2027-01-12', zima('2027-01-19T18:00'));
  assert.equal(s.stan, 'krotki_termin'); assert.equal(s.godzin, 0);
  // the same day in office hours: what is left of the day
  assert.equal(Z.stan('2027-01-12', zima('2027-01-19T10:00')).godzin, 7);
  assert.equal(Z.stan('2027-01-12', zima('2027-01-19T08:00')).godzin, 8);
  // summer time: 16:30 on the deadline day leaves half an hour
  const l = Z.stan('2027-06-01', lato('2027-06-08T16:30'));
  assert.equal(l.stan, 'krotki_termin'); assert.equal(l.godzin, 0.5);
});

test('piątek wieczorem, termin w poniedziałek — 8 godzin (cały poniedziałek), granica N = 8', () => {
  const s = Z.stan('2027-01-11', zima('2027-01-15T18:00')); // deadline Mon 18.01.2027
  assert.equal(s.termin, '2027-01-18'); assert.equal(s.godzin, 8);
  assert.equal(s.stan, Z.MIN_GODZIN > 8 ? 'krotki_termin' : 'ok'); // "fewer than N": exactly 8 is not short
  // Monday 9:30: 7.5 hours left -> short
  assert.equal(Z.stan('2027-01-11', zima('2027-01-18T09:30')).stan, 'krotki_termin');
  // Friday 10:00: 7 + 8 hours -> ok
  assert.equal(Z.stan('2027-01-11', zima('2027-01-15T10:00')).stan, 'ok');
});

test('po terminie: termin przed dzisiejszą datą w Warszawie', () => {
  const s = Z.stan('2026-11-20', zima('2026-12-03T12:00')); // deadline 27.11.2026
  assert.equal(s.stan, 'po_terminie'); assert.equal(s.termin, '2026-11-27');
  // 23:30 UTC on the deadline day is already the next day in Warsaw
  assert.equal(Z.stan('2027-01-12', new Date('2027-01-19T23:30:00Z')).stan, 'po_terminie');
  assert.equal(Z.stan('2027-01-12', new Date('2027-01-19T22:30:00Z')).stan, 'krotki_termin');
});

test('data rozpoczęcia w przyszłości i dzisiaj: bez ostrzeżenia', () => {
  assert.equal(Z.stan('2027-02-01', zima('2027-01-12T10:00')).stan, 'ok');
  assert.equal(Z.stan('2027-01-12', zima('2027-01-12T22:00')).stan, 'ok'); // today, late evening: still 5 office days
  assert.equal(Z.stan('2026-12-24', zima('2026-12-24T20:00')).stan, 'ok'); // today, before the Christmas days off
});

test('brak lub zła data: nic', () => {
  for (const v of ['', null, undefined, '2027-13-45', '2027-02-30', '12.01.2027']) { assert.equal(Z.stan(v, zima('2027-01-12T10:00')), null); assert.equal(Z.termin(v), ''); }
});

test('teksty: data terminu, podstawa prawna, kontakt; brak tekstu dla ok', () => {
  const a = Z.tekst(Z.stan('2026-11-20', zima('2026-12-03T12:00')));
  assert.match(a.tekst, /art\. 36 ust\. 4 ustawy o systemie ubezpieczeń społecznych/);
  assert.match(a.tekst, /termin minął 27\.11\.2026/);
  assert.match(a.tekst, /pracodawca jako płatnik składek/);
  const b = Z.tekst(Z.stan('2027-01-12', zima('2027-01-19T18:00')));
  assert.match(b.tekst, /do 19\.01\.2027/);
  assert.match(b.tekst, /w godz\. 9–17/);
  assert.equal(Z.tekst(Z.stan('2027-02-01', zima('2027-01-12T10:00'))), null);
  assert.equal(Z.tekst(null), null);
});
