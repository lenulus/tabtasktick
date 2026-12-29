/**
 * What happens when there is no space left for the database.
 *
 * This has its own file, and with it its own profile: after a write, Chrome remembers for a while
 * how much space there is and would not notice the limit that this test sets.
 */

import { test, expect } from './fixtures/extension.js';

test('a full disk is reported with what to do about it', async ({ testPage, context, extensionId }) => {
  const chromeSettings = await context.newCDPSession(testPage);
  const origin = `chrome-extension://${extensionId}`;
  const create = name => testPage.evaluate(
    params => chrome.runtime.sendMessage({ action: 'createCollection', params }), { name });

  await chromeSettings.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1000 });
  expect(await create('Too much')).toMatchObject({
    error: 'IndexedDB quota exceeded. Try deleting old collections or archiving data.'
  });

  await chromeSettings.send('Storage.overrideQuotaForOrigin', { origin }); // Back to normal
  expect(await create('Fits')).toMatchObject({ success: true, collection: { name: 'Fits' } });
  const { collections } = await testPage.evaluate(() => chrome.runtime.sendMessage({ action: 'getCollections' }));
  expect(collections.map(({ name }) => name)).toEqual(['Fits']);
});
