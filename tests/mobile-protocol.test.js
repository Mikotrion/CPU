import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLoginLink, formatRemaining } from '../public/mobile/protocol.mjs';

const origin = 'https://behavio.example';
const token = `${'a'.repeat(41)}_-`;
const link = (base = origin, fragment = `token=${token}`) => `${base}/mobile/#${fragment}`;

test('mobile scanner extracts a token only from the configured server', () => {
  assert.equal(parseLoginLink(link(), origin), token);
});

test('mobile scanner accepts a local HTTP server and surrounding paste whitespace', () => {
  const localOrigin = 'http://192.168.1.20:3000';
  assert.equal(parseLoginLink(`  ${link(localOrigin)}\n`, localOrigin), token);
});

test('mobile scanner refuses other hosts, deceptive subdomains and suffixes', () => {
  for (const host of ['https://evil.example', 'https://evil.behavio.example', 'https://behavio.example.evil.example']) {
    assert.throws(() => parseLoginLink(link(host), origin));
  }
});

test('mobile scanner treats a different scheme or port as a different server', () => {
  for (const destination of ['http://behavio.example', 'https://behavio.example:8443']) {
    assert.throws(() => parseLoginLink(link(destination), origin));
  }
});

test('mobile scanner refuses embedded URL credentials', () => {
  for (const destination of ['https://alice@behavio.example', 'https://alice:secret@behavio.example', 'https://behavio.example@evil.example']) {
    assert.throws(() => parseLoginLink(link(destination), origin));
  }
});

test('mobile scanner accepts only the mobile login path', () => {
  for (const path of ['/', '/mobile', '/other/', '/mobile/extra', '//mobile/']) {
    assert.throws(() => parseLoginLink(`${origin}${path}#token=${token}`, origin));
  }
});

test('mobile scanner refuses query parameters even when the hash token is valid', () => {
  for (const query of ['?token=other', '?next=https://evil.example', '?anything=1']) {
    assert.throws(() => parseLoginLink(`${origin}/mobile/${query}#token=${token}`, origin));
  }
});

test('mobile scanner requires exactly one hash token and no extra fragment fields', () => {
  for (const fragment of ['', 'other=value', `token=${token}&token=${token}`, `token=${token}&next=x`, `token=${token}#extra`, `token=${token}&`]) {
    assert.throws(() => parseLoginLink(link(origin, fragment), origin));
  }
});

test('mobile scanner refuses shortened, oversized or non-base64url tokens', () => {
  for (const badToken of ['a'.repeat(42), 'a'.repeat(44), `${'a'.repeat(42)}=`, `${'a'.repeat(42)}+`, `${'a'.repeat(42)}/`, `${'a'.repeat(42)}%`]) {
    assert.throws(() => parseLoginLink(link(origin, `token=${badToken}`), origin));
  }
});

test('mobile scanner rejects unsupported or malformed input without navigation', () => {
  for (const input of [null, undefined, {}, 123, '', '/mobile/#token=a', 'not a URL', 'javascript:alert(1)', 'data:text/plain,QR', 'a'.repeat(2049)]) {
    assert.throws(() => parseLoginLink(input, origin));
  }
});

test('mobile countdown rounds up partial seconds and pads seconds', () => {
  assert.equal(formatRemaining(61000, 0), '1:01');
  assert.equal(formatRemaining(60000, 0), '1:00');
  assert.equal(formatRemaining(1001, 0), '0:02');
  assert.equal(formatRemaining(1, 0), '0:01');
});

test('mobile countdown never displays negative time for an expired code', () => {
  assert.equal(formatRemaining(1000, 1000), '0:00');
  assert.equal(formatRemaining(1000, 60000), '0:00');
});
