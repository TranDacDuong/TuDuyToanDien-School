'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const sharp = require('sharp');
const Notice = require('../../tuition-notice');
const Calculation = require('../../tuition-calculation');
const { downloadQrImage } = require('./zalo-image');

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
}[char]));
const money = value => new Intl.NumberFormat('vi-VN').format(Math.round(Number(value) || 0)) + 'đ';
const monthLabel = month => Number(month.slice(5, 7)) + '/' + month.slice(0, 4);
const shorten = (text, length = 65) => Array.from(String(text || '')).slice(0, length).join('');

function creditFromPayment(payment) {
  // Existing manual transfers are included in amount_paid and recorded in note.
  const amounts = [...String(payment?.note || '').matchAll(/Chuyển dư từ học phí tháng \d{4}-\d{2}:\s*([\d.,\s]+)đ/g)];
  const recorded = amounts.reduce((sum, match) => sum + Number(match[1].replace(/[^0-9]/g, '')), 0);
  return Math.min(Number(payment?.amount_paid || 0), Number(payment?.credit_carried ?? recorded));
}

function studentContext(payload, studentId, month) {
  const source = payload.statement_context || payload.billing_context;
  return {
    ...source, ym: month,
    classStudents: (source.classStudents || []).filter(row => row.student_id === studentId),
    attData: (source.attData || []).filter(row => row.student_id === studentId && String(row.date).startsWith(month)),
    chosenSchedules: (source.chosenSchedules || []).filter(row => row.student_id === studentId),
    trialReqs: (source.trialReqs || []).filter(row => row.student_id === studentId),
    suppSessions: (source.suppSessions || []).filter(row => String(row.session_date).startsWith(month))
      .map(row => ({ ...row, students: (row.students || []).filter(student => student.student_id === studentId) })),
    payments: Object.fromEntries((source.payments || []).filter(row =>
      row.student_id === studentId && String(row.month).startsWith(month)).map(row => [studentId, row]))
  };
}

function summaryLines(payload, student) {
  const lines = [];
  for (const debt of student.debts) {
    const month = debt.month.slice(0, 7);
    if (debt.notice_classes) {
      lines.push({ title: 'Tháng ' + monthLabel(month) });
      for (const row of debt.notice_classes) {
        const price = row.type === 'per_session' ? '/buổi' : row.type === 'per_month' ? '/tháng' : '/khóa';
        lines.push({title:row.class_name, text:`${row.sessions} buổi theo lịch · ${money(row.rate)}${price}`, amount:money(row.amount)});
        for (let i=0;i<row.dates.length;i+=8) {
          lines.push({text:'Ngày tính phí: '+row.dates.slice(i,i+8).map(date=>date.slice(5).split('-').reverse().join('/')).join(', ')});
        }
      }
      if (Number(debt.discount)>0) lines.push({text:'Miễn giảm',amount:money(debt.discount)});
      lines.push({text:'Đã nộp (gồm tiền thừa đã chuyển sang)',amount:money(debt.paid)},
        {text:'Cần thanh toán tháng '+monthLabel(month),amount:money(debt.remaining)});
      continue;
    }
    const context = studentContext(payload, student.id, month);
    const payment = context.payments[student.id];
    const rows = Calculation.buildRowsForMonth({ ...context, billingMode: 'scheduled' });
    const deferred = new Set(debt.deferred_class_ids || []);
    lines.push({ title: 'Tháng ' + monthLabel(month) });
    for (const row of rows) {
      const component = payment?.gross_components?.find(item => item.class_id === row.classId);
      const gross = Number(component?.amount ?? row.grossAmount);
      const percent = Number(component?.percent ?? row.discountPercent);
      lines.push({ title: row.className,
        text: `${row.billableSessions || 0} buổi tính phí · ${row.tuitionType === 'per_session' ? money(row.tuitionFee) + '/buổi' : row.tuitionType === 'per_month' ? money(row.tuitionFee) + '/tháng' : money(row.tuitionFee) + '/khóa'}`,
        amount: deferred.has(row.classId) ? 'Hoãn thu' : money(gross - Math.round(gross * percent / 100)) });
      const dates = row.billableDates || [];
      if (!payment?.locked_at && !deferred.has(row.classId) && (!component || gross === Number(row.grossAmount))) {
        for (let offset = 0; offset < dates.length; offset += 8) {
          lines.push({ text: 'Ngày tính phí: ' + dates.slice(offset, offset + 8)
            .map(date => date.slice(5).split('-').reverse().join('/')).join(', ') });
        }
      }
    }
    if (payment) {
      const credit = creditFromPayment(payment);
      lines.push({ text: 'Học phí trước miễn giảm', amount: money(payment.gross_amount ?? payment.amount_due) });
      lines.push({ text: 'Miễn giảm', amount: money(payment.discount_amount) });
      lines.push({ text: 'Tiền thừa kỳ trước đã chuyển sang', amount: money(credit) });
      lines.push({ text: 'Đã nộp trong kỳ', amount: money(Math.max(0, Number(payment.amount_paid || 0) - credit)) });
      if (deferred.size) {
        const held = (payment.gross_components || []).filter(item => deferred.has(item.class_id))
          .reduce((sum, item) => sum + Number(item.amount) - Math.round(Number(item.amount) * Number(item.percent || 0) / 100), 0);
        lines.push({ text: 'Tạm hoãn thu lớp mới học thử', amount: money(held) });
      }
    } else {
      lines.push({ text: 'Khoản học phí đã lưu của tháng này' });
    }
    lines.push({ text: 'Cần thanh toán tháng ' + monthLabel(month), amount: money(debt.remaining) });
  }
  return lines;
}

function actualTuitionText(payload) {
  const details = payload.children.map(child => {
    const context = studentContext(payload, child.student_id, payload.month);
    const rows = Calculation.buildRowsForMonth({...context, asOf:payload.as_of}, {discountRules:context.discountRules});
    const payment = context.payments[child.student_id];
    const amount = rows.reduce((sum,row)=>sum+row.amount,0);
    const paid = Number(payment?.amount_paid || 0);
    return `${child.student_name}\nHọc phí thực tế: ${money(amount)}\nĐã nộp: ${money(paid)}\nCòn phải đóng: ${money(Math.max(0,amount-paid))}`;
  }).join('\n\n');
  const values = {Thang:monthLabel(payload.month),TenPH:payload.parentName || 'Quý phụ huynh',ChiTiet:details,
    TenNganHang:payload.bank.bankName,SoTaiKhoan:payload.bank.account};
  const text = payload.template.replace(/\{(Thang|TenPH|ChiTiet|TenNganHang|SoTaiKhoan)\}/g, (_,key)=>values[key]);
  if (!text.trim() || text.length>5000) throw new Error('Nội dung học phí thực tế không hợp lệ');
  return text;
}

function summarySvg(student, lines, bank) {
  const height = 250 + lines.length * 68 + 610;
  let y = 240;
  const body = lines.map(line => {
    const result = `<rect x="32" y="${y - 34}" width="1016" height="66" fill="${line.title ? '#eaf1ff' : '#f8fafc'}"/>
      <text x="50" y="${y - (line.title && line.text ? 8 : 0)}" font-size="22" font-weight="${line.title ? 700 : 400}">${escape(shorten(line.title || line.text))}</text>
      ${line.title && line.text ? `<text x="50" y="${y + 19}" font-size="17">${escape(line.text)}</text>` : ''}
      <text x="1025" y="${y}" text-anchor="end" font-size="22">${escape(line.amount)}</text>`;
    y += 68;
    return result;
  }).join('');
  return { height, qrTop: y + 130, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="${height}">
    <rect width="1080" height="${height}" fill="white"/><g font-family="Arial,sans-serif" fill="#172944">
    <rect width="1080" height="94" fill="#0759ce"/><text x="42" y="58" fill="white" font-size="32" font-weight="700">MINDUP · THÔNG BÁO HỌC PHÍ</text>
    <text x="42" y="140" font-size="30" font-weight="700">${escape(shorten(student.name))}</text>
    <text x="42" y="180" font-size="20">Học phí dự kiến theo lịch học trong tháng</text>
    ${body}<text x="50" y="${y + 55}" font-size="30" font-weight="700">TỔNG CẦN THANH TOÁN: ${money(student.remaining)}</text>
    <text x="50" y="${y + 105}" font-size="20">${escape(bank.bankName)} · ${escape(bank.account)}</text>
    <text x="50" y="${y + 555}" font-size="19">${escape(student.memo)}</text></g></svg>` };
}

function attendancePages(payload, child) {
  const context = studentContext(payload, child.student_id, payload.month);
  // Include recorded historical classes even after an enrollment was removed.
  for (const record of context.attData) {
    if (!context.classStudents.some(row => row.class_id === record.class_id)) {
      context.classStudents.push({ student_id: child.student_id, class_id: record.class_id, joined_at: payload.month + '-01' });
    }
  }
  const rows = Calculation.buildRowsForMonth({ ...context, billingMode: 'actual' });
  const labels = { present: 'Có', absent: 'Vắng', makeup: 'Học bù', trial: 'Học thử', supplementary: 'Học bổ sung' };
  const pages = [];
  for (const row of rows) {
    const details = row.attendanceDetails || [];
    for (let offset = 0; offset < Math.max(1, details.length); offset += 24) {
      const entries = details.slice(offset, offset + 24);
      const height = 270 + entries.length * 60;
      const body = entries.map((detail, index) => `
        <rect x="32" y="${220 + index * 60}" width="1016" height="58" fill="#f3f6fb"/>
        <text x="50" y="${255 + index * 60}" font-size="22">${escape(detail.date.split('-').reverse().join('/'))}</text>
        <text x="260" y="${255 + index * 60}" font-size="22">${escape(labels[detail.status] || 'Chưa xác định')}</text>
        <text x="510" y="${255 + index * 60}" font-size="17">${escape(shorten(detail.scheduleLabel, 55))}</text>`).join('');
      pages.push({ classId: row.classId, offset, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="${height}">
        <rect width="1080" height="${height}" fill="white"/><g font-family="Arial,sans-serif" fill="#172944">
        <rect width="1080" height="90" fill="#0759ce"/><text x="42" y="56" fill="white" font-size="30">MINDUP · ĐIỂM DANH THÁNG ${monthLabel(payload.month)}</text>
        <text x="42" y="135" font-size="28" font-weight="700">${escape(shorten(child.student_name))}</text>
        <text x="42" y="182" font-size="24">${escape(shorten(row.className))}</text>${body}</g></svg>` });
    }
  }
  return pages;
}

async function prepareNotification(payload, {
  download = downloadQrImage, outputDir, startPart = 0, isConfirmed = () => false
} = {}) {
  if (payload.kind === 'actual_tuition') {
    const text = actualTuitionText(payload);
    const identity = 'actual-tuition:' + createHash('sha256').update(text).digest('hex');
    return {text,parts:[{kind:'text',content:text,identity}],manifest:[identity],cleanup:async()=>{}};
  }
  const report = payload.kind === 'attendance_report';
  const notice = report ? {
    text: `Trung tâm MindUp kính gửi Quý phụ huynh phiếu điểm danh tháng ${monthLabel(payload.month)} của ${payload.children.map(child => child.student_name).join(', ')} để Quý phụ huynh kiểm tra, đối chiếu.`
  } : Notice.build(payload);
  const directory = outputDir || await fs.mkdtemp(path.join(os.tmpdir(), 'mindup-notice-'));
  const cleanup = async () => { if (!outputDir) await fs.rm(directory, { recursive: true, force: true }); };
  const identity = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const parts = [{ kind: 'text', content: notice.text, identity: 'text-v3:' + identity }];
  async function imagePart(key, caption, render) {
    const index = parts.length;
    const part = { kind: 'image', identity: key + ':' + identity, caption };
    if (index >= startPart && !isConfirmed(part.identity, index)) {
      part.file = path.join(directory, index + '.png');
      await render(part.file);
    }
    parts.push(part);
  }
  try {
    if (report) {
      for (const child of payload.children) {
        for (const page of attendancePages(payload, child)) {
          await imagePart(`attendance:${child.student_id}:${page.classId}:${page.offset}`,
            `Điểm danh ${child.student_name} tháng ${monthLabel(payload.month)}`,
            file => sharp(Buffer.from(page.svg)).png().toFile(file));
        }
      }
    } else {
      for (const student of notice.students) {
        await imagePart('tuition-summary:' + student.id, 'Phiếu học phí và QR của ' + student.name, async file => {
          const view = summarySvg(student, summaryLines(payload, student), payload.bank);
          const qrFile = path.join(directory, student.id + '-qr.png');
          await download(student.qrUrl, qrFile);
          const qr = await sharp(qrFile).resize(390, 390, { fit: 'contain', background: 'white', kernel: 'nearest' }).png().toBuffer();
          await sharp(Buffer.from(view.svg)).composite([{ input: qr, left: 345, top: view.qrTop }]).png().toFile(file);
        });
      }
    }
    if (parts.length < 2 || parts.length > 100) throw new Error('Số ảnh thông báo không hợp lệ');
    return { text: notice.text, parts, manifest: parts.map(part => part.identity), cleanup };
  } catch (error) { await cleanup(); throw error; }
}

module.exports = { prepareNotification, summaryLines, summarySvg, attendancePages, creditFromPayment };
