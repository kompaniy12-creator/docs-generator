/* Portal task list for employment intake (AI-кадровик, phase 1).
   Lists client submissions, shows extracted/filled worker data, lets the HR
   reviewer download documents and move the request through statuses. */
(function () {
  'use strict';
  var TABLE = 'zatrudnienie_zgloszenia';
  var BUCKET = 'zatrudnienie-dokumenty';

  var listEl = document.getElementById('list');
  var emptyEl = document.getElementById('empty');
  var toastEl = document.getElementById('toast');
  var filter = 'all', q = '', otwarte = {}; // otwarte: cards kept open when the list is drawn again
  var rows = [];
  // opened from Kontrola / Rejestr for one submission (zatrudnienie.html#z=<id>): that card opens by itself
  var otworz = (/[#&]z=([0-9a-f-]{36})/i.exec(location.hash) || [])[1] || '';

  function toast(msg) {
    toastEl.textContent = msg; toastEl.classList.add('show');
    setTimeout(function () { toastEl.classList.remove('show'); }, 2600);
  }
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  // DD.MM.RRRR GG:MM (no seconds); a payload date "RRRR-MM-DD" is shown as DD.MM.RRRR
  function fmtDate(iso) {
    var d = new Date(iso); if (!iso || isNaN(d)) return iso || '';
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return p(d.getDate()) + '.' + p(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function plData(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split('-').reverse().join('.') : v; }

  var STATUS_LABEL = { nowe: 'Nowe', sprawdzone: 'Sprawdzone', wyslane: 'Wysłane do podpisu' };

  document.getElementById('filters').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    filter = b.getAttribute('data-f');
    document.querySelectorAll('#filters button').forEach(function (x) { x.classList.toggle('active', x === b); x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
    render();
  });
  var qEl = document.getElementById('q');
  if (qEl) qEl.addEventListener('input', function () { q = qEl.value.toLowerCase().trim(); render(); });

  async function load() {
    if (!window.sb) { listEl.innerHTML = '<div class="empty">Brak połączenia z serwerem.</div>'; return; }
    var res = await window.sb.from(TABLE).select('*').not('status', 'in', '(zatrudniony,archiwum)').order('created_at', { ascending: false }).limit(300);
    if (res.error) { listEl.innerHTML = '<div class="empty">Nie udało się wczytać zgłoszeń: ' + esc(res.error.message) + '. Odśwież stronę za chwilę.</div>'; return; }
    rows = res.data || [];
    render();
  }
  // the number of submissions next to each filter
  function liczniki() {
    var n = { all: rows.length };
    rows.forEach(function (r) { var s = r.status || 'nowe'; n[s] = (n[s] || 0) + 1; });
    document.querySelectorAll('#filters button').forEach(function (b) {
      var f = b.getAttribute('data-f'), el = b.querySelector('.n');
      if (!el) { el = document.createElement('span'); el.className = 'n'; b.appendChild(el); }
      el.textContent = n[f] || 0;
    });
  }
  function szukane(r) {
    if (!q) return true;
    var p = r.payload || {};
    return [r.worker_name, p.z_nazwa, p.z_nip, p.p_pesel, p.p_nazwisko].some(function (v) { return v && String(v).toLowerCase().indexOf(q) !== -1; });
  }

  // human-friendly labels for payload keys
  var LABELS = {
    u_typ: 'Rodzaj umowy', u_stanowisko: 'Stanowisko', u_miejsce: 'Miejsce pracy', u_od: 'Od dnia', u_do: 'Do dnia', u_stawka: 'Wynagrodzenie (zł)', u_godziny: 'Godzin / mies.', u_wymiar: 'Wymiar',
    z_nazwa: 'Firma', z_email: 'E-mail firmy', z_nip: 'NIP', z_miasto: 'Miejscowość', z_ulica: 'Ulica i nr',
    p_imiona: 'Imię', p_nazwisko: 'Nazwisko', p_pesel: 'PESEL', p_dataur: 'Data ur.',
    p_miejsceur: 'Miejsce ur.', p_obywatelstwo: 'Obywatelstwo', p_doc_typ: 'Dokument',
    p_dowod: 'Seria i nr', p_telefon: 'Telefon', p_email: 'E-mail', p_nfz: 'NFZ',
    p_us: 'Urząd skarbowy', p_nip: 'NIP', p_konto: 'Konto',
    p_karta_do: 'Karta pobytu do', p_paszport_do: 'Paszport do', p_zezwolenie_do: 'Zezwolenie / wiza do', p_badania_do: 'Badania lekarskie do',
    m_ulica: 'Ulica', m_nrdom: 'Nr domu', m_nrmiesz: 'Nr mieszk.', m_kod: 'Kod', m_miejscowosc: 'Miejscowość', m_gmina: 'Gmina', m_powiat: 'Powiat', m_wojewodztwo: 'Województwo',
    a_ulica: 'Ulica', a_nrdom: 'Nr domu', a_nrmiesz: 'Nr mieszk.', a_kod: 'Kod', a_miejscowosc: 'Miejscowość',
    a_gmina: 'Gmina', a_powiat: 'Powiat', a_wojewodztwo: 'Województwo',
  };
  var TYP_LABEL = { zlecenie: 'umowa zlecenie', praca: 'umowa o pracę' };
  var ZAMOW = {
    powiadomienie: { nazwa: 'Powiadomienie urzędu pracy o powierzeniu pracy obywatelowi Ukrainy', cena: 100, urzad: 0 },
    oswiadczenie: { nazwa: 'Oświadczenie o powierzeniu pracy cudzoziemcowi (Armenia, Białoruś, Mołdawia, Ukraina)', cena: 150, urzad: 400 },
    zezwolenie_a: { nazwa: 'Zezwolenie na pracę (wniosek do wojewody)', cena: 250, urzad: 400, uw: ', a przy pracy do 3 miesięcy 200 zł' },
  };
  var GROUPS = [
    { title: 'Pracodawca', keys: ['u_typ', 'u_stanowisko', 'u_miejsce', 'u_od', 'u_do', 'u_stawka', 'u_wymiar', 'u_godziny', 'z_nazwa', 'z_email', 'z_nip', 'z_miasto', 'z_ulica'] },
    { title: 'Dane osobowe', keys: ['p_imiona', 'p_nazwisko', 'p_pesel', 'p_dataur', 'p_miejsceur', 'p_obywatelstwo', 'p_doc_typ', 'p_dowod'] },
    { title: 'Adres', keys: ['a_ulica', 'a_nrdom', 'a_nrmiesz', 'a_kod', 'a_miejscowosc', 'a_gmina', 'a_powiat', 'a_wojewodztwo'] },
    { title: 'Adres zameldowania (inny niż zamieszkania)', keys: ['m_ulica', 'm_nrdom', 'm_nrmiesz', 'm_kod', 'm_miejscowosc', 'm_gmina', 'm_powiat', 'm_wojewodztwo'] },
    { title: 'Terminy ważności dokumentów', keys: ['p_karta_do', 'p_paszport_do', 'p_zezwolenie_do', 'p_badania_do'] },
    { title: 'Do zatrudnienia', keys: ['p_telefon', 'p_email', 'p_nfz', 'p_us', 'p_nip', 'p_konto'] },
  ];

  function detailHTML(r) {
    var p = r.payload || {};
    var html = '';
    GROUPS.forEach(function (g) {
      // a group with nothing filled in is left out
      if (!g.keys.some(function (k) { return p[k] != null && p[k] !== ''; })) return;
      html += '<div class="sec">' + g.title + '</div><div class="grid">';
      g.keys.forEach(function (k) {
        if (p[k] == null || p[k] === '') return;
        html += '<div><b>' + esc(LABELS[k] || k) + ':</b> ' + esc(k === 'u_typ' ? (TYP_LABEL[p[k]] || p[k]) : plData(p[k])) + '</div>';
      });
      html += '</div>';
    });
    if (p.r_has === true) {
      var rodz = [{ imienazwisko: p.r_imienazwisko, pesel: p.r_pesel, dataur: p.r_dataur, pokrew: p.r_pokrew, adres: p.r_adres }].concat(Array.isArray(p.r_dodatkowi) ? p.r_dodatkowi : []);
      html += '<div class="sec">Członkowie rodziny do ubezpieczenia zdrowotnego (' + rodz.length + ')</div>';
      rodz.forEach(function (m) {
        m = m || {};
        html += '<div class="grid"><div>' + [m.imienazwisko, m.pokrew, m.pesel ? 'PESEL ' + m.pesel : '', m.dataur ? 'ur. ' + plData(m.dataur) : '', m.adres].filter(Boolean).map(esc).join(' · ') + '</div></div>';
      });
    }
    if (p.p_nopesel === true) html += '<div class="grid"><div><b>PESEL:</b> brak (zaznaczono w formularzu)</div></div>';
    if (p.u_bezterminowo === true) html += '<div class="grid"><div><b>Okres:</b> bezterminowo (czas nieokreślony)</div></div>';
    if (p.u_minimalna === true) html += '<div class="grid"><div><b>Wynagrodzenie:</b> minimalne ustawowe (' + (p.u_typ === 'praca' ? 'miesięczne' : 'stawka godzinowa') + ')</div></div>';
    if (p.u_stawka) html += '<div class="grid"><div><b>Stawka:</b> ' + (p.u_jedn === 'mies' ? 'miesięczna' : 'godzinowa') + '</div></div>';
    if (p.u_godziny_zmienne === true) html += '<div class="grid"><div><b>Godziny:</b> zmienne — klient przesyła co miesiąc</div></div>';
    // name and amounts of an ordered document come from the office's price list by its key, never from
    // what the public form sent (the same list as supabase/functions/powiadom/logic.ts)
    var zam = p.zamow_praca && Object.prototype.hasOwnProperty.call(ZAMOW, p.zamow_praca.k) ? ZAMOW[p.zamow_praca.k] : null;
    if (zam) html += '<div class="grid"><div><b>Zamówienie w biurze:</b> ' + esc(zam.nazwa) + ' — ' + zam.cena + ' zł · opłata urzędowa: ' + (zam.urzad ? zam.urzad + ' zł' + (zam.uw || '') + ' (firma płaci osobno)' : 'bezpłatnie') + '</div></div>';
    else if (p.zamow_praca) html += '<div class="grid"><div><b>Zamówienie w biurze:</b> nierozpoznana pozycja — skontaktuj się z klientem</div></div>';
    if (p.praca_sami === true) html += '<div class="grid"><div><b>Dokument legalizujący pracę:</b> obywatel Ukrainy — klient sam złoży powiadomienie urzędu pracy w ciągu 7 dni od rozpoczęcia pracy</div></div>';
    if (p.p_gotowka === true) html += '<div class="grid"><div><b>Wynagrodzenie:</b> gotówką (wniosek w komplecie)</div></div>';
    var docs = Array.isArray(p.documents) && p.documents.length ? p.documents : (r.doc_paths || []);
    html += '<div class="sec">Dokumenty (' + docs.length + ')</div><div class="docs" data-docs></div>';
    html += '<div class="actions">';
    html += '<button class="btn-gen" data-act="generuj" data-upr="kadry.komplet">🧾 Generuj komplet (' + esc(TYP_LABEL[p.u_typ] || 'umowa zlecenie') + ')</button>';
    if (r.status === 'nowe') html += '<button class="btn-rev" data-act="sprawdzone" data-upr="kadry.dane.edycja">✔ Oznacz jako sprawdzone</button>';
    html += '<button class="btn-send" data-act="wyslij" data-upr="kadry.zgloszenia.wyslij">📤 ' + (r.status === 'wyslane' ? 'Wyślij ponownie' : 'Wyślij klientowi do podpisu') + '</button>';
    if (r.status === 'wyslane' || r.status === 'sprawdzone') html += '<button class="btn-rev" data-act="zatrudniony" data-upr="kadry.dane.edycja">✅ Podpisane — zatrudniony</button>';
    html += '<button class="btn-del" data-act="delete" data-upr="kadry.zgloszenia.usun">Usuń</button>';
    html += '</div>';
    return html;
  }

  function render() {
    liczniki();
    var data = rows.filter(function (r) { return (filter === 'all' || (r.status || 'nowe') === filter) && szukane(r); });
    emptyEl.style.display = data.length ? 'none' : 'block';
    emptyEl.innerHTML = rows.length
      ? 'Brak zgłoszeń dla tego filtra' + (q ? ' i wyszukiwania' : '') + '.'
      : 'Brak zgłoszeń do obsługi. Nowe pojawią się tu, gdy klient wypełni formularz pracownika — link wyślesz mu przyciskiem „Kopiuj link do formularza dla klienta” w menu Kadry. Zatrudnione osoby są w <a href="rejestr.html">Rejestrze</a>.';
    listEl.innerHTML = '';
    data.forEach(function (r) {
      var card = document.createElement('div');
      card.className = 'card';
      card.id = 'z-' + r.id;
      var st = r.status || 'nowe';
      var emp = (r.payload && r.payload.z_nazwa) ? r.payload.z_nazwa : '';
      card.innerHTML =
        '<div class="card-head" role="button" tabindex="0" aria-expanded="false">' +
          '<div class="who"><strong>' + esc(r.worker_name || '(bez nazwy)') + '</strong>' +
            '<small>' + fmtDate(r.created_at) + ' · ' + (r.doc_paths ? r.doc_paths.length : 0) + ' dok.' +
            (emp ? ' · → ' + esc(emp) : '') + '</small></div>' +
          '<span class="badge b-' + st + '">' + esc(STATUS_LABEL[st] || st) + '</span>' +
          '<span class="chev">›</span>' +
        '</div>' +
        '<div class="detail">' + detailHTML(r) + '</div>';

      var head = card.querySelector('.card-head');
      var toggle = function () {
        card.classList.toggle('open');
        var on = card.classList.contains('open');
        head.setAttribute('aria-expanded', on ? 'true' : 'false');
        if (on) { otwarte[r.id] = 1; loadDocs(card, r); } else delete otwarte[r.id];
      };
      head.addEventListener('click', toggle);
      head.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
      card.querySelectorAll('[data-act]').forEach(function (btn) {
        btn.addEventListener('click', function (ev) { ev.stopPropagation(); onAction(r, btn.getAttribute('data-act'), card); });
      });
      listEl.appendChild(card);
      if (otwarte[r.id] && !(otworz && r.id === otworz)) { delete otwarte[r.id]; toggle(); }
      if (otworz && r.id === otworz) {
        otworz = '';
        toggle();
        setTimeout(function () { card.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 50);
      }
    });
  }

  // Uprawnienia szczegółowe (portal-shell.js: PortalUpr): buttons of a switched-off function carry data-upr and are
  // hidden by the shell; the page asks before what it does on its own
  function uprMoze(k) { return !window.PortalUpr || window.PortalUpr.moze(k); }
  function uprKom(k) { return window.PortalUpr ? window.PortalUpr.komunikat(k) : 'Ta funkcja jest wyłączona dla Twojego konta.'; }
  // all links of one submission in a single request (one signed URL per file, valid 5 minutes)
  async function signedUrls(paths) {
    var out = {};
    if (!paths.length) return out;
    try {
      var s = await window.sb.storage.from(BUCKET).createSignedUrls(paths, 300);
      (s && s.data || []).forEach(function (x) { if (x && x.path && x.signedUrl) out[x.path] = x.signedUrl; });
    } catch (e) { /* below: one by one */ }
    for (var i = 0; i < paths.length; i++) {
      if (out[paths[i]]) continue;
      try { var one = await window.sb.storage.from(BUCKET).createSignedUrl(paths[i], 300); if (one && one.data) out[paths[i]] = one.data.signedUrl; } catch (e) { /* no link */ }
    }
    return out;
  }
  function signedLink(urls, path, text) {
    var a = document.createElement('a');
    a.href = urls[path] || '#';
    a.target = '_blank'; a.rel = 'noopener';
    a.textContent = text;
    if (!urls[path]) a.title = 'Nie udało się przygotować linku — odśwież stronę';
    return a;
  }

  async function loadDocs(card, r) {
    var wrap = card.querySelector('[data-docs]');
    if (!wrap || wrap.dataset.loaded) return;
    wrap.dataset.loaded = '1';
    wrap.innerHTML = '<small style="color:#8a97ab">Przygotowuję linki do plików…</small>';
    // looking at the attached scans is a function of its own
    if (!uprMoze('kadry.zgloszenia.pliki')) { wrap.textContent = uprKom('kadry.zgloszenia.pliki'); return; }
    var docs = (r.payload && Array.isArray(r.payload.documents)) ? r.payload.documents : null;
    var urls = await signedUrls(docs && docs.length ? docs.map(function (d) { return d.path; }) : (r.doc_paths || []));
    wrap.innerHTML = '';
    if (docs && docs.length) {
      // group by category label, preserving order
      var order = [], groups = {};
      docs.forEach(function (d) {
        var l = d.label || 'Dokument';
        if (!groups[l]) { groups[l] = []; order.push(l); }
        groups[l].push(d);
      });
      for (var gi = 0; gi < order.length; gi++) {
        var label = order[gi];
        var head = document.createElement('div');
        head.className = 'doc-group-label'; head.textContent = label;
        wrap.appendChild(head);
        for (var j = 0; j < groups[label].length; j++) {
          wrap.appendChild(signedLink(urls, groups[label][j].path, '📎 ' + (groups[label][j].name || 'plik')));
        }
      }
      return;
    }
    // fallback: flat list (older submissions)
    var paths = r.doc_paths || [];
    if (!paths.length) { wrap.innerHTML = '<small style="color:#8a97ab">Klient nie dołączył plików.</small>'; return; }
    for (var i = 0; i < paths.length; i++) {
      wrap.appendChild(signedLink(urls, paths[i], '📎 dokument ' + (i + 1)));
    }
  }

  // ---------------- Send the packet to the client for signing ----------------
  var SEND_FN = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/wyslij-komplet';
  async function sendCall(body) {
    var sess = await window.sb.auth.getSession();
    var token = sess && sess.data && sess.data.session ? sess.data.session.access_token : '';
    var res = await fetch(SEND_FN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
    });
    var out = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(out.error || ('Błąd ' + res.status));
    return out;
  }
  async function openSend(r, card) {
    var old = card.querySelector('.send-box'); if (old) { old.remove(); return; }
    var box = document.createElement('div');
    box.className = 'send-box';
    box.innerHTML = '<div class="muted">Sprawdzam komplet i dane kontaktowe klienta…</div>';
    card.querySelector('.detail').appendChild(box);
    var info;
    try { info = await sendCall({ action: 'info', id: r.id }); }
    catch (e) { box.innerHTML = '<div class="warn">' + esc(e.message) + '</div>'; return; }
    if (!info.komplet) {
      box.innerHTML = '<h4>Najpierw wygeneruj komplet</h4><div class="muted">Kliknij „Generuj komplet” w tym zgłoszeniu — wygenerowany plik zostanie tu dołączony i będzie można go wysłać.</div>';
      return;
    }
    var email = info.email_zgloszenie || info.email_baza || '';
    var history = (info.wyslano || []).map(function (w) {
      return fmtDate(w.at) + (w.email ? ' — e-mail ' + esc(w.email) : '') + (w.telegram ? ' — Telegram' : '');
    }).join('<br>');
    box.innerHTML =
      '<h4>Wyślij klientowi do podpisu</h4>' +
      '<div class="muted">Plik: ' + esc(info.filename) + ' (wygenerowany ' + esc(fmtDate(info.wygenerowano)) + ')</div>' +
      '<label><input type="checkbox" data-ch="mail"' + (info.mail_configured ? ' checked' : ' disabled') + ' /> E-mail z ' + esc(info.mail_from || 'kadry@td-group.pl') +
        (info.mail_configured ? '' : ' <span class="warn">— poczta nie jest jeszcze skonfigurowana</span>') + '</label>' +
      '<input type="email" data-email value="' + esc(email) + '" placeholder="e-mail klienta" />' +
      '<div class="muted">' + (info.email_zgloszenie ? 'Adres podany w zgłoszeniu.' : info.email_baza ? 'Adres z naszej bazy klientów.' : 'Brak adresu — wpisz go.') + '</div>' +
      '<label><input type="checkbox" data-ch="telegram"' + (info.telegram ? ' checked' : ' disabled') + ' /> Telegram klienta' +
        (info.telegram ? '' : ' <span class="muted">— brak czatu Telegram tego klienta w bazie</span>') + '</label>' +
      (history ? '<div class="muted" style="margin-top:6px">Wysłano wcześniej:<br>' + history + (window.PortalAccess && window.PortalAccess.mozeStrone('maile.html') ? '<br><a href="maile.html?zgloszenie=' + encodeURIComponent(r.id) + '">Zobacz wysłane e-maile</a>' : '') + '</div>' : '') +
      '<div class="row-btn"><button class="btn-send" data-go>Wyślij</button><button class="btn-del" data-cancel>Anuluj</button></div>' +
      '<div data-res style="margin-top:8px"></div>';
    box.querySelector('[data-cancel]').addEventListener('click', function () { box.remove(); });
    box.querySelector('[data-go]').addEventListener('click', async function () {
      var btn = this, res = box.querySelector('[data-res]');
      var mail = box.querySelector('[data-ch="mail"]').checked, tg = box.querySelector('[data-ch="telegram"]').checked;
      var to = box.querySelector('[data-email]').value.trim();
      if (!mail && !tg) { res.innerHTML = '<span class="warn">Zaznacz e-mail lub Telegram.</span>'; return; }
      if (mail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) { res.innerHTML = '<span class="warn">Wpisz poprawny e-mail klienta.</span>'; return; }
      if (!confirm('Wysłać komplet dokumentów: ' + (r.worker_name || '') + '\n' + (mail ? 'e-mail: ' + to + '\n' : '') + (tg ? 'Telegram klienta\n' : ''))) return;
      btn.disabled = true; res.textContent = 'Wysyłam…';
      try {
        var out = await sendCall({ action: 'send', id: r.id, email: to, mail: mail, telegram: tg });
        var line = function (name, v) { return v === 'skipped' ? '' : name + ': ' + (v === 'ok' ? '✓ wysłano' : v === 'not_configured' ? 'nie skonfigurowano' : esc(v)) + '<br>'; };
        res.innerHTML = line('E-mail', out.mail) + line('Telegram', out.telegram);
        if (out.status === 'wyslane') {
          r.status = 'wyslane';
          toast('Wysłano klientowi do podpisu.');
          if (window.PortalShell) window.PortalShell.refreshBadge();
          setTimeout(function () { render(); }, 1800);
        } else btn.disabled = false;
      } catch (e) { res.innerHTML = '<span class="warn">' + esc(e.message) + '</span>'; btn.disabled = false; }
    });
  }

  async function onAction(r, act, card) {
    if (act === 'generuj') {
      // hand the submission off to the umowa-zlecenie generator, prefilled.
      // localStorage (not sessionStorage) so the new tab can read it.
      try { localStorage.setItem('tdcg_zlecenie_import', JSON.stringify(Object.assign({}, r.payload || {}, { _zid: r.id }))); } catch (e) {}
      window.open('umowa-zlecenie.html?from=zgloszenie', '_blank', 'noopener');
      return;
    }
    // a switched-off function never reaches the database (it would refuse without saying why)
    var klucz = act === 'delete' ? 'kadry.zgloszenia.usun' : act === 'wyslij' ? 'kadry.zgloszenia.wyslij' : 'kadry.dane.edycja';
    if (!uprMoze(klucz)) return toast(uprKom(klucz));
    if (act === 'delete') {
      if (!confirm('Usunąć zgłoszenie: ' + (r.worker_name || '(bez nazwy)') + '?\n\nZgłoszenie i ' + ((r.doc_paths || []).length ? 'dołączone pliki (' + r.doc_paths.length + ')' : 'jego dane') + ' zostaną usunięte na stałe — tego nie można cofnąć.')) return;
      if (r.doc_paths && r.doc_paths.length) {
        try { await window.sb.storage.from(BUCKET).remove(r.doc_paths); } catch (e) {}
      }
      var d = await window.sb.from(TABLE).delete().eq('id', r.id);
      if (d.error) return toast('Błąd: ' + d.error.message);
      rows = rows.filter(function (x) { return x.id !== r.id; });
      render(); toast('Usunięto.');
      if (window.PortalShell) window.PortalShell.refreshBadge();
      return;
    }
    if (act === 'wyslij') return openSend(r, card);
    if (act === 'zatrudniony') {
      if (!confirm('Potwierdzasz, że komplet wrócił podpisany?\n\n' + (r.worker_name || '') + ' przejdzie do rejestru pracowników, a portal zacznie pilnować terminów (ZUS, urząd pracy, dokumenty, koniec umowy).')) return;
      var z = await window.sb.from(TABLE).update({ status: 'zatrudniony' }).eq('id', r.id);
      if (z.error) return toast('Błąd: ' + z.error.message);
      rows = rows.filter(function (x) { return x.id !== r.id; });
      render(); toast('Przeniesiono do rejestru. Terminy są w Kontroli.');
      if (window.PortalShell) window.PortalShell.refreshBadge();
      return;
    }
    // status change: sprawdzone
    var patch = { status: act };
    if (act === 'sprawdzone') { patch.reviewed_at = new Date().toISOString(); }
    var u = await window.sb.from(TABLE).update(patch).eq('id', r.id).select().single();
    if (u.error) return toast('Błąd: ' + u.error.message);
    r.status = act; if (u.data) { r.reviewed_at = u.data.reviewed_at; }
    if (window.PortalShell) window.PortalShell.refreshBadge();
    render();
    toast('Oznaczono jako sprawdzone.');
  }

  load();
})();
