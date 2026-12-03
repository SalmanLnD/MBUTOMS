import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarWeeks, monthCalendarDates } from './trainerCalendarDates.js';

test('trainer calendar includes every real date once in Monday-first weeks', () => {
  const november = calendarWeeks('2026-11');
  assert.deepEqual(november[0], [null, null, null, null, null, null, '2026-11-01']);
  assert.equal(november.at(-1)[0], '2026-11-30');
  assert.equal(november.length, 6);
  assert.deepEqual(november.flat().filter(Boolean), monthCalendarDates('2026-11'));
  assert.equal(monthCalendarDates('2028-02').length, 29);
  assert.equal(calendarWeeks('2026-12')[0][1], '2026-12-01');
  for (const month of ['2026-11', '2026-12', '2027-02', '2028-02']) {
    assert.ok(calendarWeeks(month).every(week => week.length === 7));
    assert.deepEqual(calendarWeeks(month).flat().filter(Boolean), monthCalendarDates(month));
  }
});
