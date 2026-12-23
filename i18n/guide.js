// Loaded with the optional guide, not with the reporting workspace.
// English, Simplified Chinese, Indonesian. Control names match the labels shown in each
// language. Each Points entry is one line per bullet ('\n' separated).
export const guideMessages = {
  guideLabel: ['Quick guide', '快速指南', 'Panduan singkat'],
  guideStep: ['{step} of {total}', '第 {step} 步，共 {total} 步', '{step} dari {total}'],
  guideBack: ['Back', '上一步', 'Kembali'],
  guideNext: ['Next', '下一步', 'Lanjut'],
  guideFinish: ['Done', '完成', 'Selesai'],
  guideMissing: [
    'This part is not shown right now. It appears with the matching factory or reading mode.',
    '此部分当前未显示，切换到对应的工厂或记录模式后会出现。',
    'Bagian ini sedang tidak tampil. Bagian ini muncul pada pabrik atau mode reading yang sesuai.',
  ],

  guidePlantTitle: [
    'Choose the factory and reading mode',
    '选择工厂和记录模式',
    'Pilih pabrik dan mode reading',
  ],
  guidePlantPoints: [
    'Pick JRE or UNILAND. The number shows complete rows out of all rows.\n24 HOURS: 08:00 to next 08:00. AFTER PRODUCTION: 08:00 to 17:00. NIGHT SHIFT: 17:00 to next 08:00.\nA reading with the same date and time is shared between modes, so you enter it once.',
    '选择 JRE 或 UNILAND，数字表示已完成的行数/总行数。\n24 HOURS：08:00 至次日 08:00。AFTER PRODUCTION：08:00 至 17:00。NIGHT SHIFT：17:00 至次日 08:00。\n日期和时间相同的读数在各模式间共用，只需填写一次。',
    'Pilih JRE atau UNILAND. Angkanya menunjukkan baris lengkap dari total baris.\n24 HOURS: 08:00 sampai 08:00 besok. AFTER PRODUCTION: 08:00 sampai 17:00. NIGHT SHIFT: 17:00 sampai 08:00 besok.\nReading dengan tanggal dan jam yang sama dipakai bersama antar mode, jadi cukup diisi sekali.',
  ],

  guideDatesTitle: ['Set the dates', '设置日期', 'Atur tanggal'],
  guideDatesPoints: [
    '24 HOURS uses a Start and End date. AFTER PRODUCTION and NIGHT SHIFT use one Shift date with reading times. The report uses the start date.\nUse latest period sets yesterday to today from the network clock. For a weekend, open Weekend / combined period.\nIn 24 HOURS, moving both dates forward one day turns the old End readings into the new Start.',
    '24 HOURS 使用开始日期和结束日期。AFTER PRODUCTION 和 NIGHT SHIFT 使用一个班次日期和抄表时间。报告使用开始日期。\n使用最近周期 会按网络时间设为昨天至今天。周末请打开 周末 / 合并时段。\n在 24 HOURS 中，两个日期同时向后移一天时，原结束读数会成为新的开始读数。',
    '24 HOURS memakai Tanggal awal dan Tanggal akhir. AFTER PRODUCTION dan NIGHT SHIFT memakai satu Tanggal shift dengan jam reading. Laporan memakai tanggal awal.\nGunakan periode terakhir mengisi kemarin sampai hari ini dari jam jaringan. Untuk weekend, buka Weekend / periode gabungan.\nDi 24 HOURS, jika kedua tanggal maju satu hari, reading Akhir yang lama menjadi Awal yang baru.',
  ],

  guideTableTitle: [
    'Type what each meter shows',
    '填写电表显示的数字',
    'Ketik angka yang tampil di meter',
  ],
  guideTablePoints: [
    'Enter the cumulative number from the meter in Start and End. Ratios are applied for you and the usage appears under End.\nLeave a cell blank if it is not read yet. Type - only when a meter cannot be read.\nTab goes to the next column, Enter to the next row. Find equipment and Incomplete / check help you find gaps.',
    '在开始和结束中填写电表累计读数。倍率自动计算，用量显示在结束读数下方。\n尚未抄表的格子留空。只有无法读取时才填 -。\nTab 跳到下一列，Enter 跳到下一行。搜索设备 和 未完成 / 待检查 可帮助找到缺漏。',
    'Isi angka kumulatif meter di Awal dan Akhir. Ratio dihitung otomatis dan pemakaian tampil di bawah Akhir.\nBiarkan kosong jika belum dibaca. Ketik - hanya jika meter tidak bisa dibaca.\nTab pindah ke kolom berikutnya, Enter ke baris berikutnya. Cari equipment dan Belum lengkap / periksa membantu mencari yang kurang.',
  ],

  guideImportTitle: ['Paste a reading list', '粘贴读数清单', 'Tempel daftar reading'],
  guideImportPoints: [
    'Import readings fills Start or End from a dated list, for example from chat or the blank template.\nNothing changes until the whole text is valid.\nFields left as ____ are skipped, so they are not filled from the text.',
    '导入读数 可用带日期的清单（例如聊天记录或空白模板）填写开始或结束列。\n整段文字验证通过前，表格不会改变。\n保留 ____ 的项目会被跳过，不会从文字中填写。',
    'Impor reading mengisi Awal atau Akhir dari daftar bertanggal, misalnya dari chat atau template kosong.\nTabel tidak berubah sampai seluruh teks valid.\nIsian yang dibiarkan ____ dilewati, jadi tidak diisi dari teks.',
  ],

  guideRawTitle: ['Share raw readings', '分享原始读数', 'Bagikan reading mentah'],
  guideRawPoints: [
    'Export Raw Table Data copies the Start or End column as text: electricity, gas, Water and refills, without any calculation.\nBlank reading template gives an empty list to fill on paper or in chat. Paste it back with Import readings.',
    '导出原始表格数据 会把开始或结束列复制为文字：电、气体、水和补充记录，不做任何计算。\n空白读数模板 提供空白清单，可在纸上或聊天中填写，再用 导入读数 粘贴回来。',
    'Ekspor Data Mentah Tabel menyalin kolom Awal atau Akhir sebagai teks: listrik, gas, Water dan refill, tanpa perhitungan.\nTemplate reading kosong berisi daftar kosong untuk diisi di kertas atau chat. Tempel kembali dengan Impor reading.',
  ],

  guideUtilitiesTitle: [
    'Record gas, Water and compressed air',
    '记录气体、水和压缩空气',
    'Catat gas, Water dan udara tekan',
  ],
  guideUtilitiesPoints: [
    'Tick Calculate from tank readings, then enter each tank level at the start and end of the period and before and after every refill. The website converts them to kg. Without the tick, type the consumption directly.\nWater and Air Compressor (JRE) use the cumulative meter: End minus Start.\nA stock increase without a refill shows +kg in amber. Check the reading and any missing refill.',
    '勾选 根据储罐读数计算，再填写时段开始和结束时的储罐读数，以及每次补充前后的读数，网站会换算为 kg。不勾选时直接填写用量。\n水和空压机（JRE）使用累计表：结束减开始。\n没有补充但库存增加时会以琥珀色显示 +kg，请检查读数和是否漏记补充。',
    'Centang Hitung dari reading tangki, lalu isi level tiap tangki di awal dan akhir periode serta sebelum dan sesudah tiap refill. Website mengubahnya ke kg. Tanpa centang, ketik konsumsinya langsung.\nWater dan Air Compressor (JRE) memakai meter kumulatif: Akhir dikurangi Awal.\nStok yang naik tanpa refill tampil +kg berwarna kuning. Periksa reading dan refill yang terlewat.',
  ],

  guideNextDayTitle: ['Move to the next period', '进入下一时段', 'Pindah ke periode berikutnya'],
  guideNextDayPoints: [
    'Next day → opens the next period. In 24 HOURS the End readings become the new Start. In AFTER PRODUCTION and NIGHT SHIFT it opens the next shift date.\nClear empties this page. Readings shared with other modes at the same date and time are cleared too.\nUndo change appears after a change and brings the previous page back.',
    '下一天 → 打开下一时段。24 HOURS 中，结束读数成为新的开始读数；AFTER PRODUCTION 和 NIGHT SHIFT 中则打开下一个班次日期。\n清空 会清空本页。与其他模式共用的相同日期和时间读数也会被清空。\n更改后会出现 撤销更改，可恢复之前的页面。',
    'Lanjut hari berikutnya → membuka periode berikutnya. Di 24 HOURS, reading Akhir menjadi Awal yang baru. Di AFTER PRODUCTION dan NIGHT SHIFT, tombol ini membuka tanggal shift berikutnya.\nKosongkan mengosongkan halaman ini. Reading yang dipakai bersama mode lain pada tanggal dan jam yang sama ikut kosong.\nBatalkan perubahan muncul setelah ada perubahan dan mengembalikan halaman sebelumnya.',
  ],

  guideCheckTitle: ['Check the result', '检查结果', 'Periksa hasil'],
  guideCheckPoints: [
    'Check data lists missing or unusual readings. Look at it before copying.\nReport contents chooses 24 HOURS, AFTER PRODUCTION, NIGHT SHIFT or a combination.',
    '检查数据 会列出缺失或异常的读数，复制前请先查看。\n报告内容 可选择 24 HOURS、AFTER PRODUCTION、NIGHT SHIFT 或组合。',
    'Periksa data menampilkan reading yang kurang atau tidak wajar. Lihat dulu sebelum menyalin.\nIsi laporan memilih 24 HOURS, AFTER PRODUCTION, NIGHT SHIFT atau gabungannya.',
  ],

  guideReportTitle: ['Copy the report', '复制报告', 'Salin laporan'],
  guideReportPoints: [
    'Copy report copies the factory report text.\nCopy combined copies JRE and UNILAND together.\nCopy Excel row copies the values for the Daily Monitoring sheet; paste them into the row with the right date.',
    '复制报告 复制工厂报告文字。\n复制合并报告 同时复制 JRE 和 UNILAND。\n复制 Excel 行 复制 Daily Monitoring 表格的数值，请粘贴到对应日期的行。',
    'Salin laporan menyalin teks laporan pabrik.\nSalin gabungan menyalin JRE dan UNILAND sekaligus.\nSalin baris Excel menyalin nilai untuk sheet Daily Monitoring; tempel di baris dengan tanggal yang benar.',
  ],

  guideSaveTitle: ['Saving is automatic', '自动保存', 'Penyimpanan otomatis'],
  guideSavePoints: [
    'Every change is saved to your account, even when readings are incomplete. The status shows Saving…, Saved, Sync pending or Offline.\nSave (Ctrl+S) checks that your account copy is up to date. It does not create another copy.\nReview sync means another device changed the same field. Open the status and choose Load saved draft or Keep this draft.',
    '每次更改都会保存到您的账户，读数不完整也会保存。状态显示 正在保存…、已保存、等待同步 或 离线。\n保存（Ctrl+S）会确认账户中的副本是最新的，不会另外创建副本。\n检查同步 表示另一台设备更改了同一字段。打开状态菜单，选择 载入已保存草稿 或 保留此草稿。',
    'Setiap perubahan tersimpan ke akun, walaupun reading belum lengkap. Statusnya Menyimpan…, Tersimpan, Menunggu sinkronisasi atau Offline.\nSimpan (Ctrl+S) memastikan salinan di akun sudah terbaru. Tidak membuat salinan baru.\nPeriksa sinkronisasi berarti perangkat lain mengubah isian yang sama. Buka status lalu pilih Muat draft tersimpan atau Gunakan draft ini.',
  ],

  guidePagesTitle: ['Other pages', '其他页面', 'Halaman lain'],
  guidePagesPoints: [
    'Smart Meter Reading shows live power and gas flow meters. It does not fill this table.\nGraphs show consumption by date from your saved readings. Historian lists saved reports.\nOpen this guide again any time with Quick guide.',
    '智能仪表读数 显示实时电表和气体流量表，不会填写此表格。\n图表 按日期显示已保存读数的用量。历史报告 列出已保存的报告。\n随时可通过 快速指南 再次打开本指南。',
    'Pembacaan Smart Meter menampilkan meter listrik dan aliran gas secara langsung. Halaman itu tidak mengisi tabel ini.\nGrafik menampilkan pemakaian per tanggal dari reading tersimpan. Historian berisi laporan tersimpan.\nBuka panduan ini lagi kapan saja lewat Panduan singkat.',
  ],
};
