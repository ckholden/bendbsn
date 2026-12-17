/* =============================================================
   BendBSN shared medication search (Dec 2026)

   window.BsnMeds
     search(query) -> Promise<Result[]>
         Result: { label, generic, brand, entry, source }
           entry  = the formulary entry (shared/med-formulary.js) or null
           source = 'formulary' | 'rxnorm'
     suggest(query) -> Promise<string[]>   spelling suggestions, only for no-match
     orders(result) -> Promise<string[]>   order choices: formulary typical
                                           orders first, then RxNorm strengths
     classes(result|text) -> Promise<{ therapeutic, pharmacologic, text } | null>
     highAlert(result|text) -> '' | 'all' | 'iv' | 'inj' | 'iv_sc'  (inj = IV, IM or SUBQ)
     entryFor(text) -> formulary entry for the drug an order text starts with

   Why it is built this way: the old RN Notes / packet search used RxNav's
   approximateTerm, which is a fuzzy matcher over every RxNorm string and
   returns dose-form groups, veterinary brands and near-miss drugs ("metop"
   -> metyrapone). This module searches, in order:
     1. the curated formulary (shared/med-formulary.js): label-verified
        generic, US brands, floor abbreviations (APAP, KCl), classes, ISMP
        high-alert flag and typical adult orders;
     2. RxNorm's prescribable display-name list (RxNav /Prescribe/displaynames,
        current US prescribable drugs only), prefix match on whole words.
   Spelling suggestions are offered only when nothing matches, never mixed in.
   ============================================================= */
(function () {
    'use strict';
    if (window.BsnMeds) return;

    const RX = 'https://rxnav.nlm.nih.gov/REST/';
    const NAMES_URL = RX + 'Prescribe/displaynames.json';
    const NAMES_KEY = 'bendbsn_rx_names_v1';
    const NAMES_TTL = 7 * 24 * 3600 * 1000;
    const MAX = 8;

    function F() { return Array.isArray(window.BSN_MED_FORMULARY) ? window.BSN_MED_FORMULARY : []; }
    function norm(s) {
        return String(s == null ? '' : s).toLowerCase()
            .replace(/[‐-―]/g, '-')
            .replace(/[^a-z0-9%/.\- ]+/g, ' ').replace(/\s+/g, ' ').trim();
    }
    function cap1(s) { s = String(s || ''); return s.charAt(0).toUpperCase() + s.slice(1); }
    // Display a generic with its Tall Man letters kept: "hydrALAZINE", not "HydrALAZINE"
    function showGeneric(g) {
        g = String(g || '');
        // "potassium chloride (IV)" -> "Potassium chloride, IV"
        g = g.replace(/\s*\((IV|oral)\)\s*$/i, ', $1');
        return /^[a-z]/.test(g) && !/^[a-z]+[A-Z]/.test(g) ? cap1(g) : g;
    }

    // ---------- fetch helpers ----------
    const cache = new Map();
    function getJSON(url) {
        if (cache.has(url)) return cache.get(url);
        const p = fetch(url).then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
        });
        cache.set(url, p);
        p.catch(function () { cache.delete(url); });
        return p;
    }

    // ---------- RxNorm prescribable names (lazy, cached 7 days) ----------
    let namesP = null;
    function names() {
        if (namesP) return namesP;
        namesP = new Promise(function (resolve) {
            try {
                const raw = localStorage.getItem(NAMES_KEY);
                if (raw) {
                    const o = JSON.parse(raw);
                    if (o && o.t && Date.now() - o.t < NAMES_TTL && Array.isArray(o.n) && o.n.length > 1000) {
                        resolve(o.n); return;
                    }
                }
            } catch (e) {}
            getJSON(NAMES_URL).then(function (d) {
                const list = (d && d.displayTermsList && d.displayTermsList.term || [])
                    // Kits, dose packs and starter packs carry digits; they are not drugs to pick
                    .filter(function (n) { return typeof n === 'string' && !/\d/.test(n); });
                try { localStorage.setItem(NAMES_KEY, JSON.stringify({ t: Date.now(), n: list })); } catch (e) {}
                resolve(list);
            }).catch(function () { namesP = null; resolve([]); });
        });
        return namesP;
    }

    // ---------- formulary matching ----------
    // Lower score = better
    function scoreEntry(e, q) {
        const g = norm(e.g);
        const brands = (e.b || []).map(norm);
        const aliases = (e.a || []).map(norm);
        if (g === q) return 0;
        if (brands.indexOf(q) !== -1) return 1;
        if (aliases.indexOf(q) !== -1) return 2;
        if (g.indexOf(q) === 0) return 3;
        if (brands.some(function (b) { return b.indexOf(q) === 0; })) return 4;
        if (q.length >= 3 && aliases.some(function (a) { return a.indexOf(q) === 0; })) return 5;
        if (q.length >= 3 && g.split(/[ /-]+/).some(function (w) { return w.indexOf(q) === 0; })) return 6;
        return -1;
    }
    function brandHit(e, q) {
        return (e.b || []).filter(function (b) { return norm(b).indexOf(q) === 0; })[0] || '';
    }
    function fromEntry(e, q) {
        // A brand is shown only when the student typed it ("zofran" ->
        // "Ondansetron (Zofran)"). Otherwise the generic alone: an entry's
        // first brand can be one dose form (MS Contin, Sprix, Pacerone) and
        // would sit next to an IV order in the note.
        const b = q ? brandHit(e, q) : '';
        return { label: showGeneric(e.g) + (b ? ' (' + b + ')' : ''), generic: e.g, brand: b, entry: e, source: 'formulary' };
    }
    // Salt / form words: "magnesium sulfate" must not match the magnesium
    // oxide entry through its alias "magnesium".
    const SALT_WORDS = /^(sulfate|oxide|chloride|phosphate|citrate|gluconate|carbonate|acetate|bicarbonate|lactate|hydroxide|succinate|tartrate|sodium|potassium|calcium|hydrochloride|hcl|bromide|decanoate|er|xr|xl|sr|cr|la|dr)$/;
    function tagOf(e) { const m = /\((IV|oral)\)\s*$/i.exec(e.g); return m ? m[1].toLowerCase() : ''; }
    // route: optional, the route the student chose. Breaks ties between an
    // "(IV)" and an "(oral)" entry of the same drug (KCl).
    function entryFor(text, route) {
        const t = norm(text);
        if (!t) return null;
        let cands = [], bestLen = 0;
        F().forEach(function (e) {
            const gn = norm(e.g);
            [e.g].concat(e.b || [], e.a || []).forEach(function (n) {
                const k = norm(n);
                if (k.length < 3 || k.length < bestLen) return;
                if (t !== k && t.indexOf(k + ' ') !== 0) return;
                if (t !== k) {
                    const next = t.slice(k.length + 1).split(' ')[0];
                    if (SALT_WORDS.test(next) && (' ' + gn + ' ').indexOf(' ' + next + ' ') === -1) return;
                }
                if (k.length > bestLen) { cands = []; bestLen = k.length; }
                if (cands.indexOf(e) === -1) cands.push(e);
            });
        });
        // The "(IV)" and "(oral)" entries of one drug compete as equals
        cands.slice().forEach(function (c) {
            if (!tagOf(c)) return;
            const base = norm(c.g.replace(/\s*\((IV|oral)\)\s*$/i, ''));
            F().forEach(function (e) {
                if (cands.indexOf(e) === -1 && tagOf(e) && norm(e.g.replace(/\s*\((IV|oral)\)\s*$/i, '')) === base) cands.push(e);
            });
        });
        if (cands.length <= 1) return cands[0] || null;
        const r = String(route || '') + ' ' + String(text || '');
        const wantIv = IV_ROUTE.test(String(route || '')) || (!route && /\b(IV|IVPB|IVP|intravenous|infusion|drip)\b/i.test(text));
        const wantOral = /^(PO|SL)$/i.test(String(route || '')) || (!route && /\b(PO|oral|by mouth|tablet|capsule)\b/i.test(r));
        const pick = cands.filter(function (e) { const g = tagOf(e); return (wantIv && g === 'iv') || (wantOral && g === 'oral'); })[0];
        return pick || cands[0];
    }

    // ---------- search ----------
    function search(query) {
        const q = norm(query);
        if (q.length < 2) return Promise.resolve([]);
        const hits = [];
        F().forEach(function (e) {
            const s = scoreEntry(e, q);
            if (s >= 0) hits.push({ s: s, e: e });
        });
        hits.sort(function (a, b) { return a.s - b.s || norm(a.e.g).localeCompare(norm(b.e.g)); });
        const out = hits.slice(0, MAX).map(function (h) { return fromEntry(h.e, q); });
        // The checked list answers most searches. RxNorm names are added only
        // when it found fewer than two drugs, and then at most three that start
        // with what was typed, so the list stays short and on target.
        if (out.length >= 2 || (out.length && q.length < 4)) return Promise.resolve(out);
        const room = Math.min(MAX - out.length, out.length ? 3 : MAX);
        // Generic bases of listed drugs ("heparin", "potassium chloride")
        const bases = F().map(function (e) { return norm(e.g.replace(/\s*\((IV|oral)\)\s*$/i, '')); });
        // Known names already shown: a formulary generic, brand or alias is never listed twice
        const known = new Set();
        F().forEach(function (e) { [e.g].concat(e.b || []).forEach(function (n) { known.add(norm(n)); }); });
        return names().then(function (list) {
            const single = [], combo = [];
            const wantCombo = q.indexOf('/') !== -1;
            for (let i = 0; i < list.length; i++) {
                const n = list[i], k = n.toLowerCase();
                if (k.indexOf(q) !== 0 && k.indexOf(' ' + q) === -1 && k.indexOf('/' + q) === -1) continue;
                if (known.has(k)) continue;
                const isCombo = k.indexOf(' / ') !== -1;
                // Combination products only when the student typed their start
                // A combination led by a listed drug ("heparin / taurolidine") only when "/" is typed
                if (isCombo) {
                    const lead = bases.some(function (b) { return k.indexOf(b + ' ') === 0; });
                    if (wantCombo || (k.indexOf(q) === 0 && !lead)) combo.push(n);
                    continue;
                }
                single.push(n);
            }
            function rank(n) { return n.toLowerCase().indexOf(q) === 0 ? 0 : 1; }
            single.sort(function (a, b) { return rank(a) - rank(b) || a.length - b.length || a.localeCompare(b); });
            combo.sort(function (a, b) { return a.length - b.length || a.localeCompare(b); });
            let added = 0;
            single.concat(combo.slice(0, 3)).forEach(function (n) {
                if (added >= room) return;
                const k = n.toLowerCase();
                // A salt or source variant of a listed drug ("heparin sodium, porcine").
                // Other drugs of the same family ("insulin glulisine") still show.
                if (k.indexOf(' / ') === -1 && bases.some(function (b) { return k === b || k.indexOf(b + ' ') === 0 || k.indexOf(b + ',') === 0; })) return;
                if (out.length && k.indexOf(q) !== 0) return;
                out.push({ label: showGeneric(n), generic: n, brand: '', entry: null, source: 'rxnorm' });
                added++;
            });
            return out;
        });
    }

    function suggest(query) {
        const q = String(query || '').trim();
        if (q.length < 3) return Promise.resolve([]);
        return getJSON(RX + 'spellingsuggestions.json?name=' + encodeURIComponent(q)).then(function (d) {
            const s = (d && d.suggestionGroup && d.suggestionGroup.suggestionList && d.suggestionGroup.suggestionList.suggestion) || [];
            return s.slice(0, 4);
        }).catch(function () { return []; });
    }

    // ---------- RxNorm detail ----------
    function rxcuiFor(name) {
        return getJSON(RX + 'rxcui.json?name=' + encodeURIComponent(name) + '&search=2').then(function (d) {
            const ids = d && d.idGroup && d.idGroup.rxnormId;
            return ids && ids[0] ? ids[0] : '';
        }).catch(function () { return ''; });
    }
    function props(groups, tty) {
        const out = [];
        (groups || []).forEach(function (g) {
            if ((!tty || g.tty === tty) && g.conceptProperties) g.conceptProperties.forEach(function (p) { if (p && p.name) out.push(p); });
        });
        return out;
    }
    function humanize(name) {
        return String(name)
            .replace(/\b24 HR\b/g, '24-hr').replace(/\b12 HR\b/g, '12-hr')
            .replace(/\bMG\b/g, 'mg').replace(/\bMCG\b/g, 'mcg').replace(/\bML\b/g, 'mL')
            .replace(/\bUNT\b/g, 'units').replace(/\bMEQ\b/g, 'mEq')
            .replace(/\b([A-Z][a-z]+)\b/g, function (w) { return w.toLowerCase(); });
    }
    function strengthNum(n) { const m = /([\d.]+)\s*(MG|MCG|UNT|MEQ)/.exec(n); return m ? parseFloat(m[1]) : 0; }
    // For a brand typed from the RxNorm list, find its generic ingredient
    function resolve(result) {
        if (result.entry || result._resolved) return Promise.resolve(result);
        return rxcuiFor(result.generic).then(function (id) {
            if (!id) return result;
            return getJSON(RX + 'rxcui/' + id + '/related.json?tty=IN+BN').then(function (d) {
                const groups = d && d.relatedGroup && d.relatedGroup.conceptGroup;
                const ins = props(groups, 'IN');
                const bns = props(groups, 'BN').map(function (p) { return p.name.toLowerCase(); });
                result._rxcui = id;
                if (ins.length === 1 && bns.indexOf(result.generic.toLowerCase()) !== -1) {
                    // It was a brand name
                    result.brand = cap1(result.generic);
                    result.generic = ins[0].name;
                    result._rxcui = ins[0].rxcui;
                    result.label = showGeneric(ins[0].name) + ' (' + result.brand + ')';
                }
                result._resolved = true;
                return result;
            }).catch(function () { return result; });
        });
    }
    function strengths(result) {
        return resolve(result).then(function (r) {
            return (r._rxcui ? Promise.resolve(r._rxcui) : rxcuiFor(r.generic)).then(function (id) {
                if (!id) return [];
                return getJSON(RX + 'rxcui/' + id + '/related.json?tty=SCD').then(function (d) {
                    const list = props(d && d.relatedGroup && d.relatedGroup.conceptGroup, 'SCD')
                        .map(function (p) { return p.name; })
                        // Single drug, and not a bag/vial volume ("100 ML insulin ...")
                        .filter(function (n) { return n.indexOf(' / ') === -1 && !/^\d/.test(n); });
                    function rank(n) {
                        if (/Oral (Tablet|Capsule)$/.test(n) && !/Extended|Delayed|HR /.test(n)) return 0;
                        if (/Oral/.test(n)) return 1;
                        if (/Inject|Cartridge|Syringe|Prefilled/.test(n)) return 2;
                        return 3;
                    }
                    list.sort(function (a, b) { return rank(a) - rank(b) || strengthNum(a) - strengthNum(b) || a.localeCompare(b); });
                    return list.slice(0, 12).map(function (n) { return cap1(humanize(n)); });
                }).catch(function () { return []; });
            });
        });
    }
    function orders(result) {
        const e = result.entry;
        const name = orderName(result);
        const typical = e && e.o ? e.o.map(function (o) { return name + ' ' + o; }) : [];
        // A formulary drug offers its checked orders only; RxNorm product
        // strings ("100 mL insulin ... injection") are not orders.
        if (typical.length) return Promise.resolve({ typical: typical, label: result.label, products: [] });
        return strengths(result).then(function (s) { return { typical: [], label: result.label, products: s }; });
    }

    // ---------- classes ----------
    function sentence(s) { s = String(s || '').toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); }
    function drugNameOf(text) {
        const t = String(text || '').trim().split(/[\n(,;]|\s\d/)[0].trim();
        return t.length >= 3 ? t : '';
    }
    function classText(t, p) {
        const parts = [];
        if (t) parts.push('Therapeutic: ' + t);
        if (p) parts.push('Pharmacologic: ' + p);
        return parts.join('\n');
    }
    function classes(arg) {
        const text = typeof arg === 'string' ? arg : (arg && (arg.label || arg.generic)) || '';
        const e = (arg && arg.entry) || entryFor(text);
        if (e && (e.t || e.p)) return Promise.resolve({ therapeutic: e.t || '', pharmacologic: e.p || '', text: classText(e.t, e.p), source: 'formulary' });
        const name = (arg && arg.generic) || drugNameOf(text);
        if (!name) return Promise.resolve(null);
        const first = name.split(/\s+/)[0];
        return rxcuiFor(name).then(function (id) { return id || (first !== name ? rxcuiFor(first) : ''); }).then(function (id) {
            if (!id) return null;
            return Promise.all([
                getJSON(RX + 'rxclass/class/byRxcui.json?rxcui=' + id + '&relaSource=VA').catch(function () { return {}; }),
                getJSON(RX + 'rxclass/class/byRxcui.json?rxcui=' + id + '&relaSource=DAILYMED&relas=has_epc').catch(function () { return {}; })
            ]).then(function (res) {
                function infos(d) { return (d && d.rxclassDrugInfoList && d.rxclassDrugInfoList.rxclassDrugInfo) || []; }
                const count = new Map();
                infos(res[0]).forEach(function (x) {
                    if (x.rela !== 'has_VAClass') return;
                    if (x.minConcept && / \/ /.test(x.minConcept.name || '')) return;
                    const n = x.rxclassMinConceptItem && x.rxclassMinConceptItem.className;
                    if (n) count.set(n, (count.get(n) || 0) + 1);
                });
                let ther = '', best = 0;
                count.forEach(function (c, n) { if (c > best) { best = c; ther = n; } });
                const epc = [];
                infos(res[1]).forEach(function (x) {
                    const n = x.rxclassMinConceptItem && x.rxclassMinConceptItem.className;
                    if (n && epc.indexOf(n) === -1) epc.push(n);
                });
                const t = ther ? sentence(ther) : '', p = epc.slice(0, 2).join(', ');
                if (!t && !p) return null;
                return { therapeutic: t, pharmacologic: p, text: classText(t, p), source: 'rxclass' };
            });
        }).catch(function () { return null; });
    }

    // "Metoprolol tartrate (Lopressor)" for an order line; the "(IV)" tag of a
    // split entry is left out, since the order names the route itself.
    function orderName(result) {
        const e = result.entry;
        const g = e ? showGeneric(String(e.g).replace(/\s*\((IV|oral)\)\s*$/i, '')) : showGeneric(result.generic);
        return g + (result.brand ? ' (' + result.brand + ')' : '');
    }

    // ---------- high-alert (ISMP acute care list) ----------
    // Formulary entries carry their own flag. Anything else is matched by
    // name: these are ISMP high-alert by class on every route...
    const HA_ALL = ['insulin', 'heparin', 'dalteparin', 'fondaparinux', 'argatroban', 'bivalirudin', 'edoxaban',
        'tenecteplase', 'reteplase', 'oxymorphone', 'tapentadol', 'sufentanil', 'remifentanil', 'alfentanil',
        'meperidine', 'codeine', 'levorphanol', 'butorphanol', 'nalbuphine', 'methotrexate', 'cyclophosphamide',
        'cisplatin', 'carboplatin', 'oxaliplatin', 'doxorubicin', 'vincristine', 'paclitaxel', 'fluorouracil',
        'capecitabine', 'succinylcholine', 'rocuronium', 'vecuronium', 'cisatracurium', 'nateglinide', 'repaglinide',
        'parenteral nutrition', 'tpn', 'sterile water', 'opium', 'chloral hydrate', 'humulin', 'novolin', 'humalog',
        'novolog', 'lantus', 'basaglar', 'levemir', 'tresiba', 'toujeo', 'admelog', 'apidra', 'fiasp', 'lyumjev',
        'hydrocodone', 'oxycodone', 'morphine', 'hydromorphone', 'fentanyl', 'methadone', 'buprenorphine', 'warfarin',
        'apixaban', 'rivaroxaban', 'dabigatran', 'enoxaparin', 'alteplase', 'glipizide', 'glyburide', 'glimepiride'];
    // ...and these only when given IV.
    const HA_IV = ['milrinone', 'esmolol', 'nitroprusside', 'lidocaine', 'ketamine', 'etomidate', 'oxytocin',
        'potassium phosphate', 'sodium phosphate', 'hypertonic', '3% sodium chloride', 'sodium chloride 3%',
        '23.4%', 'dextrose 20', 'dextrose 25', 'dextrose 50', 'd50', 'isoproterenol', 'ephedrine', 'procainamide',
        'ibutilide', 'diltiazem', 'verapamil', 'metoprolol', 'labetalol', 'propranolol', 'clevidipine',
        'potassium chloride', 'kcl', 'magnesium sulfate', 'pitocin', 'amiodarone', 'norepinephrine', 'epinephrine',
        'phenylephrine', 'vasopressin', 'dopamine', 'dobutamine', 'midazolam', 'lorazepam',
        'dexmedetomidine', 'propofol', 'digoxin', 'promethazine'];
    // Injections (IV, IM, SUBQ): ISMP names these by injection, not IV only.
    const HA_INJ = ['epinephrine', 'promethazine', 'magnesium sulfate'];
    const IV_ROUTE = /^(iv|iv push|ivpb|intravenous|iv bolus|iv infusion)$|\biv\b|intraven/i;
    const SPINAL_ROUTE = /epidural|intrathecal/i;
    // route: the route the student chose ('' if not chosen yet).
    // Returns true when ISMP lists the drug as high-alert for that route. With
    // no route, an IV-only drug counts only if the text itself says IV.
    function isHighAlert(arg, route) {
        const text = typeof arg === 'string' ? arg : (arg && (arg.label || arg.generic)) || '';
        const r = String(route || '');
        if (SPINAL_ROUTE.test(r) || SPINAL_ROUTE.test(text)) return true;
        const iv = IV_ROUTE.test(r) || (!r && /\b(IV|IVPB|IVP|intravenous|infusion|drip)\b/i.test(text));
        const inj = iv || /^(IM|SubQ|SUBQ|SC)$/i.test(r) || /\bsub-?q\b|subcut|intramusc/i.test(r) ||
            (!r && /\b(IM|SUBQ|subcutaneous|intramuscular|injection)\b/i.test(text));
        const e = (arg && arg.entry) || entryFor(text, r);
        // The entry's own flag, and the name lists as well: a flag can only
        // add a warning, never take one away.
        if (e && (e.ha === 'all' || (e.ha === 'iv' && iv) || (e.ha === 'inj' && inj) ||
            (e.ha === 'iv_sc' && (iv || /subq|sub-q|subcut/i.test(r))))) return true;
        const n = norm(text + (e ? ' ' + e.g : ''));
        if (!n) return false;
        function has(k) { return new RegExp('(^|[^a-z])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z]|$)').test(n); }
        if (HA_ALL.some(has)) return true;
        if (inj && HA_INJ.some(has)) return true;
        return iv && HA_IV.some(has);
    }

    // ---------- order text -> RN Notes fields ----------
    // "25 mg PO BID" -> { dose:'25 mg', route:'PO', freq:'BID', rest:'' }.
    // Only what maps cleanly onto the form's option lists is returned.
    const ROUTE_WORDS = [
        [/\bIV push\b/i, 'IV Push'], [/\bIVPB\b/i, 'IVPB'], [/\bIV\b/, 'IV'], [/\bPO\b/, 'PO'],
        [/\b(SUBQ|subcutaneous(ly)?)\b/i, 'SubQ'], [/\b(IM|intramuscular(ly)?)\b/, 'IM'], [/\b(SL|sublingual(ly)?)\b/i, 'SL'],
        [/\b(PR|rectal(ly)?)\b/i, 'PR'],
        [/\b(inhaled|neb|nebulized|nebulizer|MDI|inhalation|inhalations|puffs?)\b/i, 'Inhaled'], [/\btransdermal\b/i, 'Transdermal'],
        [/\btopical(ly)?\b/i, 'Topical'], [/\b(intranasal|nasal|nostril)\b/i, 'Nasal']
    ];
    const FREQ_WORDS = [
        [/\bPRN\b/, 'PRN'], [/\b(continuous|infusion|drip)\b/i, 'Continuous'],
        // Schedules the form has no option for: leave Frequency blank
        [/\b(weekly|monthly|every other day|(5|five|6|six) times (a )?(day|daily)|q\d+\s?min|q\d+\s?-\s?\d+\s?min)\b/i, ''],
        [/\b(once daily|once a day|every day)\b/i, 'Daily'],
        [/\b(once|x1|single dose|one dose)\b/i, 'Once'],
        [/\bq12h\b/i, 'q12h'], [/\bq8h\b/i, 'q8h'], [/\bq6h\b/i, 'q6h'], [/\bq4h\b/i, 'q4h'],
        [/\b(QID|(4|four) times (a )?(day|daily))\b/i, 'QID'], [/\b(TID|(3|three) times (a )?(day|daily))\b/i, 'TID'],
        [/\b(BID|twice (a )?(day|daily)|(2|two) times (a )?(day|daily))\b/i, 'BID'], [/\bdaily\b/i, 'Daily']
    ];
    function parseOrder(order) {
        const o = String(order || '');
        let route = '', at = -1, len = 0;
        ROUTE_WORDS.some(function (rw) {
            const m = rw[0].exec(o);
            if (m) { route = rw[1]; at = m.index; len = m[0].length; return true; }
            return false;
        });
        let freq = '';
        FREQ_WORDS.some(function (fw) { if (fw[0].test(o)) { freq = fw[1]; return true; } return false; });
        const dose = at > 0 ? o.slice(0, at).trim() : '';
        return { dose: /\d/.test(dose) ? dose : '', route: route, freq: freq, rest: at >= 0 ? o.slice(at + len).trim() : o };
    }

    // ---------- recents (shared by RN Notes and the packet, per account) ----------
    const RECENTS_KEY = 'bendbsn_med_recents';
    function recentsKey() {
        let uid = '';
        try { uid = (window.firebase && firebase.auth && firebase.auth().currentUser || {}).uid || ''; } catch (e) {}
        if (!uid) { try { uid = localStorage.getItem('bendbsn_uid') || ''; } catch (e) {} }
        return uid ? RECENTS_KEY + ':' + uid : RECENTS_KEY;
    }
    // Old RxNav dose-form picks ("Lasix Pill", "Zofran Oral Product") are dropped
    const JUNK = /\b(pill|product|cartridge|injectable|oral liquid)\b/i;
    function getRecents() {
        try {
            const list = JSON.parse(localStorage.getItem(recentsKey()) || '[]');
            return Array.isArray(list) ? list.filter(function (n) { return typeof n === 'string' && n.trim() && !JUNK.test(n); }).slice(0, 8) : [];
        } catch (e) { return []; }
    }
    function saveRecent(name) {
        name = String(name || '').trim();
        if (!name || JUNK.test(name)) return;
        try {
            const list = getRecents().filter(function (n) { return n.toLowerCase() !== name.toLowerCase(); });
            list.unshift(name);
            localStorage.setItem(recentsKey(), JSON.stringify(list.slice(0, 8)));
        } catch (e) {}
    }
    // A recent or a chip name back to a search result
    // Exact match only: "Metoprolol" alone could be tartrate or succinate, so
    // it stays plain text rather than guessing.
    function resultFor(name) {
        const raw = String(name || '').trim();
        const m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(raw);
        const base = norm((m ? m[1] : raw).replace(/,\s*(IV|oral)$/i, ' ($1)'));
        const brand = m ? m[2] : '';
        const keys = [norm(raw), base, norm((m ? m[1] : raw))];
        const hits = F().filter(function (e) {
            const names = [norm(e.g), norm(showGeneric(e.g))].concat((e.b || []).map(norm));
            return keys.some(function (k) { return k && names.indexOf(k) !== -1; });
        });
        if (hits.length === 1) {
            const r = fromEntry(hits[0], norm(brand || ''));
            if (brand && (hits[0].b || []).some(function (b) { return norm(b) === norm(brand); })) {
                r.brand = brand; r.label = showGeneric(hits[0].g) + ' (' + brand + ')';
            }
            return r;
        }
        return { label: raw, generic: raw, brand: '', entry: null, source: 'text' };
    }

    // ---------- search box (dropdown) ----------
    // attach(input, list, { onPick(result), itemClass, msgClass, showClass })
    // Renders matches into `list` (an existing element). Escape, arrows and
    // Enter work; the input keeps focus. Free text is always allowed.
    let seqId = 0;
    function esc(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function attach(input, list, opts) {
        opts = opts || {};
        const itemCls = opts.itemClass || 'bsn-med-opt';
        const msgCls = opts.msgClass || 'bsn-med-msg';
        const showCls = opts.showClass || '';
        const id = input.id || ('bsnMed' + (++seqId));
        if (!list.id) list.id = id + 'List';
        list.setAttribute('role', 'listbox');
        input.setAttribute('role', 'combobox');
        input.setAttribute('aria-autocomplete', 'list');
        input.setAttribute('aria-controls', list.id);
        input.setAttribute('aria-expanded', 'false');
        let items = [], active = -1, timer = null, seq = 0;
        function open() { if (showCls) list.classList.add(showCls); else list.hidden = false; input.setAttribute('aria-expanded', 'true'); }
        function close() {
            if (showCls) list.classList.remove(showCls); else list.hidden = true;
            list.innerHTML = ''; active = -1; items = [];
            input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant');
        }
        function msg(html) { items = []; active = -1; input.removeAttribute('aria-activedescendant'); list.innerHTML = '<div class="' + msgCls + '">' + html + '</div>'; open(); }
        function draw() {
            list.innerHTML = items.map(function (it, i) {
                const ha = isHighAlert(it, '') ? ' <span class="bsn-med-ha" title="ISMP high-alert medication">High-alert</span>' : '';
                return '<div class="' + itemCls + (i === active ? ' active' : '') + '" role="option" id="' + list.id + 'o' + i +
                    '" aria-selected="' + (i === active) + '" data-i="' + i + '">' + esc(it.label) + ha + '</div>';
            }).join('');
            open();
            if (active >= 0) input.setAttribute('aria-activedescendant', list.id + 'o' + active);
            else input.removeAttribute('aria-activedescendant');
        }
        function pick(it) {
            clearTimeout(timer); seq++;
            close();
            if (it && typeof opts.onPick === 'function') opts.onPick(it);
        }
        function run(q) {
            const my = ++seq;
            msg('Searching…');
            search(q).then(function (res) {
                if (my !== seq || input.value.trim() !== q) return;
                if (res.length) { items = res; active = -1; draw(); return; }
                return suggest(q).then(function (sug) {
                    if (my !== seq || input.value.trim() !== q) return;
                    if (!sug.length) { msg('No match. You can type the name yourself.'); return; }
                    list.innerHTML = '<div class="' + msgCls + '">No match. Did you mean:</div>' + sug.map(function (s, i) {
                        return '<div class="' + itemCls + '" role="option" data-s="' + i + '">' + esc(s) + '</div>';
                    }).join('');
                    open();
                    list.querySelectorAll('[data-s]').forEach(function (el) {
                        el.addEventListener('click', function () {
                            input.value = sug[+el.getAttribute('data-s')];
                            input.dispatchEvent(new Event('input', { bubbles: true }));
                        });
                    });
                });
            }).catch(function () {
                if (my !== seq) return;
                msg('Search is unavailable. You can type the name yourself.');
            });
        }
        input.addEventListener('input', function () {
            const q = input.value.trim();
            clearTimeout(timer);
            if (q.length < 2) { seq++; close(); return; }
            timer = setTimeout(function () { run(q); }, 200);
        });
        input.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') { clearTimeout(timer); seq++; close(); return; }
            if (!items.length) return;
            if (e.key === 'ArrowDown') { active = Math.min(items.length - 1, active + 1); draw(); e.preventDefault(); }
            else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); draw(); e.preventDefault(); }
            else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(items[active]); }
        });
        list.addEventListener('mousedown', function (e) { e.preventDefault(); });
        list.addEventListener('click', function (e) {
            const o = e.target.closest('[data-i]');
            if (o) pick(items[+o.getAttribute('data-i')]);
        });
        input.addEventListener('blur', function () { clearTimeout(timer); setTimeout(function () { clearTimeout(timer); seq++; close(); }, 150); });
        input.addEventListener('focus', function () { names(); }); // warm the name list
        return { close: close };
    }

    window.BsnMeds = {
        search: search, suggest: suggest, orders: orders, classes: classes,
        isHighAlert: isHighAlert, entryFor: entryFor, resolve: resolve, resultFor: resultFor,
        parseOrder: parseOrder, orderName: orderName, showGeneric: showGeneric,
        getRecents: getRecents, saveRecent: saveRecent, attach: attach,
        _norm: norm, _humanize: humanize, _drugNameOf: drugNameOf, _names: names
    };
}());
