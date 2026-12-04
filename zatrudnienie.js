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

  var toastT = null;
  function toast(msg, ms) {
    toastEl.textContent = msg; toastEl.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(function () { toastEl.classList.remove('show'); }, ms || 2600);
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
  // 'Pokaż' in the reminder: the same as the filter 'Sprawdzone' / 'Wysłane'
  var nw = document.getElementById('niewyslane');
  if (nw) nw.addEventListener('click', function (e) { if (e.target.closest('[data-pokaz-sprawdzone]')) document.querySelector('#filters [data-f="sprawdzone"]').click(); if (e.target.closest('[data-pokaz-wyslane]')) document.querySelector('#filters [data-f="wyslane"]').click(); });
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
    // checked but not sent: a reminder above the list (the menu shows the same number in amber)
    // sent: waiting for the client's signed scans, or scans arrived and waiting for the HR check
    var w = document.getElementById('niewyslane'), ns = n.sprawdzone || 0, czeka = 0, wplynely = 0;
    rows.forEach(function (r) { if (r.status === 'wyslane') { if ((r.payload || {}).skany_wplynely) wplynely++; else czeka++; } });
    if (w) {
      var linie = [];
      if (ns) linie.push('<b>⚠ Dokumenty nie zostały wysłane: ' + ns + ' ' + (ns === 1 ? 'zgłoszenie sprawdzone' : 'zgłoszenia sprawdzone') + '.</b> Wygeneruj komplet (jeśli go nie ma) i wyślij go klientowi do podpisu. <button type="button" data-pokaz-sprawdzone>Pokaż</button>');
      if (wplynely) linie.push('<b>📎 Skany wpłynęły: ' + wplynely + '.</b> Sprawdź podpisy i kliknij „Skany sprawdzone — podpisane, zatrudnij”. <button type="button" data-pokaz-wyslane>Pokaż</button>');
      if (czeka) linie.push('Czekamy na podpisane skany od klienta: ' + czeka + '. <button type="button" data-pokaz-wyslane>Pokaż</button>');
      w.hidden = !linie.length;
      w.innerHTML = linie.join('<br>');
    }
  }
  function szukane(r) {
    if (!q) return true;
    var p = r.payload || {};
    return [r.worker_name, p.z_nazwa, p.z_nip, p.p_pesel, p.p_nazwisko].some(function (v) { return v && String(v).toLowerCase().indexOf(q) !== -1; });
  }

  // the submission's data in blocks that follow the public form; each block is edited on its own (zatrudnienie-karta.js)
  var K = window.ZatrudnienieKarta;
  function idp(r) { return 'z' + String(r.id).replace(/[^0-9a-z]/gi, '').slice(0, 12); }
  function blokiHTML(r) {
    var p = r.payload || {};
    return K.widoczne(p).map(function (b) { return K.blokHTML(b, p, false, idp(r)); }).join('');
  }
  function generujTekst(r) { return '🧾 Generuj komplet (' + (K.typ((r.payload || {}).u_typ) || 'umowa zlecenie') + ')'; }
  function podpisKarty(r) {
    var emp = (r.payload && r.payload.z_nazwa) ? r.payload.z_nazwa : '';
    return fmtDate(r.created_at) + ' · ' + (r.doc_paths ? r.doc_paths.length : 0) + ' dok.' + (emp ? ' · → ' + emp : '');
  }

  function detailHTML(r) {
    var p = r.payload || {};
    var html = r.status === 'sprawdzone' ? '<div class="przyp-wyslij" role="status">⚠ Zgłoszenie sprawdzone, ale <b>dokumenty nie zostały jeszcze wysłane</b> klientowi. ' + (p.komplet ? 'Komplet jest gotowy — wyślij go przyciskiem „Wyślij klientowi do podpisu”.' : 'Najpierw wygeneruj komplet, potem wyślij go klientowi do podpisu.') + '</div>' : '';
    // the automatic check (shadow mode): filled when the card opens
    html += '<div data-ak>' + K.autokontrolaHTML(null, null, 'laduje') + '</div>';
    html += '<div class="zb-lista" data-bloki>' + blokiHTML(r) + '</div>';
    var docs = Array.isArray(p.documents) && p.documents.length ? p.documents : (r.doc_paths || []);
    html += '<section class="zb subgroup" data-blok="dokumenty"><div class="zb-h"><h3>Dokumenty (' + docs.length + ')</h3></div><div class="docs" data-docs></div></section>';
    html += K.kompletHTML(p, r._edycja, r.status);
    html += '<div class="actions">';
    html += '<button class="btn-gen" data-act="generuj" data-upr="kadry.komplet">' + esc(generujTekst(r)) + '</button>';
    if (r.status === 'nowe') html += '<button class="btn-rev" data-act="sprawdzone" data-upr="kadry.dane.edycja">✔ Oznacz jako sprawdzone</button>';
    html += '<button class="btn-send" data-act="wyslij" data-upr="kadry.zgloszenia.wyslij">📤 ' + (r.status === 'wyslane' ? 'Wyślij ponownie' : 'Wyślij klientowi do podpisu') + '</button>';
    if (r.status === 'wyslane' || r.status === 'sprawdzone') html += '<button class="btn-rev" data-act="zatrudniony" data-upr="kadry.dane.edycja">✅ Skany sprawdzone — podpisane, zatrudnij</button>';
    html += '<button class="btn-del" data-act="delete" data-upr="kadry.zgloszenia.usun">Usuń</button>';
    html += '</div>';
    return html;
  }

  // ---------------- Editing one block ----------------
  // the blocks of a card drawn again from r.payload; a block being edited elsewhere in the card keeps what is typed
  function odswiezKarte(card, r) {
    var box = card.querySelector('[data-bloki]'), zostaw = {};
    box.querySelectorAll('.zb-edycja').forEach(function (n) { zostaw[n.getAttribute('data-blok')] = n; });
    var p = r.payload || {};
    box.innerHTML = K.widoczne(p).map(function (b) { return zostaw[b.id] ? '<i data-zostaw="' + b.id + '"></i>' : K.blokHTML(b, p, false, idp(r)); }).join('');
    box.querySelectorAll('[data-zostaw]').forEach(function (i) { i.parentNode.replaceChild(zostaw[i.getAttribute('data-zostaw')], i); });
    card.querySelector('.who strong').textContent = r.worker_name || '(bez nazwy)';
    card.querySelector('.who small').textContent = podpisKarty(r);
    var g = card.querySelector('[data-act="generuj"]'); if (g) g.textContent = generujTekst(r);
  }
  // the "Komplet dokumentów" block drawn again (r._edycja: a data change saved in this tab, kept until the page reloads)
  function odswiezKomplet(card, r) {
    var stary = card.querySelector('[data-komplet]'); if (!stary) return;
    var tmp = document.createElement('div'); tmp.innerHTML = K.kompletHTML(r.payload || {}, r._edycja, r.status);
    stary.parentNode.replaceChild(tmp.firstChild, stary);
  }
  // the komplet is generated in another tab (umowa-zlecenie.html), the send log is written by wyslij-komplet and the
  // scans' state by the daily run (zadania): only these keys are read again for the open cards, the rest of the record (maybe being edited) is left as it is
  async function dociagnijKomplet(lista) {
    if (!lista.length || !window.sb) return;
    var res = await window.sb.from(TABLE).select('id, komplet:payload->komplet, wyslano:payload->wyslano, skany_wplynely:payload->skany_wplynely, przypomnienia_skany:payload->przypomnienia_skany, przypomnienia_stop:payload->przypomnienia_stop').in('id', lista.map(function (r) { return r.id; }));
    if (res.error || !res.data) return;
    res.data.forEach(function (x) {
      var r = rows.find(function (y) { return y.id === x.id; }); if (!r) return;
      r.payload = Object.assign({}, r.payload || {}, { komplet: x.komplet || null, wyslano: x.wyslano || [], skany_wplynely: x.skany_wplynely || null,
        przypomnienia_skany: x.przypomnienia_skany || [], przypomnienia_stop: x.przypomnienia_stop || null });
      var card = document.getElementById('z-' + r.id); if (card) odswiezKomplet(card, r);
    });
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    dociagnijKomplet(rows.filter(function (r) { return otwarte[r.id]; }));
  });
  function blokNa(card, r, id, edycja) {
    var stary = card.querySelector('[data-bloki] [data-blok="' + id + '"]'); if (!stary) return null;
    var tmp = document.createElement('div');
    tmp.innerHTML = K.blokHTML(K.BLOK[id], r.payload || {}, edycja, idp(r));
    var nowy = tmp.firstChild;
    stary.parentNode.replaceChild(nowy, stary);
    if (edycja) zaleznosci(nowy);
    return nowy;
  }
  // as on the public form: fields of the other contract type hidden, a ticked box locks its field, family / registered
  // address fields only when they apply
  function zaleznosci(sec) {
    var typEl = sec.querySelector('[data-k="u_typ"]'), typ = typEl ? typEl.value : '';
    sec.querySelectorAll('[data-typ]').forEach(function (el) { el.hidden = el.getAttribute('data-typ') !== typ; });
    sec.querySelectorAll('[data-zal]').forEach(function (row) {
      var cb = sec.querySelector('[data-k="' + row.getAttribute('data-zal') + '"]'), ctl = row.querySelector('[data-k]');
      if (!cb || !ctl) return;
      ctl.disabled = cb.checked && !cb.closest('[hidden]');
      if (ctl.disabled && ctl.tagName === 'INPUT') ctl.value = '';
    });
    sec.querySelectorAll('[data-pok]').forEach(function (el) {
      var w = el.getAttribute('data-pok').split(':'), cb = sec.querySelector('[data-k="' + w[0] + '"]');
      if (cb) el.hidden = w[1] === '1' ? !cb.checked : cb.checked;
    });
    var st = sec.querySelector('label[for$="u_stawka"]');
    if (st) st.textContent = typ === 'praca' ? 'Wynagrodzenie miesięczne (zł brutto)' : 'Wynagrodzenie (zł brutto)';
  }
  function odczytaj(sec) {
    var w = {}, rodz = null;
    sec.querySelectorAll('[data-k]').forEach(function (el) {
      if (el.closest('[hidden]')) return; // another contract type / not applicable: left as it is
      w[el.getAttribute('data-k')] = el.type === 'checkbox' ? el.checked : (el.disabled ? '' : el.value);
    });
    if (sec.querySelector('[data-rodz]')) {
      rodz = Array.prototype.map.call(sec.querySelectorAll('[data-rx]'), function (x) {
        var m = {}; x.querySelectorAll('[data-rf]').forEach(function (i) { m[i.getAttribute('data-rf')] = i.value; }); return m;
      });
    }
    return { w: w, rodz: rodz };
  }
  function komunikat(sec, t) { var m = sec.querySelector('[data-bmsg]'); if (m) m.textContent = t || ''; }
  function pokazBledy(sec, bledy) {
    sec.querySelectorAll('[data-err]').forEach(function (e) {
      var t = bledy[e.getAttribute('data-err')] || '';
      e.textContent = t;
      var row = e.closest('.kv-r'); if (row) row.classList.toggle('bad', !!t);
    });
    var pierwszy = sec.querySelector('.kv-r.bad [data-k], .kv-r.bad [data-rf]');
    if (pierwszy) pierwszy.focus();
  }
  async function zapiszBlok(card, r, sec) {
    var id = sec.getAttribute('data-blok');
    if (!uprMoze('kadry.dane.edycja')) return komunikat(sec, uprKom('kadry.dane.edycja'));
    var o = odczytaj(sec), z = K.zbierz(id, o.w, r.payload || {}, o.rodz);
    pokazBledy(sec, z.bledy);
    var nb = Object.keys(z.bledy).length;
    if (nb) return komunikat(sec, nb === 1 ? 'Popraw zaznaczone pole.' : 'Popraw zaznaczone pola (' + nb + ').');
    var d = window.ZatrudnienieZapis.roznica(r.payload || {}, z.po);
    if (!Object.keys(d.zmiany).length) { blokNa(card, r, id, false); return toast('Bez zmian.'); }
    var przyciski = sec.querySelectorAll('[data-bact]');
    przyciski.forEach(function (b) { b.disabled = true; });
    komunikat(sec, 'Zapisuję…');
    try {
      var w = await window.ZatrudnienieZapis.zapisz(window.sb, r.id, d.zmiany, d.oczekiwane, { etykiety: K.ETYKIETY });
      r.payload = w.payload || Object.assign({}, r.payload, d.zmiany);
      // the name in the list follows the worker's name
      var p = r.payload, imie = ((p.p_imiona || '') + ' ' + (p.p_nazwisko || '')).trim();
      if (imie && imie !== r.worker_name && ('p_imiona' in d.zmiany || 'p_nazwisko' in d.zmiany)) {
        var u = await window.sb.from(TABLE).update({ worker_name: imie }).eq('id', r.id);
        if (!u.error) r.worker_name = imie;
      }
      if (p.komplet) r._edycja = new Date().toISOString();
      blokNa(card, r, id, false);
      odswiezKarte(card, r);
      odswiezKomplet(card, r);
      var ed = card.querySelector('[data-blok="' + id + '"] [data-bact="edytuj"]'); if (ed) ed.focus();
      toast(p.komplet ? 'Zapisano. Komplet wygenerowano przed tą zmianą — wygeneruj go ponownie.' : 'Zapisano.', p.komplet ? 5000 : 0);
    } catch (err) {
      if (err.kod === 'konflikt') {
        // somebody changed the record meanwhile and the person kept that: show what is there now
        var cur = await window.sb.from(TABLE).select('payload').eq('id', r.id).single();
        if (!cur.error && cur.data) r.payload = cur.data.payload || {};
        blokNa(card, r, id, false);
        odswiezKarte(card, r);
        return toast(err.message, 6000);
      }
      przyciski.forEach(function (b) { b.disabled = false; });
      komunikat(sec, err.message); // no right to change, record gone, network
    }
  }
  function onBlok(card, r, btn) {
    var sec = btn.closest('[data-blok]'), id = sec.getAttribute('data-blok'), act = btn.getAttribute('data-bact');
    if (act === 'edytuj') {
      if (!uprMoze('kadry.dane.edycja')) return toast(uprKom('kadry.dane.edycja'));
      var nowy = blokNa(card, r, id, true);
      var f = nowy && nowy.querySelector('[data-k]:not([disabled])'); if (f) f.focus();
    } else if (act === 'anuluj') {
      var v = blokNa(card, r, id, false), e = v && v.querySelector('[data-bact="edytuj"]'); if (e) e.focus();
    } else if (act === 'zapisz') zapiszBlok(card, r, sec);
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
      card.innerHTML =
        '<div class="card-head" role="button" tabindex="0" aria-expanded="false">' +
          // data-blokada: the shell adds the red label when the employer's service is suspended (debt)
          '<div class="who" data-blokada="' + esc(String((r.payload || {}).z_nip || '').replace(/\D/g, '')) + '" data-blokada-tryb="znacznik"><strong>' + esc(r.worker_name || '(bez nazwy)') + '</strong>' +
            '<small>' + esc(podpisKarty(r)) + '</small></div>' +
          '<span class="badge b-' + st + '">' + esc(STATUS_LABEL[st] || st) + '</span>' +
          '<span class="chev">›</span>' +
        '</div>' +
        '<div class="detail">' + detailHTML(r) + '</div>';

      var head = card.querySelector('.card-head');
      var toggle = function () {
        card.classList.toggle('open');
        var on = card.classList.contains('open');
        head.setAttribute('aria-expanded', on ? 'true' : 'false');
        if (on) { otwarte[r.id] = 1; loadDocs(card, r); autokontrola(card, r); } else delete otwarte[r.id];
      };
      head.addEventListener('click', toggle);
      head.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
      card.querySelector('.detail').addEventListener('click', function (ev) {
        var b = ev.target.closest('[data-kact]'); if (b && !b.disabled) kompletOtworz(r, b.getAttribute('data-kact'), !!b.closest('.send-box'));
        var sb = ev.target.closest('[data-sact]'); if (sb && !sb.disabled) przypomnieniaStop(card, r, sb);
        var ak = ev.target.closest('[data-ak-blok]'); if (ak) doBloku(card, ak.getAttribute('data-ak-blok'));
        var aks = ev.target.closest('[data-ak="sprawdz"]'); if (aks && !aks.disabled) autokontrolaTeraz(card, r, aks);
      });
      card.querySelectorAll('[data-act]').forEach(function (btn) {
        btn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var act = btn.getAttribute('data-act'), bl = window.PortalBlokady && window.PortalBlokady.dla((r.payload || {}).z_nip);
          // debt: no new komplet for a client whose service is suspended (an administrator's exception lets the send through on the server)
          if (bl && act === 'generuj' && !confirm(bl.tekst + '.\n\nKomplet dla tego klienta generuje się tylko w ramach wyjątku administratora. Kontynuować?')) return;
          onAction(r, act, card);
        });
      });
      // Edytuj / Zapisz / Anuluj of the data blocks; a change of a ticked box shows or locks the fields it concerns
      card.querySelector('[data-bloki]').addEventListener('click', function (ev) {
        var b = ev.target.closest('[data-bact]'); if (b && !b.disabled) onBlok(card, r, b);
      });
      card.querySelector('[data-bloki]').addEventListener('change', function (ev) {
        var sec = ev.target.closest('.zb-edycja'); if (sec) zaleznosci(sec);
      });
      card.querySelector('[data-bloki]').addEventListener('input', function (ev) {
        var row = ev.target.closest('.kv-r.bad'); if (!row) return;
        row.classList.remove('bad'); row.querySelectorAll('[data-err]').forEach(function (e) { e.textContent = ''; });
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

  // ---------------- Kontrola automatyczna (shadow mode: the portal checks, records and compares — it sends nothing) ----------------
  // the newest result of the data as they are now, and the comparison with what HR did (tables autokontrola_*, RLS)
  async function autokontrola(card, r) {
    var box = card.querySelector('[data-ak]'); if (!box || !window.sb) return;
    var w = null, c = null;
    try {
      var res = await Promise.all([
        window.sb.from('autokontrola_wyniki').select('at, werdykt, problemy, wersja_regul').eq('zgloszenie_id', r.id).eq('rodzaj', 'biezacy').order('id', { ascending: false }).limit(1),
        window.sb.from('autokontrola_porownania').select('wynik, przeoczone, falszywe').eq('zgloszenie_id', r.id).limit(1),
      ]);
      if (res[0].error) throw res[0].error;
      w = (res[0].data || [])[0] || null; c = res[1].error ? null : (res[1].data || [])[0] || null;
      box.innerHTML = K.autokontrolaHTML(w, c);
    } catch (e) { box.innerHTML = K.autokontrolaHTML(null, null, 'blad'); }
    if (window.PortalUpr && window.PortalUpr.zastosuj) window.PortalUpr.zastosuj(box);
  }
  var AK_FN = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/autokontrola';
  async function autokontrolaTeraz(card, r, btn) {
    if (!uprMoze('kadry.zgloszenia')) return toast(uprKom('kadry.zgloszenia'));
    btn.disabled = true;
    try {
      var sess = await window.sb.auth.getSession(), token = sess && sess.data && sess.data.session ? sess.data.session.access_token : '';
      var res = await fetch(AK_FN, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: window.sb.supabaseKey || '', Authorization: 'Bearer ' + token }, body: JSON.stringify({ action: 'sprawdz', id: r.id }) });
      var out = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(out.error || ('Błąd ' + res.status));
      await autokontrola(card, r);
      toast('Sprawdzono.');
    } catch (e) { btn.disabled = false; toast('Kontrola automatyczna: ' + e.message, 5000); }
  }
  // a problem's link: the block of the card where the field is fixed, brought into view and marked for a moment
  function doBloku(card, id) {
    var el = id === 'komplet' ? card.querySelector('[data-komplet]') : card.querySelector('[data-blok="' + id + '"]');
    if (!el) return toast('Ten blok nie jest widoczny w tym zgłoszeniu.');
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('ak-cel'); setTimeout(function () { el.classList.remove('ak-cel'); }, 2200);
    var ed = el.querySelector('[data-bact="edytuj"]'); if (ed) ed.focus({ preventScroll: true });
  }
  // administrators: how often the check agreed with HR (autokontrola_statystyka refuses anyone else)
  async function autokontrolaStatystyka() {
    var sec = document.getElementById('akStat');
    if (!sec || !window.sb || !(window.PortalAccess && window.PortalAccess.admin)) return;
    sec.hidden = false;
    var body = sec.querySelector('[data-ak-stat]');
    var r = await window.sb.rpc('autokontrola_statystyka', {});
    body.innerHTML = r.error ? '<p class="zb-uw">Nie udało się wczytać statystyki.</p>' : K.autokontrolaStatHTML(r.data);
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
    // a link lives 5 minutes; a click on an older (or missing) one asks for a fresh link first, so files 2, 3, ...
    // still open when the card has been open for a while (2026-12-04: "exp claim timestamp check failed")
    var t = Date.now();
    a.addEventListener('click', function (e) {
      if (urls[path] && Date.now() - t < 240000) return;
      e.preventDefault();
      var w = window.open('', '_blank');
      window.sb.storage.from(BUCKET).createSignedUrl(path, 300).then(function (s) {
        var u = s && s.data && s.data.signedUrl;
        if (!u) throw s && s.error || new Error('brak linku');
        urls[path] = u; a.href = u; t = Date.now();
        if (w) { try { w.opener = null; } catch (x) { /* ignore */ } w.location.href = u; } else window.open(u, '_blank', 'noopener');
      }).catch(function () {
        if (w) w.close();
        alert('Nie udało się otworzyć pliku. Spróbuj ponownie za chwilę.');
      });
    });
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

  // ---------------- The generated komplet: preview and download ----------------
  // a signed link of 2 minutes to the private bucket (as history.js); the storage RLS decides who may read it.
  // Preview opens a new tab (phones show a PDF in a tab better than in a frame); the tab is opened at the click, before
  // the link is ready, so a popup blocker does not stop it, and it loses its opener before it goes to the file.
  var KOMPLET_BUCKET = 'portal-documents';
  async function kompletOtworz(r, tryb, zeWysylki) {
    var klucz = zeWysylki ? 'kadry.zgloszenia.wyslij' : 'kadry.komplet'; // whoever sends a komplet may look at it first
    if (!uprMoze(klucz)) return toast(uprKom(klucz));
    var k = (r.payload || {}).komplet || {};
    if (!K.kompletSciezkaOk(k.path)) return toast('Zapisany komplet ma nieprawidłową ścieżkę pliku — wygeneruj komplet ponownie.', 5000);
    var nazwa = K.kompletNazwa(k.filename), w = null;
    if (tryb === 'podglad') {
      w = window.open('', '_blank');
      if (w) { try { w.opener = null; w.document.title = nazwa; w.document.body.textContent = 'Otwieram komplet…'; } catch (e) { /* the tab still gets the file */ } }
    }
    var url = '';
    try {
      var s = await window.sb.storage.from(KOMPLET_BUCKET).createSignedUrl(k.path, 120, tryb === 'pobierz' ? { download: nazwa } : undefined);
      if (s.error || !s.data || !s.data.signedUrl) throw s.error || new Error('brak linku');
      url = s.data.signedUrl;
    } catch (e) {
      if (w) w.close();
      return toast('Nie udało się otworzyć kompletu — brak dostępu albo plik został usunięty. Wygeneruj komplet ponownie.', 5000);
    }
    if (tryb === 'podglad') { if (w) w.location.replace(url); else window.open(url, '_blank', 'noopener'); return; }
    var a = document.createElement('a');
    a.href = url; a.download = nazwa; a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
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
    // the komplet in the card read again with the box, so the preview shows the file the function will send
    try { info = (await Promise.all([sendCall({ action: 'info', id: r.id }), dociagnijKomplet([r]).catch(function () {})]))[0]; }
    catch (e) { box.innerHTML = '<div class="warn">' + esc(e.message) + '</div>'; return; }
    var ks = K.kompletStan(r.payload || {}, r._edycja);
    if (!info.komplet) {
      box.innerHTML = '<h4>Najpierw wygeneruj komplet</h4><div class="muted">Kliknij „Generuj komplet” w tym zgłoszeniu — wygenerowany plik zostanie tu dołączony i będzie można go wysłać.</div>';
      return;
    }
    var email = info.email_zgloszenie || info.email_baza || '';
    var history = (info.wyslano || []).map(function (w) {
      return esc(K.czasWarszawa(w.at)) + (w.email ? ' — e-mail ' + esc(w.email) : '') + (w.telegram ? ' — Telegram' : '');
    }).join('<br>');
    box.innerHTML =
      '<h4>Wyślij klientowi do podpisu</h4>' +
      // the client's service is suspended until its debt is paid: the function refuses the send, the page says so first
      (info.blokada ? '<div class="warn" role="status">' + esc(info.blokada.komunikat) + '</div>' : '') +
      '<div class="send-plik">Zostanie wysłany plik: <strong>' + esc(K.kompletNazwa(info.filename)) + '</strong> (wygenerowany ' + esc(K.czasWarszawa(info.wygenerowano) || 'data nieznana') + ')' +
        (ks.ok ? ' <button type="button" class="btn-podglad" data-kact="podglad">👁 Podgląd</button>' : '') + '</div>' +
      (ks.nieaktualny ? '<div class="warn">Dane zgłoszenia zmieniono po wygenerowaniu tego kompletu — wygeneruj go ponownie przed wysłaniem.</div>' : '') +
      (ks.ok ? '<div class="muted">Sprawdź plik w podglądzie przed wysłaniem.</div>' : '<div class="warn">Zapisany komplet ma nieprawidłową ścieżkę pliku — wygeneruj komplet ponownie.</div>') +
      '<label><input type="checkbox" data-ch="mail"' + (info.mail_configured ? ' checked' : ' disabled') + ' /> E-mail z ' + esc(info.mail_from || 'kadry@td-group.pl') +
        (info.mail_configured ? '' : ' <span class="warn">— poczta nie jest jeszcze skonfigurowana</span>') + '</label>' +
      '<input type="email" data-email value="' + esc(email) + '" placeholder="e-mail klienta" />' +
      '<div class="muted">' + (info.email_zgloszenie ? 'Adres podany w zgłoszeniu.' : info.email_baza ? 'Adres z naszej bazy klientów.' : 'Brak adresu — wpisz go.') + '</div>' +
      '<label><input type="checkbox" data-ch="telegram"' + (info.telegram ? ' checked' : ' disabled') + ' /> Telegram klienta' +
        (info.telegram ? '' : ' <span class="muted">— brak czatu Telegram tego klienta w bazie</span>') + '</label>' +
      (history ? '<div class="muted" style="margin-top:6px">Wysłano wcześniej:<br>' + history + (window.PortalAccess && window.PortalAccess.mozeStrone('maile.html') ? '<br><a href="maile.html?zgloszenie=' + encodeURIComponent(r.id) + '">Zobacz wysłane e-maile</a>' : '') + '</div>' : '') +
      '<div class="row-btn"><button class="btn-send" data-go' + (info.blokada ? ' disabled title="Obsługa klienta wstrzymana (zadłużenie)"' : '') + '>Wyślij</button><button class="btn-del" data-cancel>Anuluj</button></div>' +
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
          dociagnijKomplet([r]).catch(function () {});
          if (window.PortalShell) window.PortalShell.refreshBadge();
          setTimeout(function () { render(); }, 1800);
        } else btn.disabled = false;
      } catch (e) { res.innerHTML = '<span class="warn">' + esc(e.message) + '</span>'; btn.disabled = false; }
    });
  }

  async function mojEmail() {
    try { var s = await window.sb.auth.getSession(); return String((s && s.data && s.data.session && s.data.session.user && s.data.session.user.email) || '').toLowerCase(); } catch (e) { return ''; }
  }
  // "Wstrzymaj przypomnienia" / "Wznów": one payload key; the daily run (zadania) reads it before every reminder
  async function przypomnieniaStop(card, r, btn) {
    if (!uprMoze('kadry.dane.edycja')) return toast(uprKom('kadry.dane.edycja'));
    var stop = btn.getAttribute('data-sact') === 'wstrzymaj';
    if (stop && !confirm('Wstrzymać automatyczne przypomnienia do klienta o podpisanych skanach?\n\n' + (r.worker_name || '') + '\nZadanie dla kadr zostaje — skany trzeba nadal odebrać i sprawdzić.')) return;
    btn.disabled = true;
    var p = r.payload || {}, przed = p.przypomnienia_stop || null;
    try {
      var w = await window.ZatrudnienieZapis.zapisz(window.sb, r.id, { przypomnienia_stop: stop ? { at: new Date().toISOString(), by: await mojEmail() } : null }, { przypomnienia_stop: przed }, {});
      r.payload = w.payload || Object.assign({}, p, { przypomnienia_stop: stop ? {} : null });
      odswiezKomplet(card, r);
      toast(stop ? 'Przypomnienia do klienta wstrzymane.' : 'Przypomnienia do klienta wznowione.');
    } catch (e) { btn.disabled = false; toast('Błąd: ' + e.message, 5000); }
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
      if (!confirm('Potwierdzasz, że sprawdziłeś(-aś) podpisane skany?\n\n' + (r.worker_name || '') + '\n– skany wszystkich stron kompletu wróciły od klienta,\n– są podpisy pracownika i osoby reprezentującej firmę.\n\nOsoba przejdzie do rejestru pracowników, a portal zacznie pilnować terminów (ZUS, urząd pracy, dokumenty, koniec umowy). Zapiszemy, kto i kiedy sprawdził.')) return;
      // who checked and when, in the record (the change log keeps it too), before the status moves on
      var kto = await mojEmail();
      try { await window.ZatrudnienieZapis.zapisz(window.sb, r.id, { podpisane_sprawdzil: { at: new Date().toISOString(), by: kto } }, {}, {}); }
      catch (e) { return toast('Błąd: ' + e.message, 5000); }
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
  autokontrolaStatystyka();
})();
