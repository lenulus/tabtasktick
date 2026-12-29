/**
 * Text that others write (page titles, group names, imported data) must never become part of our
 * pages as HTML. The rule finds the places where it would, and the last test applies it to every
 * page of the extension.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { Linter } from 'eslint';
import rule from '../eslint-plugin-local/no-unescaped-html.js';

const linter = new Linter();
const config = {
  plugins: { local: { rules: { 'no-unescaped-html': rule } } },
  rules: { 'local/no-unescaped-html': 'error' },
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module' }
};

/** The values that the rule reports */
function reported(code) {
  return linter.verify(code, config).map(({ line, column, endColumn, message }) =>
    (message.includes('unescaped') ? code.split('\n')[line - 1].slice(column - 1, endColumn - 1) : message));
}

describe('no-unescaped-html', () => {
  test.each([
    ['text', 'el.innerHTML = `<b>${tab.title}</b>`;', 'tab.title'],
    ['an attribute', 'const html = `<b title="${tab.title}">x</b>`;', 'tab.title'],
    ['a value that is assigned directly', 'el.innerHTML = tab.title;', 'tab.title'],
    ['outerHTML', 'el.outerHTML = tab.title;', 'tab.title'],
    ['insertAdjacentHTML', 'el.insertAdjacentHTML("beforeend", tab.title);', 'tab.title'],
    ['strings put together with +', 'el.innerHTML = "<b>" + tab.title + "</b>";', '"<b>" + tab.title + "</b>"'],
    ['a parameter', 'function show(name) { el.innerHTML = `<b>${name}</b>`; }', 'name'],
    ['a variable that holds such a value', 'const name = tab.title; el.innerHTML = `<b>${name}</b>`;', 'name'],
    ['a variable that gets such a value later', 'let name = ""; name = tab.title; el.innerHTML = `<b>${name}</b>`;', 'name'],
    ['a function that returns such a value', 'const label = tab => tab.title; el.innerHTML = `<b>${label(tab)}</b>`;', 'label(tab)'],
    ['a function of another file', 'import { label } from "./x.js"; el.innerHTML = `<b>${label(tab)}</b>`;', 'label(tab)'],
    ['a value inside a translated text', 'el.innerHTML = `<b>${t("key", tab.title)}</b>`;', 't("key", tab.title)'],
    ['a fallback', 'el.innerHTML = `<b>${tab.title || "Untitled"}</b>`;', 'tab.title || "Untitled"'],
    ['one branch of a condition', 'el.innerHTML = `<b>${ok ? "yes" : tab.title}</b>`;', 'ok ? "yes" : tab.title'],
    ['a list', 'el.innerHTML = `<b>${tabs.map(tab => tab.title).join("")}</b>`;', 'tabs.map(tab => tab.title).join("")'],
    ['values collected in an array', 'const rows = []; rows.push(tab.title); el.innerHTML = `<b>${rows.join("")}</b>`;', 'rows.join("")']
  ])('reports %s', (name, code, value) => {
    expect(reported(code)).toEqual([value]);
  });

  test.each([
    ['escaped values', 'el.innerHTML = `<b style="color: ${safeColor(c, "red")}">${escapeHtml(tab.title)}</b>`;'],
    ['a variable that holds an escaped value', 'const name = escapeHtml(tab.title); el.innerHTML = `<b>${name}</b>`;'],
    ['numbers', 'el.innerHTML = `<b>${tabs.length} ${size.toFixed(1)} ${Math.round(x)} ${a - b}</b>`;'],
    ['translations', 'el.innerHTML = `<b>${t("key")} ${t("key", String(tabs.length))}</b>`;'],
    ['nested HTML', 'el.innerHTML = `<ul>${tabs.map(tab => `<li>${escapeHtml(tab.title)}</li>`).join("")}</ul>`;'],
    ['HTML that is put together in steps', 'let html = "<ul>"; html += `<li>${escapeHtml(x)}</li>`; el.innerHTML = html;'],
    ['the lookup of a fixed value', 'const icons = { a: "A" }; el.innerHTML = `<b>${icons[tab.kind] || "?"}</b>`;'],
    ['a method that returns HTML', 'class V { row(tab) { return `<b>${escapeHtml(tab.title)}</b>`; } show() { el.innerHTML = this.row(tab); } }'],
    ['HTML from a caller, by its name', 'function show(bodyHtml) { el.innerHTML = `<b>${bodyHtml}</b>`; }'],
    ['text that is not HTML', 'const message = `Closed ${tab.title}`; el.textContent = tab.title;']
  ])('accepts %s', (name, code) => {
    expect(reported(code)).toEqual([]);
  });

  test('checks HTML inside HTML', () => {
    expect(reported('el.innerHTML = `<ul>${tabs.map(tab => `<li>${tab.title}</li>`).join("")}</ul>`;')).toEqual(['tab.title']);
  });

  test('no page of the extension inserts unescaped values', () => {
    const files = ['components', 'dashboard', 'lib', 'options', 'popup', 'services', 'sidepanel', 'test-panel']
      .flatMap(dir => readdirSync(dir, { recursive: true }).map(file => `${dir}/${file}`))
      .filter(file => file.endsWith('.js') && !file.endsWith('.min.js'));

    expect(files.length).toBeGreaterThan(80);
    expect(files.flatMap(file => reported(readFileSync(file, 'utf8')).map(value => `${file}: ${value}`))).toEqual([]);
  }, 30000);
});
