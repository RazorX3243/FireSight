// Сторінка «Поради»: що робити при пожежі і спеці (#advice). Гілка C (DESIGN.md §8).
// Раніше була окремим advice.html; тепер — маршрут, як інші сторінки.
// Екстрені номери — великими цифрами; розділи мають різну форму (список, валізка, схема, кроки),
// а не однакові картки. Зміст ліворуч підсвічує розділ, який зараз читають.

const ADVICE_SECTIONS = [
  { id: "prevent", icon: "flame", toc: "Як не допустити" },
  { id: "prepare", icon: "check", toc: "Як підготуватись" },
  { id: "near", icon: "wind", toc: "Пожежа поруч" },
  { id: "evacuation", icon: "pin", toc: "Евакуація" },
  { id: "smoke", icon: "drop", toc: "Дим" },
  { id: "heat", icon: "thermo", toc: "Спека" },
];

const ADVICE_KIT = ["Документи і їхні копії", "Гроші й банківська картка", "Ліки, які приймаєте", "Вода на 2–3 дні", "Ліхтарик", "Павербанк і зарядка", "Аптечка", "Теплий одяг і дощовик"];

function adviceHtml() {
  return `<div class="page-wrap">
    <header class="advice-head">
      <h1>Що робити при пожежі і спеці</h1>
      <p class="lead">Короткі поради за пам'ятками ДСНС і МОЗ України. Якщо бачите вогонь або комусь погано — спершу телефонуйте, потім читайте.</p>
    </header>

    <section class="hotline" aria-label="Екстрені номери">
      <a class="hotline-main" href="tel:101">
        <b>101</b>
        <span>Пожежно-рятувальна служба ДСНС</span>
        <span class="btn hotline-call">${FS.icon("phone", "icon-sm")}Зателефонувати</span>
      </a>
      <ul class="hotline-rest">
        <li><a href="tel:112"><b>112</b><span>Єдиний номер екстреної допомоги</span></a></li>
        <li><a href="tel:103"><b>103</b><span>Екстрена медична допомога</span></a></li>
        <li><a href="tel:102"><b>102</b><span>Поліція</span></a></li>
        <li><a href="tel:104"><b>104</b><span>Аварійна газова служба</span></a></li>
      </ul>
      <div class="hotline-say">
        <h2>Скажіть диспетчеру</h2>
        <ol>
          <li>що горить;</li>
          <li>точну адресу або орієнтир;</li>
          <li>чи є люди в небезпеці;</li>
          <li>своє ім'я і номер телефону.</li>
        </ol>
        <p class="muted" style="grid-column:2">Не кладіть слухавку першим.</p>
      </div>
    </section>

    <div class="advice-body">
      <nav class="advice-toc" aria-label="Розділи порад">
        <span class="toc-indicator" aria-hidden="true"></span>
        ${ADVICE_SECTIONS.map((s) => `<button type="button" data-to="${s.id}">${FS.icon(s.icon, "icon-sm")}${s.toc}</button>`).join("")}
      </nav>

      <div class="advice-text">
        <section class="tip" id="tip-prevent" aria-labelledby="h-prevent">
          <h2 id="h-prevent">${FS.icon("flame")}Як не допустити пожежі</h2>
          <p class="tip-lead">Головна причина пожеж у природі — люди, які палять суху траву, листя і сміття. Це заборонено.</p>
          <ul>
            <li>Не кидайте недопалки й сірники, особливо на суху траву.</li>
            <li>Багаття — тільки на розчищеному місці, не ближче 50 м до хвойного і 25 м до листяного лісу. Не залишайте його без нагляду.</li>
            <li>Йдучи, повністю загасіть вогонь: залийте водою або засипте землею.</li>
            <li>Не залишайте скло і пляшки — на сонці вони працюють як лінза.</li>
            <li>У спеку й посуху не розпалюйте вогонь у лісі взагалі.</li>
          </ul>
        </section>

        <section class="tip" id="tip-prepare" aria-labelledby="h-prepare">
          <h2 id="h-prepare">${FS.icon("check")}Як підготуватись</h2>
          <ul>
            <li>Якщо живете біля лісу чи поля, приберіть суху траву, гілля і сміття навколо будинку.</li>
            <li>Тримайте під рукою воду, лопату, вогнегасник і знайте, як ним користуватись.</li>
            <li>Заздалегідь знайте два шляхи виїзду з населеного пункту.</li>
            <li>Домовтеся з рідними, де зустрічаєтесь і як зв'язуєтесь, якщо загубитесь.</li>
            <li>Стежте за попередженнями ДСНС про надзвичайну пожежну небезпеку.</li>
          </ul>
          <h3>Тривожна валізка</h3>
          <p class="muted">Відмічайте, що вже зібрали. Нічого не зберігається, це підказка.</p>
          <ul class="kit">${ADVICE_KIT.map((t) => `<li><label><input type="checkbox"><span>${t}</span></label></li>`).join("")}</ul>
        </section>

        <section class="tip tip-danger" id="tip-near" aria-labelledby="h-near">
          <h2 id="h-near">${FS.icon("wind")}Якщо пожежа поруч або ви в лісі</h2>
          <p class="tip-lead">Одразу телефонуйте <a href="tel:101">101</a>, навіть якщо вогонь здається маленьким.</p>
          <figure class="escape">
            <svg viewBox="0 0 300 180" role="img" aria-label="Схема: вітер жене вогонь праворуч, виходити треба вгору або вниз, убік від фронту">
              <path class="esc-wind" d="M14 40h46m-8-6 8 6-8 6M14 140h46m-8-6 8 6-8 6M24 90h36m-8-6 8 6-8 6"/>
              <g class="esc-front-g">
                <rect class="esc-burnt" x="70" y="20" width="56" height="140" rx="4"/>
                <path class="esc-front" d="M126 20c10 12-6 22 6 34s-8 22 4 34-6 22 6 36-8 20 0 36h-16V20z"/>
              </g>
              <path class="esc-bad" d="M190 92h86"/>
              <path class="esc-bad" d="M262 84l14 8-14 8"/>
              <path class="esc-path" d="M186 92c0-20 0-40 4-64"/>
              <path class="esc-path" d="M181 36l9-10 8 10"/>
              <circle class="esc-you" cx="186" cy="92" r="7"/>
              <text class="esc-label" x="200" y="40">сюди</text>
              <text class="esc-label" x="212" y="118">не за вітром</text>
              <text class="esc-label" x="14" y="172">вітер</text>
            </svg>
            <figcaption><b>Виходьте перпендикулярно до руху вогню.</b> Не тікайте туди, куди вітер жене полум'я: швидкий вогонь наздожене. Тримайтесь доріг, просік, берегів річок і відкритих місць.</figcaption>
          </figure>
          <ul>
            <li>Якщо вийти неможливо: вийдіть на відкриту місцевість, увійдіть у водойму або накрийтесь мокрим одягом.</li>
            <li>Невеликий низовий вогонь можна збивати гілками листяних дерев, засипати землею чи затоптувати. Великий — не гасіть самі, відходьте.</li>
            <li>Обходьте дерева, що горять: вони можуть упасти. На торфовищах можуть бути прогари — перевіряйте ґрунт палицею.</li>
            <li>Вийшовши, повідомте рятувальникам, де пожежа, яка вона велика і куди рухається.</li>
          </ul>
        </section>

        <section class="tip" id="tip-evacuation" aria-labelledby="h-evacuation">
          <h2 id="h-evacuation">${FS.icon("pin")}Евакуація</h2>
          <p class="tip-lead">Оголосили евакуацію — виїжджайте одразу, не чекайте, поки вогонь підійде.</p>
          <ol class="aid">
            <li>Візьміть тривожну валізку і домашніх тварин. Допоможіть дітям, літнім людям і людям з інвалідністю.</li>
            <li>Вимкніть газ і електрику, зачиніть вікна і двері.</li>
            <li>Їдьте маршрутом, який вказують рятувальники, з увімкненими фарами. Не їдьте крізь дим і вогонь.</li>
            <li>Не повертайтесь, доки офіційно не скажуть, що це безпечно.</li>
          </ol>
        </section>

        <section class="tip" id="tip-smoke" aria-labelledby="h-smoke">
          <h2 id="h-smoke">${FS.icon("drop")}Дим</h2>
          <ul>
            <li>Прикривайте рот і ніс зволоженою тканиною або респіратором.</li>
            <li>Дим піднімається вгору: пригинайтесь, дихайте ближче до землі.</li>
            <li>Вдома зачиніть вікна і двері, обмежте час на вулиці.</li>
            <li>Пийте більше води. Найбільше дим шкодить дітям, літнім людям, вагітним і людям з астмою чи хворобами серця.</li>
            <li>Задишка, біль у грудях, запаморочення — телефонуйте <a href="tel:103">103</a>.</li>
          </ul>
        </section>

        <section class="tip" id="tip-heat" aria-labelledby="h-heat">
          <h2 id="h-heat">${FS.icon("thermo")}Спека і тепловий удар</h2>
          <h3>Як уникнути</h3>
          <ul>
            <li>З 10:00 до 16:00 будьте в тіні або в приміщенні, обмежте фізичні навантаження.</li>
            <li>Пийте воду регулярно, навіть без спраги. Уникайте солодких напоїв, кави й алкоголю.</li>
            <li>Носіть світлий просторий одяг з натуральних тканин і головний убір.</li>
            <li>Провітрюйте вночі, а вдень зачиняйте вікна і штори. Приймайте прохолодний душ.</li>
            <li>Ніколи не залишайте дітей і тварин у зачиненому авто.</li>
            <li>Провідуйте літніх і самотніх сусідів та рідних.</li>
          </ul>
          <h3>Ознаки теплового удару</h3>
          <ul class="signs">
            <li>температура тіла 39 °C і вище</li><li>гаряча червона шкіра</li><li>сильний головний біль</li><li>нудота</li>
            <li>сплутаність свідомості</li><li>прискорене серцебиття</li><li>непритомність</li>
          </ul>
          <h3>Перша допомога</h3>
          <ol class="aid">
            <li>Телефонуйте <a href="tel:103">103</a>.</li>
            <li>Перенесіть людину в тінь або прохолодне приміщення, послабте чи зніміть зайвий одяг.</li>
            <li>Охолоджуйте: вологі рушники, холод на шию, пахви, пах.</li>
            <li>Якщо людина при свідомості — давайте воду маленькими ковтками.</li>
            <li>Якщо блювота — покладіть на бік. Стежте за диханням до приїзду медиків.</li>
          </ol>
        </section>

        <footer class="sources">
          <p>Джерела: пам'ятки ДСНС України щодо пожеж у природних екосистемах,
            <a href="https://www.kmu.gov.ua/news/ryatuvalniki-nagaduyut-gromadyanam-pravila-bezpechnogo-perebuvannya-u-prirodnih-ekosistemah" target="_blank" rel="noopener">kmu.gov.ua</a>;
            МОЗ України: <a href="https://moz.gov.ua/uk/teplovij-udar-yak-uniknuti-peregrivu-pid-chas-silnoyi-speki" target="_blank" rel="noopener">тепловий удар</a>,
            <a href="https://moz.gov.ua/uk/scho-robiti-pri-teplovih-travmah" target="_blank" rel="noopener">теплові травми</a>.</p>
          <p>Ці поради не замінюють вказівок рятувальників і лікарів.</p>
        </footer>
      </div>
    </div>
  </div>`;
}

let adviceObserver = null;

function renderAdvice() {
  const el = pageSection("advice");
  if (!el.firstChild) el.innerHTML = adviceHtml();

  // Поява: номери проступають сканом, головний — першим.
  FS.motion.revealGroup([el.querySelector(".advice-head"), el.querySelector(".hotline-main"), ...el.querySelectorAll(".hotline-rest li")], { step: 50, max: 360, duration: FS.motion.ms("--d-panel") });

  const toc = el.querySelector(".advice-toc");
  const btns = [...toc.querySelectorAll("button")];
  const indicator = toc.querySelector(".toc-indicator");
  const setActive = (id) => {
    btns.forEach((b) => b.setAttribute("aria-current", String(b.dataset.to === id)));
    const b = btns.find((x) => x.dataset.to === id);
    if (!b) return;
    indicator.style.setProperty("--y", `${b.offsetTop}px`);
    if (toc.scrollWidth > toc.clientWidth) toc.scrollTo({ left: b.offsetLeft - 16, behavior: FS.motion.reduced ? "auto" : "smooth" });
  };

  // Адреса не змінюється (#advice лишається), тому зміст — кнопки, а не посилання з #.
  btns.forEach((b) => b.addEventListener("click", () => {
    el.querySelector(`#tip-${b.dataset.to}`).scrollIntoView({ behavior: FS.motion.reduced ? "auto" : "smooth", block: "start" });
    setActive(b.dataset.to);
  }));

  if (adviceObserver) adviceObserver.disconnect();
  adviceObserver = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) setActive(e.target.id.slice(4));
  }, { rootMargin: "-30% 0px -60% 0px" });
  el.querySelectorAll(".tip").forEach((s) => adviceObserver.observe(s));
  setActive(ADVICE_SECTIONS[0].id);
}

registerPage("advice", renderAdvice);
