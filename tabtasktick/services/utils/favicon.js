/**
 * @file favicon - Icons of web pages
 *
 * @module services/utils/favicon
 * @architecture Utility Service. Pure function.
 */

/**
 * Address of a page's icon in Chrome's own icon store. Chrome answers from what it saved while the
 * user browsed, and with a globe for pages that it does not know. Nothing is sent to a website.
 *
 * Do not show `tab.favIconUrl` directly: that asks the website for the icon, each time it is shown
 * and even for tabs that are closed. Needs the "favicon" permission.
 *
 * @param {string} [pageUrl] - Address of the page
 * @returns {string}
 */
export function getFaviconUrl(pageUrl) {
  // Twice the size at which icons are shown, for screens with a high resolution
  return chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(pageUrl || 'about:blank')}&size=32`);
}
