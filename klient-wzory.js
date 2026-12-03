/* Wzory klienta — a client firm's own contract templates and attachments for the komplet generator
   (umowa-zlecenie.js). Pure functions, no page access: the browser uses window.KlientWzory, the node tests
   (tests/klient-wzory.test.cjs) require this file.

   Template markup (one line = one paragraph; the TD standard contracts use the first part only):
     # Tytuł                centred bold title          ## Nagłówek     centred bold heading
     ### Nagłówek           bold heading on the left    ^ tekst         centred paragraph
     1. / 1) / a) tekst     numbered point (hanging)    - tekst         bullet point (• with hanging indent)
     two spaces before a point = one level deeper        **tekst**       bold inside a paragraph
     [podpisy] / [podpisy: Zleceniodawca | Zleceniobiorca]   two signature lines (captions left | right)
     [podpis] / [podpis: podpis zleceniobiorcy] / [podpis prawy: …]   one signature line
     [nowa strona]          page break                  blank line      small gap
     {{pole}}               value from the form ({{do_wpisania}} = a blank left on purpose, never flagged)

   DOCX import: docxZaDuzy(buf) -> mammoth.convertToHtml(file, mammothOpcje(mammoth)) -> htmlNaWzor(html) -> zaproponujPola(text). */
(function (root) {
  'use strict';

  // ---------------- Fields ----------------
  // every {{field}} the generator fills (umowaValues in umowa-zlecenie.js); the editor shows them as buttons
  var POLA = ['firma', 'firma_adres', 'firma_nip', 'firma_regon', 'firma_krs', 'reprezentant',
    'imie_nazwisko', 'adres', 'adres_ul', 'pesel', 'data_urodzenia', 'dokument', 'obywatelstwo', 'telefon', 'email', 'konto',
    'stanowisko', 'miejsce_pracy', 'wymiar', 'wynagrodzenie', 'stawka', 'jednostka', 'termin_wyplaty', 'forma_wyplaty', 'godziny',
    'rodzaj_umowy', 'okres', 'data_od', 'data_do', 'data_zawarcia', 'numer', 'miejscowosc', 'do_wpisania'];

  // a run of dots / ellipses / underscores left for handwriting: at least one … or _, or four dots
  var LUKA = '(?:[.…_]*[…_][.…_]*|\\.{4,})';
  var LUKA_RE = new RegExp(LUKA, 'g');

  // ---------------- DOCX (mammoth) ----------------
  // mammoth drops the paragraph alignment and restarts every interrupted numbered list at 1. Before it writes
  // HTML, mark each centred paragraph and give each numbered one its number as Word shows it ("5.", "b)"):
  // a marker ⁅…⁆ is put in front of the paragraph's text and read back by htmlNaWzor.
  var M0 = '⁅', M1 = '⁆';
  function litera(n) { var s = ''; while (n > 0) { n--; s = String.fromCharCode(97 + (n % 26)) + s; n = Math.floor(n / 26); } return s; }
  function rzymska(n) {
    var t = [[10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']], s = '';
    t.forEach(function (p) { while (n >= p[0]) { s += p[1]; n -= p[0]; } });
    return s;
  }
  function etykieta(lvl, n) { return lvl === 0 ? n + '.' : lvl === 1 ? litera(n) + ')' : rzymska(n) + '.'; }
  function mammothOpcje(mammoth) {
    // mammoth gives no list id, but one level object per list definition: counters are kept per that object and
    // per the numbers of the levels above it (a sub-list starts again under every new point)
    var liczniki = new Map(), sciezka = [];
    function znacznik(p, tekst) {
      var i, ch = p.children || [];
      for (i = 0; i < ch.length; i++) if (ch[i] && ch[i].type === 'run') break;
      if (i === ch.length) return p;
      var run = Object.assign({}, ch[i], { children: [{ type: 'text', value: M0 + tekst + M1 }] });
      return Object.assign({}, p, { children: ch.slice(0, i).concat([run], ch.slice(i)) });
    }
    return {
      // pictures are not part of the template: never unpacked (a huge image would only cost memory)
      convertImage: mammoth.images ? mammoth.images.imgElement(function () { return { src: '' }; }) : undefined,
      transformDocument: mammoth.transforms.paragraph(function (p) {
        var m = '';
        if (p.alignment === 'center') m += 'C';
        if (p.alignment === 'right') m += 'R';
        if (p.numbering && !p.numbering.isOrdered) m += 'B' + (parseInt(p.numbering.level, 10) || 0) + ';';
        if (p.numbering && p.numbering.isOrdered) {
          var lvl = parseInt(p.numbering.level, 10) || 0, klucz = sciezka.slice(0, lvl).join('.');
          var mapa = liczniki.get(p.numbering);
          if (!mapa) { mapa = {}; liczniki.set(p.numbering, mapa); }
          var n = (mapa[klucz] || 0) + 1;
          mapa[klucz] = n;
          sciezka = sciezka.slice(0, lvl); sciezka[lvl] = n;
          m += 'N' + lvl + ':' + etykieta(lvl, n) + ';';
        }
        return m ? znacznik(p, m) : p;
      }),
    };
  }

  // A DOCX is a zip: before mammoth unpacks it, the file (the bucket's 10 MB) and the sizes its directory declares
  // for the unpacked parts are checked, so a small file that unpacks to gigabytes never reaches the page.
  // -> '' when fine, otherwise the reason (Polish, shown to the person)
  var DOCX_MAX = 10 * 1024 * 1024, DOCX_MAX_ROZP = 60 * 1024 * 1024, DOCX_MAX_CZESCI = 2000;
  function docxZaDuzy(buf) {
    var b = buf instanceof Uint8Array ? buf : new Uint8Array(buf), n = b.length, i, dv;
    if (n > DOCX_MAX) return 'Plik jest za duży (ponad 10 MB).';
    dv = new DataView(b.buffer, b.byteOffset, n);
    for (i = n - 22; i >= Math.max(0, n - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) break;
    if (i < 0 || n < 22 || i < Math.max(0, n - 22 - 65535)) return 'To nie jest prawidłowy plik DOCX.';
    var ile = dv.getUint16(i + 10, true), p = dv.getUint32(i + 16, true), suma = 0;
    if (ile === 0xffff || p === 0xffffffff || ile > DOCX_MAX_CZESCI) return 'Plik DOCX ma nieobsługiwaną budowę (za dużo części).';
    for (var k = 0; k < ile; k++) {
      if (p + 46 > n || dv.getUint32(p, true) !== 0x02014b50) return 'To nie jest prawidłowy plik DOCX.';
      suma += dv.getUint32(p + 24, true);
      if (suma > DOCX_MAX_ROZP) return 'Plik DOCX po rozpakowaniu jest za duży (ponad 60 MB).';
      p += 46 + dv.getUint16(p + 28, true) + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
    }
    return '';
  }

  // ---------------- mammoth HTML -> template markup ----------------
  var ENC = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  function dekoduj(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (m, e) {
      if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
      return Object.prototype.hasOwnProperty.call(ENC, e.toLowerCase()) ? ENC[e.toLowerCase()] : m;
    });
  }
  // blocks of the HTML in order: { tag: p|h1..h6|li, cls, glebokosc, lista: ul|ol, runy: [{ t, b }] }
  function bloki(html) {
    var out = [], listy = [], blok = null, bold = 0, re = /<(\/?)([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g, m;
    function otworz(tag, cls) {
      zamknij();
      blok = { tag: tag, cls: cls || '', glebokosc: Math.max(0, listy.length - 1), lista: listy.length ? listy[listy.length - 1] : '', runy: [] };
    }
    function zamknij() { if (blok) out.push(blok); blok = null; }
    while ((m = re.exec(html))) {
      if (m[4] != null) {
        if (!blok) otworz('p');
        blok.runy.push({ t: dekoduj(m[4]), b: bold > 0 });
        continue;
      }
      var zam = m[1] === '/', tag = m[2].toLowerCase(), cls = (/class="([^"]*)"/.exec(m[3]) || [])[1];
      if (tag === 'strong' || tag === 'b') { bold += zam ? -1 : 1; if (bold < 0) bold = 0; }
      else if (tag === 'br') { if (blok) blok.runy.push({ t: '\n', b: false }); }
      else if (tag === 'ul' || tag === 'ol') { if (zam) { zamknij(); listy.pop(); } else { zamknij(); listy.push(tag); } }
      else if (/^(p|h[1-6]|li)$/.test(tag)) { if (zam) zamknij(); else otworz(tag, cls); }
      else if (/^(td|th|tr|table)$/.test(tag)) zamknij();
    }
    zamknij();
    return out;
  }
  // runs -> text with **bold**; spaces at the edge of a bold run are moved outside the markers
  function zRunow(runy) {
    var s = '';
    runy.forEach(function (r) {
      if (!r.b || !r.t.trim()) { s += r.t; return; }
      var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(r.t);
      s += m[1] + '**' + m[2] + '**' + m[3];
    });
    // "**a****b**" -> "**ab**"
    return s.replace(/\*\*\*\*/g, '');
  }
  function bezGwiazdek(s) { return s.replace(/\*\*/g, ''); }
  function caleBold(s) { var t = s.trim(); return /^\*\*[^*]+\*\*[.:]?$/.test(t); }
  function scisnij(s) { return s.replace(/[\t  ]+/g, ' ').trim(); }
  var SIG2 = /^\s*([.…_]{5,})[\t  ]{2,}([.…_]{5,})[\t  ]*(.*)$/;
  var SIG1 = /^([\t  ]*)([.…_]{8,})[\t  ]*$/;
  // a caption under signature lines: short, no blanks, no sentence
  function podpisPodpisu(s) {
    var t = scisnij(bezGwiazdek(s));
    if (!t || t.length > 60 || new RegExp(LUKA).test(t) || /[;]/.test(t)) return null;
    return t;
  }
  function htmlNaWzor(html) {
    var linie = [], pierwszy = true;
    // 1. blocks -> raw lines (whitespace kept for the signature pass)
    var surowe = [];
    bloki(html).forEach(function (b) {
      var tekst = zRunow(b.runy), centr = false, prawo = false, nr = '', lista = b.lista, gl = b.glebokosc, tag = b.tag;
      tekst = tekst.replace(new RegExp(M0 + '([^' + M1 + ']*)' + M1, 'g'), function (x, k) {
        if (/^[^NB]*C/.test(k)) centr = true;
        if (/^[^NB]*R/.test(k)) prawo = true;
        var n = /N(\d+):([^;]+);/.exec(k), p = /B(\d+);/.exec(k);
        if (n) nr = n[2];
        // a numbered paragraph mammoth did not put in a list (a heading style with numbering): a point all the same
        if ((n || p) && tag !== 'li') { tag = 'li'; lista = n ? 'ol' : 'ul'; gl = +(n ? n[1] : p[1]); }
        return '';
      }).replace(/\*\*\s*\*\*/g, ' ').replace(/\*\*\*\*/g, '');
      var czesci = tekst.split('\n');
      // a leading <br> inside the paragraph only moves the text down
      while (czesci.length > 1 && !bezGwiazdek(czesci[0]).trim()) czesci.shift();
      czesci.forEach(function (c, i) {
        surowe.push({ tag: i === 0 ? tag : 'p', lista: i === 0 ? lista : '', glebokosc: gl, nr: i === 0 ? nr : '', centr: centr, prawo: prawo, tekst: c, cont: i > 0 && tag === 'li' });
      });
    });
    // 2. lines -> markup
    for (var i = 0; i < surowe.length; i++) {
      var r = surowe[i], t = r.tekst, plain = bezGwiazdek(t);
      if (!plain.trim()) { linie.push(''); continue; }
      var s2 = SIG2.exec(plain);
      if (s2 && r.tag === 'p') {
        var capt = s2[3], nast = surowe[i + 1];
        if (!capt.trim() && nast && podpisPodpisu(nast.tekst)) { capt = bezGwiazdek(nast.tekst); i++; }
        var cz = bezGwiazdek(capt).trim().split(/[\t  ]{2,}/).map(function (x) { return x.trim().replace(/^\((.*)\)$/, '$1'); }).filter(Boolean);
        linie.push(cz.length === 2 ? '[podpisy: ' + cz[0] + ' | ' + cz[1] + ']' : '[podpisy]');
        continue;
      }
      var s1 = SIG1.exec(plain);
      if (s1 && r.tag === 'p') {
        var j = i + 1;
        while (j < surowe.length && !bezGwiazdek(surowe[j].tekst).trim()) j++;
        var cap1 = j < surowe.length ? podpisPodpisu(surowe[j].tekst) : null;
        var prawy = r.prawo || s1[1].replace(/\t/g, '        ').length >= 20;
        if (cap1) i = j;
        cap1 = cap1 ? cap1.replace(/^\((.*)\)$/, '$1') : '';
        linie.push('[podpis' + (prawy ? ' prawy' : '') + (cap1 ? ': ' + cap1 : '') + ']');
        continue;
      }
      var tx = scisnij(t).replace(/^\*\*\s+/, '**');
      var lvl = r.glebokosc;
      if (r.tag === 'li') {
        var pre = new Array(lvl + 1).join('  ');
        linie.push(pre + (r.lista === 'ol' ? (r.nr || '1.') + ' ' : '- ') + tx);
      } else if (r.cont) {
        linie.push(new Array(lvl + 2).join('  ') + tx);
      } else if ((/^h[1-6]$/.test(r.tag) && (caleBold(tx) || (scisnij(plain).length <= 70 && !/[,;:.]$/.test(plain.trim())))) ||
          ((r.centr || /^(§|za[łl][aą]cznik\s+nr)/i.test(plain.trim())) && caleBold(tx))) {
        var h = scisnij(plain);
        var zal = /^za[łl][aą]cznik(i)?\s+(nr|numer)\b/i.test(h);
        if (zal && !pierwszy) linie.push('[nowa strona]');
        if (r.tag === 'h1' || zal || pierwszy) linie.push('# ' + h);
        else if (r.tag === 'h2' || r.centr || /^§/.test(h)) linie.push('## ' + h);
        else linie.push('### ' + h);
      } else if (r.centr) linie.push('^ ' + tx);
      else if (/^[•●▪◦○■]\s*/.test(plain.trim())) linie.push('- ' + tx.replace(/^(\*\*)?[•●▪◦○■]\s*/, '$1'));
      else linie.push(tx);
      pierwszy = false;
    }
    // 3. tidy: no blank lines at the ends or twice in a row, none right after a heading or before a page break
    var out = [];
    linie.forEach(function (l) {
      if (l === '' && (!out.length || out[out.length - 1] === '' || /^#/.test(out[out.length - 1]))) return;
      if (l === '[nowa strona]' && out[out.length - 1] === '') out.pop();
      out.push(l);
    });
    while (out.length && out[out.length - 1] === '') out.pop();
    return out.join('\n');
  }

  // ---------------- Proposing fields for the usual blanks ----------------
  var L = LUKA;
  var REGULY = [
    // name: "Panią/Panem ……" (bold markers of the original may wrap it)
    { pole: 'imie_nazwisko', re: new RegExp('(Pani[ąa]?\\/Pan(?:em)?|Pan(?:em)?\\/Pani[ąa]?)(\\*\\*)?\\s*' + L, 'gi'), na: '$1$2 {{imie_nazwisko}}' },
    { pole: 'imie_nazwisko', re: new RegExp('(imi[ęe] i nazwisko:?)\\s*' + L, 'gi'), na: '$1 {{imie_nazwisko}}' },
    { pole: 'dokument', re: new RegExp('(seria i (?:nr|numer)\\.?:?)\\s*' + L, 'gi'), na: '$1 {{dokument}}' },
    // "zamieszkały/-a przy ul. ……" -> the address with its own "ul." (adres_ul adds it when the street has none)
    { pole: 'adres_ul', re: new RegExp('(zamieszka[łl]\\S*\\s+przy)\\s+(?:ul\\.\\s*)?' + L, 'gi'), na: '$1 {{adres_ul}}' },
    { pole: 'adres', re: new RegExp('(zamieszka[łl]\\S*:?)\\s*' + L, 'gi'), na: '$1 {{adres}}' },
    { pole: 'pesel', re: new RegExp('(PESEL:?)\\s*' + L, 'gi'), na: '$1 {{pesel}}' },
    { pole: 'numer', re: new RegExp('\\b(numer|nr)\\s*' + L, 'gi'), na: '$1 {{numer}}' },
    { pole: 'data_zawarcia', re: new RegExp('\\b(z dnia)\\s*' + L, 'gi'), na: '$1 {{data_zawarcia}}' },
    { pole: 'telefon', re: new RegExp('(tel(?:efon|\\.)(?: kontaktowy)?:?)\\s*' + L, 'gi'), na: '$1 {{telefon}}' },
    { pole: 'email', re: new RegExp('(e-?mail:?)\\s*' + L, 'gi'), na: '$1 {{email}}' },
    // the contract's own period: "zawarta na czas od …… r. do …… r."
    { pole: 'data_od', re: new RegExp('(na czas\\s+od)\\s*' + L + '\\s*(?:r\\.)?\\s*(do)\\s*' + L + '\\s*(?:r\\.)?', 'gi'), na: '$1 {{data_od}} r. $2 {{data_do}} r.' },
  ];
  /** Puts {{fields}} in place of the usual blanks. -> { tekst, zmiany: [{ pole, ile }] } */
  function zaproponujPola(tekst) {
    var ile = {};
    var linie = String(tekst || '').split('\n').map(function (l) {
      if (/^\s*\[/.test(l)) return l;
      REGULY.forEach(function (r) {
        l = l.replace(r.re, function () {
          ile[r.pole] = (ile[r.pole] || 0) + 1;
          var a = arguments, s = r.na;
          return s.replace(/\$(\d)/g, function (x, n) { return a[+n] == null ? '' : a[+n]; });
        });
      });
      return l;
    });
    return { tekst: linie.join('\n'), zmiany: Object.keys(ile).map(function (k) { return { pole: k, ile: ile[k] }; }) };
  }

  // ---------------- Checks before generating ----------------
  /** -> { nieznane: ['pole'], luki: ['…fragment…'] } — unknown {{fields}} and blanks nobody fills */
  function sprawdz(tekst) {
    var nieznane = [], luki = [];
    String(tekst || '').split('\n').forEach(function (l) {
      if (/^\s*\[(podpis|nowa strona)/i.test(l)) return;
      l.replace(/\{\{\s*([^}]*?)\s*\}\}/g, function (m, k) {
        var n = k.toLowerCase();
        if (POLA.indexOf(n) < 0 && nieznane.indexOf(k) < 0) nieznane.push(k);
        return m;
      });
      var bez = l.replace(/\{\{[^}]*\}\}/g, ' ');
      var m;
      LUKA_RE.lastIndex = 0;
      while ((m = LUKA_RE.exec(bez))) {
        var a = Math.max(0, m.index - 30), z = Math.min(bez.length, m.index + m[0].length + 10);
        luki.push(bezGwiazdek((a > 0 ? '…' : '') + bez.slice(a, m.index).trimStart() + '____' + bez.slice(m.index + m[0].length, z)).trim());
      }
    });
    return { nieznane: nieznane, luki: luki };
  }
  /** The fixed wage written in the template: '31,40' / '43' / 'minimalna' / '' */
  function wykryjStawke(tekst) {
    var t = bezGwiazdek(String(tekst || ''));
    var m = /(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:PLN|zł|złotych)\s*brutto\s*(?:za\s*(?:każdą\s*|jedną\s*|1\s*)?godzin|\/\s*(?:h|godz))/i.exec(t);
    if (m) return m[1].replace('.', ',');
    if (/wynagrodzeni\w*\s+w\s+wysokości\s+minimaln\w+\s+stawki\s+godzinowej/i.test(t)) return 'minimalna';
    return '';
  }
  function liczba(s) { var n = parseFloat(String(s || '').replace(/\s/g, '').replace(',', '.')); return n > 0 ? n : NaN; }
  /** A wage typed in the submission against the template's fixed one -> message, or '' when they agree */
  function konfliktStawki(wzor, stawka, minimalna) {
    var w = String(wzor || '').trim();
    if (!w) return '';
    if (w === 'minimalna') {
      return !minimalna && liczba(stawka) > 0 ? 'Wzór przewiduje minimalną stawkę godzinową, a w danych jest stawka ' + stawka + ' zł.' : '';
    }
    if (minimalna) return 'Wzór ma stałą stawkę ' + w + ' zł, a w danych zaznaczono minimalne wynagrodzenie.';
    var a = liczba(w), b = liczba(stawka);
    if (!(b > 0) || Math.abs(a - b) < 0.005) return '';
    return 'Wzór ma stałą stawkę ' + w + ' zł brutto, a w danych jest ' + stawka + ' zł — w umowie zostanie stawka ze wzoru.';
  }

  // ---------------- Picking the template for a position ----------------
  function normalizuj(s) {
    return String(s || '').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function zawieraSlowa(cale, czesc) { return !!czesc && (' ' + cale + ' ').indexOf(' ' + czesc + ' ') >= 0; }
  /** The firm's contract template for a position (u_stanowisko): a name or keyword equal to it, then one inside it,
   *  then the position inside a name; otherwise the default one; otherwise null (the TD standard). */
  function dopasuj(wzory, stanowisko) {
    var umowy = (wzory || []).filter(function (w) { return (w.rodzaj || 'umowa') === 'umowa'; });
    var s = normalizuj(stanowisko), naj = null, wynik = 0;
    if (s) umowy.forEach(function (w) {
      [w.nazwa].concat(w.slowa || []).map(normalizuj).filter(Boolean).forEach(function (k) {
        var p = k === s ? 3 + k.length / 1000 : zawieraSlowa(s, k) ? 2 + k.length / 1000 : zawieraSlowa(k, s) ? 1 : 0;
        if (p > wynik) { wynik = p; naj = w; }
      });
    });
    return naj || umowy.filter(function (w) { return w.domyslny; })[0] || null;
  }
  /** "UZ_KIEROWNIK_restauracji.docx" -> "Kierownik restauracji" */
  function nazwaZPliku(plik) {
    var n = String(plik || '').replace(/\.[^.]+$/, '').replace(/^(UZ|UOP|UMOWA|ZAL|ZALACZNIK)[_\s-]+/i, '').replace(/[_]+/g, ' ').trim();
    return n ? n.charAt(0).toUpperCase() + n.slice(1).toLowerCase() : '';
  }

  // ---------------- Rendering helpers ----------------
  /** One template line -> { typ, ... } (the PDF renderer in umowa-zlecenie.js draws it) */
  function parsujLinie(raw) {
    var poziom = Math.floor(((/^ */.exec(raw) || [''])[0]).length / 2), line = String(raw).trim(), m;
    if (!line) return { typ: 'odstep' };
    if ((m = /^\[podpisy(?:\s*:\s*([^|\]]*?)\s*\|\s*([^\]]*?))?\s*\]$/i.exec(line))) return { typ: 'podpisy', lewy: m[1] || '', prawy: m[2] || '' };
    if ((m = /^\[podpis(\s+prawy)?(?:\s*:\s*([^\]]*?))?\s*\]$/i.exec(line))) return { typ: 'podpis', prawy: !!m[1], podpis: m[2] || '' };
    if (/^\[nowa strona\]$/i.test(line)) return { typ: 'strona' };
    if ((m = /^#\s+(.*)$/.exec(line))) return { typ: 'tytul', tekst: m[1] };
    if ((m = /^##\s+(.*)$/.exec(line))) return { typ: 'naglowek', tekst: m[1] };
    if ((m = /^###\s+(.*)$/.exec(line))) return { typ: 'naglowek3', tekst: m[1] };
    if ((m = /^\^\s+(.*)$/.exec(line))) return { typ: 'srodek', tekst: m[1] };
    if ((m = /^[-•]\s+(.*)$/.exec(line))) return { typ: 'kropka', tekst: m[1], poziom: poziom };
    if (/^(\d+[.)]|[a-z][.)]|[ivx]+\.|–)\s/.test(line)) return { typ: 'punkt', tekst: line, poziom: poziom };
    return { typ: 'akapit', tekst: line, poziom: poziom };
  }
  // a bold part: "**" + text that neither starts nor ends with a space + "**"; a lone "**" stays as it is
  // (the standard umowa o pracę has footnote marks "*", "**", "***")
  var BOLD = /\*\*(?=\S)([\s\S]*?\S)\*\*/g;
  function maPogrubienie(s) { BOLD.lastIndex = 0; return BOLD.test(String(s)); }
  function bezPogrubien(s) { return String(s).replace(BOLD, '$1'); }
  /** "a **b** c" -> [{ t: 'a ', b: false }, { t: 'b', b: true }, { t: ' c', b: false }] */
  function pogrubienia(s) {
    var out = [], str = String(s), od = 0, m;
    BOLD.lastIndex = 0;
    while ((m = BOLD.exec(str))) {
      if (m.index > od) out.push({ t: str.slice(od, m.index), b: false });
      out.push({ t: m[1], b: true });
      od = m.index + m[0].length;
    }
    if (od < str.length) out.push({ t: str.slice(od), b: false });
    return out;
  }

  // ---- client uploads waiting in the editor (zrodlo 'klient', status 'do_przygotowania') ----
  /** The stored original's kind from its path ("<nip>/<id>.pdf"): 'docx' / 'doc' / 'pdf' / '' */
  function plikRodzaj(path) { var m = /\.(docx|doc|pdf)$/i.exec(String(path || '')); return m ? m[1].toLowerCase() : ''; }
  function nazwaTypu(typ) { return typ === 'praca' ? 'umowa o pracę' : 'umowa zlecenia'; }
  /** One line of the editor's list: kind, name, contract type, and whether it waits for the office */
  function etykietaWzoru(w) {
    return (w.rodzaj === 'zalacznik' ? 'Załącznik: ' : 'Umowa: ') + w.nazwa + ' · ' + nazwaTypu(w.typ)
      + (w.status === 'do_przygotowania' ? ' — od klienta, do przygotowania' : '');
  }
  /** The firm's client templates waiting for the office, of every contract type -> '' or a sentence */
  function opisCzekajacych(lista) {
    var cz = (lista || []).filter(function (w) { return w.status === 'do_przygotowania'; });
    if (!cz.length) return '';
    return 'Wzory od klienta do przygotowania: ' + cz.length + ' — ' + cz.map(function (w) {
      return '„' + w.nazwa + '” (' + (w.rodzaj === 'zalacznik' ? 'załącznik' : 'umowa') + ', ' + nazwaTypu(w.typ) + ')';
    }).join(', ') + '; otwórz „Wzory firmy…”.';
  }
  /** What to confirm before a client's template comes into use: unknown fields, blanks, no field at all */
  function uwagiAktywacji(tekst) {
    var s = sprawdz(tekst), out = [];
    if (!/\{\{\s*[^}]*?\s*\}\}/.test(String(tekst || ''))) out.push('wzór nie ma żadnego pola {{…}} — dane pracownika nie zostaną wstawione');
    if (s.nieznane.length) out.push('nieznane pola: ' + s.nieznane.map(function (k) { return '{{' + k + '}}'; }).join(', '));
    if (s.luki.length) out.push(s.luki.length + ' niewypełnione miejsce(a), np. „' + s.luki[0] + '”');
    return out;
  }

  var api = {
    POLA: POLA, mammothOpcje: mammothOpcje, docxZaDuzy: docxZaDuzy, htmlNaWzor: htmlNaWzor, zaproponujPola: zaproponujPola, sprawdz: sprawdz,
    wykryjStawke: wykryjStawke, konfliktStawki: konfliktStawki, normalizuj: normalizuj, dopasuj: dopasuj,
    plikRodzaj: plikRodzaj, nazwaTypu: nazwaTypu, etykietaWzoru: etykietaWzoru, opisCzekajacych: opisCzekajacych, uwagiAktywacji: uwagiAktywacji,
    nazwaZPliku: nazwaZPliku, parsujLinie: parsujLinie, pogrubienia: pogrubienia, maPogrubienie: maPogrubienie, bezPogrubien: bezPogrubien,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KlientWzory = api;
})(typeof window !== 'undefined' ? window : globalThis);
