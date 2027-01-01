// The example on the first page: tabs in the strip, rules that change them, and the list of closed tabs.
// It works on made-up tabs only. Nothing is stored, and nothing is loaded.
{
  const $ = id => document.getElementById(id);

  // Website: shape and color of its icon, and its name as a tab group
  const SITES = {
    mail: ['round', 'red'], cal: ['', 'blue'], docs: ['page', 'blue', 'Docs'], code: ['round', 'grey', 'Code'],
    meet: ['', 'green'], ai: ['half', 'purple'], video: ['play', 'red', 'Video'], shop: ['', 'orange', 'Shop'],
    wiki: ['half', 'grey', 'Wiki'], read: ['page', 'pink'], talk: ['round', 'cyan'], other: ['', 'cyan']
  };
  const GROUP_COLORS = { docs: 'blue', code: 'purple', shop: 'orange', wiki: 'green', video: 'red' };

  // Website, title, days without use
  const TABS = [
    ['mail', 'Inbox (4)', 0], ['docs', 'Launch plan', .1], ['code', 'Pull requests', .1], ['docs', 'Launch plan', 1],
    ['meet', 'Launch Meeting - Zoom', .2], ['cal', 'Calendar - Week', .1], ['shop', 'Desk lamp', 4], ['ai', 'Trip to Lisbon', 9],
    ['docs', 'Budget', 1], ['code', 'Issue 302', 2], ['wiki', 'Lisbon', 6], ['video', 'How to bake sourdough bread', 3],
    ['code', 'Pull requests', 2], ['talk', 'Three days in Lisbon?', 6], ['docs', 'Launch plan', 3], ['wiki', 'Night train', 5],
    ['meet', 'Weekly call - Google Meet', 1], ['shop', 'Desk lamp', 5], ['ai', 'Regex for dates', 12], ['read', 'How we cut our build time in half', 10],
    ['code', 'Pricing page redesign', 1], ['docs', 'Press release, draft 2', 2], ['video', 'Fix a flat tire in five minutes', 6], ['shop', 'Monitor arm', 4],
    ['wiki', 'Lisbon', 8], ['other', 'Train tickets', 2], ['docs', 'Budget', 4], ['ai', 'Cover letter draft', 8],
    ['code', 'Issue 306', 3], ['read', 'Tomatoes on a balcony', 15], ['shop', 'Desk lamp', 7], ['docs', 'Notes, week 1', 6],
    ['video', 'Night drive, two hours', 2], ['other', 'Weather', .3], ['meet', 'Interview - Teams', 2], ['wiki', 'Night train', 7],
    ['ai', 'Names for a newsletter', 11], ['talk', 'How do I debounce a function?', 3], ['shop', 'Standing desk', 5], ['docs', 'Notes, week 2', 5],
    ['read', 'Moving to one database', 14], ['video', 'Lecture 3: Graphs', 9], ['wiki', 'Railway station', 11], ['ai', 'Dinner ideas', 20],
    ['other', 'Museum opening hours', 8]
  ].map(([site, title, unused], id) => ({ id, site, title, unused }));

  // Closed before the visitor came, so that the list is not empty
  const YESTERDAY = [
    { id: 90, site: 'docs', title: 'Press release, draft 1', unused: 3, why: 'duplicates', day: 'Yesterday' },
    { id: 91, site: 'meet', title: 'Design review - Zoom', unused: 1, why: 'meetings', day: 'Yesterday' },
    { id: 92, site: 'ai', title: 'Gift for a runner', unused: 8, why: 'chats', day: 'Yesterday' }
  ];

  const LIMIT = 20;
  const isCopy = (tab, tabs) => tabs.some(other => other.site === tab.site && other.title === tab.title && other.unused < tab.unused);

  // Which of these tabs each rule acts on. Tabs that were reopened are left alone, as the extension does
  const closable = tabs => tabs.filter(tab => !reopened.has(tab.id));
  const RULES = {
    duplicates: tabs => closable(tabs).filter(tab => isCopy(tab, tabs)),
    meetings: tabs => closable(tabs).filter(tab => tab.site === 'meet'),
    chats: tabs => closable(tabs).filter(tab => tab.site === 'ai' && tab.unused >= 7),
    media: tabs => closable(tabs).filter(tab => tab.site === 'video' && tab.unused >= 1),
    groups: tabs => tabs.filter(tab => !tab.group && SITES[tab.site][2] && tabs.filter(other => other.site === tab.site).length > 2),
    limit: tabs => closable(tabs).sort((a, b) => b.unused - a.unused).slice(0, Math.max(0, closable(tabs).length + 1 - LIMIT))
  };

  let on = []; // The rules that are on, in the order in which they were turned on
  const reopened = new Map(); // ID of each tab that was reopened, and the rule that had closed it
  let tabs, closed, done;

  /**
   * Starts with all tabs and lets each rule that is on do its work. So turning a rule off brings back
   * what it has closed, and ungroups what it has grouped.
   */
  function update() {
    tabs = [...TABS, ...YESTERDAY.filter(tab => reopened.has(tab.id))].map(tab => ({ ...tab }));
    closed = YESTERDAY.filter(tab => !reopened.has(tab.id));
    done = {};
    for (const name of on) {
      const found = RULES[name](tabs);
      done[name] = found.length;
      if (name === 'groups') {
        for (const tab of found) tab.group = tab.site;
      } else {
        tabs = tabs.filter(tab => !found.includes(tab));
        closed = [...found.map(tab => ({ ...tab, why: name, day: 'Just now' })), ...closed];
      }
    }
    const order = Object.keys(GROUP_COLORS);
    tabs.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.id - b.id); // Tabs without a group first
    showStrip();
    showNumbers();
    showClosed();
  }

  const node = (name, props = {}, ...children) => {
    const element = Object.assign(document.createElement(name), props);
    element.append(...children);
    return element;
  };
  const icon = ({ site }) => {
    const [shape, color] = SITES[site];
    const element = node('i', { className: shape });
    element.style.setProperty('--c', `var(--${color})`);
    return element;
  };

  const strip = $('strip');
  const here = strip.querySelector('.here');

  function showTab(tab) {
    const element = node('div', { className: 'tab', title: tab.title }, node('div', {}, icon(tab), node('span', { textContent: tab.title })));
    if (tab.group) element.style.setProperty('--group', `var(--${GROUP_COLORS[tab.group]})`);
    return element;
  }

  const wait = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 340;
  let shown = new Map(); // The elements in the strip, by the ID of their tab
  let timer;

  /** Tabs that are gone shrink first. Then the strip is drawn again, and tabs that came back grow */
  function showStrip() {
    clearTimeout(timer);
    const gone = [...shown].filter(([id]) => !tabs.some(tab => tab.id === id));
    for (const [, element] of gone) element.classList.add('gone');
    if (gone.length && wait) timer = setTimeout(drawStrip, wait);
    else drawStrip();
  }

  function drawStrip() {
    const isNew = tab => shown.size > 0 && (!shown.has(tab.id) || shown.get(tab.id).classList.contains('gone'));
    const elements = [], growing = [];
    const next = new Map();
    let group;
    for (const tab of tabs) {
      if (tab.group && tab.group !== group) {
        const chip = node('div', { className: 'chip', textContent: SITES[tab.group][2] });
        chip.style.setProperty('--group', `var(--${GROUP_COLORS[tab.group]})`);
        elements.push(chip);
      }
      group = tab.group;
      const element = showTab(tab);
      if (isNew(tab)) growing.push(element);
      next.set(tab.id, element);
      elements.push(element);
    }
    for (const element of growing) element.classList.add('gone');
    strip.replaceChildren(here, ...elements);
    shown = next;
    strip.getBoundingClientRect(); // The browser notes how wide they are now, and so they grow from there
    for (const element of growing) element.classList.remove('gone');
  }

  function showNumbers() {
    const count = tabs.length + 1; // With this page
    $('title').firstElementChild.textContent = `${count} tabs`;
    $('title').lastElementChild.textContent = 'are open.';
    strip.setAttribute('aria-label', `Example: ${count} open tabs`);
    const crowded = Math.min(1, Math.max(0, (count - LIMIT) / (TABS.length + 1 - LIMIT)));
    // The wider the letters, the smaller they are, so that the line always has the same length
    const width = 122 - 60 * crowded;
    $('title').style.cssText = `--width: ${width}; --size: ${2000 / width}`;

    for (const input of document.querySelectorAll('.rule input')) {
      const name = input.value;
      const [now, past] = name === 'groups' ? ['Would group', 'Grouped'] : ['Would close', 'Closed'];
      const number = input.checked ? done[name] : RULES[name](tabs).length;
      input.closest('.rule').querySelector('output').textContent = `${input.checked ? past : now} ${number}`;
    }
  }

  const SHOWN = 8;
  let showAll = false;

  function showClosed() {
    const shown = showAll ? closed : closed.slice(0, SHOWN);
    $('closed').replaceChildren(...shown.map(tab => {
      const reason = document.querySelector(`.rule input[value=${tab.why}]`).closest('.rule').querySelector('b').textContent.replace(/\.$/, '');
      return node('li', {}, icon(tab),
        node('div', {}, node('b', { textContent: tab.title }), node('small', { textContent: `${tab.day}, by the rule “${reason}”` })),
        node('button', { className: 'plain', textContent: 'Reopen', ariaLabel: `Reopen ${tab.title}`, onclick: () => reopenOne(tab) }));
    }));
    $('more').hidden = closed.length <= SHOWN;
    $('more').textContent = showAll ? 'Show fewer' : `Show all ${closed.length}`;
    $('all').hidden = closed.length === 0;
  }

  const say = text => { $('status').textContent = `${text} ${tabs.length + 1} tabs are open.`; };

  function turn(name, isOn) {
    const before = done[name];
    on = on.filter(other => other !== name);
    if (isOn) on.push(name);
    else for (const [id, rule] of reopened) if (rule === name) reopened.delete(id); // It starts afresh when it is turned on again
    update();
    if (name === 'groups') say(isOn ? `Grouped ${done[name]} tabs.` : `Ungrouped ${before} tabs.`);
    else say(isOn ? `Closed ${done[name]}.` : `Reopened ${before}.`);
  }

  function reopen(list) {
    for (const tab of list) reopened.set(tab.id, tab.why);
    update();
    say(`Reopened ${list.length}.`);
  }

  // The focus goes to the next button: the one that was clicked is gone
  function reopenOne(tab) {
    const index = closed.indexOf(tab);
    reopen([tab]);
    const buttons = $('closed').querySelectorAll('button');
    (buttons[Math.min(index, buttons.length - 1)] ?? $('again')).focus();
  }

  function startOver() {
    on = [];
    reopened.clear();
    for (const input of document.querySelectorAll('.rule input')) input.checked = false;
    update();
  }

  document.querySelector('.rules').addEventListener('change', ({ target }) => turn(target.value, target.checked));
  $('more').addEventListener('click', () => { showAll = !showAll; showClosed(); });
  $('all').addEventListener('click', () => { reopen(closed); $('again').focus(); });
  $('again').addEventListener('click', startOver);

  startOver();
}
