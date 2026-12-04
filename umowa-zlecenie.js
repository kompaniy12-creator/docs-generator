// ---------------- PDF libraries, loaded on demand ----------------
// pdf-lib + fontkit (~545 KB compressed) and mammoth (DOCX, ~140 KB) are not part of the page load any more: the
// form works at once, pdf-lib starts loading in the background when the browser is idle, and every function that
// builds a PDF waits for it (pdfLib()). Same files and versions as before, now with integrity hashes.
let PDFDocument, rgb;
const LIB_PDF = [['https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js', 'PDFLib', 'sha384-weMABwrltA6jWR8DDe9Jp5blk+tZQh7ugpCsF3JwSA53WZM9/14PjS5LAJNHNjAI'],
  ['https://unpkg.com/@pdf-lib/fontkit@1.1.1/dist/fontkit.umd.min.js', 'fontkit', 'sha384-2p6U+1mmqF10USehFeRiyG2ESG9FwIqN+jxULn5w9jjQIihSn9Pt13dVCn/Hawjn']];
const LIB_DOCX = ['https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js', 'mammoth', 'sha384-/cXAMbzovUIKbBERjPmR3SnPTh8siWr5lsvFYj1Uq4XP0yaJUZJmsh0YXyGv5P0y'];
function libScript(src, glob, sri) {
  if (window[glob]) return Promise.resolve();
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = src; s.integrity = sri; s.crossOrigin = 'anonymous';
    s.onload = ok; s.onerror = () => { s.remove(); fail(new Error('Nie udało się wczytać biblioteki (' + glob + '). Sprawdź połączenie z internetem i spróbuj ponownie.')); };
    document.head.appendChild(s);
  });
}
let pdfLibP = null;
function pdfLib() {
  if (!pdfLibP) {
    pdfLibP = (async () => {
      for (const l of LIB_PDF) await libScript(l[0], l[1], l[2]);
      ({ PDFDocument, rgb } = window.PDFLib);
    })().catch((e) => { pdfLibP = null; throw e; });
  }
  return pdfLibP;
}
// a few seconds after the page has loaded (its own data first), so the first PDF does not wait for the download
window.addEventListener('load', () => setTimeout(() => (window.requestIdleCallback || ((f) => f()))(() => { pdfLib().catch(() => {}); }), 3000));

// ---------------- Date formatters ----------------
const _monthsPL = ['stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca',
  'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia'];
function isoToPLLong(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(s => parseInt(s, 10));
  return `${d} ${_monthsPL[m - 1]} ${y} r.`;
}
function isoToPLDots(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

// ---------------- UI defaults ----------------
const today = new Date();
document.getElementById('d_data').valueAsDate = today;

// toggle meldunek fields
const mSame = document.getElementById('m_same');
const meldunekFields = document.getElementById('meldunekFields');
mSame.addEventListener('change', () => { meldunekFields.hidden = mSame.checked; });

// toggle rodzina fieldset
const docRodzina = document.getElementById('doc_rodzina');
const rodzinaFields = document.getElementById('rodzinaFields');
docRodzina.addEventListener('change', () => { rodzinaFields.hidden = !docRodzina.checked; });

// Documents per contract type, in the order of the office checklists
// ("UZ — lista" and "Akta osobowe część B"); extras not on the lists come last.
const DOC_ORDER = {
  zlecenie: ['kwest', 'wybor', 'umowa', 'gotowka', 'rodo', 'zwiazki', 'zus', 'wykonawca', 'pit2', 'rodzina', 'ppkInfo', 'ppkRez'],
  praca: ['kwestKand', 'kwest', 'rodo', 'zwiazki', 'bhp', 'rowne', 'umowa', 'zakres', 'warunki', 'przepisy', 'pit2', 'ppkInfo', 'ppkRez',
    'zusPrac', 'zgodaPit', 'rodzic', 'gotowka', 'rodzina', 'zakladki'],
};
const DOC_FIELD = {
  umowa: 'doc_umowa', kwestKand: 'doc_kwest_kand', kwest: 'doc_kwest', wybor: 'doc_wybor', gotowka: 'doc_gotowka', rodo: 'doc_rodo', zus: 'doc_zus',
  wykonawca: 'doc_wykonawca', pit2: 'doc_pit2', rodzina: 'doc_rodzina', ppkInfo: 'doc_ppk_info', ppkRez: 'doc_ppk_rez',
  bhp: 'doc_bhp', rowne: 'doc_rowne', zakres: 'doc_zakres', warunki: 'doc_warunki', przepisy: 'doc_przepisy',
  zusPrac: 'doc_zus_prac', zgodaPit: 'doc_zgoda_pit', rodzic: 'doc_rodzic', zakladki: 'doc_zakladki', zwiazki: 'doc_zwiazki',
};
// contract type -> which documents are offered
const uTyp = document.getElementById('u_typ');
function applyTyp() {
  const typ = uTyp.value === 'praca' ? 'praca' : 'zlecenie';
  document.querySelectorAll('[data-typ]').forEach((el) => { el.hidden = el.getAttribute('data-typ') !== typ; });
  // document checklist: only this type's documents, in checklist order
  const list = document.getElementById('docChecks');
  list.querySelectorAll('label.check').forEach((l) => { l.hidden = true; });
  DOC_ORDER[typ].forEach((k) => {
    const l = list.querySelector('[name="' + DOC_FIELD[k] + '"]').closest('label');
    l.hidden = false; list.appendChild(l);
  });
  const jedn = document.getElementById('u_jedn');
  if (!jedn.dataset.touched) jedn.value = typ === 'praca' ? 'mies' : 'godz';
  document.querySelectorAll('[data-typ-text]').forEach((el) => { el.textContent = el.getAttribute('data-' + typ); });
}
uTyp.addEventListener('change', applyTyp);
document.getElementById('u_jedn').addEventListener('change', (e) => { e.target.dataset.touched = '1'; });
applyTyp();

// ---------------- Company + signatories from KRS (rejestr.io) ----------------
(function initKrs() {
  const btn = document.getElementById('krsBtn'), st = document.getElementById('krsStatus');
  const box = document.getElementById('krsRep'), list = document.getElementById('krsOsoby');
  const rep = document.querySelector('[name="z_reprezentant"]');
  const syncRep = () => {
    rep.value = Array.from(list.querySelectorAll('input:checked')).map((i) => i.value).join(' oraz ');
    rep.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const freshBtn = document.getElementById('krsFresh');
  // first use downloads the firm from the register; afterwards it comes from our own base
  const run = async (fresh) => {
    btn.disabled = true; st.textContent = '⏳ Pobieram dane firmy…';
    try {
      const f = await window.Firma.lookup(document.getElementById('z_nip').value, fresh);
      if (!f.found) { st.textContent = 'Nie ma takiej firmy w KRS (jednoosobowa działalność nie jest tam wpisana) — uzupełnij dane ręcznie.'; box.hidden = true; return; }
      setVal('z_nazwa', f.nazwa); setVal('z_miasto', f.miasto); setVal('z_ulica', f.ulica);
      setVal('z_regon', f.regon); setVal('z_krs', f.krs);
      const r = f.reprezentacja || {};
      const osoby = (r.osoby || []).concat((f.prokurenci || []).map((p) => ({ imie_nazwisko: p.imie_nazwisko, funkcja: 'Prokurent' + (p.rodzaj ? ' (' + p.rodzaj + ')' : '') })));
      document.getElementById('krsSposob').textContent = (r.organ ? r.organ + ': ' : '') + (r.sposob || 'brak informacji o sposobie reprezentacji');
      list.innerHTML = '';
      // a sole right to act lets us preselect the first person; a joint one needs a human choice
      const solo = /samodzielnie|jednoosobowo|każdy/i.test(r.sposob || '') || osoby.length === 1;
      osoby.forEach((o, i) => {
        const l = document.createElement('label');
        l.className = 'check';
        l.innerHTML = '<input type="checkbox" /><span class="ct"><span></span></span>';
        l.querySelector('input').value = window.Firma.label(o);
        l.querySelector('input').checked = solo && i === 0;
        l.querySelector('.ct span').textContent = window.Firma.label(o);
        l.querySelector('input').addEventListener('change', syncRep);
        list.appendChild(l);
      });
      box.hidden = !osoby.length;
      if (osoby.length) syncRep();
      st.textContent = (f.z_pamieci ? '✓ Dane z naszej bazy firm' : '✓ Pobrano z KRS i zapisano w naszej bazie') + ' — stan na ' + new Date(f.pobrano).toLocaleDateString('pl-PL') + '.';
      freshBtn.hidden = !f.z_pamieci;
      loadUmowaTpl();
    } catch (e) { st.textContent = 'Błąd: ' + (e.message || e); }
    finally { btn.disabled = false; }
  };
  btn.addEventListener('click', () => run(false));
  freshBtn.addEventListener('click', () => { if (confirm('Pobrać aktualne dane tej firmy z KRS? (płatne zapytanie)')) run(true); });
})();

// ---------------- Further family members ----------------
// Kept as JSON in the hidden r_dodatkowi field so autosave and history carry them.
const rodzinaExtra = document.getElementById('rodzinaExtra');
const rodzinaStore = document.getElementById('r_dodatkowi');
function readRodzinaExtra() {
  try { const a = JSON.parse(rodzinaStore.value || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
function syncRodzinaExtra() {
  rodzinaStore.value = JSON.stringify(Array.from(rodzinaExtra.children).map((el) => {
    const m = {};
    el.querySelectorAll('[data-r]').forEach((i) => { m[i.getAttribute('data-r')] = i.value.trim(); });
    return m;
  }));
}
function addRodzinaExtra(m) {
  m = m || {};
  const el = document.createElement('div');
  el.style.cssText = 'margin-top:12px;padding-top:12px;border-top:1px dashed #d4dbe6';
  const inp = (key, label, type) => `<div class="field"><label>${label}</label><input type="${type || 'text'}" data-r="${key}" /></div>`;
  el.innerHTML = '<div class="row">' + inp('imienazwisko', 'Imię i nazwisko') + inp('pesel', 'PESEL') + '</div>' +
    '<div class="row three">' + inp('dataur', 'Data urodzenia', 'date') + inp('pokrew', 'Pokrewieństwo') + inp('adres', 'Adres zamieszkania') + '</div>' +
    '<button type="button" class="add-btn" style="margin:0;color:#b91c1c">Usuń tę osobę</button>';
  el.querySelectorAll('[data-r]').forEach((i) => { i.value = m[i.getAttribute('data-r')] || ''; i.addEventListener('input', syncRodzinaExtra); });
  el.querySelector('button').addEventListener('click', () => { el.remove(); syncRodzinaExtra(); });
  rodzinaExtra.appendChild(el);
}
function renderRodzinaExtra() {
  const list = readRodzinaExtra();
  rodzinaExtra.innerHTML = '';
  list.forEach(addRodzinaExtra);
}
document.getElementById('rodzinaAdd').addEventListener('click', () => { addRodzinaExtra(); syncRodzinaExtra(); });
rodzinaStore.addEventListener('change', renderRodzinaExtra); // autosave / history restore

// ---------------- Templates of the client firm (klient_wzory) ----------------
// A firm (by NIP) may have several named contract templates per contract type ("Kierowca", "Kucharz"…) and
// attachments added to every komplet of that firm or ticked by hand ("Załącznik nr 2 – Klauzula RODO").
// The contract is picked from the position (u_stanowisko) and can be changed in the list; without a firm
// template the standard contract (UMOWA_STANDARD) is used. Markup and checks: klient-wzory.js.
// Table klient_wzory (migration klient_wzory.sql); the original DOCX stays in the private bucket klient-wzory.
const KW = window.KlientWzory;
const umowaTpl = { custom: '', key: '', wszystkie: [], wybor: '', reczny: false, zal: {}, pending: null, blad: '' };
const tplStatus = document.getElementById('tplStatus');
const tplBox = document.getElementById('tplBox');
const tplText = document.getElementById('tplText');
const tplWybor = document.getElementById('tplWybor');
const tplZal = document.getElementById('tplZal');
const tplUwagi = document.getElementById('tplUwagi');
const tplEdit = document.getElementById('tplEdit');
const tplMsg = document.getElementById('tplMsg');
const tplSprawdz = document.getElementById('tplSprawdz');
const tplF = (id) => document.getElementById(id);
const zNip = document.getElementById('z_nip');
const uStan = document.getElementById('u_stanowisko');
function tplNip() { return zNip.value.replace(/\D/g, ''); }
function tplTyp() { return uTyp.value === 'praca' ? 'praca' : 'zlecenie'; }
function tplShow(msg) { tplMsg.textContent = msg; }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
// Uprawnienia szczegółowe (portal-shell.js: PortalUpr): is the function switched on for this account, and the
// sentence shown when it is not
function uprMoze(k) { return !window.PortalUpr || window.PortalUpr.moze(k); }
function uprKom(k) { return window.PortalUpr ? window.PortalUpr.komunikat(k) : 'Ta funkcja jest wyłączona dla Twojego konta.'; }
// umowaTpl.wszystkie holds the firm's templates of both contract types (the editor and the waiting client uploads
// need all of them); the komplet uses those of the type chosen in the form
const tegoTypu = () => umowaTpl.wszystkie.filter((w) => w.typ === tplTyp());
const aktywne = (rodzaj) => tegoTypu().filter((w) => w.status === 'aktywny' && w.rodzaj === rodzaj);
const wybranyWzor = () => aktywne('umowa').filter((w) => w.id === umowaTpl.wybor)[0] || null;
const wybraneZal = () => aktywne('zalacznik').filter((w) => umowaTpl.zal[w.id]);
// the submit handler awaits .pending, so an auto-generated packet never races the lookup
function loadUmowaTpl() { zBlokada(); umowaTpl.pending = fetchUmowaTpl(); return umowaTpl.pending; }
// debt (module windykacja): the shell puts the red line into #zBlokada when this firm's service is suspended
function zBlokada() { const el = document.getElementById('zBlokada'); if (el) el.setAttribute('data-blokada', tplNip()); }
async function fetchUmowaTpl() {
  const nip = tplNip(), typ = tplTyp(), key = nip + '|' + typ;
  if (umowaTpl.key !== key) { umowaTpl.reczny = false; umowaTpl.zal = {}; }
  // nothing of the previous firm stays in use while this one loads or when the lookup fails
  umowaTpl.key = key; umowaTpl.wszystkie = []; umowaTpl.custom = ''; umowaTpl.blad = '';
  if (nip.length === 10 && window.sb) {
    const r = await window.sb.from('klient_wzory')
      .select('id,typ,rodzaj,nazwa,slowa,tresc,domyslny,zaznaczony,zastepuje,stawka,kolejnosc,zrodlo,status,plik_path,plik_nazwa,uwagi,updated_at')
      .eq('nip', nip).neq('status', 'archiwalny').order('kolejnosc').order('nazwa');
    if (umowaTpl.key !== key) return; // NIP / type changed while loading
    if (r.error) umowaTpl.blad = r.error.message;
    umowaTpl.wszystkie = r.error ? [] : r.data || [];
    aktywne('zalacznik').forEach((w) => { if (!(w.id in umowaTpl.zal)) umowaTpl.zal[w.id] = w.zaznaczony !== false; });
  }
  if (!umowaTpl.reczny || !wybranyWzor()) { umowaTpl.reczny = false; wybierzAuto(); }
  renderTplPick(); renderTplEdit();
}
// the firm's template for the position typed in the form (name / keywords, without case and diacritics)
function wybierzAuto() {
  const w = KW.dopasuj(aktywne('umowa'), uStan.value);
  umowaTpl.wybor = w ? w.id : '';
}
function tplOpis() {
  const nip = tplNip();
  if (nip.length !== 10) return 'Wzór umowy: standardowy TD (podaj NIP firmy, aby użyć wzorów klienta).';
  if (umowaTpl.blad) return 'Nie udało się sprawdzić wzorów klienta: ' + umowaTpl.blad + ' — bez ponownego wczytania (zmień NIP lub odśwież stronę) zostanie użyty wzór standardowy TD.';
  const umowy = aktywne('umowa'), w = wybranyWzor(), stan = uStan.value.trim();
  const czeka = KW.opisCzekajacych(umowaTpl.wszystkie);
  let s;
  if (!tegoTypu().length) s = 'Wzór umowy: standardowy TD — ta firma nie ma własnych wzorów.';
  else if (w) {
    const jak = umowaTpl.reczny ? 'wybrany ręcznie' : KW.normalizuj(stan) && KW.dopasuj([Object.assign({}, w, { domyslny: false })], stan) ? 'dobrany do stanowiska „' + stan + '”' : 'domyślny wzór firmy';
    s = 'Wzór umowy: „' + w.nazwa + '” (wzór firmy, ' + jak + ').';
  } else if (umowy.length) s = 'Wzór umowy: standardowy TD — ' + (stan ? 'stanowisko „' + stan + '” nie pasuje do żadnego wzoru firmy' : 'brak stanowiska') + '; wybierz wzór z listy, jeśli trzeba.';
  else s = 'Wzór umowy: standardowy TD.';
  const zal = wybraneZal();
  if (zal.length) s += ' Załączniki firmy: ' + zal.map((z) => '„' + z.nazwa + '”').join(', ') + '.';
  if (czeka) s += ' ' + czeka;
  return s;
}
function renderTplPick() {
  const umowy = aktywne('umowa'), zal = aktywne('zalacznik');
  umowaTpl.custom = wybranyWzor() ? wybranyWzor().tresc : '';
  tplStatus.textContent = tplOpis();
  tplF('tplPick').hidden = !umowy.length && !zal.length;
  tplWybor.innerHTML = '<option value="">Standardowy wzór TD</option>' + umowy.map((w) => '<option value="' + esc(w.id) + '">' + esc(w.nazwa) + (w.domyslny ? ' (domyślny)' : '') + '</option>').join('');
  tplWybor.value = umowaTpl.wybor;
  tplZal.innerHTML = zal.map((w) => '<label class="check"><input type="checkbox" data-zal="' + esc(w.id) + '"' + (umowaTpl.zal[w.id] ? ' checked' : '') + ' /><span class="ct"><span>' + esc(w.nazwa) + '</span>'
    + ((w.zastepuje || []).indexOf('rodo') >= 0 ? '<small>Zastępuje standardową klauzulę RODO z kompletu.</small>' : '') + '</span></label>').join('');
  syncZastepuje(); renderUwagi();
}
tplWybor.addEventListener('change', () => { umowaTpl.wybor = tplWybor.value; umowaTpl.reczny = true; renderTplPick(); });
tplZal.addEventListener('change', (e) => { const id = e.target.getAttribute('data-zal'); if (id) { umowaTpl.zal[id] = e.target.checked; renderTplPick(); } });
uStan.addEventListener('change', () => { if (!umowaTpl.reczny) { wybierzAuto(); renderTplPick(); } });
zNip.addEventListener('change', loadUmowaTpl);
zNip.addEventListener('input', zBlokada);
uTyp.addEventListener('change', () => { if (!edytowany()) tplF('tplTypW').value = tplTyp(); loadUmowaTpl(); });
// a firm attachment may replace a standard document of the komplet (its own RODO clause): that document is
// unticked while the attachment is ticked — unless the person changed the box by hand
const zastTouched = {};
let zastBylo = new Set();
document.getElementById('docChecks').addEventListener('change', (e) => {
  // only a real click counts as the person's choice: the draft restore (autosave.js) fires change events too
  if (e.isTrusted && e.target.name) zastTouched[e.target.name] = true;
  if (e.target.name === 'doc_umowa') syncZastepuje();
});
function syncZastepuje() {
  const teraz = new Set(), um = document.querySelector('[name="doc_umowa"]');
  // the attachments are printed after the contract only (docUmowa)
  if (um && um.checked) wybraneZal().forEach((w) => (w.zastepuje || []).forEach((k) => teraz.add(k)));
  new Set([...teraz, ...zastBylo]).forEach((k) => {
    const el = DOC_FIELD[k] && document.querySelector('[name="' + DOC_FIELD[k] + '"]');
    if (el && !zastTouched[DOC_FIELD[k]]) el.checked = !teraz.has(k);
  });
  zastBylo = teraz;
}
// what is wrong with the chosen templates for these data: unknown {{fields}}, blanks nobody fills, the wage
function uwagiWzoru(d) {
  const out = [], u = d.umowa;
  [wybranyWzor()].concat(wybraneZal()).filter(Boolean).forEach((w) => {
    const s = KW.sprawdz(w.tresc);
    if (s.nieznane.length) out.push('„' + w.nazwa + '”: nieznane pola ' + s.nieznane.map((k) => '{{' + k + '}}').join(', ') + ' (zostaną kropki).');
    if (s.luki.length) out.push('„' + w.nazwa + '”: ' + s.luki.length + ' niewypełnione miejsce(a) do wpisania ręcznie, np. „' + s.luki[0] + '”.');
  });
  if (umowaTpl.blad && tplNip().length === 10) out.push('Nie udało się sprawdzić wzorów tej firmy (' + umowaTpl.blad + ') — zostanie użyty wzór standardowy TD.');
  const w = wybranyWzor();
  if (w && d.docs.umowa) {
    const k = KW.konfliktStawki(w.stawka, u.stawka, u.minimalna); if (k) out.push('„' + w.nazwa + '”: ' + k);
    // the wage written in the template is what the worker gets: it must not be below the hourly minimum either
    if (w.stawka && w.stawka !== 'minimalna') {
      const m = placaPonizejMinimum(Object.assign({}, d, { umowa: Object.assign({}, u, { stawka: w.stawka, jedn: 'godz', minimalna: false }) }));
      if (m) out.push('„' + w.nazwa + '”: stawka wpisana we wzorze — ' + m.charAt(0).toLowerCase() + m.slice(1));
    }
  }
  return out;
}
function renderUwagi() {
  const uw = tplNip().length === 10 ? uwagiWzoru(collectData()) : [];
  tplUwagi.hidden = !uw.length;
  tplUwagi.textContent = uw.length ? 'Uwaga: ' + uw.join(' ') : '';
}
['u_stawka', 'u_minimalna'].forEach((id) => document.getElementById(id).addEventListener('change', renderUwagi));

// ---- editor (staff with kadry.komplet.szablony) ----
let tplPlik = null; // DOCX read in this session, uploaded with the next save
document.getElementById('tplToggle').addEventListener('click', () => { tplBox.hidden = !tplBox.hidden; });
function renderTplEdit() {
  const id = tplEdit.value;
  tplEdit.innerHTML = '<option value="">— nowy wzór —</option>' + umowaTpl.wszystkie.map((w) => '<option value="' + esc(w.id) + '">'
    + esc(KW.etykietaWzoru(w)) + '</option>').join('');
  tplEdit.value = umowaTpl.wszystkie.some((w) => w.id === id) ? id : '';
  if (tplEdit.value !== id) wczytajDoEdycji();
}
function edytowany() { return umowaTpl.wszystkie.filter((w) => w.id === tplEdit.value)[0] || null; }
function wczytajDoEdycji() {
  const w = edytowany() || { typ: tplTyp(), rodzaj: 'umowa', nazwa: '', slowa: [], tresc: '', domyslny: false, zaznaczony: true, zastepuje: [], stawka: '' };
  tplF('tplNazwa').value = w.nazwa; tplF('tplTypW').value = w.typ === 'praca' ? 'praca' : 'zlecenie'; tplF('tplRodzaj').value = w.rodzaj; tplF('tplSlowa').value = (w.slowa || []).join(', ');
  tplF('tplStawka').value = w.stawka || ''; tplF('tplDomyslny').checked = !!w.domyslny; tplF('tplZaznaczony').checked = w.zaznaczony !== false;
  tplF('tplZastRodo').checked = (w.zastepuje || []).indexOf('rodo') >= 0; tplText.value = w.tresc || '';
  // the client's original: only a DOCX can be imported, a DOC / PDF is opened and retyped
  const rp = KW.plikRodzaj(w.plik_path), docx = rp === 'docx';
  tplF('tplOryginal').hidden = !w.plik_path;
  tplF('tplOryginal').textContent = 'Plik oryginalny' + (rp ? ' (' + rp.toUpperCase() + ')' : '');
  tplF('tplZPliku').hidden = !(w.plik_path && docx && !w.tresc);
  tplF('tplPlikInfo').hidden = !(w.plik_path && rp && !docx && !w.tresc);
  tplF('tplPlikInfo').textContent = rp && !docx ? 'Plik ' + rp.toUpperCase() + ' — otwórz oryginał i przepisz treść albo poproś klienta o DOCX.' : '';
  // the client's note: their own text, shown as text only
  const uw = w.zrodlo === 'klient' ? String(w.uwagi || '').trim() : '';
  tplF('tplKlientUwagi').hidden = !uw;
  tplF('tplKlientUwagi').textContent = uw ? 'Uwagi klienta: ' + uw : '';
  tplPlik = null; syncRodzaj(); sprawdzEdytor();
  tplShow(w.status === 'do_przygotowania' ? 'Wzór przesłany przez klienta: ' + (docx ? 'wczytaj jego plik' : 'otwórz oryginał i przepisz treść') + ', sprawdź pola {{…}} i zapisz — dopiero wtedy będzie używany.' : '');
}
function syncRodzaj() {
  const zal = tplF('tplRodzaj').value === 'zalacznik';
  tplF('tplDomyslnyL').hidden = zal; tplF('tplZaznaczonyL').hidden = !zal; tplF('tplZastRodoL').hidden = !zal;
}
tplEdit.addEventListener('change', wczytajDoEdycji);
tplF('tplRodzaj').addEventListener('change', syncRodzaj);
function sprawdzEdytor() {
  const t = tplText.value, s = KW.sprawdz(t), pola = (t.match(/\{\{\s*[^}]*?\s*\}\}/g) || []).length;
  tplSprawdz.textContent = !t.trim() ? '' : 'Pola {{…}}: ' + pola
    + (s.nieznane.length ? ' · nieznane: ' + s.nieznane.map((k) => '{{' + k + '}}').join(', ') : '')
    + (s.luki.length ? ' · niewypełnione miejsca: ' + s.luki.length + ' (np. „' + s.luki[0] + '”) — wstaw pole albo {{do_wpisania}}' : ' · brak pustych miejsc');
}
tplText.addEventListener('input', sprawdzEdytor);
document.getElementById('tplStd').addEventListener('click', () => {
  if (tplText.value.trim() && !confirm('Zastąpić treść w edytorze wzorem standardowym?')) return;
  tplText.value = UMOWA_STANDARD[tplF('tplTypW').value === 'praca' ? 'praca' : 'zlecenie']; sprawdzEdytor();
});
// DOCX -> markup (headings, points, bold, signatures kept) -> fields proposed for the usual blanks
async function wczytajDocx(buf, nazwaPliku) {
  const zla = KW.docxZaDuzy(buf);
  if (zla) throw new Error(zla);
  await libScript(LIB_DOCX[0], LIB_DOCX[1], LIB_DOCX[2]);
  const html = (await window.mammoth.convertToHtml({ arrayBuffer: buf }, KW.mammothOpcje(window.mammoth))).value;
  const p = KW.zaproponujPola(KW.htmlNaWzor(html));
  tplText.value = p.tekst;
  if (!tplF('tplNazwa').value.trim()) tplF('tplNazwa').value = KW.nazwaZPliku(nazwaPliku);
  if (/^#\s*za[łl][aą]cznik/i.test(p.tekst)) { tplF('tplRodzaj').value = 'zalacznik'; syncRodzaj(); }
  const st = KW.wykryjStawke(p.tekst);
  if (st) tplF('tplStawka').value = st;
  sprawdzEdytor();
  tplShow('Wczytano „' + nazwaPliku + '”. ' + (p.zmiany.length ? 'Wstawione pola: ' + p.zmiany.map((z) => z.pole + (z.ile > 1 ? ' ×' + z.ile : '')).join(', ') + '.' : 'Nie rozpoznano żadnego pustego miejsca.')
    + ' Sprawdź treść, nazwę i stawkę, potem zapisz wzór.');
}
document.getElementById('tplFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    if (/\.docx$/i.test(f.name)) { await wczytajDocx(await f.arrayBuffer(), f.name); tplPlik = f; }
    else { tplText.value = (await f.text()).trim(); sprawdzEdytor(); tplShow('Wczytano treść z pliku — wstaw pola {{…}} w miejscach danych i zapisz wzór.'); }
  } catch (err) { tplShow('Nie udało się wczytać pliku: ' + (err.message || err)); }
});
// a client's upload waiting for preparation: its stored DOCX goes through the same import
document.getElementById('tplZPliku').addEventListener('click', async () => {
  const w = edytowany(); if (!w || !w.plik_path || KW.plikRodzaj(w.plik_path) !== 'docx') return;
  try {
    const r = await window.sb.storage.from('klient-wzory').download(w.plik_path);
    if (r.error) throw r.error;
    await wczytajDocx(await r.data.arrayBuffer(), w.plik_nazwa || 'wzor.docx');
  } catch (err) { tplShow('Nie udało się wczytać pliku klienta: ' + (err.message || err)); }
});
document.getElementById('tplOryginal').addEventListener('click', async () => {
  const w = edytowany(); if (!w || !w.plik_path) return;
  const r = await window.sb.storage.from('klient-wzory').createSignedUrl(w.plik_path, 60, { download: w.plik_nazwa || true });
  if (r.error) return tplShow('Nie udało się pobrać pliku: ' + r.error.message);
  window.open(r.data.signedUrl, '_blank', 'noopener');
});
document.getElementById('tplFields').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const ins = '{{' + b.textContent + '}}', a = tplText.selectionStart, z = tplText.selectionEnd;
  tplText.value = tplText.value.slice(0, a) + ins + tplText.value.slice(z);
  tplText.focus(); tplText.selectionStart = tplText.selectionEnd = a + ins.length;
  sprawdzEdytor();
});
document.getElementById('tplSave').addEventListener('click', async () => {
  const nip = tplNip(), typ = tplF('tplTypW').value === 'praca' ? 'praca' : 'zlecenie', tresc = tplText.value.trim(), nazwa = tplF('tplNazwa').value.trim(), rodzaj = tplF('tplRodzaj').value;
  if (nip.length !== 10) return tplShow('Podaj 10-cyfrowy NIP firmy, aby zapisać jej wzór.');
  if (!nazwa) return tplShow('Podaj nazwę wzoru, np. stanowisko („Kierowca”) albo „Załącznik nr 2 – Klauzula RODO”.');
  if (!tresc) return tplShow('Wzór jest pusty.');
  if (!uprMoze('kadry.komplet.szablony')) return tplShow(uprKom('kadry.komplet.szablony'));
  const stary = edytowany(), id = stary ? stary.id : crypto.randomUUID();
  // a client's upload comes into use only with this save: every check is confirmed first
  const aktywacja = !!stary && stary.status === 'do_przygotowania';
  if (aktywacja) {
    const uw = KW.uwagiAktywacji(tresc);
    if (uw.length && !confirm('Wzór klienta zostanie aktywowany i używany w kompletach, ale:\n– ' + uw.join('\n– ') + '\n\nAktywować mimo to?')) return;
  } else {
    const s = KW.sprawdz(tresc);
    if (s.nieznane.length && !confirm('Wzór ma nieznane pola: ' + s.nieznane.map((k) => '{{' + k + '}}').join(', ') + '. Zapisać mimo to?')) return;
  }
  const row = {
    typ, nazwa, rodzaj, tresc, status: 'aktywny', stawka: tplF('tplStawka').value.trim() || null,
    slowa: tplF('tplSlowa').value.split(',').map((x) => x.trim()).filter(Boolean),
    domyslny: rodzaj === 'umowa' && tplF('tplDomyslny').checked, zaznaczony: tplF('tplZaznaczony').checked,
    zastepuje: rodzaj === 'zalacznik' && tplF('tplZastRodo').checked ? ['rodo'] : [],
  };
  // one default contract per firm and type
  if (row.domyslny) {
    const r0 = await window.sb.from('klient_wzory').update({ domyslny: false }).eq('nip', nip).eq('typ', typ).eq('domyslny', true).neq('id', id);
    if (r0.error) return tplShow('Błąd zapisu: ' + r0.error.message);
  }
  const r = stary ? await window.sb.from('klient_wzory').update(row).eq('id', id)
    : await window.sb.from('klient_wzory').insert(Object.assign({ id, nip, typ, zrodlo: 'biuro' }, row));
  if (r.error) return tplShow('Błąd zapisu: ' + (/duplicate|unique/i.test(r.error.message) ? 'ta firma ma już wzór o tej nazwie.' : r.error.message));
  let uwaga = '';
  if (aktywacja) { // the HR officer's task "Wzór klienta do przygotowania" (klient function) is done
    const rz = await window.sb.from('portal_zadania').update({ status: 'zrobione' }).eq('klucz', 'klient-wzor:' + id).in('status', ['nowe', 'w_toku']);
    if (rz.error) uwaga += ' (Nie udało się zamknąć zadania: ' + rz.error.message + ')';
    else if (window.PortalShell && window.PortalShell.refreshTasks) window.PortalShell.refreshTasks();
  }
  // the client's own original stays as they sent it; a DOCX read here is kept for the office's templates only
  if (tplPlik && stary && stary.zrodlo === 'klient' && stary.plik_path) tplPlik = null;
  if (tplPlik) { // the client's own file, kept so anybody can compare the template with it
    const path = nip + '/' + id + '.docx';
    const up = await window.sb.storage.from('klient-wzory').upload(path, tplPlik, { upsert: true, contentType: tplPlik.type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    const r2 = up.error ? up : await window.sb.from('klient_wzory').update({ plik_path: path, plik_nazwa: tplPlik.name }).eq('id', id);
    if (r2.error) uwaga += ' (Plik DOCX nie został zachowany: ' + r2.error.message + ')';
  }
  tplPlik = null;
  await loadUmowaTpl();
  tplEdit.value = id; wczytajDoEdycji();
  tplShow('Zapisano wzór „' + nazwa + '”' + (aktywacja ? ' — wzór klienta jest aktywny.' : '.') + uwaga);
});
document.getElementById('tplDel').addEventListener('click', async () => {
  const w = edytowany();
  if (!w) return tplShow('Wybierz zapisany wzór z listy.');
  if (!uprMoze('kadry.komplet.szablony')) return tplShow(uprKom('kadry.komplet.szablony'));
  if (!confirm('Usunąć wzór „' + w.nazwa + '” z listy tej firmy? (Zostaje w archiwum bazy.)')) return;
  const r = await window.sb.from('klient_wzory').update({ status: 'archiwalny', domyslny: false }).eq('id', w.id);
  if (r.error) return tplShow('Błąd: ' + r.error.message);
  if (w.status === 'do_przygotowania') { // its preparation task is not needed any more
    await window.sb.from('portal_zadania').update({ status: 'anulowane' }).eq('klucz', 'klient-wzor:' + w.id).in('status', ['nowe', 'w_toku']);
    if (window.PortalShell && window.PortalShell.refreshTasks) window.PortalShell.refreshTasks();
  }
  tplEdit.value = ''; await loadUmowaTpl(); wczytajDoEdycji();
  tplShow('Wzór „' + w.nazwa + '” usunięty z listy.');
});
loadUmowaTpl();

// bilingual variant: on by default for non-Polish citizenship (until the user decides otherwise)
const tOn = document.getElementById('t_on');
const pObyw = document.getElementById('p_obywatelstwo');
let tOnTouched = false;
tOn.addEventListener('change', () => { tOnTouched = true; });
// a foreigner must also get the written notice about trade unions (art. 5 ust. 4 of the 2025 act)
const docZwiazki = document.querySelector('[name="doc_zwiazki"]');
let zwiazkiTouched = false;
docZwiazki.addEventListener('change', () => { zwiazkiTouched = true; });
function syncTlumaczenie() {
  const o = pObyw.value.trim().toLowerCase();
  const foreign = !!o && !/^pol/.test(o);
  if (!zwiazkiTouched) docZwiazki.checked = foreign;
  if (tOnTouched) return;
  tOn.checked = foreign;
}
pObyw.addEventListener('input', syncTlumaczenie);

// ---------------- Worker directory (own Supabase) ----------------
function setVal(name, val) {
  const el = document.querySelector('[name="' + name + '"]');
  if (el && val != null) el.value = val;
}
function fillWorker(d) {
  const p = d.p || {}, a = d.adres || {}, m = d.meld;
  setVal('p_nazwisko', p.nazwisko); setVal('p_imiona', p.imiona); setVal('p_dataur', p.dataur);
  setVal('p_miejsceur', p.miejsceur); setVal('p_pesel', p.pesel); setVal('p_dowod', p.dowod);
  setVal('p_nip', p.nip); setVal('p_telefon', p.telefon); setVal('p_konto', p.konto);
  setVal('p_us', p.us); setVal('p_nfz', p.nfz); setVal('p_obywatelstwo', p.obywatelstwo); syncTlumaczenie();
  setVal('a_ulica', a.ulica); setVal('a_nrdom', a.nrdom); setVal('a_nrmiesz', a.nrmiesz);
  setVal('a_kod', a.kod); setVal('a_miejscowosc', a.miejscowosc); setVal('a_gmina', a.gmina);
  setVal('a_powiat', a.powiat); setVal('a_wojewodztwo', a.woj);
  if (m) {
    mSame.checked = false; meldunekFields.hidden = false;
    setVal('m_ulica', m.ulica); setVal('m_nrdom', m.nrdom); setVal('m_nrmiesz', m.nrmiesz);
    setVal('m_kod', m.kod); setVal('m_miejscowosc', m.miejscowosc); setVal('m_gmina', m.gmina);
    setVal('m_powiat', m.powiat); setVal('m_wojewodztwo', m.woj);
  } else { mSame.checked = true; meldunekFields.hidden = true; }
}
async function loadWorkers() {
  if (!window.Workers) return;
  const sel = document.getElementById('workerPicker');
  try {
    const ws = await window.Workers.list();
    sel.innerHTML = '<option value="">— nowy pracownik —</option>';
    ws.forEach((w) => {
      const o = document.createElement('option');
      o.value = w.id;
      o.textContent = ((w.nazwisko || '') + ' ' + (w.imiona || '')).trim() + (w.pesel ? ' · ' + w.pesel : '');
      sel.appendChild(o);
    });
  } catch (e) { console.warn('loadWorkers', e); }
}
(function initWorkers() {
  const sel = document.getElementById('workerPicker');
  const refresh = document.getElementById('workerRefresh');
  if (!sel) return;
  sel.addEventListener('change', async (e) => {
    if (!e.target.value) return;
    try { const w = await window.Workers.get(e.target.value); fillWorker(w.data || {}); }
    catch (err) { console.warn(err); }
  });
  if (refresh) refresh.addEventListener('click', loadWorkers);
  loadWorkers();
})();

// ---------------- Import from a zatrudnienie task (AI-kadry) ----------------
// The portal task list stores the submission payload in sessionStorage and opens
// this generator with ?from=zgloszenie. Field names already match (p_/a_/m_/r_/z_).
// id of the submission this packet is generated for (set when opened from a task)
let zgloszenieId = null;
(function importFromZgloszenie() {
  try {
    // localStorage (shared across tabs) — the portal opens this page in a new tab.
    const raw = localStorage.getItem('tdcg_zlecenie_import');
    if (!raw) return;
    localStorage.removeItem('tdcg_zlecenie_import');
    // prevent autosave.restore() (runs after this script) from overwriting the import
    try { localStorage.removeItem('tdcg_autosave_umowa-zlecenie'); } catch (e2) { /* ignore */ }
    const d = JSON.parse(raw);
    zgloszenieId = d._zid || null;
    Object.keys(d).forEach((k) => {
      const v = d[k];
      if (typeof v === 'string' && v !== '') setVal(k, v);
    });
    // meldunek toggle (intake stores m_same as a boolean)
    if (d.m_same === false) { mSame.checked = false; meldunekFields.hidden = false; }
    else { mSame.checked = true; meldunekFields.hidden = true; }
    // family-member toggle
    if (d.r_has === true || d.r_imienazwisko) { docRodzina.checked = true; rodzinaFields.hidden = false; }
    if (Array.isArray(d.r_dodatkowi)) { rodzinaStore.value = JSON.stringify(d.r_dodatkowi); renderRodzinaExtra(); }
    if (d.u_jedn) document.getElementById('u_jedn').dataset.touched = '1';
    if (d.u_godziny_zmienne === true) document.getElementById('u_godziny_zmienne').checked = true;
    if (d.u_minimalna === true) document.getElementById('u_minimalna').checked = true;
    if (d.u_bezterminowo === true) {
      document.getElementById('u_bezterminowo').checked = true;
      if (d.u_typ === 'praca') setVal('u_rodzaj', 'nieokreslony');
    }
    applyTyp();
    syncTlumaczenie();
    loadUmowaTpl();
    // cash payout chosen on intake -> include the "wypłata w gotówce" request
    if (d.p_gotowka === true) {
      const dg = document.querySelector('[name="doc_gotowka"]');
      if (dg) dg.checked = true;
    }
    // a contract that has already started: the documents are dated with its first day and nothing is generated
    // until a person has checked the date and the place (the employer decides the date of the documents)
    const dzisIso = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const poStarcie = /^\d{4}-\d{2}-\d{2}$/.test(d.u_od || '') && d.u_od < dzisIso;
    if (poStarcie) setVal('d_data', d.u_od);
    // signing place (required, not collected on intake) — default to employer/worker city
    const dm = document.querySelector('[name="d_miejscowosc"]');
    if (dm && !dm.value) setVal('d_miejscowosc', d.z_miasto || d.a_miejscowosc || '');
    // visual confirmation
    const h1 = document.querySelector('h1');
    if (h1) {
      const note = document.createElement('div');
      note.textContent = poStarcie ? '✓ Dane wczytane ze zgłoszenia. Umowa zaczęła się ' + isoToPLDots(d.u_od) + ' — data dokumentów ustawiona na dzień rozpoczęcia. Sprawdź datę i miejscowość podpisania, potem kliknij „Generuj”.' : '✓ Dane wczytane ze zgłoszenia — generuję komplet dokumentów…';
      note.style.cssText = 'margin:10px auto 0;max-width:640px;padding:10px 14px;background:#f0fdf4;color:#166534;border:1px solid #bbf7d0;border-radius:8px;font-size:13.5px;text-align:center';
      h1.parentNode.insertBefore(note, h1.nextSibling);
    }
    // auto-generate the packet from the submitted data (the form submit handler is
    // attached later in this file, so defer until it — and the fonts — are ready)
    if (!poStarcie) setTimeout(function () {
      const btn = document.getElementById('submitBtn');
      if (btn) btn.click();
    }, 400);
  } catch (e) { console.warn('import zgloszenie', e); }
})();

// ---------------- wFirma: load company (zleceniodawca) ----------------
(function initWFirma() {
  const btn = document.getElementById('wfBtn');
  const pick = document.getElementById('wfPick');
  const sel = document.getElementById('wfCompanies');
  const status = document.getElementById('wfStatus');
  if (!btn || !window.WFirma) return;
  const setStatus = (m) => { status.textContent = m || ''; };

  btn.addEventListener('click', async () => {
    setStatus('Łączenie z wFirma...');
    btn.disabled = true;
    try {
      const data = await window.WFirma.companies();
      const list = (data && data.companies) || [];
      if (!list.length) { setStatus('Nie znaleziono firm w wFirma.'); return; }
      sel.innerHTML = '<option value="">— wybierz —</option>';
      list.forEach((c) => {
        const o = document.createElement('option');
        o.value = c.id;
        o.textContent = c.name + (c.nip ? ' · NIP ' + c.nip : '');
        sel.appendChild(o);
      });
      pick.style.display = 'block';
      setStatus('Wybierz firmę z listy.');
    } catch (e) {
      if (e.status === 503) setStatus('Integracja wFirma będzie aktywna po dodaniu klucza appKey.');
      else setStatus('Błąd: ' + (e.message || e));
    } finally {
      btn.disabled = false;
    }
  });

  if (sel) sel.addEventListener('change', async () => {
    if (!sel.value) return;
    setStatus('Pobieranie danych firmy...');
    try {
      const data = await window.WFirma.company(sel.value);
      const c = data && data.company;
      if (!c) { setStatus('Brak danych firmy.'); return; }
      setVal('z_nazwa', c.name);
      setVal('z_miasto', c.city);
      setVal('z_ulica', c.street);
      if (c.nip) { setVal('z_nip', String(c.nip).replace(/\D/g, '')); loadUmowaTpl(); }
      setStatus('Dane Zleceniodawcy wczytane z wFirma.');
    } catch (e) {
      setStatus('Błąd: ' + (e.message || e));
    }
  });
})();

// ---------------- Font cache ----------------
let fontRegular = null, fontBold = null;
async function loadFonts() {
  if (fontRegular && fontBold) return;
  [fontRegular, fontBold] = await Promise.all([
    fetch('fonts/Roboto-Regular.ttf').then(r => r.arrayBuffer()),
    fetch('fonts/Roboto-Bold.ttf').then(r => r.arrayBuffer()),
  ]);
}

// ---------------- Data collection ----------------
function collectData() {
  const fd = new FormData(document.getElementById('form'));
  const get = (n) => (fd.get(n) || '').toString().trim();
  const chk = (n) => fd.get(n) != null;

  const sameMeld = chk('m_same');
  const typ = get('u_typ') === 'praca' ? 'praca' : 'zlecenie';
  return {
    typ,
    tlumaczenie: { on: chk('t_on'), jezyk: get('t_jezyk') },
    umowa: {
      stanowisko: get('u_stanowisko'), miejsce: get('u_miejsce'), od: get('u_od'), do: get('u_do'),
      rodzaj: get('u_rodzaj'), wymiar: get('u_wymiar'), stawka: get('u_stawka'), jedn: get('u_jedn'),
      wyplata: get('u_wyplata'), numer: get('u_numer'), bezterminowo: chk('u_bezterminowo'), minimalna: chk('u_minimalna'), godziny: get('u_godziny'), godzinyZmienne: chk('u_godziny_zmienne'),
    },
    umowaTpl: umowaTpl.custom || '',
    // the firm's attachments ticked for this komplet; they follow the contract, each from a new page
    umowaZal: wybraneZal().map((w) => ({ nazwa: w.nazwa, tresc: w.tresc })),
    umowaWzor: wybranyWzor() ? { id: wybranyWzor().id, nazwa: wybranyWzor().nazwa, stawka: wybranyWzor().stawka || '' } : null,
    z: {
      nazwa: get('z_nazwa'),
      miasto: get('z_miasto'),
      ulica: get('z_ulica'),
      iodAdres: get('z_iod_adres'),
      iodEmail: get('z_iod_email'),
      nip: get('z_nip'), regon: get('z_regon'), krs: get('z_krs'), reprezentant: get('z_reprezentant'),
    },
    p: {
      nazwisko: get('p_nazwisko'),
      imiona: get('p_imiona'),
      dataur: get('p_dataur'),
      miejsceur: get('p_miejsceur'),
      obywatelstwo: get('p_obywatelstwo'),
      pesel: get('p_pesel'),
      dowod: get('p_dowod'),
      nip: get('p_nip'),
      telefon: get('p_telefon'),
      email: get('p_email'),
      konto: get('p_konto'),
      us: get('p_us'),
      nfz: get('p_nfz'),
    },
    adres: {
      ulica: get('a_ulica'), nrdom: get('a_nrdom'), nrmiesz: get('a_nrmiesz'),
      kod: get('a_kod'), miejscowosc: get('a_miejscowosc'),
      gmina: get('a_gmina'), powiat: get('a_powiat'), woj: get('a_wojewodztwo'),
    },
    meld: sameMeld ? null : {
      ulica: get('m_ulica'), nrdom: get('m_nrdom'), nrmiesz: get('m_nrmiesz'),
      kod: get('m_kod'), miejscowosc: get('m_miejscowosc'),
      gmina: get('m_gmina'), powiat: get('m_powiat'), woj: get('m_wojewodztwo'),
    },
    sign: { miejscowosc: get('d_miejscowosc'), data: get('d_data') },
    docs: Object.keys(DOC_FIELD).reduce((o, k) => { o[k] = chk(DOC_FIELD[k]); return o; }, {}),
    rodzina: {
      od: get('r_od'), imienazwisko: get('r_imienazwisko'),
      pesel: get('r_pesel'), dataur: get('r_dataur'), adres: get('r_adres'), pokrew: get('r_pokrew'),
      dodatkowi: readRodzinaExtra(),
    },
  };
}

function fullName(p) { return `${p.imiona} ${p.nazwisko}`.trim(); }
function addrOneLine(a) {
  if (!a) return '';
  let s = a.ulica || '';
  if (a.nrdom) s += ' ' + a.nrdom;
  if (a.nrmiesz) s += '/' + a.nrmiesz;
  const cityPart = [a.kod, a.miejscowosc].filter(Boolean).join(' ');
  if (cityPart) s += (s ? ', ' : '') + cityPart;
  return s.trim();
}
function meldOrZam(d) { return addrOneLine(d.meld || d.adres); }

// ============================================================
//                    PDF LAYOUT ENGINE
// ============================================================
// Every text helper renders into C.cols: one full-width Polish column, or — in the
// bilingual variant — Polish on the left and the translation opposite it on the
// right. Rows of both columns advance together, so a paragraph and its translation
// always start on the same line.
const A4 = [595.28, 841.89];
const MARGIN = 56;
const SIZE = 10.5;
const LH = 15;
const GUTTER = 18;

// A "face" measures and draws text with one PDF font...
function plainFace(font) {
  return {
    widthOfTextAtSize: (t, s) => font.widthOfTextAtSize(t, s),
    draw: (page, t, o) => page.drawText(t, Object.assign({ font }, o)),
  };
}
// ...or with a script font (Georgian, Armenian) falling back to Roboto for the
// characters it lacks — Latin names, digits and Polish abbreviations inside a translation.
function mixedFace(main, fallback) {
  const has = new Set(main.getCharacterSet());
  const runs = (t) => {
    const out = [];
    for (const ch of String(t)) {
      const f = has.has(ch.codePointAt(0)) ? main : fallback;
      const last = out[out.length - 1];
      if (last && last.font === f) last.text += ch; else out.push({ font: f, text: ch });
    }
    return out;
  };
  return {
    widthOfTextAtSize: (t, s) => runs(t).reduce((w, r) => w + r.font.widthOfTextAtSize(r.text, s), 0),
    draw: (page, t, o) => {
      let x = o.x;
      for (const r of runs(t)) {
        page.drawText(r.text, Object.assign({}, o, { x, font: r.font }));
        x += r.font.widthOfTextAtSize(r.text, o.size);
      }
    },
  };
}

// f: { pl, plBold, tr, trBold } faces; tr: Polish string -> translation (or null = Polish only)
function makeCtx(doc, f, tr) {
  const bi = !!tr;
  const margin = bi ? 36 : MARGIN;
  const innerW = A4[0] - margin * 2;
  const colW = bi ? (innerW - GUTTER) / 2 : innerW;
  const cols = [{ x: margin, w: colW, font: f.pl, bold: f.plBold, t: (s) => s }];
  if (bi) cols.push({ x: margin + colW + GUTTER, w: colW, font: f.tr, bold: f.trBold, t: tr });
  return { doc, cols, bi, k: bi ? 0.88 : 1, font: f.pl, page: null, W: A4[0], H: A4[1], margin, innerW, y: 0 };
}
function newPage(C, plain) {
  C.page = C.doc.addPage(A4);
  C.y = C.H - C.margin;
  if (C.bi && !plain) { // hairline between the original and the translation
    const x = C.cols[1].x - GUTTER / 2;
    C.page.drawLine({ start: { x, y: C.margin - 12 }, end: { x, y: C.H - C.margin + 12 }, thickness: 0.4, color: rgb(0.82, 0.82, 0.82) });
  }
}
function ensure(C, h) { if (C.y - h < C.margin) newPage(C); }

// Text is a string, or [template, ...values]: only the template is translated, the
// values ({0}, {1}… — names, addresses, dates) are inserted unchanged in both columns.
function txt(col, text, raw) {
  if (Array.isArray(text)) return fillArgs(col, col.t(text[0]), text.slice(1));
  return raw ? String(text == null ? '' : text) : col.t(text);
}
// a value may itself be a translatable phrase: { tr: 'od dnia {0} do dnia {1}', args: [...] }
function fillArgs(col, s, args) {
  return s.replace(/\{(\d+)\}/g, (m, i) => {
    const a = args[i];
    if (a == null) return '';
    return a.tr ? fillArgs(col, col.t(a.tr), a.args || []) : a;
  });
}
// second-column translation of a short caption ('' when not bilingual)
function trOf(C, text) { return C.bi ? C.cols[1].t(text) : ''; }

function wrapLines(text, font, size, maxWidth) {
  const out = [];
  if (text == null) return out;
  for (const para of String(text).split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const test = line ? line + ' ' + w : w;
      if (font.widthOfTextAtSize(test, size) > maxWidth && line) {
        out.push(line); line = w;
      } else line = test;
    }
    out.push(line);
  }
  return out;
}

// draw the per-column line arrays row by row, keeping the columns aligned
function drawRows(C, blocks, lh, drawLine) {
  const n = Math.max.apply(null, blocks.map(b => b.lines.length));
  for (let i = 0; i < n; i++) {
    ensure(C, lh);
    blocks.forEach(b => { if (i < b.lines.length) drawLine(b, b.lines[i], i); });
    C.y -= lh;
  }
}

// paragraph at current y (left aligned, optional indent/hanging)
function para(C, text, opt) {
  opt = opt || {};
  const size = (opt.size || SIZE) * C.k;
  const lh = (opt.lh || LH) * C.k;
  const indent = (opt.indent || 0) * C.k;
  const hang = (opt.hang || 0) * C.k; // extra indent for wrapped lines
  const color = opt.color || rgb(0, 0, 0);
  const blocks = C.cols.map(col => {
    const face = opt.bold ? col.bold : col.font;
    return { col, face, lines: wrapLines(txt(col, text, opt.raw), face, size, col.w - indent - hang) };
  });
  drawRows(C, blocks, lh, (b, line, i) => {
    b.face.draw(C.page, line, { x: b.col.x + indent + (i === 0 ? 0 : hang), y: C.y, size, color });
  });
  if (opt.after != null) C.y -= opt.after * C.k;
}
// words of **bold** / plain runs, wrapped into lines of { parts: [{ face, text, x }], w }; a word glued to the next
// run (no space between, "**Kierowca**,") stays on one line
function wrapRuns(segs, col, size, w0, w1) {
  const words = [];
  let spacja = true;
  segs.forEach((s) => String(s.text).split(/(\s+)/).forEach((p) => {
    if (!p) return;
    if (/^\s+$/.test(p)) { spacja = true; return; }
    const part = { face: s.face, text: p, w: s.face.widthOfTextAtSize(p, size) };
    if (spacja || !words.length) words.push({ parts: [part], sp: spacja && words.length > 0 });
    else words[words.length - 1].parts.push(part);
    spacja = false;
  }));
  const spW = col.font.widthOfTextAtSize(' ', size), lines = [{ parts: [], w: 0 }];
  words.forEach((wd) => {
    let line = lines[lines.length - 1];
    const ww = wd.parts.reduce((a, p) => a + p.w, 0), sp = line.parts.length && wd.sp ? spW : 0;
    if (line.parts.length && line.w + sp + ww > (lines.length === 1 ? w0 : w1)) { line = { parts: [], w: 0 }; lines.push(line); }
    let x = line.w + (line.parts.length && wd.sp ? spW : 0);
    wd.parts.forEach((p) => { line.parts.push({ face: p.face, text: p.text, x }); x += p.w; });
    line.w = x;
  });
  return lines;
}
// paragraph with **bold** parts (client templates); the translation column is plain text
function richPara(C, text, opt) {
  opt = opt || {};
  const size = (opt.size || SIZE) * C.k, lh = (opt.lh || LH) * C.k;
  const indent = (opt.indent || 0) * C.k, hang = (opt.hang || 0) * C.k;
  const tpl = Array.isArray(text) ? text[0] : text, args = Array.isArray(text) ? text.slice(1) : [];
  const blocks = C.cols.map((col, i) => {
    const segs = i === 0
      ? window.KlientWzory.pogrubienia(tpl).map((r) => ({ face: r.b ? col.bold : col.font, text: fillArgs(col, r.t, args) }))
      : [{ face: col.font, text: fillArgs(col, col.t(window.KlientWzory.bezPogrubien(tpl)), args) }];
    return { col, lines: wrapRuns(segs, col, size, col.w - indent, col.w - indent - hang) };
  });
  drawRows(C, blocks, lh, (b, line, i) => {
    const x0 = b.col.x + indent + (i === 0 ? 0 : hang) + (opt.center ? (b.col.w - indent - line.w) / 2 : 0);
    line.parts.forEach((p) => p.face.draw(C.page, p.text, { x: x0 + p.x, y: C.y, size, color: rgb(0, 0, 0) }));
  });
  if (opt.after != null) C.y -= opt.after * C.k;
}
function gap(C, h) { C.y -= h * C.k; }
function center(C, text, opt) {
  opt = opt || {};
  const size = (opt.size || SIZE) * C.k;
  const lh = (opt.lh || LH) * C.k;
  const color = opt.color || rgb(0, 0, 0);
  const blocks = C.cols.map(col => {
    const face = opt.bold ? col.bold : col.font;
    return { col, face, lines: wrapLines(txt(col, text), face, size, col.w) };
  });
  drawRows(C, blocks, lh, (b, line) => {
    const w = b.face.widthOfTextAtSize(line, size);
    b.face.draw(C.page, line, { x: b.col.x + (b.col.w - w) / 2, y: C.y, size, color });
  });
  if (opt.after != null) C.y -= opt.after * C.k;
}
function title(C, text) {
  center(C, text, { bold: true, size: 13.5, lh: 18 });
  gap(C, 8);
}
// "Label: value" — bold (translated) label, then the value flowing after it
function field(C, label, value, opt) {
  opt = opt || {};
  const size = SIZE * C.k, lh = LH * C.k;
  const blocks = C.cols.map(col => {
    const segs = [{ face: col.bold, text: txt(col, label) + ':' }, { face: C.cols[0].font, text: value || '' }];
    const lines = [[]];
    let w = 0;
    segs.forEach(s => String(s.text).split(/\s+/).filter(Boolean).forEach(word => {
      let line = lines[lines.length - 1];
      const sp = line.length ? s.face.widthOfTextAtSize(' ', size) : 0;
      const ww = s.face.widthOfTextAtSize(word, size);
      if (line.length && w + sp + ww > col.w) { line = []; lines.push(line); w = 0; line.push({ face: s.face, text: word, x: 0 }); w = ww; }
      else { line.push({ face: s.face, text: word, x: w + sp }); w += sp + ww; }
    }));
    return { col, lines };
  });
  drawRows(C, blocks, lh, (b, line) => {
    line.forEach(p => p.face.draw(C.page, p.text, { x: b.col.x + p.x, y: C.y, size, color: rgb(0, 0, 0) }));
  });
  if (opt.after != null) C.y -= opt.after * C.k;
}
function checkbox(C, x, yBaseline, checked) {
  const s = 9 * C.k;
  const yb = yBaseline - 1;
  C.page.drawRectangle({ x, y: yb, width: s, height: s, borderWidth: 0.8, borderColor: rgb(0, 0, 0) });
  if (checked) {
    C.page.drawLine({ start: { x: x + 1.5, y: yb + 1.5 }, end: { x: x + s - 1.5, y: yb + s - 1.5 }, thickness: 1, color: rgb(0, 0, 0) });
    C.page.drawLine({ start: { x: x + 1.5, y: yb + s - 1.5 }, end: { x: x + s - 1.5, y: yb + 1.5 }, thickness: 1, color: rgb(0, 0, 0) });
  }
}
// checkbox + label line (the box is drawn once, next to the Polish original)
function checkLine(C, label, checked, opt) {
  opt = opt || {};
  const size = (opt.size || SIZE) * C.k, lh = (opt.lh || LH) * C.k;
  const off = (opt.indent || 0) * C.k, box = 15 * C.k;
  const blocks = C.cols.map(col => ({ col, lines: wrapLines(txt(col, label), col.font, size, col.w - off - box) }));
  drawRows(C, blocks, lh, (b, line, i) => {
    if (i === 0 && b.col === C.cols[0]) checkbox(C, b.col.x + off, C.y, !!checked);
    b.col.font.draw(C.page, line, { x: b.col.x + off + box, y: C.y, size, color: rgb(0, 0, 0) });
  });
}
// centred grey caption under a signature line; the translation goes on a second line
function caption(C, text, x, lineLen, size, y) {
  const grey = rgb(0.45, 0.45, 0.45);
  const pl = C.cols[0].font;
  pl.draw(C.page, text, { x: x + (lineLen - pl.widthOfTextAtSize(text, size)) / 2, y, size, color: grey });
  const tr = trOf(C, text);
  if (!tr) return 0;
  const f = C.cols[1].font;
  f.draw(C.page, tr, { x: x + (lineLen - f.widthOfTextAtSize(tr, size)) / 2, y: y - size - 2, size, color: grey });
  return size + 2;
}
// signature underline with caption(s)
function signature(C, cap, opt) {
  opt = opt || {};
  const lineLen = opt.lineLen || 240;
  const align = opt.align || 'left'; // left|right|center
  gap(C, opt.top != null ? opt.top : 28);
  ensure(C, 36);
  let xStart;
  if (align === 'right') xStart = C.W - C.margin - lineLen;
  else if (align === 'center') xStart = (C.W - lineLen) / 2;
  else xStart = C.margin;
  C.page.drawLine({ start: { x: xStart, y: C.y }, end: { x: xStart + lineLen, y: C.y }, thickness: 0.6, color: rgb(0.2, 0.2, 0.2) });
  C.y -= 12;
  C.y -= caption(C, cap, xStart, lineLen, 8.5, C.y);
  C.y -= 12;
}
// top-right place & date block
function placeDate(C, miejscowosc, dataIso) {
  ensure(C, 34);
  const f = C.cols[0].font;
  const t = `${miejscowosc || '..........................'}, dnia ${isoToPLDots(dataIso) || '..............'} r.`;
  const w = f.widthOfTextAtSize(t, SIZE);
  f.draw(C.page, t, { x: C.W - C.margin - w, y: C.y, size: SIZE, color: rgb(0, 0, 0) });
  C.y -= 11;
  C.y -= caption(C, '(miejscowość i data)', C.W - C.margin - w, w, 8, C.y);
  C.y -= 24;
}
function twoSignatures(C, leftCap, rightCap) {
  gap(C, 36);
  ensure(C, 40);
  const lineLen = 200;
  const xs = [C.margin, C.W - C.margin - lineLen];
  let extra = 0;
  [leftCap, rightCap].forEach((cap, i) => {
    const x = xs[i];
    C.page.drawLine({ start: { x, y: C.y }, end: { x: x + lineLen, y: C.y }, thickness: 0.6, color: rgb(0.2, 0.2, 0.2) });
    extra = Math.max(extra, caption(C, cap, x, lineLen, 8.5, C.y - 12));
  });
  C.y -= 26 + extra;
}

// ============================================================
//                    DOCUMENT RENDERERS
// ============================================================
// Role wording per contract type. Whole sentences are kept per type (not glued
// from words) so each one translates as a unit.
const ROLE = {
  zlecenie: { strona1: 'Podpis Zleceniobiorcy', strona2: 'Podpis Zleceniodawcy lub osoby upoważnionej', podpis: 'podpis zleceniobiorcy', podpisOs: 'data i podpis Zleceniobiorcy', podpisFirma: 'data i podpis Zleceniodawcy' },
  praca: { strona1: 'data i podpis pracownika', strona2: 'podpis pracodawcy lub osoby upoważnionej', podpis: 'podpis pracownika', podpisOs: 'data i podpis Pracownika', podpisFirma: 'data i podpis Pracodawcy' },
};
const DOTS = '..............................';

// 0. UMOWA — the contract itself, rendered from a text template.
// Template syntax (the same for our standard contracts and for a client's own one):
//   "# Tytuł", "## Nagłówek paragrafu", blank line = odstęp, "[podpisy]" = signature lines,
//   "1. …" / "- …" = point with hanging indent, {{nazwa}} = value from the form.
const UMOWA_STANDARD = {
  // wording and structure follow the office's wFirma contract
  zlecenie: `# Umowa zlecenie
## nr {{numer}}
Zawarta w dniu {{data_zawarcia}} w miejscowości {{miejscowosc}} pomiędzy
{{firma}} z siedzibą {{firma_adres}}, NIP {{firma_nip}} REGON {{firma_regon}}, reprezentowaną przez {{reprezentant}}, zwaną dalej Zleceniodawcą, a Panem/Panią
{{imie_nazwisko}}, zamieszkałym/ą {{adres}}, PESEL {{pesel}}, zwanym/ą Zleceniobiorcą.

## §1 - Przedmiot umowy
Zleceniobiorca zobowiązuje się na zlecenie Zleceniodawcy do wykonania następujących czynności: {{stanowisko}}

## §2 - Czas trwania umowy
Umowa niniejsza zostaje zawarta {{okres}}

## §3 - Wynagrodzenie
1. Z tytułu wykonywanych czynności opisanych w §1 niniejszej umowy Zleceniobiorca otrzyma wynagrodzenie w wysokości {{wynagrodzenie}}.
2. Wymieniona kwota zostanie zapłacona {{forma_wyplaty}} Zleceniobiorcy lub osobie upoważnionej przez Zleceniobiorcę w terminie 7 dni po przedłożeniu rachunku do umowy.
3. Zleceniodawca zastrzega sobie prawo dokonania stosownych potrąceń z wynagrodzenia na poczet zaliczki na podatek dochodowy i składek ZUS.
4. Zleceniobiorca oświadcza, że w zakresie wykonywanej umowy zlecenie nie prowadzi działalności gospodarczej w rozumieniu art. 10 ust. 1 pkt 3 ustawy z 26 lipca 1991 r. o podatku dochodowym od osób fizycznych (Dz.U. z 2000 r. nr 14, poz. 176 z późn. zm.).

## §4 - Warunki wykonywania umowy
1. Zleceniobiorca zobowiązuje się wykonywać powierzone czynności z należytą starannością i nie powierzać osobie trzeciej wykonania czynności będących przedmiotem niniejszej umowy bez uprzedniego zezwolenia Zleceniodawcy.
2. Zleceniobiorca nie może bez uprzedniej pisemnej zgody Zleceniodawcy zmienić uzgodnionego sposobu wykonywania zlecenia.
3. Zleceniobiorca zobowiązuje się udzielać Zleceniodawcy potrzebnych informacji o przebiegu wykonywania zlecenia.

## §5 - Odpowiedzialność Zleceniodawcy
Odpowiedzialność wobec osób trzecich za wykonaną przez Zleceniobiorcę umowę zlecenia przechodzi na Zleceniodawcę z dniem wykonania umowy.

## §6 - Inne postanowienia
1. W sprawach nieuregulowanych w niniejszej umowie mają zastosowanie przepisy kodeksu cywilnego.
2. Ewentualne spory mogące wyniknąć z realizacji niniejszej umowy podlegają rozstrzygnięciu przez sąd powszechny miejscowo właściwy dla siedziby Zleceniodawcy.
3. Wszelkie zmiany niniejszej umowy wymagają zachowania formy pisemnej pod rygorem nieważności.
4. Umowę sporządzono w dwóch jednobrzmiących egzemplarzach po jednym dla każdej strony.
[podpisy]

Wyrażam zgodę na przetwarzanie moich danych osobowych dla celów niezbędnych do zawarcia oraz realizacji niniejszej umowy, zgodnie z Rozporządzeniem Parlamentu Europejskiego i Rady (UE) 2016/679 z dnia 27 kwietnia 2016 r. w sprawie ochrony osób fizycznych w związku z przetwarzaniem danych osobowych i w sprawie swobodnego przepływu takich danych oraz uchylenia dyrektywy 95/46/WE (ogólne rozporządzenie o ochronie danych). Przyjmuję do wiadomości, że podanie tych danych jest dobrowolne, ale niezbędne do zawarcia i realizacji umowy.
[podpis]`,
  // structure of the ministry's helper template (MRPiPS, gov.pl), completed with the
  // elements art. 29 § 1 KP requires since 2023 (end date, probation follow-up)
  praca: `# UMOWA O PRACĘ
zawarta w dniu {{data_zawarcia}} w miejscowości {{miejscowosc}}
między: {{firma}}, z siedzibą: {{firma_adres}}, NIP {{firma_nip}}, REGON {{firma_regon}}, reprezentowanym przez: {{reprezentant}} — pracodawcą,
a: {{imie_nazwisko}}, zamieszkałym/ą: {{adres}}, PESEL {{pesel}} — pracownikiem,
{{rodzaj_umowy}}, {{okres}}.

1. Strony ustalają następujące warunki zatrudnienia:
1) rodzaj pracy (stanowisko, funkcja, zawód, specjalność): {{stanowisko}};
2) miejsce wykonywania pracy: {{miejsce_pracy}};
3) wymiar czasu pracy: {{wymiar}};
4) wynagrodzenie (składniki wynagrodzenia i ich wysokość): w wysokości {{wynagrodzenie}}, płatne do {{termin_wyplaty}} dnia następnego miesiąca kalendarzowego;
5) inne warunki zatrudnienia: ..............................;
6) termin rozpoczęcia pracy: {{data_od}};
7) dopuszczalna liczba godzin pracy ponad określony w umowie wymiar czasu pracy, których przekroczenie uprawnia pracownika, oprócz normalnego wynagrodzenia, do dodatku do wynagrodzenia, o którym mowa w art. 151¹ § 1 Kodeksu pracy*: ..............................

2. Przyczyny uzasadniające zawarcie umowy**: ..............................

3. Po upływie okresu próbnego strony zamierzają zawrzeć umowę o pracę na czas określony krótszy niż 6 miesięcy / na czas określony wynoszący co najmniej 6 miesięcy i krótszy niż 12 miesięcy / na czas określony wynoszący co najmniej 12 miesięcy albo na czas nieokreślony (niepotrzebne skreślić)***.
[podpisy]

* Dotyczy umowy o pracę z pracownikiem zatrudnianym w niepełnym wymiarze czasu pracy.
** Dotyczy umowy o pracę na czas określony zawartej w celu, o którym mowa w art. 25¹ § 4 pkt 1–3 Kodeksu pracy, lub w przypadku, o którym mowa w art. 25¹ § 4 pkt 4 Kodeksu pracy.
*** Dotyczy wyłącznie umowy o pracę na okres próbny.`,
};
const UMOWA_RODZAJ = { probny: 'na okres próbny', okreslony: 'na czas określony', nieokreslony: 'na czas nieokreślony' };
const UMOWA_JEDN = { godz: 'brutto za godzinę', mies: 'brutto miesięcznie' };
// "w wysokości …" when the statutory minimum is agreed instead of an amount (wording as in wFirma)
const UMOWA_MIN = {
  zlecenie: 'minimalnej stawki godzinowej, zgodnie z ustawą z dnia 10 października 2002 r. o minimalnym wynagrodzeniu za pracę (Dz. U. 2002, nr 200, poz. 1679, z późn. zm.), za 1 godzinę',
  praca: 'minimalnego wynagrodzenia za pracę, zgodnie z ustawą z dnia 10 października 2002 r. o minimalnym wynagrodzeniu za pracę (Dz. U. 2002, nr 200, poz. 1679, z późn. zm.), miesięcznie — proporcjonalnie do wymiaru czasu pracy',
};

// {{placeholder}} -> value. { tr } values are Polish phrases translated in the second column.
function umowaValues(d) {
  const u = d.umowa, od = isoToPLDots(u.od), dd = isoToPLDots(u.do);
  const bezterm = u.bezterminowo || (d.typ === 'praca' && u.rodzaj === 'nieokreslony');
  return {
    firma: d.z.nazwa, firma_adres: [d.z.ulica, d.z.miasto].filter(Boolean).join(', '),
    firma_nip: d.z.nip, firma_regon: d.z.regon, firma_krs: d.z.krs, reprezentant: d.z.reprezentant,
    imie_nazwisko: fullName(d.p), pesel: d.p.pesel, data_urodzenia: isoToPLDots(d.p.dataur),
    obywatelstwo: d.p.obywatelstwo, dokument: d.p.dowod, adres: addrOneLine(d.adres), konto: d.p.konto,
    adres_ul: addrOneLine(d.adres && Object.assign({}, d.adres, { ulica: ulicaZPrzedrostkiem(d.adres.ulica) })),
    telefon: d.p.telefon, email: d.p.email, do_wpisania: '',
    stanowisko: u.stanowisko && { tr: u.stanowisko }, miejsce_pracy: u.miejsce,
    wymiar: u.wymiar && { tr: u.wymiar }, stawka: u.stawka, jednostka: { tr: UMOWA_JEDN[u.jedn] || UMOWA_JEDN.godz },
    wynagrodzenie: u.minimalna ? { tr: UMOWA_MIN[d.typ] }
      : { tr: '{0} zł {1}', args: [u.stawka || DOTS, { tr: UMOWA_JEDN[u.jedn] || UMOWA_JEDN.godz }] },
    termin_wyplaty: u.wyplata, numer: u.numer,
    forma_wyplaty: { tr: d.docs.gotowka ? 'gotówką' : 'przelewem na rachunek bankowy' },
    godziny: u.godzinyZmienne ? { tr: 'zmienna liczba godzin — według comiesięcznej ewidencji' }
      : (u.godziny ? { tr: '{0} godzin miesięcznie', args: [u.godziny] } : ''), data_zawarcia: isoToPLDots(d.sign.data), miejscowosc: d.sign.miejscowosc,
    data_od: od, data_do: dd,
    rodzaj_umowy: { tr: bezterm ? UMOWA_RODZAJ.nieokreslony : (UMOWA_RODZAJ[u.rodzaj] || UMOWA_RODZAJ.okreslony) },
    okres: bezterm ? { tr: d.typ === 'praca' ? 'od dnia {0}' : 'na czas nieokreślony od dnia {0}', args: [od || DOTS] }
      : { tr: d.typ === 'praca' ? 'na okres od dnia {0} do dnia {1}' : 'na czas od dnia {0} do dnia {1}', args: [od || DOTS, dd || DOTS] },
  };
}
// "Kwiatowa 5" -> "ul. Kwiatowa 5" for templates that say "zamieszkały przy {{adres_ul}}"; "al. …", "os. …" stay
function ulicaZPrzedrostkiem(u) {
  u = (u || '').trim();
  return !u || /^(ul|al|pl|os|aleja|aleje|plac|osiedle|rondo|skwer|bulwar)\b\.?/i.test(u) ? u : 'ul. ' + u;
}
// {{placeholder}} -> {n} with the value as an argument (an empty value prints as dots to fill in by hand)
function wzorArgs(body, vals) {
  const args = [];
  const t = body.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (x, k) => {
    const v = Object.prototype.hasOwnProperty.call(vals, k.toLowerCase()) ? vals[k.toLowerCase()] : null;
    args.push(v == null || v === '' ? DOTS : v);
    return '{' + (args.length - 1) + '}';
  });
  return args.length ? [t].concat(args) : t;
}
function docUmowa(C, d) {
  newPage(C);
  const vals = umowaValues(d);
  rysujWzor(C, d, d.umowaTpl || UMOWA_STANDARD[d.typ], vals);
  // the firm's attachments (klient_wzory, rodzaj "zalacznik"), each from a new page
  (d.umowaZal || []).forEach((z) => { newPage(C); rysujWzor(C, d, z.tresc, vals); });
}
// one template (markup: klient-wzory.js) into the PDF; the TD standard contracts use # / ## / points / [podpisy] / [podpis] only
function rysujWzor(C, d, tpl, vals) {
  const pl = C.cols[0].font;
  tpl.split(/\r?\n/).forEach((raw) => {
    const L = window.KlientWzory.parsujLinie(raw);
    const plain = (t) => wzorArgs(window.KlientWzory.bezPogrubien(t), vals);
    const tekst = (t) => wzorArgs(t, vals);
    const rich = (t, opt) => (window.KlientWzory.maPogrubienie(t) ? richPara : (opt.center ? center : para))(C, tekst(t), opt);
    switch (L.typ) {
      case 'odstep': gap(C, 5); break;
      case 'podpisy': twoSignatures(C, L.lewy || ROLE[d.typ].strona1, L.prawy || ROLE[d.typ].strona2); break;
      case 'podpis': signature(C, L.podpis || ROLE[d.typ].podpis, { align: L.prawy ? 'right' : 'left', top: 24, lineLen: 200 }); break;
      case 'strona': if (C.y < C.H - C.margin) newPage(C); break;
      case 'tytul': title(C, plain(L.tekst)); break;
      case 'naglowek': gap(C, 4); center(C, plain(L.tekst), { bold: true, after: 4 }); break;
      case 'naglowek3': gap(C, 3); para(C, plain(L.tekst), { bold: true, after: 3 }); break;
      case 'srodek': rich(L.tekst, { center: true, after: 3 }); break;
      case 'kropka': rich('• ' + L.tekst, { indent: 14 + 14 * L.poziom, hang: pl.widthOfTextAtSize('• ', SIZE), after: 2 }); break;
      case 'punkt': rich(L.tekst, { indent: 14 * L.poziom, hang: 14, after: 3 }); break;
      default: rich(L.tekst, { indent: 14 * L.poziom, after: 3 });
    }
  });
}

// Numbered item of a ministry questionnaire: label, then the value or a line to fill in.
function kwItem(C, n, label, value, lines) {
  para(C, ['{0}. ' + label, n], { bold: true, after: 1 });
  if (value) para(C, value, { raw: true, indent: 14, after: 4 });
  else for (let i = 0; i < (lines || 1); i++) para(C, '.' .repeat(C.bi ? 70 : 150), { raw: true, indent: 14, after: i === (lines || 1) - 1 ? 4 : 0 });
}
function kwNote(C, text) { para(C, text, { size: 8.5, lh: 11, indent: 14, color: rgb(0.4, 0.4, 0.4), after: 4 }); }

// 1a. KWESTIONARIUSZ OSOBOWY DLA PRACOWNIKA — pomocniczy wzór MRPiPS (gov.pl)
function docKwestPracownik(C, d) {
  newPage(C);
  title(C, 'KWESTIONARIUSZ OSOBOWY DLA PRACOWNIKA');
  gap(C, 6);
  kwItem(C, 1, 'Imię (imiona) i nazwisko', fullName(d.p));
  kwItem(C, 2, 'Adres zamieszkania', addrOneLine(d.adres));
  kwItem(C, 3, 'Numer PESEL (a w przypadku jego braku – rodzaj i numer dokumentu potwierdzającego tożsamość)', d.p.pesel || d.p.dowod);
  kwItem(C, 4, 'Imiona i nazwiska oraz daty urodzenia dzieci, a także dane osobowe innych członków najbliższej rodziny, w przypadku zamiaru korzystania ze szczególnych uprawnień przewidzianych w prawie pracy', '', 2);
  kwItem(C, 5, 'Inne dane osobowe pracownika niezbędne do korzystania ze szczególnych uprawnień przewidzianych prawem pracy', '', 2);
  kwItem(C, 6, 'Wykształcenie (jeżeli nie istniała podstawa do jego żądania od osoby ubiegającej się o zatrudnienie)', '', 2);
  kwNote(C, '(nazwa szkoły i rok jej ukończenia; zawód, specjalność, stopień naukowy, tytuł zawodowy, tytuł naukowy)');
  kwItem(C, 7, 'Przebieg dotychczasowego zatrudnienia (jeżeli nie istniała podstawa do jego żądania od osoby ubiegającej się o zatrudnienie)', '', 2);
  kwNote(C, '(okresy zatrudnienia u kolejnych pracodawców oraz zajmowane stanowiska pracy)');
  const extra = [d.p.obywatelstwo && 'obywatelstwo: ' + d.p.obywatelstwo, d.p.us && 'urząd skarbowy: ' + d.p.us, d.p.nfz && 'oddział NFZ: ' + d.p.nfz].filter(Boolean).join('; ');
  kwItem(C, 8, 'Dodatkowe dane osobowe, jeżeli prawo lub obowiązek ich podania wynika z przepisów szczególnych', extra, 2);
  kwItem(C, 9, 'Numer rachunku płatniczego, jeżeli pracownik nie złożył wniosku o wypłatę wynagrodzenia do rąk własnych', d.docs.gotowka ? '—' : d.p.konto);
  kwItem(C, 10, 'Osoba, którą należy zawiadomić w razie wypadku, jeżeli pracownik wyrazi zgodę na podanie danych osobowych takiej osoby', '', 1);
  kwNote(C, '(imię i nazwisko, dane kontaktowe)');
  placeLine(C, d);
  signature(C, 'podpis pracownika', { align: 'right', top: 14 });
}

// 1b. KWESTIONARIUSZ OSOBOWY DLA OSOBY UBIEGAJĄCEJ SIĘ O ZATRUDNIENIE — pomocniczy wzór MRPiPS
function docKwestKandydat(C, d) {
  newPage(C);
  title(C, 'KWESTIONARIUSZ OSOBOWY DLA OSOBY UBIEGAJĄCEJ SIĘ O ZATRUDNIENIE');
  gap(C, 6);
  kwItem(C, 1, 'Imię (imiona) i nazwisko', fullName(d.p));
  kwItem(C, 2, 'Data urodzenia', isoToPLDots(d.p.dataur));
  kwItem(C, 3, 'Dane kontaktowe (wskazane przez osobę ubiegającą się o zatrudnienie)', d.p.telefon);
  kwItem(C, 4, 'Wykształcenie (gdy jest ono niezbędne do wykonywania pracy określonego rodzaju lub na określonym stanowisku)', '', 3);
  kwNote(C, '(nazwa szkoły i rok jej ukończenia; zawód, specjalność, stopień naukowy, tytuł zawodowy, tytuł naukowy)');
  kwItem(C, 5, 'Kwalifikacje zawodowe (gdy są one niezbędne do wykonywania pracy określonego rodzaju lub na określonym stanowisku)', '', 3);
  kwNote(C, '(kursy, studia podyplomowe lub inne formy uzupełnienia wiedzy lub umiejętności)');
  kwItem(C, 6, 'Przebieg dotychczasowego zatrudnienia (gdy jest ono niezbędne do wykonywania pracy określonego rodzaju lub na określonym stanowisku)', '', 4);
  kwNote(C, '(okresy zatrudnienia u kolejnych pracodawców oraz zajmowane stanowiska pracy)');
  kwItem(C, 7, 'Dodatkowe dane osobowe, jeżeli prawo lub obowiązek ich podania wynika z przepisów szczególnych', '', 3);
  placeLine(C, d);
  signature(C, 'podpis osoby ubiegającej się o zatrudnienie', { align: 'right', top: 14 });
}

// 1. KWESTIONARIUSZ OSOBOWY (umowa zlecenie — wzór biura)
function docKwestionariusz(C, d) {
  if (d.typ === 'praca') return docKwestPracownik(C, d);
  newPage(C);
  title(C, 'KWESTIONARIUSZ OSOBOWY');
  center(C, '(prosimy o uważne przeczytanie i wypełnienie drukowanymi literami lub elektronicznie)', { size: 9, lh: 12, color: rgb(0.4, 0.4, 0.4) });
  gap(C, 12);
  para(C, 'DANE OSOBOWE:', { bold: true, after: 6 });
  field(C, 'Nazwisko i imiona', `${d.p.nazwisko} ${d.p.imiona}`.trim());
  field(C, 'Data urodzenia', isoToPLDots(d.p.dataur));
  field(C, 'Obywatelstwo', d.p.obywatelstwo);
  field(C, 'Numer ewidencyjny PESEL', d.p.pesel);
  field(C, 'Seria i numer dowodu osobistego / paszportu', d.p.dowod);
  field(C, 'Telefon kontaktowy', d.p.telefon, { after: 8 });

  para(C, 'Adres zamieszkania / do korespondencji:', { bold: true, after: 4 });
  field(C, 'Ulica, nr domu / nr mieszkania', addrStreet(d.adres));
  field(C, 'Kod pocztowy, miejscowość', [d.adres.kod, d.adres.miejscowosc].filter(Boolean).join(' '));
  field(C, 'Gmina', d.adres.gmina);
  field(C, 'Powiat', d.adres.powiat);
  field(C, 'Województwo', d.adres.woj, { after: 8 });

  if (d.meld) {
    para(C, 'Adres zameldowania (ujęty na rocznej deklaracji PIT):', { bold: true, after: 4 });
    field(C, 'Ulica, nr domu / nr mieszkania', addrStreet(d.meld));
    field(C, 'Kod pocztowy, miejscowość', [d.meld.kod, d.meld.miejscowosc].filter(Boolean).join(' '));
    field(C, 'Gmina', d.meld.gmina);
    field(C, 'Powiat', d.meld.powiat);
    field(C, 'Województwo', d.meld.woj, { after: 8 });
  }

  para(C, 'Dane właściwego Urzędu Skarbowego:', { bold: true, after: 4 });
  field(C, 'Nazwa', d.p.us, { after: 8 });
  field(C, 'Należę do Narodowego Funduszu Zdrowia (Oddział)', d.p.nfz);

  signature(C, 'Czytelny podpis', { align: 'right', top: 40 });
}
function addrStreet(a) {
  let s = a.ulica || '';
  if (a.nrdom) s += ' ' + a.nrdom;
  if (a.nrmiesz) s += '/' + a.nrmiesz;
  return s.trim();
}

// shared identity block for tax/ZUS oświadczenia
function identityBlock(C, d, withNip) {
  field(C, 'Imię i nazwisko', fullName(d.p));
  field(C, 'Data i miejsce urodzenia', [isoToPLDots(d.p.dataur), d.p.miejsceur].filter(Boolean).join(', '));
  field(C, 'PESEL', d.p.pesel);
  if (withNip) field(C, 'NIP', d.p.nip);
  field(C, 'Numer paszportu lub dowodu osobistego', d.p.dowod);
  field(C, 'Adres zameldowania', meldOrZam(d));
  field(C, 'Adres zamieszkania na cele podatkowe', addrOneLine(d.adres));
  field(C, 'Numer konta bankowego', d.p.konto);
  field(C, 'Urząd Skarbowy', d.p.us);
  field(C, 'Oddział NFZ', d.p.nfz, { after: 10 });
}

const RODO_CONSENT = 'Wyrażam zgodę na przetwarzanie moich danych osobowych dla potrzeb niezbędnych do zawarcia i realizacji umowy cywilnoprawnej zgodnie z Rozporządzeniem Parlamentu Europejskiego i Rady (UE) 2016/679 z dnia 27 kwietnia 2016 r. w sprawie ochrony osób fizycznych w związku z przetwarzaniem danych osobowych i w sprawie swobodnego przepływu takich danych oraz uchylenia dyrektywy 95/46/WE (ogólne rozporządzenie o ochronie danych).';
const PT_NIEPELNOSPR = 'Nie posiadam/Posiadam* orzeczenie o lekkim/umiarkowanym/znacznym* stopniu niepełnosprawności wydane na okres od .................. do ...................';
const PT_EMERYT = 'Nie jestem/Jestem* emerytem lub rencistą — nr decyzji ZUS i data jego przyznania ........................................';
const PT_STUDENT = 'Nie jestem/Jestem* uczniem lub studentem.';
const PT_REZYDENCJA = 'Posiadam/Nie posiadam* certyfikat rezydencji podatkowej wydany na okres od .................. do ...................';
const NOTE_SKRESLIC = '* niepotrzebne skreślić';

// 2. OŚWIADCZENIE ZLECENIOBIORCY (cele podatkowe i ZUS) — 5c
function docOswiadczenieZus(C, d) {
  newPage(C);
  title(C, 'Oświadczenie zleceniobiorcy dla celów podatkowych i ubezpieczenia ZUS');
  identityBlock(C, d, false);
  para(C, 'Jako Zleceniobiorca oświadczam, że:', { after: 6 });

  const pts = [
    'Nie jestem/Jestem* jednocześnie zatrudniona/ny na podstawie umowy o pracę lub równorzędnej, a moje wynagrodzenie ze stosunku pracy w kwocie brutto wynosi:',
    'Nie jestem/Jestem* jednocześnie już ubezpieczona/ny (ubezpieczenie emerytalne i rentowe) jako osoba wykonująca pracę nakładczą; umowę zlecenia lub agencyjną, wynagrodzenie z tej umowy przekracza/nie przekracza* minimalnego wynagrodzenia za pracę.',
    'Nie jestem/Jestem* już ubezpieczona/ny (ubezpieczenie emerytalne i rentowe) z innych tytułów niż w pkt 1 i 2 (np. działalność gospodarcza, KRUS) ................................ (podać tytuł).',
    PT_EMERYT,
    PT_NIEPELNOSPR,
    PT_STUDENT,
    'Nie jestem/Jestem* zarejestrowana/ny jako osoba bezrobotna.',
    'Nie jestem/Jestem* objęta/ty ubezpieczeniem społecznym z innego tytułu. Zgodnie z powyższym oświadczeniem z tytułu wykonywania tej umowy:',
    'Nie chcę/chcę*, aby moje przychody zostały objęte zwolnieniem z PIT**.',
    PT_REZYDENCJA,
    'Limit kosztów autorskich zastosowanych w bieżącym roku przekracza/nie przekracza* ograniczenia rocznego***. Dotychczas zastosowano ........................................',
  ];
  for (let i = 0; i < pts.length; i++) {
    para(C, ['{0}.  ' + pts[i], i + 1], { hang: 18, after: 2 });
    if (i === 0) {
      checkLine(C, 'co najmniej minimalne wynagrodzenie,', false, { indent: 18 });
      checkLine(C, 'mniej niż minimalne wynagrodzenie.', false, { indent: 18 });
      para(C, 'W czasie wykonywania umowy zlecenie, której dotyczy oświadczenie nie przebywam/przebywam* na urlopie bezpłatnym/wychowawczym/macierzyńskim przyznanym w okresie od ................ do ................ .', { indent: 18, after: 4 });
    }
    if (i === 7) {
      checkLine(C, 'chcę / nie chcę* być objęta/y dobrowolnym ubezpieczeniem chorobowym,', false, { indent: 18 });
      checkLine(C, 'chcę / nie chcę* być objęta/y dobrowolnym ubezpieczeniem emerytalnym i rentowym.', false, { indent: 18 });
    }
  }
  gap(C, 6);
  signature(C, 'podpis zleceniobiorcy', { align: 'right', top: 18 });

  para(C, 'Oświadczam, iż wszystkie informacje są zgodne ze stanem faktycznym i prawnym, a odpowiedzialność karna za podanie informacji niezgodnych z prawdą lub ich zatajenie jest mi znana. Zobowiązuję się do poinformowania w formie pisemnej Zleceniodawcy niezwłocznie, nie później jednak niż w ciągu 3 dni o wszelkich zmianach dotyczących treści niniejszego oświadczenia oraz przejmuję odpowiedzialność z tytułu niedotrzymania powyższego zobowiązania.', { size: 9.5, lh: 13, after: 2 });
  signature(C, 'podpis zleceniobiorcy', { align: 'right', top: 10 });

  para(C, RODO_CONSENT, { size: 9.5, lh: 13, after: 2 });
  signature(C, 'podpis zleceniobiorcy', { align: 'right', top: 10 });

  gap(C, 10);
  para(C, '* niepotrzebne skreślić    ** dotyczy osób do 26. roku życia    *** dotyczy umów z przeniesieniem praw autorskich', { size: 8, lh: 11, color: rgb(0.4, 0.4, 0.4) });
}

// 3. OŚWIADCZENIE WYKONAWCY (cele podatkowe) — 5b
function docOswiadczenieWykonawcy(C, d) {
  newPage(C);
  para(C, d.z.nazwa, { raw: true, size: 9.5, color: rgb(0.35, 0.35, 0.35), after: 6 });
  title(C, 'Oświadczenie wykonawcy dla celów podatkowych');
  identityBlock(C, d, true);
  para(C, 'Jako Wykonawca oświadczam, że:', { after: 6 });
  para(C, ['{0}.  ' + PT_REZYDENCJA, 1], { hang: 18, after: 4 });
  para(C, '2.  Limit kosztów autorskich zastosowanych w bieżącym roku przekracza/nie przekracza* ograniczenia rocznego***. Dotychczas zastosowano ........................................', { hang: 18, after: 2 });
  signature(C, 'podpis wykonawcy', { align: 'right', top: 18 });

  para(C, 'Stwierdzam, że powyższe dane podałem/am zgodnie ze stanem faktycznym. Odpowiedzialność karna za podanie danych niezgodnych z prawdą jest mi znana. Jednocześnie zobowiązuję się do powiadomienia płatnika o wszelkich zmianach w stosunku do stanu faktycznego wynikającego z oświadczenia.', { size: 9.5, lh: 13, after: 2 });
  signature(C, 'podpis wykonawcy', { align: 'right', top: 10 });

  para(C, RODO_CONSENT, { size: 9.5, lh: 13, after: 2 });
  signature(C, 'podpis wykonawcy', { align: 'right', top: 10 });

  gap(C, 10);
  para(C, '* niepotrzebne skreślić    ** dotyczy osób prowadzących własną działalność gospodarczą    *** dotyczy umów z przeniesieniem praw autorskich', { size: 8, lh: 11, color: rgb(0.4, 0.4, 0.4) });
}

// 4. INFORMACJA DOTYCZĄCA PPK — 1
function docInformacjaPpk(C, d) {
  newPage(C);
  field(C, 'Imię i nazwisko składającego oświadczenie', fullName(d.p));
  gap(C, 8);
  title(C, 'Informacja dotycząca PPK');
  para(C, 'Pracownicze Plany Kapitałowe to dobrowolny program długoterminowego oszczędzania, tworzony i współfinansowany przez pracowników / zleceniobiorców, pracodawców i państwo. Prywatne i imienne rachunki PPK będą zasilane wpłatami pracownika / zleceniobiorcy i podmiotu zatrudniającego oraz wpłatą powitalną i dopłatami rocznymi od państwa. Wpłaty pracownika / zleceniobiorcy oraz podmiotu zatrudniającego będą naliczane procentowo od wysokości wynagrodzenia pracownika / zleceniobiorcy. Pracownik / zleceniobiorca może w każdej chwili zarówno zrezygnować z oszczędzania w tym programie, jak i do niego wrócić.', { after: 6 });
  para(C, 'Ponadto informujemy, że:', { after: 4 });
  para(C, '§ osoba zatrudniona, która jest uczestnikiem PPK, powinna — w terminie 7 dni od dnia zawarcia w jej imieniu i na jej rzecz umowy o prowadzenie PPK — złożyć podmiotowi zatrudniającemu oświadczenie o zawartych w jej imieniu umowach o prowadzenie PPK. Oświadczenie powinno zawierać oznaczenie instytucji finansowych, z którymi zawarto te umowy,', { hang: 12, after: 4 });
  para(C, '§ osoba zatrudniona, która ukończyła 55 lat i nie ukończyła jeszcze 70 lat, aby zostać uczestnikiem PPK, powinna złożyć podmiotowi zatrudniającemu wniosek o zawarcie — w jej imieniu i na jej rzecz — umowy o prowadzenie PPK,', { hang: 12, after: 4 });
  para(C, '§ uczestnik PPK, poza obowiązkową wpłatą podstawową, może zadeklarować wpłatę dodatkową do PPK w wysokości do 2 % jego wynagrodzenia,', { hang: 12, after: 4 });
  para(C, '§ uczestnik PPK, którego wynagrodzenie osiągane z różnych źródeł w danym miesiącu nie przekracza kwoty odpowiadającej 1,2-krotności minimalnego wynagrodzenia, może złożyć podmiotowi zatrudniającemu deklarację o obniżeniu wpłaty podstawowej do PPK. Obniżona wpłata podstawowa może wynosić mniej niż 2 %, ale nie mniej niż 0,5 % jego wynagrodzenia.', { hang: 12, after: 6 });
  twoSignatures(C, ROLE[d.typ].podpisOs, ROLE[d.typ].podpisFirma);
}

// ---------------- Official forms (filled on top of the published PDF) ----------------
// PIT-2(9): Ministerstwo Finansów (podatki.gov.pl); deklaracja o rezygnacji z PPK:
// wzór z rozporządzenia MF, plik z mojeppk.pl. The pages are copied into the packet
// unchanged and only the identification data is written on them — in Polish, also in
// the bilingual variant, because the official layout has no room for a translation.
const OFFICIAL_FORMS = { pit2: 'pit-2-template.pdf', ppkRez: 'ppk-rezygnacja-template.pdf' };
const officialBytes = {};
async function loadOfficial(key) {
  if (!officialBytes[key]) {
    const r = await fetch(OFFICIAL_FORMS[key]);
    if (!r.ok) throw new Error('Nie udało się wczytać formularza: ' + OFFICIAL_FORMS[key]);
    officialBytes[key] = await r.arrayBuffer();
  }
  return officialBytes[key];
}
// x-centres of the boxes of a "└────┴────┘" comb printed between x0 and x1
function combCells(pattern, x0, x1) {
  const cw = (x1 - x0) / pattern.length, out = [];
  let start = -1;
  pattern.split('').forEach((ch, i) => {
    if (ch === '─') { if (start < 0) start = i; }
    else if (start >= 0) { out.push(x0 + ((start + i) / 2) * cw); start = -1; }
  });
  return out;
}
// write on an official page; yTop is measured from the top edge, as in the PDF's text layout
function stamp(C, page, text, x, yTop, size) {
  if (!text) return;
  C.cols[0].font.draw(page, String(text), { x, y: page.getHeight() - yTop, size: size || 10.5, color: rgb(0, 0, 0) });
}
function stampComb(C, page, chars, cells, yTop) {
  const f = C.cols[0].font, size = 11;
  String(chars).split('').slice(0, cells.length).forEach((ch, i) => {
    f.draw(page, ch, { x: cells[i] - f.widthOfTextAtSize(ch, size) / 2, y: page.getHeight() - yTop, size, color: rgb(0, 0, 0) });
  });
}
function ddmmyyyy(iso) { const p = (iso || '').split('-'); return p.length === 3 ? p[2] + p[1] + p[0] : ''; }
const DATE_COMB = '└────┴────┘-└────┴────┘-└────┴────┴────┴────┘';

// 5. DEKLARACJA O REZYGNACJI Z WPŁAT DO PPK — official form
function docRezygnacjaPpk(C, d) {
  if (!C.official || !C.official.ppkRez) return;
  const page = C.doc.addPage(C.official.ppkRez[0]);
  C.page = null;
  const X = 300;
  stamp(C, page, d.p.imiona.toUpperCase(), X, 180);
  stamp(C, page, d.p.nazwisko.toUpperCase(), X, 204);
  stamp(C, page, d.p.pesel || isoToPLDots(d.p.dataur), X, 239);
  stamp(C, page, (d.p.dowod || '').toUpperCase(), X, 294);
  stamp(C, page, (d.z.nazwa || '').toUpperCase(), 90, 357);
}

// 6. WNIOSEK O WYPŁATĘ W GOTÓWCE — 3
function docGotowka(C, d) {
  newPage(C);
  placeDate(C, d.sign.miejscowosc, d.sign.data);
  field(C, 'Imię i nazwisko składającego wniosek', fullName(d.p));
  gap(C, 16);
  title(C, 'Wniosek');
  para(C, d.typ === 'praca'
    ? 'Uprzejmie wnoszę o wypłatę należnego mi wynagrodzenia w formie gotówkowej — do rąk własnych, bezpośrednio w kasie Pracodawcy.'
    : 'Uprzejmie wnoszę o wypłatę należnego mi wynagrodzenia w formie gotówkowej — do rąk własnych, bezpośrednio w kasie Zleceniodawcy.', { after: 6 });
  para(C, 'Prośba obejmuje wszystkie kolejne wypłaty wynikające z ww. umowy, chyba że w przyszłości złożę odmienną dyspozycję.');
  signature(C, ROLE[d.typ].podpis, { align: 'right', top: 50 });
}

// 7. WNIOSEK O ZGŁOSZENIE CZŁONKÓW RODZINY — 5a
// one application per family member
function docCzlonkowieRodziny(C, d) {
  [d.rodzina].concat(d.rodzina.dodatkowi || []).forEach((m) => wniosekCzlonekRodziny(C, d, m));
}
function wniosekCzlonekRodziny(C, d, m) {
  const pk = (m.pokrew || '').toLowerCase();
  const malz = /mał|malz|żon|zon|mąż|maz/.test(pk), dziecko = /dzie|syn|cór|cor/.test(pk);
  newPage(C);
  placeDate(C, d.sign.miejscowosc, d.sign.data);
  field(C, 'Imię i nazwisko', fullName(d.p));
  field(C, 'PESEL', d.p.pesel);
  field(C, 'Adres zamieszkania', addrOneLine(d.adres), { after: 10 });
  title(C, 'Wniosek o zgłoszenie członków rodziny do ubezpieczenia zdrowotnego');
  para(C, ['Zwracam się z prośbą o zgłoszenie do ubezpieczenia zdrowotnego członka rodziny od dnia: {0} .', isoToPLDots(d.rodzina.od) || DOTS], { after: 6 });
  para(C, 'Dane członka rodziny zgłaszanego do ubezpieczenia zdrowotnego:', { after: 4 });
  field(C, 'Imię i nazwisko członka rodziny', m.imienazwisko);
  field(C, 'PESEL', m.pesel);
  field(C, 'Data urodzenia', isoToPLDots(m.dataur));
  field(C, 'Adres zamieszkania', m.adres, { after: 8 });

  para(C, 'Stopień pokrewieństwa*:', { after: 3 });
  checkLine(C, 'współmałżonek', malz);
  checkLine(C, 'dziecko własne, przysposobione lub dziecko współmałżonka', dziecko && !malz);
  checkLine(C, 'inny (jaki?): ............................................................', false);
  gap(C, 4);
  para(C, 'Czy członek rodziny pozostaje we wspólnym gospodarstwie z osobą ubezpieczoną?*', { after: 3 });
  checkLine(C, 'TAK', false); checkLine(C, 'NIE', false);
  gap(C, 4);
  para(C, 'Czy członek rodziny pozostaje na wyłącznym utrzymaniu?*', { after: 3 });
  checkLine(C, 'TAK', false); checkLine(C, 'NIE', false);
  gap(C, 4);
  para(C, 'Kod stopnia niepełnosprawności członka rodziny*:', { after: 3 });
  checkLine(C, 'nie dotyczy', false);
  checkLine(C, 'lekki, umiarkowany, znaczny (jaki?): ............................................', false);
  checkLine(C, 'niepełnosprawność stwierdzona przed 16 rokiem życia', false);
  gap(C, 8);
  para(C, 'Oświadczam, że dane zawarte w formularzu są zgodne ze stanem prawnym i faktycznym. Jestem świadom(a) odpowiedzialności karnej za podanie nieprawdy lub zatajenie prawdy. Jednocześnie zobowiązuję się do niezwłocznego powiadomienia pracodawcy w przypadku zmiany danych podanych w powyższym kwestionariuszu.', { size: 9.5, lh: 13 });
  signature(C, ROLE[d.typ].podpis, { align: 'right', top: 16 });
  gap(C, 8);
  para(C, '* właściwą odpowiedź zaznaczyć znakiem „X”.', { size: 8, lh: 11, color: rgb(0.4, 0.4, 0.4) });
}

// 8. KLAUZULA INFORMACYJNA RODO — 5d
function docRodo(C, d) {
  const praca = d.typ === 'praca';
  newPage(C);
  title(C, praca
    ? 'Klauzula informacyjna dotycząca przetwarzania danych osobowych dla pracownika'
    : 'Klauzula informacyjna dotycząca przetwarzania danych osobowych dla wykonawcy umowy cywilnoprawnej');
  para(C, ['1.  Zgodnie z art. 13 ust. 1 rozporządzenia Parlamentu Europejskiego i Rady (UE) 2016/679 z 27 kwietnia 2016 r. (RODO) informujemy, że administratorem Pani/Pana danych osobowych jest: {0} z siedzibą w {1} przy {2}.',
    d.z.nazwa || DOTS, d.z.miasto || '..............', d.z.ulica || DOTS], { hang: 18, after: 4 });
  para(C, '2.  Na podstawie obowiązujących przepisów wyznaczyliśmy Inspektora Ochrony Danych, z którym można kontaktować się:', { hang: 18, after: 2 });
  para(C, ['–  listownie na adres: {0}', d.z.iodAdres || DOTS + DOTS], { indent: 18, after: 2 });
  para(C, ['–  przez e-mail: {0}', d.z.iodEmail || DOTS + DOTS], { indent: 18, after: 4 });
  if (praca) {
    para(C, '3.  Dane osobowe pozyskane w związku z zatrudnieniem będą przetwarzane w celach: związanych z nawiązaniem i realizacją stosunku pracy; wypełnienia obowiązków pracodawcy wynikających z przepisów prawa pracy, ubezpieczeń społecznych i prawa podatkowego; dochodzenia ewentualnych roszczeń i obrony przed nimi.', { hang: 18, after: 4 });
    para(C, '4.  Podstawą prawną przetwarzania Pani/Pana danych jest: art. 22¹ Kodeksu pracy oraz konieczność wypełnienia obowiązku prawnego ciążącego na administratorze (art. 6 ust. 1 lit. c RODO); niezbędność do wykonania umowy o pracę (art. 6 ust. 1 lit. b RODO); prawnie uzasadniony interes administratora (art. 6 ust. 1 lit. f RODO); zgoda — w zakresie danych podanych dobrowolnie (art. 6 ust. 1 lit. a RODO).', { hang: 18, after: 4 });
  } else {
    para(C, '3.  Dane osobowe pozyskane w związku z zawarciem z Panią/Panem umowy będą przetwarzane w celach: związanych z realizacją podpisanej umowy; dochodzeniem ewentualnych roszczeń i odszkodowań; udzielania odpowiedzi na pisma, wnioski i skargi; udzielania odpowiedzi w toczących się postępowaniach.', { hang: 18, after: 4 });
    para(C, '4.  Podstawą prawną przetwarzania Pani/Pana danych jest: niezbędność do wykonania umowy lub podjęcia działań przed jej zawarciem (art. 6 ust. 1 lit. b RODO); konieczność wypełnienia obowiązku prawnego ciążącego na administratorze (art. 6 ust. 1 lit. c RODO); niezbędność do celów wynikających z prawnie uzasadnionych interesów administratora (art. 6 ust. 1 lit. f RODO).', { hang: 18, after: 4 });
  }
  para(C, '5.  Pozyskane dane osobowe mogą być przekazywane: organom lub podmiotom publicznym uprawnionym do uzyskania danych na podstawie przepisów prawa (np. sądom, organom ścigania, instytucjom państwowym); podmiotom przetwarzającym je na nasze zlecenie.', { hang: 18, after: 4 });
  para(C, praca
    ? '6.  Dane osobowe będą przechowywane przez okres zatrudnienia, a następnie przez okres przechowywania dokumentacji pracowniczej wymagany przepisami prawa (co do zasady 10 lat od końca roku kalendarzowego, w którym stosunek pracy ustał).'
    : '6.  Okres przetwarzania danych jest uzależniony od celu i obliczany w oparciu o: czas obowiązywania umowy; przepisy prawa obligujące do przetwarzania danych przez określony czas; okres niezbędny do obrony naszych interesów.', { hang: 18, after: 4 });
  para(C, '7.  Ma Pani/Pan prawo do: dostępu do swoich danych; sprostowania danych nieprawidłowych oraz uzupełnienia niekompletnych; usunięcia danych; ograniczenia przetwarzania; wniesienia sprzeciwu wobec przetwarzania; przenoszenia danych; wniesienia skargi do Prezesa Urzędu Ochrony Danych Osobowych.', { hang: 18, after: 4 });
  para(C, '8.  W zakresie, w jakim dane są przetwarzane na podstawie zgody — ma Pani/Pan prawo wycofania zgody w dowolnym momencie. Wycofanie zgody nie wpływa na zgodność z prawem przetwarzania dokonanego przed jej wycofaniem. Zgodę można wycofać przez wysłanie oświadczenia na adres korespondencyjny bądź adres e-mail administratora.', { hang: 18, after: 6 });
  signature(C, ROLE[d.typ].podpis, { align: 'right', top: 16 });
}

// 9. OŚWIADCZENIE O WYBORZE UMOWY ZLECENIA — 6
function docWyborUmowy(C, d) {
  newPage(C);
  title(C, 'Oświadczenie');
  para(C, 'Ja, niżej podpisany/a', { after: 2 });
  para(C, fullName(d.p), { raw: true, bold: true, after: 2 });
  para(C, ['zamieszkały/a {0},', addrOneLine(d.adres)], { after: 6 });
  para(C, 'oświadczam, że dobrowolnie i świadomie wybrałem/am formę współpracy na podstawie umowy zlecenia. Forma ta jest zgodna z moimi oczekiwaniami oraz potrzebami wynikającymi z mojego obecnego trybu życia i innych zobowiązań.', { after: 6 });
  para(C, 'W szczególności potwierdzam, że:', { after: 4 });
  para(C, '1.  Chcę świadczyć usługi w elastycznym i lojalnym harmonogramie, który pozwala mi na łączenie wykonywanych zleceń z innymi interesami oraz obowiązkami życiowymi.', { hang: 18, after: 3 });
  para(C, '2.  Forma umowy zlecenia zapewnia mi swobodę organizowania czasu pracy i nie oczekuję, aby świadczenie usług odbywało się w sposób charakterystyczny dla stosunku pracy.', { hang: 18, after: 3 });
  para(C, '3.  Zostałem/am poinformowany/a o różnicach między umową zlecenia a umową o pracę oraz o przysługujących mi prawach.', { hang: 18, after: 3 });
  para(C, '4.  Potwierdzam, że mój wybór nie wynika z przymusu ani nacisku, a współpraca na podstawie umowy zlecenia jest zgodna z moją wolą.', { hang: 18, after: 6 });
  para(C, 'Oświadczam, że powyższe informacje są prawdziwe i składam je dobrowolnie.', { after: 6 });
  // place & date line bottom-left
  ensure(C, 20);
  para(C, `${d.sign.miejscowosc || '..............'}, dnia ${isoToPLDots(d.sign.data) || '..............'} r.`, { raw: true, after: 0 });
  signature(C, 'Podpis zleceniobiorcy', { align: 'right', top: 14 });
  docInformacjaRoznice(C, d);
}
// 9b. INFORMACJA — różnice między umową o pracę a umową zlecenia (druga strona oświadczenia)
function docInformacjaRoznice(C, d) {
  const st = window.Stawki.at(d.umowa.od || d.sign.data); // figures in force when the contract starts
  newPage(C);
  title(C, 'INFORMACJA');
  center(C, 'Różnice między umową o pracę a umową zlecenia', { bold: true, after: 8 });
  para(C, 'Umowa o pracę i umowa zlecenia to dwie odrębne formy zatrudnienia, oparte na różnych przepisach i dające różny zakres praw. Umowa o pracę jest regulowana Kodeksem pracy, natomiast umowa zlecenia – Kodeksem cywilnym (art. 734 i 750). O rzeczywistym charakterze zatrudnienia decyduje faktyczny sposób wykonywania pracy, a nie nazwa nadana umowie przez strony (art. 22 § 1 i § 1¹ Kodeksu pracy).', { after: 8 });
  para(C, 'Umowa o pracę', { bold: true, after: 3 });
  para(C, ['Praca na podstawie umowy o pracę jest wykonywana osobiście, odpłatnie i pod kierownictwem pracodawcy – w wyznaczonym miejscu i czasie, według jego poleceń. W zamian pracownik korzysta z pełnej ochrony przewidzianej w Kodeksie pracy. Przysługuje mu wynagrodzenie nie niższe niż minimalne, które w {0} roku wynosi {1} zł brutto miesięcznie przy pełnym etacie. Obowiązują go normy czasu pracy (8 godzin na dobę i przeciętnie 40 godzin tygodniowo), a za pracę w godzinach nadliczbowych należy się dodatek. Pracownik ma prawo do płatnego urlopu wypoczynkowego w wymiarze 20 lub 26 dni w roku, jest objęty obowiązkowym ubezpieczeniem chorobowym (zasiłek chorobowy i macierzyński), a rozwiązanie umowy wymaga zachowania okresu wypowiedzenia i – przy umowie na czas nieokreślony – uzasadnienia. Szczególną ochroną objęte są m.in. kobiety w ciąży oraz osoby w wieku przedemerytalnym. Okres zatrudnienia wlicza się do stażu pracy i do emerytury, a po zakończeniu pracy pracownik otrzymuje świadectwo pracy.', st.year, window.Stawki.zl(st.wage), window.Stawki.zl(st.hourly)], { after: 8 });
  para(C, 'Umowa zlecenia', { bold: true, after: 3 });
  para(C, ['Umowa zlecenia opiera się na samodzielnym wykonywaniu określonych czynności – zleceniobiorca co do zasady sam organizuje swoją pracę i nie podlega kierownictwu w takim zakresie jak pracownik etatowy. Za każdą godzinę wykonywania zlecenia przysługuje wynagrodzenie nie niższe niż minimalna stawka godzinowa, która w {0} roku wynosi {2} zł brutto (prawa do niej nie można się zrzec). Przy tej formie zatrudnienia nie obowiązują ustawowe normy czasu pracy ani dodatek za nadgodziny, a urlop wypoczynkowy nie przysługuje z mocy prawa. Ubezpieczenie chorobowe jest dobrowolne – zasiłek chorobowy przysługuje tylko wtedy, gdy zleceniobiorca zgłosi się do tego ubezpieczenia. Umowę zlecenia można wypowiedzieć w każdym czasie (art. 746 Kodeksu cywilnego), nie obowiązują tu okresy ani szczególna ochrona przed rozwiązaniem. Okres pracy na zleceniu nie wlicza się do stażu pracowniczego, a po jego zakończeniu wystawiany jest rachunek lub zaświadczenie, a nie świadectwo pracy.', st.year, window.Stawki.zl(st.wage), window.Stawki.zl(st.hourly)], { after: 8 });
  para(C, 'Oświadczam, że zapoznałam/zapoznałem się z powyższą informacją i została ona dla mnie zrozumiała.');
  twoSignatures(C, 'Miejscowość i data', 'Czytelny podpis');
}

// ---------------- Umowa o pracę ----------------

// P1. PIT-2(9) — official form: identification data filled in, the declarations
// (parts C–J) are ticked by the taxpayer by hand
function docPit2(C, d) {
  if (!C.official || !C.official.pit2) return;
  const pages = C.official.pit2.map((pg) => C.doc.addPage(pg));
  C.page = null;
  const p1 = pages[0];
  const id = d.p.pesel || d.p.nip || '';
  stampComb(C, p1, id, combCells('└────┴────┴────┴────┴────┴────┴────┴────┴────┴────┴────┘', 59.8, 241.6), 55.5);
  stamp(C, p1, d.p.nazwisko.toUpperCase(), 48, 222);
  stamp(C, p1, (d.p.imiona.split(/\s+/)[0] || '').toUpperCase(), 259, 222);
  stampComb(C, p1, ddmmyyyy(d.p.dataur), combCells(DATE_COMB, 429.3, 571.6), 220);
  stamp(C, p1, (d.z.nazwa || '').toUpperCase(), 48, 276);
  stampComb(C, pages[1], ddmmyyyy(d.sign.data), combCells(DATE_COMB, 107.4, 249.7), 509);
}
// "Miejscowość, dnia …" line on the left (data only — the same in both columns)
function placeLine(C, d) {
  ensure(C, 20);
  para(C, `${d.sign.miejscowosc || '..............'}, dnia ${isoToPLDots(d.sign.data) || '..............'} r.`, { raw: true, after: 0 });
}

// P2. OŚWIADCZENIE PRACOWNIKA DLA CELÓW ZUS
function docZusPracownik(C, d) {
  newPage(C);
  title(C, 'Oświadczenie pracownika dla celów ubezpieczeń społecznych i ubezpieczenia zdrowotnego');
  identityBlock(C, d, false);
  para(C, 'Jako Pracownik oświadczam, że:', { after: 6 });
  const pts = [
    'Nie jestem/Jestem* jednocześnie zatrudniona/ny u innego pracodawcy na podstawie umowy o pracę.',
    'Nie wykonuję/Wykonuję* umowę zlecenia lub inną umowę o świadczenie usług na rzecz innego podmiotu.',
    'Nie prowadzę/Prowadzę* pozarolniczą działalność gospodarczą.',
    PT_EMERYT,
    PT_NIEPELNOSPR,
    PT_STUDENT,
    PT_REZYDENCJA,
  ];
  pts.forEach((p, i) => para(C, ['{0}.  ' + p, i + 1], { hang: 18, after: 3 }));
  gap(C, 6);
  para(C, 'Oświadczam, że wszystkie informacje są zgodne ze stanem faktycznym i prawnym. Zobowiązuję się niezwłocznie, nie później niż w ciągu 3 dni, poinformować Pracodawcę w formie pisemnej o wszelkich zmianach dotyczących treści niniejszego oświadczenia.', { size: 9.5, lh: 13, after: 2 });
  placeLine(C, d);
  signature(C, 'podpis pracownika', { align: 'right', top: 14 });
  gap(C, 10);
  para(C, NOTE_SKRESLIC, { size: 8, lh: 11, color: rgb(0.4, 0.4, 0.4) });
}

// P3. INFORMACJA O WARUNKACH ZATRUDNIENIA (art. 29 § 3 KP)
function docWarunki(C, d) {
  newPage(C);
  placeDate(C, d.sign.miejscowosc, d.sign.data);
  field(C, 'Pracodawca', d.z.nazwa);
  field(C, 'Pracownik', fullName(d.p), { after: 8 });
  title(C, 'Informacja o warunkach zatrudnienia');
  para(C, 'Działając na podstawie art. 29 § 3 Kodeksu pracy, informuję, że:', { after: 6 });
  const pts = [
    'Obowiązuje Panią/Pana dobowa norma czasu pracy wynosząca 8 godzin i tygodniowa norma czasu pracy wynosząca przeciętnie 40 godzin w przeciętnie pięciodniowym tygodniu pracy, w przyjętym okresie rozliczeniowym: ..............................',
    'Dobowy wymiar czasu pracy wynosi 8 godzin, a tygodniowy — przeciętnie 40 godzin (przy pełnym wymiarze czasu pracy; przy niepełnym wymiarze — proporcjonalnie).',
    'Przysługują Pani/Panu przerwy w pracy: przerwa trwająca co najmniej 15 minut, wliczana do czasu pracy, jeżeli dobowy wymiar czasu pracy wynosi co najmniej 6 godzin; druga przerwa trwająca co najmniej 15 minut — przy dobowym wymiarze dłuższym niż 9 godzin; trzecia — przy dobowym wymiarze dłuższym niż 16 godzin.',
    'Przysługuje Pani/Panu prawo do nieprzerwanego odpoczynku: dobowego — co najmniej 11 godzin, tygodniowego — co najmniej 35 godzin.',
    'Praca w godzinach nadliczbowych jest dopuszczalna w razie konieczności prowadzenia akcji ratowniczej lub szczególnych potrzeb pracodawcy. Za pracę w godzinach nadliczbowych przysługuje, oprócz normalnego wynagrodzenia, dodatek w wysokości 100 % albo 50 % wynagrodzenia lub czas wolny od pracy — na zasadach określonych w Kodeksie pracy.',
    'Praca zmianowa: nie dotyczy / dotyczy* — zasady przechodzenia ze zmiany na zmianę: ..............................',
    'Miejsca wykonywania pracy i zasady przemieszczania się między nimi (w przypadku kilku miejsc pracy): ..............................',
    'Poza składnikami określonymi w umowie o pracę przysługują Pani/Panu inne składniki wynagrodzenia oraz świadczenia pieniężne lub rzeczowe: ..............................',
    'Wymiar przysługującego Pani/Panu płatnego urlopu wypoczynkowego wynosi 20 dni w roku kalendarzowym — przy zatrudnieniu krótszym niż 10 lat, albo 26 dni — przy zatrudnieniu co najmniej 10 lat (przy niepełnym wymiarze czasu pracy — proporcjonalnie).',
    'Rozwiązanie stosunku pracy następuje: na mocy porozumienia stron; za wypowiedzeniem; bez wypowiedzenia; z upływem czasu, na który umowa była zawarta. Oświadczenie o wypowiedzeniu lub rozwiązaniu umowy bez wypowiedzenia wymaga formy pisemnej.',
    'Okres wypowiedzenia umowy na okres próbny wynosi: 3 dni robocze — jeżeli okres próbny nie przekracza 2 tygodni; 1 tydzień — jeżeli jest dłuższy niż 2 tygodnie; 2 tygodnie — jeżeli wynosi 3 miesiące. Okres wypowiedzenia umowy na czas określony i na czas nieokreślony wynosi: 2 tygodnie — przy zatrudnieniu krótszym niż 6 miesięcy; 1 miesiąc — przy zatrudnieniu co najmniej 6 miesięcy; 3 miesiące — przy zatrudnieniu co najmniej 3 lata.',
    'Prawo do szkoleń zapewnianych przez pracodawcę (ogólne zasady polityki szkoleniowej): ..............................',
    'Układ zbiorowy pracy lub inne porozumienie zbiorowe, którym jest Pani/Pan objęta/y: nie dotyczy / dotyczy*: ..............................',
    'Wynagrodzenie za pracę wypłacane jest raz w miesiącu, z dołu, do .......... dnia następnego miesiąca kalendarzowego — przelewem na wskazany rachunek płatniczy albo, na wniosek pracownika, do rąk własnych.',
    'Pora nocna obejmuje czas od godz. .......... do godz. .......... . Przybycie i obecność w pracy potwierdza się przez: .............................. . Nieobecność w pracy należy usprawiedliwić niezwłocznie, nie później niż w drugim dniu nieobecności.',
    'Składki na ubezpieczenia społeczne związane ze stosunkiem pracy odprowadzane są do Zakładu Ubezpieczeń Społecznych (ZUS).',
  ];
  pts.forEach((p, i) => para(C, ['{0}.  ' + p, i + 1], { hang: 18, after: 3 }));
  twoSignatures(C, 'data i podpis Pracodawcy', 'data i podpis Pracownika (potwierdzenie otrzymania)');
  gap(C, 8);
  para(C, NOTE_SKRESLIC, { size: 8, lh: 11, color: rgb(0.4, 0.4, 0.4) });
}

// P4. OŚWIADCZENIE BHP (akta osobowe cz. B)
function docBhp(C, d) {
  newPage(C);
  field(C, 'Imię i nazwisko', fullName(d.p));
  field(C, 'Pracodawca', d.z.nazwa, { after: 10 });
  title(C, 'Oświadczenie pracownika o zapoznaniu się z przepisami BHP i ryzykiem zawodowym');
  para(C, 'Oświadczam, że przed dopuszczeniem do pracy:', { after: 6 });
  const pts = [
    'odbyłam/em szkolenie wstępne w dziedzinie bezpieczeństwa i higieny pracy (instruktaż ogólny i stanowiskowy);',
    'zapoznałam/em się z przepisami oraz zasadami bezpieczeństwa i higieny pracy oraz przepisami przeciwpożarowymi obowiązującymi na moim stanowisku pracy i zobowiązuję się do ich przestrzegania;',
    'zostałam/em poinformowana/y o ryzyku zawodowym, które wiąże się z wykonywaną pracą, oraz o zasadach ochrony przed zagrożeniami;',
    'otrzymałam/em informację o pracownikach wyznaczonych do udzielania pierwszej pomocy oraz do wykonywania działań w zakresie zwalczania pożarów i ewakuacji pracowników.',
  ];
  pts.forEach((p, i) => para(C, ['{0})  ' + p, i + 1], { hang: 18, after: 4 }));
  gap(C, 6);
  placeLine(C, d);
  signature(C, 'podpis pracownika', { align: 'right', top: 14 });
}

// INFORMACJA O PRAWIE WSTĘPOWANIA DO ZWIĄZKÓW ZAWODOWYCH — cudzoziemcy
// (art. 5 ust. 4 ustawy z 20.03.2025 r. o warunkach dopuszczalności powierzania pracy cudzoziemcom;
//  treść wg art. 1–3 ustawy z 23.05.1991 r. o związkach zawodowych)
function docZwiazkiInfo(C, d) {
  newPage(C);
  field(C, 'Imię i nazwisko', fullName(d.p));
  field(C, d.typ === 'praca' ? 'Pracodawca' : 'Zleceniodawca', d.z.nazwa, { after: 10 });
  title(C, 'Informacja o prawie wstępowania do związków zawodowych');
  para(C, 'Na podstawie art. 5 ust. 4 ustawy z dnia 20 marca 2025 r. o warunkach dopuszczalności powierzania pracy cudzoziemcom na terytorium Rzeczypospolitej Polskiej informujemy, że przysługuje Pani/Panu prawo wstępowania do związków zawodowych na zasadach określonych w ustawie z dnia 23 maja 1991 r. o związkach zawodowych.', { after: 6 });
  const pts = [
    'Prawo tworzenia związków zawodowych i wstępowania do nich przysługuje osobom wykonującym pracę zarobkową — pracownikom oraz osobom świadczącym pracę za wynagrodzeniem na innej podstawie niż stosunek pracy (na przykład na podstawie umowy zlecenia), na zasadach określonych w tej ustawie.',
    'Przynależność do związku zawodowego jest dobrowolna. Nikt nie może ponosić ujemnych następstw z powodu przynależności do związku zawodowego lub pozostawania poza nim albo wykonywania funkcji związkowej.',
    'Związki zawodowe reprezentują i bronią praw oraz interesów zawodowych i socjalnych osób wykonujących pracę zarobkową.',
  ];
  pts.forEach((p, i) => para(C, ['{0}.  ' + p, i + 1], { hang: 18, after: 3 }));
  gap(C, 6);
  para(C, 'Oświadczam, że otrzymałam/em powyższą informację na piśmie, w języku dla mnie zrozumiałym.', { after: 4 });
  placeLine(C, d);
  signature(C, d.typ === 'praca' ? 'podpis pracownika' : 'podpis zleceniobiorcy', { align: 'right', top: 14 });
}

// P5. INFORMACJA DOT. RÓWNEGO TRAKTOWANIA (art. 94¹ KP)
function docRowne(C, d) {
  newPage(C);
  field(C, 'Imię i nazwisko', fullName(d.p));
  field(C, 'Pracodawca', d.z.nazwa, { after: 10 });
  title(C, 'Informacja dotycząca równego traktowania w zatrudnieniu');
  para(C, 'Zgodnie z art. 94¹ Kodeksu pracy pracodawca udostępnia pracownikom tekst przepisów dotyczących równego traktowania w zatrudnieniu. Poniżej przedstawiamy ich najważniejszą treść (rozdział IIa działu pierwszego Kodeksu pracy).', { after: 6 });
  const pts = [
    'Pracownicy mają równe prawa z tytułu jednakowego wypełniania takich samych obowiązków; dotyczy to w szczególności równego traktowania mężczyzn i kobiet w zatrudnieniu.',
    'Jakakolwiek dyskryminacja w zatrudnieniu, bezpośrednia lub pośrednia, w szczególności ze względu na płeć, wiek, niepełnosprawność, rasę, religię, narodowość, przekonania polityczne, przynależność związkową, pochodzenie etniczne, wyznanie, orientację seksualną, zatrudnienie na czas określony lub nieokreślony, zatrudnienie w pełnym lub w niepełnym wymiarze czasu pracy — jest niedopuszczalna.',
    'Pracownicy powinni być równo traktowani w zakresie nawiązania i rozwiązania stosunku pracy, warunków zatrudnienia, awansowania oraz dostępu do szkolenia w celu podnoszenia kwalifikacji zawodowych.',
    'Dyskryminowanie bezpośrednie istnieje wtedy, gdy pracownik z jednej lub z kilku wymienionych przyczyn był, jest lub mógłby być traktowany w porównywalnej sytuacji mniej korzystnie niż inni pracownicy. Dyskryminowanie pośrednie istnieje wtedy, gdy na skutek pozornie neutralnego postanowienia, zastosowanego kryterium lub podjętego działania występują lub mogłyby wystąpić niekorzystne dysproporcje albo szczególnie niekorzystna sytuacja wobec wszystkich lub znacznej liczby pracowników należących do grupy wyróżnionej ze względu na jedną lub kilka wymienionych przyczyn.',
    'Przejawem dyskryminowania jest także: zachęcanie innej osoby do naruszenia zasady równego traktowania lub nakazanie jej naruszenia tej zasady; molestowanie — niepożądane zachowanie, którego celem lub skutkiem jest naruszenie godności pracownika i stworzenie wobec niego zastraszającej, wrogiej, poniżającej, upokarzającej lub uwłaczającej atmosfery; molestowanie seksualne — każde niepożądane zachowanie o charakterze seksualnym lub odnoszące się do płci pracownika.',
    'Pracownicy mają prawo do jednakowego wynagrodzenia za jednakową pracę lub za pracę o jednakowej wartości.',
    'Osoba, wobec której pracodawca naruszył zasadę równego traktowania w zatrudnieniu, ma prawo do odszkodowania w wysokości nie niższej niż minimalne wynagrodzenie za pracę.',
    'Skorzystanie przez pracownika z uprawnień przysługujących z tytułu naruszenia zasady równego traktowania w zatrudnieniu nie może być podstawą niekorzystnego traktowania pracownika ani powodować wobec niego jakichkolwiek negatywnych konsekwencji.',
  ];
  pts.forEach((p, i) => para(C, ['{0}.  ' + p, i + 1], { hang: 18, after: 3 }));
  gap(C, 6);
  para(C, 'Oświadczam, że zapoznałam/em się z powyższą informacją.', { after: 4 });
  placeLine(C, d);
  signature(C, 'podpis pracownika', { align: 'right', top: 14 });
}

// P6. ZAKRES CZYNNOŚCI
function docZakres(C, d) {
  newPage(C);
  placeDate(C, d.sign.miejscowosc, d.sign.data);
  field(C, 'Pracodawca', d.z.nazwa);
  field(C, 'Pracownik', fullName(d.p));
  para(C, ['Stanowisko: {0}', d.umowa.stanowisko ? { tr: d.umowa.stanowisko } : DOTS], { bold: true, after: 8 });
  title(C, 'Zakres czynności pracownika');
  para(C, 'Do podstawowych obowiązków pracownika na zajmowanym stanowisku należy:', { after: 6 });
  for (let i = 1; i <= 8; i++) para(C, `${i}.  ..........................................................................................`, { raw: true, after: 5 });
  gap(C, 4);
  para(C, 'Pracownik podlega bezpośrednio: ..............................', { after: 6 });
  para(C, 'Pracownik jest obowiązany wykonywać pracę sumiennie i starannie oraz stosować się do poleceń przełożonych, które dotyczą pracy, jeżeli nie są one sprzeczne z przepisami prawa lub umową o pracę (art. 100 § 1 Kodeksu pracy).', { after: 6 });
  para(C, 'Przyjmuję powyższy zakres czynności do wiadomości i stosowania.');
  twoSignatures(C, 'data i podpis Pracodawcy', 'data i podpis Pracownika');
}

// P7. OŚWIADCZENIE O ZAPOZNANIU SIĘ Z PRZEPISAMI ZAKŁADOWYMI
function docPrzepisy(C, d) {
  newPage(C);
  field(C, 'Imię i nazwisko', fullName(d.p));
  field(C, 'Pracodawca', d.z.nazwa, { after: 10 });
  title(C, 'Oświadczenie pracownika o zapoznaniu się z przepisami zakładowymi');
  para(C, 'Oświadczam, że przed dopuszczeniem do pracy:', { after: 6 });
  const pts = [
    'zapoznałam/em się z treścią regulaminu pracy oraz regulaminu wynagradzania obowiązujących u pracodawcy (jeżeli zostały wprowadzone) i zobowiązuję się do ich przestrzegania;',
    'otrzymałam/em informację o warunkach zatrudnienia, o której mowa w art. 29 § 3 Kodeksu pracy;',
    'zostałam/em poinformowana/y o obowiązku zachowania w tajemnicy informacji, których ujawnienie mogłoby narazić pracodawcę na szkodę;',
    'zostałam/em poinformowana/y o celach, zakresie i sposobie zastosowania monitoringu u pracodawcy (jeżeli został wprowadzony);',
    'zostałam/em poinformowana/y o wprowadzeniu kontroli trzeźwości lub kontroli na obecność środków działających podobnie do alkoholu oraz o sposobie jej przeprowadzania (jeżeli została wprowadzona);',
    'zapoznałam/em się z obowiązującymi u pracodawcy zasadami przeciwdziałania mobbingowi i dyskryminacji;',
    'zostałam/em poinformowana/y o zasadach odpowiedzialności materialnej za powierzone mienie oraz o zasadach przydziału odzieży roboczej i środków ochrony indywidualnej.',
  ];
  pts.forEach((p, i) => para(C, ['{0})  ' + p, i + 1], { hang: 18, after: 4 }));
  gap(C, 6);
  placeLine(C, d);
  signature(C, 'podpis pracownika', { align: 'right', top: 14 });
}

// P8. ZGODA NA PIT W FORMIE ELEKTRONICZNEJ (lista A)
function docZgodaPit(C, d) {
  newPage(C);
  placeDate(C, d.sign.miejscowosc, d.sign.data);
  field(C, 'Imię i nazwisko', fullName(d.p));
  field(C, 'Pracodawca', d.z.nazwa, { after: 12 });
  title(C, 'Zgoda na przekazywanie informacji podatkowych w formie elektronicznej');
  para(C, 'Wyrażam zgodę na przekazywanie mi przez pracodawcę imiennych informacji podatkowych (w szczególności PIT-11) w formie elektronicznej, na adres e-mail: ............................................................', { after: 6 });
  para(C, 'Zobowiązuję się niezwłocznie poinformować pracodawcę o zmianie adresu e-mail. Zgoda może zostać wycofana w każdym czasie.');
  signature(C, 'podpis pracownika', { align: 'right', top: 40 });
}

// P9. OŚWIADCZENIE O UPRAWNIENIACH RODZICIELSKICH (art. 148³, 178 § 2, 188 KP)
function docRodzic(C, d) {
  newPage(C);
  placeDate(C, d.sign.miejscowosc, d.sign.data);
  field(C, 'Imię i nazwisko', fullName(d.p));
  field(C, 'Pracodawca', d.z.nazwa, { after: 12 });
  title(C, 'Oświadczenie o korzystaniu z uprawnień rodzicielskich');
  para(C, 'Właściwą odpowiedź zaznaczyć znakiem „X”.', { size: 9, color: rgb(0.4, 0.4, 0.4), after: 6 });
  checkLine(C, 'Nie dotyczy — nie jestem rodzicem ani opiekunem dziecka w wieku do 14 lat.', false);
  gap(C, 6);
  para(C, '1.  Jako rodzic lub opiekun dziecka w wieku do 14 lat oświadczam, że ze zwolnienia od pracy w wymiarze 16 godzin albo 2 dni w roku kalendarzowym, z zachowaniem prawa do wynagrodzenia (art. 188 Kodeksu pracy):', { hang: 18, after: 2 });
  checkLine(C, 'zamierzam korzystać,', false, { indent: 18 });
  checkLine(C, 'nie zamierzam korzystać.', false, { indent: 18 });
  gap(C, 6);
  para(C, '2.  Jako rodzic lub opiekun dziecka do ukończenia przez nie 8. roku życia (art. 178 § 2 Kodeksu pracy) wyrażam zgodę / nie wyrażam zgody* na:', { hang: 18, after: 2 });
  ['pracę w godzinach nadliczbowych,', 'pracę w porze nocnej,', 'pracę w systemie przerywanego czasu pracy,', 'delegowanie poza stałe miejsce pracy.']
    .forEach((t) => para(C, ['–  ' + t + '  {0}', '.....................'], { indent: 18, after: 2 }));
  gap(C, 8);
  signature(C, 'podpis pracownika', { align: 'right', top: 30 });
  gap(C, 8);
  para(C, NOTE_SKRESLIC, { size: 8, lh: 11, color: rgb(0.4, 0.4, 0.4) });
}

// P10. ZAKŁADKI DO AKT OSOBOWYCH — części A–E (wewnętrzne, tylko po polsku)
const AKTA = {
  A: ['Kwestionariusz osobowy', 'Paszport', 'Dokumenty leg. pobyt', 'Skierowanie na badanie', 'BHP', 'Orzeczenie lekarskie'],
  B: ['Kwestionariusz osobowy', 'RODO', 'BHP', 'Oświadczenie BHP', 'Informacja dot. równego traktowania', 'Umowa o pracę',
    'Zakres czynności', 'Informacja o warunkach zatrudnienia', 'Oświadczenie pracownika o przepisach zakładowych', 'PIT-2',
    'Informacja PPK', 'Rezygnacja PPK', 'ZUA', 'Powiadomienie o powierzeniu pracy'],
  C: [], D: [], E: [],
};
function docZakladki(C, d) {
  const f = C.cols[0].font, b = C.cols[0].bold, black = rgb(0, 0, 0);
  const x0 = MARGIN, w = A4[0] - MARGIN * 2, numW = 70, rowH = 24, rows = 16;
  Object.keys(AKTA).forEach((cz) => {
    newPage(C, true);
    let y = A4[1] - MARGIN - 10;
    const mid = (t, font, size) => { font.draw(C.page, t, { x: (A4[0] - font.widthOfTextAtSize(t, size)) / 2, y, size, color: black }); };
    mid('Akta osobowe', b, 20); y -= 28;
    mid('część ' + cz, b, 16); y -= 34;
    f.draw(C.page, 'Imię i nazwisko: ' + fullName(d.p), { x: x0, y, size: 12, color: black }); y -= 24;
    const top = y;
    for (let i = 0; i <= rows + 1; i++) C.page.drawLine({ start: { x: x0, y: top - i * rowH }, end: { x: x0 + w, y: top - i * rowH }, thickness: 0.6, color: black });
    [x0, x0 + numW, x0 + w].forEach((x) => C.page.drawLine({ start: { x, y: top }, end: { x, y: top - (rows + 1) * rowH }, thickness: 0.6, color: black }));
    b.draw(C.page, 'Liczba kolejna', { x: x0 + 5, y: top - 16, size: 9, color: black });
    b.draw(C.page, 'Określenie dokumentu', { x: x0 + numW + 8, y: top - 16, size: 10, color: black });
    AKTA[cz].forEach((name, i) => {
      const ry = top - (i + 1) * rowH - 16;
      f.draw(C.page, String(i + 1), { x: x0 + 28, y: ry, size: 10.5, color: black });
      f.draw(C.page, name, { x: x0 + numW + 8, y: ry, size: 10.5, color: black });
    });
  });
}

// ============================================================
//                    BUILD COMBINED PDF
// ============================================================
// tr: null (Polish only) or { map: {polish: translation}, script } for the bilingual variant
async function generateKomplet(d, tr) {
  await pdfLib();
  const doc = await PDFDocument.create();
  doc.registerFontkit(window.fontkit);
  const now = new Date();
  doc.setTitle(KOMPLET_TITLE[d.typ]);
  doc.setAuthor('TD Consulting Group');
  doc.setProducer('TD Consulting Group — Portal dokumentów');
  doc.setCreator('TD Consulting Group — Portal dokumentów');
  doc.setCreationDate(now);
  doc.setModificationDate(now);
  const font = await doc.embedFont(fontRegular);
  const bold = await doc.embedFont(fontBold);
  const faces = { pl: plainFace(font), plBold: plainFace(bold) };
  if (tr) {
    const sf = scriptFonts[tr.script];
    faces.tr = sf ? mixedFace(await doc.embedFont(sf[0]), font) : faces.pl;
    faces.trBold = sf ? mixedFace(await doc.embedFont(sf[1]), bold) : faces.plBold;
  }
  const C = makeCtx(doc, faces, tr ? ((s) => tr.map[s] || s) : null);
  C.official = {};
  for (const key of Object.keys(OFFICIAL_FORMS)) {
    if (!d.docs[key] || DOC_ORDER[d.typ].indexOf(key) < 0) continue;
    const src = await PDFDocument.load(await loadOfficial(key));
    C.official[key] = await doc.copyPages(src, src.getPageIndices());
  }
  renderDocs(C, d);
  return await doc.save();
}
function renderDocs(C, d) {
  const fn = {
    umowa: docUmowa, kwestKand: docKwestKandydat, kwest: docKwestionariusz, wybor: docWyborUmowy, gotowka: docGotowka, rodo: docRodo,
    zus: docOswiadczenieZus, wykonawca: docOswiadczenieWykonawcy, pit2: docPit2, rodzina: docCzlonkowieRodziny,
    ppkInfo: docInformacjaPpk, ppkRez: docRezygnacjaPpk, bhp: docBhp, rowne: docRowne, zakres: docZakres,
    warunki: docWarunki, przepisy: docPrzepisy, zusPrac: docZusPracownik, zgodaPit: docZgodaPit, rodzic: docRodzic,
    zakladki: docZakladki, zwiazki: docZwiazkiInfo,
  };
  DOC_ORDER[d.typ].forEach((k) => { if (d.docs[k]) fn[k](C, d); });
}
const KOMPLET_TITLE = { zlecenie: 'Umowa zlecenie — komplet dokumentów', praca: 'Umowa o pracę — komplet dokumentów' };

// ---------------- Translation (bilingual variant) ----------------
// Fonts for scripts Roboto does not cover; loaded only when such a language is used.
const SCRIPT_FONT_FILES = {
  georgian: ['fonts/NotoSansGeorgian-Regular.ttf', 'fonts/NotoSansGeorgian-Bold.ttf'],
  armenian: ['fonts/NotoSansArmenian-Regular.ttf', 'fonts/NotoSansArmenian-Bold.ttf'],
};
const scriptFonts = {};
async function loadScriptFonts(script) {
  const files = SCRIPT_FONT_FILES[script];
  if (!files || scriptFonts[script]) return;
  scriptFonts[script] = await Promise.all(files.map(f => fetch(f).then(r => {
    if (!r.ok) throw new Error('Brak czcionki: ' + f);
    return r.arrayBuffer();
  })));
}

// every translatable string of the selected documents (dry run with a recording "translator")
async function collectStrings(d) {
  const seen = new Set();
  await pdfLib();
  const doc = await PDFDocument.create();
  doc.registerFontkit(window.fontkit);
  const face = plainFace(await doc.embedFont(fontRegular));
  renderDocs(makeCtx(doc, { pl: face, plBold: face, tr: face, trBold: face }, (s) => { seen.add(s); return s; }), d);
  return Array.from(seen).filter(s => /[A-Za-zÀ-ž]/.test(s));
}

const TR_FN = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/translate-docs';
const TR_CHUNK_CHARS = 2400;
const TR_PARALLEL = 4;
function trCacheKey(target) { return 'tdcg_tr_v1_' + target.trim().toLowerCase(); }

// target: citizenship (Polish adjective, e.g. "ukraińskie") or an explicit language name.
// Returns { map, script, language, fallback }. Translations are cached per target in
// this browser, so only strings not seen before are sent to the model.
async function getTranslations(target, strings, onProgress) {
  let cache = { map: {} };
  try { cache = JSON.parse(localStorage.getItem(trCacheKey(target))) || cache; } catch (e) { /* ignore */ }
  const missing = strings.filter(s => !cache.map[s]);
  if (missing.length) {
    const sess = await window.sb.auth.getSession();
    const token = sess && sess.data && sess.data.session ? sess.data.session.access_token : '';
    if (!token) throw new Error('Sesja wygasła — zaloguj się ponownie.');
    const chunks = [];
    let cur = [], len = 0;
    missing.forEach(s => {
      if (cur.length && len + s.length > TR_CHUNK_CHARS) { chunks.push(cur); cur = []; len = 0; }
      cur.push(s); len += s.length;
    });
    if (cur.length) chunks.push(cur);
    let done = 0, next = 0;
    const worker = async () => {
      while (next < chunks.length) {
        const chunk = chunks[next++];
        const res = await fetch(TR_FN, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ target, strings: chunk }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || ('Błąd tłumaczenia (' + res.status + ')'));
        chunk.forEach((s, i) => { if (body.translations[i]) cache.map[s] = body.translations[i]; });
        cache.script = body.script; cache.language = body.language; cache.fallback = !!body.fallback;
        try { localStorage.setItem(trCacheKey(target), JSON.stringify(cache)); } catch (e) { /* quota */ }
        if (onProgress) onProgress(++done, chunks.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(TR_PARALLEL, chunks.length) }, worker));
  }
  return cache;
}

// ---------------- ASCII helper for filename ----------------
function toAsciiLetters(s) {
  const map = { ą:'a', ć:'c', ę:'e', ł:'l', ń:'n', ó:'o', ś:'s', ź:'z', ż:'z',
    Ą:'A', Ć:'C', Ę:'E', Ł:'L', Ń:'N', Ó:'O', Ś:'S', Ź:'Z', Ż:'Z' };
  return (s || '').split('').map(c => map[c] || c).join('').replace(/[^a-zA-Z0-9]/g, '');
}

// ---------------- Submit ----------------
const form = document.getElementById('form');
const submitBtn = document.getElementById('submitBtn');
const statusEl = document.getElementById('status');
function showStatus(msg, type) { statusEl.textContent = msg; statusEl.className = 'status ' + type; }

// Pay below the statutory minimum in force on the contract's start date -> a message, else ''.
// (The public intake form checks the same; here the officer may have typed the terms by hand.)
// A wymiar the function cannot read (free text) is not judged.
function placaPonizejMinimum(d) {
  const u = d.umowa;
  if (u.minimalna || !window.Stawki) return '';
  const st = parseFloat(String(u.stawka || '').replace(/\s/g, '').replace(',', '.'));
  if (!(st > 0)) return '';
  const min = window.Stawki.at(u.od || d.sign.data), zl = window.Stawki.zl;
  const od = min.from.split('-').reverse().join('.');
  if (u.jedn === 'godz' || (d.typ === 'zlecenie' && u.jedn !== 'mies')) {
    return st < min.hourly ? `Stawka ${zl(st)} zł za godzinę jest niższa niż minimalna stawka godzinowa: ${zl(min.hourly)} zł brutto (obowiązuje od ${od} r.).` : '';
  }
  if (d.typ !== 'praca') return ''; // zlecenie paid monthly: depends on the hours actually worked
  const w = String(u.wymiar || '').toLowerCase().replace(',', '.');
  const m = /(\d+)\s*\/\s*(\d+)/.exec(w), dz = /(^|[^\d.])(0\.\d+|1(\.0+)?)(?![\d.])/.exec(w);
  const etat = m && +m[2] ? +m[1] / +m[2] : /pe[łl]n/.test(w) || !w ? 1 : dz ? parseFloat(dz[2]) : NaN;
  if (!(etat > 0 && etat <= 1)) return '';
  const prog = Math.round(min.wage * etat * 100) / 100;
  return st < prog ? `Wynagrodzenie ${zl(st)} zł miesięcznie jest niższe niż minimalne wynagrodzenie za pracę: ${zl(prog)} zł brutto (${u.wymiar || 'pełny etat'}; obowiązuje od ${od} r.).` : '';
}

function anyDocSelected(d) {
  return DOC_ORDER[d.typ].some(k => d.docs[k]);
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  statusEl.className = 'status';
  // a client whose service is suspended until its debt is paid gets a komplet only through an administrator's exception
  const bl = window.PortalBlokady && window.PortalBlokady.dla(tplNip());
  if (bl && !confirm(bl.tekst + '.\n\nKomplet dla tego klienta generuje się tylko w ramach wyjątku administratora. Kontynuować?')) return;

  let firstInvalid = null;
  form.querySelectorAll('input[required]').forEach(inp => {
    const v = (inp.value || '').trim();
    if (!v) { inp.setCustomValidity('To pole jest wymagane.'); if (!firstInvalid) firstInvalid = inp; }
    else inp.setCustomValidity('');
  });
  if (!form.checkValidity()) {
    form.reportValidity();
    if (firstInvalid) firstInvalid.focus();
    showStatus('Uzupełnij wszystkie wymagane pola.', 'error');
    return;
  }

  await umowaTpl.pending;
  await window.Stawki.ready;
  const data = collectData();
  if (!anyDocSelected(data)) { showStatus('Zaznacz przynajmniej jeden dokument do wygenerowania.', 'error'); return; }
  const zaMalo = placaPonizejMinimum(data);
  if (zaMalo && !confirm(zaMalo + '\n\nWygenerować dokumenty mimo to?')) { showStatus(zaMalo, 'error'); document.getElementById('u_stawka').focus(); return; }
  // the firm's template: unknown fields, blanks nobody fills, a wage different from the one written in it
  const uwagiTpl = data.docs.umowa ? uwagiWzoru(data) : [];
  if (uwagiTpl.length && !confirm('Wzór umowy klienta:\n– ' + uwagiTpl.join('\n– ') + '\n\nWygenerować dokumenty mimo to?')) { showStatus(uwagiTpl.join(' '), 'error'); return; }

  submitBtn.disabled = true;
  const orig = submitBtn.textContent;
  submitBtn.textContent = 'Generowanie...';

  try {
    await loadFonts();
    let tr = null, trNote = '';
    // translation switched off for this account: the set is generated in Polish only, and the page says so
    if (data.tlumaczenie.on && !uprMoze('kadry.tlumaczenie')) {
      data.tlumaczenie.on = false;
      trNote = ' Bez tłumaczenia — tłumaczenie dokumentów (AI) jest wyłączone dla Twojego konta.';
    }
    if (data.tlumaczenie.on) {
      const target = data.tlumaczenie.jezyk || data.p.obywatelstwo;
      if (!target) throw new Error('Podaj obywatelstwo albo język tłumaczenia.');
      const strings = await collectStrings(data);
      submitBtn.textContent = 'Tłumaczenie…';
      tr = await getTranslations(target, strings, (n, all) => { submitBtn.textContent = `Tłumaczenie… ${n}/${all}`; });
      await loadScriptFonts(tr.script);
      trNote = ` Tłumaczenie: ${tr.language || target}` + (tr.fallback ? ' (język obywatelstwa nie jest obsługiwany w PDF — użyto angielskiego)' : '') + '.';
      submitBtn.textContent = 'Generowanie...';
    }
    const bytes = await generateKomplet(data, tr);
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const safe = toAsciiLetters(`${data.p.nazwisko}_${data.p.imiona}`).toLowerCase() || 'zleceniobiorca';
    const filename = `${data.typ === 'praca' ? 'Umowa_o_prace' : 'Umowa_zlecenie'}_komplet_${safe}_${data.sign.data || ''}.pdf`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(a.href);

    showStatus('Komplet został wygenerowany i pobrany.' + trNote, 'success');

    // Save / update the worker profile in the portal directory (non-blocking)
    if (window.Workers && window.Workers.save && uprMoze('kadry.dane.edycja')) {
      try {
        await window.Workers.save({
          nazwisko: data.p.nazwisko, imiona: data.p.imiona, pesel: data.p.pesel,
          data: { p: data.p, adres: data.adres, meld: data.meld },
        });
        loadWorkers();
      } catch (err) { console.warn('worker save failed:', err); }
    }

    // Save to history (non-blocking — never fails the generation)
    if (window.DocHistory && window.DocHistory.save) {
      try {
        const saved = await window.DocHistory.save({
          docType: 'umowa-zlecenie',
          title: data.typ === 'praca' ? 'Umowa o pracę — komplet' : 'Umowa zlecenie — komplet',
          subject: fullName(data.p),
          filename,
          payload: data,
          pdfBytes: bytes,
        });
        // attach the packet to its submission, so it can be sent to the client for signing
        let uwaga = '';
        if (zgloszenieId && saved && saved.pdf_path) {
          // "Zmiana danych pracowników" switched off = Kadry read-only: the set is generated and kept in the
          // history, but it cannot be attached to the submission — said in words, never skipped silently
          let dolaczono = false;
          if (uprMoze('kadry.dane.edycja')) {
            // only the key "komplet" is merged in (zatrudnienie-zapis.js) — the rest of the record stays as it is now;
            // the newest set always replaces an older one, so no loaded value is checked
            try {
              await window.ZatrudnienieZapis.zapisz(window.sb, zgloszenieId, { komplet: { path: saved.pdf_path, filename, at: new Date().toISOString() } }, {});
              dolaczono = true;
            } catch (e) { console.warn('komplet', e); }
          }
          if (!dolaczono) {
            uwaga = window.PortalUpr && window.PortalUpr.ograniczony
              ? ' Uwaga: kompletu NIE dołączono do zgłoszenia pracownika — zmiana danych pracowników jest wyłączona dla Twojego konta, więc wysyłkę do klienta musi przygotować osoba z pełnym dostępem.'
              : ' Uwaga: nie udało się dołączyć kompletu do zgłoszenia pracownika — wygeneruj go ponownie ze strony Zgłoszenia pracowników.';
          }
        }
        showStatus('Komplet wygenerowany, pobrany i zapisany w historii.' + trNote + uwaga, 'success');
      } catch (err) {
        console.warn('History save failed:', err);
        showStatus('Komplet pobrany. (Nie udało się zapisać w historii — sprawdź połączenie.)', 'success');
      }
    }
  } catch (err) {
    console.error(err);
    showStatus('Błąd: ' + (err.message || err), 'error');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = orig;
  }
});
