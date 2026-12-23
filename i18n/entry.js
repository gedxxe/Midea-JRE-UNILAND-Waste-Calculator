export const gasMessages = {
  r32LegacyHint: [
    'Legacy range: {min}–{max} mm. Each mm reading needs its own temperature (-20 to 50 °C).',
    '旧式范围：{min}–{max} mm。每次 mm 读数均需对应温度（-20 至 50 °C）。',
    'Rentang legacy: {min}–{max} mm. Setiap reading mm perlu suhunya sendiri (-20 hingga 50 °C).',
  ],
  gasSequenceDirect: [
    'Stock decreased during refill. Check readings and event order.',
    '补充时库存下降，请核对读数与顺序。',
    'Stok turun saat refill. Periksa reading dan urutannya.',
  ],
  gasStockIncreaseDirect: [
    'Stock increased. Check readings and any missing refill. You can still save and copy.',
    '库存增加，请核对读数及漏记的补充；仍可保存和复制。',
    'Stok bertambah. Periksa reading dan refill yang belum dicatat. Tetap bisa disimpan dan disalin.',
  ],
  gasReadingUnit: ['Reading unit', '读数单位', 'Satuan reading'],
  r32UnitKg: ['kg · direct stock', 'kg · 直接库存', 'kg · stok langsung'],
  r32UnitMm: ['mm · legacy conversion', 'mm · 旧式换算', 'mm · konversi legacy'],
  r32KgHint: [
    'Enter remaining stock in kg. No conversion or temperature is required. Legacy mm readings remain available.',
    '直接填写剩余库存 kg，无需换算或温度。仍可使用旧式 mm 读数。',
    'Isi sisa stok dalam kg. Tidak perlu konversi atau suhu. Reading mm tetap tersedia sebagai opsi legacy.',
  ],
  gasUnitClearHint: [
    'Clear the reading before changing its unit.',
    '更改单位前请先清空读数。',
    'Kosongkan reading sebelum mengganti satuan.',
  ],
  gasUnit: ['Unsupported reading unit.', '不支持的读数单位。', 'Satuan reading tidak didukung.'],
  gasTitle: ['{plant} gas consumption', '{plant} 气体用量', 'Konsumsi gas {plant}'],
  gasSourceUniland: [
    'Uses the UNILAND workbook mass tables. R32 requires temperature for each reading. LPG follows the printed kg values, which differ from the stated density and capacity. Table limits are not filling limits.',
    '使用 UNILAND 工作簿质量表。每次 R32 读数需填写温度。LPG 使用原表 kg 数值，其与标注密度和容量不一致。表格范围不代表充装限值。',
    'Menggunakan tabel massa workbook UNILAND. Setiap reading R32 perlu suhu. LPG mengikuti angka kg tabel yang berbeda dari keterangan densitas dan kapasitas. Batas tabel bukan batas pengisian tangki.',
  ],
  gasHint: [
    'Enter start and end stock. Add any refills for this period.',
    '填写本时段期初和期末库存，并记录期间的补充。',
    'Isi stok awal dan akhir. Tambahkan refill yang terjadi dalam periode ini.',
  ],
  gasSource: [
    'R32 uses direct kg stock readings. Legacy R32 mm readings require temperature. Other gases use the supplied tank tables.',
    'R32 直接使用 kg 库存读数；旧式 mm 读数需要温度。其他气体使用提供的储罐数据表。',
    'R32 memakai reading stok kg langsung. Reading R32 mm legacy memerlukan suhu. Gas lain memakai tabel tangki yang diberikan.',
  ],
  gasEnable: ['Calculate from tank readings', '根据储罐读数计算', 'Hitung dari reading tangki'],
  gasDisabled: [
    'Use manual consumption below, or enable tank readings.',
    '可填写下方手动用量，或启用储罐读数。',
    'Isi konsumsi manual di bawah, atau aktifkan reading tangki.',
  ],
  gasCalculated: [
    ' (calculated from tank readings)',
    '（根据储罐读数计算）',
    ' (dihitung dari reading tangki)',
  ],
  gasShiftStart: ['Start stock', '期初库存', 'Stok awal'],
  gasShiftEnd: ['End stock', '期末库存', 'Stok akhir'],
  gasStart: ['Before Work', '工作前', 'Before Work'],
  gasEnd: ['After Work / next morning', '工作后 / 次日早上', 'After Work / pagi berikutnya'],
  gasBefore: ['Before Refill', '补充前', 'Before Refill'],
  gasAfter: ['After Refill', '补充后', 'After Refill'],
  gasTemperatureLabel: ['Temperature (°C)', '温度 (°C)', 'Suhu (°C)'],
  gasAdd: ['Add refill', '添加补充记录', 'Tambah refill'],
  gasRemove: ['Remove refill {number}', '删除第 {number} 次补充', 'Hapus refill {number}'],
  gasRefill: ['Refill {number}', '第 {number} 次补充', 'Refill {number}'],
  gasTotal: ['Consumption', '用量', 'Konsumsi'],
  gasIncreaseTotal: ['Measured stock increase', '测得库存增加', 'Kenaikan stok terukur'],
  gasFormula: [
    'Initial kg + refill kg − final kg. Enter refills for this period only, in time order. The 24-hour record needs the refills from both shifts. Without refill, leave the list empty.',
    '初始 kg + 补充 kg − 最终 kg。按时间顺序填写本时段补充记录；24小时记录包含两个班次的补充。未补充时留空。',
    'Kg awal + kg refill − kg akhir. Isi refill untuk periode ini sesuai urutan waktu. Catatan 24 jam perlu refill dari kedua shift. Tanpa refill, biarkan kosong.',
  ],
  gasRangeHint: [
    'Range: {min}–{max} {unit}. Use - for unavailable readings.',
    '范围：{min}–{max} {unit}。无法读取时填 -。',
    'Rentang: {min}–{max} {unit}. Isi - jika reading tidak tersedia.',
  ],
  gasTempHint: [
    'R32 temperature: -20 to 50 °C, including decimals. Enter the applicable temperature; there is no automatic default.',
    'R32 温度：-20 至 50 °C，支持小数。请填写适用温度，无自动默认值。',
    'Suhu R32: -20 hingga 50 °C, termasuk desimal. Isi suhu yang digunakan; tidak ada nilai default otomatis.',
  ],
  gasEmpty: ['Enter the raw reading.', '请输入原始读数。', 'Isi reading mentah.'],
  gasNumber: [
    'Use a decimal number without unit suffixes.',
    '请输入小数，不要填写单位。',
    'Gunakan angka desimal tanpa akhiran satuan.',
  ],
  gasRange: [
    'Outside the reference table range.',
    '超出参考表范围。',
    'Di luar rentang tabel referensi.',
  ],
  gasTemperature: [
    'Enter temperature from -20 to 50 °C.',
    '请输入 -20 至 50 °C 的温度。',
    'Isi suhu dari -20 hingga 50 °C.',
  ],
  gasSequence: [
    'Converted stock decreased during refill. Check readings, temperatures and event order.',
    '换算库存在补充时减少。请检查读数、温度和记录顺序。',
    'Stok hasil konversi turun saat refill. Periksa reading, suhu, dan urutan pencatatan.',
  ],
  gasStockIncrease: [
    'Stock increase detected. Check readings, temperature and missing refills. You can still save and copy.',
    '检测到库存增加。请核对读数、温度及漏记的补充；仍可保存和复制。',
    'Ada kenaikan stok. Periksa reading, suhu, dan refill yang belum dicatat. Tetap bisa disimpan dan disalin.',
  ],
  gasUnavailable: [
    'Consumption unavailable: a reading is marked -.',
    '用量不可用：有读数标记为 -。',
    'Konsumsi tidak tersedia: ada reading bertanda -.',
  ],
  gasPending: [
    'Complete the readings to calculate consumption.',
    '填写完整读数以计算用量。',
    'Lengkapi reading untuk menghitung konsumsi.',
  ],
};

export const waterMessages = {
  airFlowTitle: ['Air Compressor consumption', '压缩空气用量', 'Konsumsi Air Compressor'],
  airFlowHint: [
    'Enter cumulative readings in Nm³. End minus start gives consumption for this period.',
    '填写累计读数（Nm³）。结束减开始，得到本时段用量。',
    'Isi reading kumulatif dalam Nm³. Reading akhir dikurangi awal menghasilkan konsumsi periode ini.',
  ],
  airFlowStarts: [
    'Applies from 12 November 2026, 08:00 WIB. Earlier reports keep their previous calculation.',
    '自2026年11月12日08:00 WIB起适用，之前的报表保持原计算。',
    'Berlaku mulai 12 November 2026, 08.00 WIB. Laporan sebelumnya tetap memakai perhitungan lama.',
  ],
  airFlowIncomplete: [
    'Enter both Air Compressor flow readings.',
    '请填写起止压缩空气流量读数。',
    'Isi kedua reading flow Air Compressor.',
  ],
  airFlowInvalid: [
    'Use nonnegative readings with up to six decimal places.',
    '请输入非负读数，最多六位小数。',
    'Gunakan reading nonnegatif, maksimal enam angka desimal.',
  ],
  airFlowDecreased: [
    'The flow reading decreased. Check the readings or a meter reset.',
    '流量读数下降。请检查读数或仪表是否重置。',
    'Reading flow menurun. Periksa reading atau kemungkinan reset meter.',
  ],
  airFlowUnavailable: [
    'Air Compressor flow is unavailable.',
    '压缩空气流量不可用。',
    'Flow Air Compressor tidak tersedia.',
  ],
  waterTitle: ['Water consumption', '用水量', 'Konsumsi air'],
  waterHint: [
    'Enter cumulative flow-meter readings in m³. End minus start gives consumption for the starting date or combined period.',
    '填写流量计累计读数（m³）。结束减开始，得到开始日期或合并周期的用水量。',
    'Isi reading kumulatif flow meter dalam m³. Reading akhir dikurangi awal menghasilkan konsumsi untuk tanggal awal atau periode gabungan.',
  ],
  waterIncomplete: ['Enter both water readings.', '请填写起止水表读数。', 'Isi kedua reading air.'],
  waterInvalid: [
    'Use nonnegative decimal readings, up to six decimal places.',
    '请输入非负读数，最多六位小数。',
    'Gunakan reading nonnegatif, maksimal enam angka desimal.',
  ],
  waterDecreased: [
    'The water reading decreased. Check the meter or a possible reset.',
    '水表读数下降。请检查读数或水表是否重置。',
    'Reading air menurun. Periksa meter atau kemungkinan reset.',
  ],
  waterUnavailable: [
    'Water reading unavailable.',
    '水表读数不可用。',
    'Reading air tidak tersedia.',
  ],
  waterLegacy: [
    'Previously saved consumption: {value} m³. No flow-meter readings were recorded.',
    '之前保存的用量：{value} m³。未记录流量计读数。',
    'Konsumsi tersimpan sebelumnya: {value} m³. Reading flow meter belum dicatat.',
  ],
  waterUseReadings: ['Use flow-meter readings', '使用流量计读数', 'Gunakan reading flow meter'],
};

export const excelMessages = {
  excelRange: [
    'Excel {start}:{end} · {period}',
    'Excel {start}:{end} · {period}',
    'Excel {start}:{end} · {period}',
  ],
  excelView: ['Excel row', 'Excel 行', 'Baris Excel'],
  excelPaste: [
    'Paste at {start} on the matching {period} row. {count} columns through {end}, without a date. {separator} stays blank.',
    '粘贴到对应{period}行的 {start} 列。共 {count} 列，至 {end}，不含日期。{separator} 保持空白。',
    'Tempel mulai {start} pada baris {period} yang sesuai. {count} kolom sampai {end}, tanpa tanggal. {separator} tetap kosong.',
  ],
  excelUnmapped: [
    'No confirmed Excel column for {names}.',
    '尚未确定 {names} 对应的 Excel 列。',
    'Kolom Excel untuk {names} belum terkonfirmasi.',
  ],
  excelTarget: [
    'Use an empty, unmerged destination row. Pasting replaces cells in this range.',
    '请选择未合并的空白目标行。粘贴会替换该范围的单元格。',
    'Gunakan baris tujuan kosong tanpa merged cells. Paste mengganti sel dalam rentang ini.',
  ],
  excelManual: [
    'Fill in Excel: {columns}.',
    '请在 Excel 中填写：{columns}。',
    'Isi di Excel: {columns}.',
  ],
  excelStock: [
    'Negative gas values mean measured stock increased: {columns}.',
    '气体负值表示实测库存增加：{columns}。',
    'Nilai gas negatif berarti stok terukur meningkat: {columns}.',
  ],
  excelUnits: [
    'Units differ from this template: {columns}. Check these cells.',
    '单位与此模板不同：{columns}。请检查这些单元格。',
    'Satuan berbeda dari template: {columns}. Periksa sel tersebut.',
  ],
  excelDay: ['Day / After production', '白班 / 生产时段', 'Day / After production'],
  excelNight: ['Night shift', '夜班', 'Night shift'],
  excelDaily: ['24 hours', '24小时', '24 jam'],
};

export const workingHoursMessages = {
  shiftConflict: [
    'After production and Night have conflicting shared readings. Use a matching backup; current entries are preserved.',
    '生产时段与夜班共用读数冲突。请使用匹配的备份，当前输入已保留。',
    'Reading bersama After production dan Night bertentangan. Gunakan backup yang sesuai; isian saat ini tetap tersimpan.',
  ],
  backupLegacyConfirm: [
    'This older backup replaces its included drafts and keeps shift drafts that are absent. Conflicting shared readings are rejected. Undo can restore the previous workspace.',
    '旧备份替换其包含的草稿，保留未包含的班次草稿。共用读数若冲突则拒绝恢复。可撤销恢复原工作区。',
    'Backup lama mengganti draft yang disertakan dan mempertahankan draft shift yang tidak ada di file. Reading bersama yang bertentangan akan ditolak. Undo dapat mengembalikan workspace.',
  ],
  workMorningReading: ['Morning reading', '早晨读数', 'Reading pagi'],
  workEveningReading: ['After-work reading', '下班读数', 'Reading selesai kerja'],
  readingMode: ['Reading mode', '记录模式', 'Mode reading'],
  dailyMode: [
    '24 HOURS · morning to next morning',
    '24小时 · 早晨至次日早晨',
    '24 HOURS · pagi ke pagi berikutnya',
  ],
  workingMode: [
    'AFTER PRODUCTION · morning to evening',
    '生产时段 · 早晨至下班',
    'AFTER PRODUCTION · pagi ke sore',
  ],
  workTitle: [
    'After-production energy report',
    '生产时段能源报表',
    'Laporan energi After production',
  ],
  workHint: [
    'Use actual reading times. Matching times share readings across periods.',
    '填写实际抄表时间。各时段共用日期和时间相同的读数。',
    'Isi waktu pengambilan yang sebenarnya. Periode dengan tanggal dan jam yang sama berbagi data.',
  ],
  workDate: ['Shift date', '班次日期', 'Tanggal shift'],
  workStart: ['Morning reading time', '早晨抄表时间', 'Waktu reading pagi'],
  workEnd: ['After-work reading time', '下班抄表时间', 'Waktu reading selesai kerja'],
  workNotice: [
    '{date} · {start} to {end} WIB. After-production report.',
    '{date} · {start} 至 {end} WIB。生产时段用电报告。',
    '{date} · {start} ke {end} WIB. Laporan After production.',
  ],
  workMorning: [
    'Use matching 08:00 daily reading',
    '使用日期匹配的每日 08:00 读数',
    'Gunakan reading harian 08.00 yang tanggalnya sama',
  ],
  workMorningConfirm: [
    'Replace the morning electricity readings with the matching daily 08:00 column? Evening readings remain.',
    '用日期匹配的每日 08:00 读数替换早晨用电读数？晚间读数保留。',
    'Ganti reading listrik pagi dengan kolom harian 08.00 yang tanggalnya sama? Reading sore tetap tersimpan.',
  ],
  workMorningUnavailable: [
    'No matching daily 08:00 readings in this workspace. Enter the morning readings or import a timed raw list.',
    '此工作区没有日期匹配的每日 08:00 读数。请填写早晨读数或导入带时间的原始列表。',
    'Belum ada reading harian 08.00 yang tanggalnya sama di workspace ini. Isi reading pagi atau impor daftar raw dengan waktu.',
  ],
  workMorningCopied: [
    'Matching morning readings copied. Review incomplete cells before saving.',
    '已复制日期匹配的早晨读数。保存前请检查未填写的单元格。',
    'Reading pagi yang tanggalnya sama disalin. Periksa kolom kosong sebelum menyimpan.',
  ],
  workImportTime: [
    'Set a valid reading time in the selected work column. Daily imports accept 08:00 only or no time line.',
    '请为所选工作时段列设置有效时间。每日导入仅接受 08:00 或不带时间行。',
    'Atur waktu valid pada kolom jam kerja yang dipilih. Impor harian hanya menerima 08:00 atau tanpa baris waktu.',
  ],
  workNextHint: [
    'Next day reuses the recorded next morning as After production start. Unknown readings stay empty. Save completed shifts before moving on.',
    '下一天将已记录的次日早晨读数用于生产时段开始。未知读数留空。继续前请保存已完成班次。',
    'Next day memakai reading pagi berikutnya sebagai awal After production. Reading yang belum ada tetap kosong. Simpan shift lengkap sebelum lanjut.',
  ],
  workImportHint: [
    'Without a Reading time line, import uses the selected column time. Morning/evening date labels are optional and never choose a shift.',
    '没有 Reading time 行时，导入采用所选列时间。日期旁早晚标签可有可无，不用于选择班次。',
    'Tanpa baris Reading time, impor memakai waktu kolom pilihan. Label pagi/sore opsional dan tidak menentukan shift.',
  ],
  workTimeRequired: [
    'Enter a valid reading time before exporting.',
    '导出前请填写有效抄表时间。',
    'Isi waktu reading yang valid sebelum ekspor.',
  ],
  workGraphHint: [
    'Saved energy and utilities for the selected period. Actual reading times are retained. Older electricity-only records have no utility values.',
    '显示所选时段已保存的能源与公用工程数据，并保留实际抄表时间。旧的纯电力记录没有公用工程数值。',
    'Energi dan utility tersimpan untuk periode terpilih. Waktu reading asli dipertahankan. Catatan lama yang hanya listrik tidak memiliki nilai utility.',
  ],
  draftFormatChanged: [
    'The reading format has changed. Reload before saving; your tab copy is retained.',
    '读数格式已更新。保存前请刷新页面；此标签页副本保留。',
    'Format reading diperbarui. Muat ulang sebelum menyimpan; salinan tab tetap tersedia.',
  ],
  nightMode: [
    'NIGHT SHIFT · evening to next morning',
    '夜班 · 晚间至次日早晨',
    'NIGHT SHIFT · sore ke pagi berikutnya',
  ],
  nightTitle: ['Night shift energy report', '夜班能源报表', 'Laporan energi Night shift'],
  nightNotice: [
    '{date} {start} to {endDate} {end} WIB. Night shift uses the starting date.',
    '{date} {start} 至 {endDate} {end} WIB。夜班报告使用开始日期。',
    '{date} {start} ke {endDate} {end} WIB. Night shift memakai tanggal awal.',
  ],
  nightStart: ['Evening reading time', '晚间抄表时间', 'Waktu reading sore'],
  nightEnd: ['Next morning reading time', '次日早晨抄表时间', 'Waktu reading pagi berikutnya'],
  nextMorningReading: ['Next morning reading', '次日早晨读数', 'Reading pagi berikutnya'],
  reportPeriods: ['Report contents', '报告内容', 'Isi laporan'],
  allReportPeriods: ['24 HOURS + both shifts', '24小时 + 两个班次', '24 HOURS + kedua shift'],
  reportOptionsHint: [
    'Raw readings can be copied independently. Save and Excel row use the edited period; gas and Water follow each selected period.',
    '原始读数可单独复制。保存和Excel行采用当前编辑时段；各所选时段均包含燃气和水。',
    'Data raw bisa disalin terpisah. Save dan baris Excel memakai periode yang diisi; gas dan Water mengikuti setiap periode pilihan.',
  ],
  selectionIncomplete: [
    'Complete the readings and dates for the selected report sections. Raw export needs only its selected column.',
    '请完成所选报告部分的读数及日期。原始导出仅需完成所选列。',
    'Lengkapi reading dan tanggal bagian laporan yang dipilih. Ekspor raw hanya perlu kolom pilihan.',
  ],
  selectionPeriod: [
    'Match the dates and shared reading times of the selected report sections. Bundled reports need one 24-hour period.',
    '请使所选报告部分的日期与共用读数时间一致。组合报告需为一个24小时时段。',
    'Samakan tanggal dan waktu reading bersama pada bagian laporan pilihan. Laporan gabungan ini memerlukan satu periode 24 jam.',
  ],
  selectionRefills: [
    'Refill records differ between 24 HOURS and the selected shifts. Review the refill list in each period.',
    '24小时与所选班次的补充记录不一致，请检查各时段补充列表。',
    'Catatan refill 24 HOURS dan shift terpilih berbeda. Periksa daftar refill tiap periode.',
  ],
  selectionReadings: [
    'Shared readings differ between the selected periods. Check the matching cells before copying this report.',
    '所选时段的共用读数不同。复制报告前请检查相应单元格。',
    'Reading bersama berbeda antarperiode pilihan. Periksa kolom yang waktunya sama sebelum menyalin laporan.',
  ],
  selectionBoth: [
    'Complete the selected report sections for both factories first.',
    '请先完成两厂所选报告部分。',
    'Lengkapi bagian laporan pilihan untuk kedua pabrik dahulu.',
  ],
  sharedReadingConflict: [
    '{count} shared readings differ between periods. Existing values are kept. Correct the intended reading to update its matching cells.',
    '有{count}个共用读数在各时段中不同。已保留现值。修正正确读数后会更新其相应单元格。',
    'Ada {count} reading bersama yang berbeda antarperiode. Nilai lama tetap disimpan. Koreksi reading yang benar untuk memperbarui kolom yang waktunya sama.',
  ],
};
