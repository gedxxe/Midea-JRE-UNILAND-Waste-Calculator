"""Draw every figure of the documents and set the figure numbers.

python docs/figures/generate.py            write docs/figures/*.svg and the numbers in the documents
python docs/figures/generate.py --check    stop when one of these files is out of date

figures.py is the drawing library, with the same bytes in the Client and the Gateway repository.
Everything that belongs to this website is here. Values come from the code: facts.mjs prints
them, source() reads single numbers and tables() stops when a named table is gone.
"""
import json, os, re, subprocess, sys
from datetime import datetime
from pathlib import Path

sys.dont_write_bytecode = True
import figures
from figures import INK, PAPER, RULE, SOFT, width

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
figures.ROOT, figures.OUT = ROOT, HERE
figures.READING_ORDER = ("README.md", "docs/architecture.md", "docs/calculation.md", "docs/data.md", "docs/interface.md",
                         "docs/meter-configuration.md", "docs/iot.md", "docs/deployment.md")
figures.PICTURE = r"\]\((?:docs/)?figures/([\w-]+)\.svg\)"
# One meaning for each colour in all figures: fill, line, name in the legend.
figures.GROUPS = {
    "browser": ("#d6e6fa", "#1f64b5", "Browser"),
    "server": ("#fcdfd0", "#b9501c", "Server"),
    "database": ("#cdeedd", "#12784f", "Database"),
    "device": ("#f5f0df", "#7a6a2f", "Meter or device"),
    "other": ("#e9e9ec", "#5b5b66", "Other program"),
}
# Hatches for a print without colours: angle of the lines. Grey needs none.
ANGLES = {"browser": 45, "server": 135, "database": 0, "device": 90}
DASH = "7 4"
FACTS = json.loads(subprocess.run([os.environ.get("npm_node_execpath", "node"), str(HERE / "facts.mjs")], cwd=ROOT, check=True,
                                  stdout=subprocess.PIPE, encoding="utf-8").stdout)


def write(path, content):
    """Save a generated file. With --check: stop when it would change."""
    if path.exists() and path.read_text(encoding="utf-8") == content:
        return
    if "--check" in sys.argv:
        sys.exit(f"{path.relative_to(ROOT).as_posix()} is out of date: run python docs/figures/generate.py")
    path.write_text(content, encoding="utf-8", newline="\n")


figures.write = write


def source(path, pattern):
    """The text that the pattern finds in a source file. Stops when the source has changed."""
    found = re.search(pattern, (ROOT / path).read_text(encoding="utf-8"))
    if not found:
        sys.exit(f"{path}: '{pattern}' not found, docs/figures/generate.py needs an update")
    return found[1]


SQL = "".join(file.read_text(encoding="utf-8") for file in sorted((ROOT / "migrations").glob("*.sql")))


def tables(*names):
    """Names of tables, checked against the migrations."""
    for name in names:
        if f"CREATE TABLE meter_app.{name} (" not in SQL:
            sys.exit(f"No migration creates {name}, docs/figures/generate.py needs an update")
    return list(names)


def day(text):
    """2026-11-06T17:00 -> 6 Nov 2026, 17:00"""
    at = datetime.fromisoformat(text[:16])
    return f"{at.day}\u00a0{at:%b}\u00a0{at.year}" + (f", {at:%H:%M}" if "T" in text else "")


class Figure(figures.Figure):
    def __init__(self, name, w, h, title, caption):
        super().__init__(name, w, h, title, caption)
        for group, angle in ANGLES.items():
            self.parts.append(f'<pattern id="{group}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate({angle})">'
                              f'<path d="M4 0V8" stroke="{figures.GROUPS[group][1]}" stroke-width="0.8" stroke-opacity="0.35"/></pattern>')

    def fill(self, x, y, w, h, group):
        """Rectangle of a group with its hatch, without text."""
        self.rect(x, y, w, h, *figures.GROUPS[group][:2], 1.1, hatch=group if group in ANGLES else None)

    def clear(self, x, y, w, h, group):
        """Place without a hatch for a text."""
        self.rect(x, y, w, h, figures.GROUPS[group][0], "none")

    def box(self, x, y, w, h, lines, group=None, size=17, bold=False, dash="", hatch=None, anchor="middle"):
        """Box of the library with the hatch of its group, which stops around the text."""
        first = len(self.parts)
        super().box(x, y, w, h, lines, group, size, bold, dash, hatch, anchor)
        if group not in ANGLES:
            return
        texts, self.parts[first:] = self.parts[first + 1:], []
        self.fill(x, y, w, h, group)
        lines = [lines] if isinstance(lines, str) else lines
        wide = min(w - 4, max(width(line, size - 2 * (bold and n > 0), bold and n == 0) for n, line in enumerate(lines)) + 12)
        high = min(h - 4, len(lines) * (size + 3) + 4)
        self.clear(x + (w - wide) / 2 if anchor == "middle" else x + 3, y + (h - high) / 2, wide, high, group)
        self.parts += texts

    def arrow(self, points, label="", at=None, color=INK, dash="", both=False, **more):
        """Arrow of the library. One with two heads grows from its middle, so its dashes stay even."""
        if not both:
            return super().arrow(points, label, at, color, dash, **more)
        (x0, y0), (x1, y1) = points
        middle = ((x0 + x1) / 2, (y0 + y1) / 2)
        super().arrow([middle, points[0]], "", None, color, dash)
        super().arrow([middle, points[1]], label, at or (middle[0], middle[1] - 7), color, dash, **more)

    def note(self, x, y, lines, size=15, color=SOFT, anchor="start"):
        for n, line in enumerate([lines] if isinstance(lines, str) else lines):
            self.text(x, y + n * (size + 4), line, size, color, anchor=anchor)

    def legend(self, x, y, *items):
        """Names of groups, or (dash, text) for a kind of line."""
        for item in items:
            if isinstance(item, tuple):
                self.line([(x, y - 5), (x + 34, y - 5)], lw=1.2, dash=item[0])
                x, name = x + 12, item[1]
            else:
                self.fill(x, y - 12, 22, 14, item)
                name = figures.GROUPS[item][2]
            self.text(x + 30, y, name, 15)
            x += 30 + width(name, 15) + 30

    def dot(self, x, y, r=3.5, fill=INK):
        self.parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r}" fill="{fill}" stroke="{INK}" stroke-width="0.8"/>')

    def triangle(self, x, y):
        self.parts.append(f'<path d="M{x - 6:.1f} {y + 5:.1f}h12l-6 -11z" fill="{INK}"/>')


def architecture():
    routes = ("time", "auth", "users", "drafts", "reports", "graphs", "iot-readings", "iot-watch", "iot-devices", "iot-refresh", "iot-ingest", "iot-gateway")
    if set(routes) != {file.stem for file in (ROOT / "api").glob("*.js")}:
        sys.exit("The files in api/ have changed, the figure architecture needs an update")
    f = Figure("architecture", 1200, 690, "System architecture",
               "Parts of the website. The page files and the functions in api/ share one HTTPS origin. Account data needs a session cookie, a device needs the key of its card or Gateway. "
               "Browser and server use the same calculation modules, so the server calculates the results that it stores. Device tables are separate from readings and reports.")
    f.zone(40, 16, 300, 440, "Browser")
    f.zone(40, 474, 300, 164, "Factory")
    f.zone(480, 16, 280, 622, "Vercel or Node.js server")
    f.zone(900, 112, 260, 526, "PostgreSQL")
    rows = ((52, ["Page files, clock", "app.js, ui, i18n"], ["Static files, time", "asks NTP for the time"], "files, time", False),
            (132, ["Sign-in, accounts", "meter configuration"], ["auth, users", "session, roles, versions"], "login, settings", True),
            (212, ["Daily report, Historian", "entry, calculation, autosave"], ["drafts, reports", "check, calculate again"], "readings", True),
            (292, ["Graphs", "charts, monthly table"], ["graphs", "read only"], "stored results", False),
            (372, ["Smart Meter Reading", "cards, history, live gas"], ["iot-readings, iot-watch", "iot-devices, iot-refresh"], "values, requests", True))
    for y, page, api, label, both in rows:
        f.box(60, y, 260, 64, page, "browser", bold=True)
        f.box(500, y, 240, 64, api, "server", bold=True)
        f.arrow([(500, y + 32), (320, y + 32)], label, at=(410, y + 25), both=both)
    for y, name, use, api, label in ((508, "Client on Wi-Fi", "reads one meter", "iot-ingest", "events, answers"),
                                     (572, "Gateway", "serves Clients on LoRa", "iot-gateway", "events, Client list")):
        f.box(60, y, 260, 52, [name, use], "device", bold=True)
        f.box(500, y, 240, 52, [api, "check, store once"], "server", bold=True)
        f.arrow([(320, y + 26), (500, y + 26)], label, at=(410, y + 19), dash=DASH, both=True)
    f.box(920, 62, 220, 44, "NTP servers", "other")
    f.arrow([(920, 84), (740, 84)], "NTP", at=(830, 77))
    f.box(920, 146, 220, 72, ["Accounts"] + [", ".join(tables("users", "sessions")), *tables("meter_config_versions")], "database", bold=True)
    f.box(920, 236, 220, 112, ["Readings and results"] + tables("working_drafts", "period_autosaves", "report_revisions", "consumption_history"), "database", bold=True)
    f.box(920, 366, 220, 256, ["Devices"] + tables("iot_devices", "iot_readings", "iot_refresh_requests", "iot_gas_watch", "iot_gas_live", "iot_gas_trend", "iot_gateways", "iot_gateway_bindings"),
          "database", bold=True)
    for y, both in ((164, True), (244, True), (324, False), (404, True), (534, True), (598, True)):
        f.arrow([(920, y), (740, y)], "SQL", at=(830, y - 7), both=both)
    f.legend(40, 672, "browser", "server", "database", "device", "other", ("", "HTTPS, SQL, NTP"), (DASH, "HTTPS with a device key"))
    f.save()


def reading_flow():
    f = Figure("reading-flow", 1200, 348, "Path of a reading",
               "Path of a cumulative reading *R* with the factor *k* of its meter. Incomplete readings are saved too, but a report or Excel row can be copied only when the period is valid. "
               "The server never takes a result from the browser. Historian also shows older checkpoints, which never change.")
    f.box(40, 116, 180, 84, ["Entry table", "cumulative reading *R*", "of each meter"], "browser", bold=True)
    f.box(300, 24, 330, 84, ["Check and calculate", "*E* = Σ *k*_{i} (*R*_{i,end} − *R*_{i,start})", "engine.js, gas.js, utilities.js"], "browser", bold=True)
    f.box(960, 20, 200, 38, "Factory report, text")
    f.box(960, 74, 200, 38, "Excel row, values")
    f.arrow([(130, 116), (130, 66), (300, 66)])
    f.line([(630, 66), (880, 66)], lw=1.2, dash=DASH)
    f.text(755, 59, "only when valid", 15, anchor="middle")
    f.arrow([(880, 66), (880, 39), (960, 39)], dash=DASH)
    f.arrow([(880, 66), (880, 93), (960, 93)], dash=DASH)
    f.box(300, 208, 210, 64, ["Recovery copy", "in the browser storage"], "browser", bold=True)
    f.box(630, 208, 210, 64, ["/api/drafts", "check version, calculate"], "server", bold=True)
    f.box(960, 208, 200, 64, ["Stored period", *tables("period_autosaves")], "database", bold=True)
    f.box(960, 134, 200, 38, "Graphs, Historian", "browser")
    f.arrow([(130, 200), (130, 240), (300, 240)])
    f.arrow([(510, 240), (630, 240)], "autosave")
    f.arrow([(840, 240), (960, 240)], "SQL")
    f.arrow([(1060, 208), (1060, 172)])
    f.legend(40, 330, "browser", "server", "database", ("", "automatic"), (DASH, "copied by the operator"))
    f.save()


def net_consumption():
    rows = {row["name"]: row for row in FACTS["rows"]}
    net = [row for row in FACTS["rows"] if "deductMeters" in row]
    first = max(net, key=lambda row: len(row["deductMeters"]))
    dates = {}
    f = Figure("net-consumption", 1200, 506, "Net consumption of JRE equipment",
               "Deductions of the built-in JRE configuration, version 0. An arrow means: is deducted from. Every meter counts with its factor, and a deducted meter also stays in its own row. "
               "A net result below zero is unavailable. Only the Structural Laboratory then counts as 0.")

    def factor(row, meter):
        return f"× {row['factors'][meter]:g}"

    def deducted(x, y, w, part):
        """One deducted meter with its factor, and a mark when a date limits it."""
        row, n = rows[part["name"]], part["meter"]
        name = part["name"] + (f", meter {n + 1}" if len(row["factors"]) > 1 else "")
        since = row.get("meterReportFrom", {}).get(str(n)) or row.get("reportFrom")
        if since:
            dates[row["name"]] = since
            name += f" ^{{{'ab'[len(dates) - 1]}}}"
        label = row.get("meterNames", [""] * (n + 1))[n]
        if label and not label.startswith("Meter "):
            name += f" ({label})"
        f.box(x, y, w, 28, name, "device", size=16, anchor="start")
        f.text(x + w + 8, y + 19, factor(row, n), 16)

    f.text(40, 36, "*E*_{net} = Σ_{own} *k* (*R*_{end} − *R*_{start}) − Σ_{deducted} *k* (*R*_{end} − *R*_{start})", 19)
    f.legend(1028, 36, "device")
    top, pitch = 66, 35
    parts = first["deductMeters"]
    for n, part in enumerate(parts):
        y = top + pitch * n
        deducted(40, y, 250, part)
        f.line([(338, y + 14), (362, y + 14)], lw=1.2)
    last = top + pitch * (len(parts) - 1) + 14
    f.line([(362, top + 14), (362, last)], lw=1.2)
    middle = (top + 14 + last) / 2
    f.box(390, middle - 34, 180, 68, [first["name"], factor(first, 0)], bold=True)
    f.arrow([(362, middle), (390, middle)])
    others = [row for row in net if row is not first]
    bottom = last + 14
    heights = [max(52, pitch * len(row["deductMeters"]) - 7) for row in others]
    gap = (bottom - top - sum(heights)) / (len(others) - 1)
    y = top
    for row, h in zip(others, heights):
        own = row["factors"]
        use = f"meter {row['netMeter'] + 1}, {factor(row, row['netMeter'])}" if "netMeter" in row else "× " + ", ".join(f"{k:g}" for k in own)
        f.box(950, y, 210, h, [row["name"] + (" ^{c}" if row.get("floorNetAtZero") else ""), use], bold=True)
        parts = row["deductMeters"]
        for n, part in enumerate(parts):
            at = y + h / 2 + (n - (len(parts) - 1) / 2) * pitch
            deducted(612, at - 14, 262, part)
            f.arrow([(918, at), (950, at)])
        y += h + gap
    if list(dates) != ["Outdoor", "Warehouse Lighting"]:
        sys.exit("The dates of the deductions in schema.js have changed, the figure net-consumption needs an update")
    f.note(40, bottom + 34, [f"^{{a}} Counts in periods that start from {day(dates['Outdoor'])} WIB. A missing reading then counts as 0 with a notice.",
                             f"^{{b}} Counts as 0 in periods that start before {day(dates['Warehouse Lighting'])}.", "^{c} Only a valid subtraction below zero counts as 0."])
    f.save()


def gas_levels():
    f = Figure("gas-levels", 1200, 720, "Tank level and stock",
               "Stock in the tank for a measured level, from the calibration tables. Between two points the website uses a straight line, and outside the table it gives an error. "
               "The same LPG level means almost twice the stock at JRE. R32 has one table for both factories and needs the temperature.")
    plants = (("JRE", ""), ("UNILAND", "7 4"))
    scale = {"LPG": (100, 20, 20, 4), "O2": (4500, 1000, 16, 4), "N2": (3500, 1000, 12, 3), "R32": (7000, 1000, 40, 10)}
    for n, gas in enumerate(FACTS["gases"]["JRE"]["gases"]):
        left, top, w, h = 110 + 580 * (n % 2), 40 + 330 * (n // 2), 470, 230
        curves = [FACTS["gases"][plant]["tables"][gas["id"]] for plant, _ in plants]
        xmax, xstep, ymax, ystep = scale[gas["id"]]
        px = lambda x: left + x / xmax * w
        py = lambda kg: top + h - kg / 1000 / ymax * h
        if max(row[1] for table in curves for row in table) > ymax * 1000 or max(table[-1][0] for table in curves) > xmax:
            sys.exit(f"The table of {gas['id']} does not fit the axes of the figure gas-levels")
        f.line([(left, top), (left, top + h), (left + w, top + h)], RULE, 1.0)
        for x in range(0, xmax + 1, xstep):
            f.line([(px(x), top + h), (px(x), top + h + 5)], RULE, 1.0)
            f.text(px(x), top + h + 21, f"{x}", 15, anchor="middle")
        for y in range(0, ymax + 1, ystep):
            f.line([(left - 5, py(y * 1000)), (left, py(y * 1000))], RULE, 1.0)
            f.text(left - 10, py(y * 1000) + 5, f"{y}", 15, anchor="end")
        f.text(left + w / 2, top + h + 43, f"Level in {gas['unit'].replace('H2O', 'H_{2}O')}", 15, SOFT, anchor="middle")
        f.text(left - 44, top + h / 2, "Stock in 10^{3} kg", 15, SOFT, anchor="middle", rotate=-90)
        f.text(left + 14, top + 12, gas["name"].replace("Refrigerant ", ""), bold=True)
        if gas["id"] == "R32":
            table, degrees = curves[0], FACTS["temperatures"]
            for column in range(1, len(degrees) + 1):
                f.line([(px(row[0]), py(row[column])) for row in table], INK, 1.1 if column in (1, len(degrees)) else 0.5)
            for row in table[::10] + table[-1:]:
                f.dot(px(row[0]), py(row[1]), 2.2)
                f.dot(px(row[0]), py(row[-1]), 2.2)
            row = table[109]
            f.text(px(row[0]) - 12, py(row[1]) - 8, f"{degrees[0]} °C".replace("-", "−"), 15, anchor="end")
            f.text(px(row[0]) + 10, py(row[-1]) + 18, f"{degrees[-1]} °C", 15)
            f.note(left + w - 4, top + h - 34, [f"Both factories: {len(table)} levels, {table[0][0]} to {table[-1][0]} {gas['unit']},", f"at {len(degrees)} temperatures, one line for each"], anchor="end")
            continue
        for table, (plant, dash) in reversed(list(zip(curves, plants))):
            f.line([(px(x), py(kg)) for x, kg in table], INK, 1.1, dash)
            for x, kg in table[::10] + table[-1:]:
                f.dot(px(x), py(kg), 2.2, INK if plant == "JRE" else PAPER)
        f.note(left + w - 4, top + h - 34, [f"{plant}: {len(table)} points, {table[0][0]} to {table[-1][0]} {gas['unit'].replace('H2O', 'H_{2}O')}" for (plant, _), table in zip(plants, curves)], anchor="end")
        if gas["id"] == "LPG":
            for table, (plant, _) in zip(curves, plants):
                f.text(px(76) - 10, py(table[75][1]) - 8, plant, 15, anchor="end")
    f.legend(110, 702, ("", "JRE, or both factories"), (plants[1][1], "UNILAND"))
    f.dot(127, 697, 2.2)
    f.dot(127 + 72 + width("JRE, or both factories", 15), 697, 2.2, PAPER)
    f.text(1160, 702, "Dots: every tenth point of the table and the last one", 15, anchor="end")
    f.save()


def periods():
    f = Figure("periods", 700, 440, "Recording periods and shared readings",
               "Recording periods on one time axis in WIB, with the normal shift times. Periods that meet at a moment share that reading. *S* is the tank stock; electricity, Water, T1 to T4 and flow are shared in the same way. "
               "Refills *r* have an order but no time and belong to one period.")
    clock = source("reading-period.js", r"\[side \+ 'Time'\] : '([\d:]+)'"), source("engine.js", r"endTime = '(17:00)'")
    x1, x3 = 210, 640
    x2 = x1 + (x3 - x1) * 9 / 24
    f.text(30, 34, "Gas used in a period:  *m* = *S*_{start} + Σ *r* − *S*_{end}")
    f.text(30, 82, "Shared readings")
    for n, x in enumerate((x1, x2, x3)):
        f.text(x, 80, f"*S*_{{{n + 1}}}", anchor="middle")
        f.parts.append(f'<path d="M{x:.1f} 98V318" stroke="{RULE}" stroke-width="1" stroke-dasharray="3 4"/>')
        f.dot(x, 98)
    refills = {1: 280, 2: 430, 3: 540}
    for n, (name, kind, a, b, own) in enumerate((("24 hours", "daily", x1, x3, (1, 2, 3)), ("After production", "workingHours", x1, x2, (1,)),
                                                 ("Night shift", "nightShift", x2, x3, (2, 3)))):
        y = 120 + 64 * n
        f.text(30, y + 18, name)
        f.text(30, y + 37, source("reading-period.js", rf"\b({kind})\b"), 15, SOFT)
        f.fill(a, y, b - a, 42, "database")
        for r in own:
            f.clear(refills[r] - 11, y + 8, 40, 26, "database")
            f.triangle(refills[r], y + 22)
            f.text(refills[r] + 10, y + 27, f"*r*_{{{r}}}")
    f.arrow([(190, 318), (680, 318)])
    f.text(30, 342, "Time in WIB")
    f.text(30, 363, "Date", 15, SOFT)
    for x, text, date in ((x1, clock[0], "*D*"), (x2, clock[1], "*D*"), (x3, clock[0], "*D* + 1")):
        f.line([(x, 318), (x, 324)])
        f.text(x, 342, text, 15, anchor="middle")
        f.text(x, 363, date, 15, anchor="middle")
    f.fill(30, 402, 22, 14, "database")
    f.text(60, 414, "Period stored in the database", 15)
    f.triangle(310, 409)
    f.text(324, 414, "Refill: stock after minus stock before", 15)
    f.save()


def autosave():
    tries = source("ui/drafts.js", r"'DRAFT_CONFLICT' && rebases < (\d+)")
    f = Figure("autosave", 700, 726, "Merge of an autosave",
               f"Merge of an autosave, field by field, for every factory, mode and period. *B*, *T* and *A* are the values of one field in the three copies. "
               f"A refill list that changed on both sides, an R32 unit conflict and undated account readings also stop at Review sync.")
    f.text(350, 32, "The account has a newer version and refuses the save", bold=True, anchor="middle")
    for x, name, use, group in ((40, "*B*: base", "last confirmed copy", "browser"), (255, "*T*: tab", "present copy", "browser"), (470, "*A*: account", "newer copy", "database")):
        f.box(x, 50, 190, 60, [name, use], group, bold=True)
        f.line([(x + 95, 110), (x + 95, 130)], lw=1.2)
    f.line([(135, 130), (565, 130)], lw=1.2)
    f.arrow([(350, 130), (350, 156)])
    f.diamond(350, 206, 290, 100, ["*A* exists and", "*B* is known?"], 17)
    f.diamond(350, 340, 290, 88, "*T* = *B*?", 17)
    f.diamond(350, 474, 290, 110, ["*A* = *B* or *A* = *T*", "or *A* empty?"], 17)
    f.arrow([(350, 256), (350, 296)], "yes, for each field", at=(362, 280), anchor="start")
    f.arrow([(350, 384), (350, 419)], "no", at=(362, 406), anchor="start")
    f.box(545, 318, 100, 44, "Take *A*", "database")
    f.box(545, 452, 100, 44, "Keep *T*", "browser")
    f.arrow([(495, 340), (545, 340)], "yes", at=(517, 333))
    f.arrow([(495, 474), (545, 474)], "yes", at=(517, 467))
    f.line([(645, 340), (670, 340), (670, 474), (645, 474)], lw=1.2)
    f.arrow([(670, 474), (670, 560), (545, 560), (545, 606)])
    f.box(420, 606, 250, 64, ["Merged copy", "saved at once"], "browser", bold=True)
    f.box(30, 606, 260, 64, ["Review sync", "both copies stay, operator chooses"], bold=True)
    f.arrow([(205, 206), (90, 206), (90, 606)], "no", at=(150, 199))
    f.arrow([(350, 529), (350, 560), (220, 560), (220, 606)], "no", at=(362, 548), anchor="start")
    f.arrow([(420, 638), (290, 638)], "refused after", at=(355, 631))
    f.text(355, 656, f"{tries} merges", 15, anchor="middle")
    f.legend(30, 708, "browser", "database")
    f.save()


def autosave_timeline():
    ui = "ui/drafts.js"
    gap, wait, longest = (int(source(ui, pattern)) // 1000 for pattern in (r"(\d+) - \(performance\.now\(\) - lastAttempt\)", r"Math\.min\((\d+), 15000", r"Math\.min\(3000, (\d+) -"))
    retry, retry_max = int(source(ui, r"retry = (\d+),")) // 1000, int(source(ui, r"retry = Math\.min\((\d+), retry \* 2\)")) // 60000
    f = Figure("autosave-timeline", 1200, 670, "Autosave of two tabs, conflict and Undo",
               f"Two tabs of one account edit the same period. Letters are readings, *v* is the version of the account copy. A save goes out {wait} s after the last edit, at the latest {longest} s after the first one, and at least {gap} s after the attempt before. "
               f"Without an answer the tab tries again after {retry} s, then waits longer, up to {retry_max} min.")
    one, mid, two = 190, 600, 1010
    for x, name, use, group, w in ((one, "Tab 1", "has *v* 7", "browser", 220), (mid, "Account", ", ".join(tables("working_drafts", "period_autosaves")), "database", 270), (two, "Tab 2", "has *v* 7", "browser", 220)):
        f.box(x - w / 2, 16, w, 56, [name, use], group, bold=True)
        f.parts.append(f'<path d="M{x} 72V616" stroke="{RULE}" stroke-width="1" stroke-dasharray="3 4"/>')

    def step(x, y, name, use):
        f.box(x - 150, y, 300, 50, [name, use], "browser", bold=True)

    def message(x0, x1, y, label, dash=""):
        f.arrow([(x0, y), (x1, y)], label, dash=dash)

    step(one, 90, "Types *a*", f"no other edit for {wait} s")
    step(two, 90, "Types *b*", "at almost the same time")
    message(one, mid, 168, "save, based on *v* 7")
    message(mid, one, 196, "saved as *v* 8", DASH)
    message(two, mid, 224, "save, based on *v* 7")
    message(mid, two, 252, "refused, account has *v* 8 with *a*", DASH)
    step(two, 264, "Merge", "*a* from the account, *b* stays")
    message(two, mid, 342, "save, based on *v* 8")
    message(mid, two, 370, "saved as *v* 9 with *a* and *b*", DASH)
    f.line([(40, 392), (1160, 392)], RULE, 0.8)
    for x, name in ((one, "Same reading in both tabs"), (two, "Undo")):
        f.rect(x - 130, 398, 260, 26, PAPER, "none")
        f.text(x, 417, name, bold=True, anchor="middle")
    step(one, 430, "Types another value for *b*", "still has *v* 8, without *b*")
    message(one, mid, 508, "save, based on *v* 8")
    message(mid, one, 536, "refused, *b* differs", DASH)
    f.box(one - 150, 548, 300, 50, ["Review sync", "both copies stay, operator chooses"], bold=True)
    step(two, 430, "Clear, then types *c*", "*a* and *b* are empty, not saved yet")
    step(two, 494, "Undo", "*a* and *b* return, *c* stays")
    message(two, mid, 572, "save, based on *v* 9")
    message(mid, two, 600, "saved as *v* 10 with *a*, *b* and *c*", DASH)
    f.legend(40, 650, "browser", "database", ("", "request"), (DASH, "answer"))
    f.save()


def config_versions():
    first, second = FACTS["versions"]
    floor = source("server/meter-config-store.js", r"firstMeterConfigBoundary = '([^']+)'")
    if first["effectiveFrom"] != floor:
        sys.exit("The first possible time has changed, docs/figures/facts.mjs needs an update")
    f = Figure("config-versions", 1200, 480, "Versions of a meter configuration",
               f"The start of a period decides its version. Example with version 1 from {day(floor)} WIB, the first possible time, and version 2 from {day(second['effectiveFrom'])}. "
               "A period is never split, also when a new version begins inside it. A draft whose start moves gets the version of the new start.")
    origin, left, wide = datetime(2026, 12, 4), 160, 150
    px = lambda text: left + (datetime.fromisoformat(text[:16]) - origin).total_seconds() / 86400 * wide
    a, b, right = px(first["effectiveFrom"]), px(second["effectiveFrom"]), left + 6 * wide
    f.text(40, 47, "Version")
    f.text(40, 66, "in force", 15, SOFT)
    f.box(left, 24, a - left, 56, ["Version 0", "schema.js"], bold=True)
    f.box(a, 24, b - a, 56, ["Version 1", *tables("meter_config_versions")], "database", bold=True)
    f.box(b, 24, right - b, 56, ["Version 2", "added, version 1 stays"], "database", bold=True)
    for x in (a, b):
        f.parts.append(f'<path d="M{x:.1f} 80V392" stroke="{INK}" stroke-width="1" stroke-dasharray="3 4"/>')
    f.text(40, 109, "Periods")
    f.text(40, 128, "as drafts", 15, SOFT)
    for n, period in enumerate(FACTS["periods"]):
        y = 98 + 48 * n
        x0, x1 = px(period["start"]), px(period["end"])
        f.fill(x0, y, x1 - x0, 28, "browser")
        f.dot(x0, y + 14, 4.5)
        label = f"{period['name']}: version {period['version']}"
        if x1 - x0 > 300:
            f.clear((x0 + x1) / 2 - 115, y + 3, 230, 22, "browser")
            f.text((x0 + x1) / 2, y + 20, label, anchor="middle")
        else:
            f.text(x1 + 12, y + 20, label)
    f.arrow([(left, 392), (right + 30, 392)])
    for n in range(7):
        x = left + wide * n
        f.line([(x, 392), (x, 399)])
        if n < 6:
            f.text(x + wide / 2, 412, f"{4 + n} Dec 2026", 15, anchor="middle")
    f.legend(40, 462, "browser", "database")
    f.dot(286, 457, 4.5)
    f.text(300, 462, "Start of the period, which decides", 15)
    f.save()


def iot_paths():
    iot = FACTS["iot"]
    f = Figure("iot-paths", 1200, 392, "Paths of the meter data",
               "Paths of the meter data. A Client uses one path at a time, and an event that arrives on both paths is stored once. "
               "Gas flow and live samples go over Wi-Fi only. The page is for monitoring, and none of these data enter the operator reports.")
    f.box(40, 150, 120, 64, ["Meter", "power or gas"], "device", bold=True)
    f.box(230, 150, 120, 64, ["Client", "stores, sends"], "device", bold=True)
    f.box(400, 266, 130, 64, ["Gateway", "stores, forwards"], "device", bold=True)
    f.arrow([(160, 182), (230, 182)], "Modbus", both=True)
    f.box(600, 34, 140, 64, ["iot-ingest", "key of the card"], "server", bold=True)
    f.box(600, 150, 140, 64, ["Same check", "card, time, event ID"], "server", bold=True)
    f.box(600, 266, 140, 64, ["iot-gateway", "key of the Gateway"], "server", bold=True)
    f.arrow([(290, 150), (290, 66), (600, 66)], "Wi-Fi, HTTPS", at=(445, 59))
    f.arrow([(290, 214), (290, 298), (400, 298)], "LoRa", at=(345, 291), dash=DASH)
    f.arrow([(530, 298), (600, 298)], "HTTPS")
    f.arrow([(670, 98), (670, 150)])
    f.arrow([(670, 266), (670, 214)])
    f.line([(740, 182), (770, 182)], lw=1.2)
    f.box(1080, 20, 80, 310, ["Smart", "Meter", "Reading", "page"], "browser")
    stores = ((20, 104, "iot_readings", [f"power checkpoint, {iot['schedule']} a day", f"power value every {iot['telemetry'] // 60} min over Wi-Fi", "gas total every hour"]),
              (150, 64, "iot_gas_trend", [f"gas flow every {iot['trend'] // 60} min, {iot['retention']} days"]),
              (266, 64, "iot_gas_live", [f"gas every {iot['live']} s, newest sample only"]))
    for y, h, name, uses in stores:
        f.box(800, y, 246, h, [*tables(name), *uses], "database", bold=True)
        at = y + h / 2
        f.arrow([(770, 182), (770, at), (800, at)] if at != 182 else [(770, 182), (800, 182)])
        f.arrow([(1046, at), (1080, at)])
    f.legend(40, 372, "device", "server", "database", "browser")
    f.save()


def factory_server():
    port = source("scripts/dev.mjs", r"process\.env\.PORT \|\| (\d+)")
    host = source("scripts/dev.mjs", r"process\.env\.HOST\) \|\| '([\d.]+)'")
    role = source("scripts/runtime-role.mjs", r"(meter_app_runtime)")
    f = Figure("factory-server", 1200, 380, "Website on one server in the factory",
               "Website on one Windows server in the factory network. Node.js accepts connections from this machine only, so all requests pass the proxy. Browsers, Clients and Gateways must trust the root certificate of its private authority. "
               "The running website has a restricted database role. Migrations and backups use another connection.")
    f.zone(350, 16, 810, 310, "Server")
    f.box(40, 56, 180, 64, ["Browsers", "operators, admins"], "browser", bold=True)
    f.box(40, 144, 180, 64, ["Clients, Gateways", "keys of their own"], "device", bold=True)
    f.box(40, 242, 180, 64, ["NTP servers", "four at most"], "other", bold=True)
    f.box(380, 72, 180, 104, ["Caddy", "HTTPS certificate,", "adds the address", "of the caller"], "other", bold=True)
    f.box(660, 72, 200, 104, ["Node.js 22", "npm start", "files of dist, api", f"{host}, port {port}"], "server", bold=True)
    f.box(960, 72, 170, 104, ["PostgreSQL", "accounts, readings,", "devices"], "database", bold=True)
    f.line([(220, 88), (250, 88), (250, 176), (220, 176)], lw=1.2)
    f.arrow([(250, 124), (380, 124)], "HTTPS", at=(300, 117))
    f.arrow([(560, 124), (660, 124)], "HTTP")
    f.arrow([(860, 124), (960, 124)], "SQL")
    f.text(910, 144, "restricted", 15, anchor="middle")
    f.box(960, 242, 170, 64, ["Maintenance", "migration, pg_dump"], "other", bold=True)
    f.arrow([(1045, 242), (1045, 176)], "SQL, privileged", at=(1035, 214), anchor="end")
    f.arrow([(760, 176), (760, 274), (220, 274)], "NTP", at=(470, 267))
    f.legend(40, 364, "browser", "device", "server", "database", "other")
    f.save()


DRAWINGS = {"architecture": architecture, "reading-flow": reading_flow, "net-consumption": net_consumption, "gas-levels": gas_levels, "periods": periods,
            "autosave": autosave, "autosave-timeline": autosave_timeline, "config-versions": config_versions, "iot-paths": iot_paths, "factory-server": factory_server}


def main():
    shown, files = set(figures.numbers()), {file.stem for file in HERE.glob("*.svg")}
    if shown != set(DRAWINGS):
        sys.exit(f"Drawn but in no document, or shown but not drawn: {', '.join(sorted(shown ^ set(DRAWINGS)))}")
    if files - shown:
        sys.exit(f"No drawing for docs/figures: {', '.join(sorted(files - shown))}")
    for draw in DRAWINGS.values():
        draw()
    figures.number_texts()
    print(f"{len(DRAWINGS)} figures {'are up to date' if '--check' in sys.argv else 'written'}.")


if __name__ == "__main__":
    main()
