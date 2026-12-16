import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import nextConfig from '../next.config.mjs';

const require = createRequire(import.meta.url);
const runtime = require.resolve('next/dist/compiled/mini-css-extract-plugin/hmr/hotModuleReplacement.js');

function rules(dev, isServer) {
  const config = { module: { rules: [] } };
  return nextConfig.webpack(config, { dev, isServer }).module.rules.filter(rule => rule.test?.test(runtime));
}

test('CSS cleanup is scoped to the Webpack development client', () => {
  assert.equal(rules(true, false).length, 1);
  assert.equal(rules(true, true).length, 0);
  assert.equal(rules(false, false).length, 0);
  assert.equal(rules(false, true).length, 0);
});

test('CSS hot reload handles both load and error after the old stylesheet disappears', () => {
  const transform = require(rules(true, false)[0].loader);
  const source = transform(readFileSync(runtime, 'utf8'));
  for (const event of ['load', 'error']) {
    for (const detached of [true, false]) {
      const listeners = {};
      const parent = {
        appendChild() {},
        removeChild(link) { link.parentNode = null; },
      };
      const link = {
        href: 'http://localhost:3000/sample.css',
        parentNode: parent,
        remove() { this.parentNode?.removeChild(this); },
        cloneNode() { return { addEventListener(name, handler) { listeners[name] = handler; } }; },
      };
      const module = { exports: {} };
      vm.runInNewContext(source, {
        module, __dirname: '', clearTimeout, setTimeout: fn => fn(),
        document: { currentScript: { src: 'http://localhost:3000/sample.js' }, querySelectorAll: () => [link] },
      });
      const refresh = module.exports('sample', { locals: true });
      refresh();
      if (detached) parent.removeChild(link);
      listeners[event]();
      assert.equal(link.parentNode, null);
    }
  }
});
