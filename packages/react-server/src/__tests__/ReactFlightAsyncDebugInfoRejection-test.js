/**
 * @jest-environment node
 */
'use strict';

// Debug info can hold a rejected value from a rejection that the server
// component itself caught. Subscribing to it without a rejection handler
// must not turn the already-handled error into an unhandled rejection.
// There are no explicit assertions for the leak: jest fails any test that
// leaks one.

import {patchSetImmediate} from '../../../../scripts/jest/patchSetImmediate';

let ReactServer;
let ReactServerDOMServer;
let ReactServerDOMClient;
let Stream;
let getDebugInfo;

const streamOptions = {
  objectMode: true,
};

describe('ReactFlightAsyncDebugInfoRejection', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.useRealTimers();
    patchSetImmediate();
    global.console = require('console');

    jest.mock('react', () => require('react/react.react-server'));
    jest.mock('react-server-dom-webpack/server', () =>
      jest.requireActual('react-server-dom-webpack/server.node'),
    );
    ReactServer = require('react');
    ReactServerDOMServer = require('react-server-dom-webpack/server');

    jest.resetModules();
    jest.useRealTimers();
    patchSetImmediate();

    __unmockReact();
    jest.unmock('react-server-dom-webpack/server');
    jest.mock('react-server-dom-webpack/client', () =>
      jest.requireActual('react-server-dom-webpack/client.node'),
    );

    ReactServerDOMClient = require('react-server-dom-webpack/client');
    Stream = require('stream');

    getDebugInfo = require('internal-test-utils').getDebugInfo.bind(null, {
      ignoreProps: true,
      useFixedTime: true,
    });
  });

  function finishLoadingStream(readable) {
    return new Promise(resolve => {
      if (readable.readableEnded) {
        resolve();
      } else {
        readable.on('end', () => resolve());
      }
    });
  }

  function flushMacrotasks(count) {
    // Hop a few macrotasks so Node's unhandledRejection notification fires
    // while this test is still running.
    let promise = Promise.resolve();
    for (let i = 0; i < count; i++) {
      promise = promise.then(
        () => new Promise(resolve => setTimeout(resolve, 0)),
      );
    }
    return promise;
  }

  // Renders a component that catches its own rejection after real I/O and
  // reads the result back on the client. The root chunk comes back wrapped
  // in an object because await would unwrap the thenable.
  async function renderAndReadCaughtRejection() {
    function rejectAfterIO() {
      return new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error('boom')), 1);
      });
    }

    async function Component() {
      try {
        await rejectAfterIO();
      } catch (x) {
        // The app code fully handles the rejection. The render succeeds.
      }
      return 'ok';
    }

    const stream = ReactServerDOMServer.renderToPipeableStream(
      ReactServer.createElement(Component),
    );

    const readable = new Stream.PassThrough(streamOptions);
    const rootChunk = ReactServerDOMClient.createFromNodeStream(readable, {
      moduleMap: {},
      moduleLoading: {},
    });
    stream.pipe(readable);

    expect(await rootChunk).toBe('ok');
    await finishLoadingStream(readable);
    return {rootChunk};
  }

  // Returns how many awaited debug values were rejected so tests can assert
  // the interesting case was actually exercised.
  function forEachAwaitedDebugValue(chunk, callback) {
    const debugInfo = chunk._debugInfo || [];
    let rejected = 0;
    for (let i = 0; i < debugInfo.length; i++) {
      const entry = debugInfo[i];
      if (entry.awaited && entry.awaited.value) {
        if (entry.awaited.value.status === 'rejected') {
          rejected++;
        }
        callback(entry.awaited.value);
      }
    }
    return rejected;
  }

  it('processing the RSC stream alone does not leak an unhandled rejection', async () => {
    // The reconstructed error chunk is inert until something subscribes.
    await renderAndReadCaughtRejection();
    await flushMacrotasks(3);
  });

  it('subscribing to the debug value with both callbacks does not leak', async () => {
    // A two-argument .then() handles the rejection.
    const {rootChunk} = await renderAndReadCaughtRejection();
    if (__DEV__) {
      const rejected = forEachAwaitedDebugValue(rootChunk, value => {
        value.then(
          function ignoreValue() {},
          function ignoreReason() {},
        );
      });
      expect(rejected).toBe(1);
    }
    await flushMacrotasks(3);
  });

  it('inspecting the debug value with a one-arg .then() does not leak', async () => {
    // A fulfillment-only subscription, like a DevTools-style inspector.
    const {rootChunk} = await renderAndReadCaughtRejection();
    if (__DEV__) {
      const rejected = forEachAwaitedDebugValue(rootChunk, value => {
        value.then(function inspectValue() {});
      });
      expect(rejected).toBe(1);
    }
    await flushMacrotasks(3);
  });

  it('reading the debug info through getDebugInfo does not leak', async () => {
    // getDebugInfo initializes lazy debug values with a bare .then().
    const {rootChunk} = await renderAndReadCaughtRejection();
    getDebugInfo(rootChunk);
    await flushMacrotasks(3);
  });
});
