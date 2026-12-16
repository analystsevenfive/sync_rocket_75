/**
 * WARNING FILL — GitHub Actions / Playwright
 * อ่านแถวจากแท็บ warning_form แล้วกรอกฟอร์ม https://rocket75.com/hr/warning_card_content.php
 * MODE=dry-run กรอกและตรวจสอบโดยไม่บันทึก
 * MODE=submit บันทึกจริงเมื่อ CONFIRM_SUBMIT="SUBMIT <รหัสพนักงาน>"
 * ช่อง "ข้อบังคับ" และ "ผู้ลงชื่อ" ใส่ได้หลายรายการ โดยขึ้นบรรทัดใหม่ (Alt+Enter) ในเซลล์เดียว
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const rocket = require('../github_action/lib/rocket-client');
const sheetsLib = require('../github_action/lib/sheets-client');

const SOURCE_SPREADSHEET_ID = '1ZAwFNUAlawqkaOtifElf5o7X9K8r47Id3b-7StQ8O2w';
const SOURCE_SHEET_NAME = 'warning_form';
const ROCKET_URL = 'https://rocket75.com/hr/warning_card_content.php';
const SCREENSHOT_DIR = path.resolve(process.env.SCREENSHOT_DIR || 'warning-artifacts');
const REQUIRED_HEADERS = {
  code: 'empcode', company: 'บริษัท', type: 'ประเภทการเตือน', count: 'จำนวนครั้ง',
  title: 'เรื่อง', content: 'เนื้อความ', rules: 'ข้อบังคับ', signers: 'ผู้ลงชื่อ'
};
const WARNING_TYPES = ['หนังสือเตือนด้วยวาจา', 'หนังสือเตือนลายลักษณ์อักษร', 'หนังสือเตือนภายใน'];
const compact = value => String(value || '').replace(/\s+/g, '').toLowerCase();

function splitList(value) {
  return String(value || '').split(/\r?\n/).map(item => item.trim()).filter(Boolean);
}

function textToHtml(text) {
  const escape = line => line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return String(text || '').split(/\r?\n/).map(line => `<p>${escape(line) || '<br>'}</p>`).join('');
}

function parseRows(values) {
  const [header = [], ...rows] = values || [];
  const names = header.map(value => String(value || '').trim().toLowerCase());
  const indexes = {};
  const missing = [];
  for (const [key, label] of Object.entries(REQUIRED_HEADERS)) {
    indexes[key] = names.indexOf(label.toLowerCase());
    if (indexes[key] < 0) missing.push(label);
  }
  if (missing.length) throw new Error(`Sheet is missing columns: ${missing.join(', ')}`);
  return rows.map((row, offset) => ({
    sheetRow: offset + 2,
    ...Object.fromEntries(Object.keys(REQUIRED_HEADERS).map(key =>
      [key, String(row[indexes[key]] == null ? '' : row[indexes[key]]).trim()]))
  })).filter(row => row.code);
}

function selectRow(rows, employeeCode, sheetRow) {
  let matches = rows.filter(row => row.code === employeeCode);
  if (sheetRow) matches = matches.filter(row => row.sheetRow === sheetRow);
  const where = sheetRow ? ` แถว ${sheetRow}` : '';
  if (!matches.length) throw new Error(`ไม่พบรหัส ${employeeCode}${where} ในแท็บ ${SOURCE_SHEET_NAME}`);
  if (matches.length > 1) {
    throw new Error(`พบรหัส ${employeeCode} ${matches.length} แถว (${matches.map(r => r.sheetRow).join(', ')}) ` +
      'ให้ระบุ sheet_row ตอนกด Run');
  }
  const row = matches[0];
  if (!row.company) throw new Error('บริษัทว่าง');
  if (!WARNING_TYPES.some(type => compact(type) === compact(row.type))) {
    throw new Error(`ประเภทการเตือน "${row.type}" ไม่รองรับ (ใช้ได้: ${WARNING_TYPES.join(', ')})`);
  }
  if (!/^[1-5]$/.test(row.count)) throw new Error(`จำนวนครั้งต้องเป็น 1-5: ${row.count || '(ว่าง)'}`);
  if (!row.title) throw new Error('เรื่องว่าง');
  return { ...row, rules: splitList(row.rules), signers: splitList(row.signers), contentHtml: textToHtml(row.content) };
}

async function readRow(employeeCode, sheetRow) {
  const sheets = await sheetsLib.getSheetsClient();
  const result = await sheets.spreadsheets.values.get({
    spreadsheetId: SOURCE_SPREADSHEET_ID, range: `'${SOURCE_SHEET_NAME}'!A:Z`
  });
  return selectRow(parseRows(result.data.values || []), employeeCode, sheetRow);
}

// ทำงานในหน้า Rocket: ใช้ jQuery/select2/summernote ของหน้าเว็บเอง
async function fillInBrowser(data) {
  const $ = window.jQuery;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const compactText = value => String(value || '').replace(/\s+/g, '').toLowerCase();
  const waitFor = async (check, label, timeout = 20000) => {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (check()) return;
      await sleep(200);
    }
    throw new Error(`รอ${label}นานเกินไป`);
  };
  const idle = label => waitFor(() => $.active === 0, label);
  const pickOption = (select, wanted, label) => {
    const options = [...select.options].filter(option => option.value !== '');
    let match = options.filter(option => compactText(option.textContent) === compactText(wanted));
    if (!match.length) match = options.filter(option => compactText(option.textContent).includes(compactText(wanted)));
    if (match.length !== 1) {
      const sample = options.slice(0, 15).map(option => option.textContent.trim()).join(' | ');
      throw new Error(`${label} "${wanted}" พบ ${match.length} ตัวเลือก (ตัวอย่างที่มี: ${sample})`);
    }
    $(select).val(match[0].value).trigger('change');
    return match[0].textContent.trim();
  };

  await idle('หน้าฟอร์มโหลด');
  // ประเภทการเตือนต้องตั้งก่อน เพราะ GetForm() จะโหลดฟอร์มเนื้อหาใหม่ทั้งหมด
  const typeSelect = document.querySelector('select[name="warning_type"]');
  const typeText = pickOption(typeSelect, data.type, 'ประเภทการเตือน');
  await sleep(300);
  await idle('ฟอร์มตามประเภทการเตือน');
  await waitFor(() => document.querySelector('#warning_card_name') &&
    $('#show_form textarea.summernote').first().next('.note-editor').length, 'ช่องเนื้อความ');

  const company = pickOption(document.getElementById('area_id'), data.company, 'บริษัท');
  const count = pickOption(document.getElementById('warning_list'), data.count, 'จำนวนครั้ง');
  document.getElementById('warning_card_name').value = data.title;

  const recipientSelect = document.querySelector('select[name="to_user_id"]');
  const recipientOptions = [...recipientSelect.options].filter(option =>
    option.textContent.trim().startsWith(`[${data.code}]`));
  if (recipientOptions.length !== 1) throw new Error(`ไม่พบรหัส ${data.code} ในช่อง "เรียน" ของ Rocket`);
  $(recipientSelect).val(recipientOptions[0].value).trigger('change');

  $('#show_form textarea.summernote').first().summernote('code', data.contentHtml);

  const addBlock = async (fnName, wanted, label) => {
    const wrapper = document.getElementById('content-wrapper');
    const before = wrapper.children.length;
    window[fnName]();
    await waitFor(() => wrapper.children.length > before, `ช่อง${label}`);
    await idle(`ช่อง${label}`);
    const added = [...wrapper.children].slice(before);
    const selects = added.flatMap(node => [...node.querySelectorAll('select')]);
    const select = selects.find(item => [...item.options].some(option =>
      compactText(option.textContent).includes(compactText(wanted)))) || selects[0];
    if (!select) {
      const html = added.map(node => node.outerHTML).join('').slice(0, 1500);
      throw new Error(`ช่อง${label}ไม่มี dropdown ให้เลือก — HTML: ${html}`);
    }
    return pickOption(select, wanted, label);
  };
  const rules = [];
  for (const rule of data.rules) rules.push(await addBlock('Add_Rules', rule, 'ข้อบังคับ'));
  const signers = [];
  for (const signer of data.signers) signers.push(await addBlock('Add_Sign', signer, 'ผู้ลงชื่อ'));

  return {
    type: typeText, company, count,
    title: document.getElementById('warning_card_name').value,
    recipient: recipientSelect.options[recipientSelect.selectedIndex]?.textContent.trim() || '',
    contentLength: $('#show_form textarea.summernote').first().summernote('code').length,
    rules, signers
  };
}

async function fillForm(page, row) {
  await page.goto(ROCKET_URL, { waitUntil: 'domcontentloaded' });
  if (!page.url().includes('/hr/warning_card_content.php')) {
    throw new Error(`Rocket redirected away from warning page: ${page.url()}`);
  }
  await page.waitForFunction(() => window.jQuery && typeof window.Add === 'function' &&
    typeof window.Add_Rules === 'function' && typeof window.Add_Sign === 'function' &&
    document.querySelector('select[name="to_user_id"]'), null, { timeout: 30000 });
  const result = await page.evaluate(fillInBrowser, row);
  if (compact(result.type) !== compact(row.type) || result.count !== row.count ||
      result.title !== row.title || !result.recipient.startsWith(`[${row.code}]`) ||
      result.rules.length !== row.rules.length || result.signers.length !== row.signers.length) {
    throw new Error(`ค่าที่กรอกใน Rocket ไม่ตรงกับชีต: ${JSON.stringify(result)}`);
  }
  return result;
}

async function submitForm(page) {
  const save = page.locator('button[onclick="Add()"]');
  if (await save.count() !== 1) throw new Error('ไม่พบปุ่มบันทึกที่แน่นอนเพียงหนึ่งปุ่ม');
  await save.click();
  const confirm = page.locator('.swal2-confirm:visible');
  await confirm.waitFor({ state: 'visible', timeout: 5000 });
  const [response] = await Promise.all([
    page.waitForResponse(res => res.url().includes('/ajax/warning_card_content/Add.php'), { timeout: 30000 }),
    confirm.click()
  ]);
  const body = await response.text();
  let data;
  try { data = JSON.parse(body); } catch (_) { throw new Error(`Add.php ตอบกลับไม่ใช่ JSON: ${body.slice(0, 300)}`); }
  if (String(data.result) !== '1') throw new Error(`Rocket บันทึกไม่สำเร็จ (result=${data.result})`);
}

async function main() {
  // Dependencies are installed from github_action/package.json, while this entrypoint lives in HR/.
  const playwrightPath = require.resolve('playwright', {
    paths: [path.resolve(__dirname, '../github_action')]
  });
  const { chromium } = require(playwrightPath);
  const employeeCode = String(process.env.EMPLOYEE_CODE || '').trim();
  const sheetRowInput = String(process.env.SHEET_ROW || '').trim();
  const mode = String(process.env.MODE || 'dry-run').trim().toLowerCase();
  if (!/^\d{6,8}$/.test(employeeCode)) throw new Error('EMPLOYEE_CODE must contain 6-8 digits');
  if (sheetRowInput && !/^\d+$/.test(sheetRowInput)) throw new Error('SHEET_ROW must be a row number');
  if (!['dry-run', 'submit'].includes(mode)) throw new Error('MODE must be dry-run or submit');
  if (mode === 'submit' && process.env.CONFIRM_SUBMIT !== `SUBMIT ${employeeCode}`) {
    throw new Error(`Submit blocked: CONFIRM_SUBMIT must equal "SUBMIT ${employeeCode}"`);
  }
  const row = await readRow(employeeCode, sheetRowInput ? Number(sheetRowInput) : 0);
  console.log(`Validated sheet row ${row.sheetRow} for ${employeeCode}; mode=${mode}`);
  const auth = await rocket.rocketLogin();
  // Rocket pages read token/key from localStorage (not a PHPSESSID cookie); the cookie is optional.
  if (!auth.token || !auth.key) throw new Error('Rocket login did not return token/key');
  const sessionId = String(auth.cookie || '').match(/PHPSESSID=([^;]+)/i)?.[1];
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const shot = name => path.join(SCREENSHOT_DIR, `${employeeCode}-row${row.sheetRow}-${name}`);
  let page;
  try {
    const context = await browser.newContext({ locale: 'th-TH', timezoneId: 'Asia/Bangkok' });
    await context.addInitScript(({ token, key }) => {
      if (/(^|\.)rocket75\.com$/.test(location.hostname)) {
        localStorage.setItem('token', token);
        localStorage.setItem('key', key);
      }
    }, { token: auth.token, key: auth.key });
    if (sessionId) {
      await context.addCookies([{ name: 'PHPSESSID', value: sessionId, domain: 'rocket75.com', path: '/', secure: true }]);
    }
    page = await context.newPage();
    const filled = await fillForm(page, row);
    console.log('Filled and verified:', JSON.stringify(filled));
    await page.screenshot({ path: shot('filled.png'), fullPage: true });
    if (mode === 'submit') {
      await submitForm(page);
      console.log(`SUBMIT completed for ${employeeCode} (sheet row ${row.sheetRow}).`);
    } else {
      console.log('DRY RUN complete: no save button was clicked.');
    }
  } catch (error) {
    if (page) {
      await page.screenshot({ path: shot('error.png'), fullPage: true }).catch(() => {});
      await fs.writeFile(shot('error.html'), await page.content().catch(() => '')).catch(() => {});
    }
    throw error;
  } finally {
    await browser.close();
  }
}

if (require.main === module) main().catch(error => {
  console.error('Warning fill failed:', error.message);
  process.exit(1);
});
module.exports = { parseRows, selectRow, splitList, textToHtml, REQUIRED_HEADERS };
