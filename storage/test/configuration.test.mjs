import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalStorage, MAX_OBJECT_BYTES } from '../index.mjs';

test('local storage exposes a frozen byte-store interface for valid configuration', () => {
  const adapter = createLocalStorage({ directory: 'fixture-store' });
  assert.equal(Object.isFrozen(adapter), true);
  assert.deepEqual(Object.keys(adapter).sort(), ['delete', 'get', 'put']);
  for (const method of Object.values(adapter)) assert.equal(typeof method, 'function');
  assert.equal(MAX_OBJECT_BYTES, 10 * 1024 * 1024);
  assert.doesNotThrow(() => createLocalStorage({ directory: 'fixture-store', maxBytes: 1 }));
});

test('configuration rejects absent directory and invalid capacity before disk access', () => {
  for (const configuration of [undefined, {}, { directory: '' }, { directory: ' ' },
    { directory: 12 }, { directory: 'fixture-store', maxBytes: 0 },
    { directory: 'fixture-store', maxBytes: 1.5 }, { directory: 'fixture-store', maxBytes: MAX_OBJECT_BYTES + 1 }]) {
    assert.throws(() => createLocalStorage(configuration), /Invalid local object store configuration/);
  }
});
