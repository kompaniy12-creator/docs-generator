// node --test tests/klient-wzory-pdf.test.cjs
// The komplet generator's PDF engine (umowa-zlecenie.js) run in node against a stand-in page: the TD standard
// contracts still come out as before (same text, same positions, page by page, as the version in git HEAD), and a
// client template with headings, points, bold and signatures renders with every field filled. Fictional data only.
// Needs pdf-lib and @pdf-lib/fontkit (the page's versions), as tools/dokumenty-pdf.test.js:
//   npm i --prefix tools/.deps --no-save --no-package-lock pdf-lib@1.17.1 @pdf-lib/fontkit@1.1.1
// Optional: KW_PDF_OUT=<dir> writes the PDFs there.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm'), { execSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
function wymagaj(n) {
  try { return require(n); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
  try { return require(path.join(ROOT, 'tools', '.deps', 'node_modules', n)); } catch (e) { return null; }
}
const PDFLib = wymagaj('pdf-lib'), fontkit = wymagaj('@pdf-lib/fontkit');
// the browser bundles of the same packages, run inside the page's context (arrays must come from one realm)
function bundle(pkg, plik) {
  const base = path.dirname((() => { try { return require.resolve(pkg + '/package.json'); } catch (e) { return require.resolve(path.join(ROOT, 'tools', '.deps', 'node_modules', pkg, 'package.json')); } })());
  return fs.readFileSync(path.join(base, 'dist', plik), 'utf8');
}
const KW = require(path.join(ROOT, 'klient-wzory.js'));
const OUT = process.env.KW_PDF_OUT || '';

// a page element that accepts anything: properties are elements too, methods return elements
function el() {
  const store = { value: '', checked: false, hidden: false, textContent: '', innerHTML: '', dataset: {}, style: {} };
  return new Proxy(function () {}, {
    get(t, k) {
      if (k in store) return store[k];
      if (k === Symbol.toPrimitive) return () => '';
      if (k === 'querySelectorAll') return () => [];
      if (k === 'getAttribute') return () => null;
      if (k === 'closest' || k === 'querySelector' || k === 'appendChild' || k === 'cloneNode') return () => el();
      if (typeof k === 'symbol') return undefined;
      return el();
    },
    set(t, k, v) { store[k] = v; return true; },
    apply() { return el(); },
  });
}
// runs one version of umowa-zlecenie.js in a fresh context; returns its globals
function silnik(zrodlo) {
  const els = {};
  const document = { getElementById: (id) => (els[id] = els[id] || el()), querySelector: () => el(), querySelectorAll: () => [], createElement: () => el(),
    head: el(), body: el(), documentElement: el(), addEventListener() {} };
  const FIX = Date.UTC(2026, 11, 1, 9, 0, 0);
  class D extends Date { constructor(...a) { if (a.length) super(...a); else super(FIX); } static now() { return FIX; } }
  const ctx = {
    document, console, setTimeout, clearTimeout, URL, Blob: class {}, FormData: class {}, Date: D, Math, JSON, Promise, Set, Map,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    // the font bytes as an ArrayBuffer of the page's own realm
    fetch: async (u) => { const b = fs.readFileSync(path.join(ROOT, String(u).split('?')[0])); return { ok: true, arrayBuffer: async () => { const x = new (vm.runInContext('Uint8Array', ctx))(b.length); x.set(b); return x.buffer; } }; },
    KlientWzory: KW, Stawki: { ready: Promise.resolve(), at: () => ({ year: 2026, wage: 4806, hourly: 31.4, from: '2026-01-01' }), zl: (n) => Number(n).toFixed(2).replace('.', ',') }, addEventListener() {}, requestIdleCallback: () => 0, crypto: { randomUUID: () => 'x' },
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(bundle('pdf-lib', 'pdf-lib.min.js'), ctx);
  vm.runInContext(bundle('@pdf-lib/fontkit', 'fontkit.umd.min.js'), ctx);
  vm.runInContext(zrodlo + '\n;globalThis.__api = { generateKomplet, loadFonts, pdfLib, renderDocs, makeCtx, plainFace, fonts: () => [fontRegular, fontBold], PDFLib: window.PDFLib, fontkit: window.fontkit };', ctx, { filename: 'umowa-zlecenie.js' });
  return ctx.__api;
}
// fictional worker and firm
function dane(typ, extra) {
  const docs = {};
  ['kwestKand', 'kwest', 'wybor', 'umowa', 'gotowka', 'rodo', 'zwiazki', 'zus', 'wykonawca', 'pit2', 'rodzina', 'ppkInfo', 'ppkRez', 'bhp', 'rowne', 'zakres', 'warunki', 'przepisy', 'zusPrac', 'zgodaPit', 'rodzic', 'zakladki'].forEach((k) => { docs[k] = false; });
  docs.umowa = true;
  return Object.assign({
    typ, tlumaczenie: { on: false, jezyk: '' },
    umowa: { stanowisko: 'kierowca', miejsce: 'Testowo, ul. Próbna 1', od: '2026-12-07', do: '2027-06-30', rodzaj: 'okreslony', wymiar: 'pełny etat', stawka: '31,40', jedn: 'godz', wyplata: '10', numer: 'UZ 7/2026', bezterminowo: false, minimalna: false, godziny: '', godzinyZmienne: false },
    umowaTpl: '', umowaZal: [],
    z: { nazwa: 'Przykładowa Gastronomia sp. z o.o.', miasto: '00-001 Testowo', ulica: 'ul. Próbna 1', iodAdres: '', iodEmail: '', nip: '1234563218', regon: '123456785', krs: '0000000000', reprezentant: 'Anna Przykładowa – Prezes Zarządu' },
    p: { nazwisko: 'Testowy-Źrebak', imiona: 'Jan Łukasz', dataur: '1990-05-17', miejsceur: 'Testowo', obywatelstwo: 'ukraińskie', pesel: '90051712345', dowod: 'FX 123456', nip: '', telefon: '+48 500 000 000', email: 'jan.testowy@example.com', konto: '', us: '', nfz: '' },
    adres: { ulica: 'Żółta', nrdom: '5', nrmiesz: '2', kod: '00-002', miejscowosc: 'Testowo', gmina: '', powiat: '', woj: '' },
    meld: null, sign: { miejscowosc: 'Testowo', data: '2026-12-03' }, docs,
    rodzina: { od: '', imienazwisko: '', pesel: '', dataur: '', adres: '', pokrew: '', dodatkowi: [] },
  }, extra || {});
}
// text and position of every drawn piece, page by page (pdf-lib content streams are deflated: read them back)
async function strony(bytes) {
  const doc = await PDFLib.PDFDocument.load(Buffer.from(bytes));
  return doc.getPages().map((p) => {
    const c = p.node.Contents(), arr = c instanceof PDFLib.PDFArray ? c.asArray() : [c];
    return arr.map((r) => {
      const s = doc.context.lookup(r);
      return Buffer.from(PDFLib.decodePDFRawStream(s).decode()).toString('latin1');
    }).join('\n');
  });
}

// every piece of text the renderer draws: { s, x, y, w, size, bold, page }
async function rysunki(S, d) {
  await S.pdfLib(); await S.loadFonts();
  const doc = await S.PDFLib.PDFDocument.create();
  doc.registerFontkit(S.fontkit);
  const [r, b] = S.fonts(), out = [];
  const reg = await doc.embedFont(r), bold = await doc.embedFont(b);
  const face = (font, isBold) => ({
    widthOfTextAtSize: (t, z) => font.widthOfTextAtSize(t, z),
    draw: (page, t, o) => { out.push({ s: t, x: o.x, y: o.y, w: font.widthOfTextAtSize(t, o.size), size: o.size, bold: isBold, page: doc.getPages().indexOf(page) }); },
  });
  S.renderDocs(S.makeCtx(doc, { pl: face(reg, false), plBold: face(bold, true) }, null), d);
  return out;
}

test('standard contracts render exactly as in git HEAD', { skip: !PDFLib && 'brak pdf-lib (zob. nagłówek)' }, async () => {
  let head;
  try { head = execSync('git show HEAD:umowa-zlecenie.js', { cwd: ROOT, encoding: 'utf8' }); } catch (e) { return; }
  const nowy = silnik(fs.readFileSync(path.join(ROOT, 'umowa-zlecenie.js'), 'utf8')), stary = silnik(head);
  for (const typ of ['zlecenie', 'praca']) {
    for (const v of [{}, { umowa: Object.assign(dane(typ).umowa, { minimalna: true, bezterminowo: true, numer: '' }) }]) {
      const d = dane(typ, v);
      Object.keys(d.docs).forEach((k) => { d.docs[k] = true; }); // the whole komplet, not only the contract
      await nowy.loadFonts(); await stary.loadFonts();
      const a = await nowy.generateKomplet(d, null), b = await stary.generateKomplet(JSON.parse(JSON.stringify(d)), null);
      assert.deepEqual(await strony(a), await strony(b), typ + ': the page content differs from HEAD');
      assert.ok(Buffer.from(a).equals(Buffer.from(b)), typ + ': the PDF files differ from HEAD');
      assert.deepEqual(await rysunki(nowy, d), await rysunki(stary, JSON.parse(JSON.stringify(d))), typ + ': drawn text differs from HEAD');
      if (OUT) fs.writeFileSync(path.join(OUT, 'standard-' + typ + (v.umowa ? '-min' : '') + '.pdf'), a);
    }
  }
});

test('client template: headings, points, bold, signatures, attachment on a new page, fields filled', { skip: !PDFLib && 'brak pdf-lib' }, async () => {
  const S = silnik(fs.readFileSync(path.join(ROOT, 'umowa-zlecenie.js'), 'utf8'));
  await S.loadFonts();
  const umowa = [
    '# UMOWA ZLECENIA', 'numer {{numer}}', 'z dnia {{data_zawarcia}}, zawarta w Testowie',
    '**Panią/Panem {{imie_nazwisko}}**, seria i nr {{dokument}}, zamieszkały/-a przy {{adres_ul}}, numer PESEL: {{pesel}},',
    '## § 1 Przedmiot umowy', '1. Przedmiotem umowy jest świadczenie usług jako **kierowca**, obejmujących:',
    '  - przewóz towarów,', '  - załadunek i rozładunek,', '2. **Podstawa prawna:** Kodeks cywilny.',
    '### Zleceniodawca może rozwiązać umowę:', '- z ważnych powodów.', '^ wyśrodkowany tekst',
    'imię i nazwisko: {{imie_nazwisko}}', 'telefon: {{telefon}}', 'e-mail: {{email}}',
    'Umowa została zawarta na czas od {{data_od}} r. do {{data_do}} r.', '[podpisy: Zleceniodawca | Zleceniobiorca]',
    '[nowa strona]', '# ZAŁĄCZNIK NR 1', '- zakres czynności', '[podpisy: Zleceniodawca | Zleceniobiorca]'].join('\n');
  const zal = ['# Załącznik nr 2', '## Klauzula informacyjna RODO', '1. **Administrator danych osobowych**', 'Imię i nazwisko Zleceniobiorcy: {{imie_nazwisko}}', '[podpis prawy: podpis zleceniobiorcy]'].join('\n');
  assert.deepEqual(KW.sprawdz(umowa), { nieznane: [], luki: [] });
  const bytes = await S.generateKomplet(dane('zlecenie', { umowaTpl: umowa, umowaZal: [{ nazwa: 'RODO', tresc: zal }] }), null);
  const doc = await PDFLib.PDFDocument.load(Buffer.from(bytes));
  assert.equal(doc.getPageCount(), 3, 'contract, its annex from a new page, the attachment from a new page');
  const r = await rysunki(S, dane('zlecenie', { umowaTpl: umowa, umowaZal: [{ nazwa: 'RODO', tresc: zal }] }));
  const tekst = r.map((x) => x.s).join(' ');
  for (const v of ['UZ 7/2026', '03.12.2026', 'Jan Łukasz Testowy-Źrebak', 'FX 123456', 'ul. Żółta 5/2, 00-002 Testowo', '90051712345', '+48 500 000 000', 'jan.testowy@example.com', '07.12.2026', '30.06.2027']) {
    assert.ok(tekst.includes(v), 'missing value: ' + v);
  }
  assert.ok(!/\.{10,}/.test(tekst), 'no dots left where the data exist');
  // nothing drawn outside the page margins (56 pt) and every page has text
  r.forEach((x) => assert.ok(x.x >= 55.9 && x.x + x.w <= 595.28 - 55.9 + 0.01, 'overflow: ' + JSON.stringify(x)));
  // bold parts drawn in bold, the rest not; bullets; title and headings centred
  assert.ok(r.some((x) => x.bold && x.s === 'kierowca'), 'bold word inside a point');
  assert.ok(r.some((x) => !x.bold && x.s.startsWith('Przedmiotem')), 'plain text of the same point');
  assert.ok(r.some((x) => x.s.startsWith('•') && x.x > 56 + 20), 'nested bullet indented');
  const tyt = r.find((x) => x.s === 'UMOWA ZLECENIA');
  assert.ok(tyt && Math.abs(tyt.x + tyt.w / 2 - 595.28 / 2) < 1, 'title centred');
  assert.deepEqual([...new Set(r.map((x) => x.page))], [0, 1, 2]);
  assert.ok(r.some((x) => x.page === 1 && x.s === 'ZAŁĄCZNIK NR 1'), 'annex from a new page');
  assert.ok(r.some((x) => x.page === 2 && x.s === 'podpis zleceniobiorcy' && x.x > 300), 'right signature caption on the attachment');
  if (OUT) fs.writeFileSync(path.join(OUT, 'klient-wzor.pdf'), bytes);
});

test('values never act as markup or reach outside the fields: "**" in the data, {{constructor}}', { skip: !PDFLib && 'brak pdf-lib' }, async () => {
  const S = silnik(fs.readFileSync(path.join(ROOT, 'umowa-zlecenie.js'), 'utf8'));
  await S.loadFonts();
  const d = dane('zlecenie', { umowaTpl: ['# UMOWA', '**Zleceniobiorca:** {{imie_nazwisko}} {{constructor}} {{__proto__}}'].join('\n') });
  d.p.imiona = '**Jan'; d.p.nazwisko = 'Testowy**';
  const r = await rysunki(S, d), tekst = r.map((x) => x.s).join(' ');
  assert.ok(!/function|native code|\[object/.test(tekst), 'no object internals printed: ' + tekst);
  assert.ok(r.some((x) => !x.bold && x.s.includes('**Jan')), 'the value is printed as typed, not bold');
  assert.ok(r.some((x) => x.bold && x.s === 'Zleceniobiorca:'), 'bold from the template still works');
});
