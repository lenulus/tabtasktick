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

  const LIMIT = 20;
  const open = tab => tabs.filter(other => other.site === tab.site && other.title === tab.title);

  // What each rule would act on now
  const RULES = {
    duplicates: () => tabs.filter(tab => !tab.reopened && open(tab).some(copy => copy.unused < tab.unused)),
    meetings: () => tabs.filter(tab => !tab.reopened && tab.site === 'meet'),
    chats: () => tabs.filter(tab => !tab.reopened && tab.site === 'ai' && tab.unused >= 7),
    media: () => tabs.filter(tab => !tab.reopened && tab.site === 'video' && tab.unused >= 1),
    groups: () => tabs.filter(tab => !tab.group && tabs.filter(other => other.site === tab.site).length > 2 && SITES[tab.site][2]),
    limit: () => tabs.filter(tab => !tab.reopened).sort((a, b) => b.unused - a.unused).slice(0, Math.max(0, tabs.length + 1 - LIMIT))
  };

  let tabs, closed, done;

  function reset() {
    tabs = TABS.map(tab => ({ ...tab }));
    closed = [
      { id: 90, site: 'docs', title: 'Press release, draft 1', unused: 3, why: 'duplicates', day: 'Yesterday' },
      { id: 91, site: 'meet', title: 'Design review - Zoom', unused: 1, why: 'meetings', day: 'Yesterday' },
      { id: 92, site: 'ai', title: 'Gift for a runner', unused: 8, why: 'chats', day: 'Yesterday' }
    ];
    done = {};
    for (const input of document.querySelectorAll('.rule input')) input.checked = false;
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

  function showStrip() {
    const elements = [];
    let group;
    for (const tab of tabs) {
      if (tab.group && tab.group !== group) {
        const chip = node('div', { className: 'chip', textContent: SITES[tab.group][2] });
        chip.style.setProperty('--group', `var(--${GROUP_COLORS[tab.group]})`);
        elements.push(chip);
      }
      group = tab.group;
      elements.push(tab.element = showTab(tab));
    }
    strip.replaceChildren(here, ...elements);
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
      const number = input.checked ? done[name] : RULES[name]().length;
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

  const wait = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 340;
  let timer;

  function run(name) {
    const found = RULES[name]();
    done[name] = found.length;
    clearTimeout(timer);
    if (name === 'groups') {
      for (const tab of found) tab.group = tab.site;
      tabs = [...tabs.filter(tab => !tab.group), ...Object.keys(GROUP_COLORS).flatMap(site => tabs.filter(tab => tab.group === site))];
      showStrip();
    } else {
      tabs = tabs.filter(tab => !found.includes(tab));
      closed = [...found.map(tab => ({ ...tab, why: name, day: 'Just now' })), ...closed];
      for (const { element } of found) element.classList.add('gone');
      timer = setTimeout(showStrip, wait);
    }
    showNumbers();
    showClosed();
    say(name === 'groups' ? `Grouped ${found.length} tabs.` : `Closed ${found.length}. ${tabs.length + 1} tabs are open.`);
  }

  const say = text => { $('status').textContent = text; };

  // The focus goes to the next button: the one that was clicked is gone
  function reopenOne(tab) {
    const index = closed.indexOf(tab);
    reopen([tab]);
    const buttons = $('closed').querySelectorAll('button');
    (buttons[Math.min(index, buttons.length - 1)] ?? $('again')).focus();
  }

  function reopen(list) {
    clearTimeout(timer);
    closed = closed.filter(tab => !list.includes(tab));
    tabs = [...tabs, ...list.map(tab => ({ ...tab, reopened: true }))].sort((a, b) => (a.group ? 1 : 0) - (b.group ? 1 : 0)
      || (a.group ? Object.keys(GROUP_COLORS).indexOf(a.group) - Object.keys(GROUP_COLORS).indexOf(b.group) : 0) || a.id - b.id);
    showStrip();
    showNumbers();
    showClosed();
    say(`Reopened ${list.length}. ${tabs.length + 1} tabs are open.`);
  }

  document.querySelector('.rules').addEventListener('change', ({ target }) => {
    if (target.checked) run(target.value);
    else showNumbers();
  });
  $('more').addEventListener('click', () => { showAll = !showAll; showClosed(); });
  $('all').addEventListener('click', () => { reopen(closed); $('again').focus(); });
  $('again').addEventListener('click', () => { reset(); showStrip(); showNumbers(); showClosed(); });

  reset();
  showStrip();
  showNumbers();
  showClosed();
}
