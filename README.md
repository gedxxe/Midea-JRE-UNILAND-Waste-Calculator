<p align="center"><img src="asset/Midea.webp" alt="Midea" width="180" /></p>

# Midea Daily Energy Report

[![JavaScript](https://img.shields.io/badge/JavaScript-no_browser_packages-f7df1e?logo=javascript&logoColor=black)](https://developer.mozilla.org/en-US/docs/Web/JavaScript) [![Node.js 22](https://img.shields.io/badge/Node.js-22-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/) [![PostgreSQL](https://img.shields.io/badge/PostgreSQL-database-4169e1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)

[English](#english) · [简体中文](#简体中文) · [Indonesia](#indonesia) · [Changelog](CHANGELOG.md) · [Example deployment](https://midea-jre.vercel.app/)

![Browser, API, database, meter nodes and Gateway](docs/figures/architecture.svg)

![A reading from entry to report, autosave, graphs and Excel](docs/figures/reading-flow.svg)

## English

**v0.13.10-alpha** · JRE / UNILAND · made in <3 by gede

An alpha reporting tool for two factories. Operators enter cumulative meter readings, check the consumption and copy the factory report. It does not control equipment. Review the figures before you share them. Ask your administrator for an account.

### Use it

1. Open **Daily report**. Select JRE or UNILAND, the reading mode and the dates in WIB. 24 HOURS runs from 08:00 to the next 08:00. AFTER PRODUCTION and NIGHT SHIFT use the actual reading times. The report date is the start date.
2. Enter the numbers shown on the meters. Use a decimal comma or dot and no thousands separator. Enter `-` for a reading that is not available and leave a reading blank until you have it. Add Water, JRE Air Compressor flow, tank gas and refills in order. [Calculation rules](docs/calculation.md).
3. **Import readings** takes a raw copy. Check the destination period before you apply it. **Export Raw Table Data** copies one column of readings, also before the report is complete.
4. Check the results, choose the periods for the text report, then copy. **Copy Excel row** uses the active period: paste it at column E for JRE or BE for UNILAND.
5. Readings save by themselves, also when they are incomplete. The status pill shows pending copies, the last account save and backups. **Save** verifies the account copy. **Historian** shows saved periods. [Saving and recovery](docs/data.md).
6. **Smart Meter Reading** shows the registered power and gas meters. Their data stays separate from the reports. **Graphs** shows charts and the monthly table. **Quick guide** highlights each step on the page. [Interface](docs/interface.md) · [Meters](docs/iot.md).

The language selector changes the interface. Copied reports keep their official wording.

### Run and check it

Use Node.js 22 and a separate development database configured from [.env.example](.env.example).

```sh
npm ci
npm run dev                 # http://127.0.0.1:3000
npm run verify              # secret, source and format checks, unit tests, build
npm run security:audit
npm run test:integration    # needs TEST_DATABASE_URL to a disposable database
npx playwright install chromium
npm run test:e2e            # desktop and mobile
```

To host it, run `npm run build` and `npm start` behind an HTTPS proxy, or use a serverless platform. [Deployment](docs/deployment.md).

### Documents

[AGENTS](AGENTS.md) rules for every change · [Architecture](docs/architecture.md) · [Meter configuration](docs/meter-configuration.md) · [Decisions](docs/decisions.md) · [Security](SECURITY.md) · [Team manual](agentic/README.md)

Original work is [rights reserved](LICENSE); public visibility is not an open-source license. Keep the [third-party notices](THIRD_PARTY_NOTICES.md) with redistributed assets.

## 简体中文

**v0.13.10-alpha** · JRE / UNILAND · made in <3 by gede

供两个工厂使用的试用版报告工具。操作员填写仪表累计读数，核对用量，然后复制工厂报告。本工具不控制设备。分享前请核对数据。账号请向管理员申请。

### 使用

1. 打开**每日报告**，选择 JRE 或 UNILAND、记录模式和日期（WIB）。24 HOURS 为 08:00 至次日 08:00。AFTER PRODUCTION 和 NIGHT SHIFT 使用实际抄表时间。报告日期取开始日期。
2. 填写仪表显示的数字。小数可用逗号或点，不加千位分隔符。无法取得的读数填 `-`，待录入的读数留空。依次填写水表、JRE 空压机流量、储罐气体和补充记录。[计算规则](docs/calculation.md)。
3. **导入读数**可使用原始抄表文本，应用前请核对目标时段。**导出原始表格数据**可复制一列读数，报告未完成时也可使用。
4. 核对结果，选择文本报告包含的时段，然后复制。**复制 Excel 行**使用当前时段：JRE 从 E 列粘贴，UNILAND 从 BE 列粘贴。
5. 读数会自动保存，未填完也会保存。状态按钮显示待处理副本、账号最近保存时间和备份。**保存**用于核验账号副本。**历史报告**显示已保存的时段。[保存与恢复](docs/data.md)。
6. **智能仪表读数**显示已注册的电表和气体流量计，其数据与报告分开。**图表**提供图形和月度表。**快速指南**在页面上逐步标出操作。[界面](docs/interface.md) · [仪表](docs/iot.md)。

语言选择只改变界面。复制的报告保留正式用语。

### 运行与检查

使用 Node.js 22，并按 [.env.example](.env.example) 配置独立的开发数据库。

```sh
npm ci
npm run dev                 # http://127.0.0.1:3000
npm run verify              # 密钥、源码和格式检查，单元测试，构建
npm run security:audit
npm run test:integration    # 需要 TEST_DATABASE_URL 指向一次性数据库
npx playwright install chromium
npm run test:e2e            # 桌面端和移动端
```

自行托管时，运行 `npm run build` 和 `npm start`，并在前面配置 HTTPS 代理；也可使用无服务器平台。[部署](docs/deployment.md)。

### 文档

[AGENTS](AGENTS.md) 修改规则 · [架构](docs/architecture.md) · [仪表配置](docs/meter-configuration.md) · [决定记录](docs/decisions.md) · [安全](SECURITY.md) · [团队手册](agentic/README.md)

原创内容[保留权利](LICENSE)，公开可见不等于开源许可。再分发资源时请保留[第三方声明](THIRD_PARTY_NOTICES.md)。

## Indonesia

**v0.13.10-alpha** · JRE / UNILAND · made in <3 by gede

Alat pelaporan alpha untuk dua pabrik. Operator memasukkan pembacaan meter kumulatif, memeriksa konsumsi, lalu menyalin laporan pabrik. Alat ini tidak mengendalikan peralatan. Periksa angka sebelum membagikannya. Minta akun kepada admin.

### Cara memakai

1. Buka **Laporan harian**. Pilih JRE atau UNILAND, mode pembacaan, dan tanggal dalam WIB. 24 HOURS berlangsung dari 08.00 hingga 08.00 hari berikutnya. AFTER PRODUCTION dan NIGHT SHIFT memakai waktu baca aktual. Tanggal laporan mengikuti tanggal awal.
2. Masukkan angka yang terlihat di meter. Pakai koma atau titik desimal tanpa pemisah ribuan. Isi `-` bila pembacaan tidak tersedia dan kosongkan bila belum ada. Tambahkan Water, aliran Air Compressor JRE, gas tangki, dan isi ulang secara berurutan. [Aturan perhitungan](docs/calculation.md).
3. **Impor reading** menerima salinan mentah. Periksa periode tujuan sebelum menerapkannya. **Ekspor Data Mentah Tabel** menyalin satu kolom pembacaan, juga sebelum laporan lengkap.
4. Periksa hasil, pilih periode untuk laporan teks, lalu salin. **Salin baris Excel** mengikuti periode aktif: tempel di kolom E untuk JRE atau BE untuk UNILAND.
5. Pembacaan tersimpan otomatis, juga bila belum lengkap. Tombol status menampilkan salinan tertunda, waktu simpan akun terakhir, dan cadangan. **Simpan** memeriksa salinan akun. **Historian** menampilkan periode tersimpan. [Simpan dan pulihkan](docs/data.md).
6. **Pembacaan Smart Meter** menampilkan meter listrik dan gas yang terdaftar. Datanya terpisah dari laporan. **Grafik** menampilkan grafik dan tabel bulanan. **Panduan singkat** menandai setiap langkah di halaman. [Antarmuka](docs/interface.md) · [Meter](docs/iot.md).

Pilihan bahasa hanya mengubah antarmuka. Laporan yang disalin tetap memakai istilah resmi.

### Menjalankan dan memeriksa

Pakai Node.js 22 dan basis data pengembangan terpisah sesuai [.env.example](.env.example).

```sh
npm ci
npm run dev                 # http://127.0.0.1:3000
npm run verify              # cek rahasia, sumber dan format, uji unit, build
npm run security:audit
npm run test:integration    # perlu TEST_DATABASE_URL ke basis data sekali pakai
npx playwright install chromium
npm run test:e2e            # desktop dan seluler
```

Untuk hosting sendiri, jalankan `npm run build` dan `npm start` di belakang proxy HTTPS, atau pakai platform serverless. [Deployment](docs/deployment.md).

### Dokumen

[AGENTS](AGENTS.md) aturan perubahan · [Arsitektur](docs/architecture.md) · [Konfigurasi meter](docs/meter-configuration.md) · [Keputusan](docs/decisions.md) · [Keamanan](SECURITY.md) · [Panduan tim](agentic/README.md)

Karya asli [dilindungi hak](LICENSE); tampil publik bukan berarti lisensi sumber terbuka. Sertakan [pemberitahuan pihak ketiga](THIRD_PARTY_NOTICES.md) saat membagikan ulang aset.
