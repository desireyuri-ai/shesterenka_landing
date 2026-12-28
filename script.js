/* ============================================================
   Автосервис «Шестерёнка» — вся логика страницы
   ============================================================ */

(function () {
  'use strict';

  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var SVGNS = 'http://www.w3.org/2000/svg';

  /* ------------------------------------------------------------
     Формы. Заявка уходит на сервер приёма (n8n), оттуда строкой
     в таблицу. Проверка полей и маска телефона — удобство для
     человека; настоящая проверка на стороне n8n, потому что
     проверку в браузере легко обойти.
     ------------------------------------------------------------ */

  /* Куда уходит заявка. Сначала — на свой приёмный адрес на том же домене,
     где открыта страница (прослойка `/api/lead` на Vercel): с мобильного
     интернета ответ до телефона доходит именно по своему домену, а до чужого
     не доходит вовсе. На GitHub Pages своего сервера не бывает, поэтому там
     заявка идёт на тот же приёмный адрес на Vercel — с другого источника, а
     значит, через предварительный запрос-разрешение. Последним в очереди
     стоит прямой адрес сервиса: он нужен, если страницу открыли файлом с
     диска (`file://`), где ни своего адреса, ни соседнего нет.

     Строку с адресом Vercel придётся поправить, если сайт переедет на свой
     домен: иначе страница с GitHub Pages будет стучаться в старый адрес,
     получит отказ «здесь такого нет» и уйдёт на прямой n8n — то есть вернётся
     сегодняшняя беда. */
  var LEAD_OWN_PATH = '/api/lead';
  var LEAD_PROXY = 'https://shesterenkalanding.vercel.app/api/lead';
  var LEAD_ENDPOINT = 'https://charisma7535.app.n8n.cloud/webhook/shesterenka-lead';

  /* Адреса по порядку — но не все сразу. Свой путь не поставить на странице,
     открытой файлом: он превратился бы в `file:///api/lead` и не дошёл бы
     вовсе. А соседний адрес на Vercel из файла недостижим по правилам
     браузера: у файла нет источника, и разрешение ему не выдаётся. */
  function leadAddresses() {
    var list = [];
    if (location.protocol === 'http:' || location.protocol === 'https:') list.push(LEAD_OWN_PATH);
    if (location.protocol !== 'file:') list.push(LEAD_PROXY);
    list.push(LEAD_ENDPOINT);
    return list;
  }

  /* Сколько ждём ответа сервера. Заявка целиком занимает у сервиса около
     четырёх секунд, но путь до него с мобильного интернета бывает в разы
     длиннее: телефон с оператора заявку отправил и строку в таблице оставил,
     а ответа не дождался и за двадцать секунд. Сорок пять берём с запасом, а
     на десятой секунде страница честно говорит, что отвечают дольше обычного:
     иначе человек решит, что зависло, и закроет страницу. */
  var LEAD_TIMEOUT_MS = 45000;
  var LEAD_HINT_MS = 10000;

  /* Адрес вебхука публичный и секретом не является: страница статичная,
     спрятать в ней нечего — спрятанное всё равно видно в исходнике.
     Секреты (доступ к таблице) живут на стороне n8n. */

  var LEAD_PHONE = '+7 (495) 120-11-40';
  var LEAD_PHONE_HREF = 'tel:+74951201140';

  var LEAD_ERRORS = {
    network: 'Не удалось отправить: нет связи с сервером. Проверьте интернет и попробуйте снова или позвоните нам:',
    timeout: 'Сервер не ответил за сорок пять секунд. Заявка могла дойти — прежде чем отправлять её снова, позвоните нам:',
    name: 'Не получилось отправить: проверьте, как написано имя, — нужны буквы, а не цифры.',
    phone: 'Не получилось отправить: проверьте номер телефона — нужны 10 цифр после +7 — и попробуйте снова.',
    consent: 'Поставьте галочку согласия на обработку данных: без неё перезвонить не сможем.',
    data: 'Не получилось отправить: проверьте заполненные поля и попробуйте снова.',
    busy: 'Сейчас слишком много заявок подряд. Подождите минуту и отправьте снова или позвоните нам:',
    server: 'Наш сервер не принял заявку. Попробуйте снова через минуту или позвоните сами:'
  };

  /* Где человеку остаётся только позвонить — номер приписываем ссылкой:
     на телефоне это одно нажатие, а не «выделить и набрать». */
  var LEAD_PHONE_KINDS = { network: true, timeout: true, busy: true, server: true };

  /* Сервер отказывает с причиной по-русски — «имя», «телефон», «согласие».
     Показываем человеку именно её, а не общее «проверьте поля». */
  var LEAD_REASONS = { 'имя': 'name', 'телефон': 'phone', 'согласие': 'consent' };

  /**
   * Отправляет заявку и возвращает обещание: разрешается, когда заявка
   * принята, иначе отклоняется с причиной, по которой подобран текст
   * для человека. Ответ читаем только по коду — тело ответа n8n
   * странице не нужно.
   */
  function askServer(url, lead, signal) {
    return fetch(url, {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lead),
      signal: signal
    });
  }

  function sendLead(lead) {
    var stop = new AbortController();
    var timedOut = false;
    var timer = setTimeout(function () { timedOut = true; stop.abort(); }, LEAD_TIMEOUT_MS);

    function done(result) { clearTimeout(timer); return result; }

    /* Сюда попадают и обрыв связи, и сработавший таймаут. Различаем их
       по метке таймера: человеку это разные советы — «проверьте интернет»
       и «сервер не ответил, попробуйте ещё раз». */
    function failed() {
      return Promise.reject(done(new Error(timedOut ? 'timeout' : 'network')));
    }

    function readAnswer(response) {
      if (response.ok) return done(true);
      if (response.status === 429) return Promise.reject(done(new Error('busy')));
      if (response.status !== 400) return Promise.reject(done(new Error('server')));

      // Отказ по данным: сервер объясняет, что именно не понравилось.
      return response.json().then(function (body) {
        return Promise.reject(done(new Error(LEAD_REASONS[body && body.error] || 'data')));
      }, function () {
        return Promise.reject(done(new Error('data')));
      });
    }

    /* К следующему адресу переходим только при 404, 405 или 501 — это значит
       «такого адреса здесь нет». При сбое или молчании переход запрещён:
       заявка могла уже дойти до сервиса, и вторым запросом мы завели бы дубль.

       Таймер один на всю очередь: для человека ожидание общее, а не своё
       у каждого адреса. */
    var addresses = leadAddresses();
    var next = 0;

    function tryNext() {
      var last = next === addresses.length - 1;
      return askServer(addresses[next], lead, stop.signal).then(function (response) {
        var noSuchRoute = response.status === 404 || response.status === 405 || response.status === 501;
        if (!noSuchRoute || last) return readAnswer(response);
        next++;
        return tryNext();
      }, failed);
    }

    return tryNext();
  }

  /**
   * Отправка заявки с показом хода. Пока идёт запрос, кнопка заблокирована —
   * иначе человек нажмёт второй раз и оставит две заявки. Текст ответа
   * приходит в onDone: null — принято, строка — что сказать человеку.
   */
  function submitLead(btn, lead, onDone) {
    var label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Отправляем…';

    /* Ответа нет дольше обычного — говорим об этом на кнопке. Иначе человек
       решит, что страница зависла, и закроет её, а заявка тем временем уйдёт. */
    var hint = setTimeout(function () {
      if (btn.disabled) btn.textContent = 'Отправляем, идёт дольше обычного…';
    }, LEAD_HINT_MS);

    function release() {
      clearTimeout(hint);
      btn.disabled = false;
      btn.textContent = label;
    }

    sendLead(lead).then(function () {
      release();
      onDone(null);
    }, function (error) {
      var kind = LEAD_ERRORS[error.message] ? error.message : 'server';
      release();
      onDone(LEAD_ERRORS[kind], !!LEAD_PHONE_KINDS[kind]);
    });
  }

  /* Сообщение о неудачной отправке — своей строкой под формой.
     Номер телефона приписываем ссылкой, а не текстом. Узел собираем
     вручную через createElement и textContent: вставлять разметку
     строкой в проекте запрещено. */
  function showSendError(form, text, withPhone) {
    var el = form.querySelector('[data-err="send"]');
    if (!el) return;
    el.textContent = text || '';
    if (text && withPhone) {
      var tel = document.createElement('a');
      tel.href = LEAD_PHONE_HREF;
      tel.textContent = LEAD_PHONE;
      el.appendChild(document.createTextNode(' '));
      el.appendChild(tel);
      el.appendChild(document.createTextNode('.'));
    }
    el.hidden = !text;
  }

  function digitsOf(value) { return String(value).replace(/\D/g, ''); }

  function phoneOk(input) { return digitsOf(input.value).length === 11; }

  function maskPhone(input) {
    if (!input) return;
    input.addEventListener('input', function () {
      var d = digitsOf(input.value);
      if (d[0] === '8') d = '7' + d.slice(1);
      if (d && d[0] !== '7') d = '7' + d;
      d = d.slice(0, 11);
      var out = '';
      if (d.length) out = '+7';
      if (d.length > 1) out += ' (' + d.slice(1, 4);
      if (d.length >= 5) out += ') ' + d.slice(4, 7);
      if (d.length >= 8) out += '-' + d.slice(7, 9);
      if (d.length >= 10) out += '-' + d.slice(9, 11);
      input.value = out;
    });
  }

  /* ---------- геометрия шестерён ---------- */

  function polar(cx, cy, r, a) {
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  }

  function hole(cx, cy, r) {
    var R = r.toFixed(2);
    return 'M' + (cx + r).toFixed(2) + ' ' + cy
      + 'a' + R + ' ' + R + ' 0 1 0 ' + (-2 * r).toFixed(2) + ' 0'
      + 'a' + R + ' ' + R + ' 0 1 0 ' + (2 * r).toFixed(2) + ' 0Z';
  }

  /**
   * Профиль зуба: наружная дуга (вершина) и впадина между зубьями.
   * module m — шаг зацепления, из него считаются все радиусы.
   * tooth и gap — доли шага под вершину и под впадину: у крупных шестерён
   * зубья узкие, а мелкой метке нужны широкие зубья с узкой прорезью,
   * иначе она в 16 px читается как звёздочка, а не как шестерёнка.
   */
  function gearPath(cx, cy, teeth, m, opts) {
    opts = opts || {};
    var rp = m * teeth / 2;
    var rOut = rp + m;
    var rRoot = rp - 1.25 * m;
    var rHole = opts.hole === undefined ? rp * 0.28 : opts.hole;
    var tOut = opts.tooth === undefined ? 0.19 : opts.tooth;
    var tGap = opts.gap === undefined ? 0.31 : opts.gap;
    var step = Math.PI * 2 / teeth;
    var pts = [];
    for (var i = 0; i < teeth; i++) {
      var a = i * step;
      pts.push(polar(cx, cy, rRoot, a - step * tGap));
      pts.push(polar(cx, cy, rOut, a - step * tOut));
      pts.push(polar(cx, cy, rOut, a + step * tOut));
      pts.push(polar(cx, cy, rRoot, a + step * tGap));
    }
    var d = 'M' + pts.map(function (p) {
      return p[0].toFixed(2) + ' ' + p[1].toFixed(2);
    }).join('L') + 'Z';
    if (rHole > 0) d += hole(cx, cy, rHole);
    return { d: d, rp: rp, rOut: rOut };
  }

  function svgEl(name, attrs) {
    var el = document.createElementNS(SVGNS, name);
    for (var k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  }

  /* ---------- логотип ---------- */

  function logoGear() {
    var svg = svgEl('svg', { viewBox: '0 0 32 32', 'aria-hidden': 'true', focusable: 'false' });
    var g = gearPath(16, 16, 11, 2.2, { hole: 4.4 });
    svg.appendChild(svgEl('path', {
      d: g.d, fill: 'var(--signal)', 'fill-rule': 'evenodd'
    }));
    return svg;
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-logo-gear]'), function (host) {
    host.appendChild(logoGear());
  });

  /* ---------- большая шестерня-водяной знак ---------- */

  (function watermark() {
    var host = document.querySelector('[data-watermark]');
    if (!host) return;
    var svg = svgEl('svg', { viewBox: '0 0 420 420', 'aria-hidden': 'true', focusable: 'false' });
    var g = gearPath(210, 210, 22, 14, { hole: 55 });
    svg.appendChild(svgEl('path', {
      d: g.d,
      fill: 'none',
      stroke: 'var(--signal)',
      'stroke-width': '1.5',
      'fill-rule': 'evenodd',
      'stroke-linejoin': 'round'
    }));
    host.appendChild(svg);
  })();

  /* ---------- шестерённая передача: крутится от прокрутки ---------- */

  function renderTrain(host, opts) {
    var MODULE = opts.module;
    var TEETH = opts.teeth;
    var CX = opts.cx;
    var CY = opts.cy;
    var W = opts.w, H = opts.h;

    var svg = svgEl('svg', {
      viewBox: '0 0 ' + W + ' ' + H,
      preserveAspectRatio: 'xMidYMid meet',
      'aria-hidden': 'true',
      focusable: 'false'
    });

    svg.appendChild(svgEl('line', {
      x1: 0, y1: CY, x2: W, y2: CY, class: 'gt-rail'
    }));

    var gears = TEETH.map(function (teeth, i) {
      var g = gearPath(CX[i], CY, teeth, MODULE, { hole: MODULE * 1.1 });
      var grp = svgEl('g', { class: 'gt-gear' + (i % 2 ? ' gt-gear--alt' : '') });
      grp.appendChild(svgEl('path', {
        d: g.d, fill: 'none', 'fill-rule': 'evenodd', 'stroke-linejoin': 'round'
      }));
      grp.appendChild(svgEl('circle', {
        cx: CX[i], cy: CY, r: MODULE * 1.1, class: 'gt-hub', stroke: 'none'
      }));
      svg.appendChild(grp);
      return {
        grp: grp,
        cx: CX[i],
        cy: CY,
        rp: g.rp,
        // соседние шестерни смещены на полшага: зуб входит во впадину
        offset: (i % 2) * (180 / teeth)
      };
    });

    host.appendChild(svg);

    // передаточные отношения: соседние шестерни крутятся в разные стороны
    var ratios = [1];
    for (var i = 1; i < gears.length; i++) {
      ratios[i] = ratios[i - 1] * (-gears[i - 1].rp / gears[i].rp);
    }

    function paint(angle) {
      gears.forEach(function (g, i) {
        g.grp.setAttribute('transform',
          'rotate(' + (angle * ratios[i] + g.offset).toFixed(3) + ' ' + g.cx + ' ' + g.cy + ')');
      });
    }

    if (reduce || opts.static) { paint(opts.phase || 0); return; }

    var ticking = false;
    function update() {
      ticking = false;
      var rect = host.getBoundingClientRect();
      var progress = (window.innerHeight - rect.top) * 0.16;
      paint(progress);
    }
    function onScroll() {
      if (!ticking) { ticking = true; requestAnimationFrame(update); }
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    update();
  }

  /* Передач на странице две: разделитель между секциями и заводская
     табличка в подвале. Вторая мельче и стоит на месте — она подпись, а не движение. */
  Array.prototype.forEach.call(document.querySelectorAll('[data-geartrain]'), function (host) {
    var isFoot = host.classList.contains('geartrain--foot');
    renderTrain(host, isFoot
      ? { module: 4.4, teeth: [14, 9, 16, 11], cx: [150, 322, 469, 645], cy: 60, w: 800, h: 120, static: true, phase: 12 }
      : { module: 7, teeth: [24, 36, 18, 30, 24], cx: [190, 400, 589, 757, 946], cy: 150, w: 1140, h: 300 });
  });

  /* ---------- мелкие шестерёнки в деталях ---------- */

  /**
   * Небольшая шестерёнка в квадрате 24×24 — для метки у строки, галочки, номера шага.
   * filled=true даёт залитый зубчатый круг, иначе — контур: он тише и годится в подпись.
   */
  function miniGear(teeth, m, hole, filled) {
    var svg = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' });
    var g = gearPath(12, 12, teeth, m, { hole: hole, tooth: 0.3, gap: 0.4 });
    svg.appendChild(svgEl('path', {
      d: g.d,
      fill: filled ? 'currentColor' : 'none',
      stroke: filled ? 'none' : 'currentColor',
      'stroke-width': filled ? '0' : '1.5',
      'fill-rule': 'evenodd',
      'stroke-linejoin': 'round'
    }));
    return svg;
  }

  /* Галочка в наряде: настоящий чекбокс остаётся под шестерёнкой и держит клавиатуру.
     Функция общая, потому что строки наряда добавляются ещё и кликом по прайсу. */
  function chkGear(input) {
    var mark = document.createElement('span');
    mark.className = 'chk__gear';
    mark.appendChild(miniGear(8, 2, 2.8, false));
    input.insertAdjacentElement('afterend', mark);
    return mark;
  }

  (function gearDetails() {
    // большая шестерня-украшение в цветной секции
    Array.prototype.forEach.call(document.querySelectorAll('[data-gear-deco]'), function (host) {
      var svg = svgEl('svg', { viewBox: '0 0 420 420', 'aria-hidden': 'true', focusable: 'false' });
      var g = gearPath(210, 210, 19, 12, { hole: 48 });
      svg.appendChild(svgEl('path', {
        d: g.d, fill: 'none', stroke: 'currentColor',
        'stroke-width': '1.5', 'fill-rule': 'evenodd', 'stroke-linejoin': 'round'
      }));
      host.appendChild(svg);
    });

    // прайс: шестерёнка перед названием работы
    Array.prototype.forEach.call(document.querySelectorAll('.prow__btn'), function (btn) {
      var mark = document.createElement('span');
      mark.className = 'prow__gear';
      mark.appendChild(miniGear(8, 2, 2.8, false));
      btn.insertBefore(mark, btn.firstChild);
    });

    // наряд: шестерёнка вместо галочки
    Array.prototype.forEach.call(document.querySelectorAll('.chk input[type="checkbox"]'), chkGear);

    // шаги: зубчатая метка вместо номера
    Array.prototype.forEach.call(document.querySelectorAll('[data-step-gear]'), function (mark) {
      mark.appendChild(miniGear(10, 2, 2.9, false));
    });

    // вопросы: шестерёнка вместо стрелки
    Array.prototype.forEach.call(document.querySelectorAll('.acc summary'), function (sum) {
      var mark = document.createElement('span');
      mark.className = 'acc__gear';
      mark.appendChild(miniGear(8, 2, 2.8, false));
      sum.appendChild(mark);
    });
  })();

  /* ---------- заказ-наряд: живой расчёт ---------- */

  (function workorder() {
    var sumEl = document.getElementById('wo-sum');
    var emptyEl = document.getElementById('wo-empty');
    var worksBox = document.querySelector('.wo__works');
    var terms = document.querySelectorAll('input[name="woterm"]');
    var carEl = document.getElementById('wo-car');
    var sendEl = document.getElementById('wo-send');
    if (!sumEl || !worksBox) return;

    var number = new Intl.NumberFormat('ru-RU');

    function boxes() { return worksBox.querySelectorAll('input[type="checkbox"]'); }

    function findBox(work) {
      var all = boxes();
      for (var i = 0; i < all.length; i++) {
        if (all[i].getAttribute('data-w') === work) return all[i];
      }
      return null;
    }

    /* Цена живёт в одном месте — в видимой строке прайса. Наряд берёт число
       оттуда, а не хранит своё: иначе при смене прайса цены разойдутся тихо. */
    function priceFromText(text) {
      var digits = String(text).replace(/[^\d]/g, '');
      return digits ? Number(digits) : 0;
    }

    function priceRow(btn) {
      var row = btn.closest('.prow');
      var el = row ? row.querySelector('.prow__price') : null;
      return el ? priceFromText(el.textContent) : 0;
    }

    var priceByWork = {};
    Array.prototype.forEach.call(document.querySelectorAll('.prow__btn'), function (btn) {
      priceByWork[btn.getAttribute('data-work')] = priceRow(btn);
    });

    /* Строки наряда получают цену из прайса при загрузке. Число, записанное
       в разметке наряда, остаётся запасным показом для случая без скрипта. */
    Array.prototype.forEach.call(boxes(), function (box) {
      var price = priceByWork[box.getAttribute('data-w')];
      if (!price) return;
      box.value = String(price);
      var cost = box.parentNode.querySelector('b');
      if (cost) cost.textContent = number.format(price) + ' ₽';
    });

    /* Срочное обслуживание дороже обычного на 20 % — надбавка из прайса. */
    function currentMultiplier() {
      var checked = document.querySelector('input[name="woterm"]:checked');
      return checked ? parseFloat(checked.value) : 1;
    }

    function chosen() {
      return Array.prototype.filter.call(boxes(), function (b) { return b.checked; });
    }

    function recalc() {
      var total = chosen().reduce(function (acc, b) { return acc + parseFloat(b.value); }, 0);
      var none = chosen().length === 0;

      sumEl.textContent = number.format(Math.round(total * currentMultiplier() / 10) * 10) + ' ₽';
      emptyEl.hidden = !none;
      emptyEl.textContent = none ? 'Ничего не выбрано' : '';

      // строки прайса помечаем теми же работами, что отмечены в наряде
      Array.prototype.forEach.call(document.querySelectorAll('.prow__btn'), function (btn) {
        var box = findBox(btn.getAttribute('data-work'));
        var on = !!(box && box.checked);
        var row = btn.closest('.prow');
        if (row) row.classList.toggle('prow--on', on);
        btn.setAttribute('aria-pressed', String(on));
      });
    }

    /* Работы из прайса может не быть в списке наряда — тогда добавляем
       строку, чтобы наряд и прайс не расходились. */
    function toggleFromPrice(work, price) {
      var box = findBox(work);
      if (!box) {
        var label = document.createElement('label');
        label.className = 'chk';
        box = document.createElement('input');
        box.type = 'checkbox';
        box.value = String(price);
        box.setAttribute('data-w', work);
        box.addEventListener('change', recalc);

        var caption = document.createElement('span');
        caption.textContent = work;
        var cost = document.createElement('b');
        cost.textContent = number.format(price) + ' ₽';

        label.appendChild(box);
        chkGear(box);            // строка из прайса получает ту же зубчатую галочку
        label.appendChild(caption);
        label.appendChild(cost);
        worksBox.appendChild(label);
      }
      box.checked = !box.checked;
      recalc();
    }

    Array.prototype.forEach.call(document.querySelectorAll('.prow__btn'), function (btn) {
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', function () {
        var work = btn.getAttribute('data-work');
        toggleFromPrice(work, priceByWork[work]);
      });
    });

    Array.prototype.forEach.call(terms, function (r) { r.addEventListener('change', recalc); });
    Array.prototype.forEach.call(boxes(), function (b) { b.addEventListener('change', recalc); });
    recalc();

    if (sendEl) {
      sendEl.addEventListener('click', function () {
        var car = carEl ? carEl.value.trim() : '';
        var works = chosen().map(function (b) { return b.getAttribute('data-w'); });
        var booking = document.getElementById('booking');

        /* Наряд и форма записи стоят на разных страницах: наряд — на «Ценах»,
           форма — на «Контактах». Если формы на этой странице нет, уходим к ней,
           передав собранный текст в адресе — см. «что попадёт в форму из ссылки»
           ниже. Итог за работу с собой не берём: цен на «Контактах» нет, они
           живут на «Ценах». */
        var строки = [];
        if (car) строки.push('Автомобиль: ' + car);
        if (works.length) строки.push('Нужно: ' + works.join(', ').toLowerCase());
        var текст = строки.join('\n');

        if (!booking) {
          location.href = адресЗаписи({ chto: текст, avto: car }) + '#booking';
          return;
        }

        var what = document.getElementById('f-what');
        var carField = document.getElementById('f-car');
        if (what) what.value = текст;
        if (carField && car && !carField.value) carField.value = car;

        booking.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' });
        setTimeout(function () {
          var имя = document.getElementById('f-name');
          if (имя && !имя.value) имя.focus({ preventScroll: true });
        }, reduce ? 0 : 500);
      });
    }
  })();

  /* ---------- что попадёт в форму из ссылки ---------- */

  /* Кнопки ведут в форму записи с данными в адресе: «Записаться» на странице
     работы — kontakty.html?usluga=shinomontazh#booking, «Отправить заявку»
     в заказ-наряде на «Ценах» — kontakty.html?chto=…&avto=…#booking. Поля
     формы заполняются сами: заявка с телефона, где написаны только имя и
     телефон, приходит к мастеру не пустой.

     Услуга идёт коротким слагом, а русский текст берётся из карты ниже: по
     ссылке нельзя подсунуть в поле чужой текст. Список работ из наряда так
     не передать, поэтому он идёт текстом — но в поле он попадает значением
     (value), а не разметкой, и обрезается по длине.

     Новую страницу работы вписывают в карту и в ссылку кнопки в сборщике
     (работа/проверки/sobrat.js), иначе услуга в заявку не попадёт. */
  var УСЛУГИ_ИЗ_ССЫЛКИ = {
    'to': 'ТО',
    'remen-grm': 'Ремень ГРМ',
    'diagnostika': 'Диагностика',
    'konditsioner': 'Кондиционер',
    'shinomontazh': 'Шиномонтаж',
    'tormoza': 'Тормоза'
  };

  /* Адрес формы записи с переносом данных в её поля. Цены сюда не передаём:
     они живут на «Ценах», а не на «Контактах». */
  function адресЗаписи(поля) {
    var части = [];
    for (var имя in поля) {
      if (!поля[имя]) continue;
      части.push(имя + '=' + encodeURIComponent(поля[имя]));
    }
    return 'kontakty.html' + (части.length ? '?' + части.join('&') : '');
  }

  /* Значение из адреса. В разметку оно не попадает никогда — только в поле. */
  function изСсылки(имя) {
    var найденное = new RegExp('[?&]' + имя + '=([^&#]*)').exec(location.search);
    return найденное ? decodeURIComponent(найденное[1]) : '';
  }

  (function поляИзСсылки() {
    var what = document.getElementById('f-what');
    if (!what) return;
    var car = document.getElementById('f-car');

    var услуга = УСЛУГИ_ИЗ_ССЫЛКИ[изСсылки('usluga')] || '';
    var текст = изСсылки('chto').slice(0, 400);
    var авто = изСсылки('avto').slice(0, 60);

    /* Уже написанное человеком не трогаем. */
    if (!what.value.trim()) what.value = услуга || текст;
    if (car && авто && !car.value.trim()) car.value = авто;
  })();

  /* ---------- форма записи ---------- */

  (function booking() {
    var form = document.getElementById('booking-form');
    if (!form) return;
    var okBox = document.getElementById('formok');
    var okText = document.getElementById('formok-text');
    var name = document.getElementById('f-name');
    var phone = document.getElementById('f-phone');
    var agree = document.getElementById('f-agree');
    var date = document.getElementById('f-date');
    var car = document.getElementById('f-car');
    var what = document.getElementById('f-what');
    var sendBtn = form.querySelector('button[type="submit"]');

    function showErr(key, on) {
      var el = form.querySelector('[data-err="' + key + '"]');
      if (el) el.hidden = !on;
    }

    maskPhone(phone);

    if (date) {
      var today = new Date();
      date.min = today.toISOString().slice(0, 10);
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();

      var bad = [];
      var nameBad = !name.value.trim();
      name.classList.toggle('bad', nameBad);
      showErr('name', nameBad);
      if (nameBad) bad.push(name);

      var phoneBad = !phoneOk(phone);
      phone.classList.toggle('bad', phoneBad);
      showErr('phone', phoneBad);
      if (phoneBad) bad.push(phone);

      var agreeBad = !agree.checked;
      showErr('agree', agreeBad);
      showErr('form', bad.length > 0 || agreeBad);

      if (bad.length) { bad[0].focus(); return; }
      if (agreeBad) { agree.focus(); return; }

      showSendError(form, '');

      /* Экран «заявка отправлена» показываем только после ответа сервера:
         сказать «принято», не отправив, — обман. */
      submitLead(sendBtn, {
        name: name.value.trim(),
        phone: phone.value,
        car: car ? car.value.trim() : '',
        what: what ? what.value.trim() : '',
        date: date ? date.value : '',
        source: 'booking',
        consent: agree.checked
      }, function (error, withPhone) {
        if (error) { showSendError(form, error, withPhone); return; }

        okText.textContent = name.value.trim() + ', перезвоним на ' + phone.value
          + ' в течение 15 минут в рабочее время и предложим свободное окно.';
        form.hidden = true;
        okBox.hidden = false;
        okBox.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
      });
    });

    var again = document.getElementById('form-again');
    if (again) {
      again.addEventListener('click', function () {
        form.reset();
        form.hidden = false;
        okBox.hidden = true;
        name.focus();
      });
    }

    Array.prototype.forEach.call(form.querySelectorAll('input, textarea'), function (el) {
      el.addEventListener('input', function () {
        el.classList.remove('bad');
        var key = el.name === 'name' || el.name === 'phone' ? el.name : el.id.replace('f-', '');
        if (key === 'name' || key === 'phone' || key === 'agree') showErr(key, false);
        showErr('form', false);
        showSendError(form, '');
      });
    });
  })();

  /* ---------- окно «Заказать звонок» ---------- */

  (function callWindow() {
    var dialog = document.getElementById('call-modal');
    if (!dialog || typeof dialog.showModal !== 'function') return;

    var form = document.getElementById('call-form');
    var okBox = document.getElementById('call-ok');
    var okText = document.getElementById('call-ok-text');
    var name = document.getElementById('c-name');
    var phone = document.getElementById('c-phone');
    var agree = document.getElementById('c-agree');
    var comment = document.getElementById('c-comment');
    var sendBtn = form.querySelector('button[type="submit"]');

    function showErr(key, on) {
      var el = form.querySelector('[data-err="' + key + '"]');
      if (el) el.hidden = !on;
    }

    maskPhone(phone);

    function reset() {
      form.reset();
      form.hidden = false;
      okBox.hidden = true;
      name.classList.remove('bad');
      phone.classList.remove('bad');
      showErr('c-name', false);
      showErr('c-phone', false);
      showErr('c-agree', false);
      showSendError(form, '');
    }

    function open() {
      if (!okBox.hidden) reset();
      if (!dialog.open) dialog.showModal();
      document.documentElement.classList.add('is-modal-open');
      setTimeout(function () { name.focus(); }, 30);
    }

    function close() {
      if (dialog.open) dialog.close();
      document.documentElement.classList.remove('is-modal-open');
    }

    Array.prototype.forEach.call(document.querySelectorAll('[data-call-open]'), function (btn) {
      btn.addEventListener('click', open);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-call-close]'), function (btn) {
      btn.addEventListener('click', close);
    });

    dialog.addEventListener('close', function () {
      document.documentElement.classList.remove('is-modal-open');
    });
    dialog.addEventListener('click', function (e) {
      if (e.target === dialog) close();   /* клик по затемнению вокруг окна */
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();

      var bad = [];
      var nameBad = !name.value.trim();
      name.classList.toggle('bad', nameBad);
      showErr('c-name', nameBad);
      if (nameBad) bad.push(name);

      var phoneBad = !phoneOk(phone);
      phone.classList.toggle('bad', phoneBad);
      showErr('c-phone', phoneBad);
      if (phoneBad) bad.push(phone);

      var agreeBad = !agree.checked;
      showErr('c-agree', agreeBad);

      if (bad.length) { bad[0].focus(); return; }
      if (agreeBad) { agree.focus(); return; }

      showSendError(form, '');

      submitLead(sendBtn, {
        name: name.value.trim(),
        phone: phone.value,
        car: '',
        what: comment ? comment.value.trim() : '',
        date: '',
        source: 'call',
        consent: agree.checked
      }, function (error, withPhone) {
        if (error) { showSendError(form, error, withPhone); return; }

        okText.textContent = name.value.trim() + ', перезвоним на ' + phone.value
          + ' в течение 15 минут в рабочее время.';
        form.hidden = true;
        okBox.hidden = false;
      });
    });

    Array.prototype.forEach.call(form.querySelectorAll('input, textarea'), function (el) {
      el.addEventListener('input', function () {
        el.classList.remove('bad');
        var key = el.id;
        if (key === 'c-name' || key === 'c-phone' || key === 'c-agree') showErr(key, false);
      });
    });
  })();

  /* ---------- мобильное меню ---------- */

  (function menu() {
    var btn = document.getElementById('burger');
    var nav = document.getElementById('nav');
    if (!btn || !nav) return;

    btn.addEventListener('click', function () {
      var open = nav.classList.toggle('open');
      btn.setAttribute('aria-expanded', String(open));
      btn.setAttribute('aria-label', open ? 'Закрыть меню' : 'Открыть меню');
    });

    nav.addEventListener('click', function (e) {
      if (e.target.tagName === 'A') {
        nav.classList.remove('open');
        btn.setAttribute('aria-expanded', 'false');
      }
    });
  })();

  /* ---------- выпадающее меню «Услуги» ---------- */

  /* Список работ раскрывает кнопка-стрелка рядом с пунктом «Услуги»: сам пункт
     теперь ссылка на страницу, и открывать по нему список нельзя — человек
     пойдёт за списком и не попадёт на страницу.

     Кроме раскрытия нужны две мелочи: закрывать список по нажатию мимо него —
     чтобы он не висел открытым, — и по Escape, чтобы с клавиатуры можно было
     уйти, не тыкая вслепую. После Escape возвращаем фокус на стрелку. */
  (function dropdown() {
    var списки = document.querySelectorAll('[data-drop]');
    if (!списки.length) return;

    function закрыть(д) {
      д.classList.remove('is-open');
      var к = д.querySelector('[data-drop-btn]');
      if (к) к.setAttribute('aria-expanded', 'false');
    }

    Array.prototype.forEach.call(списки, function (д) {
      var к = д.querySelector('[data-drop-btn]');
      if (!к) return;
      к.addEventListener('click', function () {
        var откр = д.classList.toggle('is-open');
        к.setAttribute('aria-expanded', String(откр));
      });
    });

    document.addEventListener('click', function (e) {
      Array.prototype.forEach.call(списки, function (д) {
        /* Закрываем и по клику мимо, и по клику на ссылку внутри: иначе
           раскрытый список остаётся висеть поверх страницы после перехода. */
        var поСсылке = e.target.closest && e.target.closest('a');
        if (!д.contains(e.target) || поСсылке) закрыть(д);
      });
    });

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' && e.key !== 'Esc') return;
      Array.prototype.forEach.call(списки, function (д) {
        if (!д.classList.contains('is-open')) return;
        закрыть(д);
        var стрелка = д.querySelector('[data-drop-btn]');
        if (стрелка) стрелка.focus();
      });
    });
  })();

  /* ---------- ссылки с якорем на этой же странице ---------- */

  /* Если якорь в адресе уже стоит, браузер по такому клику ничего не делает:
     человек нажимает «Тормоза» в меню и остаётся там, где стоял, — а если он
     перед этим прокрутил вверх, видит начало страницы, то есть весь список
     услуг вместо раздела. Считаем адрес сами и прокручиваем к разделу. */
  (function anchorLinks() {
    var текущая = (location.pathname.split('/').pop() || 'index.html');

    document.addEventListener('click', function (e) {
      var сс = e.target.closest ? e.target.closest('a[href]') : null;
      if (!сс) return;

      var части = (сс.getAttribute('href') || '').split('#');
      if (части.length < 2 || !части[1]) return;           // не якорь — пусть браузер решает сам
      var файл = части[0].split('/').pop() || текущая;
      if (файл !== текущая) return;                        // другая страница — браузер сам перейдёт и прокрутит

      var цель = document.getElementById(части[1]);
      if (!цель) return;

      /* Раздел страницы «Услуги» открывается не прокруткой, а показом одной
         работы: остальные при этом прячутся — см. показатьРаздел. */
      if (цель.hasAttribute('data-razdel') && показатьРаздел(части[1])) {
        e.preventDefault();
        try { history.replaceState(null, '', '#' + части[1]); } catch (е) { /* старый браузер — не беда */ }
        return;
      }

      e.preventDefault();
      довестиДо(цель, reduce ? 'auto' : 'smooth');
      try { history.replaceState(null, '', '#' + части[1]); } catch (е) { /* старый браузер — не беда */ }
    });
  })();

  /* ---------- разделы страницы «Услуги» ---------- */

  /* Человек идёт по ссылке «Тормоза» и хочет видеть тормоза, а не весь перечень
     работ. Поэтому выбранный раздел показывается один, остальные прячутся, а под
     шапкой появляется полоса со ссылками на другие работы и на полный список.
     В полном виде страницы полосы нет: она повторяла бы заголовки разделов.
     Возвращает true, если такой раздел на странице есть. */
  function показатьРаздел(имя) {
    var разделы = document.querySelectorAll('[data-razdel]');
    if (!разделы.length) return false;
    if (имя && !document.querySelector('[data-razdel="' + имя + '"]')) return false;

    Array.prototype.forEach.call(разделы, function (с) {
      с.hidden = !!имя && с.getAttribute('data-razdel') !== имя;
    });

    var полоса = document.getElementById('raboty');
    if (полоса) {
      полоса.hidden = !имя;
      Array.prototype.forEach.call(полоса.querySelectorAll('a[href*="#"]'), function (а) {
        var я = а.getAttribute('href').split('#')[1] || '';
        if (я === имя) а.setAttribute('aria-current', 'true');
        else а.removeAttribute('aria-current');
      });
    }

    /* Вступление рассказывает про всю страницу — при одном разделе оно лишнее. */
    var вступление = document.querySelector('.phead');
    if (вступление) вступление.hidden = !!имя;

    /* Ставим страницу на начало. Одного раза мало: браузер ещё сам прокручивает
       к якорю, и это случается позже — тогда полоса со ссылками уезжает вверх,
       за край экрана. Поэтому повторяем после загрузки. */
    function вверх() { window.scrollTo(0, 0); }
    вверх();
    window.addEventListener('load', function () { setTimeout(вверх, 80); });
    setTimeout(вверх, 150);
    return true;
  }

  /* «Показать все работы» возвращает полный список, не перезагружая страницу. */
  (function полосаРазделов() {
    var полоса = document.getElementById('raboty');
    if (!полоса) return;

    полоса.addEventListener('click', function (e) {
      var сс = e.target.closest ? e.target.closest('a.raboty__all') : null;
      if (!сс) return;
      e.preventDefault();
      показатьРаздел(null);
      try { history.replaceState(null, '', location.pathname); } catch (е) { /* не беда */ }
    });
  })();

  /* Адрес сменился без перезагрузки — например, кнопкой «назад». Страницу тогда
     никто не перечитывает, и раздел переключаем сами. */
  window.addEventListener('hashchange', function () {
    var я = (location.hash || '').replace('#', '');
    if (!я) { показатьРаздел(null); return; }
    if (показатьРаздел(я)) return;
    var цель = document.getElementById(я);
    if (цель) довестиДо(цель, 'auto');
  });

  /* Прокрутка к разделу. Параметры объекта понимают не все браузеры, поэтому
     есть запасной путь — простой scrollIntoView(true). */
  function прокрутитьК(элемент, поведение) {
    try {
      элемент.scrollIntoView({ behavior: поведение || 'auto', block: 'start' });
    } catch (е) {
      элемент.scrollIntoView(true);
    }
  }

  /* Довести страницу до раздела и удержать её там, пока она дорастает.
     Одной прокрутки мало: файл страницы прочитан раньше, чем она стала
     окончательной. Сперва приходят шрифты — текст в Unbounded занимает больше
     места, — потом картинки; каждый рост сдвигает раздел вниз, и на медленном
     канале он уезжает на полторы тысячи пикселей. Поэтому, пока высота страницы
     меняется, прокручиваем заново, а как только человек сам взялся за прокрутку —
     перестаём, иначе страница будет вырываться у него из рук. */
  function довестиДо(цель, поведение) {
    var своё = false;
    ['wheel', 'touchstart', 'keydown'].forEach(function (с) {
      window.addEventListener(с, function () { своё = true; }, { passive: true, once: true });
    });

    function прокрутить(как) {
      if (своё) return;
      прокрутитьК(цель, как || 'auto');
    }

    прокрутить(поведение || 'auto');
    window.addEventListener('load', function () { setTimeout(function () { прокрутить('auto'); }, 60); });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { прокрутить('auto'); })
        .catch(function () { /* старый браузер — не беда */ });
    }

    var высота = document.documentElement.scrollHeight;
    var шагов = 0;
    var сторож = setInterval(function () {
      шагов += 1;
      var теперь = document.documentElement.scrollHeight;
      if (теперь !== высота) {
        высота = теперь;
        прокрутить('auto');
      }
      if (своё || шагов > 60) clearInterval(сторож);
    }, 100);
  }

  /* ---------- якорь при открытии страницы ---------- */

  /* Часть браузеров (Safari на iPhone — точно) не прокручивает к якорю при
     переходе с другой страницы, а показывает начало: человек нажимает
     «Тормоза» и видит весь список услуг. Прокручиваем сами — см. довестиДо. */
  (function anchorOnLoad() {
    var я = (location.hash || '').replace('#', '');
    if (!я) return;

    /* На «Услугах» якорь — это раздел работ: показываем только его, а не весь
       перечень. Прокручивать тогда нечего. */
    if (показатьРаздел(я)) return;

    var цель = document.getElementById(я);
    if (!цель) return;

    /* Браузер умеет возвращать прежнюю позицию страницы — например, при
       перезагрузке. Из-за этого он может отыграть нашу прокрутку назад,
       и человек снова видит середину страницы. Здесь прокруткой правим мы. */
    if ('scrollRestoration' in history) {
      try { history.scrollRestoration = 'manual'; } catch (е) { /* не беда */ }
    }

    довестиДо(цель, 'auto');
  })();

  /* ---------- открытый раздел в меню ---------- */

  /* Помечаем aria-current у ссылки на ту страницу, которая сейчас открыта.
     Отдельного класса «активный» не заводим: разметка и вид не должны расходиться.
     Адрес страницы берём из имени файла — сайт статичный, других примет у него нет. */
  (function activeSection() {
    var имя = (location.pathname.split('/').pop() || '').split('?')[0];
    if (!имя || имя.indexOf('.') < 0) имя = 'index.html';   // открыт корень сайта — это главная

    Array.prototype.forEach.call(document.querySelectorAll('.nav a, .foot__nav a'), function (a) {
      var адрес = a.getAttribute('href') || '';
      /* Ссылка на раздел внутри страницы («uslugi.html#tormoza») — не отдельный
         раздел: иначе открытая страница «Услуги» помечалась бы ещё и как «Тормоза». */
      if (!адрес || адрес.indexOf('#') >= 0) return;
      var цель = адрес.split('?')[0];
      if (!цель) return;
      if (цель === имя) a.setAttribute('aria-current', 'page');
    });

    /* Открыта страница работы — помечаем и сам пункт «Услуги», иначе в шапке
       не видно, что человек внутри этого раздела. */
    Array.prototype.forEach.call(document.querySelectorAll('[data-drop]'), function (д) {
      var пункт = д.querySelector('.ndrop__sum');
      if (пункт && д.querySelector('a[aria-current="page"]')) пункт.setAttribute('aria-current', 'true');
    });
  })();

})();
