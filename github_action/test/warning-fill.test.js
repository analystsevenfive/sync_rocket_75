const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRows, selectRow, textToHtml } = require('../../HR/warning-fill');

const header = ['empcode', 'บริษัท', 'ประเภทการเตือน', 'จำนวนครั้ง', 'เรื่อง', 'เนื้อความ', 'ข้อบังคับ', 'ผู้ลงชื่อ'];
const row = ['0426027', 'ภูเก็ต เซเว่นไฟว์', 'หนังสือเตือนด้วยวาจา', '1', 'มาสาย',
  'บรรทัดแรก\nบรรทัด <2>', 'ข้อ 1\nข้อ 2', 'สมชาย'];

test('reads a warning row and splits multi-line rules and signers', () => {
  const result = selectRow(parseRows([header, row]), '0426027');
  assert.equal(result.sheetRow, 2);
  assert.deepEqual(result.rules, ['ข้อ 1', 'ข้อ 2']);
  assert.deepEqual(result.signers, ['สมชาย']);
  assert.equal(result.contentHtml, '<p>บรรทัดแรก</p><p>บรรทัด &lt;2&gt;</p>');
});
test('requires sheet_row when the employee has several rows', () => {
  const rows = parseRows([header, row, row]);
  assert.throws(() => selectRow(rows, '0426027'), /2, 3/);
  assert.equal(selectRow(rows, '0426027', 3).sheetRow, 3);
});
test('rejects unsupported warning type and bad count', () => {
  const damage = row.slice(); damage[2] = 'บันทึกความเสียหาย';
  assert.throws(() => selectRow(parseRows([header, damage]), '0426027'), /ไม่รองรับ/);
  const bad = row.slice(); bad[3] = '7';
  assert.throws(() => selectRow(parseRows([header, bad]), '0426027'), /1-5/);
});
test('rejects a sheet missing columns', () => {
  assert.throws(() => parseRows([header.slice(0, 6), row]), /ข้อบังคับ/);
});
test('blank lines become empty paragraphs', () => {
  assert.equal(textToHtml('a\n\nb'), '<p>a</p><p><br></p><p>b</p>');
});
