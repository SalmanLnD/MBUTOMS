import test from 'node:test';
import assert from 'node:assert/strict';
import { afhCellText, buildAfhMatrix } from './attendanceViews.js';

test('AFH matrix matches by employee ID and includes roster trainers with no returned records', () => {
  const rows = buildAfhMatrix([
    { associate_id: '1', name: 'Same name', date: '2026-11-01', status: 'Present' },
    { associate_id: '2', name: 'Same name', date: '2026-11-01', status: 'Absent' },
    { associate_id: '1', name: 'Same name', date: '2026-11-02', status: 'Present' },
  ], [{ employeeId: '3', name: 'No records yet' }]);
  assert.equal(rows.length, 3);
  assert.equal(rows.find(row => row.employeeId === '1').days.size, 2);
  assert.equal(rows.find(row => row.employeeId === '2').days.get('2026-11-01').status, 'Absent');
  assert.equal(rows.find(row => row.employeeId === '3').days.size, 0);
});

test('AFH status cells retain times, missing punches and authoritative non-binary statuses', () => {
  assert.equal(afhCellText({ status: 'Present', punch_in: '09:15', punch_out: '17:30' }), 'Present (09:15 – 17:30)');
  assert.equal(afhCellText({ status: 'Present', punch_in: '09:15' }), 'Present (09:15 – —)');
  assert.equal(afhCellText({ status: 'Leave' }), 'Leave (— – —)');
  assert.equal(afhCellText(undefined), 'No record');
});
