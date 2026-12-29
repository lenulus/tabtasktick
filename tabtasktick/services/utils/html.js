/**
 * @file html - Makes values safe to insert into HTML
 *
 * @description
 * Page titles, addresses, group names and imported data are written by others. Inserted into HTML
 * as they are, they can add elements to our pages: a page's title could send the dashboard to
 * another website. Pass every value through escapeHtml(), or set it with `textContent`.
 *
 * The lint rule `local/no-unescaped-html` reports values that are not escaped.
 *
 * @module services/utils/html
 * @architecture Utility Service. Pure functions.
 */

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

const CSS_COLOR = /^(#[0-9a-f]{3,8}|[a-z]+|(rgb|hsl)a?\([\d\s.,%/]+\))$/i;

/**
 * Escape a value for use in HTML, as text or inside a quoted attribute.
 *
 * @param {*} value - Text or number. null and undefined give an empty string
 * @returns {string}
 *
 * @example
 * element.innerHTML = `<span title="${escapeHtml(tab.title)}">${escapeHtml(tab.title)}</span>`;
 */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ENTITIES[character]);
}

/**
 * Make sure that a value is a color and nothing more, for use in a `style` attribute.
 * Escaping is not enough there: `red; background: url(...)` would add a style and load an image.
 *
 * @param {*} color - Such as '#667eea', 'blue' or 'hsl(120, 70%, 50%)'
 * @param {string} fallback - Color to use if the value is not a color
 * @returns {string}
 */
export function safeColor(color, fallback) {
  return typeof color === 'string' && CSS_COLOR.test(color) ? color : fallback;
}
