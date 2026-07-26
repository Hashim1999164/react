/**
 * @jest-environment node
 */

// A prop that makes JSON.stringify of a component's debug info throw (a
// throwing proxy or toJSON getter) degrades the debug info. That must never
// affect the component's actual data.

'use strict';

import {patchSetImmediate} from '../../../../scripts/jest/patchSetImmediate';

let ReactServer;
let ReactServerDOMServer;
let ReactServerDOMClient;
let Stream;

const streamOptions = {
  objectMode: true,
};

describe('ReactFlightHostilePropsDebugInfo', () => {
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

  function delay(timeout) {
    return new Promise(resolve => {
      setTimeout(resolve, timeout);
    });
  }

  // Fails fast if the client blows up while processing the stream instead
  // of timing out waiting for an 'end' event that never comes.
  async function renderAndRead(element) {
    const stream = ReactServerDOMServer.renderToPipeableStream(element);
    const readable = new Stream.PassThrough(streamOptions);
    const result = ReactServerDOMClient.createFromNodeStream(readable, {
      moduleMap: {},
      moduleLoading: {},
    });
    const streamErrored = new Promise((resolve, reject) => {
      readable.on('error', reject);
    });
    stream.pipe(readable);
    const value = await Promise.race([result, streamErrored]);
    await Promise.race([finishLoadingStream(readable), streamErrored]);
    return value;
  }

  // A thenable that behaves like our own ClientReference proxies: it throws
  // for any property access other than the ones the thenable protocol needs.
  function proxyThenable(value) {
    return new Proxy(
      {
        then(resolve) {
          resolve(value);
        },
      },
      {
        get(target, key) {
          if (
            key === 'then' ||
            key === 'status' ||
            key === 'value' ||
            key === 'reason' ||
            key === 'constructor' ||
            typeof key === 'symbol'
          ) {
            return target[key];
          }
          throw new Error('touched forbidden key ' + String(key));
        },
        set(target, key, v) {
          target[key] = v;
          return true;
        },
      },
    );
  }

  it('tolerates a proxy thenable prop on a component that awaits I/O', async () => {
    // I/O created outside any component so the poisoned component info is
    // only referenced by the Child task's awaited debug rows.
    const io1 = delay(1);
    const io2 = delay(10);

    async function Child({data}) {
      // Awaited debug rows flush earlier than the task's own model row.
      await io1;
      await io2;
      return 'child:' + (await data);
    }

    async function App() {
      await io1;
      return [
        'app',
        [
          ReactServer.createElement(Child, {
            key: '0',
            data: proxyThenable('a'),
          }),
        ],
      ];
    }

    const value = await renderAndRead(ReactServer.createElement(App, null));
    expect(value[0]).toBe('app');
  });

  it('tolerates a prop with a throwing toJSON getter on a component that awaits I/O', async () => {
    const hostile = {
      get toJSON() {
        throw new Error('touched forbidden key toJSON');
      },
    };

    const io1 = delay(1);
    const io2 = delay(10);

    async function Child({data}) {
      await io1;
      await io2;
      return 'child';
    }

    async function App() {
      await io1;
      return [
        'app',
        [ReactServer.createElement(Child, {key: '0', data: hostile})],
      ];
    }

    const value = await renderAndRead(ReactServer.createElement(App, null));
    expect(value[0]).toBe('app');
  });

  // Every consumer that attaches raw .then() callbacks in this path already
  // guards against multiple settles.
  it('tolerates a userland thenable prop that resolves twice', async () => {
    const evilThenable = {
      then(resolve) {
        resolve('a');
        resolve('b');
      },
    };

    async function Child({data}) {
      return 'child:' + (await data);
    }

    function App() {
      return ReactServer.createElement(Child, {data: evilThenable});
    }

    const value = await renderAndRead(ReactServer.createElement(App, null));
    expect(value).toBe('child:a');
  });
});
