/**
 * Local ESLint plugin for TabMaster Pro
 *
 * Contains custom rules specific to this project's architecture and constraints.
 */

import noAsyncChromeListener from './no-async-chrome-listener.js';
import noHardcodedUiString from './no-hardcoded-ui-string.js';
import noUnescapedHtml from './no-unescaped-html.js';

export default {
  rules: {
    'no-async-chrome-listener': noAsyncChromeListener,
    'no-hardcoded-ui-string': noHardcodedUiString,
    'no-unescaped-html': noUnescapedHtml
  }
};
