/* Public client-facing worker intake form (shown step by step by formularz-kroki.js).
   Uploads documents -> AI extraction (edge function) -> prefilled fields ->
   client completes & validates -> stored as an employment request in Supabase (sending, and keeping the submission
   on this device while the server does not answer: formularz-kolejka.js). */
(function () {
  'use strict';

  var SUPABASE_URL = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co';
  // anon (publishable) key — public by design; lets the call pass the functions gateway.
  var SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRwZnh3a3hwenFxanRtZ3F3b3p3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzMyNTQxODksImV4cCI6MjA4ODgzMDE4OX0.sUFX90FKNuxM7u8ftOlDKdf1iD4gsfq2T3S0FDzRdC0';
  var EXTRACT_FN = SUPABASE_URL + '/functions/v1/extract-worker';
  var KLIENT_FN = SUPABASE_URL + '/functions/v1/klient-by-nip';

  var form = document.getElementById('form');
  var $ = function (id) { return document.getElementById(id); };

  // ---------------- Documents (categorised, required validation) ----------------
  var DOC_CATS = [
    { key: 'tozsamosc', label: 'Paszport', hint: 'paszport (strona ze zdjęciem) / dowód osobisty', required: true, ai: true },
    { key: 'pobyt', label: 'Dokumenty legalizujące pobyt', hint: 'karta pobytu / wiza / decyzja / potwierdzenie statusu UKR / zaświadczenie o złożeniu wniosku o pobyt — nie dotyczy obywateli Polski, UE, EOG i Szwajcarii', required: true, cudz: true, ai: true },
    { key: 'praca', label: 'Dokumenty legalizujące pracę', hint: 'zezwolenie na pracę / oświadczenie o powierzeniu pracy wpisane do ewidencji — albo dokument, z którego wynika, że zezwolenie nie jest potrzebne (np. karta pobytu stałego lub rezydenta UE, Karta Polaka, dyplom polskiej uczelni, zaświadczenie o studiach stacjonarnych); nie dotyczy obywateli Polski, UE, EOG i Szwajcarii', required: true, cudz: true, zamow: true, ai: true },
    { key: 'student', label: 'Dla studenta — zaświadczenie / legitymacja', hint: 'jeżeli posiada', required: false, typ: 'zlecenie' },
    { key: 'bhp', label: 'Szkolenie wstępne BHP', hint: 'karta szkolenia wstępnego BHP', required: false },
    { key: 'badania', label: 'Skierowanie i orzeczenie lekarskie', hint: 'skierowanie na badanie + orzeczenie lekarskie', required: false },
    { key: 'swiadectwa', label: 'Świadectwa pracy', hint: 'z poprzednich miejsc pracy', required: false, typ: 'praca' },
    { key: 'dyplomy', label: 'Dyplomy i dokumenty kwalifikacji', hint: 'jeżeli posiada', required: false, typ: 'praca' },
    { key: 'konto', label: 'Potwierdzenie nr konta', hint: 'opcjonalnie', required: false },
    { key: 'inne', label: 'Inne załączniki', hint: 'opcjonalnie', required: false },
  ];
  // What the office can prepare instead of the client attaching the document (price list of the office, PLN).
  // Names follow the act of 20 March 2025 (Dz.U. 2025 poz. 621), which has no lettered permit types:
  //  - powiadomienie: art. 5a ust. 1 — within 7 days of the start of work, for a person with temporary protection;
  //    art. 41 of the act of 23 January 2026 (Dz.U. 2026 poz. 203) applies it to Ukrainian citizens staying legally
  //    without that protection, for 3 years; no fee is provided for;
  //  - oświadczenie: citizens of Armenia, Belarus, Moldova, Ukraine (§ 2 rozp. Dz.U. 2025 poz. 1617), fee 400 zł
  //    (§ 2 pkt 5 rozp. Dz.U. 2025 poz. 1622);
  //  - zezwolenie na pracę: fee 200 zł up to 3 months, 400 zł above (§ 2 pkt 1–2 rozp. Dz.U. 2025 poz. 1622).
  // The keys are stored in submissions and tasks — they stay as they were.
  var ZAMOW = [
    { k: 'powiadomienie', nazwa: 'Powiadomienie urzędu pracy o powierzeniu pracy obywatelowi Ukrainy (składane w ciągu 7 dni od rozpoczęcia pracy)', cena: 100, urzad: 0 },
    { k: 'oswiadczenie', nazwa: 'Oświadczenie o powierzeniu pracy cudzoziemcowi (obywatele Armenii, Białorusi, Mołdawii, Ukrainy)', cena: 150, urzad: 400 },
    { k: 'zezwolenie_a', nazwa: 'Zezwolenie na pracę (wniosek do wojewody — pozostałe kraje)', cena: 250, urzad: 400, urzadUw: ' (przy pracy do 3 miesięcy — 200 zł)' },
  ];
  // the chosen order of a category, or null: { k, nazwa, cena }
  function zamowienie(catKey) {
    var el = catEls[catKey], box = el && el.querySelector('.doc-zamow input[data-z=zamow]');
    if (!box || !box.checked) return null;
    var r = el.querySelector('.doc-zamow input[type=radio]:checked');
    return r ? ZAMOW.filter(function (z) { return z.k === r.value; })[0] : null;
  }
  // "we will notify the labour office ourselves": the notification about a Ukrainian citizen cannot exist
  // before the work starts (art. 5a ust. 1), so there is nothing to attach at this point
  function samiPowiadomia(catKey) {
    var el = catEls[catKey], box = el && el.querySelector('.doc-zamow input[data-z=sami]');
    return !!(box && box.checked);
  }
  var docFiles = {}; // key -> [{file, url}]
  var catEls = {};
  DOC_CATS.forEach(function (c) { docFiles[c.key] = []; });

  var aiBtn = $('aiBtn');
  var catsWrap = $('docCats');

  DOC_CATS.forEach(function (c) {
    var el = document.createElement('div');
    el.className = 'doc-cat';
    el.dataset.key = c.key;
    el.innerHTML =
      '<div class="doc-cat-head">' +
        '<span class="doc-cat-label">' + c.label + (c.required ? ' <span class="req">*</span>' : '') +
          ' <span class="doc-check">✓ dodano</span></span>' +
        '<small>' + c.hint + '</small>' +
      '</div>' +
      '<input type="file" accept="image/*,application/pdf" multiple hidden />' +
      '<button type="button" class="doc-add">+ Dodaj plik</button>' +
      '<ul class="files"></ul>' +
      (c.zamow ? '<div class="doc-zamow"><label class="doc-zamow-main"><input type="checkbox" data-z="zamow" /> <span>Nie mam tego dokumentu — zamawiam przygotowanie w biurze</span></label>' +
        '<div class="doc-zamow-opts" hidden>' + ZAMOW.map(function (z) {
          return '<label><input type="radio" value="' + z.k + '" /> <span>' + z.nazwa +
            '<small>opłata urzędowa: ' + (z.urzad ? z.urzad + ' zł' + (z.urzadUw || '') : 'bezpłatnie') + '</small></span> <b>' + z.cena + ' zł</b></label>';
        }).join('') + '<p class="doc-zamow-note">Cena obejmuje przygotowanie dokumentu przez biuro. Opłatę urzędową firma płaci osobno, ze swojego rachunku.</p></div>' +
        '<label class="doc-zamow-main"><input type="checkbox" data-z="sami" /> <span>Obywatel Ukrainy — powiadomienie urzędu pracy złożymy sami, w ciągu 7 dni od rozpoczęcia pracy<small style="display:block;font-weight:400;color:#5b6779">Powiadomienie składa się dopiero po rozpoczęciu pracy (praca.gov.pl), dlatego nie trzeba go teraz dołączać.</small></span></label></div>' : '');
    var input = el.querySelector('input');
    if (c.zamow) {
      var zBox = el.querySelector('.doc-zamow-main input'), zOpts = el.querySelector('.doc-zamow-opts');
      // radios without a name stay out of the form data; keep them exclusive by hand
      zOpts.addEventListener('change', function (ev) {
        zOpts.querySelectorAll('input').forEach(function (r) { if (r !== ev.target) r.checked = false; });
        el.classList.remove('missing');
      });
      var sBox = el.querySelector('input[data-z=sami]');
      sBox.addEventListener('change', function () {
        if (sBox.checked && zBox.checked) { zBox.checked = false; zBox.dispatchEvent(new Event('change')); }
        el.classList.remove('missing');
      });
      zBox.addEventListener('change', function () {
        if (zBox.checked) sBox.checked = false;
        zOpts.hidden = !zBox.checked;
        if (!zBox.checked) zOpts.querySelectorAll('input').forEach(function (r) { r.checked = false; });
        el.classList.remove('missing');
      });
    }
    el.querySelector('.doc-add').addEventListener('click', function () { input.click(); });
    input.addEventListener('change', function () { addFiles(c.key, input.files); input.value = ''; });
    ['dragenter', 'dragover'].forEach(function (e) { el.addEventListener(e, function (ev) { ev.preventDefault(); el.classList.add('drag'); }); });
    ['dragleave', 'drop'].forEach(function (e) { el.addEventListener(e, function (ev) { ev.preventDefault(); el.classList.remove('drag'); }); });
    el.addEventListener('drop', function (ev) { addFiles(c.key, ev.dataTransfer.files); });
    catsWrap.appendChild(el);
    catEls[c.key] = el;
  });

  function addFiles(catKey, fl) {
    Array.prototype.forEach.call(fl, function (f) {
      if (f.size > 15 * 1024 * 1024) { alert('Plik „' + f.name + '" jest za duży (max 15 MB).'); return; }
      // the bucket takes images and PDF only — say so now, not after the whole form is filled in
      // (some phones give no type for HEIC photos: then the extension decides)
      var okTyp = f.type ? ((f.type.indexOf('image/') === 0 && f.type !== 'image/svg+xml') || f.type === 'application/pdf') : /\.(jpe?g|png|webp|gif|heic|heif|pdf)$/i.test(f.name);
      if (!okTyp) { alert('Plik „' + f.name + '” nie jest zdjęciem ani plikiem PDF. Dodaj zdjęcie (JPG, PNG, HEIC) albo PDF.'); return; }
      docFiles[catKey].push({ file: f, url: f.type.indexOf('image/') === 0 ? URL.createObjectURL(f) : null });
    });
    renderCat(catKey);
  }

  function renderCat(catKey) {
    var el = catEls[catKey];
    var ul = el.querySelector('.files');
    ul.innerHTML = '';
    docFiles[catKey].forEach(function (rec, i) {
      var li = document.createElement('li');
      var thumb = rec.url
        ? '<img class="thumb" src="' + rec.url + '" alt="" />'
        : '<span class="thumb" style="display:flex;align-items:center;justify-content:center">📄</span>';
      li.innerHTML = thumb + '<span class="nm"></span><button type="button" aria-label="Usuń">×</button>';
      li.querySelector('.nm').textContent = rec.file.name;
      li.querySelector('button').addEventListener('click', function () {
        if (rec.url) URL.revokeObjectURL(rec.url);
        docFiles[catKey].splice(i, 1); renderCat(catKey);
      });
      ul.appendChild(li);
    });
    var has = docFiles[catKey].length > 0;
    el.classList.toggle('filled', has);
    if (has) el.classList.remove('missing');
    form.dispatchEvent(new Event('pliki'));
    aiBtn.disabled = !DOC_CATS.some(function (c) { return c.ai && docFiles[c.key].length; });
  }

  // Files sent to AI extraction (identity-bearing categories, capped).
  function aiSourceFiles() {
    var out = [];
    DOC_CATS.forEach(function (c) { if (c.ai) docFiles[c.key].forEach(function (r) { out.push(r.file); }); });
    return out.slice(0, 6);
  }
  // All uploaded docs flattened, with their category.
  function allDocs() {
    var out = [];
    DOC_CATS.forEach(function (c) { if (catActive(c)) docFiles[c.key].forEach(function (r) { out.push({ cat: c.key, label: c.label, file: r.file }); }); });
    return out;
  }
  // a category tied to one contract type counts only while that type is chosen
  function catActive(c) { return !c.typ || c.typ === $('u_typ').value; }
  // Residence and work documents concern foreigners only: a Polish citizen is not one, and citizens of the
  // EU / EEA / Switzerland need neither (ustawa z 20 marca 2025 r., art. 1 ust. 4 pkt 6, art. 2 pkt 1,
  // art. 3 ust. 1 pkt 4, art. 4 ust. 5). The list lives in obywatelstwo.js.
  function bezPobytu() { return window.Obywatelstwo.bezPobytu($('p_obywatelstwo').value); }
  function catRequired(c) { return !!c.required && !(c.cudz && bezPobytu()); }
  function syncRequired() {
    DOC_CATS.forEach(function (c) {
      if (!c.cudz) return;
      var star = catEls[c.key].querySelector('.doc-cat-label .req');
      if (star) star.style.display = catRequired(c) ? '' : 'none';
      if (!catRequired(c)) catEls[c.key].classList.remove('missing');
    });
  }
  // Required categories with no file. Marks slots and returns the missing list.
  function missingRequiredDocs() {
    var miss = [];
    DOC_CATS.forEach(function (c) {
      // a category the office can prepare counts as covered once the order is chosen
      if (catRequired(c) && docFiles[c.key].length === 0 && !(c.zamow && (zamowienie(c.key) || samiPowiadomia(c.key)))) { catEls[c.key].classList.add('missing'); miss.push(c); }
    });
    return miss;
  }

  // ---------------- GUS company lookup by NIP ----------------
  var gusBtn = $('gusBtn');
  var gusStatus = $('gusStatus');
  // The firm's e-mail is typed once: later the office has it in its clients base (the form is only told
  // that it is there, never the address), and until the office confirms it this browser remembers it by NIP.
  var emailHint = '', emailInny = false; // the office has the address of THIS firm / the client wants another one
  // the office has suspended the service of this firm: no new submissions (the database refuses them too); the form
  // says so politely and sends no files — never why
  var WSTRZYMANE = 'Przyjmowanie zgłoszeń dla tej firmy jest obecnie wstrzymane. Prosimy o kontakt z biurem: kadry@td-group.pl, tel. 61 600 68 28.', wstrzymane = '';
  var MAILE = 'tdcg_formularz_mail_firmy';
  function maile() {
    try { var m = JSON.parse(localStorage.getItem(MAILE) || '{}'); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; } catch (e) { return {}; }
  }
  function mailZapamietaj(nip, mail) {
    if (!/^\d{10}$/.test(nip) || !mail) return;
    try {
      var m = maile(); delete m[nip]; m[nip] = mail;
      Object.keys(m).slice(0, -20).forEach(function (k) { delete m[k]; });
      localStorage.setItem(MAILE, JSON.stringify(m));
    } catch (e) { /* private mode: the form works without it */ }
  }
  function pokazEmail() {
    var znany = !!emailHint && !emailInny;
    $('z_email_znany').hidden = !znany;
    $('z_email_pole').hidden = znany;
    $('z_email').disabled = znany; // not sent: the office uses the address it has
    clearErr($('z_email'));
  }
  $('z_email_inny').addEventListener('click', function () { emailInny = true; pokazEmail(); $('z_email').focus(); });
  // another NIP is another firm: what we knew no longer applies
  $('z_nip').addEventListener('input', function () {
    if (!emailHint && !$('z_email').dataset.zap) return;
    if ($('z_email').dataset.zap && $('z_email').value === $('z_email').dataset.zap) $('z_email').value = '';
    delete $('z_email').dataset.zap;
    emailHint = ''; emailInny = false; pokazEmail();
  });
  function setGus(msg, type) { gusStatus.textContent = msg; gusStatus.className = 'ai-status ' + (type || ''); }
  gusBtn.addEventListener('click', async function () {
    var nip = ($('z_nip').value || '').replace(/[^0-9]/g, '');
    if (nip.length !== 10) { setGus('Wpisz poprawny NIP (10 cyfr).', 'error'); return; }
    gusBtn.disabled = true; setGus('⏳ Szukam firmy w bazie klientów…', 'loading');
    try {
      var res = await fetch(KLIENT_FN + '?nip=' + nip, {
        headers: { 'apikey': SUPABASE_ANON, 'Authorization': 'Bearer ' + SUPABASE_ANON },
      });
      var out = await res.json();
      if (!res.ok) throw new Error(out.error || ('HTTP ' + res.status));
      if (!out.found) {
        setGus('Firmy o NIP ' + nip + ' nie ma w naszej bazie klientów. Sprawdź numer albo skontaktuj się z biurem. Dane możesz też wpisać ręcznie.', 'error');
        form.dispatchEvent(new Event('firma-brak'));
        return;
      }
      wstrzymane = out.wstrzymane ? nip : '';
      if (out.wstrzymane) { setGus(WSTRZYMANE, 'error'); return; }
      if (out.nazwa) $('z_nazwa').value = out.nazwa;
      if (out.miasto) $('z_miasto').value = out.miasto;
      if (out.ulica) $('z_ulica').value = out.ulica;
      if (out.nip) $('z_nip').value = out.nip;
      $('z_regon').value = out.regon || '';
      $('z_kod').value = out.kod || '';
      // the office already has the firm's address: nothing to type; else what this browser remembers
      emailHint = out.email_hint || ''; emailInny = !!(emailHint && $('z_email').value.trim());
      var zap = maile()[nip];
      if (!emailHint && !$('z_email').value && typeof zap === 'string') { $('z_email').value = zap; $('z_email').dataset.zap = zap; }
      pokazEmail();
      clearErr($('z_nip'));
      setGus('', '');
      form.dispatchEvent(new Event('firma-ok'));
    } catch (err) {
      setGus('Nie udało się pobrać danych: ' + (err.message || err), 'error');
      form.dispatchEvent(new Event('firma-brak'));
    } finally {
      gusBtn.disabled = false;
    }
  });

  // Optional: prefill the employer from the invite link (?firma=&nip=&miasto=&ulica=).
  (function prefillEmployer() {
    try {
      var p = new URLSearchParams(location.search);
      var map = { firma: 'z_nazwa', nip: 'z_nip', miasto: 'z_miasto', ulica: 'z_ulica' };
      Object.keys(map).forEach(function (k) {
        var v = p.get(k);
        if (v) { var el = $(map[k]); if (el) el.value = v; }
      });
    } catch (e) { /* ignore */ }
  })();

  function fileToBase64(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result).split(',')[1]); };
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  // Phone photos are 3–8 MB each; the reader accepts ~6.5 MB in total. Photos are
  // therefore scaled down for reading only (the originals are what gets stored).
  var AI_MAX_SIDE = 2200, AI_MAX_BYTES = 6.5 * 1024 * 1024;
  function forAi(file) {
    if (!/^image\//.test(file.type) || file.type === 'image/gif') {
      return fileToBase64(file).then(function (data) { return { mime: file.type || 'application/pdf', data: data }; });
    }
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(file), img = new Image();
      var asIs = function () {
        URL.revokeObjectURL(url);
        // a format neither this browser nor the reader can open (e.g. HEIC on a PC): leave it out
        if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return resolve(null);
        fileToBase64(file).then(function (data) { resolve({ mime: file.type, data: data }); });
      };
      img.onload = function () {
        var k = Math.min(1, AI_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
        if (k === 1 && file.size < 1024 * 1024) return asIs();
        var c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve({ mime: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.85).split(',')[1] });
      };
      img.onerror = asIs; // e.g. HEIC the browser cannot decode — send unchanged
      img.src = url;
    });
  }

  // ---------------- AI extraction ----------------
  var aiStatus = $('aiStatus');
  function setAi(msg, type) { aiStatus.textContent = msg; aiStatus.className = 'ai-status ' + (type || ''); }

  async function odczytaj() {
    var src = aiSourceFiles();
    if (!src.length) return false;
    aiBtn.disabled = true;
    setAi('⏳ Odczytuję dane z dokumentów…', 'loading');
    try {
      var payload = {
        docType: $('p_doc_typ').value,
        files: (await Promise.all(src.map(forAi))).filter(Boolean),
      };
      if (!payload.files.length) {
        setAi('Tego formatu zdjęcia nie da się odczytać automatycznie. Dodaj plik JPG, PNG lub PDF — albo wpisz dane ręcznie.', 'error');
        return false;
      }
      var bytes = payload.files.reduce(function (n, f) { return n + f.data.length * 0.75; }, 0);
      if (bytes > AI_MAX_BYTES) {
        setAi('Pliki są za duże do automatycznego odczytu (łącznie ponad 6 MB). Dodaj mniejsze pliki PDF albo zdjęcia — lub wpisz dane ręcznie. Zgłoszenie można wysłać mimo to.', 'error');
        return false;
      }
      var res = await fetch(EXTRACT_FN, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': SUPABASE_ANON,
          'Authorization': 'Bearer ' + SUPABASE_ANON,
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        // the function answers in Polish what is wrong (unreadable file, limit of readings) — show that
        var eb = await res.json().catch(function () { return {}; }), er = new Error(eb.error || 'HTTP ' + res.status);
        er.zSerwera = !!eb.error;
        throw er;
      }
      var out = await res.json();
      var n = applyExtracted(out.fields || {});
      var warn = (out.warnings && out.warnings.length) ? ' Uwagi: ' + out.warnings.join('; ') : '';
      setAi('✅ Odczytano ' + n + ' pól. Sprawdź i uzupełnij brakujące dane.' + warn, 'success');
      return n > 0;
    } catch (err) {
      console.error(err);
      setAi(err && err.zSerwera ? err.message : 'Nie udało się odczytać dokumentów. Wprowadź dane ręcznie. (' + (err.message || err) + ')', 'error');
      return false;
    } finally {
      aiBtn.disabled = false;
    }
  }

  // map of extractable field -> input id
  var EXTRACT_FIELDS = ['p_imiona', 'p_nazwisko', 'p_pesel', 'p_dataur', 'p_miejsceur',
    'p_obywatelstwo', 'p_doc_typ', 'p_dowod',
    'a_ulica', 'a_nrdom', 'a_nrmiesz', 'a_kod', 'a_miejscowosc', 'a_gmina', 'a_powiat', 'a_wojewodztwo',
    'p_karta_do', 'p_paszport_do', 'p_zezwolenie_do', 'p_badania_do'];

  function applyExtracted(fields) {
    var count = 0;
    EXTRACT_FIELDS.forEach(function (k) {
      var v = fields[k];
      if (v == null || String(v).trim() === '') return;
      var el = $(k);
      if (!el) return;
      el.value = String(v).trim();
      el.dispatchEvent(new Event('input', { bubbles: true }));
      flagFilled(el);
      count++;
    });
    return count;
  }
  function flagFilled(el) {
    var label = form.querySelector('label[for="' + el.id + '"]');
    if (label && !label.querySelector('.filled-flag')) {
      var s = document.createElement('span');
      s.className = 'filled-flag';
      s.textContent = '✓ z dokumentu';
      label.appendChild(s);
    }
  }

  // ---------------- Conditional blocks ----------------
  $('m_same').addEventListener('change', function () {
    $('meldBlock').hidden = this.checked;
  });
  $('r_has').addEventListener('change', function () {
    $('rodzinaBlock').hidden = !this.checked;
  });
  // ---------------- Contract terms: fields per contract type + legal minimums ----------------
  // Statutory minimums in force on the contract start date (today if not given yet);
  // stawki.js keeps them current from the official register of acts.
  var MIN_WAGE = 4806, MIN_HOURLY = 31.4;
  function syncStawki() {
    var st = window.Stawki.at($('u_od').value);
    MIN_WAGE = st.wage; MIN_HOURLY = st.hourly;
    var txt = { od: st.from.slice(5) === '01-01' ? 'w ' + st.year + ' r.' : 'od ' + st.from.split('-').reverse().join('.') + ' r.',
      wage: window.Stawki.zl(st.wage), half: window.Stawki.zl(st.wage / 2) };
    form.querySelectorAll('[data-st]').forEach(function (el) { el.textContent = txt[el.getAttribute('data-st')]; });
  }
  var ETAT = { 'pełny etat': 1, '3/4 etatu': 0.75, '1/2 etatu': 0.5, '1/4 etatu': 0.25 };
  function num(id) { return parseFloat(($(id).value || '').replace(/\s/g, '').replace(',', '.')); }
  function monthsBetween(a, b) { // whole months from date a to date b (b inclusive)
    var d1 = new Date(a), d2 = new Date(b);
    d2.setDate(d2.getDate() + 1);
    var m = (d2.getFullYear() - d1.getFullYear()) * 12 + (d2.getMonth() - d1.getMonth());
    return d2.getDate() > d1.getDate() ? m + 1 : m;
  }
  // umowa o pracę: monthly salary + wymiar etatu; umowa zlecenie: rate + hours
  function applyTyp() {
    var typ = $('u_typ').value, bezt = $('u_bezterminowo').checked;
    form.classList.toggle('no-typ', !typ);
    $('typHint').style.display = typ ? 'none' : '';
    form.querySelectorAll('[data-zlecenie]').forEach(function (el) { if (typ) el.textContent = el.getAttribute('data-' + typ); });
    DOC_CATS.forEach(function (c) { catEls[c.key].style.display = catActive(c) ? '' : 'none'; });
    form.querySelectorAll('[data-typ]').forEach(function (box) {
      var on = box.getAttribute('data-typ') === typ && !(box.id === 'u_rodzaj_box' && bezt);
      box.hidden = !on;
      box.querySelectorAll('input, select').forEach(function (el) { el.disabled = !on; });
    });
    $('u_stawka_label').textContent = typ === 'praca' ? 'Wynagrodzenie miesięczne (zł brutto)' : 'Wynagrodzenie (zł brutto)';
    $('u_stawka').placeholder = typ === 'praca' ? 'np. 4806' : 'np. 31,40';
    // statutory minimum instead of an amount: the contract then refers to the act
    var min = $('u_minimalna').checked;
    $('u_stawka').disabled = min;
    if (min) {
      $('u_stawka').value = ''; clearErr($('u_stawka'));
      if (typ === 'zlecenie') $('u_jedn').value = 'godz';
    }
    if (typ === 'zlecenie') $('u_jedn').disabled = min;
    $('u_do').disabled = bezt;
    if (bezt) { $('u_do').value = ''; clearErr($('u_do')); }
    updatePay();
  }
  function monthlyPay() {
    if ($('u_minimalna').checked) {
      if ($('u_typ').value === 'praca') return MIN_WAGE * (ETAT[$('u_wymiar').value] || 1);
      var hm = num('u_godziny');
      return hm > 0 ? MIN_HOURLY * hm : NaN;
    }
    var st = num('u_stawka');
    if (!(st > 0)) return NaN;
    if ($('u_typ').value === 'praca' || $('u_jedn').value === 'mies') return st;
    var h = num('u_godziny');
    return h > 0 ? st * h : NaN;
  }
  // -> message when the pay is below the statutory minimum for this contract type
  function payProblem() {
    if ($('u_minimalna').checked) return '';
    var st = num('u_stawka');
    if (!(st > 0)) return '';
    if ($('u_typ').value === 'praca') {
      var min = Math.round(MIN_WAGE * (ETAT[$('u_wymiar').value] || 1) * 100) / 100;
      return st < min ? 'Wynagrodzenie nie może być niższe niż minimalne: ' + min + ' zł brutto (' + $('u_wymiar').value + ').' : '';
    }
    if ($('u_typ').value === 'zlecenie' && $('u_jedn').value === 'godz' && st < MIN_HOURLY) {
      return 'Stawka jest niższa niż minimalna stawka godzinowa (' + MIN_HOURLY.toFixed(2).replace('.', ',') + ' zł brutto).';
    }
    return '';
  }
  function updatePay() {
    syncStawki();
    var hint = $('u_stawka_hint');
    hint.textContent = payProblem();
    if (!hint.textContent) clearErr($('u_stawka')); // e.g. the wymiar changed, the amount is fine now
    hint.style.color = '#b91c1c';
    var out = $('u_800_calc'), karta = $('u_karta_calc'), mies = monthlyPay(), prog = MIN_WAGE / 2;
    // green when the threshold is met, red when it is not
    function verdict(el, ok, text) {
      el.textContent = text;
      el.style.cssText = text ? 'display:block;margin-top:6px;padding:6px 10px;border-radius:6px;font-weight:600;' +
        (ok ? 'background:#dcfce7;color:#166534;border:1px solid #86efac' : 'background:#fee2e2;color:#991b1b;border:1px solid #fca5a5') : '';
    }
    if (isNaN(mies)) { verdict(out, true, ''); verdict(karta, true, ''); return; }
    var kwota = 'ok. ' + Math.round(mies) + ' zł miesięcznie';
    verdict(out, mies >= prog, mies >= prog ? '✓ Przy podanych danych: ' + kwota + ' — próg jest spełniony.'
      : '✗ Przy podanych danych: ' + kwota + ' — poniżej progu ' + prog + ' zł.');
    verdict(karta, mies >= MIN_WAGE, mies >= MIN_WAGE ? '✓ Przy podanych danych: ' + kwota + ' — warunek jest spełniony.'
      : '✗ Przy podanych danych: ' + kwota + ' — za mało do karty pobytu (min. ' + MIN_WAGE + ' zł).');
  }
  ['u_godziny', 'u_stawka', 'u_jedn', 'u_wymiar'].forEach(function (id) {
    $(id).addEventListener('input', updatePay); $(id).addEventListener('change', updatePay);
  });
  $('u_typ').addEventListener('change', applyTyp);
  $('u_bezterminowo').addEventListener('change', applyTyp);
  $('u_minimalna').addEventListener('change', applyTyp);
  $('u_godziny_zmienne').addEventListener('change', function () { clearErr($('u_godziny')); });
  ['u_od', 'u_rodzaj'].forEach(function (id) { $(id).addEventListener('change', function () { clearErr($('u_do')); }); });
  $('u_od').addEventListener('change', updatePay);
  window.Stawki.ready.then(updatePay);
  applyTyp();

  // ---------------- ZUS registration deadline (zus-termin.js) ----------------
  // A start date whose registration deadline has passed or is close: the client is warned and must tick that the
  // deadline is the employer's. The tick holds for the warning it was given for (state + deadline date); when the date
  // or the state changes it is cleared. Sent as zus_termin / zus_ostrzezenie / zus_potwierdzono (collect()).
  var ZUS = window.ZusTermin, zusPotw = { czas: '', dla: '' };
  function zusOdswiez() {
    var st = ZUS.stan($('u_od').value, new Date()), t = ZUS.tekst(st), klucz = t ? st.stan + '|' + st.termin : '';
    if (zusPotw.dla !== klucz) zusPotw = { czas: '', dla: '' };
    $('zusUw').hidden = !t;
    $('zus_potw').checked = !!zusPotw.czas;
    if (t) { $('zusTytul').textContent = t.tytul; $('zusTekst').textContent = t.tekst; $('zusKontakt').textContent = t.kontakt; }
    if (!t || zusPotw.czas) clearErr($('zus_potw'));
    return t ? st : null; // null: no warning
  }
  $('zusPotwTxt').textContent = ZUS.POTWIERDZENIE;
  $('zus_potw').addEventListener('change', function () {
    var st = ZUS.stan($('u_od').value, new Date()); // read before zusOdswiez(), which sets the box from zusPotw
    zusPotw = this.checked && ZUS.tekst(st) ? { czas: new Date().toISOString(), dla: st.stan + '|' + st.termin } : { czas: '', dla: '' };
    zusOdswiez();
  });
  ['input', 'change'].forEach(function (e) { $('u_od').addEventListener(e, zusOdswiez); });
  setInterval(zusOdswiez, 60000); // a form left open: the state follows the clock
  zusOdswiez();

  $('p_gotowka').addEventListener('change', function () {
    var konto = $('p_konto');
    konto.disabled = this.checked;
    $('kontoBox').style.display = this.checked ? 'none' : '';
    if (this.checked) { konto.value = ''; clearErr(konto); }
  });

  // Phone: a Polish number (9 digits, optionally +48 / 0048 / 48) or any international one written with
  // + or 00 (8–15 digits, E.164). Spaces, dashes, dots and brackets are tolerated. -> normalised text or ''
  function telNorm(v) {
    var d = (v || '').replace(/[\s().-]/g, '');
    var pl = d.replace(/^(\+48|0048)/, '');
    if (/^48\d{9}$/.test(pl)) pl = pl.slice(2);
    if (/^[1-9]\d{8}$/.test(pl)) return '+48 ' + pl.slice(0, 3) + ' ' + pl.slice(3, 6) + ' ' + pl.slice(6);
    var m = d.replace(/^00/, '+');
    return /^\+[1-9]\d{7,14}$/.test(m) ? m : '';
  }
  $('p_telefon').addEventListener('blur', function () {
    var t = telNorm(this.value);
    if (t) { this.value = t; clearErr(this); }
  });

  // further family members (the first one uses the fixed r_* fields above)
  var MAX_RODZINA = 8;
  function addRodzina() {
    var wrap = $('rodzinaExtra');
    if (wrap.children.length >= MAX_RODZINA - 1) return;
    var el = document.createElement('div');
    el.className = 'rodzina-next';
    el.innerHTML =
      '<div class="rodzina-next-head"><span>Kolejny członek rodziny</span><button type="button">Usuń</button></div>' +
      '<div class="row"><div class="field"><label>Imię i nazwisko</label><input type="text" data-r="imienazwisko" /></div>' +
        '<div class="field"><label>PESEL</label><input type="text" inputmode="numeric" maxlength="11" data-r="pesel" /><span class="err"></span></div></div>' +
      '<div class="row"><div class="field"><label>Data urodzenia</label><input type="date" data-r="dataur" /></div>' +
        '<div class="field"><label>Pokrewieństwo</label><input type="text" data-r="pokrew" placeholder="np. dziecko / małżonek" /></div></div>' +
      '<div class="field"><label>Adres zamieszkania</label><input type="text" data-r="adres" />' +
        '<label class="check-row" style="margin-top:6px"><input type="checkbox" data-jak-prac /> Taki sam jak adres pracownika</label></div>';
    el.querySelector('button').addEventListener('click', function () { el.remove(); $('rodzinaAdd').style.display = ''; });
    wrap.appendChild(el);
    if (wrap.children.length >= MAX_RODZINA - 1) $('rodzinaAdd').style.display = 'none';
  }
  $('rodzinaAdd').addEventListener('click', addRodzina);
  // "the same address as the worker's": the field is filled from the worker's address and follows it while ticked
  function adresPracownika() {
    var v = function (id) { return ($(id).value || '').trim(); };
    var nr = v('a_nrdom') + (v('a_nrmiesz') ? '/' + v('a_nrmiesz') : '');
    var pierwsza = [v('a_ulica'), nr].filter(Boolean).join(' ');
    var druga = [v('a_kod'), v('a_miejscowosc')].filter(Boolean).join(' ');
    return [pierwsza, druga].filter(Boolean).join(', ');
  }
  function ustawJakPrac(box) {
    var pole = box.closest('.field').querySelector('input[type=text]');
    if (box.checked) pole.value = adresPracownika();
    pole.readOnly = box.checked;
  }
  form.addEventListener('change', function (e) {
    if (e.target && e.target.matches && e.target.matches('input[data-jak-prac]')) ustawJakPrac(e.target);
  });
  ['a_ulica', 'a_nrdom', 'a_nrmiesz', 'a_kod', 'a_miejscowosc'].forEach(function (id) {
    $(id).addEventListener('input', function () {
      form.querySelectorAll('input[data-jak-prac]:checked').forEach(ustawJakPrac);
    });
  });
  function extraRodzina() {
    return Array.prototype.map.call($('rodzinaExtra').children, function (el) {
      var m = {};
      el.querySelectorAll('[data-r]').forEach(function (i) { m[i.getAttribute('data-r')] = i.value.trim(); });
      return m;
    }).filter(function (m) { return m.imienazwisko || m.pesel || m.dataur; });
  }
  $('p_obywatelstwo').addEventListener('input', syncRequired);
  $('p_nopesel').addEventListener('change', function () {
    var pesel = $('p_pesel');
    pesel.disabled = this.checked;
    if (this.checked) { pesel.value = ''; clearErr(pesel); }
  });

  // ---------------- NFZ + urząd skarbowy from the residence postcode ----------------
  // Fills only empty fields or ones we filled ourselves, never what the user typed.
  function autoSet(el, val) {
    if (!val || (el.value && el.dataset.auto !== el.value)) return;
    el.value = val; el.dataset.auto = val;
    clearErr(el);
  }
  var urzedySeq = 0;
  async function fillUrzedy() {
    var kod = $('a_kod');
    var digits = kod.value.replace(/\D/g, '');
    if (digits.length !== 5 || !window.Urzedy) return;
    if (/^\d{5}$/.test(kod.value.trim())) kod.value = digits.slice(0, 2) + '-' + digits.slice(2);
    var seq = ++urzedySeq;
    var res = await window.Urzedy.lookup(digits, $('a_miejscowosc').value, $('a_ulica').value);
    if (seq !== urzedySeq || !res) return;
    autoSet($('a_wojewodztwo'), res.wojewodztwo);
    autoSet($('a_powiat'), res.powiat);
    autoSet($('a_gmina'), res.gmina);
    autoSet($('p_nfz'), res.nfz);
    var list = $('p_us_list'), hint = $('p_us_hint'), us = $('p_us');
    list.innerHTML = '';
    res.us.forEach(function (n) { var o = document.createElement('option'); o.value = n; list.appendChild(o); });
    var one = res.us.length === 1 || res.guess;
    if (one) autoSet(us, res.us[0]);
    else if (us.dataset.auto === us.value) { us.value = ''; us.dataset.auto = ''; }
    hint.style.display = res.us.length < 2 ? 'none' : 'block';
    hint.textContent = res.us.length < 2 ? '' : (res.guess
      ? 'Dobrano według kodu pocztowego — w tej części miasta działają dwa urzędy, sprawdź (drugi jest na liście).'
      : 'W tym mieście granice urzędów skarbowych biegną ulicami — wybierz właściwy z listy.');
  }
  $('a_kod').addEventListener('input', fillUrzedy);
  $('a_miejscowosc').addEventListener('change', fillUrzedy);
  $('a_ulica').addEventListener('change', fillUrzedy);

  // ---------------- Validation ----------------
  function peselValid(p) {
    if (!/^\d{11}$/.test(p)) return false;
    var w = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3], s = 0;
    for (var i = 0; i < 10; i++) s += parseInt(p[i], 10) * w[i];
    var c = (10 - (s % 10)) % 10;
    return c === parseInt(p[10], 10);
  }
  function peselToDate(p) {
    if (!/^\d{11}$/.test(p)) return null;
    var y = parseInt(p.slice(0, 2), 10), m = parseInt(p.slice(2, 4), 10), d = parseInt(p.slice(4, 6), 10);
    var cent;
    if (m >= 1 && m <= 12) cent = 1900;
    else if (m >= 21 && m <= 32) { cent = 2000; m -= 20; }
    else if (m >= 41 && m <= 52) { cent = 2100; m -= 40; }
    else if (m >= 61 && m <= 72) { cent = 2200; m -= 60; }
    else if (m >= 81 && m <= 92) { cent = 1800; m -= 80; }
    else return null;
    var mm = String(m).padStart(2, '0'), dd = String(d).padStart(2, '0');
    return (cent + y) + '-' + mm + '-' + dd;
  }
  function nipValid(n) {
    if (!/^\d{10}$/.test(n)) return false;
    var w = [6, 5, 7, 2, 3, 4, 5, 6, 7], s = 0;
    for (var i = 0; i < 9; i++) s += parseInt(n[i], 10) * w[i];
    var c = s % 11;
    return c !== 10 && c === parseInt(n[9], 10);
  }
  function kontoDigits(v) { return (v || '').replace(/[^0-9]/g, '').replace(/^48?/, function (m) { return m; }); }

  function setErr(el, msg) {
    el.classList.add('invalid');
    var e = form.querySelector('.err[data-for="' + el.id + '"]');
    if (e) { e.textContent = msg; e.classList.add('show'); }
  }
  function clearErr(el) {
    el.classList.remove('invalid');
    var e = form.querySelector('.err[data-for="' + el.id + '"]');
    if (e) { e.classList.remove('show'); }
  }

  // live clear on input
  form.addEventListener('input', function (ev) {
    if (ev.target.classList && ev.target.classList.contains('invalid')) clearErr(ev.target);
  });

  function validate() {
    var problems = [];
    // required fields (skip disabled / hidden)
    form.querySelectorAll('input[required], select[required]').forEach(function (el) {
      if (el.disabled || el.closest('[hidden]')) return;
      if (!(el.value || '').trim()) { setErr(el, 'Pole wymagane'); problems.push(el); }
    });

    var noPesel = $('p_nopesel').checked;
    var pesel = $('p_pesel');
    if (!noPesel && pesel.value) {
      if (!peselValid(pesel.value)) { setErr(pesel, 'Nieprawidłowy PESEL (suma kontrolna)'); problems.push(pesel); }
      else {
        var dFromP = peselToDate(pesel.value);
        var dob = $('p_dataur');
        if (dFromP && dob.value && dob.value !== dFromP) {
          setErr(dob, 'Data urodzenia nie zgadza się z PESEL (' + dFromP + ')'); problems.push(dob);
        } else if (dFromP && !dob.value) {
          dob.value = dFromP;
        }
      }
    }

    // contract terms
    var typ = $('u_typ').value, uOd = $('u_od'), uDo = $('u_do'), bezt = $('u_bezterminowo').checked;
    if (typ && !bezt && !uDo.value) { setErr(uDo, 'Podaj datę zakończenia albo zaznacz „bezterminowo”'); problems.push(uDo); }
    if (uOd.value && uDo.value) {
      if (uDo.value < uOd.value) { setErr(uDo, 'Data zakończenia jest wcześniejsza niż data rozpoczęcia'); problems.push(uDo); }
      else if (typ === 'praca') {
        var mies = monthsBetween(uOd.value, uDo.value);
        if ($('u_rodzaj').value === 'probny' && mies > 3) { setErr(uDo, 'Okres próbny nie może przekraczać 3 miesięcy'); problems.push(uDo); }
        if ($('u_rodzaj').value === 'okreslony' && mies > 33) { setErr(uDo, 'Umowa na czas określony nie może przekraczać 33 miesięcy'); problems.push(uDo); }
      }
    }
    // a late or close ZUS registration: the client's acknowledgment is needed to go on
    if (zusOdswiez() && !zusPotw.czas) { setErr($('zus_potw'), 'Zaznacz, że rozumiesz ostrzeżenie o terminie zgłoszenia do ZUS.'); problems.push($('zus_potw')); }
    var stawka = $('u_stawka');
    // the wage is required: an amount, or the statutory minimum ticked
    if (!stawka.value.trim() && !$('u_minimalna').checked) { setErr(stawka, typ === 'praca' ? 'Podaj wynagrodzenie miesięczne albo zaznacz minimalne wynagrodzenie' : 'Podaj stawkę albo zaznacz minimalną stawkę godzinową'); problems.push(stawka); }
    else if (stawka.value && !(num('u_stawka') > 0)) { setErr(stawka, 'Podaj kwotę, np. 4806 lub 31,40'); problems.push(stawka); }
    else if (typ === 'praca' && payProblem()) { setErr(stawka, payProblem()); problems.push(stawka); }
    var godz = $('u_godziny');
    if (typ === 'zlecenie') {
      if (godz.value && !/^\d{1,3}$/.test(godz.value.trim())) { setErr(godz, 'Podaj liczbę godzin (np. 160)'); problems.push(godz); }
      else if (!godz.value.trim() && !$('u_godziny_zmienne').checked) {
        setErr(godz, 'Podaj liczbę godzin albo zaznacz, że jest zmienna'); problems.push(godz);
      }
    }

    var kod = $('a_kod');
    if (kod.value && !/^\d{2}-\d{3}$/.test(kod.value)) { setErr(kod, 'Format 00-000'); problems.push(kod); }

    var konto = $('p_konto');
    if (konto.value) {
      var kd = (konto.value || '').replace(/\s/g, '').replace(/^PL/i, '');
      if (!/^\d{26}$/.test(kd)) { setErr(konto, 'Numer konta musi mieć 26 cyfr'); problems.push(konto); }
    }

    var nip = $('p_nip');
    if (nip.value && !nipValid(nip.value)) { setErr(nip, 'Nieprawidłowy NIP'); problems.push(nip); }

    var znip = $('z_nip');
    if (znip.value && !nipValid(znip.value)) { setErr(znip, 'Nieprawidłowy NIP'); problems.push(znip); }

    var tel = $('p_telefon');
    if (tel.value && !telNorm(tel.value)) { setErr(tel, 'Podaj numer: 9 cyfr (polski) albo zagraniczny z kierunkowym, np. +380 50 123 45 67'); problems.push(tel); }

    var zemail = $('z_email');
    if (zemail.value && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(zemail.value)) { setErr(zemail, 'Nieprawidłowy e-mail'); problems.push(zemail); }
    else if (!zemail.value.trim() && (!emailHint || emailInny)) { setErr(zemail, 'Podaj e-mail firmy — na ten adres wyślemy dokumenty do podpisu'); problems.push(zemail); }

    var email = $('p_email');
    if (email.value && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.value)) { setErr(email, 'Nieprawidłowy e-mail'); problems.push(email); }
    // the worker's e-mail is always needed by the HR office (owner's decision 2026-11-27); the phone is optional
    if (!email.value.trim()) { setErr(email, 'Podaj e-mail pracownika'); problems.push(email); }
    // the labour-office notification filed after the start of work concerns Ukrainian citizens
    if (samiPowiadomia('praca') && !bezPobytu() && !window.Obywatelstwo.ukraina($('p_obywatelstwo').value)) {
      setErr($('p_obywatelstwo'), 'Powiadomienie urzędu pracy dotyczy obywateli Ukrainy — dla innego obywatelstwa dołącz dokument legalizujący pracę albo zamów go w biurze');
      problems.push($('p_obywatelstwo'));
    }

    var rPesel = $('r_pesel');
    if ($('r_has').checked && rPesel.value && !peselValid(rPesel.value)) { setErr(rPesel, 'Nieprawidłowy PESEL'); problems.push(rPesel); }
    if ($('r_has').checked) $('rodzinaExtra').querySelectorAll('[data-r="pesel"]').forEach(function (i) {
      var bad = i.value && !peselValid(i.value), e = i.parentNode.querySelector('.err');
      i.classList.toggle('invalid', !!bad);
      e.textContent = bad ? 'Nieprawidłowy PESEL' : ''; e.classList.toggle('show', !!bad);
      if (bad) problems.push(i);
    });

    return problems;
  }

  // ---------------- Draft (this tab only) ----------------
  // What was typed survives a reload or an accidental "back" in the same tab: sessionStorage, which the
  // browser drops when the tab is closed. Text fields and ticks only — never the files. Cleared after a
  // successful submission and by "Wyczyść formularz".
  var SZKIC = 'tdcg_formularz_szkic', szkicT = null;
  function szkicZapisz() {
    try {
      var f = {}, ch = {};
      Array.prototype.forEach.call(form.elements, function (el) {
        if (!el.name || el.type === 'file') return;
        if (el.type === 'checkbox') ch[el.name] = el.checked; else f[el.name] = el.value;
      });
      var zam = zamowienie('praca');
      sessionStorage.setItem(SZKIC, JSON.stringify({
        f: f, ch: ch, zus: zusPotw, krok: window.FormKroki ? window.FormKroki.krok() : 1, emailHint: emailHint, emailInny: emailInny, zam: zam ? zam.k : (catEls.praca.querySelector('input[data-z=zamow]').checked ? '' : null), sami: samiPowiadomia('praca'),
        jak: !!form.querySelector('#rodzinaBlock > .field input[data-jak-prac]:checked'),
        rodz: Array.prototype.map.call($('rodzinaExtra').children, function (el) {
          var m = { _jak: !!el.querySelector('input[data-jak-prac]:checked') };
          el.querySelectorAll('[data-r]').forEach(function (i) { m[i.getAttribute('data-r')] = i.value; });
          return m;
        }),
      }));
    } catch (e) { /* private mode / full storage: the form works without the draft */ }
  }
  function szkicPrzywroc() {
    var d;
    try { d = JSON.parse(sessionStorage.getItem(SZKIC) || 'null'); } catch (e) { d = null; }
    if (!d || !d.f) return;
    Object.keys(d.f).forEach(function (k) { var el = form.elements[k]; if (el && el.type !== 'file' && typeof d.f[k] === 'string') el.value = d.f[k]; });
    Object.keys(d.ch || {}).forEach(function (k) { var el = form.elements[k]; if (el && el.type === 'checkbox') el.checked = d.ch[k] === true; });
    $('meldBlock').hidden = $('m_same').checked;
    $('rodzinaBlock').hidden = !$('r_has').checked;
    $('p_pesel').disabled = $('p_nopesel').checked;
    $('p_konto').disabled = $('p_gotowka').checked; $('kontoBox').style.display = $('p_gotowka').checked ? 'none' : '';
    emailHint = typeof d.emailHint === 'string' ? d.emailHint : '';
    emailInny = d.emailInny === true;
    if ($('z_email').value && $('z_email').value === maile()[$('z_nip').value.replace(/\D/g, '')]) $('z_email').dataset.zap = $('z_email').value;
    pokazEmail();
    (Array.isArray(d.rodz) ? d.rodz : []).slice(0, MAX_RODZINA - 1).forEach(function (m) {
      addRodzina();
      var el = $('rodzinaExtra').lastElementChild;
      el.querySelectorAll('[data-r]').forEach(function (i) { var v = m[i.getAttribute('data-r')]; if (typeof v === 'string') i.value = v; });
      if (m._jak) { var b = el.querySelector('input[data-jak-prac]'); b.checked = true; ustawJakPrac(b); }
    });
    if (d.jak) { var jb = form.querySelector('#rodzinaBlock > .field input[data-jak-prac]'); if (jb) { jb.checked = true; ustawJakPrac(jb); } }
    var pr = catEls.praca;
    if (d.zam != null) {
      var zb = pr.querySelector('input[data-z=zamow]'); zb.checked = true; zb.dispatchEvent(new Event('change'));
      var rd = d.zam && pr.querySelector('.doc-zamow-opts input[value="' + String(d.zam).replace(/[^a-z_]/g, '') + '"]'); if (rd) rd.checked = true;
    } else if (d.sami) pr.querySelector('input[data-z=sami]').checked = true;
    applyTyp(); syncRequired();
    if (d.zus && typeof d.zus.czas === 'string' && /^(\d{4}-\d{2}-\d{2}T|$)/.test(d.zus.czas) && typeof d.zus.dla === 'string') zusPotw = { czas: d.zus.czas, dla: d.zus.dla };
    zusOdswiez(); // a tick given for another date or state is dropped here
    przywrocony = Number(d.krok) || 1;
    if (przywrocony > 2) setAi('Przywrócono dane wpisane wcześniej w tej karcie. Pliki dokumentów trzeba dodać ponownie.', 'success');
  }
  form.addEventListener('input', function () { clearTimeout(szkicT); szkicT = setTimeout(szkicZapisz, 400); });
  form.addEventListener('change', function () { clearTimeout(szkicT); szkicT = setTimeout(szkicZapisz, 400); });
  window.addEventListener('pagehide', szkicZapisz);
  $('wyczysc').addEventListener('click', function (e) {
    e.preventDefault();
    if (!confirm('Wyczyścić cały formularz? Wpisane dane i dodane pliki zostaną usunięte.')) return;
    window.removeEventListener('pagehide', szkicZapisz); clearTimeout(szkicT);
    try { sessionStorage.removeItem(SZKIC); } catch (e2) { /* ignore */ }
    location.reload();
  });
  var przywrocony = 0;
  szkicPrzywroc();

  // ---------------- What the steps use ----------------
  window.FormApi = {
    validate: validate, clearErr: clearErr, setErr: setErr, missingRequiredDocs: missingRequiredDocs, odczytaj: odczytaj, nipValid: nipValid, catEls: catEls, docFiles: docFiles,
    DOC_CATS: DOC_CATS, catRequired: catRequired, catActive: catActive, renderCat: renderCat, bezPobytu: bezPobytu, zamowienie: zamowienie, samiPowiadomia: samiPowiadomia,
    zus: function () { var st = zusOdswiez(); return { stan: st, tekst: ZUS.tekst(st), potwierdzono: zusPotw.czas }; },
    maPlikiDoOdczytu: function () { return aiSourceFiles().length > 0; }, emailZnany: function () { return !!emailHint && !emailInny; }, przywrocony: function () { return przywrocony; },
  };

  // ---------------- Submit ----------------
  var submitBtn = $('submitBtn');
  var wysylanie = false;
  var statusEl = $('status');
  function showStatus(msg, type) { statusEl.textContent = msg; statusEl.className = 'status ' + type; }

  function collect() {
    // the worker's address may have been filled in by the document reader after the box was ticked
    form.querySelectorAll('input[data-jak-prac]:checked').forEach(ustawJakPrac);
    var fd = new FormData(form), data = {};
    fd.forEach(function (v, k) { data[k] = typeof v === 'string' ? v.trim() : v; });
    ['p_nopesel', 'm_same', 'r_has', 'p_gotowka', 'u_godziny_zmienne', 'u_bezterminowo', 'u_minimalna'].forEach(function (k) { data[k] = $(k).checked; });
    data.r_dodatkowi = data.r_has ? extraRodzina() : [];
    data.zamow_praca = zamowienie('praca');
    data.praca_sami = samiPowiadomia('praca');
    var tn = telNorm(data.p_telefon); // same format whether or not the field was left with a blur
    if (tn) data.p_telefon = tn;
    // fields hidden for the chosen contract type are disabled and absent above
    if (data.u_minimalna && data.u_typ === 'zlecenie') data.u_jedn = 'godz';
    if (data.u_typ === 'praca') { data.u_jedn = 'mies'; if (data.u_bezterminowo) data.u_rodzaj = 'nieokreslony'; }
    // the ZUS deadline warning the client acknowledged (validate() has required the tick); no keys without a warning
    var zs = zusOdswiez();
    // when the client ticked the two confirmations at the send button
    var teraz = new Date().toISOString();
    if ($('potw_skany').checked) data.potw_skany = teraz;
    if ($('potw_rodo').checked) data.potw_rodo = teraz;
    if (zs && zusPotw.czas) { data.zus_termin = zs.termin; data.zus_ostrzezenie = zs.stan; data.zus_potwierdzono = zusPotw.czas; }
    return data;
  }

  // the firm's address in the 'what next' note at the send button
  function potwMail() {
    var m = ($('z_email').value || '').trim();
    $('potwMail').textContent = m || (window.FormApi && window.FormApi.emailZnany && window.FormApi.emailZnany() ? 'adres zapisany w biurze' : 'podany w kroku „Firma”');
  }
  form.addEventListener('change', potwMail);
  ['potw_skany', 'potw_rodo'].forEach(function (id) { $(id).addEventListener('change', function () { if ($(id).checked) clearErr($(id)); }); });

  // ---------------- Kept on this device while the server does not answer ----------------
  var K = window.FormKolejka, kluczWysylki = null, naEkranie = null; // naEkranie: the key the "zapisane" screen shows
  // anything changed after an unanswered try is another submission
  ['input', 'change', 'pliki'].forEach(function (ev) { form.addEventListener(ev, function (e) { if (e.isTrusted !== false || ev === 'pliki') kluczWysylki = null; }); });
  function bezSzkicu() {
    window.removeEventListener('pagehide', szkicZapisz); clearTimeout(szkicT);
    try { sessionStorage.removeItem(SZKIC); } catch (e) { /* ignore */ }
  }
  function pokazKoniec(el) {
    form.style.display = 'none';
    $('zapisane').classList.remove('show'); $('done').classList.remove('show');
    el.classList.add('show');
    form.dispatchEvent(new Event('koniec'));
    window.scrollTo({ top: 0 });
  }
  function godz(ms) { var d = new Date(ms); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function pokazZapisane(rec) {
    naEkranie = rec.klucz;
    $('zapisaneProba').textContent = 'Zapisano o ' + godz(rec.utworzono) + '. Kolejna próba wysłania za około minutę.';
    pokazKoniec($('zapisane'));
  }
  function kto(rec) { var n = rec && rec.data ? ((rec.data.p_imiona || '') + ' ' + (rec.data.p_nazwisko || '')).trim() : ''; return n ? ' (' + n + ')' : ''; }
  function info(t, typ) { var el = $('kolejkaInfo'); el.textContent = t; el.className = 'status ' + typ; }
  var kolejka = K.Kolejka({
    onWyslane: function (rec) {
      mailZapamietaj(String(rec.data.z_nip || '').replace(/\D/g, ''), rec.data.z_email);
      if (rec.klucz === naEkranie) { naEkranie = null; pokazKoniec($('done')); return; }
      info('Zgłoszenie zapisane wcześniej na tym urządzeniu' + kto(rec) + ' zostało wysłane do biura. Dziękujemy.', 'success');
    },
    onProba: function (rec) {
      if (rec.klucz === naEkranie) $('zapisaneProba').textContent = 'Serwer biura nadal nie odpowiada (ostatnia próba o ' + godz(rec.ostatnia) + '). Spróbujemy ponownie automatycznie.';
      else info('Na tym urządzeniu czeka zapisane zgłoszenie' + kto(rec) + '. Wyślemy je automatycznie, gdy serwer biura znów będzie dostępny — nie trzeba go wypełniać ponownie.', 'info');
    },
    onOdrzucone: function (rec, err) {
      var powod = err && err.hint === 'td_obsluga_wstrzymana' ? WSTRZYMANE : (err && err.message) || 'błąd danych';
      if (rec.klucz === naEkranie) {
        // still on this page: the form with what was typed and the files is here — back to it, as after any refusal
        naEkranie = null;
        $('zapisane').classList.remove('show'); form.style.display = ''; $('postep').hidden = false;
        submitBtn.disabled = false; submitBtn.textContent = 'Wyślij zgłoszenie'; wysylanie = false;
        showStatus(err && err.hint === 'td_obsluga_wstrzymana' ? WSTRZYMANE : 'Nie udało się wysłać zgłoszenia: ' + powod, 'error');
        return;
      }
      info('Biuro nie przyjęło zgłoszenia zapisanego na tym urządzeniu' + kto(rec) + ': ' + powod + ' Zgłoszenie zostało usunięte z urządzenia.', 'error');
    },
    onWygasle: function (rec) {
      info('Zgłoszenie zapisane na tym urządzeniu' + kto(rec) + ' nie zostało wysłane w ciągu 7 dni i zostało z niego usunięte. Wypełnij formularz ponownie albo napisz do nas: kadry@td-group.pl.', 'error');
    },
  });
  $('sprobujTeraz').addEventListener('click', function () {
    var p = $('zapisaneProba');
    p.textContent = 'Wysyłanie…';
    kolejka.ponow(true).then(function () { if (naEkranie && p.textContent === 'Wysyłanie…') p.textContent = 'Serwer biura nadal nie odpowiada. Spróbujemy ponownie automatycznie.'; });
  });
  // on opening the page: what is waiting goes out now; then on "online", on coming back to the page, every 60 s
  kolejka.start(window).then(function () {
    return kolejka.lista();
  }).then(function (l) {
    if (l && l.length && !naEkranie) info(l.length === 1 ? 'Na tym urządzeniu czeka zapisane zgłoszenie' + kto(l[0]) + '. Wyślemy je automatycznie, gdy serwer biura znów będzie dostępny — nie trzeba go wypełniać ponownie.'
      : 'Na tym urządzeniu czekają zapisane zgłoszenia (' + l.length + '). Wyślemy je automatycznie, gdy serwer biura znów będzie dostępny.', 'info');
  }).catch(function () { /* no IndexedDB: nothing can be waiting */ });

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!window.FormKroki.ostatni()) { window.FormKroki.dalej(); return; } // Enter in a field = "Dalej"
    statusEl.className = 'status';

    var missing = missingRequiredDocs();
    if (missing.length) {
      showStatus('Dodaj wymagane dokumenty: ' + missing.map(function (c) { return c.label; }).join(', ') + '.' +
        (missing.some(function (c) { return c.cudz; }) ? ' Dokumenty pobytowe i dotyczące pracy nie są wymagane od obywateli Polski, UE, EOG i Szwajcarii — wpisz obywatelstwo pracownika w polu „Obywatelstwo”.' : ''), 'error');
      window.FormKroki.pokazPole(catEls[missing[0].key]);
      return;
    }

    var problems = validate();
    // the two confirmations at the send button (owner, 2026-12-03): the signed scans come back by reply, the privacy notice
    [['potw_skany', 'Zaznacz, że odeślesz podpisane skany w odpowiedzi na e-mail z biura.'], ['potw_rodo', 'Zaznacz oświadczenie o przekazaniu danych pracownika.']].forEach(function (x) {
      if (!$(x[0]).checked) { setErr($(x[0]), x[1]); problems.push($(x[0])); } else clearErr($(x[0]));
    });
    if (problems.length) {
      showStatus('Popraw zaznaczone pola (' + problems.length + ').', 'error');
      window.FormKroki.pokazPole(problems[0]);
      return;
    }

    if (wstrzymane && wstrzymane === String($('z_nip').value || '').replace(/[^0-9]/g, '')) { showStatus(WSTRZYMANE, 'error'); return; }
    if (wysylanie) return; // a second submit while the first is still under way
    wysylanie = true;
    submitBtn.disabled = true;
    var orig = submitBtn.textContent;
    submitBtn.textContent = 'Wysyłanie…';
    try {
      var data = collect();
      // the employer's NIP is the key the client profile and the registry group by — digits only
      if (data.z_nip) data.z_nip = String(data.z_nip).replace(/[^0-9]/g, '');
      // one key per submission: the row id and the files' folder, kept for every retry (formularz-kolejka.js)
      if (!kluczWysylki) kluczWysylki = K.nowyKlucz();
      var rec = K.rekord(kluczWysylki, data, allDocs(), new Date());
      var w = navigator.onLine === false ? { stan: 'ponow', przyczyna: 'offline' } : await K.wyslij(rec, {});
      if (w.stan === 'blad') { kluczWysylki = null; throw w.blad; } // refused: a corrected submission is a new one
      if (w.stan === 'ponow') {
        // the server does not answer: the submission waits in this browser and goes out by itself
        rec.data.zapisano_na_urzadzeniu = new Date(rec.utworzono).toISOString();
        try { await kolejka.zapisz(rec); } catch (e4) {
          console.error(e4); // private mode / no space: the same key is used when the person tries again
          throw new Error('serwer biura teraz nie odpowiada, a ta przeglądarka nie pozwoliła zapisać zgłoszenia na urządzeniu. Nie zamykaj strony i spróbuj ponownie za kilka minut.');
        }
        kluczWysylki = null;
        bezSzkicu();
        pokazZapisane(rec);
        return;
      }
      kluczWysylki = null;
      bezSzkicu();
      mailZapamietaj(String(data.z_nip || '').replace(/\D/g, ''), data.z_email);
      pokazKoniec($('done'));
    } catch (err) {
      console.error(err);
      showStatus(err && err.hint === 'td_obsluga_wstrzymana' ? WSTRZYMANE : 'Nie udało się wysłać zgłoszenia: ' + (err.message || err), 'error');
      submitBtn.disabled = false;
      submitBtn.textContent = orig;
      wysylanie = false;
    }
  });
})();
