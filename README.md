<p align="center"><img src="asset/Midea.webp" alt="Midea" width="180" /></p>

# Midea Daily Energy Report

<p align="center">
  <a href="https://developer.mozilla.org/en-US/docs/Web/JavaScript"><img alt="JavaScript" src="https://img.shields.io/badge/JavaScript-no_browser_packages-f7df1e?logo=javascript&amp;logoColor=black" /></a>
  <a href="https://nodejs.org/"><img alt="Node.js 22" src="https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&amp;logoColor=white" /></a>
  <a href="https://vercel.com/docs"><img alt="Vercel" src="https://img.shields.io/badge/Vercel-static_%2B_API-111111?logo=vercel" /></a>
  <a href="https://neon.com/docs"><img alt="Neon PostgreSQL" src="https://img.shields.io/badge/Neon-PostgreSQL-4169e1?logo=neon&amp;logoColor=white" /></a>
</p>

[Open website](https://midea-jre.vercel.app/) · [English](#english) · [简体中文](#简体中文) · [Indonesia](#indonesia) · [Changelog](CHANGELOG.md)

## English

**v0.13.1-alpha** · JRE / UNILAND · made in <3 by gede

Use this alpha reporting tool to record cumulative readings, check consumption and copy the factory report. Ask your administrator for an account. Review the figures before sharing them.

![Read, check, save or share](docs/assets/reading-flow.svg)

### Record a period

1. Open **Daily report**. Select JRE or UNILAND and confirm the dates and times in WIB. Daily runs from 08:00 to the next 08:00. After Production and Night Shift use the actual recorded times. The report date is the start date.
2. Enter the numbers on the meter. Use a decimal comma or dot and omit thousands separators. Use `-` for an unavailable reading. Leave a reading blank if you still need to enter it. Enter cumulative Water and, for eligible JRE periods, Air Compressor flow. For tank gas, enter start/end stock and refills in order. [Periods](docs/working-hours.md) · [Meter rules](docs/meter-rules.md) · [Tank readings](docs/gas.md).
3. Use **Import readings** if you already have a raw copy. Review the destination before applying it. **Copy raw readings** can share one recorded column before the report is complete. [Meter rules](docs/meter-rules.md).
4. Review **Results & report**, choose which periods belong in the text report, then copy. Use **Excel row** for the active recording period. Paste at E for JRE or BE for UNILAND in the matching row of Daily Monitoring. [Excel mapping](docs/excel-export.md).
5. Open the sync pill for the browser copy, last account save, pending copies and backups. Use **Save** to verify the active report or draft. Use **Historian** for account-owned periods and previous checkpoints. [Save and recovery](docs/autosave.md).

### Review readings

Smart Meter Reading supports a single meter card across Wi-Fi and Adaptive-LoRa when the Gateway feature is enabled. Admins pair an existing card in the Gateway dashboard and can view the node's link state and fingerprint from the website. [Pair a Client](docs/iot.md#pair-a-client-through-a-gateway).

- **Smart Meter Reading** shows registered power and flow meters. Use **Gas readings** for live standard flow and hourly consumption. Uploaded readings stay separate from reports and graphs. [Meter monitoring](docs/iot.md).
- **Graphs** opens the working copy, checkpoint or monthly view. Use **Review periods** to see why points are missing or overlap. A combined period keeps one total unless compatible recorded daily readings cover it. [Graphs](docs/graphs.md).
- Use the language selector for English, 简体中文 or Indonesia. Copied reports retain the official headings. Open **Quick guide** to practice the workflow. [Quick guide](docs/guide.md).

### Maintain the application

```mermaid
flowchart LR
  B[Browser workspace] --> V[Vercel Node API]
  V --> P[(Neon PostgreSQL)]
  N[ESP32 node] --> I[HTTPS meter ingest]
  I --> P
  C[Clock display] --> T[NTP via time API]
```

Use Node.js 22, run `npm ci` and configure an isolated development database from `.env.example`. Start with `npm run dev`. Run `npm run verify`, `npm run security:audit`, `npm run test:integration` against a disposable PostgreSQL test database, and `npm run test:e2e` in both projects. Install Chromium with `npx playwright install chromium`.

The owner merges a passing PR and Vercel deploys `main`. Apply migrations explicitly with the correct maintenance connection. Code rollback leaves stored data in place. [Architecture](docs/architecture.md) · [Accounts](docs/accounts.md) · [Releases and rollback](docs/releases.md) · [Security](docs/security.md) · [Web Analytics](docs/analytics.md).

Original work is [rights reserved](LICENSE). Keep the [third-party notices](THIRD_PARTY_NOTICES.md) with redistributed assets.

## 简体中文

**v0.13.1-alpha** · JRE / UNILAND · made in <3 by gede

这是用于记录累计读数、核对用量和复制工厂报告的试用工具。请向管理员申请账号，分享前核对数据。

### 填写一个时段

1. 打开**每日报告**，选择工厂和记录模式。24 小时模式为 WIB 08:00 至次日 08:00，生产后和夜班使用实际抄表时间。报告日期取开始日期。
2. 填写仪表显示的累计读数。小数可用点或逗号，不加千位分隔符。无法取得的读数填 `-`，待录入的读数留空。水表和适用时段的 JRE 空压机填写累计流量。储罐填写起末库存及补充前后读数，补充按顺序记录。[时段](docs/working-hours.md) · [仪表规则](docs/meter-rules.md) · [储罐](docs/gas.md)。
3. 有原始抄表文本时可导入，应用前核对目标时段。未完成报告也可复制某一列原始读数。在**结果与报告**中选择报告时段并核对预览。Excel 使用当前录入时段，JRE 从 E 列粘贴，UNILAND 从 BE 列粘贴。[Excel 对照](docs/excel-export.md)。
4. 打开同步状态查看浏览器副本、账号保存时间、待处理副本和备份。用**保存**核验当前报告或草稿，用**历史报告**查看账号内的时段和旧版本。[保存与恢复](docs/autosave.md)。

### 查看读数和图表

**智能仪表读数**按电表和流量计显示已注册设备。打开气体流量读数可查看实时标况流量和每小时用量。设备上传数据与人工报告分开。**图表**提供工作副本、保存版本和月度视图，时段检查会列出缺失和重叠。切换语言不会改变复制的正式报告。[设备监视](docs/iot.md) · [图表](docs/graphs.md) · [快速指南](docs/guide.md)。

### 开发与发布

使用 Node.js 22，运行 `npm ci`，按 `.env.example` 配置独立开发数据库，再运行 `npm run dev`。发布前运行 `npm run verify`、`npm run security:audit`、独立 PostgreSQL 的 `npm run test:integration` 和桌面、移动端的 `npm run test:e2e`。检查通过后由所有者合并 PR，Vercel 部署 `main`。数据库迁移须单独确认和执行。[架构](docs/architecture.md) · [账号](docs/accounts.md) · [发布和回退](docs/releases.md) · [许可证声明](THIRD_PARTY_NOTICES.md)。

## Indonesia

**v0.13.1-alpha** · JRE / UNILAND · made in <3 by gede

Gunakan alat pelaporan alpha ini untuk mencatat pembacaan kumulatif, memeriksa konsumsi, dan menyalin laporan pabrik. Minta akun kepada admin. Periksa angka sebelum membagikan laporan.

### Catat satu periode

1. Buka **Laporan harian**. Pilih JRE atau UNILAND dan periksa tanggal serta waktu WIB. Mode 24 jam memakai 08.00 hingga 08.00 hari berikutnya. Setelah Produksi dan Shift Malam memakai waktu baca aktual. Tanggal laporan mengikuti tanggal awal.
2. Masukkan angka yang terlihat di meter. Pakai koma atau titik desimal tanpa pemisah ribuan. Isi `-` bila pembacaan tidak tersedia. Kosongkan jika masih perlu diisi. Untuk Air dan aliran Air Compressor JRE pada periode yang berlaku, masukkan pembacaan kumulatif. Untuk gas tangki, catat stok awal/akhir dan setiap isi ulang secara berurutan. [Periode](docs/working-hours.md) · [Aturan meter](docs/meter-rules.md) · [Tangki](docs/gas.md).
3. Untuk impor salinan mentah, periksa periode tujuan sebelum menerapkan. Satu kolom pembacaan mentah dapat disalin sebelum laporan selesai. Periksa hasil dan periode yang dipilih sebelum menyalin laporan. **Baris Excel** memakai periode aktif. Tempel mulai E untuk JRE atau BE untuk UNILAND. [Pemetaan Excel](docs/excel-export.md).
4. Buka status sinkronisasi untuk memeriksa salinan browser, waktu simpan ke akun, salinan yang tertunda, dan cadangan. Gunakan **Simpan** untuk memeriksa penyimpanan laporan atau draf aktif. **Historian** menampilkan periode serta versi yang tersimpan dalam akun. [Simpan dan pulihkan](docs/autosave.md).

### Pantau meter dan grafik

**Pembacaan Smart Meter** mengelompokkan meter listrik dan meter aliran. Buka pembacaan gas untuk melihat aliran standar langsung dan pemakaian per jam. Data perangkat terpisah dari laporan operator. **Grafik** menyediakan tampilan salinan kerja, versi tersimpan, dan tabel bulanan. Tinjau periode untuk memeriksa data yang hilang atau tumpang tindih. Mengganti bahasa tidak mengubah teks laporan resmi. [Pemantauan meter](docs/iot.md) · [Grafik](docs/graphs.md) · [Panduan singkat](docs/guide.md).

### Kembangkan dan rilis

Pakai Node.js 22 dan jalankan `npm ci`. Siapkan basis data pengembangan terpisah sesuai `.env.example`, lalu jalankan `npm run dev`. Sebelum rilis, jalankan `npm run verify`, `npm run security:audit`, `npm run test:integration` pada PostgreSQL terpisah dan `npm run test:e2e` pada desktop dan seluler. Pemilik menggabungkan PR setelah semua pemeriksaan lulus, lalu Vercel menayangkan `main`. Migrasi dijalankan secara terpisah setelah disetujui. [Arsitektur](docs/architecture.md) · [Akun](docs/accounts.md) · [Rilis dan rollback](docs/releases.md) · [Lisensi pihak ketiga](THIRD_PARTY_NOTICES.md).
