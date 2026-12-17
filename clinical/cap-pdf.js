/* BendBSN — Clinical Assessment Packet — PDF export
   ------------------------------------------------------------------
   Exports: window.CAP_PDF.generate(packet) → saves the PDF.

   Depends on window.jspdf (loaded lazily by the editor before calling
   this). Each enabled module renders via a per-module function in
   R_PDF; the main loop walks packet.meta.enabledModules and calls
   the matching renderer.

   A packet on a course profile (meta.profile, CAP_MODULES.COURSE_PROFILES)
   goes to generateProfile() instead: the profile's print plan (rubric
   order), the essay as prose (R_ESSAY), then the forms. Packets without
   one print exactly as before.
*/
(function () {
    'use strict';
    if (window.CAP_PDF) return;

    // ------------------------------------------------------------------
    // Text sanitizer — jsPDF's built-in Helvetica is WinAnsi-only. A single
    // character outside WinAnsi (≥, ≤, SpO₂, ⚠, ✓, emoji…) makes jsPDF
    // re-encode the WHOLE string as UTF-16, so the entire line prints as
    // garbage. Map common clinical symbols to ASCII and replace anything
    // else unsupported with '?'. Applied to every string the layout draws,
    // so it covers both the literals below and students' free text.
    // ------------------------------------------------------------------
    const PDF_CHAR_MAP = {
        '\u2265': '>=', '\u2264': '<=', '\u2260': '!=', '\u2212': '-',
        '\u2082': '2', '\u2083': '3',
        '\u26A0': '!', '\u2713': 'OK', '\u2714': 'OK', '\u2717': 'X', '\u2718': 'X',
        '\u2192': '->', '\u2190': '<-', '\u2191': '(up)', '\u2193': '(down)',
        '\u2153': '1/3', '\u2154': '2/3', '\uFE0F': ''
    };
    const PDF_MAP_RE = new RegExp('[' + Object.keys(PDF_CHAR_MAP).join('') + ']', 'g');
    // Latin-1 plus the CP1252 extras WinAnsi adds in 0x80-0x9F
    const PDF_UNSUPPORTED_RE = /[^\u0000-\u00FF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013\u2014\u2018-\u201A\u201C-\u201E\u2020-\u2022\u2026\u2030\u2039\u203A\u20AC\u2122]/gu;
    // With the embedded Noto Sans subset (shared/fonts/pdf/, the same files
    // RN Notes uses) >= -> delta and friends print as real symbols; only what
    // the subset lacks is mapped. The ranges match the subset's cmap. The
    // mapping follows the font in use at the moment: the Times essay pages
    // (WinAnsi) keep the map above.
    const PDF_NOTO_MAP = { '⚠': '!', '✓': 'OK', '✔': 'OK', '✗': 'X', '✘': 'X', '️': '', '​': '' };
    const PDF_NOTO_MAP_RE = /[⚠✓✔✗✘️​]/g;
    const PDF_NOTO_UNSUPPORTED_RE = /[^\u0000-ſƒˆˇ˘-˝Α-ΡΣ-ω‐-‧‰-›⁰ⁱ⁴-₎ₐ-ₜ€№™⅐-⅟←-↔↗↘⇒−≈≠≤≥]/gu;
    const NOTO = 'NotoSans';
    let ACTIVE_DOC = null;      // the document being built (set per generate())
    function notoActive() {
        try { return !!ACTIVE_DOC && ACTIVE_DOC.getFont().fontName === NOTO; } catch (e) { return false; }
    }
    function pdfSafe(s) {
        const str = String(s == null ? '' : s);
        if (notoActive()) {
            // a control character makes jsPDF drop the rest of the string
            return str.replace(/\t/g, ' ').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
                .replace(PDF_NOTO_MAP_RE, function (ch) { return PDF_NOTO_MAP[ch]; })
                .replace(PDF_NOTO_UNSUPPORTED_RE, '?');
        }
        return str
            .replace(PDF_MAP_RE, function (ch) { return PDF_CHAR_MAP[ch]; })
            .replace(PDF_UNSUPPORTED_RE, '?');
    }

    // Noto Sans for the PDF, fetched once per page (the service worker caches
    // it). If it can't load in 4 s the export goes ahead in Helvetica with the
    // map above. Same loader as RN Notes (app/index.html loadPdfFont).
    const PDF_FONT_FILES = [['normal', 'Regular'], ['bold', 'Bold'], ['italic', 'Italic'], ['bolditalic', 'BoldItalic']];
    let pdfFontData = null, pdfFontLoading = null;
    function loadFont() {
        if (pdfFontData) return Promise.resolve(pdfFontData);
        if (typeof fetch !== 'function') return Promise.reject(new Error('fetch unavailable'));
        if (!pdfFontLoading) {
            const toB64 = function (buf) {
                const b = new Uint8Array(buf); let out = '';
                for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
                return btoa(out);
            };
            pdfFontLoading = Promise.all(PDF_FONT_FILES.map(function (p) {
                return fetch('/shared/fonts/pdf/NotoSans-' + p[1] + '.ttf')
                    .then(function (r) { if (!r.ok) throw new Error('font ' + r.status); return r.arrayBuffer(); })
                    .then(function (buf) { return [p[0], p[1], toB64(buf)]; });
            })).then(function (list) { pdfFontData = list; return list; })
                .catch(function (e) { pdfFontLoading = null; throw e; });
        }
        let timer;
        const timeout = new Promise(function (_, reject) { timer = setTimeout(function () { reject(new Error('font timeout')); }, 4000); });
        return Promise.race([pdfFontLoading, timeout]).then(function (v) { clearTimeout(timer); return v; },
            function (e) { clearTimeout(timer); throw e; });
    }
    // Registers the loaded font on doc; returns the sans family to use
    function useFont(doc) {
        if (!pdfFontData) return 'helvetica';
        try {
            pdfFontData.forEach(function (p) {
                const file = 'NotoSans-' + p[1] + '.ttf';
                doc.addFileToVFS(file, p[2]);
                doc.addFont(file, NOTO, p[0]);
            });
            return NOTO;
        } catch (e) {
            console.warn('[CAP PDF] font not usable, using Helvetica:', e && e.message);
            return 'helvetica';
        }
    }

    // House style "Clinical Chart" (shared/export-kit.js THEME): colours,
    // line weights (mm) and the date format. The kit's page geometry is RN
    // Notes' (15.9 mm, portrait only); the packet keeps its own 18 mm box and
    // landscape pages, so the drawing helpers here are local.
    const THEME = {
        INK: [35, 40, 43], ACCENT: [47, 107, 95], BAND: [221, 229, 217],
        MUTED: [79, 88, 83], RULE: [122, 132, 127], HAIR: [163, 172, 167],
        W_MAST: 0.44, W_HEAVY: 0.35, W_FRAME: 0.26, W_THIN: 0.18
    };
    function pad2(n) { return String(n).padStart(2, '0'); }
    // MM/DD/YYYY from 'YYYY-MM-DD', 'M/D/YY' or 'M/D/YYYY'; other text as typed
    function fmtDate(v) {
        const s = String(v == null ? '' : v).trim();
        let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
        if (m) return pad2(m[2]) + '/' + pad2(m[3]) + '/' + m[1];
        m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s);
        if (m) return pad2(m[1]) + '/' + pad2(m[2]) + '/' + (m[3].length === 2 ? '20' + m[3] : m[3]);
        return s;
    }
    // ' · ' join that drops empty parts (and their separator)
    function dotJoin(parts) {
        return parts.filter(function (p) { return p != null && String(p).trim() !== ''; }).map(function (p) { return String(p).trim(); }).join('  ·  ');
    }

    // US Letter, like the program's Word form
    const PAGE_FORMAT = 'letter';

    const CAP = window.CAP_MODULES;
    // Word-form wording shared with the editor (cap-modules.js FORM)
    const FORM = (CAP && CAP.FORM) || { NAME: 'Clinical Assessment Packet Forms', VERSION: '6/24', OMEGA_ROWS: [], MED_COLUMNS: [], NCSBN_ROWS: [] };

    // "patient" (Word form) or "resident" (memory-care packets); set per generate()
    let PERSON = 'patient';
    function PersonCap() { return PERSON.charAt(0).toUpperCase() + PERSON.slice(1); }

    // ------------------------------------------------------------------
    // Layout helpers — scope-local to one generate() call via makeLayout
    // ------------------------------------------------------------------
    // Page size tracks the current page: addPage('landscape') swaps pw/ph/cw
    // (and L.pw/L.ph/L.cw), so helpers and renderers must read them at draw
    // time, never cache them across a page break.
    // Margins: side m, top mt (where a new page's text starts) and bottom mb
    // (the lowest a line may reach), 18 mm each unless L.box() changes them
    // (course-profile essay pages use 1"). Form renderers always run at the
    // default 18/18/18 box.
    function makeLayout(doc, sans) {
        let pw = doc.internal.pageSize.getWidth();
        let ph = doc.internal.pageSize.getHeight();
        let m = 18;                // side margin in mm
        let mt = 18;               // top: first line on a new page
        let mb = 18;               // bottom limit
        let cw = pw - m * 2;       // content width
        const SANS = sans || 'helvetica';
        const ACCENT = THEME.ACCENT;   // juniper: rules, brand word; never body text
        const TEXT = THEME.INK;        // basalt: all text
        const MUTED = THEME.MUTED;
        const LINE = THEME.RULE;
        const HAIR = THEME.HAIR;
        const BAND = THEME.BAND;

        const L = {
            doc: doc,
            sans: SANS,
            pw: pw, ph: ph, m: m, cw: cw, mt: mt, mb: mb,
            y: 30,
            ACCENT: ACCENT,
            TEXT: TEXT,
            MUTED: MUTED,
            LINE: LINE,
            HAIR: HAIR,
            BAND: BAND,

            // Track context for the running header / footer
            resident: '',
            headLeft: '',          // running header (pages 2+), left
            headRight: '',         // running header, right
            footLeft: '',          // footer, left (footer())
            curBand: null,         // module band repeated with " (cont.)" on a new page
            pageNum: 1,
            // Orientation for pages added mid-module (a landscape module that
            // overflows continues on landscape pages). generate() sets it per module.
            orientation: 'portrait',
            // What addPage() draws at the top of a new page: 'running' (the
            // house running header, headLeft | headRight; default) or 'none'.
            // Footers are drawn at the end ("Page i of n"), see footer().
            headerStyle: 'running',
            // Profile path: what each page holds ('essay' | 'form' | 'page'),
            // set by startPage(); null on the standard path
            pageKinds: null,
            pageKind: null,
            // First / last page a prose helper drew on (see touch())
            touchFirst: null,
            touchLast: null,

            // Checkbox token. Measured as text (so wrapping is unchanged) and
            // painted as a drawn box by cbText() wherever it is printed.
            cb: function (on) { return on ? '[x]' : '[ ]'; },

            // family: the sans (default: Noto Sans when loaded, else Helvetica)
            // or 'times' (profile essay pages)
            setText: function (rgb, size, style, family) {
                doc.setTextColor(rgb[0], rgb[1], rgb[2]);
                if (size) doc.setFontSize(size);
                if (style) doc.setFont(family || SANS, style);
                // Remember the current text style so addPage() can restore it
                const prev = this._txt || {};
                this._txt = { rgb: rgb, size: size || prev.size, style: style || prev.style,
                              family: style ? (family || SANS) : prev.family };
            },

            // Drawn checkbox (spec 9): a 2.6 mm square sitting 2.2 mm above the
            // baseline at (x, base); ticked = an X of two strokes. Scaled down
            // for text under 8.5 pt so it stays inside the line.
            checkbox: function (x, base, on, size) {
                const s = Math.min(2.6, (size || 8.5) * 0.3);
                const top = base - s * 0.85;
                doc.setDrawColor(TEXT[0], TEXT[1], TEXT[2]);
                doc.setLineWidth(THEME.W_FRAME);
                doc.rect(x, top, s, s, 'S');
                if (on) {
                    doc.setLineWidth(THEME.W_HEAVY);
                    doc.line(x + 0.5, top + 0.5, x + s - 0.5, top + s - 0.5);
                    doc.line(x + 0.5, top + s - 0.5, x + s - 0.5, top + 0.5);
                }
            },
            // One line of text at (x, base) in the current font, with every
            // '[x]' / '[ ]' token painted as a drawn checkbox in the token's
            // own width; the text after a ticked box (up to the next box) is
            // bold. Plain lines go straight to doc.text.
            cbText: function (ln, x, base) {
                const s = String(ln == null ? '' : ln);
                if (s.indexOf('[x]') === -1 && s.indexOf('[ ]') === -1) { doc.text(s, x, base); return; }
                const t = this._txt || {};
                const size = doc.getFontSize();
                const fam = t.family || SANS, style = t.style || 'normal';
                const parts = s.split(/(\[x\]|\[ \])/);
                let cx = x, bold = false;
                parts.forEach(function (p) {
                    if (p === '[x]' || p === '[ ]') {
                        doc.setFont(fam, style);
                        const w = doc.getTextWidth(p);
                        L.checkbox(cx, base, p === '[x]', size);
                        cx += w;
                        bold = p === '[x]';
                        return;
                    }
                    if (!p) return;
                    doc.setFont(fam, bold ? 'bold' : style);
                    doc.text(p, cx, base);
                    cx += doc.getTextWidth(p);
                });
                doc.setFont(fam, style);
            },

            // Margin box for the pages that follow (and this one's text width)
            box: function (side, top, bottom) {
                m = side; mt = top; mb = bottom;
                cw = pw - m * 2;
                this.m = m; this.cw = cw; this.mt = mt; this.mb = mb;
            },

            pageBreakIfNeeded: function (reserve) {
                if (this.y + (reserve || 0) > ph - mb) this.addPage();
            },
            addPage: function (orientation) {
                // The footer and header strip change the text style (the strip
                // leaves white bold). Callers that break mid-paragraph keep calling
                // doc.text, so restore their style or the rest prints invisibly.
                const prev = this._txt;
                if (orientation) this.orientation = orientation;
                this.addFooter();
                doc.addPage(PAGE_FORMAT, this.orientation === 'landscape' ? 'landscape' : 'portrait');
                pw = doc.internal.pageSize.getWidth();
                ph = doc.internal.pageSize.getHeight();
                cw = pw - m * 2;
                this.pw = pw; this.ph = ph; this.cw = cw;
                this.pageNum += 1;
                if (this.pageKinds) this.pageKinds[this.pageNum] = this.pageKind;
                this.y = mt;
                this.drawHeader();
                // A module that runs onto a new page repeats its band
                if (this.curBand && this.headerStyle !== 'none') this.band(this.curBand + ' (cont.)', true);
                if (prev) this.setText(prev.rgb, prev.size, prev.style, prev.family);
            },
            // Top-of-page header per headerStyle ('none', or anything else =
            // the house running header); leaves y at the top margin.
            drawHeader: function () {
                if (this.headerStyle === 'none') { this.y = mt; return; }
                this.runningHeader();
                this.y = mt;
            },
            // Running header (pages 2+): headLeft | headRight, 7.5 pt muted,
            // baseline 10 mm, 0.5 pt rule at 12 mm
            runningHeader: function () {
                const left = pdfSafe(this.headLeft || ''), right = pdfSafe(this.headRight || '');
                this.setText(MUTED, 7.5, 'normal');
                const rw = right ? Math.min(doc.getTextWidth(right), cw * 0.45) : 0;
                if (right) doc.text(doc.splitTextToSize(right, cw * 0.45)[0] || '', pw - m, 10, { align: 'right' });
                if (left) doc.text(doc.splitTextToSize(left, cw - rw - 6)[0] || '', m, 10);
                doc.setDrawColor(LINE[0], LINE[1], LINE[2]);
                doc.setLineWidth(THEME.W_THIN);
                doc.line(m, 12, pw - m, 12);
            },
            // The footer is drawn once the page count is known (footer()).
            addFooter: function () {},
            // Footer on page i of n: rule at ph-13, text baseline ph-9; left
            // footLeft (muted), right "Page X of Y" with X and Y bold ink.
            // Uses this page's own width, so landscape pages line up too.
            footer: function (i, n) {
                const w = doc.internal.pageSize.getWidth(), h = doc.internal.pageSize.getHeight();
                const m = 18;
                doc.setDrawColor(LINE[0], LINE[1], LINE[2]);
                doc.setLineWidth(THEME.W_THIN);
                doc.line(m, h - 13, w - m, h - 13);
                const base = h - 9;
                const segs = [['Page ', 'normal', MUTED], [String(i), 'bold', TEXT], [' of ', 'normal', MUTED], [String(n), 'bold', TEXT]];
                doc.setFontSize(7.5);
                let tw = 0;
                segs.forEach(function (sg) { doc.setFont(SANS, sg[1]); tw += doc.getTextWidth(sg[0]); });
                let x = w - m - tw;
                segs.forEach(function (sg) {
                    doc.setFont(SANS, sg[1]);
                    doc.setTextColor(sg[2][0], sg[2][1], sg[2][2]);
                    doc.text(sg[0], x, base);
                    x += doc.getTextWidth(sg[0]);
                });
                if (this.footLeft) {
                    this.setText(MUTED, 7.5, 'normal');
                    doc.text(doc.splitTextToSize(pdfSafe(this.footLeft), (w - m * 2) - tw - 6)[0] || '', m, base);
                }
            },
            // Record that something was drawn on the current page
            touch: function () {
                if (this.touchFirst == null) this.touchFirst = this.pageNum;
                this.touchLast = this.pageNum;
            },

            // Section band (spec 6): full content width, 6.4 mm, sage fill
            // with a 1 pt juniper rule on top, title bold 10 pt ink at m + 1.5.
            // L.y is a baseline position: at the top of a page the band sits
            // just under the running header; elsewhere just below the last
            // line. Leaves y on the first baseline under the band.
            band: function (text, cont) {
                const atTop = this.y <= mt + 0.01;
                const y0 = atTop ? this.y - 3 : this.y + 0.5;
                const H = 6.4;
                doc.setFillColor(BAND[0], BAND[1], BAND[2]);
                doc.rect(m, y0, cw, H, 'F');
                doc.setDrawColor(ACCENT[0], ACCENT[1], ACCENT[2]);
                doc.setLineWidth(THEME.W_HEAVY);
                doc.line(m, y0, m + cw, y0);
                this.setText(TEXT, 10, 'bold');
                doc.text(doc.splitTextToSize(pdfSafe(text), cw - 3)[0] || '', m + 1.5, y0 + 4.5);
                this.y = y0 + H + 4.8;
                if (!cont) this.curBand = text;
            },
            // Section heading = band. Starts a new page unless the band and
            // about three lines fit here.
            h1: function (text) {
                this.curBand = null;
                this.pageBreakIfNeeded(22);
                this.band(text);
            },
            h2: function (text) {
                this.pageBreakIfNeeded(10);
                this.setText(TEXT, 10, 'bold');
                // Wrap: some h2s carry student text (concept-map problem names)
                const lines = doc.splitTextToSize(pdfSafe(text), cw);
                lines.forEach(function (ln, ix) {
                    if (ix) {
                        L.y += 5;
                        if (L.y > ph - mb) L.addPage();
                    }
                    doc.text(ln, m, L.y);
                });
                this.y += 6;
            },
            h3: function (text) {
                this.pageBreakIfNeeded(8);
                this.setText(TEXT, 10, 'bold');
                doc.text(pdfSafe(text), m, this.y);
                this.y += 5;
            },

            // Field label line (sentence case as written, 8.5 pt bold ink)
            label: function (text) {
                this.pageBreakIfNeeded(5);
                this.setText(TEXT, 8.5, 'bold');
                doc.text(pdfSafe(String(text || '')), m, this.y);
                this.y += 4;
            },

            // Wrapped body paragraph
            para: function (text, opts) {
                opts = opts || {};
                const t = pdfSafe(text).trim();
                if (!t) return;
                this.setText(opts.color || TEXT, opts.size || 9.5, opts.style || 'normal');
                const lines = doc.splitTextToSize(t, opts.width || cw);
                const lh = (opts.size || 9.5) * 0.4;
                lines.forEach(function (ln) {
                    if (L.y + lh > ph - mb) L.addPage();
                    doc.text(ln, opts.x != null ? opts.x : m, L.y);
                    L.y += lh;
                });
                L.y += 2;
            },

            // Labeled paragraph (for SBAR-style or Omega entries)
            fieldBlock: function (label, value) {
                if (!value || !String(value).trim()) return;
                this.label(label);
                this.para(value);
            },

            // Inline two-column label: value (for Info section)
            inlineKv: function (label, value, indent) {
                if (!value && value !== 0) return;
                this.pageBreakIfNeeded(5);
                const x = m + (indent || 0);
                label = pdfSafe(label);
                this.setText(MUTED, 9, 'bold');
                doc.text(label + ':', x, this.y);
                const labelW = doc.getTextWidth(label + ':');
                this.setText(TEXT, 9, 'normal');
                const lines = doc.splitTextToSize(pdfSafe(value), cw - (indent || 0) - labelW - 4);
                this.cbText(lines[0] || '', x + labelW + 2, this.y);
                for (let i = 1; i < lines.length; i++) {
                    this.y += 4;
                    if (this.y > ph - mb) this.addPage();
                    this.cbText(lines[i], x + labelW + 2, this.y);
                }
                this.y += 5;
            },

            // Score box
            scoreBox: function (num, label, risk, riskLevel) {
                this.pageBreakIfNeeded(14);
                // No fill: a framed result row (0.75 pt ink), so it reads in B&W
                doc.setDrawColor(TEXT[0], TEXT[1], TEXT[2]);
                doc.setLineWidth(THEME.W_FRAME);
                doc.rect(m, this.y, cw, 12, 'S');
                this.setText(TEXT, 18, 'bold');
                doc.text(pdfSafe(num), m + 5, this.y + 8.5);
                this.setText(TEXT, 9.5, 'bold');
                doc.text(pdfSafe(label), m + 24, this.y + 7.5);
                this.setText(MUTED, 9, 'normal');
                if (risk) doc.text(pdfSafe(risk), pw - m - 4, this.y + 7.5, { align: 'right' });
                this.y += 14;
            },

            // Simple row divider
            divider: function () {
                doc.setDrawColor(LINE[0], LINE[1], LINE[2]);
                doc.setLineWidth(THEME.W_THIN);
                doc.line(m, this.y, m + cw, this.y);
                this.y += 3;
            },

            // Table — borders, header row, wrapping cells
            // opts (optional): { subHeaders: [...] — a second, non-bold header row
            //   (the Word form's column captions), repeated with the header on
            //   each new page; minRowH: mm — minimum body row height, so blank
            //   rows still show a writable cell; boldCols: [i, ...] — body
            //   columns printed bold (row labels); groupRows: [i, ...] — body
            //   rows printed as shaded bold group headings (Lab table's
            //   Chemistry / Hematology…); fontSize: pt, default 8.5;
            //   onRow: fn(rowIndex, y, h, pageNum) — called once per body row
            //   where it is first painted (the rubric page fills cells in
            //   afterwards) }.
            //   headers = null draws no header row (a label-column grid such
            //   as OMEGA).
            table: function (headers, rows, colWidths, opts) {
                // colWidths sum should = cw (all in mm)
                // House table (spec 8): 1 pt ink top rule; header row(s) on the
                // sage band, bold ink, 0.75 pt ink rule under them; body rows
                // with 0.5 pt hair rules between; 0.75 pt ink under the last
                // row. No outer box. opts.vrules = hair column rules (numeric
                // flowsheets and write-in grids). Blank header cells merge into
                // the cell on their left; a group row with only its first cell
                // filled prints as one merged sage row, any other group row as
                // a bold total row with a 0.75 pt rule above.
                opts = opts || {};
                const fs = opts.fontSize || 8.5;
                const lineH = opts.fontSize ? fs * 0.47 : 4;
                const padY = 2.5;
                const padX = 1.5;
                const minRowH = opts.minRowH || 0;
                const boldCols = opts.boldCols || [];
                const groupRows = opts.groupRows || [];
                const vrules = !!opts.vrules;
                const xs = [];
                colWidths.reduce(function (x, w, i) { xs[i] = x; return x + w; }, 0);
                const fullW = colWidths.reduce(function (a, b) { return a + b; }, 0);

                function cellText(c) { return c == null ? '' : String(c); }
                // Segments of a row: [{ x, w, text, col }] (x relative to m)
                function segsOf(cells, kind) {
                    if (kind === 'group') return [{ x: 0, w: fullW, text: cellText(cells[0]), col: 0 }];
                    const out = [];
                    cells.forEach(function (c, i) {
                        const t = cellText(c);
                        if ((kind === true || kind === 'sub') && t === '' && out.length) { out[out.length - 1].w += colWidths[i]; return; }
                        out.push({ x: xs[i], w: colWidths[i], text: t, col: i });
                    });
                    return out;
                }
                function segBold(sg, kind) {
                    return kind === true || kind === 'group' || kind === 'total' || (kind === 'body' && boldCols.indexOf(sg.col) !== -1);
                }
                function segSize(kind) { return kind === 'sub' ? Math.min(7.5, fs) : fs; }
                // Row = { kind, segs: [{..., lines[]}] }
                function wrapRow(cells, kind) {
                    const segs = segsOf(cells, kind);
                    doc.setFontSize(segSize(kind));
                    segs.forEach(function (sg) {
                        doc.setFont(SANS, segBold(sg, kind) ? 'bold' : 'normal');
                        sg.lines = doc.splitTextToSize(pdfSafe(sg.text), sg.w - padX * 2);
                    });
                    return { kind: kind, segs: segs };
                }
                function rowHeight(row) {
                    let maxLines = 1;
                    row.segs.forEach(function (sg) { if (sg.lines.length > maxLines) maxLines = sg.lines.length; });
                    return Math.max(padY * 2 + maxLines * lineH, row.kind === 'body' ? minRowH : 0);
                }
                function hrule(y, w, c) {
                    doc.setDrawColor(c[0], c[1], c[2]);
                    doc.setLineWidth(w);
                    doc.line(m, y, m + fullW, y);
                }
                let prevKind = null;   // kind of the row above on this page (null = top of the table part)
                function paintRow(row, y) {
                    const kind = row.kind;
                    const rowH = rowHeight(row);
                    const shaded = kind === true || kind === 'sub' || kind === 'group';
                    if (shaded) {
                        doc.setFillColor(BAND[0], BAND[1], BAND[2]);
                        doc.rect(m, y, fullW, rowH, 'F');
                    }
                    // rule above this row
                    if (prevKind === null) hrule(y, THEME.W_HEAVY, TEXT);
                    else if (kind === 'total') hrule(y, THEME.W_FRAME, TEXT);
                    else if (kind !== 'sub' && prevKind !== 'head-end') hrule(y, THEME.W_THIN, HAIR);
                    row.segs.forEach(function (sg, si) {
                        if (vrules && si > 0) {
                            doc.setDrawColor(HAIR[0], HAIR[1], HAIR[2]);
                            doc.setLineWidth(THEME.W_THIN);
                            doc.line(m + sg.x, y, m + sg.x, y + rowH);
                        }
                        L.setText(kind === 'sub' ? MUTED : TEXT, segSize(kind), segBold(sg, kind) ? 'bold' : 'normal');
                        let ty = y + padY + 3;
                        sg.lines.forEach(function (ln) {
                            L.cbText(ln, m + sg.x + padX, ty);
                            ty += lineH;
                        });
                    });
                    prevKind = kind;
                    return rowH;
                }
                // Header row(s): the titles, then the optional caption row,
                // closed by a 0.75 pt ink rule. No header: just the top rule.
                function drawHeader(y) {
                    prevKind = null;
                    let h = 0;
                    if (headers) h += paintRow(wrapRow(headers, true), y);
                    if (opts.subHeaders) h += paintRow(wrapRow(opts.subHeaders, 'sub'), y + h);
                    if (h) { hrule(y + h, THEME.W_FRAME, TEXT); prevKind = 'head-end'; }
                    return h;
                }
                function closePart(y) { hrule(y, THEME.W_FRAME, TEXT); }

                // Header
                this.pageBreakIfNeeded(headers || opts.subHeaders ? 20 : 12);
                const hdrH = drawHeader(this.y);
                this.y += hdrH;
                // Rows — measured before drawing. A row that doesn't fit moves to
                // a new page; a row taller than a whole page is split across pages.
                const bottom = ph - mb;
                // Where rows start on a continuation page. addPage() repeats the
                // module band as "<title> (cont.)", so that is below mt: measured
                // on the first new page, estimated (band = 8.2 mm) until then.
                let contTop = null;
                function contRowTop() {
                    if (contTop !== null) return contTop + hdrH;
                    const banded = L.curBand && L.headerStyle !== 'none';
                    return mt + (banded ? 8.2 : 0) + hdrH;
                }
                function newTablePage() {
                    closePart(L.y);
                    L.addPage();
                    contTop = L.y;
                    L.y += drawHeader(L.y); // re-draw header
                }
                const onRow = typeof opts.onRow === 'function' ? opts.onRow : null;
                rows.forEach(function (cells, ri) {
                    let kind = 'body';
                    if (groupRows.indexOf(ri) !== -1) {
                        kind = cells.slice(1).every(function (c) { return cellText(c) === ''; }) ? 'group' : 'total';
                    }
                    let row = wrapRow(cells, kind);
                    let told = false;
                    function paintAt(r) {
                        const y0 = L.y;
                        const h = paintRow(r, y0);
                        if (onRow && !told) { told = true; onRow(ri, y0, h, L.pageNum); }
                        L.y += h;
                    }
                    // fresh: this page was just started for this row, so another
                    // new page can't give more room; split here instead.
                    let fresh = false;
                    for (let guard = 0; guard < 200; guard++) {
                        const need = rowHeight(row);
                        const avail = bottom - L.y;
                        if (need <= avail) { paintAt(row); return; }
                        const fullPage = bottom - contRowTop();
                        const fit = Math.floor((avail - padY * 2) / lineH);
                        if (!fresh && (need <= fullPage || fit < 3)) { newTablePage(); fresh = true; continue; }
                        if (fit < 1) { paintAt(row); return; } // no room even on a fresh page: never drop the row
                        paintAt({ kind: row.kind, segs: row.segs.map(function (sg) { return Object.assign({}, sg, { lines: sg.lines.slice(0, fit) }); }) });
                        row = { kind: row.kind, segs: row.segs.map(function (sg) { return Object.assign({}, sg, { lines: sg.lines.slice(fit) }); }) };
                        newTablePage();
                        fresh = true;
                    }
                    paintAt(row); // guard ran out: paint what is left rather than lose it
                });
                closePart(this.y);
                this.y += 3;
            },

            // Field grid (spec 4.3): rows of cells { label, value, span, bold }
            // over `cols` equal columns; label 7.5 pt muted on top, value 10 pt
            // ink below, wrapping. Outer frame 0.75 pt ink, inner lines 0.5 pt
            // rule. Empty values leave the cell blank. Starts at L.y (a top).
            // A row taller than the room left continues on the next page.
            fieldGrid: function (rows, cols) {
                const COL = cw / cols, PADX = 1.3, PADT = 0.9, PADB = 1.1, VLH = 4.4, LBLH = 3.0;
                const laid = rows.map(function (r) {
                    let x = 0;
                    return r.map(function (c) {
                        const w = COL * (c.span || 1);
                        L.setText(TEXT, 10, c.bold ? 'bold' : 'normal');
                        const v = c.value == null ? '' : String(c.value).trim();
                        const lines = v ? doc.splitTextToSize(pdfSafe(v), w - PADX * 2) : [];
                        const cell = { x: x, w: w, label: c.label, lines: lines, bold: !!c.bold };
                        x += w;
                        return cell;
                    });
                });
                const rowH = function (n) { return PADT + LBLH + Math.max(1, n) * VLH + PADB; };
                const total = laid.reduce(function (a, r) {
                    return a + rowH(Math.max.apply(null, r.map(function (c) { return c.lines.length; })));
                }, 0);
                // Move to a new page only when the whole grid would fit there
                if (this.y + total > ph - mb && total <= ph - mb - mt && this.y > mt + 0.01) this.addPage();
                let top = this.y;
                function closeFrame() {
                    doc.setDrawColor(TEXT[0], TEXT[1], TEXT[2]);
                    doc.setLineWidth(THEME.W_FRAME);
                    doc.rect(m, top, cw, L.y - top, 'S');
                }
                laid.forEach(function (cells) {
                    let from = 0, first = true;
                    const need = Math.max(1, Math.max.apply(null, cells.map(function (c) { return c.lines.length; })));
                    while (from < need || first) {
                        let fit = Math.floor((ph - mb - L.y - PADT - LBLH - PADB) / VLH);
                        if (fit < 1) {
                            closeFrame(); L.addPage(); top = L.y;
                            fit = Math.floor((ph - mb - L.y - PADT - LBLH - PADB) / VLH);
                        }
                        const n = Math.min(fit, need - from);
                        const h = rowH(n);
                        const y0 = L.y;
                        doc.setDrawColor(LINE[0], LINE[1], LINE[2]);
                        doc.setLineWidth(THEME.W_THIN);
                        if (y0 > top + 0.01) doc.line(m, y0, m + cw, y0);
                        cells.forEach(function (c, ci) {
                            if (ci > 0) {
                                doc.setDrawColor(LINE[0], LINE[1], LINE[2]);
                                doc.setLineWidth(THEME.W_THIN);
                                doc.line(m + c.x, y0, m + c.x, y0 + h);
                            }
                            L.setText(MUTED, 7.5, 'normal');
                            doc.text(pdfSafe((c.label || '') + (first ? '' : ' (cont.)')), m + c.x + PADX, y0 + PADT + 2.3);
                            L.setText(TEXT, 10, c.bold ? 'bold' : 'normal');
                            let ly = y0 + PADT + LBLH;
                            c.lines.slice(from, from + n).forEach(function (ln) { doc.text(ln, m + c.x + PADX, ly + VLH * 0.74); ly += VLH; });
                        });
                        L.y += h;
                        from += n;
                        first = false;
                    }
                });
                closeFrame();
            },
            // kv grid (spec 4.4): [label, value] pairs, two per row (label |
            // value | label | value); a value that needs more than one line
            // at half width gets a full row. Pairs with no value are left out.
            // Label cells 30 mm, bold 8.5 pt ink, no fill; values 10 pt ink.
            // Starts on the baseline L.y; leaves L.y on the next baseline.
            // A full row too tall for the room left continues on the next page.
            kvGrid: function (pairs) {
                const PADX = 1.3, PADT = 0.9, PADB = 1.1, VLH = 4.4, LLH = 3.8, LW = 30;
                const half = cw / 2;
                const list = pairs.filter(function (p) { return p[1] != null && String(p[1]).trim() !== ''; });
                if (!list.length) return;
                function measure(label, value, vw) {
                    L.setText(TEXT, 8.5, 'bold');
                    const ll = doc.splitTextToSize(pdfSafe(label), LW - PADX * 2);
                    const lc = doc.splitTextToSize(pdfSafe(label + ' (cont.)'), LW - PADX * 2);
                    L.setText(TEXT, 10, 'normal');
                    const vl = doc.splitTextToSize(pdfSafe(String(value).trim()), vw - PADX * 2);
                    return { label: ll, contLabel: lc, value: vl };
                }
                // Rows of cells; a cell is { label[], value[] }
                const rows = [];
                let pending = null;
                list.forEach(function (p) {
                    const m1 = measure(p[0], p[1], half - LW);
                    if (m1.value.length > 1 || m1.label.length > 2) {
                        if (pending) { rows.push([pending]); pending = null; }
                        rows.push([measure(p[0], p[1], cw - LW)]);
                        return;
                    }
                    if (pending) { rows.push([pending, m1]); pending = null; } else pending = m1;
                });
                if (pending) rows.push([pending]);
                // A lone pair in a row keeps its half-width layout (one line)
                let top = this.y - 3.4;   // the frame's top edge (y is a baseline)
                this.y = top;
                function closeFrame() {
                    doc.setDrawColor(TEXT[0], TEXT[1], TEXT[2]);
                    doc.setLineWidth(THEME.W_FRAME);
                    doc.rect(m, top, cw, L.y - top, 'S');
                }
                function newPage() {
                    closeFrame();
                    L.addPage();
                    L.y -= 3.4; top = L.y;
                }
                const heightOf = function (cells, vFrom, vN) {
                    return Math.max.apply(null, cells.map(function (c) {
                        const lab = vFrom ? c.contLabel.length : c.label.length;
                        return Math.max(lab * LLH + 0.6, (vN == null ? c.value.length : vN) * VLH);
                    })) + PADT + PADB;
                };
                rows.forEach(function (cells) {
                    const wide = cells.length === 1;
                    const need = cells[0].value.length;
                    let from = 0, first = true;
                    while (first || (wide && from < need)) {
                        let n = wide ? need - from : null;
                        let h = heightOf(cells, from, n);
                        if (L.y + h > ph - mb) {
                            // Split a tall full row; otherwise move it whole
                            const room = Math.floor((ph - mb - L.y - PADT - PADB) / VLH);
                            if (wide && room >= 2 && n > room) { n = room; h = heightOf(cells, from, n); }
                            else { newPage(); continue; }
                        }
                        const y0 = L.y;
                        doc.setDrawColor(LINE[0], LINE[1], LINE[2]);
                        doc.setLineWidth(THEME.W_THIN);
                        if (y0 > top + 0.01) doc.line(m, y0, m + cw, y0);
                        cells.forEach(function (c, ci) {
                            const x = m + (ci ? half : 0);
                            doc.setDrawColor(LINE[0], LINE[1], LINE[2]);
                            doc.setLineWidth(THEME.W_THIN);
                            doc.line(x + LW, y0, x + LW, y0 + h);
                            if (ci) doc.line(x, y0, x, y0 + h);
                            L.setText(TEXT, 8.5, 'bold');
                            const labs = first ? c.label : c.contLabel;
                            labs.forEach(function (ln, i) { doc.text(ln, x + PADX, y0 + PADT + 0.3 + LLH * 0.74 + i * LLH); });
                            L.setText(TEXT, 10, 'normal');
                            const vals = wide ? c.value.slice(from, from + n) : c.value;
                            vals.forEach(function (ln, i) { doc.text(ln, x + LW + PADX, y0 + PADT + VLH * 0.74 + i * VLH); });
                        });
                        L.y += h;
                        if (wide) from += n;
                        first = false;
                    }
                });
                closeFrame();
                this.y += 3.5 + 3.4;
            },

            // Image (Mini-Cog clock)
            image: function (dataUrl, width, height) {
                if (!dataUrl) return;
                const h = height || 60;
                const w = width || 60;
                this.pageBreakIfNeeded(h + 4);
                try {
                    doc.addImage(dataUrl, 'PNG', (pw - w) / 2, this.y, w, h);
                    this.y += h + 4;
                } catch (e) {
                    // bad data url, skip
                }
            },

            // ---- Prose (course-profile essay pages only) ----
            // Here L.y is the TOP of the next line (the form helpers above
            // treat it as a baseline); a line fits when y + lineH <= ph - mb.
            // opts on every prose helper: family ('times'), size (pt, 12),
            // style, color, lineH (mm, single spacing by default), after
            // (mm of space after the paragraph; the template's 8 pt,
            // PROSE_AFTER, unless said otherwise) and, on pHeading / pPara /
            // pBody, x (mm the whole block is indented from the margin).
            proseFont: function (opts, style) {
                opts = opts || {};
                this.setText(opts.color || PROSE_INK, opts.size || PROSE_PT, style || opts.style || 'normal', opts.family || 'times');
            },
            proseFits: function (h) { return this.y + h <= ph - mb + 0.01; },
            atPageTop: function () { return this.y <= mt + 0.01; },
            // Space after a paragraph (never at the top of a page; one that
            // runs past the bottom margin is absorbed by the next page break)
            proseAfter: function (opts) {
                const a = opts && opts.after != null ? opts.after : PROSE_AFTER;
                if (a > 0 && !this.atPageTop()) this.y += a;
            },
            // Greedy word wrap at the current font: the first line `w1` wide,
            // the rest `w2`. A word longer than a whole line (a URL or DOI)
            // breaks by character. Returns pdfSafe'd lines.
            // jsPDF's built-in Times widths are rounded (a/c/e 0.440 em where
            // the font has 0.444), so lines are measured against 99% of the
            // width to stay inside the margin in every viewer.
            wrapProse: function (text, w1, w2) {
                const words = pdfSafe(text).replace(/\s+/g, ' ').trim().split(' ');
                const out = [];
                let line = '';
                function width() { return (out.length ? w2 : w1) * 0.99; }
                function tw(s) { return doc.getTextWidth(s); }
                words.forEach(function (word) {
                    if (!word) return;
                    const cand = line ? line + ' ' + word : word;
                    if (tw(cand) <= width()) { line = cand; return; }
                    if (line) { out.push(line); line = ''; }
                    let rest = word;
                    while (rest.length > 1 && tw(rest) > width()) {
                        let n = 1;
                        while (n < rest.length - 1 && tw(rest.slice(0, n + 1)) <= width()) n++;
                        out.push(rest.slice(0, n));
                        rest = rest.slice(n);
                    }
                    line = rest;
                });
                if (line) out.push(line);
                return out;
            },
            // One line at the current prose font: align 'center' (in the
            // text column) or left at m + x. Advances y by lh.
            proseText: function (t, align, lh, x) {
                this.touch();
                const base = this.y + doc.getFontSize() * 25.4 / 72 * 0.85;
                if (align === 'center') doc.text(t, m + cw / 2, base, { align: 'center' });
                else doc.text(t, m + (x || 0), base);
                this.y += lh;
            },
            // Paragraph lines: line 0 at m + x0, the rest at m + x1 (marker =
            // list bullet/number, right-aligned just left of line 0). Starts
            // on a new page unless two lines (all, if fewer) fit here; then
            // breaks between lines.
            proseLines: function (lines, x0, x1, lh, marker) {
                const need = Math.min(lines.length, 2) * lh;
                if (!this.proseFits(need) && !this.atPageTop()) this.addPage();
                lines.forEach(function (ln, i) {
                    if (!L.proseFits(lh) && !L.atPageTop()) L.addPage();
                    if (i === 0 && marker) {
                        L.touch();
                        doc.text(marker, m + x0 - 1.5, L.y + doc.getFontSize() * 25.4 / 72 * 0.85, { align: 'right' });
                    }
                    L.proseText(ln, 'left', lh, i ? x1 : x0);
                });
            },
            // Plain line(s), wrapped, no indent (header lines, names, titles):
            // one paragraph
            pLine: function (text, opts) {
                opts = opts || {};
                const lh = opts.lineH || PROSE_LH;
                this.proseFont(opts);
                const lines = this.wrapProse(text, cw, cw);
                lines.forEach(function (ln) {
                    if (!L.proseFits(lh) && !L.atPageTop()) L.addPage();
                    L.proseText(ln, opts.align, lh, 0);
                });
                if (lines.length) this.proseAfter(opts);
            },
            // Heading (bold unless opts.bold === false), centred or flush
            // left (at m + opts.x). Keep-with-next: the heading, its space
            // after, opts.keep (default 2) lines of keepLineH and
            // opts.keepGaps (default 0) paragraph gaps between those lines
            // must fit, else it starts a new page.
            pHeading: function (text, opts) {
                opts = opts || {};
                const lh = opts.lineH || PROSE_LH;
                const x = opts.x || 0;
                const after = opts.after != null ? opts.after : PROSE_AFTER;
                const style = opts.bold === false ? (opts.style || 'normal') : 'bold';
                this.proseFont(opts, style);
                const lines = this.wrapProse(text, cw - x, cw - x);
                const keep = opts.keep == null ? 2 : opts.keep;
                const need = lines.length * lh + after + keep * (opts.keepLineH || lh) + (opts.keepGaps || 0) * PROSE_AFTER;
                if (!this.proseFits(need) && !this.atPageTop()) this.addPage();
                this.proseFont(opts, style);
                lines.forEach(function (ln) {
                    if (!L.proseFits(lh) && !L.atPageTop()) L.addPage();
                    L.proseText(ln, opts.align === 'center' ? 'center' : 'left', lh, x);
                });
                if (lines.length) this.proseAfter(opts);
            },
            // One paragraph with a first-line indent (opts.indent, 0.5"),
            // the whole block opts.x in from the margin
            pPara: function (text, opts) {
                opts = opts || {};
                const lh = opts.lineH || PROSE_LH;
                const x = opts.x || 0;
                const ind = opts.indent == null ? PROSE_INDENT : opts.indent;
                this.proseFont(opts);
                const lines = this.wrapProse(text, cw - x - ind, cw - x);
                if (!lines.length) return;
                this.proseLines(lines, x + ind, x, lh);
                this.proseAfter(opts);
            },
            // Student text: every non-empty line is a paragraph (first-line
            // indent, PROSE_AFTER below it, so blank lines between paragraphs
            // add nothing); "- ", "• ", "* ", "1." and "1)" lines are list
            // items (text at the paragraph indent, a 5 mm hanging indent for
            // the marker), with no space between items of one run and the
            // paragraph space after its last item (a blank line also ends
            // the run). opts.x indents the whole block. Empty →
            // opts.emptyText in muted italic.
            pBody: function (text, opts) {
                opts = opts || {};
                const lh = opts.lineH || PROSE_LH;
                const x = opts.x || 0;
                const ind = opts.indent == null ? PROSE_INDENT : opts.indent;
                const t = String(text == null || typeof text === 'object' ? '' : text)
                    .replace(/\r\n?/g, '\n').replace(/\t/g, ' ').trim();
                if (!t) {
                    if (opts.emptyText) this.pPara(opts.emptyText, { indent: ind, x: x, lineH: lh, after: opts.after, style: 'italic', color: MUTED });
                    return;
                }
                const listX = x + Math.max(ind, 5);
                const LIST_RE = [/^([-•*])\s+(\S.*)$/, /^(\d{1,3}[.)])\s+(\S.*)$/];
                function listItem(ln) { return LIST_RE[0].exec(ln) || LIST_RE[1].exec(ln); }
                // Non-empty lines, each with whether a blank line follows it
                const items = [];
                t.split('\n').forEach(function (raw) {
                    const ln = raw.trim();
                    if (!ln) { if (items.length) items[items.length - 1].blank = true; return; }
                    items.push({ ln: ln, li: listItem(ln), blank: false });
                });
                items.forEach(function (it, i) {
                    if (it.li) {
                        L.proseFont(opts);
                        const lines = L.wrapProse(it.li[2], cw - listX, cw - listX);
                        L.proseLines(lines, listX, listX, lh, /\d/.test(it.li[1]) ? it.li[1] : '•');
                        const next = items[i + 1];
                        if (!next || !next.li || it.blank) L.proseAfter(opts);
                    } else {
                        L.pPara(it.ln, { indent: ind, x: x, lineH: lh, after: opts.after, color: opts.color, style: opts.style });
                    }
                });
            },
            // Hanging indent (references): first line flush left, the rest
            // `indent` mm in. No space after unless opts.after says so (the
            // reference list is double spaced instead).
            pHanging: function (text, indent, opts) {
                opts = opts || {};
                const lh = opts.lineH || PROSE_LH;
                this.proseFont(opts);
                const lines = this.wrapProse(text, cw, cw - indent);
                if (!lines.length) return;
                this.proseLines(lines, 0, indent, lh);
                this.proseAfter({ after: opts.after || 0 });
            },

            spacer: function (amt) { this.y += amt || 4; }
        };
        return L;
    }

    // Course-profile essay pages: Times 12, single spaced (Word's 1.15 line
    // for Times) with the template's 8 pt after each paragraph, 0.5"
    // first-line indent, 1" margins, black text; the reference list double
    // spaced with no extra space.
    const PROSE_PT = 12;
    const PROSE_LH = PROSE_PT * 1.15 * 25.4 / 72;   // ≈ 4.87 mm
    const PROSE_LH2 = PROSE_PT * 2 * 25.4 / 72;     // ≈ 8.47 mm
    const PROSE_INDENT = 12.7;                      // 0.5"
    const PROSE_AFTER = 8 * 25.4 / 72;              // ≈ 2.82 mm: the template's 8 pt after each paragraph
    const PROSE_INK = [0, 0, 0];
    const ESSAY_MARGIN = 25.4;                      // 1"

    // ------------------------------------------------------------------
    // Title page / header
    // ------------------------------------------------------------------
    function drawCoverPage(L, packet) {
        const doc = L.doc;
        const info = (packet.state && packet.state.info) || {};
        const meta = packet.meta || {};
        const title = meta.title || packetFallbackTitle(packet);
        L.resident = info.res_initials || meta.residentInitials || '';

        // Masthead row: brand word left, document family right, juniper rule
        const b = 16.6;
        L.setText(L.ACCENT, 8, 'bold');
        doc.text('BendBSN', L.m, b);
        L.setText(L.MUTED, 8, 'normal');
        doc.text('Clinical Assessment Packet', L.m + L.cw, b, { align: 'right' });
        doc.setDrawColor(L.ACCENT[0], L.ACCENT[1], L.ACCENT[2]);
        doc.setLineWidth(THEME.W_MAST);
        doc.line(L.m, b + 1.1, L.m + L.cw, b + 1.1);
        let y = b + 1.1 + 5;

        // Title, then the packet's own title as the subtitle (2 lines max;
        // longer titles are cut short)
        L.setText(L.TEXT, 15, 'bold');
        doc.text('Clinical Assessment Packet', L.m, y + 4);
        y += 4;
        L.setText(L.MUTED, 9.5, 'normal');
        const titleLines = doc.splitTextToSize(pdfSafe(title), L.cw);
        y += 1 + 3.4;
        doc.text(titleLines[0] || '', L.m, y);
        if (titleLines[1]) {
            let second = titleLines[1];
            if (titleLines.length > 2) {
                while (second.length > 1 && doc.getTextWidth(second + '...') > L.cw) second = second.slice(0, -1);
                second += '...';
            }
            y += 4.2;
            doc.text(second, L.m, y);
        }
        L.y = y + 3.5 + 1;

        // Field grid, 3 x 2. These cells print even when empty: the packet
        // has these fields.
        const courseSite = dotJoin([info.course || meta.course || '', info.site || meta.site || '']);
        L.fieldGrid([
            [{ label: 'Student', value: info.student_name || '', bold: true },
             { label: 'Date', value: fmtDate(info.date || meta.date || '') },
             { label: 'Course / Site', value: courseSite }],
            [{ label: 'Instructor', value: info.instructor || '' },
             { label: PersonCap() + ' code', value: info.res_initials || meta.residentInitials || '', span: 2 }]
        ], 3);
        L.y += 3;
    }

    function packetFallbackTitle(p) {
        const meta = p.meta || {};
        const parts = [];
        if (meta.residentInitials) parts.push(meta.residentInitials);
        if (meta.date) parts.push(meta.date);
        if (meta.site) parts.push(meta.site);
        return parts.join(' · ') || 'Untitled packet';
    }

    // ------------------------------------------------------------------
    // Per-module PDF renderers
    // ------------------------------------------------------------------
    const R_PDF = {};

    // info.sex as printed: 'Female' / 'Male' (any spelling patientSex()
    // reads), other text as typed, '' when not set (the line is skipped)
    function sexText(v) {
        const sx = (CAP && typeof CAP.patientSex === 'function') ? CAP.patientSex({ sex: v }) : '';
        if (sx) return sx === 'female' ? 'Female' : 'Male';
        return v == null || typeof v === 'object' ? '' : String(v).trim();
    }

    R_PDF.info = function (L, s, ctx) {
        // Student, Date, Course, Site, Instructor and Patient code are
        // already in the cover box printed directly above — only add the rest.
        // A course-profile PDF has no cover (ctx.profile; ctx.meta = the
        // packet's meta), so there they print here, as the cover box would.
        const full = !!(ctx && ctx.profile);
        const meta = (ctx && ctx.meta) || {};
        // A band, then kv grids (empty fields are left out, as before)
        L.h1('Patient Info');
        const top = [];
        if (full) {
            top.push(['Student', s.student_name], ['Date', fmtDate(s.date || meta.date)], ['Course', s.course || meta.course],
                ['Site', s.site || meta.site], ['Instructor', s.instructor]);
        }
        top.push(['Shift', s.shift]);
        L.kvGrid(top);
        L.spacer(1);
        L.h3(PersonCap());
        L.y += 1.5;
        const who = [];
        if (full) who.push(['Code', s.res_initials || meta.residentInitials]);
        // No DOB or room (de-identified); ages over 89 print as 90+
        const ageN = parseFloat(s.res_age);
        who.push(['Age', ageN >= 90 ? '90+' : s.res_age], ['Sex', sexText(s.sex)],
            ['Attending Physician', s.res_physician], ['Primary Diagnosis', s.res_dx]);
        L.kvGrid(who);
    };

    // TABLE 1 / TABLE 2 — all 12 rows as a 3-column grid, blanks included.
    // ctx (3rd arg) is set for the Day 2 instance (omega2). Day 2 with the
    // "No change … from Day 1" box ticked (omega2.noChange) says so under
    // the heading, and prints the grid only when a row has text.
    R_PDF.omega = function (L, s, ctx) {
        ctx = ctx || {};
        L.h1(ctx.day ? 'OMEGA-7 Assessment — Day ' + ctx.day + ' (Disregard for Five-Week Courses)' : 'OMEGA-7 Assessment');
        s = s || {};
        const rows = FORM.OMEGA_ROWS.map(function (r) {
            const v = s[r.key];
            return [r.letter, r.label, v == null ? '' : String(v)];
        });
        if (ctx.day && (s.noChange === true || s.noChange === 'true')) {
            L.para('No change in assessment/condition from Day 1.', { style: 'bold' });
            if (!rows.some(function (r) { return r[2].trim() !== ''; })) return;
            L.spacer(1);
        }
        L.table(null, rows, scaleRow([10, 28, 136], L.cw), { minRowH: 12, boldCols: [0, 1] });
    };

    // TABLE 4 — the Word column titles, with its captions as a second header
    // row. Blank rows print (padded to at least 3) so the grid is visible.
    R_PDF.meds = function (L, s) {
        L.h1('Medications');
        const COLS = FORM.MED_COLUMNS;
        // RTDB may hand the rows back as an integer-keyed object
        const src = Array.isArray(s.rows) ? s.rows
            : (s.rows && typeof s.rows === 'object'
                ? Object.keys(s.rows).sort(function (a, b) { return Number(a) - Number(b); }).map(function (k) { return s.rows[k]; })
                : []);
        const rows = src.filter(function (r) {
            return r && COLS.some(function (c) { return r[c.key] != null && String(r[c.key]).trim() !== ''; });
        });
        const tableRows = rows.map(function (r) {
            return COLS.map(function (c) { return r[c.key] == null ? '' : String(r[c.key]); });
        });
        while (tableRows.length < 3) tableRows.push(COLS.map(function () { return ''; }));
        const headers = COLS.map(function (c) { return c.title; });
        const captions = COLS.map(function (c) { return c.caption; });
        // Nursing Implications gets the most room (patient-specific detail)
        L.table(headers, tableRows, scaleRow([30, 15, 28, 27, 29, 40], L.cw), { subHeaders: captions, minRowH: 12, vrules: true });
    };

    function scaleRow(widths, cw) {
        const sum = widths.reduce(function (a, b) { return a + b; }, 0);
        return widths.map(function (w) { return w * cw / sum; });
    }

    // Date input values (YYYY-MM-DD) print as MM/DD/YYYY, or M/D/YY for the
    // narrow Braden columns (a 4-digit year does not fit there); anything
    // else prints as typed.
    function pdfDate(v, short) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v == null ? '' : v));
        if (!m) return String(v == null ? '' : v);
        return short ? (+m[2]) + '/' + (+m[3]) + '/' + m[1].slice(2) : m[2] + '/' + m[3] + '/' + m[1];
    }
    function personText(t) { return PERSON === 'patient' ? t : String(t).replace(/\bpatient\b/g, PERSON); }

    // Morse Fall Scale — the Word grid: one row per option, the three dated
    // columns marked with the option picked, then Total and Signature & Status.
    // Old single-score packets are read through CAP_MODULES.readMorse().
    R_PDF.morse = function (L, s) {
        const M = FORM.MORSE;
        L.h1(M.TITLE);
        L.para(M.INTRO, { size: 9 });
        const view = CAP.readMorse(s);
        const cols = M.COLS.map(function (c) { return view.cols[c.key]; });
        const rows = [];
        function mark(col, v, o) { return col.choices[v.id] === o.val ? L.cb(true) + ' ' + o.val : ''; }
        M.VARS.forEach(function (v) {
            if (v.stacked) {
                // One row, one line per option (No / Yes), marks on the matching line
                rows.push([v.name,
                    v.opts.map(function (o) { return o.label; }).join('\n'),
                    v.opts.map(function (o) { return String(o.val); }).join('\n')
                ].concat(cols.map(function (col) {
                    return v.opts.map(function (o) { return mark(col, v, o); }).join('\n');
                })));
                return;
            }
            v.opts.forEach(function (o, oi) {
                rows.push([oi === 0 ? v.name : '', o.label, String(o.val)].concat(cols.map(function (col) { return mark(col, v, o); })));
            });
        });
        rows.push(['Total', '', ''].concat(cols.map(function (col) {
            // A partial sum is not a score: incomplete prints its label only
            const sc = CAP.scoreMorse(col.choices);
            return sc.complete ? sc.total + '\n' + sc.label : sc.label;
        })));
        rows.push([M.SIGNATURE, '', ''].concat(cols.map(function (col) { return col.signature || ''; })));
        L.table(['Variables', '', 'Score'].concat(M.COLS.map(function (c) { return c.label; })), rows,
            scaleRow([26, 44, 12, 32, 32, 32], L.cw),
            { subHeaders: ['Date', '', ''].concat(cols.map(function (col) { return pdfDate(col.date); })), boldCols: [0], vrules: true });
        L.spacer(2);
        L.para(M.HOWTO, { size: 9 });
        L.table(['Morse Fall Score', ''], M.BANDS.map(function (b) { return [b.label, b.range]; }), [40, 32], { boldCols: [0] });
    };

    // Braden Scale (TABLE 5) on a landscape page: the full descriptor grid,
    // one score column per assessment (1–4) with its date, the TOTAL SCORE
    // row, then the ASSESS | DATE | EVALUATOR SIGNATURE/TITLE table.
    // Old single-assessment packets are read through readBraden() as Assess 1.
    R_PDF.braden = function (L, s) {
        const B = FORM.BRADEN;
        L.h1(B.TITLE);
        const view = CAP.readBraden(s);
        const cols = B.COLS.map(function (c) { return view.cols[c.key]; });
        L.para(B.LEGEND, { size: 8.5, style: 'bold' });
        const rows = B.FACTORS.map(function (f) {
            const head = f.name.toUpperCase() + (f.defn ? '\n' + f.defn : '') + (f.footnotes ? '\n' + B.FOOTNOTES.join('\n') : '');
            const descs = [0, 1, 2, 3].map(function (i) {
                const o = f.opts[i];
                return o ? o.val + '. ' + o.title + ' – ' + o.desc : '';
            });
            return [head].concat(descs, cols.map(function (col) {
                const x = col.choices[f.id];
                return x == null ? '' : String(x);
            }));
        });
        rows.push(['TOTAL SCORE', B.HIGH_RISK, '', '', ''].concat(cols.map(function (col) {
            const sc = CAP.scoreBraden(col.choices);
            // Too narrow for a label: the line under the table says Incomplete (n/6)
            return sc.complete ? String(sc.total) : (sc.n ? '—' : '');
        })));
        L.table(['RISK FACTOR', 'SCORE/DESCRIPTION', '', '', ''].concat(B.COLS.map(function (c) { return c.num; })), rows,
            scaleRow([26, 41, 41, 41, 41, 15, 15, 15, 15], L.cw),
            { subHeaders: ['DATE OF ASSESS', '', '', '', ''].concat(cols.map(function (col) { return pdfDate(col.date, true); })),
              fontSize: 7.5, minRowH: 10, vrules: true });
        // Band per assessment (not on the paper form, which leaves it to the grader)
        L.spacer(2);
        L.para(B.COLS.map(function (c, i) {
            const sc = CAP.scoreBraden(cols[i].choices);
            return 'Assess ' + c.num + ': ' + (sc.complete ? 'Total ' + sc.total + ' — ' + sc.label : sc.label);
        }).join('   ·   '), { size: 8.5, style: 'bold' });
        L.table(['ASSESS', 'DATE', B.EVALUATOR.toUpperCase(), 'ASSESS.', 'DATE', B.EVALUATOR.toUpperCase()], [
            ['1', pdfDate(cols[0].date), cols[0].evaluator, '3', pdfDate(cols[2].date), cols[2].evaluator],
            ['2', pdfDate(cols[1].date), cols[1].evaluator, '4', pdfDate(cols[3].date), cols[3].evaluator]
        ], scaleRow([18, 24, 80, 18, 24, 80], L.cw), { minRowH: 9, vrules: true });
        L.para(B.COPYRIGHT, { size: 7.5, style: 'italic', color: L.MUTED });
    };
    R_PDF.braden.orientation = 'landscape';

    // Mini-Cog — every line of the Patient Cognitive Assessment Form, the
    // words remembered as checkboxes, and each score (or '—').
    // minicog.status 'practice' (done with a fellow nursing student because
    // it could not or should not be done with the patient) prints that and
    // the student's reason under the title, ahead of the clock and scores;
    // 'patient' or no status prints as before.
    R_PDF.minicog = function (L, s) {
        const MC = FORM.MINICOG;
        const v = CAP.readMinicog(s);
        L.h1(MC.TITLE);
        if (s && s.status === 'practice') {
            const reason = s.reason == null || typeof s.reason === 'object' ? '' : String(s.reason).trim();
            L.para(personText('Not performed with the patient.'), { style: 'bold' });
            L.inlineKv('Reason', reason || '(not given)');
            L.para('Scores below are from a practice administration with a fellow nursing student.', { size: 9, style: 'italic' });
            L.spacer(1);
        }
        MC.STEPS.forEach(function (t, i) { L.para((i + 1) + '. ' + personText(t), { size: 9 }); });
        L.h3('Clock Drawing');
        if (s.clockPng) L.image(s.clockPng, 70, 70);
        else {
            // No drawing saved: leave a 70 x 70 mm space with a circle guide,
            // like the paper form, so the clock can be drawn by hand.
            L.para('(no clock drawing attached — draw the clock in the space below)', { size: 8, color: L.MUTED, style: 'italic' });
            L.pageBreakIfNeeded(74);
            const bx = (L.pw - 70) / 2;
            L.doc.setDrawColor(L.LINE[0], L.LINE[1], L.LINE[2]);
            L.doc.setLineWidth(THEME.W_THIN);
            L.doc.rect(bx, L.y, 70, 70, 'S');
            L.doc.setLineWidth(0.3);
            L.doc.circle(bx + 35, L.y + 35, 30, 'S');
            L.y += 74;
        }
        L.spacer(2);
        L.label('Scoring');
        L.para('1. ' + MC.SCORE_WORDS, { size: 9 });
        L.inlineKv('Words remembered', MC.WORDS.map(function (w) { return L.cb(v.words[w.key]) + ' ' + w.label; }).join('     '));
        if (!(s.words && typeof s.words === 'object') && v.recall != null) {
            L.para('(Which words were remembered was not recorded; the score was entered as a number.)', { size: 8, color: L.MUTED, style: 'italic' });
        }
        L.inlineKv(MC.RECALL_LABEL, v.recall == null ? '—' : String(v.recall));
        L.spacer(1);
        L.para('2. ' + MC.SCORE_CLOCK, { size: 9 });
        L.inlineKv(MC.CLOCK_LABEL, v.clock == null ? '—' : String(v.clock));
        L.spacer(1);
        let total = '—';
        if (v.recall != null && v.clock != null) total = v.total + ' — ' + v.label;
        else if (v.total != null) total = v.total + ' (incomplete — ' + (v.recall == null ? 'word recall' : 'clock drawing') + ' not scored)';
        L.inlineKv(MC.TOTAL_LABEL, total);
        if (s.notes) { L.spacer(2); L.fieldBlock('Additional Notes', s.notes); } L.para('Mini-Cog © S. Borson. All rights reserved.', { size: 7.5, style: 'italic', color: L.MUTED });
    };

    R_PDF.behavior = function (L, s) {
        L.h1('Behavioral Assessment (ABC)');
        const events = (s.events || []).filter(function (e) {
            return e && (e.behavior || e.ant_going_on || e.cons_interaction || e.interventions);
        });
        if (!events.length) { L.para('(no events logged)', { color: L.MUTED, style: 'italic' }); return; }
        events.forEach(function (e, i) {
            L.h2('Event ' + (i + 1));
            if (e.date || e.time || e.location) {
                L.inlineKv('When', [e.date, e.time].filter(Boolean).join(' '));
                if (e.location) L.inlineKv('Where', e.location);
            }
            L.fieldBlock('B — Behavior', e.behavior);
            if (e.duration) L.inlineKv('Duration', e.duration);
            L.fieldBlock('A — Antecedent: what was going on', e.ant_going_on);
            L.fieldBlock('A — Antecedent: what else', e.ant_what_else);
            L.fieldBlock('C — Consequence: interaction', e.cons_interaction);
            L.fieldBlock('C — Consequence: what else', e.cons_what_else);
            L.fieldBlock('Interventions', e.interventions);
            L.fieldBlock('Effect', e.effect);
            L.divider();
        });
    };

    // TABLE 6 — the Word form's 7 rows (prompt | step | answer), every prompt
    // printed, blank answers left as an empty cell. Old 6-box packets are
    // read through CAP_MODULES.readNcsbn().
    R_PDF.ncsbn = function (L, s) {
        L.h1('Six Steps of the NCSBN Clinical Judgment Model');
        const boxes = (CAP && CAP.readNcsbn) ? CAP.readNcsbn(s) : {};
        // An old 6-box packet answered both Step 3 prompts (and both Evaluate
        // prompts) in one box, which readNcsbn() puts in the first row of each
        // pair. Say so in the second row instead of printing it blank.
        const oldShape = !(s && s._schema >= 3) && !(s && s.boxes && typeof s.boxes === 'object') &&
            !!(s && s.steps && typeof s.steps === 'object');
        if (oldShape) {
            [['s3a', 's3b'], ['s6a', 's6b']].forEach(function (p) {
                if (String(boxes[p[0]] || '').trim() && !String(boxes[p[1]] || '').trim()) {
                    boxes[p[1]] = '(answered together with the row above)';
                }
            });
        }
        const rows = FORM.NCSBN_ROWS.map(function (r) {
            return [r.prompt, r.step, boxes[r.key] || ''];
        });
        L.table(null, rows, scaleRow([34, 18, 48], L.cw), { minRowH: 22, boldCols: [1] });
    };

    R_PDF.progressNotes = function (L, s) {
        L.h1('Nurses Progress Notes');
        const notes = (s.notes || []).filter(function (n) {
            return n && (n.d || n.a || n.r || n.p || n.narrative || n.s || n.o || n.i || n.e);
        });
        if (!notes.length) { L.para('(no notes)', { color: L.MUTED, style: 'italic' }); return; }
        notes.forEach(function (n, idx) {
            L.h2('Note ' + (idx + 1) + ' — ' + (n.format || 'DARP'));
            if (n.date || n.time || n.focus) {
                const line = [n.date, n.time, n.focus].filter(Boolean).join(' · ');
                L.para(line, { size: 9, style: 'italic', color: L.MUTED });
            }
            const fmt = n.format || 'DARP';
            const fields = ({
                'DAR':       [['d','Data'],['a','Action'],['r','Response']],
                'DARP':      [['d','Data'],['a','Action'],['r','Response'],['p','Plan']],
                'Narrative': [['narrative','Narrative']],
                'SOAP':      [['s','Subjective'],['o','Objective'],['a','Assessment'],['p','Plan']],
                'PIE':       [['p','Problem'],['i','Intervention'],['e','Evaluation']],
                'SOAPIE':    [['s','Subjective'],['o','Objective'],['a','Assessment'],['p','Plan'],['i','Intervention'],['e','Evaluation']]
            })[fmt] || [];
            fields.forEach(function (f) { L.fieldBlock(f[1], n[f[0]]); });
            L.divider();
        });
    };

    R_PDF.carePlan = function (L, s) {
        L.h1('Nursing Care Plan');
        L.fieldBlock('OMEGA-7 / Assessment Finding', s.finding);
        L.fieldBlock('Nursing Diagnostic Statement', s.dx);
        if (s.st_goal || s.st_assess_intervention || s.st_do_intervention || s.st_teach_intervention) {
            L.h2('Short-Term Goal');
            L.fieldBlock('Goal', s.st_goal);
            L.h3('Assess'); L.fieldBlock('Intervention', s.st_assess_intervention); L.fieldBlock('Rationale', s.st_assess_rationale);
            L.h3('Do');     L.fieldBlock('Intervention', s.st_do_intervention);     L.fieldBlock('Rationale', s.st_do_rationale);
            L.h3('Teach');  L.fieldBlock('Intervention', s.st_teach_intervention);  L.fieldBlock('Rationale', s.st_teach_rationale);
        }
        if (s.lt_goal || s.lt_assess_intervention || s.lt_do_intervention || s.lt_teach_intervention) {
            L.h2('Long-Term Goal');
            L.fieldBlock('Goal', s.lt_goal);
            L.h3('Assess'); L.fieldBlock('Intervention', s.lt_assess_intervention); L.fieldBlock('Rationale', s.lt_assess_rationale);
            L.h3('Do');     L.fieldBlock('Intervention', s.lt_do_intervention);     L.fieldBlock('Rationale', s.lt_do_rationale);
            L.h3('Teach');  L.fieldBlock('Intervention', s.lt_teach_intervention);  L.fieldBlock('Rationale', s.lt_teach_rationale);
        }
        L.fieldBlock('Summary of Care', s.summary);
        // Schema 7 (fieldBlock skips it when empty, so older packets print as before)
        L.fieldBlock('Discharge Plan', s.discharge);
    };

    // ---------- CONCEPT MAP ESSAY (FORM.ESSAY) ----------
    // Plain packet style: one heading per template section (with the
    // diagnosis name when given), then each part the student wrote. Empty
    // parts print nothing; an essay with nothing written gets the generic
    // "(left blank)" stub from generate().
    R_PDF.essay = function (L, s) {
        const E = FORM.ESSAY || { SECTIONS: [] };
        function txt(k) { return s[k] == null ? '' : String(s[k]); }
        L.h1('Concept Map Essay');
        E.SECTIONS.forEach(function (sec, i) {
            const name = sec.nameKey ? txt(sec.nameKey).replace(/\s+/g, ' ').trim() : '';
            if (i) L.spacer(2);
            L.h2(sec.title + (name ? ': ' + name : ''));
            sec.fields.forEach(function (f) {
                if (!txt(f.key).trim()) return;
                L.h3(f.head);
                L.para(txt(f.key));
            });
        });
    };

    R_PDF.sbar = function (L, s) {
        L.h1('SBAR Report Sheet');
        L.h2('S — Situation');
        L.fieldBlock('Situation of concern', s.situation);

        L.h2('B — Background');
        L.fieldBlock('Brief History', s.background);
        if (s.allergies) L.inlineKv('Allergies', s.allergies);
        if (s.code) L.inlineKv('Code Status', s.code);

        L.h2('A — Assessment');
        const vitals = [s.bp && 'BP ' + s.bp, s.hr && 'HR ' + s.hr, s.rr && 'RR ' + s.rr,
                        s.temp && 'T ' + s.temp, s.spo2 && 'SpO₂ ' + s.spo2].filter(Boolean).join(' · ');
        if (vitals) L.inlineKv('Vitals', vitals);
        if (s.o2) L.inlineKv('O₂ Requirements', s.o2);
        if (s.nausea) L.inlineKv('Nausea', s.nausea);
        if (s.pain_level) L.inlineKv('Pain', s.pain_level + '/10' + (s.pain_location ? ' at ' + s.pain_location : '') + (s.pain_description ? ' — ' + s.pain_description : ''));
        if (s.iv) L.inlineKv('IV Access', s.iv);
        if (s.fluids) L.inlineKv('Fluids', s.fluids);
        L.fieldBlock('Procedures / Scans', s.procedures);
        L.fieldBlock('Labs & Results', s.labs);
        if (s.ambulatory) L.inlineKv('Ambulatory', s.ambulatory);
        if (s.fall_risk) L.inlineKv('Fall Risk', s.fall_risk);
        if (s.loc) L.inlineKv('LOC', s.loc);
        L.fieldBlock('Wounds / Drains / Ostomies', s.wounds);
        L.fieldBlock('Other Assessments', s.other);
        L.fieldBlock('Interventions Implemented', s.interventions);

        L.h2('R — Recommendations');
        L.fieldBlock('Recommended Action', s.recommendation);
        L.fieldBlock('Other / Orders Received', s.orders);
    };

    R_PDF.notes = function (L, s) {
        L.h1('General Notes');
        L.para(s.text || '(none)', { size: 10, color: s.text ? L.TEXT : L.MUTED });
    };

    // ------------------------------------------------------------------
    // HEAD-TO-TOE (FORM.H2T) — every item of the Word form, region by region
    // in its two-column layout (General | Upper Extremities, Head | Lower
    // Extremities, …): checkboxes as [x]/[ ], blanks as a drawn line. A row
    // whose two regions don't fit side by side on a page (long answers)
    // prints them one after the other, full width, breaking across pages.
    // Old packets' free-text systems print as "Previous notes" in the
    // matching region (CAP_MODULES.readHeadToToe).
    // ------------------------------------------------------------------
    const H2T_FS = 8.5;     // item text size (pt)
    const H2T_LH = 3.8;     // line advance (mm)
    const H2T_BASE = 2.9;   // baseline offset from the line top (mm)

    // Body diagram as vector outlines (same shapes as the editor's SVG).
    // Returns the height used; draws only when `draw` is true.
    function drawBodyDiagram(L, x, y, w, markers, draw) {
        const doc = L.doc;
        const B = (FORM.H2T && FORM.H2T.BODY) || { VIEWS: [], VIEW_BY_KEY: {} };
        const vw = Math.min(28, w * 0.36);          // front/back figure width (mm)
        const vh = vw * 2.16;
        const sq = Math.min(26, w * 0.34);          // head / feet box (mm)
        const gap = Math.min(10, w * 0.12);
        const lblH = 4;
        const cx = x + w / 2;
        const pos = {
            front: { x: cx - gap / 2 - vw, y: y, s: vw / 100 },
            back:  { x: cx + gap / 2,      y: y, s: vw / 100 },
            head:  { x: cx - gap / 2 - sq, y: y + vh + lblH + 2, s: sq / 100 },
            feet:  { x: cx + gap / 2,      y: y + vh + lblH + 2, s: sq / 100 }
        };
        const h = vh + lblH + 2 + sq + lblH;
        if (!draw) return h;
        doc.setDrawColor(L.MUTED[0], L.MUTED[1], L.MUTED[2]);
        doc.setLineWidth(0.25);
        B.VIEWS.forEach(function (v) {
            doc.setDrawColor(L.MUTED[0], L.MUTED[1], L.MUTED[2]);
            doc.setLineWidth(0.25);
            const o = pos[v.key];
            if (!o) return;
            function X(px) { return o.x + px * o.s; }
            function Y(py) { return o.y + py * o.s; }
            v.shapes.forEach(function (sh) {
                if (sh.e) {
                    doc.ellipse(X(sh.e[0]), Y(sh.e[1]), Math.max(0.2, sh.e[2] * o.s), Math.max(0.2, sh.e[3] * o.s), 'S');
                } else if (sh.l) {
                    for (let i = 1; i < sh.l.length; i++) doc.line(X(sh.l[i - 1][0]), Y(sh.l[i - 1][1]), X(sh.l[i][0]), Y(sh.l[i][1]));
                } else if (sh.p && CAP.bodyCurves) {
                    // jsPDF lines(): each Bézier segment relative to the previous end point
                    let px = X(sh.p[0][0]), py = Y(sh.p[0][1]);
                    const segs = CAP.bodyCurves(sh.p, sh.closed).map(function (sg) {
                        const seg = [X(sg.c1[0]) - px, Y(sg.c1[1]) - py, X(sg.c2[0]) - px, Y(sg.c2[1]) - py, X(sg.p[0]) - px, Y(sg.p[1]) - py];
                        px = X(sg.p[0]); py = Y(sg.p[1]);
                        return seg;
                    });
                    doc.lines(segs, X(sh.p[0][0]), Y(sh.p[0][1]), [1, 1], 'S', !!sh.closed);
                }
            });
            L.setText(L.MUTED, 7.5, 'normal');
            doc.text(pdfSafe(v.label), X(v.w / 2), Y(v.h) + 3.5, { align: 'center' });
            if (v.sides) {
                doc.text(v.sides[0], X(0), Y(62));
                doc.text(v.sides[1], X(v.w), Y(62), { align: 'right' });
            }
        });
        // Numbered markers
        markers.forEach(function (m, i) {
            const v = B.VIEW_BY_KEY[m.view];
            const o = pos[m.view];
            if (!v || !o || m.x == null || m.y == null) return; // listed only, not placed
            const mx = o.x + m.x * v.w * o.s, my = o.y + m.y * v.h * o.s;
            doc.setFillColor(L.TEXT[0], L.TEXT[1], L.TEXT[2]);
            doc.setDrawColor(255, 255, 255);
            doc.setLineWidth(0.2);
            doc.circle(mx, my, 1.9, 'FD');
            L.setText([255, 255, 255], i + 1 > 9 ? 5 : 6, 'bold');
            doc.text(String(i + 1), mx, my + 0.75, { align: 'center' });
        });
        return h;
    }

    // One region at (x, w). mode: 'measure' (height only), 'draw' (at L.y,
    // no page breaks — the caller made room) or 'flow' (from L.y, breaking
    // pages as needed; leaves L.y below the region). Returns the height.
    function h2tRegion(L, region, view, x, w, mode) {
        const doc = L.doc;
        const draw = mode !== 'measure';
        const vals = view.values;
        let y = L.y;
        const y0 = y;
        function room(hh) {
            if (mode === 'flow' && y + hh > L.ph - 18) { L.addPage(); y = L.y; }
        }
        function font(style, rgb, size) { L.setText(rgb || L.TEXT, size || H2T_FS, style || 'normal'); }
        // quiet = measuring a grid row inside a drawing pass: advance y only
        let quiet = false;
        function tw(t) { return doc.getTextWidth(pdfSafe(t)); }
        function put(t, tx, ty, opt) { if (draw && !quiet) doc.text(pdfSafe(t), tx, ty, opt); }
        function blank(x1, x2, base) {
            if (!draw || quiet || x2 - x1 < 2) return;
            doc.setDrawColor(L.LINE[0], L.LINE[1], L.LINE[2]);
            doc.setLineWidth(THEME.W_THIN);
            doc.line(x1, base + 0.8, x2, base + 0.8);
        }
        // Label + value (wrapped) or a blank line. breakable = may page-break
        // between its lines (flow mode); grid cells pass false.
        function textItem(label, value, xL, wL, breakable) {
            const v = value == null ? '' : String(value);
            font('bold');
            const lw = label ? tw(label) + 2 : 0;
            const below = !!label && (wL - lw) < wL * 0.4;
            font('normal');
            const valW = below ? wL - 3 : wL - lw;
            const lines = v.trim() ? doc.splitTextToSize(pdfSafe(v), valW) : [];
            if (breakable) room(H2T_LH);
            if (label) { font('bold'); put(label, xL, y + H2T_BASE); }
            if (!lines.length) {
                blank(xL + (below ? 3 : lw), xL + wL, below ? y + H2T_LH + H2T_BASE : y + H2T_BASE);
                y += below ? H2T_LH * 2 : H2T_LH;
            } else {
                if (below) y += H2T_LH;
                lines.forEach(function (ln, i) {
                    if (i > 0 || below) { if (breakable) room(H2T_LH); }
                    font('normal');
                    put(ln, below ? xL + 3 : xL + lw, y + H2T_BASE);
                    y += H2T_LH;
                });
            }
            y += 0.7;
        }
        // Label then the options, each a drawn checkbox (spec 9) and its
        // text, wrapping; ticked ones bold. Measured as the '[x] ' token.
        function checksItem(it, xL, wL) {
            const v = vals[it.id];
            font('bold');
            let lw = it.label ? tw(it.label) + 2 : 0;
            room(H2T_LH);
            if (it.label) put(it.label, xL, y + H2T_BASE);
            if (lw > wL * 0.45) { y += H2T_LH; room(H2T_LH); lw = 3; }
            const start = xL + lw;
            let cx = start;
            it.opts.forEach(function (o) {
                const on = it.single ? v === o.key : !!(v && v[o.key]);
                const tok = L.cb(on) + ' ' + o.label;
                font(on ? 'bold' : 'normal', L.TEXT);
                const t = tw(tok);
                if (cx > start && cx + t > xL + wL) { y += H2T_LH; room(H2T_LH); cx = start; }
                if (draw && !quiet) {
                    const bw = tw(L.cb(on) + ' ');
                    L.checkbox(cx, y + H2T_BASE, on, H2T_FS);
                    put(o.label, cx + bw, y + H2T_BASE);
                }
                cx += t + 3.5;
            });
            y += H2T_LH + 0.7;
        }
        // A row of short fields (Vitals). Falls back to one field per line
        // when an answer is too long to sit in the row.
        function inlineItem(it, xL, wL) {
            const fields = it.fields.map(function (f) {
                if (f.ids) {
                    const a = String(vals[f.ids[0]] || '').trim(), b = String(vals[f.ids[1]] || '').trim();
                    return { label: f.label, value: (a || b) ? (a || '___') + ' ' + (f.sep || '/') + ' ' + (b || '___') : '', split: true, sep: f.sep || '/' };
                }
                return { label: f.label, value: String(vals[f.id] || '').trim() };
            });
            font('normal');
            const tooLong = fields.some(function (f) { return f.value && tw(f.value) > wL * 0.5; });
            if (tooLong) {
                if (it.label) { room(H2T_LH); font('bold'); put(it.label, xL, y + H2T_BASE); y += H2T_LH; }
                fields.forEach(function (f) { textItem(f.label, f.value, xL + 3, wL - 3, true); });
                return;
            }
            room(H2T_LH);
            font('bold');
            const lw = it.label ? tw(it.label) + 2 : 0;
            if (it.label) put(it.label, xL, y + H2T_BASE);
            const start = xL + lw;
            let cx = start;
            fields.forEach(function (f) {
                font('bold');
                const flw = tw(f.label) + 1.5;
                font('normal');
                const blankW = f.split ? 17 : 12;
                const t = flw + (f.value ? tw(f.value) : blankW);
                if (cx > start && cx + t > xL + wL) { y += H2T_LH; room(H2T_LH); cx = start; }
                font('bold');
                put(f.label, cx, y + H2T_BASE);
                font('normal');
                if (f.value) put(f.value, cx + flw, y + H2T_BASE);
                else if (f.split) {
                    blank(cx + flw, cx + flw + 7, y + H2T_BASE);
                    put(f.sep, cx + flw + 8, y + H2T_BASE);
                    blank(cx + flw + 10, cx + flw + 17, y + H2T_BASE);
                } else blank(cx + flw, cx + flw + blankW, y + H2T_BASE);
                cx += t + 4;
            });
            y += H2T_LH + 0.7;
        }
        function groupLabel(label, xL) {
            room(H2T_LH);
            font('bold');
            put(label, xL, y + H2T_BASE);
            y += H2T_LH;
        }
        function item(it, xL, wL) {
            const ind = it.sub ? 4 : 0;
            if (it.type === 'text') textItem(it.label, vals[it.id], xL + ind, wL - ind, true);
            else if (it.type === 'checks') checksItem(it, xL + ind, wL - ind);
            else if (it.type === 'inline') inlineItem(it, xL, wL);
            else if (it.type === 'group') {
                groupLabel(it.label, xL);
                it.items.forEach(function (x2) { item(Object.assign({}, x2, { sub: true }), xL, wL); });
            } else if (it.type === 'grid') {
                groupLabel(it.label, xL);
                const cols = it.cols || 2;
                const cw2 = (wL - 4 - (cols - 1) * 3) / cols;
                for (let i = 0; i < it.fields.length; i += cols) {
                    const row = it.fields.slice(i, i + cols);
                    const cellX = function (ci) { return xL + 4 + ci * (cw2 + 3); };
                    // Measure the row (nothing painted), make room, then paint
                    // every cell from the same top.
                    let top = y, rowH = 0;
                    quiet = true;
                    row.forEach(function (f, ci) {
                        y = top;
                        textItem(f.label, vals[f.id], cellX(ci), cw2, false);
                        rowH = Math.max(rowH, y - top);
                    });
                    quiet = false;
                    y = top;
                    if (mode === 'flow' && rowH > L.ph - 42) {
                        // Taller than a whole page: side-by-side cells can't
                        // break, so print this row's cells one after another,
                        // full width, breaking pages between lines.
                        row.forEach(function (f) { textItem(f.label, vals[f.id], xL + 4, wL - 4, true); });
                        continue;
                    }
                    room(rowH);
                    top = y;
                    row.forEach(function (f, ci) {
                        y = top;
                        textItem(f.label, vals[f.id], cellX(ci), cw2, false);
                    });
                    y = top + rowH;
                }
            } else if (it.type === 'body') {
                const markers = view.markers;
                const dh = drawBodyDiagram(L, xL, y, wL, markers, false);
                room(dh + 2);
                drawBodyDiagram(L, xL, y + 1, wL, markers, draw);
                y += dh + 2;
                if (!markers.length) {
                    room(H2T_LH);
                    font('italic', L.MUTED, 8);
                    put('Markers: none', xL, y + H2T_BASE);
                    y += H2T_LH + 0.7;
                } else {
                    markers.forEach(function (m, i) {
                        const vv = (FORM.H2T.BODY.VIEW_BY_KEY || {})[m.view];
                        const off = m.x == null || m.y == null;
                        textItem((i + 1) + '. ' + (vv ? vv.label : m.view) + (off ? ' (not marked on figure)' : '') + ':', m.note, xL, wL, true);
                    });
                }
            }
        }

        // Region heading
        room(9);
        L.setText(L.TEXT, 10, 'bold');
        put(region.title, x, y + 3.6);
        if (draw) {
            doc.setDrawColor(L.ACCENT[0], L.ACCENT[1], L.ACCENT[2]);
            doc.setLineWidth(THEME.W_HEAVY);
            doc.line(x, y + 5.2, x + w, y + 5.2);
        }
        y += 7.5;
        region.items.forEach(function (it) { item(it, x, w); });
        view.legacy.filter(function (l) { return l.region === region.id; }).forEach(function (l) {
            y += 1;
            textItem('Previous notes — ' + l.label + ':', l.text, x, w, true);
        });
        const h = y - y0;
        if (mode === 'flow') L.y = y;
        return h;
    }

    // ctx (3rd arg) is set for the Day 2 instance (headToToe2): ctx.title.
    R_PDF.headToToe = function (L, s, ctx) {
        ctx = ctx || {};
        const H = FORM.H2T;
        L.h1(ctx.title || (H && H.TITLE) || 'Head-to-Toe Assessment');
        if (!H || !CAP.readHeadToToe) {
            L.para('(Head-to-Toe form definition not loaded)', { color: L.MUTED, style: 'italic' });
            return;
        }
        const view = CAP.readHeadToToe(s);
        const gap = 6;
        const colW = (L.cw - gap) / 2;
        H.PAIRS.forEach(function (pair) {
            const left = pair[0], right = pair[1];
            const hL = left ? h2tRegion(L, left, view, L.m, colW, 'measure') : 0;
            const hR = right ? h2tRegion(L, right, view, L.m + colW + gap, colW, 'measure') : 0;
            const hh = Math.max(hL, hR);
            const bottom = L.ph - 18;
            if (L.y + hh > bottom && hh <= bottom - 18) L.addPage();
            if (L.y + hh <= bottom) {
                if (left) h2tRegion(L, left, view, L.m, colW, 'draw');
                if (right) h2tRegion(L, right, view, L.m + colW + gap, colW, 'draw');
                L.y += hh + 4;
            } else {
                // Too tall to sit side by side on one page: full width, in order
                if (left) { h2tRegion(L, left, view, L.m, L.cw, 'flow'); L.y += 4; }
                if (right) { h2tRegion(L, right, view, L.m, L.cw, 'flow'); L.y += 4; }
            }
        });
    };

    // Hendrich II + Get Up & Go — the Word grid: factor | findings | points |
    // score, the Get Up & Go options with the chosen one marked, then the
    // total ("Not scored" when nothing was entered).
    R_PDF.hendrich = function (L, s) {
        const H = FORM.HENDRICH;
        L.h1(H.TITLE);
        const factors = s.factors || {};
        const notes = (s.notes && typeof s.notes === 'object') ? s.notes : {};
        const sc = CAP.scoreHendrich(s);
        const rows = H.FACTORS.map(function (f) {
            const on = !!factors[f.id];
            const score = on ? L.cb(true) + ' ' + f.pts : (sc.scored ? L.cb(false) + ' 0' : L.cb(false));
            return [f.label, notes[f.id] == null ? '' : String(notes[f.id]), String(f.pts), score];
        });
        const groupAt = rows.length;
        rows.push([H.GUG_TITLE, '', '', '']);
        H.GUG.forEach(function (o) {
            const on = sc.gug != null && sc.gug === o.val;
            rows.push(['', o.label + (o.qualifier ? '\n' + o.qualifier : '') + (o.note ? '\n' + o.note : ''),
                String(o.val), on ? L.cb(true) + ' ' + o.val : L.cb(false)]);
        });
        // No total until Get Up & Go is scored; 5+ from the factors alone is
        // already High Risk (the total can only rise), so that label prints
        const total = sc.gug != null ? sc.total + '\n' + sc.label
            : sc.label + (sc.cls === 'high' ? '\n(Get Up & Go not scored)' : '');
        rows.push([H.HIGH, '', 'Total Score', total]);
        L.table(['Risk Factor', 'Findings', 'Points', 'Score'], rows, scaleRow([46, 88, 16, 30], L.cw),
            { groupRows: [groupAt], boldCols: [0], minRowH: 9, vrules: true }); L.para('Hendrich II Fall Risk Model™ © AHI of Indiana, Inc. All rights reserved.', { size: 7.5, style: 'italic', color: L.MUTED });
    };

    R_PDF.references = function (L, s) {
        L.h1('References');
        const refs = (s.refs || []).filter(function (r) { return r && r.trim(); });
        if (!refs.length) { L.para('(no references)', { color: L.MUTED, style: 'italic' }); return; }
        refs.forEach(function (r, i) {
            L.para((i + 1) + '. ' + r, { size: 9.5 });
        });
    };

    // Nursing Concept Map — the Word form's page 1, on its own LANDSCAPE page:
    // the boxes at their Word positions (FORM.CONCEPT_MAP row / col) joined by
    // the map's connectors, every label printed with the entered text wrapped
    // inside its box ('—' when empty). The font steps down (9 → 7 pt) to fit;
    // text that still doesn't fit stops at the box's last line with
    // "(continued on next page)" and prints in full on the next page(s), so
    // nothing is cut off. The optional Care plan detail (the pre-6/24 problem
    // list) follows on a portrait page. Old packets are read through
    // CAP.readConceptMap() (old diagnoses → Nursing Diagnoses, interventions →
    // Nursing Interventions, the old summary as "Previous notes").
    R_PDF.conceptMap = function (L, s) {
        const CM = FORM.CONCEPT_MAP;
        const doc = L.doc;
        const v = CAP.readConceptMap(s);
        L.h1(CM.TITLE);

        const top = L.y - 2;                // just under the band
        const bottom = L.ph - 16;           // clear of the footer rule (ph - 13)
        const gx = 12, gy = 9;              // gaps hold the connectors
        const colW = (L.cw - gx * 2) / 3;
        const rowH = (bottom - top - gy * 2) / 3;
        const pad = 2.5;
        const innerW = colW - pad * 2;
        const LBL = 8.5;                    // label size (pt)
        const LH = function (pt) { return pt * 0.42; };  // line height (mm)
        // One value size for the whole map (spec 11): the largest that lets
        // every box fit, 9 pt down to a 7.5 pt floor
        const SIZES = [9, 8.5, 8, 7.5];

        function rectOf(b) {
            return { x: L.m + (b.col - 1) * (colW + gx), y: top + (b.row - 1) * (rowH + gy), w: colW, h: rowH };
        }
        // A box's content as fields: { label, paras[] } — paras are the value's
        // paragraphs (one per Nursing Diagnoses entry), [] = empty.
        function contentOf(b) {
            const out = b.fields.map(function (f) {
                if (f.multi) {
                    const list = v.nursingDx.map(function (t) { return String(t).trim(); }).filter(Boolean);
                    return { label: f.label, paras: list.map(function (t, i) { return (i + 1) + '. ' + t; }) };
                }
                const t = String(v.fields[f.key] || '').replace(/\s+$/, '');
                return { label: f.label, paras: t.trim() ? t.split('\n') : [] };
            });
            if (b.center && v.center.trim()) out.push({ label: CM.PREVIOUS_CENTER, paras: v.center.replace(/\s+$/, '').split('\n') });
            return out;
        }
        // Lines to print at value size `fs`: { t, kind: label|val|empty, fi, pi, h }
        function layout(fields, fs) {
            const lines = [];
            fields.forEach(function (f, fi) {
                doc.setFont(L.sans, 'bold'); doc.setFontSize(LBL);
                doc.splitTextToSize(pdfSafe(f.label), innerW).forEach(function (t) {
                    lines.push({ t: t, kind: 'label', fi: fi, h: LH(LBL) });
                });
                doc.setFont(L.sans, 'normal'); doc.setFontSize(fs);
                if (!f.paras.length) { lines.push({ t: '—', kind: 'empty', fi: fi, h: LH(fs) }); }
                f.paras.forEach(function (p, pi) {
                    const w = doc.splitTextToSize(pdfSafe(p), innerW);
                    (w.length ? w : ['']).forEach(function (t) { lines.push({ t: t, kind: 'val', fi: fi, pi: pi, h: LH(fs) }); });
                });
                if (fi < fields.length - 1) lines.push({ t: '', kind: 'gap', fi: fi, h: 1.2 });
            });
            return lines;
        }
        function heightOf(lines) { return lines.reduce(function (a, l) { return a + l.h; }, 0); }

        // Connectors first; the boxes' white fill covers nothing they need.
        const rects = {};
        CM.BOXES.forEach(function (b) { rects[b.id] = rectOf(b); });
        function edge(r, dx, dy) {
            const hw = r.w / 2, hh = r.h / 2;
            const t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
            return [r.x + hw + dx * t, r.y + hh + dy * t];
        }
        doc.setDrawColor(L.LINE[0], L.LINE[1], L.LINE[2]);
        doc.setFillColor(L.LINE[0], L.LINE[1], L.LINE[2]);
        doc.setLineWidth(THEME.W_HEAVY);
        (CM.CONNECT || []).forEach(function (c) {
            const a = rects[c[0]], b = rects[c[1]];
            if (!a || !b) return;
            const dx = (b.x + b.w / 2) - (a.x + a.w / 2), dy = (b.y + b.h / 2) - (a.y + a.h / 2);
            const len = Math.sqrt(dx * dx + dy * dy);
            if (!len) return;
            const p = edge(a, dx, dy), q = edge(b, -dx, -dy);
            doc.line(p[0], p[1], q[0], q[1]);
            if (c[2]) {
                const ux = dx / len, uy = dy / len;
                const bx = q[0] - ux * 2.4, by = q[1] - uy * 2.4;
                doc.triangle(q[0], q[1], bx - uy * 1.2, by + ux * 1.2, bx + uy * 1.2, by - ux * 1.2, 'F');
            }
        });

        // The map's value size: the largest at which every box fits
        let fs = SIZES[SIZES.length - 1];
        for (let i = 0; i < SIZES.length; i++) {
            const all = CM.BOXES.every(function (b) {
                return heightOf(layout(contentOf(b), SIZES[i])) <= rects[b.id].h - pad * 2;
            });
            if (all) { fs = SIZES[i]; break; }
        }

        // Boxes
        const overflow = [];   // { label, text } printed on the next page
        CM.BOXES.forEach(function (b) {
            const r = rects[b.id];
            const fields = contentOf(b);
            const room = r.h - pad * 2;
            let lines = layout(fields, fs);
            if (heightOf(lines) > room) lines = null;
            let cut = -1;
            if (!lines) {
                lines = layout(fields, fs);
                // Keep what fits, leaving one line for the continuation note
                let used = LH(fs);
                for (let i = 0; i < lines.length; i++) {
                    if (used + lines[i].h > room) { cut = i; break; }
                    used += lines[i].h;
                }
                // Don't strand a label at the bottom without its first line
                while (cut > 0 && (lines[cut - 1].kind === 'label' || lines[cut - 1].kind === 'gap')) cut--;
                if (cut < 0) cut = lines.length;
            }

            // 1 pt ink boxes on white; the centre box 2 pt juniper on sage
            doc.setFillColor(255, 255, 255);
            if (b.center) {
                doc.setFillColor(L.BAND[0], L.BAND[1], L.BAND[2]);
                doc.setDrawColor(L.ACCENT[0], L.ACCENT[1], L.ACCENT[2]);
                doc.setLineWidth(0.7);
            } else {
                doc.setDrawColor(L.TEXT[0], L.TEXT[1], L.TEXT[2]);
                doc.setLineWidth(THEME.W_HEAVY);
            }
            doc.rect(r.x, r.y, r.w, r.h, 'FD');

            const shown = cut >= 0 ? lines.slice(0, cut) : lines;
            let y = r.y + pad;
            shown.forEach(function (ln) {
                if (ln.kind === 'label') L.setText(L.TEXT, LBL, 'bold');
                else if (ln.kind === 'empty') L.setText(L.MUTED, fs, 'normal');
                else L.setText(L.TEXT, fs, 'normal');
                if (ln.t) doc.text(ln.t, r.x + pad, y + ln.h * 0.78);
                y += ln.h;
            });
            if (cut >= 0) {
                L.setText(L.MUTED, 7.5, 'italic');
                doc.text('(continued on next page)', r.x + r.w - pad, r.y + r.h - pad + 0.2, { align: 'right' });
                // Rebuild the rest of each field's text from its remaining lines
                const rest = lines.slice(cut);
                fields.forEach(function (f, fi) {
                    const mine = rest.filter(function (ln) { return ln.fi === fi && (ln.kind === 'val' || ln.kind === 'empty'); });
                    const labelLeft = rest.some(function (ln) { return ln.fi === fi && ln.kind === 'label'; });
                    if (!mine.length && !labelLeft) return;
                    let text = '', lastPi = null;
                    mine.forEach(function (ln) {
                        if (ln.kind === 'empty') { text = '—'; return; }
                        if (lastPi === null) text = ln.t;
                        else text += (ln.pi === lastPi ? ' ' : '\n') + ln.t;
                        lastPi = ln.pi;
                    });
                    overflow.push({ label: f.label + (labelLeft ? '' : ' (continued)'), text: text || '—' });
                });
            }
        });
        L.y = bottom + 2;

        // Continuation page(s), same orientation as the map
        if (overflow.length) {
            L.curBand = null;
            L.addPage();
            L.h1(CM.TITLE + ' (continued)');
            overflow.forEach(function (o) {
                L.h3(o.label);
                L.para(o.text);
                L.spacer(1);
            });
        }

        // Care plan detail — BendBSN's per-problem extra, portrait
        const pKeys = ['name'].concat(CM.PROBLEM_FIELDS.map(function (f) { return f.key; }));
        const problems = v.problems.filter(function (p) {
            return pKeys.some(function (k) { return String(p[k] || '').trim() !== ''; });
        });
        if (problems.length) {
            L.curBand = null;
            L.addPage('portrait');
            L.h1(CM.DETAIL_TITLE);
            problems.forEach(function (p, i) {
                L.h2(p.name.trim() || ('Problem ' + (i + 1)));
                CM.PROBLEM_FIELDS.forEach(function (f) { L.fieldBlock(f.pdf || f.label, p[f.key]); });
                L.divider();
            });
        }
    };
    R_PDF.conceptMap.orientation = 'landscape';

    R_PDF.caseStudy = function (L, s) {
        L.h1('Case Study');
        L.h2('1. Assessment');
        L.fieldBlock('Subjective Data', s.subjective);
        L.fieldBlock('Objective Data', s.objective);
        L.h2('2. Nursing Diagnoses');
        L.fieldBlock('Skin Integrity', s.dx_skin);
        L.fieldBlock('Mobility', s.dx_mobility);
        L.fieldBlock('Psychosocial / Emotional Health', s.dx_psych);
        L.h2('3. Planning (Goals / Outcomes)');
        L.fieldBlock('Skin — short-term', s.plan_skin_st);
        L.fieldBlock('Skin — long-term',  s.plan_skin_lt);
        L.fieldBlock('Mobility — short-term', s.plan_mobility_st);
        L.fieldBlock('Mobility — long-term',  s.plan_mobility_lt);
        L.fieldBlock('Psychosocial — short-term', s.plan_psych_st);
        L.fieldBlock('Psychosocial — long-term',  s.plan_psych_lt);
        L.h2('4. Nursing Interventions and Rationales');
        L.fieldBlock('Skin Integrity', s.iv_skin);
        L.fieldBlock('Mobility', s.iv_mobility);
        L.fieldBlock('Psychosocial', s.iv_psych);
        L.h2('5. Evaluation');
        L.fieldBlock('Evaluation Plan', s.evaluation);
        L.h2('6. Interdisciplinary Collaboration');
        L.fieldBlock('Team Members + Roles', s.collaboration);
        L.h2('7. Patient and Family Education');
        L.fieldBlock('Pressure injury prevention / repositioning', s.edu_skin);
        L.fieldBlock('Nutrition and hydration', s.edu_nutrition);
        L.fieldBlock('Emotional health and social engagement', s.edu_psych);
        L.fieldBlock('Medication management / chronic disease control', s.edu_meds);
        L.h2('8. Reflection');
        L.fieldBlock('Reflection', s.reflection);
    };

    // ------------------------------------------------------------------
    // Validated screening tools (PHQ-9, GAD-7, C-SSRS, CAGE, CAM)
    // ------------------------------------------------------------------
    const PHQ9_Q_PDF = [
        'Little interest or pleasure in doing things',
        'Feeling down, depressed, or hopeless',
        'Trouble falling or staying asleep, or sleeping too much',
        'Feeling tired or having little energy',
        'Poor appetite or overeating',
        'Feeling bad about yourself or that you are a failure',
        'Trouble concentrating on things',
        'Moving / speaking slowly OR fidgety / restless',
        'Thoughts that you would be better off dead, or hurting yourself'
    ];
    const PHQ9_OPT_LABELS = ['Not at all', 'Several days', 'More than half the days', 'Nearly every day'];

    const GAD7_Q_PDF = [
        'Feeling nervous, anxious, or on edge',
        'Not being able to stop or control worrying',
        'Worrying too much about different things',
        'Trouble relaxing',
        'Being so restless that it is hard to sit still',
        'Becoming easily annoyed or irritable',
        'Feeling afraid as if something awful might happen'
    ];

    function pdfScored04(L, s, opts) {
        // opts: { title, subtitle, questions, severityFn, footnote }
        L.h1(opts.title);
        if (opts.subtitle) L.para(opts.subtitle);
        const choices = s.choices || {};
        let total = 0;
        let answered = 0;
        opts.questions.forEach(function (q, idx) {
            const v = choices[idx];
            if (v != null) { total += v; answered += 1; }
            L.inlineKv((idx + 1) + '. ' + q, v != null ? (v + ' — ' + PHQ9_OPT_LABELS[v]) : '—');
        });
        L.spacer(2);
        L.scoreBox(answered ? total : '—', 'Total ' + opts.title.split(' ')[0] + ' Score', answered ? opts.severityFn(total).label : 'Not scored');
        if (opts.footnote) {
            L.spacer(2);
            L.setText(L.TEXT, 8.5, 'bold');
            L.doc.text(pdfSafe(opts.footnote), L.m, L.y);
            L.y += 5;
        }
        if (s.date)  L.inlineKv('Date', s.date);
        if (s.notes) { L.spacer(1); L.fieldBlock('Notes', s.notes); }
    }

    function phq9SevPdf(s) {
        if (s >= 20) return { label: 'Severe (20–27)' };
        if (s >= 15) return { label: 'Moderately Severe (15–19)' };
        if (s >= 10) return { label: 'Moderate (10–14)' };
        if (s >= 5)  return { label: 'Mild (5–9)' };
        return { label: 'Minimal (0–4)' };
    }
    function gad7SevPdf(s) {
        if (s >= 15) return { label: 'Severe (15–21)' };
        if (s >= 10) return { label: 'Moderate (10–14)' };
        if (s >= 5)  return { label: 'Mild (5–9)' };
        return { label: 'Minimal (0–4)' };
    }

    R_PDF.phq9 = function (L, s) {
        pdfScored04(L, s, {
            title: 'PHQ-9 — Depression Screening',
            subtitle: 'Over the last 2 weeks, how often bothered by:',
            questions: PHQ9_Q_PDF,
            severityFn: phq9SevPdf,
            footnote: 'ALERT: Item 9 (suicidal ideation): if scored >= 1, immediate safety assessment + provider notification.'
        });
    };

    R_PDF.gad7 = function (L, s) {
        pdfScored04(L, s, {
            title: 'GAD-7 — Anxiety Screening',
            subtitle: 'Over the last 2 weeks, how often bothered by:',
            questions: GAD7_Q_PDF,
            severityFn: gad7SevPdf
        });
    };

    R_PDF.cssrs = function (L, s) {
        L.h1('C-SSRS — Suicide Severity Rating'); L.para('Items 1–5 ask about the past month.', { size: 8.5, style: 'italic', color: L.MUTED });
        const ans = s.answers || {};
        const Q = [
            ['q1', 'Wished you were dead / would not wake up?'],
            ['q2', 'Actually had thoughts of killing yourself?'],
            ['q3', 'Been thinking about how you might do this?'],
            ['q4', 'Had thoughts and some intention of acting on them?'],
            ['q5', 'Worked out details? Intend to carry out plan?'],
            ['q6', 'Ever done / started / prepared anything to end your life?']
        ];
        Q.forEach(function (q, idx) {
            const v = ans[q[0]];
            L.inlineKv((idx + 1) + '. ' + q[1], v ? v.toUpperCase() : '—'); if (q[0] === 'q6' && v === 'yes') L.para(s.action ? 'If yes: within the past 3 months? See Action / Notification.' : 'If yes: within the past 3 months? (not recorded)', { size: 8, style: 'italic', color: L.MUTED });
        });
        let triage = 'Not scored';
        if (ans.q6 === 'yes') triage = 'BEHAVIORAL — escalate immediately';
        else if (ans.q4 === 'yes' || ans.q5 === 'yes') triage = 'HIGH RISK — provider + safety plan';
        else if (ans.q3 === 'yes') triage = 'MODERATE RISK — provider + monitor';
        else if (ans.q2 === 'yes') triage = 'LOW RISK — assess support';
        else if (ans.q1 === 'yes') triage = 'POSITIVE IDEATION — ongoing assessment';
        else if (Object.keys(ans).length) triage = 'Negative screen';
        L.spacer(2);
        L.scoreBox(triage === 'Not scored' || triage === 'Negative screen' ? '-' : '!', 'Triage Level', triage);
        if (s.date)   L.inlineKv('Date', s.date);
        if (s.action) { L.spacer(1); L.fieldBlock('Action / Notification', s.action); }
    };

    R_PDF.cage = function (L, s) {
        L.h1('CAGE — Alcohol Screening');
        const ans = s.answers || {};
        const Q = [
            ['C', 'CUT DOWN — felt should cut down on drinking?'],
            ['A', 'ANNOYED — people criticized your drinking?'],
            ['G', 'GUILTY — felt bad / guilty about drinking?'],
            ['E', 'EYE-OPENER — drink first thing in morning?']
        ];
        let yes = 0;
        let answered = 0;
        Q.forEach(function (q) {
            const v = ans[q[0]];
            if (v === 'yes') yes += 1;
            if (v) answered += 1;
            L.inlineKv(q[0] + ' — ' + q[1], v ? v.toUpperCase() : '—');
        });
        let sev = 'Not scored';
        if (answered) {
            if (yes >= 2) sev = 'Clinically significant (≥2) — further assessment indicated';
            else if (yes === 1) sev = 'Possible concern — repeat / probe further';
            else sev = 'Negative screen';
        }
        L.spacer(2);
        L.scoreBox(answered ? yes : '—', 'CAGE Score (0–4)', sev);
        if (s.date)  L.inlineKv('Date', s.date);
        if (s.notes) { L.spacer(1); L.fieldBlock('Notes', s.notes); }
    };

    R_PDF.cam = function (L, s) {
        L.h1('CAM — Confusion Assessment Method');
        L.para('Algorithm: POSITIVE if (F1 + F2) AND (F3 OR F4) are present.');
        const f = s.features || {};
        const FEATS = [
            ['F1', 'Acute Onset & Fluctuating Course'],
            ['F2', 'Inattention'],
            ['F3', 'Disorganized Thinking'],
            ['F4', 'Altered Level of Consciousness']
        ];
        FEATS.forEach(function (ft) {
            const v = f[ft[0]];
            L.inlineKv(ft[0] + ' — ' + ft[1], v ? (v === 'yes' ? 'PRESENT' : 'Absent') : '—');
        });
        const f1 = f.F1 === 'yes', f2 = f.F2 === 'yes', f3 = f.F3 === 'yes', f4 = f.F4 === 'yes';
        let result = 'Not scored';
        if (f1 && f2 && (f3 || f4)) result = 'POSITIVE — delirium likely. Notify provider.';
        else if (Object.keys(f).length) result = 'Negative — delirium unlikely';
        L.spacer(2);
        L.scoreBox(result.startsWith('POSITIVE') ? '!' : (result === 'Not scored' ? '-' : 'OK'), 'Algorithm Result', result);
        if (s.date)  L.inlineKv('Date / Time', s.date);
        if (s.cause) { L.spacer(1); L.fieldBlock('Suspected Cause(s)', s.cause); }
    };

    // Has the student entered anything in this module? Collections hold either
    // row objects (meds, notes…) or bare values — RTDB returns integer-keyed
    // objects such as PHQ-9/GAD-7 `choices` as arrays of numbers — so values
    // are tested directly (a 0 score counts; '', null and an unticked
    // checkbox don't). A row's `format` alone (Progress Notes default) doesn't
    // count either, nor does the `_schema` shape marker.
    // Nested shapes (Braden/Morse cols → column → choices) are searched all the
    // way down, so an empty column object doesn't count as data.
    // The shared copy lives in cap-modules.js (CAP.moduleHasData); this one,
    // identical, is the fallback when that file is an older cached version.
    function moduleHasData(modState) {
        if (CAP && typeof CAP.moduleHasData === 'function') return CAP.moduleHasData(modState);
        return localModuleHasData(modState);
    }
    function localModuleHasData(modState) {
        function filled(y) { return y != null && y !== false && String(y).trim() !== ''; }
        function deep(y) {
            if (y && typeof y === 'object') return Object.keys(y).some(function (k) { return deep(y[k]); });
            return filled(y);
        }
        return Object.keys(modState || {}).some(function (k) {
            if (k === '_schema') return false;
            const v = modState[k];
            if (v && typeof v === 'object') {
                return Object.keys(v).some(function (kk) {
                    const x = v[kk];
                    if (x && typeof x === 'object') {
                        return Object.keys(x).some(function (f) { return f !== 'format' && deep(x[f]); });
                    }
                    return filled(x);
                });
            }
            return filled(v);
        });
    }

    // ---------- LAB VALUES (TABLE 3) ----------
    // The full grid: group headings, every analyte row (blank cells when not
    // filled in), then the student's added rows under Other. Notes typed into
    // the earlier placeholder print after the grid as "Previous notes".
    // A course-profile PDF (ctx.profile) adds ' (H)' / ' (L)' to a result
    // outside the Normal Values range the student entered in that row
    // (labPdfFlags); the standard packet prints the cells as typed.
    R_PDF.labs = function (L, s, ctx) {
        L.h1('Lab Values');
        const COLS = FORM.LAB_COLUMNS || [];
        const GROUPS = FORM.LAB_GROUPS || [];
        const saved = (s.rows && typeof s.rows === 'object') ? s.rows : {};
        let extra = s.extra;
        if (extra && !Array.isArray(extra) && typeof extra === 'object') {
            extra = Object.keys(extra).sort(function (a, b) { return Number(a) - Number(b); }).map(function (k) { return extra[k]; });
        }
        // Each added row keeps its position among the stored rows (labView's
        // `index`), so its flag can be found after the blank ones are dropped
        extra = (Array.isArray(extra) ? extra : []).filter(function (x) {
            return x && typeof x === 'object';
        }).map(function (x, i) { return { x: x, i: i }; }).filter(function (e) {
            const x = e.x;
            return ['lab'].concat(COLS.map(function (c) { return c.key; })).some(function (k) {
                return x[k] != null && String(x[k]).trim() !== '';
            });
        });
        const flags = (ctx && ctx.profile) ? labPdfFlags(s, ctx.sex) : null;
        let flagged = 0;
        function cell(v) { return v == null ? '' : String(v); }
        function cells(v, flagKey) {
            const f = flags && flags[flagKey];
            return COLS.map(function (c) {
                const t = cell(v[c.key]);
                if (c.key !== 'result' || !f || resultHasFlag(t)) return t;
                flagged++;
                return t.replace(/\s+$/, '') + ' (' + f + ')';
            });
        }
        const out = [];
        const groupRows = [];
        GROUPS.forEach(function (g, gi) {
            groupRows.push(out.length);
            out.push([g.group].concat(COLS.map(function () { return ''; })));
            g.rows.forEach(function (r) {
                const v = saved[r.id] || {};
                out.push([r.label].concat(cells(v, r.id)));
            });
            if (gi === GROUPS.length - 1) {
                extra.forEach(function (e) {
                    out.push([cell(e.x.lab) || '(lab not named)'].concat(cells(e.x, 'extra-' + e.i)));
                });
            }
        });
        L.table(['Lab'].concat(COLS.map(function (c) { return c.title; })), out,
            scaleRow([30, 30, 24, 28, 68], L.cw), { groupRows: groupRows, boldCols: [0], minRowH: 8, vrules: true });
        if (flagged) {
            L.spacer(1);
            L.para('(H) / (L): the result is above / below the Normal Values entered in the same row.', { size: 8, color: L.MUTED, style: 'italic' });
        }
        if (s._sandboxText && String(s._sandboxText).trim()) L.fieldBlock('Previous notes', s._sandboxText);
    };
    // { rowId | 'extra-N': 'H' | 'L' } for the rows whose stored Normal Values
    // text parses and whose result is outside it (CAP.labView with the
    // patient's sex; '?' units-guard hits, '' and N are left alone). Never
    // from the textbook range: a row read against FORM.LAB_REF is skipped.
    function labPdfFlags(s, sex) {
        const out = {};
        if (!CAP || typeof CAP.labView !== 'function') return out;
        try {
            CAP.labView(s, sex || '').forEach(function (r) {
                if (r.flagSource === 'entered' && (r.flag === 'H' || r.flag === 'L')) out[r.id] = r.flag;
            });
        } catch (e) {
            console.error('[CAP PDF] lab flags', e);
        }
        return out;
    }
    // The student already marked the result: H / L / HH / LL as a word
    // (not the L of mEq/L or g/dL), high / low / elevated / decreased, or ↑ ↓
    function resultHasFlag(t) {
        return /(^|[^A-Za-z\/])(?:H|L|HH|LL)(?![A-Za-z])/.test(t) ||
            /(^|[^A-Za-z])(?:high|low|elevated|decreased|abnormal)(?![A-Za-z])/i.test(t) ||
            /[\u2191\u2193]/.test(t);
    }

    // ---------- Second instances (catalog `base`) ----------
    // Resolved at call time so a rebuilt base renderer applies to Day 2 too.
    // The caller's ctx (course-profile export: { profile }) is passed along;
    // the instance's own moduleId / title / day win.
    ((CAP && CAP.MODULE_CATALOG) || []).forEach(function (m) {
        if (!m.base || R_PDF[m.id]) return;
        R_PDF[m.id] = function (L, s, ctx) {
            const base = R_PDF[m.base];
            if (typeof base !== 'function') return;
            return base(L, s, Object.assign({}, ctx || {}, { moduleId: m.id, title: m.label, day: m.day || 2 }));
        };
    });

    // A module asks for a landscape page via its catalog entry
    // (pdfOrientation: 'landscape') or R_PDF[id].orientation = 'landscape'.
    function orientationFor(modId) {
        const mod = CAP && CAP.MODULE_BY_ID && CAP.MODULE_BY_ID[modId];
        const fn = R_PDF[modId];
        const base = mod && mod.base ? R_PDF[mod.base] : null;
        const o = (mod && mod.pdfOrientation) || (fn && fn.orientation) || (base && base.orientation);
        return o === 'landscape' ? 'landscape' : 'portrait';
    }

    // Word-form section order (CAP_MODULES.PDF_ORDER), extras after.
    function orderForPdf(ids) {
        return (CAP && CAP.orderModules) ? CAP.orderModules(ids) : (ids || []).slice();
    }

    function naText(reason) {
        const r = String(reason == null ? '' : reason).replace(/\s+/g, ' ').trim();
        return 'Not applicable' + (r ? ' — ' + r : '');
    }

    // ------------------------------------------------------------------
    // COURSE-PROFILE PDF (meta.profile — CAP_MODULES.COURSE_PROFILES)
    // The turned-in assignment, in the profile's print plan (its rubric's
    // order): an optional rubric front page, the essay written like the
    // instructor's Word template (Times 12, 1" margins, no running header),
    // a "Clinical Assessment Packet" divider, then the forms (the standard
    // renderers, with a plain header naming the student and course — never
    // the patient code). "Page i of n" on every page.
    // R_ESSAY renders the prose blocks; packets without a profile never
    // reach any of this.
    // ------------------------------------------------------------------
    const R_ESSAY = {};
    function essayStr(v) { return v == null || typeof v === 'object' ? '' : String(v); }
    function oneLine(v) { return essayStr(v).replace(/\s+/g, ' ').trim(); }

    // Student Name / Course / Instructor (lines with a value), a blank
    // line, then the template's title, centred
    R_ESSAY.essayHeader = function (L, packet, profile) {
        const info = (packet.state && packet.state.info) || {};
        const meta = packet.meta || {};
        const E = profile.essay || {};
        let any = false;
        (E.headerLines || []).forEach(function (h) {
            let v = oneLine(info[h[1]]);
            if (!v && h[1] === 'course') v = oneLine(meta.course);
            if (!v) return;
            L.pLine(h[0] + ': ' + v);
            any = true;
        });
        if (any) L.y += PROSE_LH;
        L.pLine(E.title || 'Concept Map', { align: 'center' });
    };

    // One FORM.ESSAY section (ctx.part = its id; none = all of them):
    // centred bold title, the diagnosis name centred under it, then each
    // part as a bold flush-left heading and the student's paragraphs.
    R_ESSAY.essay = function (L, s, ctx) {
        const E = FORM.ESSAY || { SECTIONS: [] };
        const part = ctx && ctx.part;
        E.SECTIONS.filter(function (sec) { return !part || sec.id === part; }).forEach(function (sec, i) {
            if (i) L.y += PROSE_LH;
            // Kept with: the name, the first sub-heading and two body lines
            L.pHeading(sec.title, { align: 'center', keep: (sec.nameKey ? 1 : 0) + 3, keepGaps: (sec.nameKey ? 1 : 0) + 1 });
            if (sec.nameKey) {
                const name = oneLine(s[sec.nameKey]);
                if (name) L.pLine(name, { align: 'center' });
                else L.pLine('[diagnosis not entered]', { align: 'center', style: 'italic', color: L.MUTED });
            }
            sec.fields.forEach(function (f) {
                L.pHeading(f.head, { align: 'left' });
                L.pBody(s[f.key], { emptyText: '[Not completed]' });
            });
        });
    };

    // The template's care-plan headings for the carePlan module's keys
    const CP_ESSAY = {
        plan: [
            ['finding', 'Omega 7 / Assessment Finding'],
            ['dx', 'Nursing Diagnostic Statement'],
            ['st_goal', 'Short-Term Goal'],
            ['st_assess_intervention', 'Assess Intervention'], ['st_assess_rationale', 'Rationale:'],
            ['st_do_intervention', 'Do Intervention'],         ['st_do_rationale', 'Rationale:'],
            ['st_teach_intervention', 'Teach Intervention'],   ['st_teach_rationale', 'Rationale:'],
            ['lt_goal', 'Long-Term Goal'],
            ['lt_assess_intervention', 'Assess Intervention'], ['lt_assess_rationale', 'Rationale:'],
            ['lt_do_intervention', 'Do Intervention'],         ['lt_do_rationale', 'Rationale:'],
            ['lt_teach_intervention', 'Teach Intervention'],   ['lt_teach_rationale', 'Rationale:']
        ],
        discharge: [
            ['summary', 'Summary of Care'],
            ['discharge', 'Discharge Plan']
        ]
    };
    // The Assess / Do / Teach interventions and their rationales sit 0.5"
    // in under each goal, as a block (the template's left indent; no
    // first-line indent)
    const CP_NESTED = /^(st|lt)_(assess|do|teach)_(intervention|rationale)$/;
    // ctx.part 'plan' (title + finding … long-term interventions) or
    // 'discharge' (Summary of Care + Discharge Plan); none = both
    R_ESSAY.carePlan = function (L, s, ctx) {
        const part = ctx && ctx.part;
        if (part !== 'discharge') {
            L.pHeading((FORM.ESSAY && FORM.ESSAY.CARE_PLAN_TITLE) || 'Nursing Care Plan', { align: 'center', keep: 3, keepGaps: 1 });
        }
        CP_ESSAY.plan.concat(CP_ESSAY.discharge).forEach(function (r, i) {
            const inPlan = i < CP_ESSAY.plan.length;
            if (part === 'plan' && !inPlan) return;
            if (part === 'discharge' && inPlan) return;
            if (CP_NESTED.test(r[0])) {
                L.pHeading(r[1], { align: 'left', x: PROSE_INDENT });
                L.pBody(s[r[0]], { emptyText: '[Not completed]', x: PROSE_INDENT, indent: 0 });
                return;
            }
            L.pHeading(r[1], { align: 'left' });
            L.pBody(s[r[0]], { emptyText: '[Not completed]' });
        });
    };

    // state.refs (an array, or an RTDB integer-keyed object), trimmed,
    // blanks dropped, alphabetical ignoring case and any leading
    // punctuation / quotes
    function sortedRefs(v) {
        const list = Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.keys(v).map(function (k) { return v[k]; }) : []);
        return list.map(oneLine).filter(Boolean).map(function (r, i) {
            return { r: r, i: i, k: r.replace(/^[^A-Za-z0-9]+/, '').toLowerCase() };
        }).sort(function (a, b) {
            return a.k < b.k ? -1 : (a.k > b.k ? 1 : a.i - b.i);
        }).map(function (x) { return x.r; });
    }
    // Centred bold "References", then each entry double spaced with a 0.5"
    // hanging indent
    R_ESSAY.references = function (L, s) {
        L.pHeading('References', { align: 'center', lineH: PROSE_LH2, keep: 1, after: 0 });
        const refs = sortedRefs(s && s.refs);
        if (!refs.length) {
            L.pPara('[No references entered]', { indent: 0, lineH: PROSE_LH2, after: 0, style: 'italic', color: L.MUTED });
            return;
        }
        refs.forEach(function (r) { L.pHanging(r, PROSE_INDENT, { lineH: PROSE_LH2 }); });
    };

    // Front page: the rubric's criteria and points, with the page each
    // section is on (filled in at the end) and a blank Score column.
    // Returns where the Page cells are, for fillRubricPages().
    function drawRubricPage(L, packet, profile) {
        const doc = L.doc;
        const info = (packet.state && packet.state.info) || {};
        const meta = packet.meta || {};
        const rubric = profile.rubric || [];
        const total = profile.totalPoints || rubric.reduce(function (a, r) { return a + (Number(r.points) || 0); }, 0);
        let y = L.mt + 5;
        // One line if it fits at 12–15 pt, else wrapped at 15
        const title = pdfSafe(profile.code + ' ' + profile.name + ' — ' + profile.assignment);
        let tsize = 15;
        L.setText(L.TEXT, tsize, 'bold');
        while (tsize > 12 && doc.getTextWidth(title) > L.cw) L.setText(L.TEXT, --tsize, 'bold');
        if (doc.getTextWidth(title) > L.cw) L.setText(L.TEXT, 15, 'bold');
        doc.splitTextToSize(title, L.cw).forEach(function (ln) {
            doc.text(ln, L.m, y);
            y += 6.5;
        });
        y -= 3.5;
        doc.setDrawColor(L.ACCENT[0], L.ACCENT[1], L.ACCENT[2]);
        doc.setLineWidth(THEME.W_MAST);
        doc.line(L.m, y, L.m + L.cw, y);
        y += 5.5;
        const who = [
            ['Student', oneLine(info.student_name)],
            ['Instructor', oneLine(info.instructor)],
            ['Date', pdfDate(oneLine(info.date || meta.date))]
        ].filter(function (p) { return p[1]; }).map(function (p) { return p[0] + ': ' + p[1]; });
        if (who.length) {
            L.setText(L.TEXT, 9.5, 'normal');
            doc.text(doc.splitTextToSize(pdfSafe(who.join('   ·   ')), L.cw)[0] || '', L.m, y);
            y += 5.5;
        }
        L.y = y + 2;

        const widths = scaleRow([7, 52, 72, 14, 17, 18], L.cw);
        const rows = rubric.map(function (r) {
            return [String(r.n), r.label,
                (r.parts || []).map(function (p) { return p[0] + ' (' + p[1] + ')'; }).join('; '),
                String(r.points), '', ''];
        });
        rows.push(['', 'Total', '', String(total), '', '']);
        const at = [];
        L.table(['#', 'Criterion', 'Components (points)', 'Points', 'Page', 'Score'], rows, widths, {
            fontSize: 9, boldCols: [0], groupRows: [rows.length - 1], minRowH: 9,
            onRow: function (ri, ry, rh, page) { at[ri] = { y: ry, h: rh, page: page }; }
        });
        return { rows: at, x: L.m + widths[0] + widths[1] + widths[2] + widths[3] };
    }
    // Page column: "3", "11–12", or "N/A" (left out, N/A, or not enabled)
    function fillRubricPages(L, profile, where, pages) {
        const doc = L.doc;
        (profile.rubric || []).forEach(function (r, i) {
            const at = where.rows[i];
            if (!at) return;
            const p = pages[r.id];
            const t = !p ? 'N/A' : (p.first === p.last ? String(p.first) : p.first + '–' + p.last);
            doc.setPage(at.page);
            L.setText(L.TEXT, 9, 'normal');
            doc.text(t, where.x + 1.5, at.y + 2.5 + 3);
        });
    }

    // "Clinical Assessment Packet" divider before the forms
    function drawDividerPage(L, student, profile) {
        const doc = L.doc;
        const cy = L.ph * 0.4;
        L.setText(PROSE_INK, 26, 'bold');
        doc.text('Clinical Assessment Packet', L.pw / 2, cy, { align: 'center' });
        const sub = [student, profile.code].filter(Boolean).join(' · ');
        L.setText(L.MUTED, 11, 'normal');
        doc.text(doc.splitTextToSize(pdfSafe(sub), L.cw)[0] || '', L.pw / 2, cy + 10, { align: 'center' });
        L.y = cy + 16;
    }

    function generateProfile(packet, profile) {
        const jsPDF = window.jspdf.jsPDF;
        const doc = new jsPDF({ unit: 'mm', format: PAGE_FORMAT, orientation: 'portrait' });
        PERSON = (CAP && CAP.personWord) ? CAP.personWord(packet.meta) : 'patient';
        const sans = useFont(doc);
        ACTIVE_DOC = doc;
        const L = makeLayout(doc, sans);
        L.pageKinds = [];
        const state = packet.state || {};
        const info = state.info || {};
        const meta = packet.meta || {};
        const student = oneLine(info.student_name);
        const course = oneLine(info.course || meta.course);
        // Patient Info's sex ('male' | 'female' | ''): which range of a
        // sex-labelled Normal Values text the lab flags read
        const sex = (CAP && typeof CAP.patientSex === 'function') ? CAP.patientSex(info) : '';
        // Form-page running header: the assignment | student · course. Never
        // the patient code on the turned-in assignment.
        L.headLeft = dotJoin(['Clinical Assessment Packet', profile.code + ' ' + profile.assignment]);
        L.headRight = dotJoin([student, course]);
        L.footLeft = dotJoin(['Clinical Assessment Packet', student, fmtDate(oneLine(info.date || meta.date))]);
        doc.setProperties({ title: 'Clinical Assessment Packet - ' + profile.code + ' ' + profile.assignment, subject: 'Clinical Assessment Packet',
            author: student, creator: 'BendBSN' });
        if (doc.setLanguage) doc.setLanguage('en-US');
        const plan = CAP.buildPrintPlan(packet, profile);

        let flow = null;          // what the current page holds: 'essay' | 'form' | 'page'
        let fresh = true;         // page 1 not used yet
        let dropFirst = false;    // page 1 never used (the first block wanted landscape)
        let afterHeader = false;  // the essay header was the last block
        let rubricAt = null;
        const pages = {};         // rubric row id → { first, last }
        const naShown = {};

        function modLabel(id) {
            const mod = CAP.MODULE_BY_ID && CAP.MODULE_BY_ID[id];
            return (mod && mod.label) || id;
        }
        function record(rid, first, last) {
            if (!rid || first == null) return;
            if (last == null) last = first;
            const p = pages[rid];
            if (!p) { pages[rid] = { first: first, last: last }; return; }
            p.first = Math.min(p.first, first);
            p.last = Math.max(p.last, last);
        }
        // Essay pages: 1" box, no header; forms: the standard 18 mm box
        // under the plain header; rubric / divider: 18 mm, no header.
        function startPage(kind, orient) {
            orient = orient === 'landscape' ? 'landscape' : 'portrait';
            if (kind === 'essay') L.box(ESSAY_MARGIN, ESSAY_MARGIN, ESSAY_MARGIN);
            else L.box(18, 18, 18);
            L.headerStyle = kind === 'form' ? 'running' : 'none';
            L.pageKind = kind;
            L.curBand = null;
            if (fresh && orient === 'portrait') {
                L.orientation = 'portrait';
                L.pageKinds[L.pageNum] = kind;
                L.drawHeader();
            } else {
                if (fresh) dropFirst = true;
                L.addPage(orient);
            }
            fresh = false;
            flow = kind;
        }
        // One-line form stub ("(left blank)", "Not applicable — …") under the
        // module's heading: on the current form page when it fits there,
        // else on a new portrait form page. Returns the page it is on.
        function formStub(id, text) {
            afterHeader = false;
            if (flow !== 'form' || L.y + 24 > L.ph - L.mb) startPage('form');
            L.spacer(4);
            L.h1(modLabel(id));
            const page = L.pageNum;
            L.para(text, { color: L.MUTED, style: 'italic' });
            return page;
        }
        // Prose continues on the current essay page (a line apart), or
        // starts a fresh one
        function enterEssay(newPage) {
            const wasHeader = afterHeader;
            afterHeader = false;
            if (flow !== 'essay' || newPage) { startPage('essay'); return; }
            if (!wasHeader && !L.atPageTop()) L.y += PROSE_LH;
        }

        plan.forEach(function (b) {
            try {
                if (b.kind === 'page') {
                    afterHeader = false;
                    startPage('page');
                    if (b.id === 'rubric') rubricAt = drawRubricPage(L, packet, profile);
                    else if (b.id === 'divider') drawDividerPage(L, student, profile);
                    return;
                }
                if (b.kind === 'essayHeader') {
                    enterEssay(false);
                    R_ESSAY.essayHeader(L, packet, profile);
                    afterHeader = true;
                    return;
                }
                if (b.kind === 'na') {
                    // One note per module (a multi-part module has a block per part)
                    if (naShown[b.mod]) return;
                    naShown[b.mod] = true;
                    if (b.style === 'essay') {
                        enterEssay(false);
                        L.pHeading(b.mod === 'references' ? 'References'
                            : (b.mod === 'carePlan' ? ((FORM.ESSAY && FORM.ESSAY.CARE_PLAN_TITLE) || 'Nursing Care Plan') : modLabel(b.mod)),
                            { align: 'center', keep: 1 });
                        L.pPara(naText(b.reason), { style: 'italic', color: L.MUTED });
                    } else {
                        formStub(b.mod, naText(b.reason));
                    }
                    return;
                }
                const modState = (state[b.mod] && typeof state[b.mod] === 'object') ? state[b.mod] : {};
                if (b.kind === 'essay' && R_ESSAY[b.mod]) {
                    enterEssay(b.newPage);
                    L.touchFirst = null; L.touchLast = null;
                    R_ESSAY[b.mod](L, modState, { part: b.part, profile: profile });
                    record(b.rubric, L.touchFirst, L.touchLast);
                    return;
                }
                // Form block (as in the standard packet)
                afterHeader = false;
                const renderer = R_PDF[b.mod];
                if (!renderer) return;
                const mod = CAP.MODULE_BY_ID && CAP.MODULE_BY_ID[b.mod];
                if (b.mod !== 'info' && !(mod && mod.printBlank) && !moduleHasData(modState)) {
                    const at = formStub(b.mod, '(left blank)');
                    record(b.rubric, at, L.pageNum);
                    return;
                }
                startPage('form', orientationFor(b.mod));
                const first = L.pageNum;
                renderer(L, modState, { profile: profile, meta: packet.meta || {}, sex: sex });
                record(b.rubric, first, L.pageNum);
            } catch (e) {
                console.error('[CAP PDF] render failed for block ' + (b.mod || b.id || b.kind), e);
                L.para('(error rendering ' + (b.mod || b.id || b.kind) + ': ' + (e.message || e) + ')', { color: [180, 30, 30], style: 'italic' });
            }
        });

        if (dropFirst) {
            doc.deletePage(1);
            L.pageKinds.splice(1, 1);
            Object.keys(pages).forEach(function (k) { pages[k].first -= 1; pages[k].last -= 1; });
        }
        if (rubricAt) fillRubricPages(L, profile, rubricAt, pages);
        // Footer with "Page i of n" on every page. The Times essay pages keep
        // their plain centred page number (they are the instructor's
        // template, untouched).
        const n = doc.getNumberOfPages();
        for (let i = 1; i <= n; i++) {
            doc.setPage(i);
            if (L.pageKinds[i] === 'essay') {
                const w = doc.internal.pageSize.getWidth();
                const h = doc.internal.pageSize.getHeight();
                L.setText(L.MUTED, 8, 'normal', 'helvetica');
                doc.text('Page ' + i + ' of ' + n, w / 2, h - 8, { align: 'center' });
            } else {
                L.footer(i, n);
            }
        }
        doc.save(CAP.profileFileName(profile, info) + '.pdf');
    }

    // ------------------------------------------------------------------
    // Main generate()
    // ------------------------------------------------------------------
    // generate(packet) -> Promise, resolved once the PDF is saved. The Noto
    // Sans font is fetched on the first export (4 s cap, then Helvetica);
    // after that the PDF is built synchronously inside the call.
    function generate(packet) {
        if (!window.jspdf || !window.jspdf.jsPDF) {
            throw new Error('jsPDF not loaded — editor must lazy-load it before calling CAP_PDF.generate()');
        }
        function run() {
            try { build(packet); } finally { ACTIVE_DOC = null; }
        }
        if (pdfFontData) return new Promise(function (resolve) { run(); resolve(); });
        return loadFont().then(run, function (e) {
            console.warn('[CAP PDF] font not loaded, using Helvetica:', e && e.message);
            run();
        });
    }

    function build(packet) {
        // A course-profile packet (meta.profile) prints in its own order and
        // style; everything below is the standard packet.
        const profile = (CAP && typeof CAP.profileFor === 'function') ? CAP.profileFor(packet && packet.meta) : null;
        if (profile) return generateProfile(packet, profile);
        const jsPDF = window.jspdf.jsPDF;
        const doc = new jsPDF({ unit: 'mm', format: PAGE_FORMAT, orientation: 'portrait' });
        PERSON = (CAP && CAP.personWord) ? CAP.personWord(packet.meta) : 'patient';
        const sans = useFont(doc);
        ACTIVE_DOC = doc;
        const L = makeLayout(doc, sans);
        {
            const info0 = (packet.state && packet.state.info) || {};
            const meta0 = packet.meta || {};
            const student0 = String(info0.student_name || '').trim();
            L.headLeft = dotJoin(['Clinical Assessment Packet', info0.res_initials || meta0.residentInitials || '']);
            L.headRight = dotJoin([student0, info0.course || meta0.course || '']);
            L.footLeft = dotJoin(['Clinical Assessment Packet', student0, fmtDate(info0.date || meta0.date || '')]);
            doc.setProperties({ title: 'Clinical Assessment Packet - ' + (meta0.title || packetFallbackTitle(packet)),
                subject: 'Clinical Assessment Packet', author: student0, creator: 'BendBSN' });
            if (doc.setLanguage) doc.setLanguage('en-US');
        }

        drawCoverPage(L, packet);

        // Walk enabled modules in the Word form's order (not the order they
        // were switched on)
        const enabled = orderForPdf((packet.meta && packet.meta.enabledModules) || []);
        for (let i = 0; i < enabled.length; i++) {
            const modId = enabled[i];
            const renderer = R_PDF[modId];
            if (!renderer) continue;
            const modState = (packet.state && packet.state[modId]) || {};
            const mod = CAP && CAP.MODULE_BY_ID && CAP.MODULE_BY_ID[modId];
            // Print mode (meta.printModes; 'include' unless the packet set one):
            // Leave out = skip; N/A = a one-line stub like "(left blank)".
            // Patient Info always prints here: the cover box above already
            // shows it (a mode left over from a removed course profile is
            // ignored; the editor offers no choice for it without one).
            const mode = (modId !== 'info' && CAP && typeof CAP.printModeFor === 'function') ? CAP.printModeFor(packet.meta, modId, null) : 'include';
            if (mode === 'omit') continue;
            if (mode === 'na') {
                L.spacer(4);
                L.h1((mod && mod.label) || modId);
                L.para(naText(CAP.naReasonFor ? CAP.naReasonFor(packet.meta, modId) : ''), { color: L.MUTED, style: 'italic' });
                continue;
            }
            // A module the student left blank gets a one-line stub on the current
            // page instead of its own page — no blank "(none)" pages and no
            // misleading "Total 0 / Low Risk" score boxes — while still showing
            // the instructor that the section was enabled. Grids the instructor
            // grades cell by cell (printBlank) print their blank form instead.
            if (modId !== 'info' && !(mod && mod.printBlank) && !moduleHasData(modState)) {
                L.spacer(4);
                L.h1((mod && mod.label) || modId);
                L.para('(left blank)', { color: L.MUTED, style: 'italic' });
                continue;
            }
            // Start each module on a new page for clean section breaks; a
            // landscape module always gets a fresh (landscape) page.
            const orient = orientationFor(modId);
            L.curBand = null;
            if (orient === 'landscape' || L.orientation !== 'portrait' || i > 0 || L.y > 90) L.addPage(orient);
            try {
                renderer(L, modState);
            } catch (e) {
                console.error('[CAP PDF] render failed for module ' + modId, e);
                L.para('(error rendering ' + modId + ': ' + (e.message || e) + ')', { color: [180, 30, 30], style: 'italic' });
            }
        }

        // Footer with "Page i of n" on every page (the count is known now)
        const n = doc.getNumberOfPages();
        for (let p = 1; p <= n; p++) {
            doc.setPage(p);
            L.footer(p, n);
        }

        // Filename — CAP_{Patient code}_{Date}_{LastName}.pdf
        const info = (packet.state && packet.state.info) || {};
        const meta = packet.meta || {};
        const initials = sanitizeForFilename(info.res_initials || meta.residentInitials || 'UNK');
        const date = sanitizeForFilename(info.date || meta.date || localISODate());
        const lastName = sanitizeForFilename(lastNameOf(info.student_name) || 'student');
        doc.save('CAP_' + initials + '_' + date + '_' + lastName + '.pdf');
    }

    function localISODate() {
        const d = new Date(); // local calendar date, not UTC
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    function lastNameOf(full) {
        if (!full) return '';
        const parts = String(full).trim().split(/\s+/);
        return parts[parts.length - 1] || '';
    }
    function sanitizeForFilename(s) {
        return String(s || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'x';
    }

    // loadFont: optional warm-up (the editor or a test can call it first)
    window.CAP_PDF = { generate: generate, loadFont: loadFont };
})();
