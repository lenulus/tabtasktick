/**
 * Custom Jest environment that adds structuredClone to jsdom
 *
 * Fixes fake-indexeddb compatibility issue where jsdom doesn't expose
 * Node.js's native structuredClone (available in Node 17+).
 *
 * Solution from: https://github.com/dumbmatter/fakeIndexedDB/issues/88
 */

import { TestEnvironment } from 'jest-environment-jsdom';

class JSDOMEnvironmentWithStructuredClone extends TestEnvironment {
  constructor(...args) {
    super(...args);

    // Add Node.js's native structuredClone to the jsdom global scope
    // This is required for fake-indexeddb to properly clone indexed objects
    this.global.structuredClone = structuredClone;
  }
}

export default JSDOMEnvironmentWithStructuredClone;
