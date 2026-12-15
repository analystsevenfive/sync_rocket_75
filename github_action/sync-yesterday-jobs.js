/*************************************************
 * SYNC YESTERDAY'S COMPLETED JOBS
 *
 * รายงานตั๋วที่มี "วันที่นัดหมาย" (appointment) ตรงกับ
 * วันเมื่อวานเสมอ (ตามเวลากรุงเทพ)
 *
 * คอลัมน์ (Header ภาษาอังกฤษ):
 *   Ticket ID, Ticket No, Report Date, Appointment, End Time,
 *   Inspection Status, Sales Invoice No., Customer, Branch, Contact, Phone,
 *   Problem Reported, Product Name, Technician, Team, Serial,
 *   URL, Last Sync
 *************************************************/

const rocket = require('./lib/rocket-client');
const sheetsLib = require('./lib/sheets-client');

// override ได้ผ่าน env var สำหรับรัน test เข้าชีทแยกต่างหาก
// (เช่น 'Yesterday’s Completed Jobs Test')
const SHEET_NAME = process.env.YESTERDAY_JOBS_SHEET_NAME_OVERRIDE || 'Yesterday’s Completed Jobs';
const DATE_TYPE_APPOINTMENT = '2';

const PARENT_CONCURRENCY = 30;
const SUB_CONCURRENCY = 30;
const INSPECTOR_CONCURRENCY = 20;

const HEADERS = [
  'Ticket ID',
  'Ticket No',
  'Report Date',
  'Appointment',
  'End Time',
  'Working Time',
  'Inspection Status',
  'Status 1',
  'Status 2',
  'Sales Invoice No.',
  'Customer',
  'Branch',
  'Customer Code',
  'Customer Type',
  'Contact',
  'Phone',
  'Problem Reported',
  'Product Code',
  'Product Name',
  'Technician',
  'Team',
  'Serial',
  'URL',
  'Last Sync'
];



function forceTextIfNumeric(value) {
  if (value === null || value === undefined || value === '') {
    return '';
  }
  const str = String(value).trim();
  return /^\d+$/.test(str) ? "'" + str : str;
}



function jobToRow(d, lastSync) {
  const workingTime = d.workingTime || rocket.computeWorkingTime(d.reportDate, d.endTime);
  return [
    d.ticketId,
    d.ticketNo,
    d.reportDate || '',
    d.appointment,
    d.endTime || '',
    workingTime ? "'" + workingTime : '',
    d.inspectionStatus || '',
    d.status1 || '',
    d.status2 || '',
    forceTextIfNumeric(d.salesInvoiceNo),
    d.customer,
    d.branch,
    forceTextIfNumeric(d.customerCode),
    d.customerType || '',
    d.contact,
    forceTextIfNumeric(d.phone),
    d.problem,
    forceTextIfNumeric(d.productCode),
    d.productName,
    d.technician,
    d.team || '',
    forceTextIfNumeric(d.serial),
    d.url,
    lastSync
  ];
}




function extractParentStatusSummaryMap(html) {
  const map = {};
  if (!html || typeof html !== 'string') return map;

  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const rowHtml = rowMatch[1];
    const parentMatch = rowHtml.match(/ticket_view\.php\?id=(\d+)/i);
    if (!parentMatch) continue;

    const parentId = parentMatch[1];
    const ticketNoMatch = rowHtml.match(/([A-Z]{2,4}[0-9]{4}-[0-9]+)/i);
    const parentTicketNo = ticketNoMatch ? ticketNoMatch[1] : '';
    const cells = [];
    const cellRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    let cellMatch;
    while ((cellMatch = cellRegex.exec(rowHtml)) !== null) cells.push(cellMatch[1]);
    if (cells.length <= 4) continue;

    const statuses = [];
    const activeStatuses = [];
    const badgeRegex = /<(?:span|label|div|button|a)[^>]*class=["']([^"']*\bbadge\b[^"']*)["'][^>]*>([\s\S]*?)<\/(?:span|label|div|button|a)>/gi;
    let badgeMatch;
    while ((badgeMatch = badgeRegex.exec(cells[4])) !== null) {
      const className = badgeMatch[1];
      const text = rocket.cleanText(badgeMatch[2].replace(/<[^>]+>/g, ''));
      if (!text || text.toLowerCase() === 'active') continue;
      statuses.push(text);
      if (/(?:^|\s)(?:active|badge-(?:light-)?(?:info|primary))(?:\s|$)/i.test(className)) {
        activeStatuses.push(text);
      }
    }

    const uniqueActiveStatuses = [...new Set(activeStatuses)];
    const summary = {
      active: uniqueActiveStatuses[uniqueActiveStatuses.length - 1] || '',
      all: [...new Set(statuses)].join(', ')
    };
    if (!summary.all) continue;
    map[parentId] = summary;
    if (parentTicketNo) map[parentTicketNo] = summary;
  }
  return map;
}


function applyParentOverviewData(tickets, overviewMap) {
  tickets.forEach(function(t) {
    const parentId = String(t.parentTicketId || t.ticketId || '');
    const overview = overviewMap[parentId] || {};
    t.customerType = overview.customerType || t.customerType || '';
  });
}


function computeTargetDateRange(overrideDate, baseDate = new Date()) {
  const raw = (overrideDate || '').trim();
  if (raw) {
    let rawDate = raw;
    // ถ้าใส่มาแค่ D/M หรือ DD/MM เช่น 3/9 ให้เติมปีปัจจุบันอัตโนมัติ
    if (/^\d{1,2}[/-]\d{1,2}$/.test(rawDate)) {
      const nowYear = baseDate.getFullYear();
      rawDate = rawDate + '/' + nowYear;
    }
    const parts = rocket.parseDateParts(rawDate);
    if (!parts) {
      throw new Error('รูปแบบวันที่ไม่ถูกต้อง: ' + overrideDate + ' (รองรับ DD/MM/YYYY, YYYY-MM-DD, D/M)');
    }
    const fmtStr = String(parts.day).padStart(2, '0') + '/' + String(parts.month).padStart(2, '0') + '/' + parts.year;
    return { start: fmtStr, end: fmtStr, dateParts: parts, isOverride: true };
  }
  const yesterday = rocket.computeYesterdayRangeBangkok(baseDate);
  return { ...yesterday, isOverride: false };
}




async function main() {

  console.log('========== YESTERDAY COMPLETED JOBS SYNC (Node.js / GitHub Actions) ==========');

  const auth = await rocket.rocketLogin();
  console.log('LOGIN OK');

  const overrideInput = (
    process.env.TARGET_DATE_OVERRIDE ||
    process.env.TARGET_DATE ||
    process.env.target_date ||
    (process.argv && process.argv[2]) ||
    ''
  ).trim();

  const range = computeTargetDateRange(overrideInput);
  if (range.isOverride) {
    console.log('วันที่นัดหมาย (Manual Override): ' + range.start);
  } else {
    console.log('วันที่นัดหมาย (เมื่อวาน): ' + range.start);
  }

  // ==========================================
  // 1. PARENT TICKETS ที่มีนัดหมาย (date_type=2)
  // ==========================================

  const parentHtml = await rocket.getParentTicketHtml(auth, range.start, range.end, DATE_TYPE_APPOINTMENT);
  const parentIds = rocket.extractParentTicketIds(parentHtml);
  const parentToProductMap = rocket.extractParentToProductIdMap(parentHtml);
  const parentToCustomerCodeMap = rocket.extractParentToCustomerCodeMap(parentHtml);
  const parentStatusSummaryMap = extractParentStatusSummaryMap(parentHtml);
  console.log('PARENT TICKETS ที่พบจากการค้นหา: ' + parentIds.length + ' (แมป Product ID ได้: ' + Object.keys(parentToProductMap).length + ', Customer Code ได้: ' + Object.keys(parentToCustomerCodeMap).length + ')');


  // ==========================================
  // 2. CANDIDATE SUB TICKETS + ช่าง/ทีม ต่อ parent
  // ==========================================

  let candidateSubIds = [];
  let infoMap = {};

  if (parentIds.length > 0) {
    const checkRepairResults = await rocket.mapConcurrentStrict(parentIds, PARENT_CONCURRENCY, async function(parentId) {
      const html = await rocket.getCheckRepairHtml(parentId, auth);
      return {
        ids: rocket.extractCheckRepairIds(html),
        info: rocket.extractCheckRepairInfo(html)
      };
    });

    checkRepairResults.forEach(function(r, i) {
      if (r && r.__error) {
        console.log('ERROR Parent ' + parentIds[i] + ': ' + r.__error);
      } else if (r) {
        candidateSubIds = candidateSubIds.concat(r.ids);
        Object.assign(infoMap, r.info);
      }
    });
    candidateSubIds = [...new Set(candidateSubIds)];
  }

  console.log('CANDIDATE SUB TICKETS ทั้งหมด: ' + candidateSubIds.length);

  if (parentIds.length > 0 && candidateSubIds.length === 0) {
    throw new Error('พบ ' + parentIds.length + ' parent tickets แต่ไม่พบ sub tickets เลย — ตรวจสอบการเชื่อมต่อหรือโครงสร้างหน้า checkrepair.php หยุดก่อนเพื่อป้องกันข้อมูลในชีทถูกล้าง');
  }

  // ==========================================
  // 3. FETCH DETAIL + FILTER เฉพาะตั๋วที่นัดหมายตรงกับวันเมื่อวานจริงๆ
  // ==========================================

  let yesterdayTickets = [];
  let matchingAppointmentCount = 0;

  if (candidateSubIds.length > 0) {
    const detailResults = await rocket.mapConcurrentStrict(candidateSubIds, SUB_CONCURRENCY, async function(subId) {
      const html = await rocket.getTicketDetailHtml(subId, auth);
      const ticket = rocket.parseTicketDetail(html, subId);
      if (!ticket.ticketNo && !ticket.status) {
        throw new Error('หน้าที่ได้ไม่ใช่ ticket detail จริง (parse ไม่สำเร็จ)');
      }
      const info = infoMap[String(subId)] || (ticket.ticketNo ? infoMap[ticket.ticketNo] : null) || {};
      ticket.technician = info.technicians || ticket.technician || '';
      ticket.team = info.team || '';
      return ticket;
    });

    detailResults.forEach(function(r, i) {
      if (r && r.__error) {
        console.log('ERROR SubTicket ' + candidateSubIds[i] + ': ' + r.__error);
      } else if (r) {
        if (rocket.isMatchingDateParts(r.appointment, range.dateParts)) {
          matchingAppointmentCount++;
          const ticketNo = r.ticketNo || r.parentTicketNo || '';
          if (!rocket.isBkTicket(ticketNo)) {
            console.log('ข้ามตั๋ว ' + (r.ticketNo || r.ticketId) + ' (Ticket No ไม่ได้ขึ้นต้นด้วย BK: "' + ticketNo + '")');
          } else if (!rocket.hasValidTechnician(r.technician)) {
            console.log('ข้ามตั๋ว ' + (r.ticketNo || r.ticketId) + ' (Technician เป็นว่าง, "-" หรือ null: "' + (r.technician || '') + '")');
          } else {
            yesterdayTickets.push(r);
          }
        } else {
          console.log('ข้ามตั๋ว ' + (r.ticketNo || r.ticketId) + ' (นัดหมาย: "' + (r.appointment || 'ไม่มี') + '" ไม่ใช่วันที่ ' + range.start + ')');
        }
      }
    });
  }

  console.log('SUB TICKETS ที่มีนัดหมายตรงกับวันที่ ' + range.start + ' จริง: ' + matchingAppointmentCount + ' (ผ่าน filter BK & มีช่าง: ' + yesterdayTickets.length + ')');

  if (parentIds.length > 0 && candidateSubIds.length > 0 && matchingAppointmentCount === 0) {
    throw new Error('พบ parent/sub tickets แต่ไม่พบ appointment ที่ตรงกับวันที่ ' + range.start +
      ' — หยุดก่อนล้างชีท; ตรวจสอบรูปแบบวันที่ใน ticket detail หรือ date filter ของ Rocket');
  }

  yesterdayTickets.forEach(function(t) {
    const parentNo = (t.parentTicketNo || (t.ticketNo ? t.ticketNo.replace(/\.[A-Z0-9]+$/i, '') : '')).trim();
    t.customerCode = t.customerCode ||
                     parentToCustomerCodeMap[String(t.parentTicketId)] ||
                     parentToCustomerCodeMap[parentNo] ||
                     '';
    const statusSummary = parentStatusSummaryMap[String(t.parentTicketId)] ||
                          parentStatusSummaryMap[parentNo] ||
                          {};
    const ticketStatus = (t.status && String(t.status).toLowerCase() !== 'active') ? t.status : '';
    t.status1 = statusSummary.active || ticketStatus || '';
    t.status2 = statusSummary.all || ticketStatus || '';
  });

  const overviewMap = {};
  const overviewParentIds = [...new Set(yesterdayTickets.map(function(t) {
    return t.parentTicketId || t.ticketId;
  }).filter(Boolean))];
  if (overviewParentIds.length > 0) {
    console.log('กำลังดึงประเภทลูกค้าจาก Overview สำหรับ ' + overviewParentIds.length + ' parent tickets...');
    const overviewResults = await rocket.mapConcurrentStrict(overviewParentIds, PARENT_CONCURRENCY, async function(parentId) {
      const html = await rocket.getOverviewHtml(parentId, auth);
      return { parentId: String(parentId), data: rocket.parseOverviewHtml(html) };
    });
    overviewResults.forEach(function(r) {
      if (r && !r.__error && r.data) overviewMap[r.parentId] = r.data;
    });
  }
  applyParentOverviewData(yesterdayTickets, overviewMap);

  // ==========================================
  // 4. FETCH INSPECTION STATUS, ACTIVE STAGE & SALES INVOICE (ดูการตรวจงาน, Active Stage & เลขที่บิลขาย)
  // ==========================================

  if (yesterdayTickets.length > 0) {
    console.log('กำลังดึงสถานะการตรวจงาน & Active Stage (ModalView_inspector)...');
    const subIdsToFetch = [...new Set(yesterdayTickets.map(function(t) {
      return t.ticketId;
    }).filter(Boolean))];

    const inspectorMap = {};
    await rocket.mapConcurrentStrict(subIdsToFetch, INSPECTOR_CONCURRENCY, async function(subId) {
      const modalHtml = await rocket.getInspectorModalHtml(subId, auth);
      const parsed = rocket.parseInspectorModal(modalHtml);
      inspectorMap[String(subId)] = parsed;
    });

    yesterdayTickets.forEach(function(t) {
      const sid = String(t.ticketId);
      const insp = inspectorMap[sid] || {};
      t.inspectionStatus = insp.status || '';
      t.activeStage = insp.type || '';
    });

    // Fallback: สำหรับตั๋วที่ยังไม่มี type ใน inspector modal ให้ดึงจาก ticket_view.php?id=<parentId>
    const missingStageParents = [...new Set(yesterdayTickets
      .filter(function(t) { return !t.activeStage && (t.parentTicketId || t.ticketId); })
      .map(function(t) { return t.parentTicketId || t.ticketId; }))];

    if (missingStageParents.length > 0) {
      console.log('กำลังดึง Active Stage เพิ่มเติมจาก ticket_view สำหรับ ' + missingStageParents.length + ' parent tickets...');
      const parentStageMap = {};
      await rocket.mapConcurrentStrict(missingStageParents, 20, async function(parentId) {
        const pHtml = await rocket.getParentPageHtml(parentId, auth);
        parentStageMap[String(parentId)] = rocket.parseCurrentJobType(pHtml);
      });

      yesterdayTickets.forEach(function(t) {
        if (!t.activeStage) {
          const pid = String(t.parentTicketId || t.ticketId);
          t.activeStage = parentStageMap[pid] || '';
        }
      });
    }

    // แมป parentTicketId -> productId
    yesterdayTickets.forEach(function(t) {
      if (t.parentTicketId && parentToProductMap[String(t.parentTicketId)]) {
        t.productId = parentToProductMap[String(t.parentTicketId)];
      }
    });

    // ดึงเลขที่บิลขาย (ModalProduct.php) จาก product_id
    const productIdsToFetch = [...new Set(yesterdayTickets.map(function(t) {
      return t.productId;
    }).filter(Boolean))];

    console.log('กำลังดึงเลขที่บิลขาย (ModalProduct.php) สำหรับ ' + productIdsToFetch.length + ' รายการ...');
    const productInvoiceMap = {};
    if (productIdsToFetch.length > 0) {
      await rocket.mapConcurrentStrict(productIdsToFetch, 20, async function(prodId) {
        const prodHtml = await rocket.getModalProductHtml(prodId, auth);
        const invoiceNo = rocket.parseSalesInvoiceNo(prodHtml);
        productInvoiceMap[String(prodId)] = invoiceNo;
      });
    }

    yesterdayTickets.forEach(function(t) {
      const pid = t.productId ? String(t.productId) : '';
      t.salesInvoiceNo = productInvoiceMap[pid] || '';
    });
  }


  // ==========================================
  // 5. SORT BY APPOINTMENT (จัดเรียงจากเช้า ไปเย็น)
  // ==========================================

  yesterdayTickets.sort(function(a, b) {
    const timeA = rocket.parseAppointmentTimestamp(a.appointment);
    const timeB = rocket.parseAppointmentTimestamp(b.appointment);
    if (timeA !== timeB) {
      return timeA - timeB;
    }
    return (a.ticketNo || '').localeCompare(b.ticketNo || '');
  });

  const spreadsheetId = process.env.SPREADSHEET_ID;
  if (!spreadsheetId) {
    throw new Error('ไม่พบ SPREADSHEET_ID ใน environment variables');
  }
  const sheets = await sheetsLib.getSheetsClient();

  const sheetId = await sheetsLib.ensureSheetExists(sheets, spreadsheetId, SHEET_NAME);

  // ==========================================
  // 6. WRITE TO GOOGLE SHEET (เขียนทับทั้งชีทตามลำดับเวลาเช้าไปเย็น)
  // ==========================================

  const lastSync = rocket.formatDateTimeBangkok(new Date());
  const rows = yesterdayTickets.map(function(r) {
    return jobToRow(r, lastSync);
  });

  await sheetsLib.replaceSheetData(sheets, spreadsheetId, sheetId, SHEET_NAME, HEADERS, rows);

  console.log('เขียนแล้ว ' + rows.length + '/' + yesterdayTickets.length + ' (เรียงตามเวลานัดหมาย เช้า ➔ เย็น)');
  console.log('DONE');

}

main().catch(function(err) {
  console.error('Sync ล้มเหลว:', err);
  process.exit(1);
});
