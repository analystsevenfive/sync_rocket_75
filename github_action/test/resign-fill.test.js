const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRows, selectEmployee } = require('../../HR/resign-fill');

const header = [
  'empcode', 'name', 'surname', 'orgcode', 'department', 'position', 'level',
  'work email', 'personal email', 'working age', 'working status', 'วันที่เริ่มงาน',
  'วันทำงานสุดท้าย', 'วันที่พ้นสภาพ', 'สาเหตุลาออก', 'update statatus rocket'
];
const employee = [
  '0426027', 'บดินทร์', 'อจละนันท์', 'BB', 'แผนกคลังสินค้า', 'ผู้จัดการแผนกคลังสินค้า',
  'L-07', '', '', '0 ปี 0 เดือน 6 วัน', 'Resign', '02/11/2026', '07/11/2026',
  '08/11/2026', 'ไม่ผ่านทดลองงาน', 'approve update rocket'
];

test('reads resignation row including reason', () => {
  const row = selectEmployee(parseRows([header, employee]), '0426027');
  assert.equal(row.lastDay, '07/11/2026');
  assert.equal(row.effectiveDate, '08/11/2026');
  assert.equal(row.reason, 'ไม่ผ่านทดลองงาน');
});
test('accepts an approved row whose web hr status is still Working', () => {
  const working = employee.slice();
  working[10] = 'Working';
  assert.equal(selectEmployee(parseRows([header, working]), '0426027').code, '0426027');
});
test('rejects a Resign row that is not approved for Rocket', () => {
  const pending = employee.slice();
  pending[15] = '';
  assert.throws(() => selectEmployee(parseRows([header, pending]), '0426027'), /ยังไม่อนุมัติ/);
});
test('rejects a sheet without the approval column', () => {
  assert.throws(() => parseRows([header.slice(0, 15), employee.slice(0, 15)]), /update statatus rocket/);
});
test('rejects duplicate employee codes', () => {
  assert.throws(() => selectEmployee(parseRows([header, employee, employee]), '0426027'), /ซ้ำ 2 แถว/);
});
test('reads the live sheet layout (working status web hr / สาเหตุ)', () => {
  const liveHeader = [
    'empcode', 'name', 'surname', 'วันที่เริ่มงาน', 'วันทำงานสุดท้าย', 'วันที่พ้นสภาพ', 'สาเหตุ',
    'หมายเหตุ', 'working status web hr', 'working status rocket', 'update statatus rocket',
    'update statatus rocket', 'empcode', 'working status rocket'
  ];
  const liveRow = [
    '0125028', 'พลกฤษณ์', 'สุขล้อม', '01/07/2025', '14/11/2026', '15/11/2026',
    'ออกผิดระเบียบ ไม่แจ้งก่อน 30 วัน', 'แจ้งลาออกไม่ถูกต้องตามระเบียบของบริษัท', 'Resign', '', 'approve update rocket'
  ];
  const row = selectEmployee(parseRows([liveHeader, liveRow]), '0125028');
  assert.equal(row.status, 'Resign');
  assert.equal(row.lastDay, '14/11/2026');
  assert.equal(row.effectiveDate, '15/11/2026');
  assert.equal(row.reason, 'ออกผิดระเบียบ ไม่แจ้งก่อน 30 วัน');
});
test('ALL mode selects every approved row in sheet order and reports invalid ones', () => {
  const { selectApproved } = require('../../HR/resign-fill');
  const second = employee.slice();
  second[0] = '0426028';
  const notApproved = employee.slice();
  notApproved[0] = '0426029';
  notApproved[15] = '';
  const missingReason = employee.slice();
  missingReason[0] = '0426030';
  missingReason[14] = '';
  const { ready, invalid } = selectApproved(parseRows([header, employee, notApproved, second, missingReason]));
  assert.deepEqual(ready.map(row => row.code), ['0426027', '0426028']);
  assert.deepEqual(invalid.map(item => [item.code, item.sheetRow]), [['0426030', 5]]);
  assert.match(invalid[0].error, /สาเหตุลาออกว่าง/);
});
test('ALL mode refuses duplicate employee codes instead of filling twice', () => {
  const { selectApproved } = require('../../HR/resign-fill');
  const { ready, invalid } = selectApproved(parseRows([header, employee, employee]));
  assert.equal(ready.length, 0);
  assert.equal(invalid.length, 2);
  assert.match(invalid[0].error, /ซ้ำ 2 แถว/);
});
