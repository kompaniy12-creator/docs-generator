/* Historia dokumentów — list, re-download, delete. Requires history.js (window.DocHistory). */
(function () {
  var listEl = document.getElementById('list');
  var loadingEl = document.getElementById('loading');
  var emptyEl = document.getElementById('empty');
  var errEl = document.getElementById('err');
  var searchEl = document.getElementById('search');
  var refreshEl = document.getElementById('refresh');

  var rows = [];

  // every module has its own history: ?s=kadry — employment packets, ?s=spolka — company documents
  var SEC = new URLSearchParams(location.search).get('s') || '';
  var SECTIONS = {
    kadry: { title: 'Historia dokumentów — Kadry', lead: 'Komplety dokumentów zatrudnienia i pojedyncze dokumenty wygenerowane w module Kadry — pobierz ponownie, otwórz do edycji albo usuń.', empty: 'Brak dokumentów. Wygeneruj pierwszy komplet w „Komplet dokumentów” albo dokument w „Generatorze dokumentów”.', has: function (t) { return t === 'umowa-zlecenie' || t === 'kadry-dokument'; }, typy: { docTypes: ['umowa-zlecenie', 'kadry-dokument'] } },
    spolka: { title: 'Historia dokumentów — Spółka', lead: 'Dokumenty rejestracji spółki i bieżącej działalności.', empty: 'Brak dokumentów. Wygeneruj pierwszy dokument w module Spółka.', has: function (t) { return t !== 'umowa-zlecenie' && t !== 'kadry-dokument' && t !== 'zalacznik-pobyt'; }, typy: { bezTypow: ['umowa-zlecenie', 'kadry-dokument', 'zalacznik-pobyt'] } },
    legalizacja: { title: 'Historia dokumentów — Legalizacja pobytu', lead: 'Dokumenty do wniosków pobytowych cudzoziemców.', empty: 'Brak dokumentów. Wygeneruj pierwszy w module Legalizacja pobytu.', has: function (t) { return t === 'zalacznik-pobyt'; }, typy: { docTypes: ['zalacznik-pobyt'] } },
  };
  var sec = SECTIONS[SEC] || null;
  if (sec) {
    document.title = sec.title + ' — TD Consulting Group';
    var h = document.querySelector('main h1'), l = document.querySelector('main .lead');
    if (h) h.textContent = sec.title;
    if (l) l.textContent = sec.lead;
  }

  function showError(msg) { errEl.textContent = msg; errEl.style.display = 'block'; }
  function clearError() { errEl.style.display = 'none'; }

  function fmtDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
    return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }

  function iconFor(docType) {
    var map = {
      'umowa-zlecenie': '📄', 'rejestracja-s24': '🏢', 'wynagrodzenie': '💰',
      'e-urzad': '🏛️', 'pelnomocnictwo': '🖋️', 'zalacznik-pobyt': '🛂',
      'nip-8': '🧾', 'kadry-dokument': '📝',
    };
    return map[docType] || '🗂️';
  }

  // doc_type -> generator page that can re-open the document prefilled
  var EDITORS = {
    'umowa-zlecenie': 'umowa-zlecenie.html',
    'wynagrodzenie': 'wynagrodzenie.html',
    'pelnomocnictwo': 'pelnomocnictwo.html',
    'zalacznik-pobyt': 'zalacznik-pobyt.html',
    'e-urzad': 'e-urzad.html',
    'nip-8': 'nip-8.html',
  };

  function render() {
    var term = (searchEl.value || '').trim().toLowerCase();
    var filtered = rows.filter(function (r) {
      if (!term) return true;
      return [r.title, r.subject, r.user_email, r.filename].some(function (v) {
        return v && String(v).toLowerCase().indexOf(term) !== -1;
      });
    });

    listEl.innerHTML = '';
    if (filtered.length === 0) {
      emptyEl.style.display = 'block';
      emptyEl.textContent = rows.length === 0
        ? (sec ? sec.empty : 'Brak zapisanych dokumentów.')
        : 'Brak wyników dla podanego zapytania.';
      return;
    }
    emptyEl.style.display = 'none';

    filtered.forEach(function (r) {
      var item = document.createElement('div');
      item.className = 'item';
      item.innerHTML =
        '<div class="ico">' + iconFor(r.doc_type) + '</div>' +
        '<div class="meta">' +
          '<div class="t">' + esc(r.title || r.doc_type || 'Dokument') + '</div>' +
          '<div class="s">' + esc(r.subject || '—') + '</div>' +
          '<div class="d">' + fmtDate(r.created_at) + (r.user_email ? ' · ' + esc(r.user_email) : '') + (r.filename ? ' · ' + esc(r.filename) : '') + '</div>' +
        '</div>' +
        '<div class="acts">' +
          '<button type="button" class="btn view">Zobacz</button>' +
          '<button type="button" class="btn dl">Pobierz</button>' +
          // editing and removal sit behind "⋯" (portal-shell.js); the buttons and their handlers are the same
          '<span class="ps-more" data-ps-more="Więcej akcji dokumentu">' +
          (EDITORS[r.doc_type] && r.payload && r.payload._autosave ? '<button type="button" class="btn edit" title="Otwiera formularz generatora z danymi tego dokumentu (w nowej karcie)" data-ps-label="Edytuj w formularzu (nowa karta)">Edytuj</button>' : '') +
          '<button type="button" class="btn rm" data-upr="wspolne.historia.usun" data-ps-danger>Usuń</button></span>' +
        '</div>';
      var dlBtn = item.querySelector('.dl');
      var rmBtn = item.querySelector('.rm');
      var viewBtn = item.querySelector('.view');
      var editBtn = item.querySelector('.edit');
      dlBtn.addEventListener('click', function () { onDownload(r, dlBtn); });
      rmBtn.addEventListener('click', function () { onDelete(r); });
      viewBtn.addEventListener('click', function () { onView(r, viewBtn); });
      if (editBtn) editBtn.addEventListener('click', function () { onEdit(r); });
      listEl.appendChild(item);
    });
  }

  async function onDownload(r, btn) {
    clearError();
    var orig = btn.textContent;
    btn.disabled = true; btn.textContent = '...';
    try {
      var url = await window.DocHistory.downloadUrl(r.pdf_path);
      var a = document.createElement('a');
      a.href = url; a.download = r.filename || 'dokument.pdf';
      a.target = '_blank'; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
    } catch (e) {
      showError('Nie udało się pobrać pliku: ' + (e.message || e));
    } finally {
      btn.disabled = false; btn.textContent = orig;
    }
  }

  async function onView(r, btn) {
    clearError();
    var orig = btn.textContent;
    btn.disabled = true; btn.textContent = '...';
    try {
      var url = await window.DocHistory.downloadUrl(r.pdf_path);
      window.open(url, '_blank', 'noopener'); // PDF opens inline in the browser
    } catch (e) {
      showError('Nie udało się otworzyć pliku: ' + (e.message || e));
    } finally {
      btn.disabled = false; btn.textContent = orig;
    }
  }

  function onEdit(r) {
    var page = EDITORS[r.doc_type];
    var snap = r.payload && r.payload._autosave;
    if (!page || !snap) return;
    // write the saved form snapshot into the generator's autosave key; its
    // autosave.restore() (runs on load) rebuilds the whole form, incl. lists.
    var key = snap.key || r.doc_type;
    try {
      localStorage.setItem('tdcg_autosave_' + key, JSON.stringify({ v: 1, fields: snap.fields || [], lists: snap.lists || {} }));
    } catch (e) {
      showError('Nie udało się otworzyć edycji.');
      return;
    }
    window.open(page, '_blank', 'noopener');
  }

  async function onDelete(r) {
    if (!confirm('Usunąć z historii: ' + (r.title || 'dokument') + (r.subject ? ' — ' + r.subject : '') + '?\n\nPlik zostanie usunięty na stałe — tego nie można cofnąć.')) return;
    clearError();
    try {
      await window.DocHistory.remove(r);
      rows = rows.filter(function (x) { return x.id !== r.id; });
      render();
    } catch (e) {
      showError('Nie udało się usunąć: ' + (e.message || e));
    }
  }

  async function load() {
    clearError();
    loadingEl.style.display = 'block';
    emptyEl.style.display = 'none';
    listEl.innerHTML = '';
    try {
      // only this module's documents are asked for (the filter below stays as a second check)
      rows = (await window.DocHistory.list(sec ? sec.typy : undefined)).filter(function (r) { return !sec || sec.has(r.doc_type); });
      render();
    } catch (e) {
      showError('Nie udało się wczytać historii: ' + (e.message || e));
    } finally {
      loadingEl.style.display = 'none';
    }
  }

  searchEl.addEventListener('input', render);
  refreshEl.addEventListener('click', load);
  load();
})();
