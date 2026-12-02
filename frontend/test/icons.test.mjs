import test from 'node:test';
import assert from 'node:assert/strict';
import { icon } from '../public/icons.mjs';

function fakeDocument() {
  return { createElementNS(namespace, tag) {
    const classes = [];
    return { namespace, tag, attributes: {}, children: [], classes,
      setAttribute(key, value) { this.attributes[key] = value; },
      append(child) { this.children.push(child); },
      classList: { add(value) { classes.push(value); } } };
  } };
}

test('navigation icons have SVG geometry and decorative accessibility attributes', () => {
  const previous = globalThis.document;
  globalThis.document = fakeDocument();
  try {
    const home = icon('home');
    const chat = icon('chat');
    assert.equal(home.namespace, 'http://www.w3.org/2000/svg');
    assert.equal(home.tag, 'svg');
    assert.equal(home.attributes.viewBox, '0 0 24 24');
    assert.equal(home.attributes['aria-hidden'], 'true');
    assert.equal(home.attributes.focusable, 'false');
    assert.deepEqual(home.classes, ['icon']);
    assert.equal(home.children.length, 1);
    assert.equal(home.children[0].tag, 'path');
    assert.ok(home.children[0].attributes.d);
    assert.notEqual(chat.children[0].attributes.d, home.children[0].attributes.d);
    assert.equal(icon('unrecognized').children[0].attributes.d, home.children[0].attributes.d);
    assert.notEqual(icon('home'), home);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});
