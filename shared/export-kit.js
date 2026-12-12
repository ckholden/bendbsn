/*
 * BendBSN export kit: one house style ("Clinical Chart") for every export.
 * Plain JS, no Firebase. Pages load it on demand before building a PDF or
 * Word file. window.BsnExport = { THEME, fmtDate, fileSafe, pdf, docx }.
 *
 * PDF side: BsnExport.pdf.create(doc, opts) returns a writer that keeps the
 * cursor (y, in mm) and draws the masthead, field grid, kv rows, section
 * bands, tables, rich text and the signature row, then finalize() adds the
 * running header (pages 2+) and the footer with "Page X of Y" on every page.
 *
 * Word side: BsnExport.docx.kit(docx) returns builders for the same blocks
 * (docx 8.5.0 objects).
 *
 * US Letter. Colours and sizes come from THEME only.
 */
(function () {
    'use strict';

    var THEME = {
        INK: [35, 40, 43], ACCENT: [47, 107, 95], BAND: [221, 229, 217],
        MUTED: [79, 88, 83], RULE: [122, 132, 127], HAIR: [163, 172, 167],
        hex: { INK: '23282B', ACCENT: '2F6B5F', BAND: 'DDE5D9', MUTED: '4F5853', RULE: '7A847F', HAIR: 'A3ACA7' },
        // PDF geometry, mm (Letter 215.9 x 279.4)
        PW: 215.9, PH: 279.4, M: 15.9, CW: 184.1,
        TOP1: 14, TOP2: 16, LIMIT: 264.6,
        HEAD_BASE: 9.5, HEAD_RULE: 11.2, FOOT_RULE: 268.5, FOOT_BASE: 272.5,
        // line weights, mm
        W_MAST: 0.44, W_HEAVY: 0.35, W_FRAME: 0.26, W_THIN: 0.18
    };

    function pad2(n) { return String(n).padStart(2, '0'); }
    // MM/DD/YYYY from a Date or from 'M/D/YY', 'M/D/YYYY', 'YYYY-MM-DD'
    function fmtDate(v) {
        if (v instanceof Date) return pad2(v.getMonth() + 1) + '/' + pad2(v.getDate()) + '/' + v.getFullYear();
        var s = String(v || '').trim(), m;
        if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return pad2(m[2]) + '/' + pad2(m[3]) + '/' + m[1];
        if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/))) {
            var y = m[3].length === 2 ? '20' + m[3] : m[3];
            return pad2(m[1]) + '/' + pad2(m[2]) + '/' + y;
        }
        return s;
    }
    // Filename-safe piece: accents transliterated (José -> Jose), other
    // characters become '-'.
    function fileSafe(v) {
        return String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
            .replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    }
    // ' · ' join that drops empty parts (and their separator)
    function dotJoin(parts) { return parts.filter(function (p) { return p != null && String(p).trim() !== ''; }).join('  ·  '); }

    // ───────────────────────────── PDF ─────────────────────────────
    var PT = 0.3528; // mm per point

    function hexToRgb(hex) {
        if (!hex || typeof hex !== 'string') return null;
        var m = hex.match(/^#?([0-9a-f]{6})$/i);
        if (!m) return null;
        var n = parseInt(m[1], 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    function styleOf(r) {
        if (r.bold && r.italic) return 'bolditalic';
        if (r.bold) return 'bold';
        if (r.italic) return 'italic';
        return 'normal';
    }

    function createPdf(doc, opts) {
        opts = opts || {};
        var T = THEME, M = T.M, CW = T.CW;
        var FONT = opts.font || 'helvetica';
        var W = {
            y: T.TOP1,
            band: null,          // band to repeat with "(cont.)" after a page break
            onNewPage: null      // extra redraw after the band (a table header)
        };

        function ink(c) { doc.setTextColor(c[0], c[1], c[2]); }
        function draw(c) { doc.setDrawColor(c[0], c[1], c[2]); }
        function fill(c) { doc.setFillColor(c[0], c[1], c[2]); }
        function font(style, size) { doc.setFont(FONT, style || 'normal'); doc.setFontSize(size); }
        function hline(x1, x2, y, w, c) { doc.setLineWidth(w); draw(c); doc.line(x1, y, x2, y); }
        function vline(x, y1, y2, w, c) { doc.setLineWidth(w); draw(c); doc.line(x, y1, x, y2); }
        // Baseline inside a line box of height h
        function base(top, h) { return top + h * 0.74; }

        function newPage() {
            doc.addPage();
            W.y = T.TOP2;
            if (W.band) drawBand(W.band.letter, W.band.title + ' (cont.)', W.band.meta, true);
            if (W.onNewPage) W.onNewPage();
        }
        function room() { return T.LIMIT - W.y; }
        function ensureSpace(h) { if (W.y + h > T.LIMIT) { newPage(); return true; } return false; }

        // ── rich text layout: runs -> lines of atoms (no page breaks here) ──
        // Each line: { h, atoms: [{dx, text, style, fs, color, highlight, strike, w}], gap }
        function layoutRuns(runs, width, fs, lh, indent, prefix) {
            var lines = [], cur = { h: lh, atoms: [], gap: 0 }, x = indent || 0, has = false;
            if (prefix) cur.atoms.push(prefix);
            function nl() { lines.push(cur); cur = { h: lh, atoms: [], gap: 0 }; x = indent || 0; has = false; }
            (runs || []).forEach(function (run) {
                if (!run || run.text == null || run.text === '') return;
                var st = styleOf(run);
                font(st, fs);
                String(run.text).split('\n').forEach(function (seg, si) {
                    if (si > 0) nl();
                    if (!seg) return;
                    var toks = seg.match(/\S+|\s+/g) || [];
                    function push(text, tw) {
                        cur.atoms.push({ dx: x, text: text, style: st, fs: fs, color: run.color || null,
                            highlight: run.highlight || null, strike: !!run.strike, w: tw });
                        x += tw; has = true;
                    }
                    toks.forEach(function (tok) {
                        var tw = doc.getTextWidth(tok);
                        if (/^\s+$/.test(tok) && !has) return;
                        if (x + tw > width && has) { nl(); if (/^\s+$/.test(tok)) return; }
                        // a token wider than the line is broken at characters
                        var avail = width - (indent || 0);
                        while (x + tw > width && tok.length > 1) {
                            var n = 1;
                            while (n < tok.length && doc.getTextWidth(tok.slice(0, n + 1)) <= avail) n++;
                            push(tok.slice(0, n), doc.getTextWidth(tok.slice(0, n)));
                            nl();
                            tok = tok.slice(n); tw = doc.getTextWidth(tok);
                        }
                        push(tok, tw);
                    });
                });
            });
            lines.push(cur);
            return lines;
        }
        // blocks from richTextarea.parseForExport -> lines
        function layoutBlocks(blocks, width, o) {
            o = o || {};
            var fs = o.fs || 10, lh = o.lh || 4.8, out = [];
            (blocks || []).forEach(function (b) {
                var ls = [];
                if (b.type === 'heading') {
                    var hs = b.level === 1 ? 11 : 10, hlh = b.level === 1 ? 5.2 : lh;
                    var hr = (b.runs || []).map(function (r) { return Object.assign({}, r, { bold: true, italic: b.level >= 3 ? true : r.italic }); });
                    ls = layoutRuns(hr, width, hs, hlh, 0);
                    if (out.length) out[out.length - 1].gap = Math.max(out[out.length - 1].gap, 1.6);
                    ls[ls.length - 1].gap = 0.8;
                } else if (b.type === 'list') {
                    (b.items || []).forEach(function (runs, i) {
                        var mark = b.ordered ? (i + 1) + '.' : '•';
                        font('normal', fs);
                        var p = { dx: 0, text: mark, style: 'normal', fs: fs, color: null, highlight: null, strike: false, w: doc.getTextWidth(mark) };
                        // indent to the widest marker, so "10." never touches its text
                        var ind = b.ordered ? Math.max(4.2, doc.getTextWidth(b.items.length + '. ')) : 4.2;
                        var il = layoutRuns(runs, width, fs, lh, ind, p);
                        il[il.length - 1].gap = 0.7;
                        ls = ls.concat(il);
                    });
                    ls[ls.length - 1].gap = 1.6;
                } else {
                    ls = layoutRuns(b.runs, width, fs, lh, 0);
                    ls[ls.length - 1].gap = 1.6;
                }
                out = out.concat(ls);
            });
            if (out.length) out[out.length - 1].gap = 0;
            return out;
        }
        function layoutText(text, width, o) {
            o = o || {};
            return layoutRuns([{ text: String(text == null ? '' : text), bold: !!o.bold, italic: !!o.italic, color: o.color || null }],
                width, o.fs || 9, o.lh || 4.2, 0);
        }
        function linesHeight(lines) {
            var h = 0;
            lines.forEach(function (l, i) { h += l.h + (i < lines.length - 1 ? l.gap : 0); });
            return h;
        }
        function paintLine(line, x, top, defColor) {
            var b = base(top, line.h);
            line.atoms.forEach(function (a) {
                if (a.highlight && a.highlight.toLowerCase() !== '#ffffff') {
                    var hc = hexToRgb(a.highlight);
                    if (hc) { fill(hc); var hh = a.fs * 0.42; doc.rect(x + a.dx, b - hh + 0.5, a.w, hh, 'F'); }
                }
                font(a.style, a.fs);
                var c = a.color ? hexToRgb(a.color) : null;
                ink(c || defColor || T.INK);
                doc.text(a.text, x + a.dx, b);
                if (a.strike) { var sy = b - a.fs * PT * 0.3; hline(x + a.dx, x + a.dx + a.w, sy, 0.3, T.INK); }
            });
        }
        // Body text flow at the page level (breaks pages between lines)
        function flow(lines, x) {
            lines.forEach(function (l) {
                ensureSpace(l.h);
                paintLine(l, x, W.y);
                W.y += l.h + l.gap;
            });
        }

        // ── page-1 header ──
        function masthead(family) {
            var b = T.TOP1 + 2.6;
            font('bold', 8); ink(T.ACCENT); doc.text('BendBSN', M, b);
            font('normal', 8); ink(T.MUTED); doc.text(family || '', M + CW, b, { align: 'right' });
            hline(M, M + CW, b + 1.1, T.W_MAST, T.ACCENT);
            W.y = b + 1.1 + 5;
        }
        function title(t, sub) {
            font('bold', 15); ink(T.INK);
            var tl = doc.splitTextToSize(String(t || ''), CW);
            tl.forEach(function (ln, i) { doc.text(ln, M, W.y + 4 + i * 6); });
            W.y += 4 + (tl.length - 1) * 6;
            if (sub) {
                font('normal', 9.5); ink(T.MUTED);
                W.y += 1 + 3.4;
                doc.text(doc.splitTextToSize(String(sub), CW)[0] || '', M, W.y);
            }
            W.y += 3.5 + 1;
        }

        // ── frame: field-grid rows + kv rows in one bordered block ──
        // rows: {grid: [{label, value, span, bold}]} | {kv: label, value|lines, bold, accent, blocks}
        var COL = CW / 4, PADX = 1.3, PADT = 0.9, PADB = 1.1;
        function frame(rows) {
            var laid = rows.map(function (r) {
                if (r.grid) {
                    var x = 0, cells = r.grid.map(function (c) {
                        var w = COL * (c.span || 1);
                        var lines = (c.value != null && String(c.value) !== '')
                            ? layoutText(c.value, w - PADX * 2, { fs: 10, lh: 4.4, bold: !!c.bold }) : [];
                        var cell = { x: x, w: w, label: c.label, lines: lines, h: PADT + 3.0 + linesHeight(lines) + PADB };
                        x += w; return cell;
                    });
                    return { grid: cells, h: Math.max.apply(null, cells.map(function (c) { return c.h; }).concat([PADT + 3.0 + 4.4 + PADB])) };
                }
                var LW = 32;
                font('bold', 8.5);
                var ll = layoutText(r.kv, LW - PADX * 2, { fs: 8.5, lh: 3.8, bold: true });
                var vl = r.blocks ? layoutBlocks(r.blocks, CW - LW - PADX * 2 - (r.accent ? 1.2 : 0), { fs: 10, lh: 4.4 })
                    : layoutText(r.value, CW - LW - PADX * 2 - (r.accent ? 1.2 : 0), { fs: 10, lh: 4.4, bold: !!r.bold });
                return { kv: true, LW: LW, ll: ll, vl: vl, accent: !!r.accent,
                    h: Math.max(linesHeight(ll) + 0.6, linesHeight(vl)) + PADT + PADB };
            });
            var total = laid.reduce(function (s, r) { return s + r.h; }, 0);
            if (total <= T.LIMIT - T.TOP2) ensureSpace(total);
            var top = W.y;
            laid.forEach(function (r, ri) {
                if (W.y + r.h > T.LIMIT) { // a frame taller than the page: close it and go on
                    hline(M, M + CW, W.y, T.W_FRAME, T.INK);
                    newPage(); top = W.y;
                    hline(M, M + CW, W.y, T.W_FRAME, T.INK);
                }
                var y0 = W.y;
                if (ri > 0 && W.y > top) hline(M, M + CW, y0, T.W_THIN, T.RULE);
                if (r.grid) {
                    r.grid.forEach(function (c, ci) {
                        if (ci > 0) vline(M + c.x, y0, y0 + r.h, T.W_THIN, T.RULE);
                        font('normal', 7.5); ink(T.MUTED);
                        doc.text(String(c.label || ''), M + c.x + PADX, y0 + PADT + 2.3);
                        var ly = y0 + PADT + 3.0;
                        c.lines.forEach(function (l) { paintLine(l, M + c.x + PADX, ly); ly += l.h + l.gap; });
                    });
                } else {
                    vline(M + r.LW, y0, y0 + r.h, T.W_THIN, T.RULE);
                    var ly = y0 + PADT + 0.3;
                    r.ll.forEach(function (l) { paintLine(l, M + PADX, ly); ly += l.h; });
                    var vx = M + r.LW + PADX;
                    if (r.accent) { fill(T.ACCENT); doc.rect(M + r.LW + 0.4, y0 + 0.4, 0.7, r.h - 0.8, 'F'); vx += 1.2; }
                    var vy = y0 + PADT;
                    r.vl.forEach(function (l) { paintLine(l, vx, vy); vy += l.h + l.gap; });
                }
                W.y += r.h;
            });
            // outer frame for the part on this page
            doc.setLineWidth(T.W_FRAME); draw(T.INK); doc.rect(M, top, CW, W.y - top, 'S');
            W.y += 3.5;
        }

        // ── section band ──
        function drawBand(letter, t, meta, cont) {
            var H = 6.4, y0 = W.y;
            fill(T.BAND); doc.rect(M, y0, CW, H, 'F');
            hline(M, M + CW, y0, T.W_HEAVY, T.ACCENT);
            var b = y0 + 4.5;
            if (letter) { font('bold', 10); ink(T.ACCENT); doc.text(String(letter), M + 1.5, b); }
            font('bold', 10); ink(T.INK);
            var tx = letter ? M + 8.5 : M + 1.5;
            var maxW = CW - (tx - M) - (meta ? 30 : 2);
            doc.text(doc.splitTextToSize(String(t || ''), maxW)[0] || '', tx, b);
            if (meta) { font('normal', 7.5); ink(T.MUTED); doc.text(String(meta), M + CW - 1.5, b, { align: 'right' }); }
            W.y = y0 + H + 2;
        }
        // keep: room needed under the band (default: 3 body lines).
        // keep 'table': the band waits for the next table() and is drawn with it, so it
        // keeps the table's header and first rows on its page (never left alone at the foot).
        function band(letter, t, meta, keep) {
            W.onNewPage = null;
            if (keep === 'table') { W.pendingBand = { letter: letter, t: t, meta: meta }; return; }
            W.pendingBand = null;
            if (W.y > T.TOP2 + 0.01) W.y += 3.5;
            ensureSpace(6.4 + 2 + (keep == null ? 14.4 : keep));
            W.band = { letter: letter, title: t, meta: meta };
            drawBand(letter, t, meta);
        }
        function endBand() { W.band = null; W.onNewPage = null; W.pendingBand = null; }

        // ── table ──
        // cols: [{title, w (mm, optional), min, align, bold, italic}]
        // rows: [[cell, ...]] where a cell is a string, {text}, {blocks}, or a row
        // {span: text} that runs across every column after the first.
        // o: {header: true, vrules: false, contFirst: false (repeat col 1 with "(cont.)")}
        var CPX = 1.6, CPY = 1.1;
        function colWidths(cols, rows) {
            var fixed = 0, flex = [];
            cols.forEach(function (c, i) { if (c.w) fixed += c.w; else flex.push(i); });
            var widths = cols.map(function (c) { return c.w || 0; });
            if (!flex.length) return widths;
            // natural width of each flexible column, then share what is left
            var nat = flex.map(function (i) {
                font('bold', 8.5);
                var w = doc.getTextWidth(String(cols[i].title || '')) + CPX * 2;
                font('normal', 9);
                rows.forEach(function (r) {
                    if (!Array.isArray(r)) return;
                    var c = r[i]; if (c == null) return;
                    var s = typeof c === 'string' ? c : (c.text || '');
                    w = Math.max(w, Math.min(doc.getTextWidth(s) + CPX * 2, CW));
                });
                return Math.max(w, cols[i].min || 0);
            });
            var left = CW - fixed, sum = nat.reduce(function (a, b) { return a + b; }, 0);
            flex.forEach(function (i, k) { widths[i] = sum <= left ? nat[k] + (left - sum) * (nat[k] / sum) : Math.max(cols[i].min || 10, left * nat[k] / sum); });
            // fix rounding so the row spans exactly CW
            var tot = widths.reduce(function (a, b) { return a + b; }, 0);
            widths[flex[flex.length - 1]] += CW - tot;
            return widths;
        }
        function layoutCell(c, w, col) {
            var inner = w - CPX * 2;
            if (c && c.blocks) return layoutBlocks(c.blocks, inner, { fs: c.fs || 10, lh: c.lh || 4.8 });
            var s = typeof c === 'string' ? c : (c && c.text != null ? c.text : '');
            return layoutText(s, inner, { fs: 9, lh: (c && typeof c === 'object' && c.lh) || 4.2, bold: !!(col && col.bold) || !!(c && typeof c === 'object' && c.bold === true), italic: !!(col && col.italic) });
        }
        function table(cols, rows, o) {
            o = o || {};
            var widths = colWidths(cols, rows);
            var xs = []; widths.reduce(function (x, w, i) { xs[i] = x; return x + w; }, M);
            var header = o.header !== false;
            var hdr = header ? cols.map(function (c, i) {
                return layoutText(c.title || '', widths[i] - CPX * 2, { fs: 8.5, lh: 4.0, bold: true });
            }) : null;
            var hdrH = header ? Math.max.apply(null, hdr.map(linesHeight)) + CPY * 2 : 0;
            var laid = rows.map(function (r) {
                if (!Array.isArray(r)) { // spanning row: first cell + one wide cell
                    var wSpan = CW - widths[0];
                    var cells = [layoutCell(r.first || '', widths[0], cols[0]), layoutCell(r.span, wSpan, null)];
                    return { span: true, cells: cells, h: Math.max(linesHeight(cells[0]), linesHeight(cells[1])) + CPY * 2 };
                }
                var cl = r.map(function (c, i) { return layoutCell(c, widths[i], cols[i]); });
                return { cells: cl, h: Math.max.apply(null, cl.map(linesHeight)) + CPY * 2 };
            });
            function drawHeader() {
                hline(M, M + CW, W.y, T.W_HEAVY, T.INK);
                if (!header) return;
                fill(T.BAND); doc.rect(M, W.y, CW, hdrH, 'F');
                hline(M, M + CW, W.y, T.W_HEAVY, T.INK);
                hdr.forEach(function (ls, i) {
                    var ty = W.y + CPY;
                    ls.forEach(function (l) {
                        var dx = cols[i].align === 'right' ? (widths[i] - CPX * 2 - (l.atoms.length ? l.atoms[l.atoms.length - 1].dx + l.atoms[l.atoms.length - 1].w : 0)) : 0;
                        paintLine(l, xs[i] + CPX + dx, ty); ty += l.h;
                    });
                    if (o.vrules && i > 0) vline(xs[i], W.y, W.y + hdrH, T.W_THIN, T.HAIR);
                });
                W.y += hdrH;
                hline(M, M + CW, W.y, T.W_FRAME, T.INK);
            }
            // header + 2 rows must fit, else start on a new page
            var need = hdrH + (laid[0] ? laid[0].h : 0) + (laid[1] ? laid[1].h : 0) + 1;
            if (W.pendingBand) {
                var pb = W.pendingBand;
                band(pb.letter, pb.t, pb.meta, Math.min(need, T.LIMIT - T.TOP2 - 6.4 - 2 - 0.5));
            }
            if (need <= T.LIMIT - T.TOP2 - 9) ensureSpace(need);
            drawHeader();
            W.onNewPage = drawHeader;
            laid.forEach(function (r, ri) {
                var cellX = r.span ? [xs[0], xs[0] + widths[0]] : xs;
                var cellW = r.span ? [widths[0], CW - widths[0]] : widths;
                var parts = r.cells.map(function (ls) { return ls.slice(); });
                var first = true;
                while (true) {
                    var avail = T.LIMIT - W.y - CPY * 2;
                    var fits = r.h <= T.LIMIT - W.y;
                    if (!fits && first && r.h <= T.LIMIT - T.TOP2 - 6.4 - 4 - hdrH) { newPage(); continue; }
                    // take, per cell, the lines that fit in avail
                    var take = parts.map(function (ls) {
                        var h = 0, n = 0;
                        while (n < ls.length && h + ls[n].h <= avail + 0.01) { h += ls[n].h + ls[n].gap; n++; }
                        return fits ? ls.length : n;
                    });
                    if (!fits && take.every(function (n, k) { return n === 0 && parts[k].length; }) ) { newPage(); continue; }
                    var rowTop = W.y, hUsed = 0;
                    parts.forEach(function (ls, k) {
                        var ty = rowTop + CPY;
                        ls.slice(0, take[k]).forEach(function (l) {
                            var col = r.span ? (k === 0 ? cols[0] : null) : cols[k];
                            var dx = col && col.align === 'right' ? (cellW[k] - CPX * 2 - (l.atoms.length ? l.atoms[l.atoms.length - 1].dx + l.atoms[l.atoms.length - 1].w : 0)) : 0;
                            paintLine(l, cellX[k] + CPX + dx, ty); ty += l.h + l.gap;
                        });
                        hUsed = Math.max(hUsed, ty - rowTop - CPY);
                    });
                    var rh = hUsed + CPY * 2;
                    if (o.vrules && !r.span) for (var vi = 1; vi < xs.length; vi++) vline(xs[vi], rowTop, rowTop + rh, T.W_THIN, T.HAIR);
                    W.y = rowTop + rh;
                    parts = parts.map(function (ls, k) { return ls.slice(take[k]); });
                    if (parts.every(function (ls) { return !ls.length; })) break;
                    // the rest of a tall row goes on the next page
                    hline(M, M + CW, W.y, T.W_FRAME, T.INK);
                    newPage();
                    if (o.contFirst && parts[0].length === 0) parts[0] = layoutCell({ text: (o.contLabel ? o.contLabel(ri) : '') + ' (cont.)' }, cellW[0], cols[0]);
                    first = false;
                }
                if (ri < laid.length - 1) hline(M, M + CW, W.y, T.W_THIN, T.HAIR);
            });
            hline(M, M + CW, W.y, T.W_FRAME, T.INK);
            W.onNewPage = null;
            W.y += 2;
        }

        // ── signature row ──
        function signature(name, when) {
            W.band = null; W.onNewPage = null;
            W.y += 6;
            ensureSpace(16);
            var y0 = W.y, cells = [[90, '', 'Signature'], [60, name || '', 'Printed name, credentials'], [CW - 150, when || '', 'Date / Time']];
            var x = M;
            cells.forEach(function (c) {
                if (c[1]) {
                    font('normal', 9); ink(T.INK);
                    var ls = doc.splitTextToSize(String(c[1]), c[0] - 4).slice(0, 2);
                    ls.forEach(function (ln, i) { doc.text(ln, x, y0 + 8 - (ls.length - 1 - i) * 3.8); });
                }
                hline(x, x + c[0] - 4, y0 + 9.5, T.W_FRAME, T.INK);
                font('normal', 7.5); ink(T.MUTED); doc.text(c[2], x, y0 + 12.6);
                x += c[0];
            });
            W.y = y0 + 14;
        }

        // ── running header (pages 2+) and footer (every page) ──
        function fit(s, maxW) {
            s = String(s || '');
            if (doc.getTextWidth(s) <= maxW) return s;
            while (s.length > 1 && doc.getTextWidth(s + '…') > maxW) s = s.slice(0, -1);
            return s.replace(/\s+$/, '') + '…';
        }
        function finalize(o) {
            o = o || {};
            var n = doc.getNumberOfPages();
            for (var i = 1; i <= n; i++) {
                doc.setPage(i);
                font('normal', 7.5);
                if (i > 1) {
                    var rw = o.headerRight ? doc.getTextWidth(String(o.headerRight)) : 0;
                    ink(T.MUTED);
                    doc.text(fit(o.headerLeft, CW - rw - 8), M, T.HEAD_BASE);
                    if (o.headerRight) doc.text(fit(o.headerRight, CW / 2), M + CW, T.HEAD_BASE, { align: 'right' });
                    hline(M, M + CW, T.HEAD_RULE, T.W_THIN, T.RULE);
                }
                hline(M, M + CW, T.FOOT_RULE, T.W_THIN, T.RULE);
                // "Page X of Y", X and Y bold INK, right-aligned
                var parts = [['Page ', 'normal', T.MUTED], [String(i), 'bold', T.INK], [' of ', 'normal', T.MUTED], [String(n), 'bold', T.INK]];
                var tw = 0;
                parts.forEach(function (p) { font(p[1], 7.5); p.push(doc.getTextWidth(p[0])); tw += p[3]; });
                var px = M + CW - tw;
                parts.forEach(function (p) { font(p[1], 7.5); ink(p[2]); doc.text(p[0], px, T.FOOT_BASE); px += p[3]; });
                font('normal', 7.5); ink(T.MUTED);
                doc.text(fit(o.footerLeft, CW - tw - 8), M, T.FOOT_BASE);
            }
        }

        return {
            T: T, doc: doc,
            get y() { return W.y; }, set y(v) { W.y = v; },
            room: room, ensureSpace: ensureSpace, newPage: newPage,
            layoutBlocks: layoutBlocks, layoutText: layoutText, flow: flow,
            masthead: masthead, title: title, frame: frame,
            band: band, endBand: endBand, table: table,
            signature: signature, finalize: finalize
        };
    }

    // ───────────────────────────── Word ─────────────────────────────
    // Sizes in half-points, widths in DXA (twentieths of a point).
    function docxKit(D) {
        var H = THEME.hex, CWX = 10440;
        var NONE = { style: D.BorderStyle.NONE, size: 0, color: 'FFFFFF' };
        function bd(size, color) { return { style: D.BorderStyle.SINGLE, size: size, color: color }; }
        function run(text, o) { return new D.TextRun(Object.assign({ text: String(text == null ? '' : text) }, o || {})); }

        var styles = {
            default: {
                document: { run: { font: 'Arial', size: 20, color: H.INK }, paragraph: { spacing: { line: 264, after: 80 } } }
            },
            paragraphStyles: [{
                id: 'Band', name: 'Band', basedOn: 'Heading1', next: 'Normal', quickFormat: true,
                run: { font: 'Arial', bold: true, size: 20, color: H.INK },
                paragraph: {
                    shading: { type: D.ShadingType.CLEAR, fill: H.BAND, color: 'auto' },
                    border: { top: bd(8, H.ACCENT) },
                    indent: { left: 85 },
                    spacing: { before: 140, after: 60, line: 264 },
                    keepNext: true, keepLines: true,
                    tabStops: [{ type: D.TabStopType.LEFT, position: 400 }]
                }
            }]
        };
        var numbering = {
            config: [
                { reference: 'bsn-bullet', levels: [
                    { level: 0, format: D.LevelFormat.BULLET, text: '•', alignment: D.AlignmentType.LEFT, style: { paragraph: { indent: { left: 445, hanging: 240 } } } },
                    { level: 1, format: D.LevelFormat.BULLET, text: '–', alignment: D.AlignmentType.LEFT, style: { paragraph: { indent: { left: 805, hanging: 240 } } } }
                ] },
                { reference: 'bsn-num', levels: [
                    { level: 0, format: D.LevelFormat.DECIMAL, text: '%1.', alignment: D.AlignmentType.LEFT, style: { paragraph: { indent: { left: 445, hanging: 260 } } } }
                ] }
            ]
        };
        var listInstance = 0;

        function masthead(family) {
            return new D.Paragraph({
                tabStops: [{ type: D.TabStopType.RIGHT, position: CWX }],
                border: { bottom: Object.assign(bd(10, H.ACCENT), { space: 2 }) },
                spacing: { after: 280 },
                children: [run('BendBSN', { bold: true, size: 16, color: H.ACCENT }),
                    new D.TextRun({ children: [new D.Tab(), String(family || '')], size: 16, color: H.MUTED })]
            });
        }
        function title(t, sub) {
            var out = [new D.Paragraph({ spacing: { after: sub ? 20 : 200 }, keepNext: true, children: [run(t, { bold: true, size: 30 })] })];
            if (sub) out.push(new D.Paragraph({ spacing: { after: 200 }, keepNext: true, children: [run(sub, { size: 19, color: H.MUTED })] }));
            return out;
        }
        function cellMargins() { return { top: 50, bottom: 60, left: 75, right: 75 }; }
        // grid rows [{label, value, span, bold}] and kv rows. Consecutive rows of
        // one kind share a table (grid 4 x 2610, kv 1810 | rest); returns tables.
        function frame(rows) {
            var groups = [];
            rows.forEach(function (r) {
                var kind = r.grid ? 'grid' : 'kv';
                if (!groups.length || groups[groups.length - 1].kind !== kind) groups.push({ kind: kind, rows: [] });
                groups[groups.length - 1].rows.push(r);
            });
            var borders = { top: bd(6, H.INK), bottom: bd(6, H.INK), left: bd(6, H.INK), right: bd(6, H.INK),
                insideHorizontal: bd(4, H.RULE), insideVertical: bd(4, H.RULE) };
            return groups.map(function (g, gi) {
                var b = Object.assign({}, borders);
                if (gi > 0) b.top = bd(4, H.RULE); // shared border with the table above
                var trs = g.rows.map(function (r) {
                    if (r.grid) {
                        return new D.TableRow({ cantSplit: true, children: r.grid.map(function (c) {
                            return new D.TableCell({
                                columnSpan: c.span || 1, width: { size: 2610 * (c.span || 1), type: D.WidthType.DXA }, margins: cellMargins(),
                                children: [new D.Paragraph({ spacing: { after: 0 }, children: [run(c.label, { size: 15, color: H.MUTED })] }),
                                    new D.Paragraph({ spacing: { after: 0 }, children: [run(c.value || '', { bold: !!c.bold })] })]
                            });
                        }) });
                    }
                    var val = r.paragraphs || [new D.Paragraph({ spacing: { after: 0 }, children: [run(r.value || '', { bold: !!r.bold })] })];
                    return new D.TableRow({ cantSplit: true, children: [
                        new D.TableCell({ width: { size: 1810, type: D.WidthType.DXA }, margins: cellMargins(),
                            children: [new D.Paragraph({ spacing: { after: 0 }, children: [run(r.kv, { bold: true, size: 17 })] })] }),
                        new D.TableCell({ width: { size: CWX - 1810, type: D.WidthType.DXA }, margins: cellMargins(),
                            borders: r.accent ? { left: bd(16, H.ACCENT) } : undefined, children: val })
                    ] });
                });
                return new D.Table({ width: { size: CWX, type: D.WidthType.DXA }, layout: D.TableLayoutType.FIXED,
                    columnWidths: g.kind === 'grid' ? [2610, 2610, 2610, 2610] : [1810, CWX - 1810], borders: b, rows: trs });
            });
        }
        function band(letter, t, meta) {
            var ch = [];
            if (letter) ch.push(run(letter, { color: H.ACCENT, bold: true }), new D.TextRun({ children: [new D.Tab()] }));
            ch.push(run(t, { bold: true }));
            if (meta) ch.push(run('   ' + meta, { size: 15, bold: false, color: H.MUTED }));
            return new D.Paragraph({ style: 'Band', children: ch });
        }
        function runsOf(runs, o) {
            o = o || {};
            return (runs || []).map(function (r) {
                var p = { text: r.text, bold: !!r.bold || !!o.bold, italics: !!r.italic || !!o.italics, strike: !!r.strike };
                if (o.size) p.size = o.size;
                if (r.color && /^#[0-9a-f]{6}$/i.test(r.color)) p.color = r.color.slice(1);
                if (r.highlight && /^#[0-9a-f]{6}$/i.test(r.highlight) && r.highlight.toLowerCase() !== '#ffffff')
                    p.shading = { type: D.ShadingType.CLEAR, fill: r.highlight.slice(1).toUpperCase(), color: 'auto' };
                return new D.TextRun(p);
            });
        }
        // rich blocks -> Paragraphs (body indent 85, real Word lists)
        function blocks(bl, o) {
            o = o || {};
            var ind = o.indent == null ? 85 : o.indent, out = [];
            (bl || []).forEach(function (b) {
                if (b.type === 'heading') {
                    out.push(new D.Paragraph({ indent: { left: ind }, spacing: { before: 140, after: 60 }, keepNext: true,
                        children: runsOf(b.runs, { bold: true, italics: b.level >= 3, size: b.level === 1 ? 22 : 20 }) }));
                } else if (b.type === 'list') {
                    var inst = ++listInstance;
                    (b.items || []).forEach(function (runs) {
                        out.push(new D.Paragraph({ spacing: { after: 14 },
                            numbering: b.ordered ? { reference: 'bsn-num', level: 0, instance: inst } : { reference: 'bsn-bullet', level: 0 },
                            children: runsOf(runs) }));
                    });
                } else {
                    out.push(new D.Paragraph({ indent: { left: ind }, spacing: { after: 80 }, children: runsOf(b.runs) }));
                }
            });
            return out;
        }
        // cols [{title, w (DXA), bold, italic, align}], rows [[cell]] or {first, span}
        // a cell is a string or {paragraphs}
        function table(cols, rows, o) {
            o = o || {};
            var widths = cols.map(function (c) { return c.w; });
            var free = CWX - widths.reduce(function (s, w) { return s + (w || 0); }, 0);
            var nFlex = widths.filter(function (w) { return !w; }).length;
            widths = widths.map(function (w) { return w || Math.floor(free / nFlex); });
            widths[widths.length - 1] += CWX - widths.reduce(function (a, b) { return a + b; }, 0);
            var M = { top: 40, bottom: 40, left: 90, right: 90 };
            function cellParas(c, col) {
                if (c && c.paragraphs) return c.paragraphs;
                var s = typeof c === 'string' ? c : (c && c.text != null ? c.text : '');
                return [new D.Paragraph({ spacing: { after: 0, line: 252 }, alignment: col && col.align === 'right' ? D.AlignmentType.RIGHT : undefined,
                    children: [run(s, { size: 18, bold: !!(col && col.bold) || !!(c && typeof c === 'object' && c.bold === true), italics: !!(col && col.italic) })] })];
            }
            var trs = [];
            var vr = o.vrules ? bd(4, H.HAIR) : NONE;
            if (o.header !== false) {
                trs.push(new D.TableRow({ tableHeader: true, cantSplit: true, children: cols.map(function (c, i) {
                    return new D.TableCell({ width: { size: widths[i], type: D.WidthType.DXA }, margins: M,
                        shading: { type: D.ShadingType.CLEAR, fill: H.BAND, color: 'auto' },
                        borders: { bottom: bd(6, H.INK) },
                        children: [new D.Paragraph({ spacing: { after: 0 }, alignment: c.align === 'right' ? D.AlignmentType.RIGHT : undefined,
                            children: [run(c.title || '', { bold: true, size: 17 })] })] });
                }) }));
            }
            rows.forEach(function (r) {
                if (!Array.isArray(r)) {
                    trs.push(new D.TableRow({ cantSplit: true, children: [
                        new D.TableCell({ width: { size: widths[0], type: D.WidthType.DXA }, margins: M, children: cellParas(r.first || '', cols[0]) }),
                        new D.TableCell({ columnSpan: cols.length - 1, width: { size: CWX - widths[0], type: D.WidthType.DXA }, margins: M, children: cellParas(r.span, null) })
                    ] }));
                    return;
                }
                trs.push(new D.TableRow({ cantSplit: !o.allowSplit, children: r.map(function (c, i) {
                    return new D.TableCell({ width: { size: widths[i], type: D.WidthType.DXA }, margins: M, children: cellParas(c, cols[i]) });
                }) }));
            });
            return new D.Table({
                width: { size: CWX, type: D.WidthType.DXA }, layout: D.TableLayoutType.FIXED, columnWidths: widths,
                borders: { top: bd(8, H.INK), bottom: bd(6, H.INK), left: NONE, right: NONE,
                    insideHorizontal: bd(4, H.HAIR), insideVertical: vr },
                rows: trs
            });
        }
        function spacer(after) { return new D.Paragraph({ spacing: { after: after == null ? 60 : after }, children: [] }); }
        function signature(name, when) {
            // three underlined cells with narrow gaps between them
            var w = [4600, 240, 3200, 240, 2160];
            var line = { bottom: bd(6, H.INK), top: NONE, left: NONE, right: NONE };
            var off = { bottom: NONE, top: NONE, left: NONE, right: NONE };
            function cell(i, text, b, sz, color, bottom) {
                return new D.TableCell({ width: { size: w[i], type: D.WidthType.DXA }, borders: b,
                    verticalAlign: bottom ? D.VerticalAlign.BOTTOM : D.VerticalAlign.TOP,
                    margins: { top: 0, bottom: 30, left: 0, right: 0 },
                    children: [new D.Paragraph({ spacing: { after: 0 }, children: [run(text, { size: sz, color: color })] })] });
            }
            return new D.Table({
                width: { size: CWX, type: D.WidthType.DXA }, layout: D.TableLayoutType.FIXED, columnWidths: w,
                borders: { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE },
                rows: [
                    new D.TableRow({ cantSplit: true, height: { value: 520, rule: D.HeightRule.ATLEAST }, children: [
                        cell(0, '', line, 18, null, true), cell(1, '', off, 18), cell(2, name || '', line, 18, null, true),
                        cell(3, '', off, 18), cell(4, when || '', line, 18, null, true)] }),
                    new D.TableRow({ cantSplit: true, children: [cell(0, 'Signature', off, 15, H.MUTED), cell(1, '', off, 15),
                        cell(2, 'Printed name, credentials', off, 15, H.MUTED), cell(3, '', off, 15), cell(4, 'Date / Time', off, 15, H.MUTED)] })
                ]
            });
        }
        function runningHeader(left, right) {
            return new D.Header({ children: [new D.Paragraph({
                tabStops: [{ type: D.TabStopType.RIGHT, position: CWX }],
                border: { bottom: Object.assign(bd(4, H.RULE), { space: 4 }) }, spacing: { after: 0 },
                children: [run(left || '', { size: 15, color: H.MUTED }), new D.TextRun({ children: [new D.Tab(), String(right || '')], size: 15, color: H.MUTED })]
            })] });
        }
        function footer(left) {
            return new D.Footer({ children: [new D.Paragraph({
                tabStops: [{ type: D.TabStopType.RIGHT, position: CWX }],
                border: { top: Object.assign(bd(4, H.RULE), { space: 4 }) }, spacing: { after: 0 },
                children: [run(left || '', { size: 15, color: H.MUTED }),
                    new D.TextRun({ children: [new D.Tab(), 'Page '], size: 15, color: H.MUTED }),
                    new D.TextRun({ children: [D.PageNumber.CURRENT], size: 15, bold: true, color: H.INK }),
                    new D.TextRun({ text: ' of ', size: 15, color: H.MUTED }),
                    new D.TextRun({ children: [D.PageNumber.TOTAL_PAGES], size: 15, bold: true, color: H.INK })]
            })] });
        }
        function document(o) {
            return new D.Document({
                creator: o.creator || 'BendBSN', title: o.title || '', description: o.description || '',
                styles: styles, numbering: numbering,
                sections: [{
                    properties: { titlePage: true, page: {
                        size: { width: 12240, height: 15840, orientation: D.PageOrientation.PORTRAIT },
                        margin: { top: 1008, bottom: 1008, left: 900, right: 900, header: 504, footer: 504 } } },
                    headers: { first: new D.Header({ children: [new D.Paragraph({ children: [] })] }), default: runningHeader(o.headerLeft, o.headerRight) },
                    footers: { first: footer(o.footerLeft), default: footer(o.footerLeft) },
                    children: o.children
                }]
            });
        }
        return { run: run, masthead: masthead, title: title, frame: frame, band: band, blocks: blocks, runsOf: runsOf,
            table: table, spacer: spacer, signature: signature, document: document };
    }

    window.BsnExport = { THEME: THEME, fmtDate: fmtDate, fileSafe: fileSafe, dotJoin: dotJoin,
        pdf: { create: createPdf }, docx: { kit: docxKit } };
})();
