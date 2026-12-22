import { test } from 'node:test';
import assert from 'node:assert/strict';
import { friendlyMessage, isTechnicalText, connectionStatus } from '../public/js/friendly.js';

test('technical errors become plain customer messages', () => {
  assert.match(friendlyMessage('HTTP 500 Internal Server Error'), /trouble connecting/i);
  assert.match(friendlyMessage('SQLite database is locked'), /longer than expected/i);
  assert.match(friendlyMessage('Synchronization queue failed'), /waiting to be uploaded/i);
  assert.match(friendlyMessage('Invalid API response'), /couldn't complete this request/i);
  assert.match(friendlyMessage('Licence validation failed'), /couldn't verify your subscription/i);
  assert.match(friendlyMessage({ code: 'subscription_expired', message: 'HTTP 403' }), /couldn't verify your subscription/i);
  assert.match(friendlyMessage('Printer did not respond'), /receipt printer/i);
});

test('friendly server messages pass through and Arabic is provided', () => {
  assert.equal(friendlyMessage({ code: 'bad_credentials', message: 'Email or password is not correct.' }), 'Email or password is not correct.');
  assert.equal(friendlyMessage({ code: 'weak_password', message: 'Use at least 6 characters.' }), 'Use at least 6 characters.');
  assert.match(friendlyMessage('SQLite database is locked', 'ar'), /وقتاً أطول/);
  assert.match(friendlyMessage('HTTP 500', 'ar'), /مشكلة في الاتصال/);
  assert.ok(!/HTTP|SQLite|JSON/.test(friendlyMessage({ message: '{"error":"stack trace"}' })));
});

test('technical detector and connection status wording', () => {
  assert.equal(isTechnicalText('used at least 6 characters'), false);
  assert.equal(isTechnicalText('SQLite database is locked'), true);
  assert.match(connectionStatus({ online: false, pending: 2 }), /Working offline.*waiting to sync/i);
  assert.match(connectionStatus({ online: true, pending: 0 }), /ready to sell/i);
  assert.match(connectionStatus({ online: true, pending: 1 }), /Updating your online dashboard/i);
  assert.match(connectionStatus({ online: true, pending: 0, failed: 1 }), /need your review/i);
});
