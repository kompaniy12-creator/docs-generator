/* Client profile inside Telegram (Mini App). Opened from the office's notification bot; signs in with the
   data Telegram signs for the page (action login_tg of the `klient` function) and shows the client's own
   firm: what needs attention, workers, accounting, requests to the office, the firm's data.
   Nothing is decided here: what a client may see is filtered by the function, this file only shows it.
   Texts: three languages (ru / uk / pl); legal terms and names of documents stay Polish. */
(function () {
  'use strict';
  var FN = 'https://dpfxwkxpzqqjtmgqwozw.supabase.co/functions/v1/klient';
  var ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRwZnh3a3hwenFxanRtZ3F3b3p3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzMyNTQxODksImV4cCI6MjA4ODgzMDE4OX0.sUFX90FKNuxM7u8ftOlDKdf1iD4gsfq2T3S0FDzRdC0';
  var FORM = 'https://docgenerator.td-group.pl/formularz-pracownika.html';
  var LKEY = 'tdcg_tg_jezyk';
  var tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return (s == null ? '' : String(s)).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function dm(iso) { var p = (iso || '').slice(0, 10).split('-'); return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : ''; }
  function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function daysLeft(i) { var t = new Date(); t.setHours(0, 0, 0, 0); return Math.round((new Date(i + 'T00:00:00') - t) / 86400000); }
  function money(n, cur) { return Number(n).toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + (cur || 'PLN'); }
  function iban(s) { return String(s || '').replace(/\s/g, '').replace(/(.{2})(.{4})(.{4})(.{4})(.{4})(.{4})(.{4})/, '$1 $2 $3 $4 $5 $6 $7'); }

  // ---------------- texts ----------------
  var L = {
    ru: {
      loading: 'Загружаем…', notg_t: 'Откройте из Telegram', notg_p: 'Это приложение работает только внутри бота TD Consulting Group.',
      wait_t: 'Доступ ждёт подтверждения', wait_p: 'Бюро подтвердит, что вы владелец или директор фирмы, и приложение откроется. Обычно это занимает один рабочий день.',
      none_t: 'Нет доступа', none_p: 'Подпишитесь на бота кнопкой «Подписаться» в рабочей группе вашей фирмы. После подтверждения бюро здесь появятся данные фирмы.',
      sig_t: 'Не удалось войти', sig_p: 'Закройте приложение и откройте его заново из бота.', err_t: 'Что-то пошло не так', retry: 'Повторить',
      net: 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.', scope_k: 'Бюро не ведёт кадры этой фирмы.', scope_a: 'Бюро не ведёт бухгалтерию этой фирмы.',
      t_home: 'Главная', t_workers: 'Работники', t_books: 'Бухгалтерия', t_req: 'Заявки', t_firm: 'Фирма',
      attention: 'Требует внимания', all_good: 'Сейчас от вас ничего не требуется.', numbers: 'Работники', n_emp: 'работают', n_prog: 'в оформлении', n_check: 'на проверке',
      to_sign: 'Документы ждут вашей подписи: {n}', open_req: 'Открытые заявки: {n}', from_you: 'Ждём от вас',
      exp_in: 'через {n} дн.', exp_today: 'сегодня', exp_ago: 'просрочено {n} дн.', until: 'до {d}',
      d_umowa: 'договор', d_karta_pobytu: 'karta pobytu', d_zezwolenie: 'разрешение на работу', d_paszport: 'паспорт', d_badania: 'медосмотр',
      deadlines: 'Ближайшие сроки', dl_docs: 'Документы за {m} — в бюро', dl_zus: 'ZUS за {m}', dl_pit: 'PIT за {m}', dl_cit: 'CIT и PIT-4 за {m}', dl_vat: 'VAT и JPK_V7 за {m}',
      actions: 'Действия', a_hire: 'Передать нового работника', a_task_a: 'Задача бухгалтеру', a_task_k: 'Вопрос кадровику', a_docs: 'Передать документы',
      w_now: 'Работают', w_prog: 'Оформляются', w_old: 'Архив', w_none: 'Здесь пока никого нет.', w_check: 'На проверке у бюро заявок: {n}. Они появятся в списке после проверки.',
      w_from: 'с {d}', w_contract: 'Договор', w_pos: 'Должность', w_kind: 'Вид договора', w_start: 'Начало', w_end: 'Окончание', w_open: 'бессрочно', w_time: 'Ставка занятости', w_rate: 'Оплата',
      w_min: 'минимальная', w_hours: 'Часы', w_place: 'Место работы', w_person: 'Данные', w_birth: 'Дата рождения', w_cit: 'Гражданство', w_phone: 'Телефон', w_mail: 'E-mail', w_addr: 'Адрес',
      w_pesel: 'PESEL', w_doc: 'Документ', w_acc: 'Счёт', show: 'Показать', hidden: '•••• скрыто', w_terms: 'Сроки документов', w_stage: 'Этап',
      w_change: 'Сообщить об изменении', w_fire: 'Сообщить об увольнении', back: 'Назад',
      b_who: 'Кто ведёт', b_acc: 'Бухгалтер', b_hr: 'Кадровик', b_form: 'Форма', b_tax: 'Налогообложение', b_pay: 'Счета для платежей', b_micro: 'Налоговый микросчёт', b_zus: 'Счёт ZUS (NRS)',
      copied: 'Скопировано', b_months: 'Закрытие месяцев', b_months_none: 'Бухгалтер ещё не отмечал закрытие месяцев.', b_legend: 'Документы получены · проведено · декларации поданы · месяц закрыт',
      b_inv: 'Счета бюро', b_inv_na: 'Данные по счетам обновляются. Актуальную сумму подскажет бухгалтер.', b_inv_none: 'Неоплаченных счетов нет.', b_due: 'К оплате', b_over: 'Просрочено', b_paid: 'оплачен', b_open: 'к оплате до {d}', b_late: 'просрочен с {d}',
      b_soon: 'Суммы налогов и ZUS за месяц, оборот и лимиты появятся здесь после подключения данных бухгалтерии.',
      r_new: 'Новая заявка', r_none: 'Заявок пока нет. Здесь можно передать задачу бухгалтеру или кадровику и видеть ответ.', r_st_przyjete: 'принята', r_st_w_toku: 'в работе', r_st_zalatwione: 'выполнена',
      r_cat: 'Кому', c_ksiegowosc: 'Бухгалтеру', c_kadry: 'Кадровику', c_inne: 'Другое', r_subj: 'Тема', r_text: 'Что нужно сделать', r_files: 'Прикрепить файлы (PDF, JPG, PNG — до 3, до 15 МБ)',
      r_send: 'Отправить', r_sent: 'Заявка отправлена. Ответ появится здесь, в разделе «Заявки».', r_reply: 'Ответ бюро', r_about: 'Работник', r_need: 'Заполните тему и текст заявки.',
      r_limit: 'Отправлено уже много заявок за короткое время. Попробуйте позже или позвоните в бюро.', r_big: 'Файл слишком большой — не больше 15 МБ.', r_type: 'Можно прикрепить только PDF, JPG и PNG.',
      s_fire: 'Увольнение: {w}', s_change: 'Изменение данных: {w}', s_docs: 'Документы за месяц',
      f_data: 'Данные фирмы', f_name: 'Название', f_addr: 'Адрес', f_contact: 'Контактное лицо', f_reg: 'Реестр', f_date: 'Дата регистрации', f_repr: 'Представительство', f_board: 'Управление',
      f_wrong: 'Данные неверны? Сообщите бюро', f_office: 'Бюро', f_lang: 'Язык', f_checked: 'проверено {d}',
      months: ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']
    },
    uk: {
      loading: 'Завантажуємо…', notg_t: 'Відкрийте з Telegram', notg_p: 'Цей застосунок працює лише всередині бота TD Consulting Group.',
      wait_t: 'Доступ очікує підтвердження', wait_p: 'Бюро підтвердить, що ви власник або директор фірми, і застосунок відкриється. Зазвичай це займає один робочий день.',
      none_t: 'Немає доступу', none_p: 'Підпишіться на бота кнопкою «Підписатися» в робочій групі вашої фірми. Після підтвердження бюро тут з’являться дані фірми.',
      sig_t: 'Не вдалося увійти', sig_p: 'Закрийте застосунок і відкрийте його знову з бота.', err_t: 'Щось пішло не так', retry: 'Повторити',
      net: 'Немає зв’язку із сервером. Перевірте інтернет і спробуйте ще раз.', scope_k: 'Бюро не веде кадри цієї фірми.', scope_a: 'Бюро не веде бухгалтерію цієї фірми.',
      t_home: 'Головна', t_workers: 'Працівники', t_books: 'Бухгалтерія', t_req: 'Заявки', t_firm: 'Фірма',
      attention: 'Потребує уваги', all_good: 'Зараз від вас нічого не потрібно.', numbers: 'Працівники', n_emp: 'працюють', n_prog: 'оформлюються', n_check: 'на перевірці',
      to_sign: 'Документи чекають вашого підпису: {n}', open_req: 'Відкриті заявки: {n}', from_you: 'Чекаємо від вас',
      exp_in: 'через {n} дн.', exp_today: 'сьогодні', exp_ago: 'прострочено {n} дн.', until: 'до {d}',
      d_umowa: 'договір', d_karta_pobytu: 'karta pobytu', d_zezwolenie: 'дозвіл на роботу', d_paszport: 'паспорт', d_badania: 'медогляд',
      deadlines: 'Найближчі терміни', dl_docs: 'Документи за {m} — у бюро', dl_zus: 'ZUS за {m}', dl_pit: 'PIT за {m}', dl_cit: 'CIT і PIT-4 за {m}', dl_vat: 'VAT і JPK_V7 за {m}',
      actions: 'Дії', a_hire: 'Передати нового працівника', a_task_a: 'Завдання бухгалтеру', a_task_k: 'Питання кадровику', a_docs: 'Передати документи',
      w_now: 'Працюють', w_prog: 'Оформлюються', w_old: 'Архів', w_none: 'Тут поки нікого немає.', w_check: 'На перевірці в бюро заявок: {n}. Вони з’являться у списку після перевірки.',
      w_from: 'з {d}', w_contract: 'Договір', w_pos: 'Посада', w_kind: 'Вид договору', w_start: 'Початок', w_end: 'Закінчення', w_open: 'безстроково', w_time: 'Ставка зайнятості', w_rate: 'Оплата',
      w_min: 'мінімальна', w_hours: 'Години', w_place: 'Місце роботи', w_person: 'Дані', w_birth: 'Дата народження', w_cit: 'Громадянство', w_phone: 'Телефон', w_mail: 'E-mail', w_addr: 'Адреса',
      w_pesel: 'PESEL', w_doc: 'Документ', w_acc: 'Рахунок', show: 'Показати', hidden: '•••• приховано', w_terms: 'Терміни документів', w_stage: 'Етап',
      w_change: 'Повідомити про зміну', w_fire: 'Повідомити про звільнення', back: 'Назад',
      b_who: 'Хто веде', b_acc: 'Бухгалтер', b_hr: 'Кадровик', b_form: 'Форма', b_tax: 'Оподаткування', b_pay: 'Рахунки для платежів', b_micro: 'Податковий мікрорахунок', b_zus: 'Рахунок ZUS (NRS)',
      copied: 'Скопійовано', b_months: 'Закриття місяців', b_months_none: 'Бухгалтер ще не позначав закриття місяців.', b_legend: 'Документи отримано · проведено · декларації подано · місяць закрито',
      b_inv: 'Рахунки бюро', b_inv_na: 'Дані щодо рахунків оновлюються. Актуальну суму підкаже бухгалтер.', b_inv_none: 'Неоплачених рахунків немає.', b_due: 'До сплати', b_over: 'Прострочено', b_paid: 'сплачено', b_open: 'до сплати до {d}', b_late: 'прострочено з {d}',
      b_soon: 'Суми податків і ZUS за місяць, оборот і ліміти з’являться тут після підключення даних бухгалтерії.',
      r_new: 'Нова заявка', r_none: 'Заявок поки немає. Тут можна передати завдання бухгалтеру або кадровику й бачити відповідь.', r_st_przyjete: 'прийнята', r_st_w_toku: 'в роботі', r_st_zalatwione: 'виконана',
      r_cat: 'Кому', c_ksiegowosc: 'Бухгалтеру', c_kadry: 'Кадровику', c_inne: 'Інше', r_subj: 'Тема', r_text: 'Що потрібно зробити', r_files: 'Додати файли (PDF, JPG, PNG — до 3, до 15 МБ)',
      r_send: 'Надіслати', r_sent: 'Заявку надіслано. Відповідь з’явиться тут, у розділі «Заявки».', r_reply: 'Відповідь бюро', r_about: 'Працівник', r_need: 'Заповніть тему і текст заявки.',
      r_limit: 'Надіслано вже багато заявок за короткий час. Спробуйте пізніше або зателефонуйте до бюро.', r_big: 'Файл завеликий — не більше 15 МБ.', r_type: 'Можна додати лише PDF, JPG і PNG.',
      s_fire: 'Звільнення: {w}', s_change: 'Зміна даних: {w}', s_docs: 'Документи за місяць',
      f_data: 'Дані фірми', f_name: 'Назва', f_addr: 'Адреса', f_contact: 'Контактна особа', f_reg: 'Реєстр', f_date: 'Дата реєстрації', f_repr: 'Представництво', f_board: 'Управління',
      f_wrong: 'Дані неправильні? Повідомте бюро', f_office: 'Бюро', f_lang: 'Мова', f_checked: 'перевірено {d}',
      months: ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень', 'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень']
    },
    pl: {
      loading: 'Wczytujemy…', notg_t: 'Otwórz z Telegrama', notg_p: 'Ta aplikacja działa tylko w bocie TD Consulting Group.',
      wait_t: 'Dostęp czeka na potwierdzenie', wait_p: 'Biuro potwierdzi, że jesteś właścicielem lub dyrektorem firmy, i aplikacja się otworzy. Zwykle trwa to jeden dzień roboczy.',
      none_t: 'Brak dostępu', none_p: 'Zapisz się w bocie przyciskiem „Subskrybuj” na grupie roboczej swojej firmy. Po potwierdzeniu przez biuro pojawią się tu dane firmy.',
      sig_t: 'Nie udało się zalogować', sig_p: 'Zamknij aplikację i otwórz ją ponownie z bota.', err_t: 'Coś poszło nie tak', retry: 'Spróbuj ponownie',
      net: 'Brak połączenia z serwerem. Sprawdź internet i spróbuj ponownie.', scope_k: 'Biuro nie prowadzi kadr tej firmy.', scope_a: 'Biuro nie prowadzi księgowości tej firmy.',
      t_home: 'Start', t_workers: 'Pracownicy', t_books: 'Księgowość', t_req: 'Zgłoszenia', t_firm: 'Firma',
      attention: 'Wymaga uwagi', all_good: 'Teraz nic nie jest od Ciebie potrzebne.', numbers: 'Pracownicy', n_emp: 'zatrudnieni', n_prog: 'w trakcie', n_check: 'w weryfikacji',
      to_sign: 'Dokumenty czekają na Twój podpis: {n}', open_req: 'Otwarte zgłoszenia: {n}', from_you: 'Czekamy na',
      exp_in: 'za {n} dni', exp_today: 'dzisiaj', exp_ago: '{n} dni po terminie', until: 'do {d}',
      d_umowa: 'umowa', d_karta_pobytu: 'karta pobytu', d_zezwolenie: 'zezwolenie na pracę', d_paszport: 'paszport', d_badania: 'badania lekarskie',
      deadlines: 'Najbliższe terminy', dl_docs: 'Dokumenty za {m} — do biura', dl_zus: 'ZUS za {m}', dl_pit: 'PIT za {m}', dl_cit: 'CIT i PIT-4 za {m}', dl_vat: 'VAT i JPK_V7 za {m}',
      actions: 'Działania', a_hire: 'Zgłoś nowego pracownika', a_task_a: 'Zadanie dla księgowej', a_task_k: 'Pytanie do kadr', a_docs: 'Przekaż dokumenty',
      w_now: 'Zatrudnieni', w_prog: 'W trakcie', w_old: 'Archiwum', w_none: 'Na razie nikogo tu nie ma.', w_check: 'Zgłoszenia w weryfikacji biura: {n}. Pojawią się na liście po sprawdzeniu.',
      w_from: 'od {d}', w_contract: 'Umowa', w_pos: 'Stanowisko', w_kind: 'Rodzaj umowy', w_start: 'Początek', w_end: 'Koniec', w_open: 'bezterminowo', w_time: 'Wymiar', w_rate: 'Wynagrodzenie',
      w_min: 'minimalne', w_hours: 'Godziny', w_place: 'Miejsce pracy', w_person: 'Dane', w_birth: 'Data urodzenia', w_cit: 'Obywatelstwo', w_phone: 'Telefon', w_mail: 'E-mail', w_addr: 'Adres',
      w_pesel: 'PESEL', w_doc: 'Dokument', w_acc: 'Konto', show: 'Pokaż', hidden: '•••• ukryte', w_terms: 'Terminy dokumentów', w_stage: 'Etap',
      w_change: 'Zgłoś zmianę', w_fire: 'Zgłoś zakończenie pracy', back: 'Wstecz',
      b_who: 'Kto prowadzi', b_acc: 'Księgowa', b_hr: 'Kadrowa', b_form: 'Forma', b_tax: 'Opodatkowanie', b_pay: 'Rachunki do wpłat', b_micro: 'Mikrorachunek podatkowy', b_zus: 'Rachunek ZUS (NRS)',
      copied: 'Skopiowano', b_months: 'Zamknięcie miesięcy', b_months_none: 'Księgowa nie oznaczyła jeszcze zamknięcia miesięcy.', b_legend: 'Dokumenty otrzymane · zaksięgowano · deklaracje złożone · miesiąc zamknięty',
      b_inv: 'Faktury biura', b_inv_na: 'Dane o fakturach są aktualizowane. Aktualną kwotę poda księgowa.', b_inv_none: 'Brak nieopłaconych faktur.', b_due: 'Do zapłaty', b_over: 'Po terminie', b_paid: 'opłacona', b_open: 'do zapłaty do {d}', b_late: 'po terminie od {d}',
      b_soon: 'Kwoty podatków i ZUS za miesiąc, obrót i limity pojawią się tutaj po podłączeniu danych księgowych.',
      r_new: 'Nowe zgłoszenie', r_none: 'Nie ma jeszcze zgłoszeń. Tutaj można przekazać zadanie księgowej lub kadrom i zobaczyć odpowiedź.', r_st_przyjete: 'przyjęte', r_st_w_toku: 'w toku', r_st_zalatwione: 'załatwione',
      r_cat: 'Do kogo', c_ksiegowosc: 'Księgowość', c_kadry: 'Kadry', c_inne: 'Inne', r_subj: 'Temat', r_text: 'Co trzeba zrobić', r_files: 'Dodaj pliki (PDF, JPG, PNG — do 3, do 15 MB)',
      r_send: 'Wyślij', r_sent: 'Zgłoszenie wysłane. Odpowiedź pojawi się tutaj, w zakładce „Zgłoszenia”.', r_reply: 'Odpowiedź biura', r_about: 'Pracownik', r_need: 'Wpisz temat i treść zgłoszenia.',
      r_limit: 'Wysłano już dużo zgłoszeń w krótkim czasie. Spróbuj później albo zadzwoń do biura.', r_big: 'Plik jest za duży — najwyżej 15 MB.', r_type: 'Dozwolone są tylko pliki PDF, JPG i PNG.',
      s_fire: 'Zakończenie pracy: {w}', s_change: 'Zmiana danych: {w}', s_docs: 'Dokumenty za miesiąc',
      f_data: 'Dane firmy', f_name: 'Nazwa', f_addr: 'Adres', f_contact: 'Osoba kontaktowa', f_reg: 'Rejestr', f_date: 'Data rejestracji', f_repr: 'Reprezentacja', f_board: 'Zarząd',
      f_wrong: 'Dane są błędne? Zgłoś to biuru', f_office: 'Biuro', f_lang: 'Język', f_checked: 'sprawdzono {d}',
      months: ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień']
    }
  };
  var lang = 'ru';
  function pickLang(code) { var s = String(code || '').toLowerCase(); return /^(uk|ua)/.test(s) ? 'uk' : /^pl/.test(s) ? 'pl' : /^(ru|be|kk)/.test(s) ? 'ru' : null; }
  function T(k, v) { var out = (L[lang] && L[lang][k]) || L.ru[k] || k; return v ? out.replace(/\{(\w+)\}/g, function (m, x) { return v[x] == null ? '' : v[x]; }) : out; }
  function setLang(l, save) { lang = L[l] ? l : 'ru'; document.documentElement.lang = lang; if (save) { try { localStorage.setItem(LKEY, lang); } catch (e) {} } }
  try { var saved = localStorage.getItem(LKEY); } catch (e) { saved = null; }
  setLang(saved && L[saved] ? saved : pickLang(tg && tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.language_code) || pickLang(navigator.language) || 'ru');

  // ---------------- state and server ----------------
  var token = '', firms = [], nip = '', S = null, tab = 'home', cache = {}, stack = [], wseg = 'now', relog = null;
  function haptic(kind) { try { if (tg && tg.HapticFeedback) { if (kind === 'ok' || kind === 'error') tg.HapticFeedback.notificationOccurred(kind === 'ok' ? 'success' : 'error'); else tg.HapticFeedback.selectionChanged(); } } catch (e) {} }

  async function post(body, files) {
    var init = { method: 'POST', headers: { apikey: ANON, Authorization: 'Bearer ' + ANON } };
    if (token) init.headers['x-klient-token'] = token;
    if (files && files.length) {
      var fd = new FormData();
      Object.keys(body).forEach(function (k) { if (body[k] != null) fd.append(k, String(body[k])); });
      files.forEach(function (f) { fd.append('plik', f, f.name || 'plik'); });
      init.body = fd;
    } else { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    var res;
    try { res = await fetch(FN, init); } catch (e) { var ne = new Error(T('net')); ne.net = true; throw ne; }
    var out = await res.json().catch(function () { return {}; });
    if (!res.ok) { var er = new Error(out.error || (T('err_t') + ' ' + res.status)); er.status = res.status; er.kod = out.kod; er.zakres = out.zakres; er.wyloguj = out.wyloguj; throw er; }
    return out;
  }
  async function login() {
    var out = await post({ action: 'login_tg', init_data: tg ? tg.initData : '' });
    token = out.sesja; firms = out.firmy || [];
    return out;
  }
  // the session is short: when it ends the page signs in again by itself, once, and repeats the call
  async function call(body, files) {
    try { return await post(body, files); }
    catch (e) {
      if (!e.wyloguj) throw e;
      relog = relog || login().finally(function () { relog = null; });
      await relog;
      return await post(body, files);
    }
  }
  function get(action, extra) {
    var key = action + '|' + nip + '|' + JSON.stringify(extra || {});
    if (!cache[key]) cache[key] = call(Object.assign({ action: action, nip: nip }, extra || {})).catch(function (e) { delete cache[key]; throw e; });
    return cache[key];
  }
  function fresh() { cache = {}; }

  // ---------------- shell ----------------
  var ICON = {
    home: '<path d="M4 11.5 12 4l8 7.5"/><path d="M6 10v9h12v-9"/>',
    workers: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17.5" cy="9" r="2.4"/><path d="M16.5 14.2c2.6.2 4.5 2.4 4.5 5.1"/>',
    books: '<rect x="4" y="3.5" width="16" height="17" rx="2.5"/><path d="M8 8h8M8 12h3M13 12h3M8 16h3M13 16h3"/>',
    req: '<path d="M5 5h14v10H10l-5 4z"/>',
    firm: '<path d="M4 20V6l8-2.5V20M12 9l8 2v9M4 20h16"/><path d="M7.5 9.5h1M7.5 13h1M7.5 16.5h1"/>'
  };
  var TABS = ['home', 'workers', 'books', 'req', 'firm'];
  function renderNav() {
    $('nav').innerHTML = TABS.map(function (t) {
      var n = t === 'req' && S ? S.liczby.zgloszenia_otwarte : 0;
      return '<button data-tab="' + t + '" class="' + (tab === t ? 'on' : '') + '">' + (n ? '<span class="badge">' + n + '</span>' : '') +
        '<svg viewBox="0 0 24 24">' + ICON[t] + '</svg><span>' + esc(T('t_' + t)) + '</span></button>';
    }).join('');
  }
  $('nav').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-tab]'); if (!b) return;
    haptic(); stack = []; go(b.getAttribute('data-tab'));
  });
  function header() {
    var f = firms.find(function (x) { return x.nip === nip; }) || {};
    $('firmName').textContent = f.nazwa || '';
    $('firmSub').textContent = 'NIP ' + nip;
    var sel = $('firmSel');
    sel.hidden = firms.length < 2;
    sel.innerHTML = firms.map(function (x) { return '<option value="' + esc(x.nip) + '"' + (x.nip === nip ? ' selected' : '') + '>' + esc(x.nazwa) + '</option>'; }).join('');
  }
  $('firmSel').addEventListener('change', async function () { nip = this.value; S = null; stack = []; fresh(); header(); await loadStart(); go('home'); });

  var V = $('view');
  function spinner() { V.innerHTML = '<div class="spin"></div>'; }
  function fail(e, again) {
    V.innerHTML = '<div class="empty">' + esc(e.zakres ? (tab === 'workers' ? T('scope_k') : T('scope_a')) : e.message || T('err_t')) + '</div>' +
      (e.zakres ? '' : '<button class="btn sec" id="again">' + esc(T('retry')) + '</button>');
    if ($('again')) $('again').onclick = again;
  }
  function backBtn() {
    if (!tg || !tg.BackButton) return;
    if (stack.length) tg.BackButton.show(); else tg.BackButton.hide();
  }
  if (tg && tg.BackButton) tg.BackButton.onClick(function () { haptic(); var f = stack.pop(); backBtn(); if (f) f(); else go(tab); });
  function push(backTo) { stack.push(backTo); backBtn(); window.scrollTo(0, 0); }
  function go(t) { tab = t; renderNav(); backBtn(); window.scrollTo(0, 0); ({ home: vHome, workers: vWorkers, books: vBooks, req: vReq, firm: vFirm })[t](); }

  // ---------------- deadlines ----------------
  function easter(y) { var a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451); return new Date(y, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1); }
  function dayOff(d) {
    var w = d.getDay(); if (w === 0 || w === 6) return true;
    var md = (d.getMonth() + 1) + '-' + d.getDate();
    if (['1-1', '1-6', '5-1', '5-3', '8-15', '11-1', '11-11', '12-24', '12-25', '12-26'].indexOf(md) !== -1) return true;
    var e = easter(d.getFullYear()), t = function (n) { var x = new Date(e); x.setDate(x.getDate() + n); return x.getMonth() === d.getMonth() && x.getDate() === d.getDate(); };
    return t(1) || t(60);
  }
  function shifted(y, m, day) { var d = new Date(y, m, day); while (dayOff(d)) d.setDate(d.getDate() + 1); return d; }
  // statutory payment days (next working day when the day is free) and the office's own day for documents
  function deadlines(podatki) {
    var now = new Date(); now.setHours(0, 0, 0, 0);
    var spolka = /sp[oó]łka|z o\.? ?o/i.test(podatki.forma || '');
    var out = [];
    [0, 1].forEach(function (add) {
      var y = now.getFullYear(), m = now.getMonth() + add, prev = (((m - 1) % 12) + 12) % 12, mn = L[lang].months[prev];
      out.push({ t: T('dl_docs', { m: mn }), d: new Date(y, m, 7) });
      out.push({ t: T('dl_zus', { m: mn }), d: shifted(y, m, spolka ? 15 : 20) });
      out.push({ t: T(spolka ? 'dl_cit' : 'dl_pit', { m: mn }), d: shifted(y, m, 20) });
      out.push({ t: T('dl_vat', { m: mn }), d: shifted(y, m, 25) });
    });
    return out.filter(function (x) { return x.d >= now; }).sort(function (a, b) { return a.d - b.d; }).slice(0, 4);
  }
  function left(n) { return n < 0 ? T('exp_ago', { n: -n }) : n === 0 ? T('exp_today') : T('exp_in', { n: n }); }
  function leftPill(n) { return '<span class="pill ' + (n < 0 ? 'bad' : n <= 7 ? 'warn' : '') + '">' + esc(left(n)) + '</span>'; }

  // ---------------- home ----------------
  async function loadStart() { S = await get('start'); renderNav(); }
  function vHome() {
    if (!S) { spinner(); loadStart().then(vHome).catch(function (e) { fail(e, vHome); }); return; }
    var h = '', att = [];
    if (S.liczby.do_podpisu) att.push('<div class="row"><div class="main"><div class="t">' + esc(T('to_sign', { n: S.liczby.do_podpisu })) + '</div></div></div>');
    (S.terminy_pracownikow || []).slice(0, 8).forEach(function (x) {
      att.push('<div class="row tap" data-w="' + esc(x.id) + '"><div class="main"><div class="t">' + esc(x.imie_nazwisko) + '</div><div class="d">' + esc(T('d_' + x.co)) + ' · ' + esc(T('until', { d: dm(x.data) })) + '</div></div>' + leftPill(x.dni) + '</div>');
    });
    (S.od_klienta || []).slice(0, 6).forEach(function (x) {
      att.push('<div class="row"><div class="main"><div class="t">' + esc(x.co) + '</div><div class="d">' + esc(T('from_you')) + (x.termin ? ' · ' + esc(T('until', { d: dm(x.termin) })) : '') + '</div></div></div>');
    });
    h += '<h2>' + esc(T('attention')) + '</h2><div class="card">' + (att.length ? att.join('') : '<div class="empty">' + esc(T('all_good')) + '</div>') + '</div>';
    if (S.zakres.kadry) {
      h += '<h2>' + esc(T('numbers')) + '</h2><div class="tiles">' +
        '<div class="tile tap" data-seg="now"><b>' + S.liczby.pracownicy + '</b><span>' + esc(T('n_emp')) + '</span></div>' +
        '<div class="tile tap" data-seg="prog"><b>' + S.liczby.w_trakcie + '</b><span>' + esc(T('n_prog')) + '</span></div>' +
        '<div class="tile"><b>' + S.liczby.w_weryfikacji + '</b><span>' + esc(T('n_check')) + '</span></div></div>';
    }
    if (S.podatki) {
      h += '<h2>' + esc(T('deadlines')) + '</h2><div class="card">' + deadlines(S.podatki).map(function (x) {
        return '<div class="row"><div class="main"><div class="t">' + esc(x.t) + '</div><div class="d">' + esc(T('until', { d: dm(iso(x.d)) })) + '</div></div>' + leftPill(daysLeft(iso(x.d))) + '</div>';
      }).join('') + '</div>';
    }
    h += '<h2>' + esc(T('actions')) + '</h2><div class="acts">' +
      (S.zakres.kadry ? '<button class="btn" id="aHire">' + esc(T('a_hire')) + '</button>' : '') +
      (S.zakres.ksiegowosc ? '<button class="btn sec" data-new="ksiegowosc">' + esc(T('a_task_a')) + '</button>' : '') +
      (S.zakres.kadry ? '<button class="btn sec" data-new="kadry">' + esc(T('a_task_k')) + '</button>' : '') + '</div>';
    V.innerHTML = h;
    wire();
  }
  function hire() {
    var f = firms.find(function (x) { return x.nip === nip; }) || {};
    var url = FORM + '?nip=' + encodeURIComponent(nip) + '&firma=' + encodeURIComponent(f.nazwa || '');
    if (tg && tg.openLink) tg.openLink(url); else window.open(url, '_blank', 'noopener');
  }
  // one place for the taps that repeat on several screens
  function wire() {
    Array.prototype.forEach.call(V.querySelectorAll('[data-w]'), function (el) { el.onclick = function () { haptic(); var back = tab; push(function () { go(back); }); vWorker(el.getAttribute('data-w')); }; });
    Array.prototype.forEach.call(V.querySelectorAll('[data-seg]'), function (el) { el.onclick = function () { haptic(); wseg = el.getAttribute('data-seg'); go('workers'); }; });
    Array.prototype.forEach.call(V.querySelectorAll('[data-new]'), function (el) { el.onclick = function () { haptic(); var back = tab; push(function () { go(back); }); vNew({ kategoria: el.getAttribute('data-new') }); }; });
    if ($('aHire')) $('aHire').onclick = function () { haptic(); hire(); };
  }

  // ---------------- workers ----------------
  function termPills(t) {
    var out = [];
    Object.keys(t || {}).forEach(function (k) {
      var x = t[k]; if (!x.data || x.bezterminowo) return;
      var n = daysLeft(x.data); if (n > 60) return;
      out.push('<span class="pill ' + (n < 0 ? 'bad' : n <= 30 ? 'warn' : '') + '">' + esc(T('d_' + k)) + ' ' + esc(dm(x.data).slice(0, 5)) + '</span>');
    });
    return out.join(' ');
  }
  function vWorkers() {
    spinner();
    get('pracownicy').then(function (o) {
      var by = { now: [], prog: [], old: [] };
      o.pracownicy.forEach(function (w) { by[w.status === 'zatrudniony' ? 'now' : w.status === 'zakonczony' ? 'old' : 'prog'].push(w); });
      if (!by[wseg]) wseg = 'now';
      var h = '<div class="seg">' + ['now', 'prog', 'old'].map(function (s) { return '<button data-s="' + s + '" class="' + (wseg === s ? 'on' : '') + '">' + esc(T('w_' + s)) + ' ' + by[s].length + '</button>'; }).join('') + '</div>';
      var list = by[wseg].slice().sort(function (a, b) { return a.imie_nazwisko.localeCompare(b.imie_nazwisko, 'pl'); });
      h += list.length ? '<div class="card">' + list.map(function (w) {
        var p = termPills(w.terminy);
        return '<div class="row tap" data-w="' + esc(w.id) + '"><div class="main"><div class="t">' + esc(w.imie_nazwisko) + '</div><div class="d">' +
          esc([w.stanowisko, w.umowa, w.od ? T('w_from', { d: dm(w.od) }) : ''].filter(Boolean).join(' · ')) + '</div>' + (w.etap ? '<div class="d">' + esc(w.etap) + '</div>' : '') + (p ? '<div style="margin-top:5px">' + p + '</div>' : '') + '</div><span class="chev">›</span></div>';
      }).join('') + '</div>' : '<div class="card"><div class="empty">' + esc(T('w_none')) + '</div></div>';
      if (o.w_weryfikacji) h += '<p class="note">' + esc(T('w_check', { n: o.w_weryfikacji })) + '</p>';
      h += '<div class="acts" style="margin-top:14px"><button class="btn" id="aHire">' + esc(T('a_hire')) + '</button></div>';
      V.innerHTML = h;
      Array.prototype.forEach.call(V.querySelectorAll('.seg button'), function (b) { b.onclick = function () { haptic(); wseg = b.getAttribute('data-s'); vWorkers(); }; });
      wire();
    }).catch(function (e) { fail(e, vWorkers); });
  }
  function kv(k, v, cls) { return v == null || v === '' ? '' : '<div class="kv"><span class="k">' + esc(k) + '</span><span class="v ' + (cls || '') + '">' + esc(v) + '</span></div>'; }
  function vWorker(id) {
    spinner();
    get('pracownik', { id: id }).then(function (o) {
      var w = o.pracownik, u = w.umowa_szczegoly || {};
      var h = '<div class="title">' + esc(w.imie_nazwisko) + '</div><div class="card">' +
        kv(T('w_pos'), u.stanowisko) + kv(T('w_kind'), u.rodzaj) + kv(T('w_start'), dm(u.od)) + kv(T('w_end'), u.bezterminowo ? T('w_open') : dm(u.do)) +
        kv(T('w_time'), u.wymiar) + kv(T('w_rate'), u.minimalna ? T('w_min') : [u.stawka, u.jednostka].filter(Boolean).join(' ')) + kv(T('w_hours'), u.godziny) + kv(T('w_place'), u.miejsce) +
        (w.etap ? kv(T('w_stage'), w.etap) : '') + '</div>';
      var terms = Object.keys(w.terminy || {}).filter(function (k) { return k !== 'umowa' && (w.terminy[k].data || w.terminy[k].bezterminowo); });
      if (terms.length) h += '<h2>' + esc(T('w_terms')) + '</h2><div class="card">' + terms.map(function (k) {
        var x = w.terminy[k];
        return '<div class="row"><div class="main"><div class="t">' + esc(T('d_' + k)) + '</div><div class="d">' + esc(x.bezterminowo ? T('w_open') : T('until', { d: dm(x.data) })) + '</div></div>' + (x.data && !x.bezterminowo ? leftPill(daysLeft(x.data)) : '') + '</div>';
      }).join('') + '</div>';
      h += '<h2>' + esc(T('w_person')) + '</h2><div class="card">' + kv(T('w_birth'), dm(w.data_urodzenia)) + kv(T('w_cit'), w.obywatelstwo) + kv(T('w_phone'), w.telefon) + kv(T('w_mail'), w.email) + kv(T('w_addr'), w.adres) +
        [['pesel', 'w_pesel'], ['dokument', 'w_doc'], ['konto', 'w_acc']].map(function (f) {
          return w.ma && w.ma[f[0]] ? '<div class="kv"><span class="k">' + esc(T(f[1])) + '</span><span class="v mono" id="m_' + f[0] + '"><button class="btn ghost" style="padding:0;width:auto;display:inline" data-show="' + f[0] + '">' + esc(T('show')) + '</button></span></div>' : '';
        }).join('') + '</div>';
      if (w.status !== 'zakonczony') h += '<div class="acts" style="margin-top:16px"><button class="btn sec" id="wChange">' + esc(T('w_change')) + '</button><button class="btn sec" id="wFire">' + esc(T('w_fire')) + '</button></div>';
      V.innerHTML = h;
      Array.prototype.forEach.call(V.querySelectorAll('[data-show]'), function (b) {
        b.onclick = async function () {
          var pole = b.getAttribute('data-show'); b.disabled = true;
          try { var r = await call({ action: 'pracownik_pokaz', nip: nip, id: id, pole: pole }); $('m_' + pole).textContent = pole === 'konto' ? iban(r.wartosc) : r.wartosc; }
          catch (e) { $('m_' + pole).textContent = e.message; }
        };
      });
      var again = function () { vWorker(id); };
      if ($('wChange')) $('wChange').onclick = function () { haptic(); push(again); vNew({ kategoria: 'kadry', rodzaj: 'zmiana_pracownika', worker: w, temat: T('s_change', { w: w.imie_nazwisko }) }); };
      if ($('wFire')) $('wFire').onclick = function () { haptic(); push(again); vNew({ kategoria: 'kadry', rodzaj: 'zmiana_pracownika', worker: w, temat: T('s_fire', { w: w.imie_nazwisko }) }); };
    }).catch(function (e) { fail(e, function () { vWorker(id); }); });
  }

  // ---------------- accounting ----------------
  function copyRow(label, value) {
    return value ? '<div class="row tap" data-copy="' + esc(String(value).replace(/\s/g, '')) + '"><div class="main"><div class="d">' + esc(label) + '</div><div class="t" style="font-variant-numeric:tabular-nums;font-size:14px">' + esc(iban(value)) + '</div></div><span class="chev">⧉</span></div>' : '';
  }
  function vBooks() {
    spinner();
    get('ksiegi').then(function (o) {
      var h = '<h2>' + esc(T('b_who')) + '</h2><div class="card">' + kv(T('b_acc'), o.opiekun) + kv(T('b_hr'), S && S.kontakt ? S.kontakt.kadrowy : '') + kv(T('b_form'), o.forma) + kv(T('b_tax'), o.opodatkowanie) + '</div>';
      if (S && S.podatki) h += '<h2>' + esc(T('deadlines')) + '</h2><div class="card">' + deadlines(S.podatki).map(function (x) {
        return '<div class="row"><div class="main"><div class="t">' + esc(x.t) + '</div><div class="d">' + esc(T('until', { d: dm(iso(x.d)) })) + '</div></div>' + leftPill(daysLeft(iso(x.d))) + '</div>';
      }).join('') + '</div>';
      h += '<h2>' + esc(T('b_pay')) + '</h2><div class="card">' + copyRow(T('b_micro'), o.mikrorachunek) + copyRow(T('b_zus'), o.nrs) + '</div>';
      h += '<h2>' + esc(T('b_inv')) + '</h2><div class="card">';
      if (o.faktury.stan !== 'ok') h += '<div class="empty">' + esc(T('b_inv_na')) + '</div>';
      else {
        var sum = function (l) { return l.map(function (x) { return money(x.kwota, x.waluta); }).join(' + '); };
        var open = o.faktury.lista.filter(function (f) { return f.status !== 'paid'; });
        if (o.faktury.do_zaplaty.length) h += '<div class="kv"><span class="k">' + esc(T('b_due')) + '</span><span class="v">' + esc(sum(o.faktury.do_zaplaty)) + '</span></div>';
        if (o.faktury.po_terminie.length) h += '<div class="kv"><span class="k">' + esc(T('b_over')) + '</span><span class="v" style="color:var(--bad)">' + esc(sum(o.faktury.po_terminie)) + '</span></div>';
        if (!open.length) h += '<div class="empty">' + esc(T('b_inv_none')) + '</div>';
        open.concat(o.faktury.lista.filter(function (f) { return f.status === 'paid'; }).slice(0, 6)).forEach(function (f) {
          h += '<div class="row"><div class="main"><div class="t">' + esc(f.invoice_number) + '</div><div class="d">' + esc(f.status === 'paid' ? T('b_paid') : f.status === 'overdue' ? T('b_late', { d: dm(f.due_date) }) : T('b_open', { d: dm(f.due_date) })) + '</div></div><div class="r">' + esc(money(f.amount, f.currency)) + '</div></div>';
        });
      }
      h += '</div><h2>' + esc(T('b_months')) + '</h2><div class="card">';
      if (!o.zamkniecia.length) h += '<div class="empty">' + esc(T('b_months_none')) + '</div>';
      else o.zamkniecia.forEach(function (z) {
        var p = z.okres.split('-'), dot = function (k) { return '<span class="dot ' + (k.stan === 'tak' ? 'on' : k.stan === 'nd' ? 'nd' : '') + '"></span>'; };
        h += '<div class="row"><div class="main"><div class="t">' + esc(L[lang].months[Number(p[1]) - 1] + ' ' + p[0]) + '</div></div><div class="dots">' + dot(z.dokumenty) + dot(z.zaksiegowano) + dot(z.deklaracje) + dot(z.zamkniety) + '</div></div>';
      });
      h += '</div>' + (o.zamkniecia.length ? '<p class="note">' + esc(T('b_legend')) + '</p>' : '') + '<p class="note">' + esc(T('b_soon')) + '</p>' +
        '<div class="acts" style="margin-top:14px"><button class="btn" data-new="ksiegowosc">' + esc(T('a_task_a')) + '</button><button class="btn sec" id="aDocs">' + esc(T('a_docs')) + '</button></div>';
      V.innerHTML = h;
      Array.prototype.forEach.call(V.querySelectorAll('[data-copy]'), function (el) {
        el.onclick = function () {
          var v = el.getAttribute('data-copy');
          (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject()).then(function () { haptic('ok'); if (tg && tg.showAlert) tg.showAlert(T('copied')); }).catch(function () {});
        };
      });
      if ($('aDocs')) $('aDocs').onclick = function () { haptic(); push(vBooks); vNew({ kategoria: 'ksiegowosc', rodzaj: 'dokumenty_ksiegowe', temat: T('s_docs') }); };
      wire();
    }).catch(function (e) { fail(e, vBooks); });
  }

  // ---------------- requests ----------------
  function stPill(s) { return '<span class="pill ' + (s === 'zalatwione' ? 'ok' : s === 'w_toku' ? 'warn' : '') + '">' + esc(T('r_st_' + s)) + '</span>'; }
  function vReq(done) {
    spinner();
    get('zgloszenia').then(function (o) {
      var h = (done ? '<div class="msg ok">' + esc(T('r_sent')) + '</div>' : '') + '<div class="acts"><button class="btn" id="rNew">' + esc(T('r_new')) + '</button></div>';
      h += o.zgloszenia.length ? '<h2>' + esc(T('t_req')) + '</h2>' + o.zgloszenia.map(function (z) {
        return '<div class="card" style="margin-bottom:8px"><div class="row"><div class="main"><div class="t">' + esc(z.temat) + '</div><div class="d">' + esc(dm(z.utworzono)) + ' · ' + esc(T('c_' + z.kategoria)) + (z.pracownik ? ' · ' + esc(z.pracownik) : '') + '</div>' +
          '<div class="body">' + esc(z.tresc) + '</div>' + (z.odpowiedz ? '<div class="reply"><b>' + esc(T('r_reply')) + '</b>\n' + esc(z.odpowiedz) + '</div>' : '') + '</div><div style="align-self:flex-start">' + stPill(z.status) + '</div></div></div>';
      }).join('') : '<div class="empty">' + esc(T('r_none')) + '</div>';
      V.innerHTML = h;
      $('rNew').onclick = function () { haptic(); push(function () { go('req'); }); vNew({}); };
    }).catch(function (e) { fail(e, vReq); });
  }
  function vNew(pre) {
    var cats = ['ksiegowosc', 'kadry', 'inne'].filter(function (c) { return !S || c === 'inne' || S.zakres[c]; });
    var cat = pre.kategoria && cats.indexOf(pre.kategoria) !== -1 ? pre.kategoria : cats[0];
    V.innerHTML = '<h2>' + esc(T('r_new')) + '</h2>' +
      (pre.worker ? '<div class="card"><div class="kv"><span class="k">' + esc(T('r_about')) + '</span><span class="v">' + esc(pre.worker.imie_nazwisko) + '</span></div></div>' : '') +
      '<label class="f">' + esc(T('r_cat')) + '</label><div class="chips" id="cats">' + cats.map(function (c) { return '<button class="chip ' + (c === cat ? 'on' : '') + '" data-c="' + c + '">' + esc(T('c_' + c)) + '</button>'; }).join('') + '</div>' +
      '<label class="f" for="rs">' + esc(T('r_subj')) + '</label><input type="text" id="rs" maxlength="200" value="' + esc(pre.temat || '') + '" />' +
      '<label class="f" for="rt">' + esc(T('r_text')) + '</label><textarea id="rt" maxlength="4000"></textarea>' +
      '<label class="f" for="rf">' + esc(T('r_files')) + '</label><input type="file" id="rf" multiple accept="application/pdf,image/jpeg,image/png" /><div class="files" id="rfl"></div>' +
      '<div id="rmsg"></div><div class="acts" style="margin-top:14px"><button class="btn" id="rsend">' + esc(T('r_send')) + '</button></div>';
    Array.prototype.forEach.call(V.querySelectorAll('#cats .chip'), function (b) {
      b.onclick = function () { haptic(); cat = b.getAttribute('data-c'); Array.prototype.forEach.call(V.querySelectorAll('#cats .chip'), function (x) { x.classList.toggle('on', x === b); }); };
    });
    $('rf').onchange = function () { $('rfl').textContent = Array.prototype.slice.call(this.files, 0, 3).map(function (f) { return f.name; }).join(', '); };
    $('rsend').onclick = async function () {
      var temat = $('rs').value.trim(), tresc = $('rt').value.trim(), files = Array.prototype.slice.call($('rf').files || [], 0, 3);
      var err = function (m) { $('rmsg').innerHTML = '<div class="msg">' + esc(m) + '</div>'; haptic('error'); };
      if (temat.length < 3 || tresc.length < 3) return err(T('r_need'));
      if (files.some(function (f) { return f.size > 15 * 1048576; })) return err(T('r_big'));
      this.disabled = true; $('rmsg').innerHTML = '';
      try {
        await call({ action: 'zgloszenie_nowe', nip: nip, kategoria: cat, rodzaj: pre.rodzaj || 'pytanie', temat: temat, tresc: tresc, worker_id: pre.worker ? pre.worker.id : null }, files);
        haptic('ok'); fresh(); stack = []; tab = 'req'; renderNav(); backBtn();
        loadStart().catch(function () {}); vReq(true);
      } catch (e) {
        this.disabled = false;
        err(e.kod === 'limit' ? T('r_limit') : e.kod === 'rozmiar' || e.status === 413 ? T('r_big') : e.kod === 'typ' || e.kod === 'niezgodny' ? T('r_type') : e.message);
      }
    };
  }

  // ---------------- firm ----------------
  function vFirm() {
    spinner();
    get('firma').then(function (o) {
      var d = o.dane, r = o.rejestr, b = S ? S.kontakt.biuro : null;
      var h = '<h2>' + esc(T('f_data')) + '</h2><div class="card">' + kv(T('f_name'), d.nazwa) + kv('NIP', d.nip, 'mono') + kv(T('b_form'), d.forma) + kv(T('b_tax'), d.opodatkowanie) +
        kv(T('f_addr'), [d.adres, d.miasto].filter(Boolean).join(', ')) + kv(T('w_phone'), d.telefon) + kv(T('w_mail'), d.email) + kv(T('f_contact'), d.kontakt) + '</div>';
      if (r) {
        h += '<h2>' + esc(T('f_reg')) + (r.sprawdzono ? ' · ' + esc(T('f_checked', { d: dm(r.sprawdzono) })) : '') + '</h2><div class="card">' + kv('KRS', r.krs, 'mono') + kv('REGON', r.regon, 'mono') + kv(T('f_date'), dm(r.data_rejestracji)) + kv(T('f_addr'), r.adres) + kv(T('f_repr'), r.reprezentacja) + '</div>';
        if (r.zarzad && r.zarzad.length) h += '<h2>' + esc(T('f_board')) + '</h2><div class="card">' + r.zarzad.map(function (x) { return kv(x.funkcja || '—', x.imie_nazwisko); }).join('') + '</div>';
      }
      h += '<div class="acts" style="margin-top:14px"><button class="btn sec" id="fWrong">' + esc(T('f_wrong')) + '</button></div>';
      if (b) h += '<h2>' + esc(T('f_office')) + '</h2><div class="card">' + kv(b.nazwa, b.telefon) + kv(T('b_acc'), b.email_ksiegowosc) + kv(T('b_hr'), b.email_kadry) + '</div>';
      h += '<h2>' + esc(T('f_lang')) + '</h2><div class="seg" id="langs">' + [['ru', 'Русский'], ['uk', 'Українська'], ['pl', 'Polski']].map(function (x) { return '<button data-l="' + x[0] + '" class="' + (lang === x[0] ? 'on' : '') + '">' + x[1] + '</button>'; }).join('') + '</div>';
      V.innerHTML = h;
      $('fWrong').onclick = function () { haptic(); push(function () { go('firm'); }); vNew({ kategoria: 'inne', rodzaj: 'dane_firmy', temat: T('f_data') }); };
      Array.prototype.forEach.call(V.querySelectorAll('#langs button'), function (x) { x.onclick = function () { haptic(); setLang(x.getAttribute('data-l'), true); renderNav(); vFirm(); }; });
    }).catch(function (e) { fail(e, vFirm); });
  }

  // ---------------- start ----------------
  function gate(t, p, retry) {
    $('app').hidden = true; $('gate').hidden = false;
    $('gate').innerHTML = '<h1>' + esc(t) + '</h1><p>' + esc(p) + '</p>' + (retry ? '<button class="btn" style="max-width:260px;margin-top:10px" id="gAgain">' + esc(T('retry')) + '</button>' : '');
    if (retry) $('gAgain').onclick = boot;
  }
  async function boot() {
    $('gate').hidden = false; $('app').hidden = true; $('gate').innerHTML = '<div class="spin"></div>';
    if (!tg || !tg.initData) return gate(T('notg_t'), T('notg_p'));
    try {
      var out = await login();
      if (!saved) setLang(pickLang(out.jezyk) || lang);
      if (!firms.length) return gate(T('none_t'), T('none_p'));
      nip = firms[0].nip; header();
      await loadStart();
      $('gate').hidden = true; $('app').hidden = false;
      go('home');
    } catch (e) {
      if (e.kod === 'czeka') return gate(T('wait_t'), T('wait_p'));
      if (e.kod === 'brak') return gate(T('none_t'), T('none_p'));
      if (e.kod === 'podpis') return gate(T('sig_t'), T('sig_p'));
      gate(T('err_t'), e.message || '', true);
    }
  }
  if (tg) { try { tg.ready(); tg.expand(); if (tg.disableVerticalSwipes) tg.disableVerticalSwipes(); } catch (e) {} }
  boot();
})();
