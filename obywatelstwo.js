/* Citizenship typed as free text ("polskie", "Polska", "PL", "ukraińskie"…) -> does the rules for
   foreigners apply. One place for the public form and the Kadry pages (the tasks function keeps a copy:
   supabase/functions/zadania/index.ts).
   Residence and work documents and the foreigner's duties do not concern a Polish citizen (not a
   foreigner: art. 2 pkt 1 ustawy z 20 marca 2025 r. o warunkach dopuszczalności powierzania pracy
   cudzoziemcom, Dz.U. 2025 poz. 621) nor citizens of the EU / EEA / Switzerland (art. 1 ust. 4 pkt 6,
   art. 3 ust. 1 pkt 4, art. 4 ust. 5 of that act). */
(function () {
  'use strict';
  var BEZ = /^(pl$|pol|niem|franc|wlos|hiszp|portug|holend|niderl|belg|luksemb|austriac|irland|dun|szwed|fin|eston|lotew|lotw|litew|czes|slowac|slowen|wegier|rumun|bulgar|chorwac|grec|cypr|malt|island|norwe|liechtenst|lichtenszt|szwajcar)/;
  function norm(t) {
    var o = String(t == null ? '' : t).trim().toLowerCase().replace(/ł/g, 'l');
    try { o = o.normalize('NFD').replace(/[̀-ͯ]/g, ''); } catch (e) { /* old browser: Polish letters stay */ }
    return o;
  }
  window.Obywatelstwo = {
    // Poland, EU, EEA, Switzerland: no residence / work documents
    bezPobytu: function (t) { return BEZ.test(norm(t)); },
    // a citizenship is given and the rules for foreigners apply to it
    cudzoziemiec: function (t) { var o = norm(t); return !!o && !BEZ.test(o); },
    ukraina: function (t) { return /^(ukr|ua$)/.test(norm(t)); },
    // the usual answers, as staff type them on a card (a pick list for Do uzupełnienia; any other text is still valid)
    LISTA: ['ukraińskie', 'polskie', 'białoruskie', 'gruzińskie', 'mołdawskie', 'tadżyckie', 'uzbeckie', 'kazachskie', 'kirgiskie', 'azerbejdżańskie',
      'armeńskie', 'rosyjskie', 'turkmeńskie', 'indyjskie', 'nepalskie', 'bangladeskie', 'filipińskie', 'indonezyjskie', 'kolumbijskie', 'wenezuelskie',
      'litewskie', 'łotewskie', 'estońskie', 'czeskie', 'słowackie', 'rumuńskie', 'bułgarskie', 'niemieckie'],
  };
})();
