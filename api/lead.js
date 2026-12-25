/* ============================================================
   Прослойка между страницей и сервисом приёма заявок.

   Зачем она нужна. С мобильного интернета запрос до n8n доходит —
   заявка в таблице появляется, — а ответ до телефона не возвращается
   вовсе: сорок пять секунд молчания. Через свой домен телефон
   разговаривает только с тем хостом, на котором открыта страница,
   а туда он дотягивается: иначе страница не загрузилась бы. Заодно
   исчезает предварительный запрос-разрешение (CORS): у своего домена
   его не бывает.

   Секретов здесь нет. Адрес вебхука и раньше был виден в исходнике
   страницы; доступ к таблице и подключение Google живут только на
   стороне n8n и сюда не попадают. Зато из браузера адрес вебхука
   теперь не виден, а это меньше случайного мусора от ботов.

   Проверка данных остаётся там же, где была, — в воркфлоу. Прослойка
   ничего не решает сама: она передаёт заявку дальше и возвращает
   странице тот же ответ, чтобы экран «заявка отправлена» появлялся
   только после настоящего ответа сервиса.
   ============================================================ */

var LEAD_ENDPOINT = 'https://charisma7535.app.n8n.cloud/webhook/shesterenka-lead';

/* Сколько ждём сервис приёма. Столько же, сколько страница ждёт ответ
   прослойки: тянуть дольше, чем готов ждать человек, смысла нет. */
var WAIT_MS = 45000;

/* Кому разрешено обращаться к приёмному адресу — только двум своим адресам
   сайта. Страница с GitHub Pages шлёт заявку сюда, потому что своего сервера
   у того хостинга не бывает. Чужим сайтам — нет: иначе адрес стал бы открытой
   дверью, и в таблицу заявок писал бы кто угодно. Новый адрес сайта (свой
   домен, переименованный проект) надо вписать и здесь, и в script.js. */
var ALLOWED_ORIGINS = {
  'https://desireyuri-ai.github.io': true,
  'https://shesterenkalanding.vercel.app': true
};

module.exports = async function handler(req, res) {
  /* Запросы из браузера приходят с пометкой источника. Своего источника
     разрешаем, чужого отсекаем сразу, не записывая ничего: иначе браузер
     заблокировал бы ответ, а строка в таблице уже появилась бы.

     Запросы без пометки (curl, проверки, сервер-серверу) пропускаем: CORS —
     это защита браузера, и она в такой ситуации не работает ни у кого. */
  var origin = (req.headers && req.headers.origin) || '';
  if (origin) {
    res.setHeader('Vary', 'Origin');
    if (!ALLOWED_ORIGINS[origin]) {
      res.status(403).json({ ok: false, error: 'источник' });
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
  }

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
    res.status(204).end();
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ ok: false, error: 'метод' });
    return;
  }

  /* Тело приходит разобранным, если это JSON. Строку разбираем сами:
     страница шлёт JSON, но полагаться на это в одиночку не стоит. */
  var lead = req.body;
  if (typeof lead === 'string') {
    try {
      lead = JSON.parse(lead);
    } catch (error) {
      lead = null;
    }
  }
  if (!lead || typeof lead !== 'object' || Array.isArray(lead)) {
    res.status(400).json({ ok: false, error: 'данные' });
    return;
  }

  try {
    var answer = await fetch(LEAD_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(lead),
      signal: AbortSignal.timeout(WAIT_MS)
    });

    var text = await answer.text();

    /* Передаём ответ как есть — и код, и тело. Так страница узнаёт
       причину отказа («имя», «телефон», «согласие») и показывает её
       человеку, а не общее «проверьте поля». */
    res.status(answer.status);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(text);
  } catch (error) {
    /* Сервис молчит или оборвал связь: говорим странице, что это сбой
       приёма. Заявка могла дойти — поэтому в тексте на странице и
       сказано, что прежде чем отправлять снова, лучше позвонить. */
    res.status(504).json({ ok: false, error: 'сеть' });
  }
};
