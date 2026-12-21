import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import Trainer from '../../models/Trainer.js';
import TrainerDailyAttendance from '../../models/TrainerDailyAttendance.js';
import Leave from '../../models/Leave.js';
import Schedule from '../../models/Schedule.js';
import Subject from '../../models/Subject.js';
import User from '../../models/User.js';
import ClassCancellation from '../../models/ClassCancellation.js';
import OfficialHoliday from '../../models/OfficialHoliday.js';
import { clearSubjectStartDateCache } from '../../utils/subjectStartDate.js';
import {
  buildTrainerAttendanceExportPayload,
  getAttendanceExportMonthKeys,
} from '../../utils/trainerAttendanceExport.js';

const query = rows => ({
  select() { return this; },
  populate() { return this; },
  sort() { return this; },
  lean: async () => rows,
  then(resolve, reject) { return Promise.resolve(rows).then(resolve, reject); },
});

const loadAppsScriptContext = () => {
  const script = fs.readFileSync(new URL('../../templates/trainer-attendance-sync.gs', import.meta.url), 'utf8');
  const ctx = vm.createContext({
    Utilities: { formatDate: date => date.toISOString().slice(0, 10) },
    SpreadsheetApp: { flush() {} },
  });
  vm.runInContext(script, ctx);
  return ctx;
};

test('attendance export months start in July 2026 and end at the current month', () => {
  const months = getAttendanceExportMonthKeys();
  assert.equal(months[0], '2026-07');
  assert.ok(months.length >= 1);
  assert.equal(new Set(months).size, months.length);

  const now = new Date();
  const expectedEnd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  assert.equal(months[months.length - 1], expectedEnd);
});

test('December blank working-day IT defaults are exported as authoritative so Google Sheets replaces blank cells', async t => {
  const trainer = { _id: 'trainer-1', name: 'Trainer One', employeeId: '135402', joiningDate: '2026-07-01' };
  t.mock.method(Trainer, 'find', () => query([trainer]));
  t.mock.method(Trainer, 'findOne', () => query(null));
  t.mock.method(User, 'find', () => query([]));
  t.mock.method(Subject, 'find', () => query([]));
  t.mock.method(Schedule, 'find', () => query([]));
  t.mock.method(ClassCancellation, 'find', () => query([]));
  t.mock.method(OfficialHoliday, 'find', () => query([]));
  t.mock.method(TrainerDailyAttendance, 'find', () => query([]));
  t.mock.method(Leave, 'find', () => query([]));
  clearSubjectStartDateCache();

  const payload = await buildTrainerAttendanceExportPayload();
  const dec09Index = payload.rows[0].indexOf('09 Dec 2026');
  const dec10Index = payload.rows[0].indexOf('10 Dec 2026');
  assert.ok(dec09Index >= 2);
  assert.ok(dec10Index >= 2);
  assert.equal(payload.rows[2][dec09Index], 'IT');
  assert.equal(payload.rows[2][dec09Index + 1], 7);
  assert.equal(payload.rows[2][dec10Index], 'IT');
  assert.equal(payload.rows[2][dec10Index + 1], 7);

  assert.ok(payload.authoritativeDates.some(entry => entry.employeeId === '135402' && entry.date === '2026-12-09'));
  assert.ok(payload.authoritativeDates.some(entry => entry.employeeId === '135402' && entry.date === '2026-12-10'));
  // Pre-December historical sheet values without logs must remain non-authoritative so history is preserved.
  assert.ok(!payload.authoritativeDates.some(entry => entry.employeeId === '135402' && entry.date === '2026-07-01'));

  const ctx = loadAppsScriptContext();
  const sheetHeaders = payload.rows.slice(0, 2);
  const staleSheetRow = payload.rows[2].slice();
  const jul01Index = payload.rows[0].indexOf('01 Jul 2026');
  staleSheetRow[jul01Index] = 'CT27004';
  staleSheetRow[dec09Index] = '';
  staleSheetRow[dec09Index + 1] = 0;

  const merged = ctx.mergeAttendanceHistory(
    payload.rows,
    [{ headers: sheetHeaders, row: staleSheetRow }],
    payload.authoritativeDates,
    '2026-12-10'
  );
  assert.equal(merged[2][jul01Index], 'CT27004');
  assert.equal(merged[2][dec09Index], 'IT');
  assert.equal(merged[2][dec09Index + 1], 7);
});

test('December exits exclude Padarthi Bhargavi (135938) and mark Jahnavi (135890) Exit on and after 25 Dec', async t => {
  const bhargavi = {
    _id: 'bhargavi',
    name: 'Padarthi Bhargavi',
    employeeId: '135938',
    status: 'archived',
    employmentStatus: 'relocated',
    resignationDate: new Date('2026-12-20T00:00:00.000Z'),
    roleTransferEffectiveDate: new Date('2026-12-20T00:00:00.000Z'),
    joiningDate: new Date('2026-07-01T00:00:00.000Z'),
  };
  const jahnavi = {
    _id: 'jahnavi',
    name: 'Mangalagiri Jahnavi',
    employeeId: '135890',
    status: 'archived',
    employmentStatus: 'relocated',
    resignationDate: new Date('2026-12-24T00:00:00.000Z'),
    roleTransferEffectiveDate: new Date('2026-12-25T00:00:00.000Z'),
    joiningDate: new Date('2026-07-01T00:00:00.000Z'),
  };
  t.mock.method(Trainer, 'find', filter => {
    if (filter?.$or) return query([bhargavi, jahnavi]);
    return query([]);
  });
  t.mock.method(Trainer, 'findOne', () => query(null));
  t.mock.method(User, 'find', () => query([]));
  t.mock.method(Subject, 'find', () => query([]));
  t.mock.method(Schedule, 'find', () => query([]));
  t.mock.method(ClassCancellation, 'find', () => query([]));
  t.mock.method(OfficialHoliday, 'find', () => query([]));
  t.mock.method(TrainerDailyAttendance, 'find', () => query([]));
  t.mock.method(Leave, 'find', () => query([]));
  clearSubjectStartDateCache();

  const payload = await buildTrainerAttendanceExportPayload();
  const exitRows = payload.decemberExits.rows;
  assert.equal(exitRows.some(r => String(r[1]) === '135938'), false);
  const jahnaviRow = exitRows.find(r => String(r[1]) === '135890');
  assert.ok(jahnaviRow);
  const header = exitRows[0];
  assert.equal(jahnaviRow[2], '24 Dec 2026');
  assert.notEqual(jahnaviRow[header.indexOf('24 Dec 2026')], 'Exit');
  for (const day of ['25', '26', '27', '28', '29', '30', '31']) {
    assert.equal(jahnaviRow[header.indexOf(`${day} Dec 2026`)], 'Exit');
  }
});
