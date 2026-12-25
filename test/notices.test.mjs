import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('site notice is off or selects a known plain-text message', () => {
  const {active, messages} = JSON.parse(readFileSync('public/notices.json', 'utf8'));
  assert.ok(active === null || (typeof active === 'string' && Object.hasOwn(messages, active)));
  for (const parts of Object.values(messages)) {
    assert.ok(Array.isArray(parts));
    assert.equal(parts.length, 2);
    assert.ok(parts.every(part => typeof part === 'string' && part.trim()));
  }
});
