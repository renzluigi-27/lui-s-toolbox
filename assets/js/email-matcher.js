// ─────────────────────────────────────────────────────────────────
// EMAIL MATCHER MODE — email-matcher.js
// Standalone module — mounts into #emailMatcherMount via EmailMatcherStandalone.init()
// Depends on: shared.js, app.js (esc, normalizeName, PREVIEW_COUNT, MONTHS)
// ─────────────────────────────────────────────────────────────────

window.EmailMatcherStandalone = (function () {

  let mountId = '';
  let inited = false;

  let file1Workbook = null;
  let file1Sheets = [];         // [{name, headerRowIdx, colMap, rows}]
  let selectedSheetNames = [];
  let emailData = [];
  let emailRecords = [];
  let paymentInfoLoaded = false;
  let paymentAgentMap = new Map(); // normName/normParen -> agent name (from Payment Info Sheet, col AL)
  let paymentClientTypeMap = new Map(); // normName/normParen -> "Local"/"International" (col 40)
  let paymentNameBridge = new Map(); // norm variant -> alt norm variant (inside/outside parenthesis)
  let paymentAllNames = new Set(); // every normalized standalone name seen in the sheet
  let outputBySheet = {};       // { sheetName: { results: [...] } }

  const OUTPUT_COLUMNS = [
    'CLIENT NAME',
    'CLIENT NAME (EMAIL SHEET)',
    'CLIENT NAME (EID/PASSPORT)',
    'EID/PASSPORT NO.',
    'NATIONALITY',
    'PHONE NUMBER',
    'EMAIL 1',
    'EMAIL 2',
    'AGENT EMAIL',
    'CLIENT TYPE',
    'NOTES',
  ];

  // Hardcoded source of truth for agent -> email. Payment Info Sheet (col AL)
  // only supplies the agent NAME; the email always comes from this map.
  const AGENT_EMAIL_MAP = {
    'faiqa':             'bdm@legendmaritime.com',
    'naushad':           'manager@coraluae.com',
    'numan':             'wm@aim-bc.com',
    'kate':              'wm@aim-bc.com',
    'ali altawel':       'ali_altawel@legendmaritime.com',
    'mustafa':           'ali_altawel@legendmaritime.com',
    'janagan':           'janagan@legendmaritime.com',
    'christian':         'christian@legendmaritime.com',
    'himali':            'renz@legendmaritime.com',
    'ms. sagithra nath': 'cfo@legendmaritime.com',
    'sagithra nath':     'cfo@legendmaritime.com',
    'sagithra':          'cfo@legendmaritime.com',
    'mag':               'bdm@legendmaritime.com',
    'mr. ahnaf':         'info@legendmaritime.com',
    'ahnaf':             'info@legendmaritime.com',
    'ruheed':            'manager@coraluae.com',
    'athul':             'manager@coraluae.com',
    'sanjana':           'janagan@legendmaritime.com',
    'khadija':           'khadija@coraluae.com',
    'renz':              'renz@legendmaritime.com',
  };
  const DEFAULT_AGENT_EMAIL = 'info@legendmaritime.com'; // agent name not in map above

  // ── Helpers ──────────────────────────────────────────────────

  function q(sel) { return document.getElementById(mountId).querySelector(sel); }

  function stripTitlePrefix(name) {
    return String(name || '').replace(/^(mr|mrs|ms|miss|dr|mx|eng|prof)\.?\s+/i, '').trim();
  }

  function findHeaderCols(rows) {
    for (let i = 0; i < Math.min(5, rows.length); i++) {
      const row = rows[i];
      if (!row) continue;
      let clientCol = -1, clientTypeCol = -1, deductionCol = -1;
      row.forEach((v, c) => {
        const h = v ? String(v).toLowerCase().trim() : '';
        if (h.includes('client name')) clientCol = c;
        else if (h.includes('client type')) clientTypeCol = c;
        else if (h.includes('deduction')) deductionCol = c;
      });
      if (clientCol !== -1) {
        return { headerRowIdx: i, clientCol, clientTypeCol, deductionCol };
      }
    }
    return null;
  }

  function splitEmails(value) {
    const text = String(value || '').trim();
    if (!text) return ['', ''];
    const parts = text.split(/[,:;\s]+/).map(p => p.trim()).filter(Boolean);
    return [parts[0] || '', parts[1] || ''];
  }

  // Splits one email cell on any separator (space, comma, semicolon, colon, new line)
  function extractEmails(value) {
    return String(value || '').split(/[,:;\s]+/).map(p => p.trim()).filter(Boolean);
  }

  // ── Build email sheet lookup records ─────────────────────────
  // Email Sheet = Sheet1 of the uploaded file. Columns:
  // A (0) client name · D (3) email · E (4) phone · F (5) nationality · G (6) EID/passport
  // One row per product, so rows with the same name are merged into one record:
  // phone / nationality / ID come from the first row; emails from all rows (no duplicates).

  function buildEmailRecords() {
    const rows = emailData.slice(1);

    const grouped = new Map();
    const records = [];

    rows.forEach(row => {
      const rawName    = String(row[0] || '').trim();
      const parenMatch = rawName.match(/\(([^)]+)\)/);
      const mainName   = rawName.replace(/\([^)]*\)/g, ' ').trim();
      const normName   = normalizeName(mainName || rawName, true);
      const normParen  = parenMatch ? normalizeName(parenMatch[1], true) : '';

      const keys = [normName, normParen].filter(Boolean);
      if (!keys.length) return;

      let record = keys.map(k => grouped.get(k)).find(Boolean);
      if (!record) {
        record = {
          emailSheetClientName: rawName, normName, normParen,
          emailSheetClientNameNoPrefix: stripTitlePrefix(rawName),
          emails: [],
          clientEmailRaw: '',
          nationality: row[5] != null ? String(row[5]).trim() : '',
          eidPassportNo: row[6] != null ? String(row[6]).trim() : '',
          phoneRaw: row[4] != null ? String(row[4]).trim() : '',
        };
        records.push(record);
      }
      keys.forEach(k => { if (!grouped.has(k)) grouped.set(k, record); });

      extractEmails(row[3]).forEach(e => {
        if (!record.emails.some(x => x.toLowerCase() === e.toLowerCase())) record.emails.push(e);
      });
      record.clientEmailRaw = record.emails.join(' ');
    });

    return records;
  }

  function lookupMatch(rawClientName) {
    const norm      = normalizeName(rawClientName, false);
    const parenMatch = rawClientName.match(/\(([^)]+)\)/);
    const normParen  = parenMatch ? normalizeName(parenMatch[1], true) : '';
    const normOuter  = normalizeName(rawClientName.replace(/\([^)]*\)/g, ' ').trim(), true);
    const find = n => emailRecords.find(r => r.normName === n || r.normParen === n);
    return (normParen && find(normParen)) || find(normOuter) || find(norm) || null;
  }

  // ── Payment Info Sheet handling (agent name → agent email) ────
  // OPTIONAL. Client name = col 1 (B), Agent Closing = col 42 (AQ). Agent column
  // uses fill-down since merged cells leave it blank on repeat rows.

  function handlePaymentInfoFile(buf, filename) {
    const wb = XLSX.read(buf, { type: 'array', cellDates: false });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, raw: false });
    const dataRows = rows.slice(1);

    paymentAgentMap = new Map();
    paymentClientTypeMap = new Map(); // normName/normParen -> "Local"/"International"
    paymentNameBridge = new Map(); // norm variant -> alt norm variant (paren <-> outer), from same row
    paymentAllNames = new Set();   // every normalized standalone name seen in the sheet
    let lastAgent = '', lastClientType = '', lastClientName = '';

    dataRows.forEach(row => {
      const rawName = row[1] != null ? String(row[1]).trim() : '';
      if (rawName && rawName !== lastClientName) { lastAgent = ''; lastClientType = ''; lastClientName = rawName; }

      const cellAgent = row[42] != null ? String(row[42]).trim() : '';
      if (cellAgent) lastAgent = cellAgent;
      const agent = cellAgent || lastAgent;

      const cellClientType = row[40] != null ? String(row[40]).trim() : '';
      if (cellClientType) lastClientType = cellClientType;
      const clientType = cellClientType || lastClientType;

      if (rawName) {
        const parenMatch = rawName.match(/\(([^)]+)\)/);
        const mainName   = rawName.replace(/\([^)]*\)/g, ' ').trim();
        const normName   = normalizeName(mainName || rawName, true);
        const normParen  = parenMatch ? normalizeName(parenMatch[1], true) : '';

        paymentAllNames.add(normName);
        if (normParen) paymentAllNames.add(normParen);

        if (agent) {
          paymentAgentMap.set(normName, agent);
          if (normParen) paymentAgentMap.set(normParen, agent);
        }

        if (clientType) {
          const clientTypeNorm = /^international$/i.test(clientType) ? 'International' : /^local$/i.test(clientType) ? 'Local' : clientType;
          paymentClientTypeMap.set(normName, clientTypeNorm);
          if (normParen) paymentClientTypeMap.set(normParen, clientTypeNorm);
        }

        // Bridge: link the outside-parenthesis name to the inside-parenthesis
        // name (and vice versa), so if File 1 only shows one side, we can
        // still try the other side against the Email Sheet.
        if (normParen && normName && normParen !== normName) {
          paymentNameBridge.set(normName, normParen);
          paymentNameBridge.set(normParen, normName);
        }
      }
    });

    paymentInfoLoaded = true;
    q('#em-file3-loaded').classList.add('show');
    q('#em-file3-loaded-name').textContent = filename;
    checkReady();
  }

  function resolveAgentEmail(rawClientName) {
    const parenMatch = rawClientName.match(/\(([^)]+)\)/);
    const normParen  = parenMatch ? normalizeName(parenMatch[1], true) : '';
    const normOuter  = normalizeName(rawClientName.replace(/\([^)]*\)/g, ' ').trim(), true);

    const agent = (normParen && paymentAgentMap.get(normParen)) || paymentAgentMap.get(normOuter) || '';
    if (!agent) return '';
    return AGENT_EMAIL_MAP[agent.toLowerCase().trim()] || DEFAULT_AGENT_EMAIL;
  }

  function resolveClientType(rawClientName) {
    const parenMatch = rawClientName.match(/\(([^)]+)\)/);
    const normParen  = parenMatch ? normalizeName(parenMatch[1], true) : '';
    const normOuter  = normalizeName(rawClientName.replace(/\([^)]*\)/g, ' ').trim(), true);

    return (normParen && paymentClientTypeMap.get(normParen)) || paymentClientTypeMap.get(normOuter) || '';
  }

  // Try the Payment Info Sheet bridge name(s) against the Email Sheet when a
  // direct File 1 -> Email Sheet match fails. (Does nothing if no Payment Info Sheet.)
  function lookupViaBridge(rawClientName) {
    const parenMatch = rawClientName.match(/\(([^)]+)\)/);
    const normParen  = parenMatch ? normalizeName(parenMatch[1], true) : '';
    const normOuter  = normalizeName(rawClientName.replace(/\([^)]*\)/g, ' ').trim(), true);

    const alt = (normParen && paymentNameBridge.get(normParen)) || paymentNameBridge.get(normOuter) || '';
    if (!alt) return null;
    return emailRecords.find(r => r.normName === alt || r.normParen === alt) || null;
  }

  const BLANK_MATCH = { emailSheetClientName: '', eidPassportName: '', eidPassportNo: '', nationality: '', phone: '', email1: '', email2: '', isMatched: false };

  // Resolves a File 1 client name to Email Sheet data. Tries a direct match,
  // then the Payment Info Sheet paren/outer bridge, then — for joint names
  // like "A & B" — splits and matches each side separately. The split only
  // runs if at least one side is a real standalone name in the Payment Info
  // Sheet, so company names like "X & Y Logistics L.L.C." are never split.
  function resolveClientMatch(rawClientName) {
    const direct = lookupMatch(rawClientName) || lookupViaBridge(rawClientName);
    if (direct) {
      const [e1, e2] = splitEmails(direct.clientEmailRaw);
      return {
        emailSheetClientName: direct.emailSheetClientName,
        eidPassportName: direct.emailSheetClientNameNoPrefix,
        eidPassportNo: direct.eidPassportNo,
        nationality: direct.nationality,
        phone: direct.phoneRaw,
        email1: e1, email2: e2,
        isMatched: true,
      };
    }

    if (rawClientName.includes(' & ')) {
      const parts = rawClientName.split(' & ').map(p => p.trim()).filter(Boolean);
      if (parts.length === 2 && parts.some(p => paymentAllNames.has(normalizeName(p, true)))) {
        const m1 = lookupMatch(parts[0]) || lookupViaBridge(parts[0]);
        const m2 = lookupMatch(parts[1]) || lookupViaBridge(parts[1]);
        if (m1 || m2) {
          const e1 = m1 ? splitEmails(m1.clientEmailRaw)[0] : '';
          const e2 = m2 ? splitEmails(m2.clientEmailRaw)[0] : '';
          return {
            emailSheetClientName: [m1 && m1.emailSheetClientName, m2 && m2.emailSheetClientName].filter(Boolean).join(' & '),
            eidPassportName: [m1 && m1.emailSheetClientNameNoPrefix, m2 && m2.emailSheetClientNameNoPrefix].filter(Boolean).join(' & '),
            eidPassportNo: [m1 && m1.eidPassportNo, m2 && m2.eidPassportNo].filter(Boolean).join(' / '),
            nationality: [m1 && m1.nationality, m2 && m2.nationality].filter(Boolean).join(' / '),
            phone: [m1 && m1.phoneRaw, m2 && m2.phoneRaw].filter(Boolean).join(' / '),
            email1: e1, email2: e2,
            isMatched: true,
          };
        }
      }
    }

    return BLANK_MATCH;
  }

  // ── File 1 handling ──────────────────────────────────────────

  function handleFile1(buf, filename) {
    const errEl = q('#em-file1-error');
    errEl.className = 'msg'; errEl.textContent = '';

    let wb;
    try {
      wb = XLSX.read(buf, { type: 'array', cellDates: false });
    } catch (ex) {
      errEl.className = 'msg error show';
      errEl.textContent = 'Error reading file: ' + ex.message;
      return;
    }

    const sheetsFound = [];
    wb.SheetNames.forEach(name => {
      const ws = wb.Sheets[name];
      const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, raw: false });
      const hdr = findHeaderCols(rows);
      if (hdr) sheetsFound.push({ name, ...hdr, rows });
    });

    if (sheetsFound.length === 0) {
      errEl.className = 'msg error show';
      errEl.textContent = '⚠ No "CLIENT NAME" column header found in this file. Tool cannot proceed.';
      file1Workbook = null;
      file1Sheets = [];
      q('#em-file1-loaded').classList.remove('show');
      q('#em-sheet-select-card').style.display = 'none';
      checkReady();
      return;
    }

    file1Workbook = wb;
    file1Sheets = sheetsFound;
    selectedSheetNames = [sheetsFound[0].name];

    q('#em-file1-loaded').classList.add('show');
    q('#em-file1-loaded-name').textContent = filename;
    q('#em-file1-loaded-meta').textContent = `${sheetsFound.length} tab(s) with CLIENT NAME found`;

    renderSheetSelector();
    checkReady();
  }

  function renderSheetSelector() {
    const card = q('#em-sheet-select-card');
    const list = q('#em-sheet-list');
    if (file1Sheets.length <= 1) {
      card.style.display = 'none';
      return;
    }
    card.style.display = 'block';
    list.innerHTML = file1Sheets.map((s, i) => {
      const checked = i === 0 ? 'checked disabled' : (selectedSheetNames.includes(s.name) ? 'checked' : '');
      return `<label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--liq-text);padding:6px 0;">
        <input type="checkbox" data-sheet="${esc(s.name)}" ${checked} style="width:16px;height:16px;">
        ${esc(s.name)} ${i === 0 ? '<span style="color:var(--liq-text-hint);font-size:11px;">(default)</span>' : ''}
      </label>`;
    }).join('');

    list.querySelectorAll('input[type=checkbox]').forEach(cb => {
      cb.addEventListener('change', () => {
        const name = cb.dataset.sheet;
        if (cb.checked) {
          if (!selectedSheetNames.includes(name)) selectedSheetNames.push(name);
        } else {
          selectedSheetNames = selectedSheetNames.filter(n => n !== name);
        }
      });
    });
  }

  // ── Email sheet handling ─────────────────────────────────────

  function handleEmailFile(buf, filename) {
    const wb = XLSX.read(buf, { type: 'array', cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]]; // Sheet1 only
    emailData = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, raw: false });
    q('#em-file2-loaded').classList.add('show');
    q('#em-file2-loaded-name').textContent = filename;
    checkReady();
  }

  // ── Ready check ──────────────────────────────────────────────
  // Payment Info Sheet is optional.

  function checkReady() {
    const btn  = q('#em-generate-btn');
    const hint = q('#em-generate-hint');
    const ready = file1Sheets.length > 0 && emailData.length > 0;
    btn.disabled = !ready;
    hint.textContent = ready
      ? (paymentInfoLoaded
          ? 'Ready to generate'
          : 'Ready to generate (no Payment Info Sheet: Agent Email and Client Type will be blank)')
      : file1Sheets.length === 0
        ? 'Upload File 1 (with CLIENT NAME column) to continue'
        : 'Upload email sheet to continue';
  }

  // ── Generate ─────────────────────────────────────────────────

  function generate() {
    emailRecords = buildEmailRecords();
    outputBySheet = {};

    let totalRows = 0, totalMatched = 0;

    selectedSheetNames.forEach(sheetName => {
      const sheet = file1Sheets.find(s => s.name === sheetName);
      if (!sheet) return;

      const dataRows = sheet.rows.slice(sheet.headerRowIdx + 1).filter(r => r && r.some(v => v !== null && v !== ''));

      const results = dataRows.map(row => {
        const rawClientName = row[sheet.clientCol] != null ? String(row[sheet.clientCol]).trim() : '';
        const clientType = sheet.clientTypeCol !== -1 && row[sheet.clientTypeCol] != null
          ? String(row[sheet.clientTypeCol]).trim() : '';
        const deduction = sheet.deductionCol !== -1 && row[sheet.deductionCol] != null
          ? String(row[sheet.deductionCol]).trim() : '';

        const match = rawClientName ? resolveClientMatch(rawClientName) : BLANK_MATCH;
        const agentEmail = rawClientName ? resolveAgentEmail(rawClientName) : '';
        const paymentClientType = rawClientName ? resolveClientType(rawClientName) : '';

        const notes = [];
        if (rawClientName && !match.isMatched) notes.push('Not found in Email Sheet');
        else if (rawClientName && match.isMatched && !match.email1 && !match.email2) notes.push('Matched but no email listed in Email Sheet');
        if (paymentInfoLoaded && rawClientName && !agentEmail) notes.push('Not found in Payment Info Sheet');

        return {
          clientType,
          clientName: rawClientName,
          emailSheetClientName: match.emailSheetClientName,
          eidPassportName: match.eidPassportName,
          eidPassportNo: match.eidPassportNo,
          nationality: match.nationality,
          phone: match.phone,
          deduction,
          email1: match.email1, email2: match.email2, agentEmail,
          paymentClientType,
          notes: notes.join('; '),
          matched: match.isMatched,
        };
      });

      outputBySheet[sheetName] = { results };
      totalRows += results.length;
      totalMatched += results.filter(r => r.matched).length;
    });

    renderPreview(totalRows, totalMatched);
  }

  // ── Preview ──────────────────────────────────────────────────

  function renderPreview(totalRows, totalMatched) {
    const resCard = q('#em-results-card');
    resCard.style.display = 'block';

    const firstSheet = selectedSheetNames[0];
    const data = outputBySheet[firstSheet];

    q('#em-results-title').textContent =
      `${selectedSheetNames.length} tab(s) · ${totalRows} rows · ${totalMatched} matched`;

    const PREVIEW_COLUMNS = ['CLIENT NAME', 'CLIENT NAME (EMAIL SHEET)', 'CLIENT NAME (EID/PASSPORT)', 'EID/PASSPORT NO.', 'NATIONALITY', 'AGENT EMAIL', 'CLIENT TYPE', 'NOTES'];

    document.getElementById(mountId).querySelector('#em-table-head').innerHTML =
      '<tr>' + PREVIEW_COLUMNS.map(c => `<th>${esc(c)}</th>`).join('') + '</tr>';

    document.getElementById(mountId).querySelector('#em-table-body').innerHTML =
      data.results.slice(0, PREVIEW_COUNT).map(r => {
        return `<tr>
          <td class="td-name">${esc(r.clientName || '')}</td>
          <td style="color:var(--text-muted);font-size:12px">${esc(r.emailSheetClientName || '')}</td>
          <td style="color:var(--text-muted);font-size:12px">${esc(r.eidPassportName || '')}</td>
          <td style="color:var(--text-muted);font-size:12px">${esc(r.eidPassportNo || '')}</td>
          <td>${esc(r.nationality || '')}</td>
          <td style="color:var(--text-muted);font-size:12px">${esc(r.agentEmail || '')}</td>
          <td style="color:var(--text-muted);font-size:12px">${esc(r.paymentClientType || '')}</td>
          <td style="color:var(--red-text, #e88);font-size:12px">${esc(r.notes || '')}</td>
        </tr>`;
      }).join('');

    const moreEl = q('#em-more-rows');
    if (data.results.length > PREVIEW_COUNT) {
      moreEl.style.display = 'block';
      moreEl.textContent = `+ ${data.results.length - PREVIEW_COUNT} more rows in this tab · all included in export`;
    } else {
      moreEl.style.display = 'none';
    }

    if (selectedSheetNames.length > 1) {
      q('#em-multi-note').style.display = 'block';
      q('#em-multi-note').textContent = `Showing preview for "${firstSheet}" tab only. All ${selectedSheetNames.length} selected tabs are included in the export.`;
    } else {
      q('#em-multi-note').style.display = 'none';
    }
  }

  // ── Export ───────────────────────────────────────────────────

  function exportResults() {
    if (!Object.keys(outputBySheet).length) return;

    const wb = XLSX.utils.book_new();

    selectedSheetNames.forEach(sheetName => {
      const data = outputBySheet[sheetName];
      if (!data) return;

      const exportRows = data.results.map(r => ({
        'CLIENT NAME':                  r.clientName,
        'CLIENT NAME (EMAIL SHEET)':    r.emailSheetClientName,
        'CLIENT NAME (EID/PASSPORT)':   r.eidPassportName,
        'EID/PASSPORT NO.':             r.eidPassportNo,
        'NATIONALITY':                  r.nationality,
        'PHONE NUMBER':                 r.phone,
        'EMAIL 1':                      r.email1,
        'EMAIL 2':                      r.email2,
        'AGENT EMAIL':                  r.agentEmail,
        'CLIENT TYPE':                  r.paymentClientType,
        'NOTES':                        r.notes,
      }));

      const ws = XLSX.utils.json_to_sheet(exportRows, { header: OUTPUT_COLUMNS });
      const safeName = sheetName.substring(0, 31);
      XLSX.utils.book_append_sheet(wb, ws, safeName);
    });

    const today = new Date();
    const dd = String(today.getDate()).padStart(2,'0');
    const mmm = MONTHS[today.getMonth()].toUpperCase();
    const yyyy = today.getFullYear();
    const hh = String(today.getHours()).padStart(2,'0');
    const min = String(today.getMinutes()).padStart(2,'0');
    const ss = String(today.getSeconds()).padStart(2,'0');
    XLSX.writeFile(wb, `EMAIL_MATCHER_${dd}${mmm}${yyyy}_${hh}${min}${ss}.xlsx`);
  }

  // ── Upload zone wiring ───────────────────────────────────────

  function setupUpload(inputId, zoneId, onLoad) {
    const mount = document.getElementById(mountId);
    const input = mount.querySelector(`#${inputId}`);
    const zone  = mount.querySelector(`#${zoneId}`);
    if (!input || !zone) return;

    input.addEventListener('change', e => handleFile(e.target.files[0]));
    zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', e => { e.preventDefault(); zone.classList.remove('dragover'); handleFile(e.dataTransfer.files[0]); });

    function handleFile(file) {
      if (!file) return;
      if (!file.name.match(/\.(xlsx|xls)$/i)) return;
      const reader = new FileReader();
      reader.onload = ev => onLoad(ev.target.result, file.name);
      reader.readAsArrayBuffer(file);
    }
  }

  // ── Build UI ─────────────────────────────────────────────────

  function buildUI() {
    const mount = document.getElementById(mountId);
    mount.innerHTML = `
      <div class="upload-row">
        <div class="card">
          <div class="section-label">File 1 <span class="optional-label">needs CLIENT NAME column</span></div>
          <div class="upload-zone upload-zone-sm" id="em-zone-file1">
            <input type="file" accept=".xlsx,.xls" id="em-input-file1" />
            <div class="upload-zone-text"><strong>Click to upload</strong><span>any file</span></div>
          </div>
          <div class="file-loaded" id="em-file1-loaded">
            <span class="file-loaded-name" id="em-file1-loaded-name"></span>
            <span class="file-loaded-meta" id="em-file1-loaded-meta"></span>
          </div>
          <div class="msg" id="em-file1-error"></div>
        </div>
        <div class="card">
          <div class="section-label">Email Sheet</div>
          <div class="upload-zone upload-zone-sm" id="em-zone-file2">
            <input type="file" accept=".xlsx,.xls" id="em-input-file2" />
            <div class="upload-zone-text"><strong>Click to upload</strong><span>email sheet</span></div>
          </div>
          <div class="file-loaded" id="em-file2-loaded">
            <span class="file-loaded-name" id="em-file2-loaded-name"></span>
          </div>
        </div>
        <div class="card">
          <div class="section-label">Payment Info Sheet <span class="optional-label">optional</span></div>
          <div class="upload-zone upload-zone-sm" id="em-zone-file3">
            <input type="file" accept=".xlsx,.xls" id="em-input-file3" />
            <div class="upload-zone-text"><strong>Click to upload</strong><span>.xlsx</span></div>
          </div>
          <div class="file-loaded" id="em-file3-loaded">
            <span class="file-loaded-name" id="em-file3-loaded-name"></span>
          </div>
        </div>
      </div>

      <div class="card" id="em-sheet-select-card" style="display:none;">
        <div class="section-label">Multiple tabs detected</div>
        <p class="card-hint">Select which tabs to also match. The first tab is included by default.</p>
        <div id="em-sheet-list"></div>
      </div>

      <div class="card action-card">
        <button class="btn-primary" id="em-generate-btn" disabled>Generate</button>
        <div class="msg" id="em-generate-error"></div>
        <span class="generate-hint" id="em-generate-hint">Upload File 1 (with CLIENT NAME column) to continue</span>
      </div>

      <div id="em-results-card" class="card" style="display:none;margin-top:1rem;">
        <div class="results-header">
          <div>
            <div class="section-label" style="margin-bottom:2px;">Results</div>
            <div class="results-title" id="em-results-title">—</div>
          </div>
          <button class="btn-primary" id="em-export-btn">↓ Export to Excel</button>
        </div>
        <p class="card-hint" id="em-multi-note" style="display:none;"></p>
        <div class="table-wrap">
          <table>
            <thead id="em-table-head"></thead>
            <tbody id="em-table-body"></tbody>
          </table>
          <div class="more-rows" id="em-more-rows" style="display:none;"></div>
        </div>
      </div>
    `;
  }

  // ── Init ─────────────────────────────────────────────────────

  function init(id) {
    mountId = id;
    if (inited) return;
    inited = true;

    buildUI();
    setupUpload('em-input-file1', 'em-zone-file1', handleFile1);
    setupUpload('em-input-file2', 'em-zone-file2', handleEmailFile);
    setupUpload('em-input-file3', 'em-zone-file3', handlePaymentInfoFile);

    q('#em-generate-btn').addEventListener('click', generate);
    q('#em-export-btn').addEventListener('click', exportResults);
  }

  return { init };

})();