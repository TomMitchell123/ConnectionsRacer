import { createHash } from 'crypto';
import { formatDuration, formatLongDate, guestNameFromDigest, initial, solveRate } from './utils/format';
const { guestName: serverGuestName } = require('../../server/utils/identity');

test('formats durations as m:ss', () => {
  expect(formatDuration(0)).toBe('0:00');
  expect(formatDuration(83.4)).toBe('1:23');
  expect(formatDuration(null)).toBe('-');
});

test('reads daily dates as calendar dates', () => {
  expect(formatLongDate('2026-10-13')).toBe('Tuesday, October 13');
});

test('guest names match the server format', () => {
  const id = 'guest_1791954697315_5q34008p';
  const digest = createHash('sha256').update(id).digest();
  expect(guestNameFromDigest(digest)).toBe(serverGuestName(id));
});

test('solve rate and initials', () => {
  expect(solveRate(1, 3)).toBe('33.3%');
  expect(solveRate(0, 0)).toBe('0.0%');
  expect(initial('maya_k')).toBe('M');
});
