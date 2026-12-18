/* BendBSN — Clinical Assessment Packet — Per-module renderers
   ------------------------------------------------------------------
   Each renderer signature: (rootEl, state, onChange) => void
     • rootEl   — DOM element to populate (the cap-content area)
     • state    — packet.state[moduleId] (auto-created object, may be empty)
     • onChange — fn to call after any user edit; triggers autosave

   Adding a new renderer:
     1. Add the module entry to cap-modules.js MODULE_CATALOG
     2. Add CAP_RENDERERS.{moduleId} here
     3. (Optional) add per-module CSS in /clinical/packet/index.html

   A catalog entry with `base` (e.g. headToToe2 → headToToe) is registered
   at the bottom as an alias that calls CAP_RENDERERS[base] at call time
   with a 4th argument ctx = { moduleId, title, day, hint }. Renderers that
   can be a base must take their heading from ctx.title when given.

   Wording: the editor calls CAP_RENDERERS.setContext({ person, profile })
   before rendering; who()/Who() give "patient" (default, as on the Word
   form) or "resident" (memory-care packets). CTX.profile is the packet's
   course profile (CAP_MODULES.COURSE_PROFILES entry) or null.
*/
(function () {
    'use strict';
    if (window.CAP_RENDERERS) return;

    const CAP = window.CAP_MODULES || {};
    const FORM = CAP.FORM || {};

    let CTX = { person: 'patient', profile: null };
    // Watches the Head-to-Toe region-link row's height (one at a time)
    let h2tJumpObserver = null;
    function who() { return CTX.person === 'resident' ? 'resident' : 'patient'; }
    function Who() { const w = who(); return w.charAt(0).toUpperCase() + w.slice(1); }

    // ============================================================
    // SHARED HELPERS
    // ============================================================
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    // Generic field binding: any element with [data-cap-field="key"] inside
    // rootEl gets wired so its value flows into state[key] on input/change.
    // Also seeds the element from existing state on call.
    function bindFields(rootEl, state, onChange) {
        rootEl.querySelectorAll('[data-cap-field]').forEach(function (el) {
            const key = el.getAttribute('data-cap-field');
            // Seed from state
            if (el.type === 'checkbox') {
                el.checked = !!state[key];
            } else if (state[key] != null) {
                el.value = state[key];
            }
            // Listen
            const evt = (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'radio')
                ? 'change' : 'input';
            el.addEventListener(evt, function () {
                state[key] = el.type === 'checkbox' ? el.checked : el.value;
                if (typeof onChange === 'function') onChange();
            });
        });
    }

    // Ids for label[for] (unique per page load; keys can repeat across tabs)
    let fieldSeq = 0;
    function fieldId(key) {
        return 'capF_' + String(key).replace(/[^\w-]/g, '_') + '_' + (++fieldSeq);
    }

    // Render a "field group" — a label above a textarea/input with consistent layout.
    // The label is tied to its control (for/id), so clicking it focuses the
    // field and screen readers name it. Inputs default to type="text" (the
    // shared 16px no-zoom rule matches on [type]).
    function field(label, key, opts) {
        opts = opts || {};
        const tag = opts.tag || 'textarea';
        const rows = opts.rows || 2;
        const id = fieldId(key);
        const idAttr = ' id="' + id + '"';
        const placeholder = opts.placeholder ? ' placeholder="' + esc(opts.placeholder) + '"' : '';
        const type = ' type="' + esc(opts.type || 'text') + '"';
        const min = opts.min != null ? ' min="' + opts.min + '"' : '';
        const max = opts.max != null ? ' max="' + opts.max + '"' : '';
        // opts.suggest: typed entry with these as suggestions (a <datalist>)
        const listId = opts.suggest ? 'capList_' + String(key).replace(/[^\w-]/g, '_') : '';
        const list = listId ? ' list="' + listId + '" autocomplete="off"' : '';
        const datalist = listId ? '<datalist id="' + listId + '">' +
            opts.suggest.map(function (v) { return '<option value="' + esc(v) + '"></option>'; }).join('') +
            '</datalist>' : '';
        const ctl = tag === 'textarea'
            ? '<textarea' + idAttr + ' data-cap-field="' + esc(key) + '" rows="' + rows + '"' + placeholder + ' class="cap-tf"></textarea>'
            : tag === 'select'
                ? '<select' + idAttr + ' data-cap-field="' + esc(key) + '" class="cap-tf">' + (opts.optionsHtml || '') + '</select>'
                : '<input' + idAttr + ' data-cap-field="' + esc(key) + '"' + type + min + max + placeholder + list + ' class="cap-tf">' + datalist;
        return '<div class="cap-field">' +
            '<label class="cap-label" for="' + id + '">' + esc(label) + '</label>' + ctl +
        '</div>';
    }

    // Wraps a panel with a title bar.
    function panel(title, bodyHtml) {
        return '<section class="cap-panel">' +
            '<header class="cap-panel-head"><h3>' + esc(title) + '</h3></header>' +
            '<div class="cap-panel-body">' + bodyHtml + '</div>' +
        '</section>';
    }

    function panelHint(title, hintHtml, bodyHtml) {
        return '<section class="cap-panel">' +
            '<header class="cap-panel-head"><h3>' + esc(title) + '</h3></header>' +
            '<div class="cap-panel-body">' +
                '<p class="cap-hint">' + hintHtml + '</p>' +
                bodyHtml +
            '</div>' +
        '</section>';
    }

    // Score block — used by Morse, Braden, Mini-Cog
    function scoreBlock(num, label, risk, riskClass) {
        return '<div class="cap-score-block ' + (riskClass || '') + '">' +
            '<span class="cap-score-num">' + esc(num) + '</span>' +
            '<span class="cap-score-label">' + esc(label) + '</span>' +
            '<span class="cap-score-risk">' + esc(risk) + '</span>' +
        '</div>';
    }

    // ============================================================
    // DATA CONSTANTS (ported from standalone)
    // ============================================================
    // Word-form wording shared with cap-pdf.js (cap-modules.js FORM)
    const OMEGA_ROWS = FORM.OMEGA_ROWS || [];
    const MED_COLUMNS = FORM.MED_COLUMNS || [];
    const NCSBN_ROWS = FORM.NCSBN_ROWS || [];

    // Scored tools: wording, options and points live in cap-modules.js FORM
    // (shared with the PDF); read/score helpers there too (CAP.readBraden…).
    const BRADEN = FORM.BRADEN || { FACTORS: [], COLS: [] };
    const MORSE = FORM.MORSE || { VARS: [], COLS: [], BANDS: [] };
    const HENDRICH = FORM.HENDRICH || { FACTORS: [], GUG: [] };
    const MINICOG = FORM.MINICOG || { WORDS: [], STEPS: [] };
    const LAB_GROUPS = FORM.LAB_GROUPS || [];
    const LAB_COLUMNS = FORM.LAB_COLUMNS || [];

    // ---- Screening tools ported from /app/ (RN Notes) ----
    // PHQ-9 — depression. 9 items, scored 0-3 each (0-27 total).
    const PHQ9_QUESTIONS = [
        'Little interest or pleasure in doing things',
        'Feeling down, depressed, or hopeless',
        'Trouble falling or staying asleep, or sleeping too much',
        'Feeling tired or having little energy',
        'Poor appetite or overeating',
        'Feeling bad about yourself — or that you are a failure or have let yourself or your family down',
        'Trouble concentrating on things, such as reading the newspaper or watching television',
        'Moving or speaking so slowly that other people could have noticed; or the opposite — being so fidgety or restless that you have been moving around a lot more than usual',
        'Thoughts that you would be better off dead, or of hurting yourself in some way'
    ];
    const PHQ9_OPTS = [
        { val: 0, label: 'Not at all' },
        { val: 1, label: 'Several days' },
        { val: 2, label: 'More than half the days' },
        { val: 3, label: 'Nearly every day' }
    ];
    function phq9Severity(s) {
        if (s == null) return { label: 'Not scored', cls: '' };
        if (s >= 20) return { label: 'Severe (20–27)', cls: 'high' };
        if (s >= 15) return { label: 'Moderately Severe (15–19)', cls: 'high' };
        if (s >= 10) return { label: 'Moderate (10–14)', cls: 'moderate' };
        if (s >= 5)  return { label: 'Mild (5–9)', cls: 'moderate' };
        return { label: 'Minimal (0–4)', cls: 'low' };
    }

    // GAD-7 — anxiety. 7 items, 0-3 each (0-21 total).
    const GAD7_QUESTIONS = [
        'Feeling nervous, anxious, or on edge',
        'Not being able to stop or control worrying',
        'Worrying too much about different things',
        'Trouble relaxing',
        'Being so restless that it is hard to sit still',
        'Becoming easily annoyed or irritable',
        'Feeling afraid as if something awful might happen'
    ];
    function gad7Severity(s) {
        if (s == null) return { label: 'Not scored', cls: '' };
        if (s >= 15) return { label: 'Severe (15–21)', cls: 'high' };
        if (s >= 10) return { label: 'Moderate (10–14)', cls: 'moderate' };
        if (s >= 5)  return { label: 'Mild (5–9)', cls: 'moderate' };
        return { label: 'Minimal (0–4)', cls: 'low' };
    }

    // C-SSRS — Columbia Suicide Severity Rating Scale (yes/no triage).
    const CSSRS_QUESTIONS = [
        { id: 'q1', text: 'Have you wished you were dead or wished you could go to sleep and not wake up?' },
        { id: 'q2', text: 'Have you actually had any thoughts of killing yourself?' },
        { id: 'q3', text: 'Have you been thinking about how you might do this?' },
        { id: 'q4', text: 'Have you had these thoughts and had some intention of acting on them?' },
        { id: 'q5', text: 'Have you started to work out or worked out the details of how to kill yourself? Do you intend to carry out this plan?' },
        { id: 'q6', text: 'Have you ever done anything, started to do anything, or prepared to do anything to end your life?',
          followUp: 'If yes: was this within the past 3 months? Record the answer under Action / Notification.' }
    ];
    function cssrsTriage(answers) {
        const a = answers || {};
        if (a.q6 === 'yes') return { label: 'BEHAVIORAL — escalate immediately, do not leave alone', cls: 'high' };
        if (a.q4 === 'yes' || a.q5 === 'yes') return { label: 'HIGH RISK — notify provider, safety plan', cls: 'high' };
        if (a.q3 === 'yes') return { label: 'MODERATE RISK — notify provider, monitor', cls: 'moderate' };
        if (a.q2 === 'yes') return { label: 'LOW RISK — assess support, document', cls: 'moderate' };
        if (a.q1 === 'yes') return { label: 'POSITIVE IDEATION — ongoing assessment', cls: 'low' };
        if (Object.keys(a).length) return { label: 'Negative screen', cls: 'low' };
        return { label: 'Not scored', cls: '' };
    }

    // CAGE — alcohol screen. 4 yes/no items, ≥2 = significant.
    const CAGE_QUESTIONS = [
        { id: 'C', letter: 'C', text: 'Have you ever felt you should CUT DOWN on your drinking?' },
        { id: 'A', letter: 'A', text: 'Have people ANNOYED you by criticizing your drinking?' },
        { id: 'G', letter: 'G', text: 'Have you ever felt bad or GUILTY about your drinking?' },
        { id: 'E', letter: 'E', text: 'Have you ever had a drink first thing in the morning to steady your nerves or get rid of a hangover (EYE-OPENER)?' }
    ];
    function cageSeverity(score) {
        if (score == null) return { label: 'Not scored', cls: '' };
        if (score >= 2) return { label: 'Clinically significant (≥2) — further assessment indicated', cls: 'high' };
        if (score === 1) return { label: 'Possible concern — repeat / probe further', cls: 'moderate' };
        return { label: 'Negative screen', cls: 'low' };
    }

    // CAM — Confusion Assessment Method. 4 features; positive if F1 + F2 + (F3 OR F4).
    const CAM_FEATURES = [
        { id: 'F1', name: 'Acute Onset & Fluctuating Course', defn: 'Is there evidence of an acute change in mental status from baseline? Did the (abnormal) behavior fluctuate during the day?' },
        { id: 'F2', name: 'Inattention', defn: 'Did the patient have difficulty focusing attention — easily distracted, trouble keeping track of what was being said?' },
        { id: 'F3', name: 'Disorganized Thinking', defn: 'Was the patient\'s thinking disorganized or incoherent — rambling/irrelevant conversation, unclear or illogical flow of ideas, unpredictable switching from subject to subject?' },
        { id: 'F4', name: 'Altered Level of Consciousness', defn: 'Overall, how would you rate the patient\'s LOC? Anything other than alert (vigilant, lethargic, stuporous, comatose) is positive.' }
    ];
    function camResult(features) {
        const f = features || {};
        const f1 = f.F1 === 'yes', f2 = f.F2 === 'yes', f3 = f.F3 === 'yes', f4 = f.F4 === 'yes';
        if (f1 && f2 && (f3 || f4)) return { label: 'POSITIVE — delirium likely. Notify provider, look for cause.', cls: 'high' };
        if (Object.keys(f).length === 0) return { label: 'Not scored', cls: '' };
        return { label: 'Negative — delirium unlikely', cls: 'low' };
    }

    // ============================================================
    // RENDERERS
    // ============================================================
    const R = {};

    // ---------- INFO ----------
    R.info = function (rootEl, state, onChange) {
        rootEl.innerHTML = panelHint(
            'Student & ' + Who() + ' Information',
            'De-identify all ' + who() + ' data: use a code such as "Pt A", never their name, ' +
                'real initials, date of birth or room number.',
            '<div class="cap-grid g2">' +
                field('Student Name', 'student_name', { tag: 'input' }) +
                // Stored key stays 'date'; the label says which date it is
                field('Clinical date', 'date', { tag: 'input', type: 'date' }) +
                field('Course', 'course', { tag: 'input' }) +
                field('Instructor', 'instructor', { tag: 'input' }) +
                field('Clinical Site', 'site', { tag: 'input' }) +
                // Typed, so any shift fits (e.g. 0630-1900); the old
                // choices are suggestions and saved values still load.
                field('Shift', 'shift', { tag: 'input',
                    placeholder: 'e.g. 0700-1900 (12-hour)',
                    suggest: ['AM (0700-1500)', 'PM (1500-2300)', 'NOC (2300-0700)', '8-hour', '12-hour']
                }) +
            '</div>' +
            '<h4 class="cap-subhead">' + Who() + '</h4>' +
            '<div class="cap-grid g4">' +
                // De-identified (Dec 2026): a code, not initials; no DOB or
                // room fields; ages over 89 are entered and printed as 90+.
                field(Who() + ' code', 'res_initials', { tag: 'input', placeholder: 'e.g. Pt A' }) +
                field('Age', 'res_age', { tag: 'input', type: 'number', min: 0 }) +
            '</div>' +
            '<div class="cap-grid g2">' +
                field('Attending Physician', 'res_physician', { tag: 'input' }) +
                field('Primary Diagnosis / Reason for Admission', 'res_dx', { tag: 'input' }) +
            '</div>' +
            // info.sex (CAP.patientSex): picks the sex-specific lab ranges
            // (Hgb, Hct, RBC, creatinine) and checks Hendrich II Male Gender.
            '<div class="cap-grid g2">' +
                field('Sex (for lab ranges and Hendrich II)', 'sex', { tag: 'select', optionsHtml:
                    '<option value="">—</option>' +
                    '<option value="female">Female</option>' +
                    '<option value="male">Male</option>'
                }) +
            '</div>'
        );
        bindFields(rootEl, state, onChange);
        // Ages over 89 are an identifier: any age of 90 or more is stored as
        // 90 and prints as "90+". A note under the box says so.
        const ageEl = rootEl.querySelector('[data-cap-field="res_age"]');
        if (ageEl) {
            const note = document.createElement('p');
            note.className = 'cap-fineprint';
            note.textContent = 'Saved as 90+: an exact age over 89 can identify a person.';
            ageEl.insertAdjacentElement('afterend', note);
            const showNote = function () { note.hidden = !(parseFloat(ageEl.value) >= 90); };
            showNote();
            // Clamp as it is typed (after bindFields' listener), so the
            // debounced autosave only ever sends 90
            ageEl.addEventListener('input', function () {
                if (parseFloat(ageEl.value) > 90) {
                    ageEl.value = '90';
                    state.res_age = '90';
                    if (typeof onChange === 'function') onChange();
                }
                showNote();
            });
        }
    };

    // Another module's slice (read-only look; the editor passes
    // CTX.getState), {} when there is none.
    function otherState(id) {
        const s = typeof CTX.getState === 'function' ? CTX.getState(id) : null;
        return s && typeof s === 'object' ? s : {};
    }
    // Patient Info's sex → 'male' | 'female' | ''
    function infoSex() {
        return typeof CAP.patientSex === 'function' ? CAP.patientSex(otherState('info')) : '';
    }
    // Switch to another tab when it is on; otherwise say where to turn it on.
    function gotoTab(rootEl, id, offMsg) {
        const doc = rootEl.ownerDocument || document;
        if (doc.querySelector('.cap-tab[data-mod="' + id + '"]') && typeof window.switchTab === 'function') {
            window.switchTab(id);
        } else if (offMsg && typeof window.showToast === 'function') {
            window.showToast(offMsg, 'info');
        }
    }
    function wireTabLinks(rootEl) {
        rootEl.querySelectorAll('[data-goto-tab]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                gotoTab(rootEl, btn.getAttribute('data-goto-tab'), btn.getAttribute('data-goto-off') || '');
            });
        });
    }
    // Undo toast (showToastAction), or a plain toast without the action
    function toastUndo(title, message, onUndo) {
        if (typeof window.showToastAction === 'function') {
            window.showToastAction({
                type: 'success', title: title, message: message, duration: 10000,
                actions: [{ label: 'Undo', onClick: onUndo }]
            });
        } else if (typeof window.showToast === 'function') {
            window.showToast(title + (message ? '. ' + message : ''), 'success');
        }
    }
    // A row with anything entered in it (the PDF's own blank test)
    function rowHasData(item) {
        if (typeof CAP.moduleHasData === 'function') return CAP.moduleHasData({ rows: [item] });
        return item != null && String(item).trim() !== '';
    }
    // One-tap row delete with Undo. getList() returns the live array (some
    // renderers rebuild it on render, and Undo must use the current one).
    // opts: { what, render, onChange, before (run before each change, e.g.
    // the concept map's adopt), reseed (fills an emptied list), delAttr
    // (the × buttons' attribute, to move focus to the next one), addSel }.
    // A blank row just goes; a row with entries gets an Undo toast. Undo
    // puts it back where it was and redraws only if the tab is still the
    // one on screen.
    function deleteRow(rootEl, state, getList, i, opts) {
        if (typeof opts.before === 'function') opts.before();
        const list = getList();
        if (!Array.isArray(list) || !(i >= 0 && i < list.length)) return;
        const item = list.splice(i, 1)[0];
        if (!list.length && typeof opts.reseed === 'function') opts.reseed(list);
        if (typeof opts.onChange === 'function') opts.onChange();
        opts.render();
        // Keep keyboard focus in the list: the next row's ×, else Add
        const after = getList();
        const n = Array.isArray(after) ? after.length : 0;
        const next = (opts.delAttr && n ? rootEl.querySelector('[' + opts.delAttr + '="' + Math.min(i, n - 1) + '"]') : null) ||
            (opts.addSel ? rootEl.querySelector(opts.addSel) : null);
        if (next) next.focus({ preventScroll: true });
        if (!rowHasData(item)) return;
        const modId = rootEl.getAttribute('data-cap-mod') || '';
        const seq = rootEl.getAttribute('data-cap-seq');
        toastUndo((opts.what || 'Row') + ' deleted', '', function () {
            // The module was turned off (or reloaded) since: nothing to put back into
            if (modId && typeof CTX.getState === 'function' && CTX.getState(modId) !== state) return;
            if (typeof opts.before === 'function') opts.before();
            const cur = getList();
            if (!Array.isArray(cur)) return;
            // Drop the blank row that stood in for an emptied list
            if (cur.length === 1 && !rowHasData(cur[0])) cur.splice(0, 1);
            cur.splice(Math.min(i, cur.length), 0, item);
            if (typeof opts.onChange === 'function') opts.onChange();
            if (rootEl.getAttribute('data-cap-seq') === seq) opts.render();
            else if (modId && rootEl.getAttribute('data-cap-mod') === modId && typeof CTX.rerender === 'function') CTX.rerender(modId);
        });
    }
    function toastInfo(msg) {
        if (typeof window.showToast === 'function') window.showToast(msg, 'info');
    }

    // ---------- OMEGA 1234567 ----------
    // ctx (4th arg) is set when called for a second instance (omega2).
    // Day 2 adds state.noChange ("No change … from Day 1", which the
    // instructions allow for the second OMEGA); the rows stay editable.
    R.omega = function (rootEl, state, onChange, ctx) {
        ctx = ctx || {};
        const noChange = ctx.day === 2
            ? '<label class="cap-check-line' + (state.noChange ? ' selected' : '') + '">' +
                  '<input type="checkbox" data-cap-field="noChange">' +
                  '<span>No change in assessment/condition from Day 1</span>' +
              '</label>' +
              '<p class="cap-fineprint cap-check-note">Tick this if Day 2 matches Day 1. You can still fill in any row below.</p>'
            : '';
        const rows = OMEGA_ROWS.map(function (r) {
            return '<tr>' +
                '<td class="cap-omega-key"><span class="cap-omega-letter">' + esc(r.letter) + '</span></td>' +
                '<td class="cap-omega-label">' + esc(r.label) + '</td>' +
                '<td><textarea data-cap-field="' + esc(r.key) + '" rows="2" class="cap-tf" aria-label="' + esc(r.letter + ' ' + r.label) + '"' +
                    (r.placeholder ? ' placeholder="' + esc(r.placeholder) + '"' : '') + '></textarea></td>' +
            '</tr>';
        }).join('');
        rootEl.innerHTML = panelHint(
            ctx.title || 'OMEGA-7 Assessment',
            (ctx.hint ? esc(ctx.hint) + ' ' : '') + 'For each row, note this ' + who() + '\'s status and any change from their baseline.',
            noChange +
            '<table class="cap-omega-table"><tbody>' + rows + '</tbody></table>'
        );
        bindFields(rootEl, state, onChange);
        const nc = rootEl.querySelector('input[data-cap-field="noChange"]');
        if (nc) nc.addEventListener('change', function () {
            const line = nc.closest('.cap-check-line');
            if (line) line.classList.toggle('selected', nc.checked);
        });
    };

    // ---------- MEDICATIONS ----------
    R.meds = function (rootEl, state, onChange) {
        // RTDB can hand the rows back as an integer-keyed object (or with
        // null gaps); normalise without dropping any, as R.labs does
        if (state.rows && !Array.isArray(state.rows) && typeof state.rows === 'object') {
            const o = state.rows;
            const list = Object.keys(o).sort(function (a, b) { return Number(a) - Number(b); })
                .map(function (k) { return o[k]; })
                .filter(function (r) { return r && typeof r === 'object'; });
            state.rows = list.length ? list : [emptyMed()];
        }
        if (Array.isArray(state.rows)) state.rows = state.rows.filter(function (r) { return r && typeof r === 'object'; });
        else state.rows = [emptyMed()];
        function emptyMed() { return { order:'', time:'', class:'', indication:'', sideEffects:'', implications:'' }; }
        // Fixed table layout: these columns are set, Nursing Implications
        // takes the rest, so the table fits the panel with no sideways scroll
        const COL_W = { order:'18%', time:'10%', class:'15%', indication:'14%', sideEffects:'15%' };
        // Medication search (clinical/cap-med-search.js, Dec 2026): fills the
        // order and offers a class suggestion; the student writes the rest.
        // Suggestions live in memory only (never saved or printed).
        const MS = window.CAP_MED_SEARCH || null;
        const sugg = new Map(); // row object -> { text } | 'loading' | 'none'
        function isEmptyMed(r) {
            return MED_COLUMNS.every(function (c) { return !String(r[c.key] == null ? '' : r[c.key]).trim(); });
        }
        function suggHtml(r, i) {
            const s = sugg.get(r);
            if (!s) return '';
            if (s === 'loading') return '<div class="cap-meds-sugg">Looking up class…</div>';
            if (s === 'none') return '<div class="cap-meds-sugg">No class found. Check your drug reference.' +
                '<button type="button" class="cap-btn-sm" data-sugg-x="' + i + '" aria-label="Dismiss">Dismiss</button></div>';
            return '<div class="cap-meds-sugg"><span class="cap-meds-sugg-label">Suggested</span>' +
                '<span class="cap-meds-sugg-text">' + esc(s.text).replace(/\n/g, '<br>') + '</span>' +
                '<button type="button" class="cap-btn-sm" data-sugg-use="' + i + '">Use</button>' +
                '<button type="button" class="cap-btn-sm" data-sugg-x="' + i + '" aria-label="Dismiss suggestion">Dismiss</button></div>';
        }
        function lookupClass(r) {
            if (!MS || !String(r.order || '').trim()) return;
            sugg.set(r, 'loading');
            render();
            MS.suggestClass(r.order).catch(function () { return null; }).then(function (res) {
                if (!sugg.has(r)) return; // dismissed meanwhile
                sugg.set(r, res || 'none');
                // Update only this row's box: a full render would take focus from
                // what the student is typing, or draw over another tab.
                const i = state.rows.indexOf(r);
                const ta = i < 0 ? null : rootEl.querySelector('textarea[data-row="' + i + '"][data-col="class"]');
                if (!ta || !ta.isConnected) return;
                const td = ta.parentNode;
                const old = td.querySelector('.cap-meds-sugg');
                const tmp = document.createElement('div');
                tmp.innerHTML = suggHtml(r, i);
                const box = tmp.firstChild;
                if (old) old.replaceWith(box); else td.insertBefore(box, ta.nextSibling);
                wireSugg(td);
            });
        }
        function wireSugg(scope) {
            scope.querySelectorAll('[data-sugg-use]').forEach(function (b) {
                b.addEventListener('click', function () {
                    const r = state.rows[+b.getAttribute('data-sugg-use')];
                    const s = r && sugg.get(r);
                    if (!s || typeof s !== 'object') return;
                    const cur = String(r.class || '').trim();
                    r.class = cur ? cur + '\n' + s.text : s.text;
                    sugg.delete(r);
                    if (typeof onChange === 'function') onChange();
                    render();
                });
            });
            scope.querySelectorAll('[data-sugg-x]').forEach(function (b) {
                b.addEventListener('click', function () {
                    const r = state.rows[+b.getAttribute('data-sugg-x')];
                    if (r) sugg.delete(r);
                    render();
                });
            });
        }
        // Read-only reminder of OMEGA's Allergies row (editor only)
        function allergyHtml() {
            const a = String(otherState('omega').A == null ? '' : otherState('omega').A).trim();
            return '<p class="cap-meds-allergy"><strong>Allergies (from OMEGA):</strong> ' +
                (a ? '<span class="cap-meds-allergy-text">' + esc(a).replace(/\n+/g, '; ') + '</span>'
                   : '<span class="cap-meds-allergy-none">not recorded yet.</span> ' +
                     '<button type="button" class="cap-link-btn" data-goto-tab="omega"' +
                     ' data-goto-off="Turn on OMEGA-7 in Modules to record allergies.">Go to OMEGA</button>') +
            '</p>';
        }
        function render() {
            const focusSearch = !!(document.activeElement && document.activeElement.closest &&
                document.activeElement.closest('.cap-meds-search'));
            const rowsHtml = state.rows.map(function (r, i) {
                return '<tr>' +
                    MED_COLUMNS.map(function (c) {
                        const extra = (c.key === 'class' && MS)
                            ? suggHtml(r, i) + '<button type="button" class="cap-meds-suggest" data-sugg-get="' + i + '"' +
                                (String(r.order || '').trim() && !sugg.has(r) ? '' : ' hidden') + '>Suggest class</button>'
                            : '';
                        return '<td data-label="' + esc(c.title) + '"><textarea data-row="' + i + '" data-col="' + esc(c.key) + '" rows="2" class="cap-tf" aria-label="' +
                            esc(c.title + (c.caption ? ' (' + c.caption + ')' : '') + ', row ' + (i + 1)) + '"' +
                            (c.placeholder ? ' placeholder="' + esc(c.placeholder) + '"' : '') + '>' + esc(r[c.key]) + '</textarea>' + extra + '</td>';
                    }).join('') +
                    '<td class="cap-meds-del"><button type="button" class="cap-row-del" data-del="' + i + '" title="Delete row" aria-label="Delete medication row ' + (i + 1) + '">&times;</button></td>' +
                '</tr>';
            }).join('');
            rootEl.innerHTML = panelHint(
                'Medications',
                'Current medications the ' + who() + ' is on. One row per med.' +
                    MED_COLUMNS.filter(function (c) { return c.hint; }).map(function (c) { return ' ' + esc(c.title + ': ' + c.hint); }).join(''),
                allergyHtml() +
                (MS ? '<div class="cap-meds-search"></div>' : '') +
                '<div class="cap-meds-wrap">' +
                    '<table class="cap-meds-table">' +
                        '<thead><tr>' +
                            MED_COLUMNS.map(function (c) {
                                return '<th style="width:' + (COL_W[c.key] || 'auto') + '">' + esc(c.title) +
                                    (c.caption ? '<small>' + esc(c.caption) + '</small>' : '') + '</th>';
                            }).join('') +
                            '<th class="cap-meds-del" style="width:44px"><span class="cap-sr">Delete</span></th>' +
                        '</tr></thead>' +
                        '<tbody>' + rowsHtml + '</tbody>' +
                    '</table>' +
                '</div>' +
                '<button class="cap-add-row" id="cap-meds-add">+ Add medication</button>'
            );
            // Wire row inputs (each box grows to its text)
            rootEl.querySelectorAll('textarea[data-row][data-col]').forEach(function (ta) {
                autoGrow(ta);
                ta.addEventListener('input', function () {
                    autoGrow(ta);
                    const i = parseInt(ta.dataset.row, 10);
                    const col = ta.dataset.col;
                    if (state.rows[i]) {
                        state.rows[i][col] = ta.value;
                        if (typeof onChange === 'function') onChange();
                        if (col === 'order') {
                            const b = rootEl.querySelector('[data-sugg-get="' + i + '"]');
                            if (b) b.hidden = !ta.value.trim() || sugg.has(state.rows[i]);
                        }
                    }
                });
            });
            if (MS) {
                const box = rootEl.querySelector('.cap-meds-search');
                MS.mount(box, { onAdd: function (order) {
                    let r = state.rows.filter(isEmptyMed)[0];
                    if (!r) { r = emptyMed(); state.rows.push(r); }
                    r.order = order;
                    if (typeof onChange === 'function') onChange();
                    lookupClass(r); // renders
                    const inp = rootEl.querySelector('.cap-meds-search input');
                    if (inp) inp.focus();
                } });
                if (focusSearch) { const inp = box.querySelector('input'); if (inp) inp.focus(); }
                rootEl.querySelectorAll('[data-sugg-get]').forEach(function (b) {
                    b.addEventListener('click', function () {
                        const r = state.rows[+b.getAttribute('data-sugg-get')];
                        if (r) lookupClass(r);
                    });
                });
                wireSugg(rootEl);
            }
            // Wire delete row
            rootEl.querySelectorAll('[data-del]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    deleteRow(rootEl, state, function () { return state.rows; }, parseInt(btn.dataset.del, 10), {
                        what: 'Medication row', render: render, onChange: onChange,
                        reseed: function (list) { list.push(emptyMed()); },
                        delAttr: 'data-del', addSel: '#cap-meds-add'
                    });
                });
            });
            // Add row
            const addBtn = rootEl.querySelector('#cap-meds-add');
            if (addBtn) addBtn.addEventListener('click', function () {
                state.rows.push(emptyMed());
                if (typeof onChange === 'function') onChange();
                render();
            });
            wireTabLinks(rootEl);
        }
        render();
    };

    // ---------- Dated score columns (Braden 1–4, Morse Admission/Review) ----------
    // The Word forms score each assessment in its own column. The editor shows
    // one column at a time (picked with these tabs) and a read-only summary
    // grid of all columns underneath.
    function fmtDate(v) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v == null ? '' : v));
        return m ? (+m[2]) + '/' + (+m[3]) + '/' + m[1] : String(v == null ? '' : v);
    }
    // cols: [{ key, title, sub }]
    function colTabsHtml(cols, activeKey, label) {
        return '<div class="cap-assess-tabs" role="tablist" aria-label="' + esc(label) + '">' + cols.map(function (c) {
            const on = c.key === activeKey;
            return '<button type="button" class="cap-assess-tab' + (on ? ' active' : '') + '" role="tab" aria-selected="' + on + '" data-col-tab="' + esc(c.key) + '">' +
                '<strong>' + esc(c.title) + '</strong>' +
                '<small>' + esc(c.sub) + '</small>' +
            '</button>';
        }).join('') + '</div>';
    }
    // Small tags on an option naming the OTHER columns that picked it
    function pickBadges(names) {
        return names.map(function (n) { return ' <span class="cap-pick-badge">' + esc(n) + '</span>'; }).join('');
    }
    // Read-only grid: rows = [{ head, cells[], cls }], cols = [{ title, active }]
    function summaryTableHtml(cornerLabel, cols, rows) {
        return '<div class="cap-sum-wrap"><table class="cap-sum-table">' +
            '<thead><tr><th scope="col">' + esc(cornerLabel) + '</th>' + cols.map(function (c) {
                return '<th scope="col"' + (c.active ? ' class="active"' : '') + '>' + esc(c.title) + '</th>';
            }).join('') + '</tr></thead><tbody>' +
            rows.map(function (r) {
                return '<tr' + (r.cls ? ' class="' + r.cls + '"' : '') + '><th scope="row">' + esc(r.head) + '</th>' +
                    r.cells.map(function (v, i) {
                        return '<td' + (cols[i] && cols[i].active ? ' class="active"' : '') + '>' + esc(v) + '</td>';
                    }).join('') + '</tr>';
            }).join('') +
        '</tbody></table></div>';
    }
    // Screen only: the all-columns grid, once two or more columns have a
    // score, as a closed-by-default "Compare assessments" disclosure.
    function compareHtml(nScored, open, tableHtml) {
        if (nScored < 2) return '';
        return '<details class="cap-compare"' + (open ? ' open' : '') + '>' +
            '<summary>Compare assessments <span class="cap-compare-n">(' + nScored + ' scored)</span></summary>' +
            tableHtml +
        '</details>';
    }
    function confirmThen(title, msg, fn) {
        if (typeof window.showConfirmModal === 'function') window.showConfirmModal(title, msg, fn, { confirmText: 'Clear', danger: true });
        else fn();
    }
    // A re-render replaces the control the student just used; put focus back
    // on its replacement (matched by attribute value, so no selector
    // escaping), or the next Tab would start from the top of the page.
    function refocus(rootEl, sel, attrs) {
        const list = rootEl.querySelectorAll(sel);
        const keys = Object.keys(attrs || {});
        for (let i = 0; i < list.length; i++) {
            const el = list[i];
            const hit = keys.every(function (k) {
                return String(k === 'value' ? el.value : el.getAttribute(k)) === String(attrs[k]);
            });
            if (!hit) continue;
            try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
            return;
        }
    }

    // ---------- MORSE FALL SCALE ----------
    // Three dated columns (Admission, Review 1, Review 2), each scoring every
    // variable with its own Total and Signature & Status. Stored as
    // state.cols{admit,review1,review2} (schema 4); an old single score set is
    // shown in the Admission column (CAP.readMorse) and only rewritten in the
    // new shape when the student edits this module.
    R.morse = function (rootEl, state, onChange) {
        const view = CAP.readMorse(state);
        let active = MORSE.COLS.length ? MORSE.COLS[0].key : 'admit';
        let cmpOpen = false;
        function nScored() {
            return MORSE.COLS.filter(function (c) { return CAP.scoreMorse(view.cols[c.key].choices).n > 0; }).length;
        }
        function commit() {
            if (state.cols !== view.cols) { state.cols = view.cols; state._schema = 4; }
            if (typeof onChange === 'function') onChange();
        }
        function meta(key) { return MORSE.COLS.filter(function (c) { return c.key === key; })[0] || { key: key, label: key, short: key }; }
        function tabs() {
            return MORSE.COLS.map(function (c) {
                const col = view.cols[c.key];
                const sc = CAP.scoreMorse(col.choices);
                return { key: c.key, title: c.short,
                         sub: (col.date ? fmtDate(col.date) : 'No date') + ' · ' + (sc.n ? 'Total ' + sc.total + (sc.complete ? '' : ' (' + sc.n + '/' + sc.of + ')') : 'Not scored') };
            });
        }
        function summary() {
            const cols = MORSE.COLS.map(function (c) { return { title: c.short, active: c.key === active }; });
            function each(fn) { return MORSE.COLS.map(function (c) { return fn(view.cols[c.key]); }); }
            const rows = [{ head: 'Date', cells: each(function (col) { return col.date ? fmtDate(col.date) : '—'; }) }];
            MORSE.VARS.forEach(function (v) {
                rows.push({ head: v.name, cells: each(function (col) {
                    const x = col.choices[v.id];
                    if (x == null) return '—';
                    const o = v.opts.filter(function (op) { return op.val === x; })[0];
                    return x + (o ? ' (' + o.label + ')' : '');
                }) });
            });
            rows.push({ head: 'Total', cls: 'cap-sum-total', cells: each(function (col) { const s = CAP.scoreMorse(col.choices); return s.n ? s.total + (s.complete ? '' : ' (' + s.n + '/' + s.of + ')') : '—'; }) });
            rows.push({ head: 'Risk', cells: each(function (col) { return CAP.scoreMorse(col.choices).label; }) });
            rows.push({ head: MORSE.SIGNATURE, cells: each(function (col) { return col.signature || '—'; }) });
            return summaryTableHtml('Variables', cols, rows);
        }
        function refreshPassive() {
            const t = tabs();
            rootEl.querySelectorAll('[data-col-tab]').forEach(function (b, i) {
                const sm = b.querySelector('small');
                if (sm && t[i]) sm.textContent = t[i].sub;
            });
            const w = rootEl.querySelector('.cap-sum-wrap');
            if (w) w.outerHTML = summary();
        }
        function render() {
            const col = view.cols[active];
            const cm = meta(active);
            const sc = CAP.scoreMorse(col.choices);
            const varsHtml = MORSE.VARS.map(function (v) {
                const optsHtml = v.opts.map(function (o) {
                    const isOn = col.choices[v.id] === o.val;
                    const others = MORSE.COLS.filter(function (c) {
                        return c.key !== active && view.cols[c.key].choices[v.id] === o.val;
                    }).map(function (c) { return c.short; });
                    return '<label class="cap-morse-opt' + (isOn ? ' selected' : '') + '">' +
                        '<input type="radio" name="morse_' + v.id + '" value="' + o.val + '" data-morse="' + v.id + '"' + (isOn ? ' checked' : '') + '>' +
                        '<span>' + esc(o.label) + pickBadges(others) + '</span>' +
                        '<span class="cap-morse-pts">' + o.val + '</span>' +
                    '</label>';
                }).join('');
                return '<div class="cap-morse-var">' +
                    '<h4>' + esc(v.name) + '</h4>' +
                    '<div class="cap-morse-opts" role="radiogroup" aria-label="' + esc(v.name + ' — ' + cm.label) + '">' + optsHtml + '</div>' +
                '</div>';
            }).join('');
            const migratedNote = (view.migrated && state.cols !== view.cols)
                ? '<p class="cap-fineprint cap-ncsbn-migrated">Your earlier Morse score, admission date and signature are in the Admission column; your earlier review dates are in the two Review columns.</p>'
                : '';
            rootEl.innerHTML = panelHint(
                MORSE.TITLE,
                esc(MORSE.INTRO),
                migratedNote +
                colTabsHtml(tabs(), active, 'Morse assessment column') +
                '<div class="cap-grid g2">' +
                    '<div class="cap-field"><label class="cap-label" for="capMorseDate">' + esc(cm.label) + '</label>' +
                        '<input type="date" id="capMorseDate" class="cap-tf" data-col-field="date"></div>' +
                    '<div class="cap-field"><label class="cap-label" for="capMorseSig">' + esc(MORSE.SIGNATURE) + ' — ' + esc(cm.short) + '</label>' +
                        '<input type="text" id="capMorseSig" class="cap-tf" data-col-field="signature"></div>' +
                '</div>' +
                varsHtml +
                scoreBlock(sc.n ? sc.total : '—', 'Total — ' + cm.label, sc.label, sc.cls) +
                // The risk bands, once, beside the total
                '<p class="cap-fineprint cap-scale-legend">Morse Fall Score: ' +
                    esc(MORSE.BANDS.map(function (b) { return b.label + ' ' + b.range; }).join(' · ')) + '</p>' +
                '<p class="cap-fineprint">' + esc(MORSE.HOWTO) + '</p>' +
                '<div class="cap-assess-actions"><button type="button" class="cap-btn-sm" id="capMorseClear">Clear ' + esc(cm.short) + ' scores</button></div>' +
                compareHtml(nScored(), cmpOpen, summary())
            );
            const cmp = rootEl.querySelector('.cap-compare');
            if (cmp) cmp.addEventListener('toggle', function () { cmpOpen = cmp.open; });
            rootEl.querySelectorAll('[data-col-tab]').forEach(function (b) {
                b.addEventListener('click', function () {
                    const key = b.getAttribute('data-col-tab');
                    active = key;
                    render();
                    refocus(rootEl, '[data-col-tab]', { 'data-col-tab': key });
                });
            });
            rootEl.querySelectorAll('[data-col-field]').forEach(function (el) {
                const f = el.getAttribute('data-col-field');
                el.value = col[f] || '';
                el.addEventListener('input', function () {
                    view.cols[active][f] = el.value;
                    commit();
                    refreshPassive();
                });
            });
            rootEl.querySelectorAll('input[type="radio"][data-morse]').forEach(function (r) {
                r.addEventListener('change', function () {
                    const id = r.dataset.morse, val = r.value;
                    view.cols[active].choices[id] = parseInt(val, 10);
                    commit();
                    render();  // re-render to update score + selected styling
                    refocus(rootEl, 'input[type="radio"][data-morse]', { 'data-morse': id, value: val });
                });
            });
            const clr = rootEl.querySelector('#capMorseClear');
            if (clr) clr.addEventListener('click', function () {
                if (!Object.keys(view.cols[active].choices).length) return;
                confirmThen('Clear scores?', 'Clear the ' + cm.short + ' column\'s Morse scores? The date and signature stay.', function () {
                    view.cols[active].choices = {};
                    commit();
                    render();
                    refocus(rootEl, '#capMorseClear', {});
                });
            });
        }
        render();
    };

    // ---------- BRADEN SCALE ----------
    // TABLE 5: four dated assessments (Assess 1–4), each with its own six
    // factor scores, total and evaluator signature/title. Stored as
    // state.cols{a1..a4} (schema 4); an old single assessment
    // (state.choices/date/evaluator) is shown as Assess 1 (CAP.readBraden).
    R.braden = function (rootEl, state, onChange) {
        const view = CAP.readBraden(state);
        let active = BRADEN.COLS.length ? BRADEN.COLS[0].key : 'a1';
        let cmpOpen = false;
        function nScored() {
            return BRADEN.COLS.filter(function (c) { return CAP.scoreBraden(view.cols[c.key].choices).n > 0; }).length;
        }
        function commit() {
            if (state.cols !== view.cols) { state.cols = view.cols; state._schema = 4; }
            if (typeof onChange === 'function') onChange();
        }
        function meta(key) { return BRADEN.COLS.filter(function (c) { return c.key === key; })[0] || { key: key, num: key }; }
        function tabs() {
            return BRADEN.COLS.map(function (c) {
                const col = view.cols[c.key];
                const sc = CAP.scoreBraden(col.choices);
                return { key: c.key, title: 'Assess ' + c.num,
                         sub: (col.date ? fmtDate(col.date) : 'No date') + ' · ' + (sc.n ? 'Total ' + sc.total + (sc.complete ? '' : ' (' + sc.n + '/' + sc.of + ')') : 'Not scored') };
            });
        }
        function summary() {
            const cols = BRADEN.COLS.map(function (c) { return { title: 'Assess ' + c.num, active: c.key === active }; });
            function each(fn) { return BRADEN.COLS.map(function (c) { return fn(view.cols[c.key]); }); }
            const rows = [{ head: 'Date of assess', cells: each(function (col) { return col.date ? fmtDate(col.date) : '—'; }) }];
            BRADEN.FACTORS.forEach(function (f) {
                rows.push({ head: f.name, cells: each(function (col) {
                    const x = col.choices[f.id];
                    return x == null ? '—' : String(x);
                }) });
            });
            rows.push({ head: 'Total score', cls: 'cap-sum-total', cells: each(function (col) { const s = CAP.scoreBraden(col.choices); return s.n ? s.total + (s.complete ? '' : ' (' + s.n + '/' + s.of + ')') : '—'; }) });
            rows.push({ head: 'Risk', cells: each(function (col) { return CAP.scoreBraden(col.choices).label; }) });
            rows.push({ head: BRADEN.EVALUATOR, cells: each(function (col) { return col.evaluator || '—'; }) });
            return summaryTableHtml('Risk factor', cols, rows);
        }
        function refreshPassive() {
            const t = tabs();
            rootEl.querySelectorAll('[data-col-tab]').forEach(function (b, i) {
                const sm = b.querySelector('small');
                if (sm && t[i]) sm.textContent = t[i].sub;
            });
            const w = rootEl.querySelector('.cap-sum-wrap');
            if (w) w.outerHTML = summary();
        }
        function render() {
            const col = view.cols[active];
            const cm = meta(active);
            const sc = CAP.scoreBraden(col.choices);
            const factorsHtml = BRADEN.FACTORS.map(function (f) {
                const optsHtml = f.opts.map(function (o) {
                    const isOn = col.choices[f.id] === o.val;
                    const others = BRADEN.COLS.filter(function (c) {
                        return c.key !== active && view.cols[c.key].choices[f.id] === o.val;
                    }).map(function (c) { return 'A' + c.num; });
                    return '<label class="cap-braden-opt' + (isOn ? ' selected' : '') + '">' +
                        '<input type="radio" name="braden_' + f.id + '" value="' + o.val + '" data-braden="' + f.id + '"' + (isOn ? ' checked' : '') + '>' +
                        '<strong>' + o.val + '. ' + esc(o.title) + ' –' + pickBadges(others) + '</strong>' +
                        '<span class="cap-braden-desc">' + esc(o.desc) + '</span>' +
                    '</label>';
                }).join('');
                return '<div class="cap-braden-factor">' +
                    '<h4>' + esc(f.name) + '</h4>' +
                    (f.defn ? '<p class="cap-braden-defn">' + esc(f.defn) + '</p>' : '') +
                    '<div class="cap-braden-opts cols-' + f.opts.length + '" role="radiogroup" aria-label="' + esc(f.name + ' — Assess ' + cm.num) + '">' + optsHtml + '</div>' +
                    (f.footnotes ? '<p class="cap-fineprint">' + esc(BRADEN.FOOTNOTES.join('  ')) + '</p>' : '') +
                '</div>';
            }).join('');
            const migratedNote = (view.migrated && state.cols !== view.cols)
                ? '<p class="cap-fineprint cap-ncsbn-migrated">Your earlier Braden assessment (scores, date and evaluator) is now Assess 1.</p>'
                : '';
            rootEl.innerHTML = panelHint(
                BRADEN.TITLE,
                'Up to four assessments. Pick an assessment, then one description per risk factor.',
                migratedNote +
                colTabsHtml(tabs(), active, 'Braden assessment') +
                '<div class="cap-grid g2">' +
                    '<div class="cap-field"><label class="cap-label" for="capBradenDate">Date of Assess ' + esc(cm.num) + '</label>' +
                        '<input type="date" id="capBradenDate" class="cap-tf" data-col-field="date"></div>' +
                    '<div class="cap-field"><label class="cap-label" for="capBradenEval">' + esc(BRADEN.EVALUATOR) + ' — Assess ' + esc(cm.num) + '</label>' +
                        '<input type="text" id="capBradenEval" class="cap-tf" data-col-field="evaluator"></div>' +
                '</div>' +
                factorsHtml +
                scoreBlock(sc.n ? sc.total : '—', 'Total Score — Assess ' + cm.num, sc.label, sc.cls) +
                // The risk bands, once, beside the total
                '<p class="cap-fineprint cap-scale-legend">' + esc(BRADEN.LEGEND) + '</p>' +
                '<div class="cap-assess-actions"><button type="button" class="cap-btn-sm" id="capBradenClear">Clear Assess ' + esc(cm.num) + ' scores</button></div>' +
                compareHtml(nScored(), cmpOpen, summary()) +
                '<p class="cap-fineprint" style="margin-top:14px;font-style:italic;">' + esc(BRADEN.COPYRIGHT) + '</p>'
            );
            const cmp = rootEl.querySelector('.cap-compare');
            if (cmp) cmp.addEventListener('toggle', function () { cmpOpen = cmp.open; });
            rootEl.querySelectorAll('[data-col-tab]').forEach(function (b) {
                b.addEventListener('click', function () {
                    const key = b.getAttribute('data-col-tab');
                    active = key;
                    render();
                    refocus(rootEl, '[data-col-tab]', { 'data-col-tab': key });
                });
            });
            rootEl.querySelectorAll('[data-col-field]').forEach(function (el) {
                const f = el.getAttribute('data-col-field');
                el.value = col[f] || '';
                el.addEventListener('input', function () {
                    view.cols[active][f] = el.value;
                    commit();
                    refreshPassive();
                });
            });
            rootEl.querySelectorAll('input[type="radio"][data-braden]').forEach(function (r) {
                r.addEventListener('change', function () {
                    const id = r.dataset.braden, val = r.value;
                    view.cols[active].choices[id] = parseInt(val, 10);
                    commit();
                    render();
                    refocus(rootEl, 'input[type="radio"][data-braden]', { 'data-braden': id, value: val });
                });
            });
            const clr = rootEl.querySelector('#capBradenClear');
            if (clr) clr.addEventListener('click', function () {
                if (!Object.keys(view.cols[active].choices).length) return;
                confirmThen('Clear scores?', 'Clear the Braden scores for Assess ' + cm.num + '? The date and evaluator stay.', function () {
                    view.cols[active].choices = {};
                    commit();
                    render();
                    refocus(rootEl, '#capBradenClear', {});
                });
            });
        }
        render();
    };

    // ---------- MINI-COG ----------
    // "Patient Cognitive Assessment Form". state: { words{ocean,desk,tractor},
    // recall, clock, notes, clockPng }. Ticking words sets recall to the count
    // (state.recall is kept in sync so older readers stay right); a packet
    // with only a legacy recall number keeps it editable until words are ticked.
    R.minicog = function (rootEl, state, onChange) {
        function person(t) { return who() === 'patient' ? t : String(t).replace(/\bpatient\b/g, who()); }
        const view0 = CAP.readMinicog(state);
        const wordsHtml = MINICOG.WORDS.map(function (w) {
            return '<label class="cap-word-opt' + (view0.words[w.key] ? ' selected' : '') + '">' +
                '<input type="checkbox" data-minicog-word="' + esc(w.key) + '"' + (view0.words[w.key] ? ' checked' : '') + '>' +
                '<span>' + esc(w.label) + '</span>' +
            '</label>';
        }).join('');
        const legacy = !view0.wordsTicked && view0.recall != null && !(state.words && typeof state.words === 'object');
        // The retired "Word recall score" dropdown shows only for a recall
        // number the ticks can't express (an older packet's 1–3 with no word
        // ticked); 0 is the "None recalled" chip.
        const showRecallSel = !view0.wordsTicked && view0.recall != null && view0.recall > 0;
        // Who it was done with (state.status, a MINICOG_STATUS key; unset on
        // older packets, so both options start unselected). 'practice' shows
        // state.reason. The reason box is always in the page (hidden until
        // practice) so picking an option never re-renders the clock canvas.
        const STATUS = CAP.MINICOG_STATUS || MINICOG.STATUS || null;
        const status = STATUS && (state.status === 'patient' || state.status === 'practice') ? state.status : '';
        const statusHtml = STATUS
            ? '<div class="cap-careplan-box cap-mc-status">' +
                  '<h4 id="capMcStatusH">Who was it done with?</h4>' +
                  (MINICOG.STATUS_NOTE ? '<p class="cap-hint cap-mc-note">' + esc(person(MINICOG.STATUS_NOTE)) + '</p>' : '') +
                  '<div class="cap-morse-opts" role="radiogroup" aria-labelledby="capMcStatusH">' +
                      ['patient', 'practice'].map(function (k) {
                          const on = status === k;
                          return '<label class="cap-morse-opt' + (on ? ' selected' : '') + '">' +
                              '<input type="radio" name="minicog_status" value="' + k + '" data-mc-status' + (on ? ' checked' : '') + '>' +
                              '<span>' + esc(person(STATUS[k])) + '</span>' +
                          '</label>';
                      }).join('') +
                  '</div>' +
                  '<div class="cap-mc-practice" data-mc-practice' + (status === 'practice' ? '' : ' hidden') + '>' +
                      '<label class="cap-label" for="capMcReason">' + esc(person('Why it couldn\'t be done or wasn\'t appropriate with your patient')) +
                          ' <span class="cap-req">Required</span></label>' +
                      '<textarea id="capMcReason" data-cap-field="reason" rows="3" class="cap-tf cap-mc-reason" aria-required="true"' +
                          ' placeholder="Explain in your own words"></textarea>' +
                      '<p class="cap-fineprint cap-mc-practnote">The scores below are from the practice run with a fellow nursing student.</p>' +
                  '</div>' +
              '</div>'
            : '';
        rootEl.innerHTML = panelHint(
            MINICOG.TITLE,
            'Rapid dementia screen (~3 min). Tick the words the ' + who() + ' recalled; the scores total automatically.',
            statusHtml +
            '<div class="cap-careplan-box">' +
                '<h4>Step 1 — 3-Word Registration</h4>' +
                '<p>1. ' + esc(person(MINICOG.STEPS[0])).replace(/Ocean Desk Tractor$/, '<strong style="font-size:15px;letter-spacing:0.5px;">Ocean · Desk · Tractor</strong>') + '</p>' +
            '</div>' +
            '<div class="cap-careplan-box">' +
                '<h4>Step 2 — Clock Drawing Test</h4>' +
                '<p class="cap-hint">2. ' + esc(person(MINICOG.STEPS[1])) + '</p>' +
                '<div class="cap-clock-wrap">' +
                    '<canvas id="capClockCanvas" width="400" height="400" aria-label="Clock drawing area" style="border:1px solid var(--clx-border);border-radius:4px;touch-action:none;display:block;margin:0 auto;max-width:100%;cursor:crosshair;background:#fff;"></canvas>' +
                    '<div style="display:flex;gap:8px;justify-content:center;margin-top:8px;">' +
                        '<button type="button" class="cap-btn-sm" id="capClockClear">Clear drawing</button>' +
                    '</div>' +
                '</div>' +
            '</div>' +
            '<div class="cap-careplan-box">' +
                '<h4>Step 3 — Word Recall</h4>' +
                '<p>3. ' + esc(person(MINICOG.STEPS[2])) + '</p>' +
            '</div>' +
            '<div class="cap-careplan-box">' +
                '<h4>Scoring</h4>' +
                '<p>1. ' + esc(MINICOG.SCORE_WORDS) + '</p>' +
                '<div class="cap-word-opts" role="group" aria-label="Words remembered">' + wordsHtml +
                    '<button type="button" class="cap-chip cap-mc-none" data-mc-none aria-pressed="false">None recalled</button>' +
                '</div>' +
                '<p class="cap-mc-recall" id="capMcRecall" aria-live="polite"></p>' +
                (legacy ? '<p class="cap-fineprint" id="capMinicogLegacy">A recall score of ' + esc(view0.recall) + ' was entered earlier without the words. Tick the words remembered to record which ones — the score then follows the ticks.</p>' : '') +
                (showRecallSel
                    ? '<div class="cap-grid g2" style="margin-top:10px;">' +
                          field(MINICOG.RECALL_LABEL, 'recall', { tag: 'select', optionsHtml:
                              '<option value="">—</option>' +
                              '<option value="0">0</option>' +
                              '<option value="1">1</option>' +
                              '<option value="2">2</option>' +
                              '<option value="3">3</option>'
                          }) +
                      '</div>'
                    : '') +
                '<p style="margin-top:10px;">2. ' + esc(MINICOG.SCORE_CLOCK) + '</p>' +
                '<div class="cap-grid g2" style="margin-top:8px;">' +
                    field(MINICOG.CLOCK_LABEL, 'clock', { tag: 'select', optionsHtml:
                        '<option value="">—</option>' +
                        '<option value="2">2 — Normal</option>' +
                        '<option value="0">0 — Abnormal</option>'
                    }) +
                '</div>' +
            '</div>' +
            '<div id="capMinicogScore"></div>' +
            field('Additional observations / notes', 'notes', { rows: 3 }) + '<p class="cap-fineprint" style="font-style:italic;">Mini-Cog © S. Borson. All rights reserved.</p>'
        );
        bindFields(rootEl, state, onChange);
        const recallSel = rootEl.querySelector('[data-cap-field="recall"]');
        // Status: in place, no re-render (keeps focus and the drawing)
        const practiceBox = rootEl.querySelector('[data-mc-practice]');
        const reasonTa = rootEl.querySelector('textarea[data-cap-field="reason"]');
        rootEl.querySelectorAll('input[type="radio"][data-mc-status]').forEach(function (r) {
            r.addEventListener('change', function () {
                if (!r.checked) return;
                state.status = r.value;
                rootEl.querySelectorAll('input[type="radio"][data-mc-status]').forEach(function (x) {
                    const lbl = x.closest('.cap-morse-opt');
                    if (lbl) lbl.classList.toggle('selected', x.checked);
                });
                if (practiceBox) practiceBox.hidden = r.value !== 'practice';
                if (reasonTa && r.value === 'practice') autoGrow(reasonTa);
                if (typeof onChange === 'function') onChange();
            });
        });
        if (reasonTa) {
            autoGrow(reasonTa);
            reasonTa.addEventListener('input', function () { autoGrow(reasonTa); });
        }

        function syncRecall() {
            const v = CAP.readMinicog(state);
            if (recallSel) {
                // The ticks decide the score once any word is ticked
                recallSel.disabled = v.wordsTicked;
                // With no word ticked the dropdown is in charge: show what is stored
                recallSel.value = v.wordsTicked ? String(v.recall) : (state.recall == null ? '' : String(state.recall));
            }
        }
        // "None recalled" = recall 0 with no word ticked
        const noneBtn = rootEl.querySelector('[data-mc-none]');
        function noneOn() {
            const v = CAP.readMinicog(state);
            return !v.wordsTicked && v.recall === 0;
        }
        function updateScore() {
            const v = CAP.readMinicog(state);
            if (noneBtn) {
                const on = noneOn();
                noneBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
                noneBtn.classList.toggle('selected', on);
            }
            const rec = document.getElementById('capMcRecall');
            if (rec) rec.innerHTML = 'Words recalled: <strong>' + (v.recall == null ? '—' : esc(v.recall)) + '</strong> / ' + MINICOG.WORDS.length;
            const block = document.getElementById('capMinicogScore');
            if (!block) return;
            // Same Total bar as the other scales, scored or not
            block.innerHTML = scoreBlock(v.total == null ? '—' : v.total, 'Mini-Cog Total (0–5)', v.label, v.cls) +
                '<p class="cap-fineprint cap-scale-legend">' + esc(MINICOG.TOTAL_LABEL) + '</p>';
        }
        if (noneBtn) noneBtn.addEventListener('click', function () {
            if (noneOn()) {
                // Off: give back the recall number held before None was
                // turned on (e.g. a legacy dropdown score), else blank
                state.recall = state.recallLegacy == null ? '' : String(state.recallLegacy);
            } else {
                // On: with no word ticked, keep the number the dropdown held
                // so turning None off restores it (with words ticked,
                // recallLegacy already holds the pre-tick number)
                if (!CAP.readMinicog(state).wordsTicked) {
                    state.recallLegacy = state.recall == null ? '' : String(state.recall);
                }
                if (state.words && typeof state.words === 'object') {
                    MINICOG.WORDS.forEach(function (w) { state.words[w.key] = false; });
                }
                rootEl.querySelectorAll('input[type="checkbox"][data-minicog-word]').forEach(function (cb) {
                    cb.checked = false;
                    const lbl = cb.closest('.cap-word-opt');
                    if (lbl) lbl.classList.remove('selected');
                });
                state.recall = '0';
            }
            const note = document.getElementById('capMinicogLegacy');
            if (note) note.remove();
            syncRecall();
            updateScore();
            if (typeof onChange === 'function') onChange();
        });
        rootEl.querySelectorAll('input[type="checkbox"][data-minicog-word]').forEach(function (cb) {
            cb.addEventListener('change', function () {
                if (!state.words || typeof state.words !== 'object') state.words = {};
                MINICOG.WORDS.forEach(function (w) { if (state.words[w.key] == null) state.words[w.key] = false; });
                const before = MINICOG.WORDS.filter(function (w) { return state.words[w.key]; }).length;
                // First tick: keep the recall number the dropdown held (e.g. a
                // legacy score) so unticking every word gives it back.
                if (before === 0 && cb.checked) state.recallLegacy = state.recall == null ? '' : String(state.recall);
                state.words[cb.getAttribute('data-minicog-word')] = cb.checked;
                const lbl = cb.closest('.cap-word-opt');
                if (lbl) lbl.classList.toggle('selected', cb.checked);
                const n = MINICOG.WORDS.filter(function (w) { return state.words[w.key]; }).length;
                state.recall = n ? String(n) : (state.recallLegacy == null ? '0' : String(state.recallLegacy));
                const note = document.getElementById('capMinicogLegacy');
                if (note) note.remove();
                syncRecall();
                updateScore();
                if (typeof onChange === 'function') onChange();
            });
        });
        ['recall', 'clock'].forEach(function (k) {
            const el = rootEl.querySelector('[data-cap-field="' + k + '"]');
            if (el) el.addEventListener('change', updateScore);
        });
        syncRecall();
        updateScore();

        // Canvas drawing. A light circle guide is drawn like the printed
        // form's; it becomes part of the saved drawing once the student draws.
        const canvas = document.getElementById('capClockCanvas');
        if (canvas) {
            const ctx = canvas.getContext('2d');
            function guide() {
                ctx.save();
                ctx.strokeStyle = '#9aa7b6';
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.arc(canvas.width / 2, canvas.height / 2, canvas.width / 2 - 24, 0, Math.PI * 2);
                ctx.stroke();
                ctx.restore();
            }
            ctx.lineWidth = 2;
            ctx.lineCap = 'round';
            ctx.strokeStyle = '#1a3a5c';
            // Restore from state if present
            if (state.clockPng) {
                const img = new Image();
                img.onload = function () { ctx.drawImage(img, 0, 0, canvas.width, canvas.height); };
                img.src = state.clockPng;
            } else {
                guide();
            }
            let drawing = false;
            function pos(ev) {
                const rect = canvas.getBoundingClientRect();
                const x = ((ev.clientX || (ev.touches && ev.touches[0].clientX)) - rect.left) * (canvas.width / rect.width);
                const y = ((ev.clientY || (ev.touches && ev.touches[0].clientY)) - rect.top) * (canvas.height / rect.height);
                return { x, y };
            }
            function start(ev) { ev.preventDefault(); drawing = true; const p = pos(ev); ctx.beginPath(); ctx.moveTo(p.x, p.y); }
            function move(ev)  { if (!drawing) return; ev.preventDefault(); const p = pos(ev); ctx.lineTo(p.x, p.y); ctx.stroke(); }
            function end(ev)   { if (!drawing) return; drawing = false; saveClockPng(); }
            canvas.addEventListener('mousedown', start);
            canvas.addEventListener('mousemove', move);
            canvas.addEventListener('mouseup', end);
            canvas.addEventListener('mouseleave', end);
            canvas.addEventListener('touchstart', start, { passive: false });
            canvas.addEventListener('touchmove', move, { passive: false });
            canvas.addEventListener('touchend', end);
            function saveClockPng() {
                try {
                    state.clockPng = canvas.toDataURL('image/png');
                    if (typeof onChange === 'function') onChange();
                } catch (e) {}
            }
            const clearBtn = document.getElementById('capClockClear');
            if (clearBtn) clearBtn.addEventListener('click', function () {
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                guide();
                state.clockPng = null;
                if (typeof onChange === 'function') onChange();
            });
        }
    };

    // ---------- SBAR ----------
    R.sbar = function (rootEl, state, onChange) {
        rootEl.innerHTML = panelHint(
            'SBAR Report Sheet',
            'Situation · Background · Assessment · Recommendation. Used for shift handoff or provider update.',
            // S
            '<section class="cap-sbar-block"><h4><span class="cap-sbar-letter">S</span>Situation</h4>' +
                field('Situation of concern (brief overview, clear and succinct)', 'situation', { rows: 3 }) +
            '</section>' +
            // B
            '<section class="cap-sbar-block"><h4><span class="cap-sbar-letter">B</span>Background</h4>' +
                field('Brief Hx (reason for admission, diagnoses, etc.)', 'background', { rows: 3 }) +
                '<div class="cap-grid g2">' +
                    field('Allergies', 'allergies', { tag: 'input' }) +
                    field('Code status', 'code', { tag: 'input' }) +
                '</div>' +
            '</section>' +
            // A
            '<section class="cap-sbar-block"><h4><span class="cap-sbar-letter">A</span>Assessment</h4>' +
                '<div class="cap-grid cap-vitals">' +
                    field('BP', 'bp', { tag: 'input' }) +
                    field('HR', 'hr', { tag: 'input' }) +
                    field('RR', 'rr', { tag: 'input' }) +
                    field('Temp', 'temp', { tag: 'input' }) +
                    field('SpO₂', 'spo2', { tag: 'input' }) +
                '</div>' +
                '<div class="cap-grid g2">' +
                    field('O₂ Requirements', 'o2', { tag: 'input' }) +
                    field('Nausea', 'nausea', { tag: 'input' }) +
                '</div>' +
                '<div class="cap-grid g3">' +
                    field('Pain (0–10)', 'pain_level', { tag: 'input', type: 'number', min: 0, max: 10 }) +
                    field('Pain location', 'pain_location', { tag: 'input' }) +
                    field(Who() + ' description', 'pain_description', { tag: 'input' }) +
                '</div>' +
                '<div class="cap-grid g2">' +
                    field('IV access', 'iv', { tag: 'input' }) +
                    field('Fluids running / rate', 'fluids', { tag: 'input' }) +
                '</div>' +
                field('Procedures / scans done', 'procedures', { rows: 2 }) +
                field('Labs drawn & significant results', 'labs', { rows: 2 }) +
                '<div class="cap-grid g3">' +
                    field('Ambulatory status', 'ambulatory', { tag: 'select', optionsHtml:
                        '<option value="">—</option><option>Independent</option><option>Cane</option><option>Walker</option><option>Crutches</option><option>Wheelchair</option><option>Bedbound</option>'
                    }) +
                    field('Fall risk', 'fall_risk', { tag: 'select', optionsHtml:
                        '<option value="">—</option><option>No</option><option>Yes</option>'
                    }) +
                    field('LOC', 'loc', { tag: 'input' }) +
                '</div>' +
                field('Wounds / dressings / ostomies / drains', 'wounds', { rows: 2 }) +
                field('Other assessments', 'other', { rows: 2 }) +
                field('Care plan interventions implemented', 'interventions', { rows: 2 }) +
            '</section>' +
            // R
            '<section class="cap-sbar-block"><h4><span class="cap-sbar-letter">R</span>Recommendations</h4>' +
                field('Recommended action (What would you like the physician to do?)', 'recommendation', { rows: 3 }) +
                field('Other thoughts · Orders received (and repeated back)', 'orders', { rows: 3 }) +
            '</section>'
        );
        bindFields(rootEl, state, onChange);
    };

    // ---------- Placeholders for not-yet-implemented modules ----------
    function placeholder(label) {
        return function (rootEl, state, onChange) {
            rootEl.innerHTML = '<div class="cap-tab-empty">' +
                '<strong>' + esc(label) + ' renderer coming in a later commit.</strong>' +
                'A sandbox textarea autosaves to <code>state._sandboxText</code> for now.' +
                '<textarea id="capSandboxTa" rows="6" data-cap-field="_sandboxText" class="cap-tf" style="margin-top:14px;"></textarea>' +
            '</div>';
            bindFields(rootEl, state, onChange);
        };
    }
    R.notes = function (rootEl, state, onChange) {
        rootEl.innerHTML = panelHint(
            'General Notes',
            'Free-form space for shift observations, preceptor feedback, questions for your instructor, etc.',
            '<textarea data-cap-field="text" rows="22" class="cap-tf" style="font-family:ui-monospace,monospace;font-size:13px;line-height:1.7;"></textarea>'
        );
        bindFields(rootEl, state, onChange);
    };
    // ---------- BEHAVIOR (ABC) ----------
    R.behavior = function (rootEl, state, onChange) {
        if (!Array.isArray(state.events)) state.events = [emptyBehavior()];
        function emptyBehavior() {
            return {
                date:'', time:'', location:'',
                ant_going_on:'', ant_what_else:'',
                behavior:'', duration:'',
                cons_interaction:'', cons_what_else:'',
                interventions:'', effect:''
            };
        }
        function render() {
            const eventsHtml = state.events.map(function (ev, i) {
                return '<div class="cap-behavior-event">' +
                    '<div class="cap-behavior-head">' +
                        '<span class="cap-behavior-num">Event ' + (i + 1) + '</span>' +
                        '<button type="button" class="cap-row-del" data-del="' + i + '" title="Delete event" aria-label="Delete event ' + (i + 1) + '">&times;</button>' +
                    '</div>' +
                    '<div class="cap-grid g3">' +
                        ev_field('Date', i, 'date', { tag: 'input', type: 'date' }) +
                        ev_field('Time', i, 'time', { tag: 'input', type: 'time' }) +
                        ev_field('Location', i, 'location', { tag: 'input' }) +
                    '</div>' +
                    '<h5 class="cap-behavior-section">B — Behavior (fill out first)</h5>' +
                    '<div class="cap-grid g2">' +
                        ev_field('Behavior — what happened?', i, 'behavior', { rows: 2 }) +
                        ev_field('Duration', i, 'duration', { tag: 'input' }) +
                    '</div>' +
                    '<h5 class="cap-behavior-section">A — Antecedents (what was happening before)</h5>' +
                    '<div class="cap-grid g2">' +
                        ev_field('What was going on?', i, 'ant_going_on', { rows: 2 }) +
                        ev_field('What else?', i, 'ant_what_else', { rows: 2 }) +
                    '</div>' +
                    '<h5 class="cap-behavior-section">C — Consequences (what happened immediately after)</h5>' +
                    '<div class="cap-grid g2">' +
                        ev_field('Interaction with staff/peers', i, 'cons_interaction', { rows: 2 }) +
                        ev_field('What else?', i, 'cons_what_else', { rows: 2 }) +
                    '</div>' +
                    '<div class="cap-grid g2">' +
                        ev_field('Interventions tried', i, 'interventions', { rows: 2 }) +
                        ev_field('Effect of interventions', i, 'effect', { rows: 2 }) +
                    '</div>' +
                '</div>';
            }).join('');
            rootEl.innerHTML = panelHint(
                'Behavioral Assessment Form (ABC)',
                'One entry per event. <strong>B</strong> first (clearly describe), then <strong>A</strong> (what was happening before), then <strong>C</strong> (what happened after, before intervention).',
                eventsHtml +
                '<button class="cap-add-row" id="cap-behavior-add">+ Add behavioral event</button>'
            );
            rootEl.querySelectorAll('textarea[data-ev], input[data-ev]').forEach(function (el) {
                el.addEventListener('input', function () {
                    const i = parseInt(el.dataset.ev, 10);
                    const col = el.dataset.col;
                    if (state.events[i]) {
                        state.events[i][col] = el.value;
                        if (typeof onChange === 'function') onChange();
                    }
                });
            });
            rootEl.querySelectorAll('[data-del]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    deleteRow(rootEl, state, function () { return state.events; }, parseInt(btn.dataset.del, 10), {
                        what: 'Behavior event', render: render, onChange: onChange,
                        reseed: function (list) { list.push(emptyBehavior()); },
                        delAttr: 'data-del', addSel: '#cap-behavior-add'
                    });
                });
            });
            const addBtn = rootEl.querySelector('#cap-behavior-add');
            if (addBtn) addBtn.addEventListener('click', function () {
                state.events.push(emptyBehavior());
                if (typeof onChange === 'function') onChange();
                render();
            });
        }
        function ev_field(label, i, col, opts) {
            opts = opts || {};
            const tag = opts.tag || 'textarea';
            const rows = opts.rows || 2;
            const type = ' type="' + esc(opts.type || 'text') + '"';
            const v = (state.events[i] && state.events[i][col]) || '';
            const id = fieldId('ev' + i + '_' + col);
            const ctl = tag === 'textarea'
                ? '<textarea id="' + id + '" data-ev="' + i + '" data-col="' + col + '" rows="' + rows + '" class="cap-tf">' + esc(v) + '</textarea>'
                : '<input id="' + id + '" data-ev="' + i + '" data-col="' + col + '"' + type + ' value="' + esc(v) + '" class="cap-tf">';
            return '<div class="cap-field"><label class="cap-label" for="' + id + '">' + esc(label) + '</label>' + ctl + '</div>';
        }
        render();
    };

    // ---------- NCSBN CLINICAL JUDGMENT MODEL ----------
    // Seven answer boxes, one per row of the Word form's TABLE 6
    // (FORM.NCSBN_ROWS). Stored as state.boxes{s1..s6b} with state._schema = 3.
    // Packets saved with the old six boxes (state.steps[0..5]) are shown
    // through CAP_MODULES.readNcsbn() and only rewritten in the new shape
    // when the student edits a box; state.steps itself is left untouched.
    R.ncsbn = function (rootEl, state, onChange) {
        const isNew = state._schema >= 3 || (state.boxes && typeof state.boxes === 'object');
        const view = CAP.readNcsbn ? CAP.readNcsbn(state) : {};
        const migrated = !isNew && NCSBN_ROWS.some(function (r) { return String(view[r.key] || '').trim(); });
        const stepsHtml = NCSBN_ROWS.map(function (s) {
            return '<div class="cap-ncsbn-step">' +
                '<div class="cap-ncsbn-num' + ((s.badge || s.num).length > 1 ? ' wide' : '') + '">' + esc(s.badge || s.num) + '</div>' +
                '<div class="cap-ncsbn-body">' +
                    '<h4>' + esc(s.step + (s.cont ? ' (continued)' : '')) + '</h4>' +
                    '<p class="cap-hint" style="margin-bottom:6px;">' + esc(s.prompt) + '</p>' +
                    '<textarea data-ncsbn="' + esc(s.key) + '" rows="3" class="cap-tf" aria-label="' + esc(s.step + ' — ' + s.prompt) + '"></textarea>' +
                '</div>' +
            '</div>';
        }).join('');
        rootEl.innerHTML = panelHint(
            'Six Steps of the NCSBN Clinical Judgment Model',
            'Work through the six steps for this ' + who() + '. One box per row of the program form.',
            (migrated
                ? '<p class="cap-fineprint cap-ncsbn-migrated">Your earlier answers were moved into the matching rows of the program form. ' +
                  'The old Step 3 answer is in the first Step 3 box, Step 4 and Step 5 share one box, and the old Evaluate answer is in the first Step 6 box.</p>'
                : '') +
            stepsHtml
        );
        rootEl.querySelectorAll('textarea[data-ncsbn]').forEach(function (el) {
            const key = el.getAttribute('data-ncsbn');
            el.value = view[key] || '';
            el.addEventListener('input', function () {
                // First edit: write the whole migrated set in the new shape
                if (!state.boxes || typeof state.boxes !== 'object') state.boxes = Object.assign({}, view);
                state._schema = 3;
                state.boxes[key] = el.value;
                view[key] = el.value;
                if (typeof onChange === 'function') onChange();
            });
        });
    };

    // ---------- PROGRESS NOTES (multi-format) ----------
    const NOTE_FORMATS = {
        DAR:       { fields: [ {k:'d',label:'Data'},{k:'a',label:'Action'},{k:'r',label:'Response'} ] },
        DARP:      { fields: [ {k:'d',label:'Data'},{k:'a',label:'Action'},{k:'r',label:'Response'},{k:'p',label:'Plan'} ] },
        Narrative: { fields: [ {k:'narrative',label:'Narrative',rows:6} ] },
        SOAP:      { fields: [ {k:'s',label:'Subjective'},{k:'o',label:'Objective'},{k:'a',label:'Assessment'},{k:'p',label:'Plan'} ] },
        PIE:       { fields: [ {k:'p',label:'Problem'},{k:'i',label:'Intervention'},{k:'e',label:'Evaluation'} ] },
        SOAPIE:    { fields: [ {k:'s',label:'Subjective'},{k:'o',label:'Objective'},{k:'a',label:'Assessment'},{k:'p',label:'Plan'},{k:'i',label:'Intervention'},{k:'e',label:'Evaluation'} ] }
    };
    R.progressNotes = function (rootEl, state, onChange) {
        if (!Array.isArray(state.notes)) state.notes = [emptyNote()];
        function emptyNote() {
            return { format:'DARP', focus:'', date:'', time:'',
                d:'', a:'', r:'', p:'', narrative:'', s:'', o:'', i:'', e:'' };
        }
        function render() {
            const notesHtml = state.notes.map(function (n, i) {
                const fmt = NOTE_FORMATS[n.format] || NOTE_FORMATS.DARP;
                const showFocus = n.format === 'DAR' || n.format === 'DARP';
                const fieldsHtml = fmt.fields.map(function (f) {
                    return '<div class="cap-pn-row">' +
                        '<div class="cap-pn-letter">' + (f.label[0] || '') + '<small>' + esc(f.label) + '</small></div>' +
                        '<textarea data-note="' + i + '" data-col="' + f.k + '" rows="' + (f.rows || 2) + '" class="cap-tf">' + esc(n[f.k] || '') + '</textarea>' +
                    '</div>';
                }).join('');
                return '<div class="cap-pn-note">' +
                    '<div class="cap-pn-head">' +
                        '<span class="cap-pn-num">Note ' + (i + 1) + '</span>' +
                        '<select data-note="' + i + '" data-col="format" class="cap-tf cap-pn-format">' +
                            Object.keys(NOTE_FORMATS).map(function (k) {
                                return '<option' + (k === n.format ? ' selected' : '') + '>' + k + '</option>';
                            }).join('') +
                        '</select>' +
                        '<button type="button" class="cap-row-del" data-del="' + i + '" title="Delete note" aria-label="Delete note ' + (i + 1) + '">&times;</button>' +
                    '</div>' +
                    '<div class="cap-grid g3">' +
                        '<div class="cap-field"><label class="cap-label">Date</label><input type="date" data-note="' + i + '" data-col="date" class="cap-tf" value="' + esc(n.date) + '"></div>' +
                        '<div class="cap-field"><label class="cap-label">Time</label><input type="time" data-note="' + i + '" data-col="time" class="cap-tf" value="' + esc(n.time) + '"></div>' +
                        (showFocus
                            ? '<div class="cap-field"><label class="cap-label">Focus</label><input type="text" data-note="' + i + '" data-col="focus" class="cap-tf" value="' + esc(n.focus) + '"></div>'
                            : '<div></div>') +
                    '</div>' +
                    fieldsHtml +
                '</div>';
            }).join('');
            rootEl.innerHTML = panelHint(
                'Nurses Progress Notes',
                'Required per shift: 2 notes for 8-hour, 3 notes for 12-hour shifts. Pick a format per note. Format reference at the bottom.',
                notesHtml +
                '<button class="cap-add-row" id="cap-pn-add">+ Add progress note</button>' +
                '<details class="cap-pn-help"><summary>Format reference</summary>' +
                    '<p><strong>DAR</strong> — Data · Action · Response</p>' +
                    '<p><strong>DARP</strong> — Data · Action · Response · Plan</p>' +
                    '<p><strong>Narrative</strong> — Chronological free-text note</p>' +
                    '<p><strong>SOAP</strong> — Subjective · Objective · Assessment · Plan</p>' +
                    '<p><strong>PIE</strong> — Problem · Intervention · Evaluation</p>' +
                    '<p><strong>SOAPIE</strong> — SOAP + Intervention · Evaluation</p>' +
                '</details>'
            );
            // Wire field inputs
            rootEl.querySelectorAll('[data-note]').forEach(function (el) {
                const i = parseInt(el.dataset.note, 10);
                const col = el.dataset.col;
                const evt = (el.tagName === 'SELECT' || el.type === 'date' || el.type === 'time') ? 'change' : 'input';
                el.addEventListener(evt, function () {
                    if (!state.notes[i]) return;
                    state.notes[i][col] = el.value;
                    if (typeof onChange === 'function') onChange();
                    if (col === 'format') render(); // re-render to swap fields
                });
            });
            // Wire delete
            rootEl.querySelectorAll('[data-del]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    deleteRow(rootEl, state, function () { return state.notes; }, parseInt(btn.dataset.del, 10), {
                        what: 'Progress note', render: render, onChange: onChange,
                        reseed: function (list) { list.push(emptyNote()); },
                        delAttr: 'data-del', addSel: '#cap-pn-add'
                    });
                });
            });
            // Wire add
            const addBtn = rootEl.querySelector('#cap-pn-add');
            if (addBtn) addBtn.addEventListener('click', function () {
                state.notes.push(emptyNote());
                if (typeof onChange === 'function') onChange();
                render();
            });
        }
        render();
    };

    // ---------- CARE PLAN (NANDA, single-plan) ----------
    R.carePlan = function (rootEl, state, onChange) {
        function box(title, hint, inner) {
            return '<div class="cap-cp-box">' +
                '<h4>' + esc(title) + '</h4>' +
                (hint ? '<p class="cap-hint">' + hint + '</p>' : '') +
                inner +
            '</div>';
        }
        function intervention(tag, prefix) {
            return '<div class="cap-cp-iv">' +
                '<h5><span class="cap-cp-iv-tag">' + tag + '</span>' + tag + ' Intervention</h5>' +
                field('Intervention', prefix + '_intervention', { rows: 2 }) +
                field('Rationale',    prefix + '_rationale',    { rows: 2 }) +
            '</div>';
        }
        rootEl.innerHTML = panelHint(
            'Nursing Care Plan',
            'NANDA diagnostic structure with SMART goals and Assess / Do / Teach interventions.',
            box('OMEGA-7 / Assessment Finding',
                'Identified issue that can be modified to help ' + who() + ' outcome.<br><em>Example: Air — ' + Who() + ' is on 2L O₂, normally on room air at home.</em>',
                field('', 'finding', { rows: 2 })) +
            box('Nursing Diagnostic Statement',
                'NANDA Dx r/t problem [secondary to medical Dx] aeb signs/symptoms.<br><em>Example: Impaired gas exchange r/t airway obstruction secondary to COPD aeb wheezing, fatigue after 10 ft walking, SpO₂ &lt;88% with exertion.</em>',
                field('', 'dx', { rows: 2 })) +
            box('Short-Term Goal',
                'End of shift or within a week. Begin with the ' + who() + '. SMART: Specific, Measurable, Achievable, Relevant, Timebound.',
                field('Goal', 'st_goal', { rows: 2 }) +
                intervention('Assess', 'st_assess') +
                intervention('Do',     'st_do') +
                intervention('Teach',  'st_teach')) +
            box('Long-Term Goal',
                'Weeks to months. Begin with the ' + who() + '. SMART.',
                field('Goal', 'lt_goal', { rows: 2 }) +
                intervention('Assess', 'lt_assess') +
                intervention('Do',     'lt_do') +
                intervention('Teach',  'lt_teach')) +
            box('Summary of Care',
                'Current interventions/treatments moving ' + who() + ' toward discharge, focused on primary dx.',
                field('', 'summary', { rows: 4 })) +
            // Schema 7 — the essay template's last care-plan box (its prompt,
            // without the brackets, worded for this packet's person)
            box('Discharge Plan',
                esc(cpPrompt('discharge', 'Other problems identified that needs other elements of the team, further evaluation, or treatment to get patient home.')),
                field('', 'discharge', { rows: 3 }))
        );
        bindFields(rootEl, state, onChange);
    };
    // A care-plan prompt from the essay template (FORM.ESSAY.CARE_PLAN), outer
    // brackets dropped and "patient" swapped for who().
    function cpPrompt(key, fallback) {
        const cp = FORM.ESSAY && FORM.ESSAY.CARE_PLAN && FORM.ESSAY.CARE_PLAN[key];
        const t = String((cp && cp[1]) || fallback || '').trim().replace(/^\((.*)\)$/, '$1');
        return t.replace(/\bpatient\b/g, who());
    }

    // ---------- HEAD-TO-TOE ASSESSMENT ----------
    // The Word form's regions and items (FORM.H2T in cap-modules.js) in its
    // two-column layout (stacked on phones), with the body diagram in Skin.
    // Each item is stored under its own key (schema 5; state._schema = 5 is
    // stamped on the first edit). An old packet's 9 free-text systems stay
    // under their old keys and show — still editable — as "Previous notes"
    // in the matching region (CAP.readHeadToToe), so nothing is lost.
    // ctx (4th arg) is set when called for the Day 2 instance (headToToe2):
    // ctx.title is the heading, ctx.moduleId keeps element ids distinct.
    const H2T = FORM.H2T || { REGIONS: [], LEGACY: [], BODY: { VIEWS: [], VIEW_BY_KEY: {} } };
    // Where each body view sits in the editor's SVG (viewBox 230 × 352)
    let h2tResizeHandler = null;  // the open H2T editor's resize listener
    const BODY_POS = { front: { x: 5, y: 4 }, back: { x: 125, y: 4 }, head: { x: 5, y: 236 }, feet: { x: 125, y: 236 } };
    function svgNum(n) { return String(Math.round(n * 100) / 100); }
    function bodyShapeSvg(sh) {
        if (sh.e) {
            return '<ellipse class="cap-body-line" cx="' + svgNum(sh.e[0]) + '" cy="' + svgNum(sh.e[1]) + '" rx="' + svgNum(sh.e[2]) + '" ry="' + svgNum(sh.e[3]) + '"/>';
        }
        if (sh.l) {
            return '<polyline class="cap-body-line" points="' + sh.l.map(function (p) { return svgNum(p[0]) + ',' + svgNum(p[1]); }).join(' ') + '"/>';
        }
        if (sh.p && CAP.bodyCurves) {
            const d = 'M' + svgNum(sh.p[0][0]) + ' ' + svgNum(sh.p[0][1]) + CAP.bodyCurves(sh.p, sh.closed).map(function (s) {
                return ' C' + svgNum(s.c1[0]) + ' ' + svgNum(s.c1[1]) + ' ' + svgNum(s.c2[0]) + ' ' + svgNum(s.c2[1]) + ' ' + svgNum(s.p[0]) + ' ' + svgNum(s.p[1]);
            }).join('') + (sh.closed ? ' Z' : '');
            return '<path class="cap-body-line" d="' + d + '"/>';
        }
        return '';
    }
    R.headToToe = function (rootEl, state, onChange, ctx) {
        ctx = ctx || {};
        const uid = 'h2t' + (ctx.moduleId ? '-' + String(ctx.moduleId).replace(/[^A-Za-z0-9_-]/g, '') : '');
        const view = CAP.readHeadToToe ? CAP.readHeadToToe(state) : { values: {}, markers: [], legacy: [], isNew: false };
        const vals = view.values;
        const markers = view.markers;
        const VIEWS = H2T.BODY.VIEWS;
        const legacyByRegion = {};
        view.legacy.forEach(function (l) { (legacyByRegion[l.region] = legacyByRegion[l.region] || []).push(l); });
        const regionTitle = {};
        H2T.REGIONS.forEach(function (r) { regionTitle[r.id] = r.title; });

        function changed() {
            state._schema = 5;
            if (typeof onChange === 'function') onChange();
            queueJumpDots();
        }
        // Grow a textarea to its content (border included) so answers never clip
        function grow(ta) {
            if (!ta || ta.tagName !== 'TEXTAREA') return;
            ta.style.height = 'auto';
            const border = ta.offsetHeight - ta.clientHeight;
            if (ta.scrollHeight) ta.style.height = (ta.scrollHeight + Math.max(0, border)) + 'px';
        }
        // Column widths settle after the first layout (and change on resize /
        // rotation), so size every box again then.
        function regrowAll() { rootEl.querySelectorAll('textarea.cap-h2t-tf').forEach(grow); }
        if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(regrowAll);
        const onResize = function () {
            if (!rootEl.querySelector('.cap-h2t-cols')) { window.removeEventListener('resize', onResize); return; }
            regrowAll();
        };
        if (h2tResizeHandler) window.removeEventListener('resize', h2tResizeHandler);
        h2tResizeHandler = onResize;
        window.addEventListener('resize', onResize);
        function fid(key) { return uid + '-' + key; }
        // f (optional): a form field's editor-only inputmode / placeholder
        // (vitals). Still a textarea, so the value is saved and printed as typed.
        function tf(id, ariaLabel, cls, f) {
            f = f || {};
            return '<textarea id="' + fid(id) + '" rows="1" class="cap-tf cap-h2t-tf' + (cls ? ' ' + cls : '') + '" data-h2t="' + esc(id) + '"' +
                (ariaLabel ? ' aria-label="' + esc(ariaLabel) + '"' : '') +
                (f.inputmode ? ' inputmode="' + esc(f.inputmode) + '"' : '') +
                (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : '') + '>' + esc(vals[id] || '') + '</textarea>';
        }
        // Quick-fill words under a box (cap-modules.js `chips`; screen only).
        // They only insert text: see chipInsert().
        function chipsHtml(it, name) {
            if (!Array.isArray(it.chips) || !it.chips.length) return '';
            return '<div class="cap-h2t-chips" role="group" aria-label="' + esc('Quick fill: ' + name) + '">' +
                it.chips.map(function (c) {
                    return '<button type="button" class="cap-chip" data-h2t-chip="' + esc(it.id) + '" data-chip-text="' + esc(c) + '">' + esc(c) + '</button>';
                }).join('') +
            '</div>';
        }
        // ctxLabel: region (and group) name, so a screen reader hears
        // "Upper Extremities, ROM: Left" rather than just "Left".
        function textHtml(it, sub, ctxLabel) {
            const chips = chipsHtml(it, [ctxLabel, it.label.replace(/:$/, '')].filter(Boolean).join(', '));
            return '<div class="cap-h2t-item' + (sub || it.sub ? ' sub' : '') + '">' +
                '<label class="cap-h2t-lbl" for="' + fid(it.id) + '">' + esc(it.label) + '</label>' +
                (chips ? '<div class="cap-h2t-tfwrap">' + tf(it.id) + chips + '</div>' : tf(it.id)) +
            '</div>';
        }
        function checksHtml(it, sub, ctxLabel) {
            const v = vals[it.id];
            const name = [ctxLabel, it.label || it.opts.map(function (o) { return o.label; }).join(' / ')].filter(Boolean).join(', ') +
                (it.single ? ' (choose one)' : '');
            const helpId = it.help ? fid(it.id + '-help') : '';
            return '<div class="cap-h2t-item' + (sub || it.sub ? ' sub' : '') + '">' +
                '<span class="cap-h2t-lbl" aria-hidden="true">' + esc(it.label) + '</span>' +
                '<div class="cap-h2t-checkwrap">' +
                '<div class="cap-h2t-checks" role="group" aria-label="' + esc(name) + '"' + (helpId ? ' aria-describedby="' + helpId + '"' : '') + '>' +
                    it.opts.map(function (o) {
                        const on = it.single ? v === o.key : !!(v && v[o.key]);
                        return '<label class="cap-h2t-chk' + (on ? ' selected' : '') + '">' +
                            '<input type="checkbox" data-h2t-chk="' + esc(it.id) + '" data-opt="' + esc(o.key) + '"' +
                                (it.single ? ' data-single="1"' : '') + (on ? ' checked' : '') + '>' +
                            '<span>' + esc(o.label) + '</span>' +
                        '</label>';
                    }).join('') +
                '</div>' +
                (helpId ? '<p class="cap-fineprint cap-h2t-help" id="' + helpId + '">' + esc(it.help) + '</p>' : '') +
                '</div>' +
            '</div>';
        }
        function inlineHtml(it) {
            return '<div class="cap-h2t-item cap-h2t-inline">' +
                '<span class="cap-h2t-lbl">' + esc(it.label) + '</span>' +
                '<div class="cap-h2t-fields">' + it.fields.map(function (f) {
                    if (f.ids) {
                        const aria = f.aria || [f.label, f.label];
                        return '<span class="cap-h2t-mini cap-h2t-split"><label for="' + fid(f.ids[0]) + '">' + esc(f.label) + '</label>' +
                            tf(f.ids[0], aria[0], '', f) + '<span class="cap-h2t-sep" aria-hidden="true">' + esc(f.sep || '/') + '</span>' + tf(f.ids[1], aria[1], '', f) +
                            (f.unit ? '<span class="cap-h2t-unit" aria-hidden="true">' + esc(f.unit) + '</span>' : '') +
                        '</span>';
                    }
                    return '<span class="cap-h2t-mini"><label for="' + fid(f.id) + '">' + esc(f.label) + '</label>' + tf(f.id, '', '', f) + '</span>';
                }).join('') + '</div>' +
            '</div>';
        }
        function gridHtml(it, ctxLabel) {
            return '<div class="cap-h2t-group" role="group" aria-label="' + esc(ctxLabel + ', ' + it.label) + '">' +
                '<div class="cap-h2t-gridhead">' +
                    '<div class="cap-h2t-lbl cap-h2t-grouplbl" aria-hidden="true">' + esc(it.label) + '</div>' +
                    (it.fill ? '<button type="button" class="cap-btn-sm cap-h2t-gridfill" data-h2t-gridfill="' + esc(it.fields.map(function (f) { return f.id; }).join(' ')) + '"' +
                        ' data-chip-text="' + esc(it.fill) + '">' + esc(it.fill) + ' in all blank ' + esc(it.label.toLowerCase()) + '</button>' : '') +
                '</div>' +
                '<div class="cap-h2t-grid2">' + it.fields.map(function (f) {
                    return '<div class="cap-h2t-cell"><label class="cap-h2t-lbl" for="' + fid(f.id) + '">' + esc(f.label) + '</label>' + tf(f.id) +
                        chipsHtml(f, it.label + ' ' + f.label) + '</div>';
                }).join('') + '</div>' +
            '</div>';
        }
        function itemHtml(it, ctxLabel, sub) {
            if (it.type === 'text') return textHtml(it, sub, ctxLabel);
            if (it.type === 'checks') return checksHtml(it, sub, ctxLabel);
            if (it.type === 'inline') return inlineHtml(it);
            if (it.type === 'grid') return gridHtml(it, ctxLabel);
            if (it.type === 'group') {
                return '<div class="cap-h2t-group">' +
                    '<div class="cap-h2t-lbl cap-h2t-grouplbl">' + esc(it.label) + '</div>' +
                    it.items.map(function (x) { return itemHtml(x, ctxLabel + ', ' + it.label.replace(/:$/, ''), true); }).join('') +
                '</div>';
            }
            if (it.type === 'body') return '<div class="cap-body" id="' + fid('body') + '"></div>';
            return '';
        }
        function legacyHtml(regionId) {
            return (legacyByRegion[regionId] || []).map(function (l) {
                return '<div class="cap-h2t-prev">' +
                    '<label class="cap-h2t-lbl" for="' + fid('prev-' + l.key) + '">Previous notes — ' + esc(l.label) + '</label>' +
                    '<textarea id="' + fid('prev-' + l.key) + '" rows="2" class="cap-tf cap-h2t-tf" data-h2t="' + esc(l.key) + '">' + esc(l.text) + '</textarea>' +
                '</div>';
            }).join('');
        }
        function regionHtml(r) {
            return '<section class="cap-h2t-region" data-h2t-region="' + esc(r.id) + '" aria-labelledby="' + fid('r-' + r.id) + '">' +
                '<h4 id="' + fid('r-' + r.id) + '" tabindex="-1">' + esc(r.title) + '</h4>' +
                r.items.map(function (it) { return itemHtml(it, r.title, false); }).join('') +
                legacyHtml(r.id) +
            '</section>';
        }
        function colHtml(col) {
            return '<div class="cap-h2t-col">' + H2T.REGIONS.filter(function (r) { return r.col === col; }).map(regionHtml).join('') + '</div>';
        }
        // Region links at the top of the panel (screen only): jump within the
        // long form; a dot marks a region that has entries.
        const JUMP_SHORT = { ue: 'Upper ext.', le: 'Lower ext.' };
        const jumpHtml = '<nav class="cap-h2t-jump" aria-label="Jump to a Head-to-Toe region">' +
            H2T.REGIONS.map(function (r) {
                return '<button type="button" class="cap-h2t-jumplink" data-h2t-jump="' + esc(r.id) + '"' +
                    (JUMP_SHORT[r.id] ? ' title="' + esc(r.title) + '"' : '') + '>' +
                    '<span aria-hidden="true">' + esc(JUMP_SHORT[r.id] || r.title) + '</span>' +
                    '<span class="cap-sr">' + esc(r.title) + '</span>' +
                    '<span class="cap-h2t-jumpdot" aria-hidden="true" hidden></span>' +
                    '<span class="cap-sr" data-jump-sr hidden>, has entries</span>' +
                '</button>';
            }).join('') +
        '</nav>';
        const migratedNote = (view.legacy.length && !view.isNew)
            ? '<p class="cap-fineprint cap-ncsbn-migrated">This Head-to-Toe now follows the program\'s form. What you wrote earlier is kept as "Previous notes" in the matching section: ' +
              esc(view.legacy.map(function (l) { return l.label + ' → ' + (regionTitle[l.region] || l.region); }).join(' · ')) + '.</p>'
            : '';

        // Day 2: copy Day 1 into the blank boxes (screen only; shown when
        // Day 1 has something to copy)
        const day1 = ctx.day === 2 ? day1Copyable() : [];
        const copyHtml = day1.length
            ? '<div class="cap-h2t-copy">' +
                  '<button type="button" class="cap-btn-sm" data-h2t-copy="1" aria-describedby="' + fid('copy-help') + '">Copy Day 1 into blank fields</button>' +
                  '<p class="cap-fineprint" id="' + fid('copy-help') + '">Fills only empty boxes and unticked groups. Vitals, Weight, Last BM, LOC, Orientation and Pain are left for today\'s values. Change anything that differs today.</p>' +
              '</div>'
            : '';
        rootEl.innerHTML = panelHint(
            ctx.title || H2T.TITLE || 'Head-to-Toe Assessment',
            (ctx.hint ? esc(ctx.hint) + ' ' : '') + 'Laid out like the program\'s form. Tick what applies and fill in the blanks — anything left empty prints as a blank line for your instructor.',
            copyHtml +
            jumpHtml +
            migratedNote +
            '<div class="cap-h2t-cols">' + colHtml('L') + colHtml('R') + '</div>'
        );

        // ---- quick-fill chips: a blank box gets the word; otherwise it is
        // added after a comma (never twice in a row) ----
        function setText(id, value) {
            const ta = rootEl.querySelector('textarea[data-h2t="' + id + '"]');
            state[id] = value;
            if (ta) { ta.value = value; grow(ta); }
        }
        function chipInsert(id, word) {
            const cur = String(state[id] == null ? '' : state[id]);
            const t = cur.trim();
            if (t === word || new RegExp('(^|,\\s*)' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$').test(t)) return false;
            setText(id, t ? t.replace(/[,;\s]+$/, '') + ', ' + word : word);
            return true;
        }
        rootEl.querySelectorAll('[data-h2t-chip]').forEach(function (b) {
            b.addEventListener('click', function () {
                if (chipInsert(b.getAttribute('data-h2t-chip'), b.getAttribute('data-chip-text'))) changed();
            });
        });
        rootEl.querySelectorAll('[data-h2t-gridfill]').forEach(function (b) {
            b.addEventListener('click', function () {
                const word = b.getAttribute('data-chip-text');
                const ids = b.getAttribute('data-h2t-gridfill').split(' ').filter(function (id) {
                    return !String(state[id] == null ? '' : state[id]).trim();
                });
                if (!ids.length) { toastInfo('Every box here already has text.'); return; }
                const prev = {};
                ids.forEach(function (id) { prev[id] = state[id]; setText(id, word); });
                changed();
                const modId = ctx.moduleId || 'headToToe';
                const seq = rootEl.getAttribute('data-cap-seq');
                toastUndo('Filled ' + ids.length + ' box' + (ids.length === 1 ? '' : 'es') + ' with "' + word + '"', '', function () {
                    // The module was turned off (or reloaded) since
                    if (typeof CTX.getState === 'function' && CTX.getState(modId) !== state) return;
                    ids.forEach(function (id) {
                        if (state[id] !== word) return;
                        if (prev[id] === undefined) delete state[id]; else state[id] = prev[id];
                    });
                    state._schema = 5;
                    if (typeof onChange === 'function') onChange();
                    // Redraw only this module's tab, if it is the one on screen
                    if (rootEl.getAttribute('data-cap-seq') === seq) {
                        ids.forEach(function (id) {
                            const ta = rootEl.querySelector('textarea[data-h2t="' + id + '"]');
                            if (ta) { ta.value = state[id] == null ? '' : state[id]; grow(ta); }
                        });
                        queueJumpDots();
                    } else if (typeof CTX.rerender === 'function') CTX.rerender(modId);
                });
            });
        });

        // ---- Day 2: Copy Day 1 into blank fields ----
        const copyBtn = rootEl.querySelector('[data-h2t-copy]');
        if (copyBtn) copyBtn.addEventListener('click', copyDay1);

        // ---- region links ----
        function regionHasEntries(sec) {
            if (sec.querySelector('.cap-body-mk')) return true;
            if (sec.querySelector('input[type="checkbox"]:checked')) return true;
            return Array.prototype.some.call(sec.querySelectorAll('textarea[data-h2t]'), function (ta) { return !!ta.value.trim(); });
        }
        function refreshJumpDots() {
            rootEl.querySelectorAll('[data-h2t-jump]').forEach(function (b) {
                const sec = rootEl.querySelector('[data-h2t-region="' + b.getAttribute('data-h2t-jump') + '"]');
                const on = !!sec && regionHasEntries(sec);
                b.classList.toggle('has-data', on);
                b.querySelector('.cap-h2t-jumpdot').hidden = !on;
                b.querySelector('[data-jump-sr]').hidden = !on;
            });
        }
        let jumpPending = false;
        function queueJumpDots() {
            if (jumpPending) return;
            jumpPending = true;
            setTimeout(function () { jumpPending = false; if (rootEl.querySelector('.cap-h2t-jump')) refreshJumpDots(); }, 0);
        }
        rootEl.querySelectorAll('[data-h2t-jump]').forEach(function (b) {
            b.addEventListener('click', function () {
                const sec = rootEl.querySelector('[data-h2t-region="' + b.getAttribute('data-h2t-jump') + '"]');
                const h = sec && sec.querySelector('h4');
                if (!h) return;
                // Land under the pinned head (and the pinned link row, when it is)
                const head = document.querySelector('.cap-sticky');
                const bar = rootEl.querySelector('.cap-h2t-jump');
                const barH = bar && window.getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0;
                const y = h.getBoundingClientRect().top + window.pageYOffset - (head ? head.offsetHeight : 0) - barH - 10;
                window.scrollTo(0, Math.max(0, y));
                h.focus({ preventScroll: true });
            });
        });
        refreshJumpDots();
        // --cap-h2t-jump-h: the link row's height. The page adds it to the
        // scroll padding while the row is pinned, so a control that gets
        // keyboard focus is not scrolled in behind it. The row wraps.
        const jumpBar = rootEl.querySelector('.cap-h2t-jump');
        if (jumpBar) {
            const setJumpH = function () {
                if (jumpBar.isConnected) document.documentElement.style.setProperty('--cap-h2t-jump-h', jumpBar.offsetHeight + 'px');
            };
            setJumpH();
            if (h2tJumpObserver) h2tJumpObserver.disconnect();
            h2tJumpObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(setJumpH) : null;
            if (h2tJumpObserver) h2tJumpObserver.observe(jumpBar);
        }

        // ---- text fields (incl. "Previous notes", bound to their old keys) ----
        rootEl.querySelectorAll('textarea[data-h2t]').forEach(function (ta) {
            grow(ta);
            ta.addEventListener('input', function () {
                state[ta.getAttribute('data-h2t')] = ta.value;
                grow(ta);
                changed();
            });
        });
        // ---- checkboxes: single-select groups behave like radios that can be
        // cleared again; multi-select store { option: true } ----
        rootEl.querySelectorAll('input[type="checkbox"][data-h2t-chk]').forEach(function (cb) {
            cb.addEventListener('change', function () {
                const id = cb.getAttribute('data-h2t-chk');
                const opt = cb.getAttribute('data-opt');
                const group = rootEl.querySelectorAll('input[type="checkbox"][data-h2t-chk="' + id + '"]');
                if (cb.hasAttribute('data-single')) {
                    group.forEach(function (o) { if (o !== cb) o.checked = false; });
                    state[id] = cb.checked ? opt : '';
                } else {
                    const cur = (state[id] && typeof state[id] === 'object') ? state[id] : {};
                    const next = {};
                    Object.keys(cur).forEach(function (k) { if (cur[k]) next[k] = true; });
                    if (cb.checked) next[opt] = true; else delete next[opt];
                    if (Object.keys(next).length) state[id] = next; else delete state[id];
                }
                group.forEach(function (o) {
                    const lbl = o.closest('.cap-h2t-chk');
                    if (lbl) lbl.classList.toggle('selected', o.checked);
                });
                changed();
            });
        });

        // Day 1 values that can go into Day 2: every form field except the
        // vitals, weight, last BM, LOC, orientation and the Pain region
        // (today's values), and the body markers.
        // [{ id, kind: 'text' | 'single' | 'multi' | 'body', value }]
        function day1Copyable() {
            const d1state = otherState('headToToe');
            if (!CAP.readHeadToToe || !d1state || !Object.keys(d1state).length) return [];
            const d1 = CAP.readHeadToToe(d1state);
            // Weight and Last BM are dated measurements, LOC and Orientation
            // are re-assessed each day: today's values, like the vitals
            const SKIP = { gen_temp: 1, gen_r: 1, gen_p: 1, gen_sao2: 1, gen_bp_sys: 1, gen_bp_dia: 1,
                gen_weight: 1, gen_lastbm: 1, gen_loc: 1, gen_orient: 1 };
            const out = [];
            function add(id, kind) {
                if (SKIP[id]) return;
                const v = kind === 'body' ? d1.markers : d1.values[id];
                if (kind === 'text' && String(v == null ? '' : v).trim()) out.push({ id: id, kind: kind, value: String(v) });
                else if (kind === 'single' && v) out.push({ id: id, kind: kind, value: v });
                else if (kind === 'multi' && v && typeof v === 'object' && Object.keys(v).some(function (k) { return v[k]; })) {
                    const o = {};
                    Object.keys(v).forEach(function (k) { if (v[k]) o[k] = true; });
                    out.push({ id: id, kind: kind, value: o });
                } else if (kind === 'body' && Array.isArray(v) && v.length) {
                    out.push({ id: id, kind: kind, value: v.map(function (m) { return { view: m.view, x: m.x, y: m.y, note: m.note }; }) });
                }
            }
            function walk(it) {
                if (it.type === 'text') add(it.id, 'text');
                else if (it.type === 'checks') add(it.id, it.single ? 'single' : 'multi');
                else if (it.type === 'inline' || it.type === 'grid') it.fields.forEach(function (f) { (f.ids || [f.id]).forEach(function (id) { add(id, 'text'); }); });
                else if (it.type === 'group') it.items.forEach(walk);
                else if (it.type === 'body') add(it.id, 'body');
            }
            H2T.REGIONS.forEach(function (r) { if (r.id !== 'pain') r.items.forEach(walk); });
            return out;
        }
        function isBlankH2t(v, kind) {
            if (kind === 'text') return !String(v == null ? '' : v).trim();
            if (kind === 'single') return !v;
            if (kind === 'multi') return !(v && typeof v === 'object' && Object.keys(v).some(function (k) { return v[k]; }));
            return !(Array.isArray(v) && v.length);
        }
        function copyDay1() {
            const list = day1Copyable();
            const cur = CAP.readHeadToToe(state);
            const done = [];   // { id, had, prev, value }
            list.forEach(function (c) {
                const now = c.kind === 'body' ? cur.markers : cur.values[c.id];
                if (!isBlankH2t(now, c.kind)) return;
                done.push({ id: c.id, had: Object.prototype.hasOwnProperty.call(state, c.id), prev: state[c.id], value: c.value });
                state[c.id] = JSON.parse(JSON.stringify(c.value));
            });
            if (!done.length) { toastInfo('Nothing to copy: every box Day 1 filled already has an entry today.'); return; }
            const modId = ctx.moduleId || 'headToToe';
            changed();
            if (typeof CTX.rerender === 'function') CTX.rerender(modId);
            refocus(rootEl, '[data-h2t-copy]', {});
            const n = done.length;
            toastUndo('Copied ' + n + ' Day 1 entr' + (n === 1 ? 'y' : 'ies') + ' into blank fields', 'Check each against today\'s assessment.', function () {
                if (typeof CTX.getState === 'function' && CTX.getState(modId) !== state) return;
                done.forEach(function (d) {
                    if (JSON.stringify(state[d.id]) !== JSON.stringify(d.value)) return;
                    if (d.had) state[d.id] = d.prev; else delete state[d.id];
                });
                state._schema = 5;
                if (typeof onChange === 'function') onChange();
                if (typeof CTX.rerender === 'function') CTX.rerender(modId);
            });
        }

        // ---- body diagram (Skin) ----
        const bodyItem = (function () {
            let found = null;
            H2T.REGIONS.forEach(function (r) { r.items.forEach(function (it) { if (it.type === 'body') found = it; }); });
            return found;
        })();
        const bodyEl = document.getElementById(fid('body'));
        if (!bodyItem || !bodyEl) return;

        function commitMarkers() {
            state[bodyItem.id] = markers.map(function (m) { return { view: m.view, x: m.x, y: m.y, note: m.note }; });
            changed();
        }
        function round4(n) { return Math.round(Math.max(0, Math.min(1, n)) * 10000) / 10000; }
        function viewLabel(key) { const v = H2T.BODY.VIEW_BY_KEY[key]; return v ? v.label : key; }
        function svgHtml() {
            let s = '<svg class="cap-body-svg" viewBox="0 0 230 352" xmlns="http://www.w3.org/2000/svg" role="img" aria-describedby="' + fid('body-help') + '"' +
                ' aria-label="Body diagram: front, back, top of head and soles of feet, with ' + markers.length + ' marker' + (markers.length === 1 ? '' : 's') + '">';
            VIEWS.forEach(function (v) {
                const o = BODY_POS[v.key] || { x: 0, y: 0 };
                s += '<g transform="translate(' + o.x + ' ' + o.y + ')">' +
                    '<rect class="cap-body-hit" x="0" y="0" width="' + v.w + '" height="' + v.h + '"/>' +
                    v.shapes.map(bodyShapeSvg).join('') +
                    (v.sides ? '<text class="cap-body-side" x="3" y="60">' + esc(v.sides[0]) + '</text>' +
                               '<text class="cap-body-side" x="' + (v.w - 3) + '" y="60" text-anchor="end">' + esc(v.sides[1]) + '</text>' : '') +
                    '<text class="cap-body-lbl" x="' + (v.w / 2) + '" y="' + (v.h + 8) + '" text-anchor="middle">' + esc(v.label) + '</text>' +
                '</g>';
            });
            markers.forEach(function (m, i) {
                const v = H2T.BODY.VIEW_BY_KEY[m.view];
                const o = BODY_POS[m.view];
                if (!v || !o || m.x == null || m.y == null) return; // list-only marker
                const cx = svgNum(o.x + m.x * v.w), cy = svgNum(o.y + m.y * v.h);
                s += '<g class="cap-body-marker" data-mk="' + i + '">' +
                    '<circle cx="' + cx + '" cy="' + cy + '" r="5.5"/>' +
                    '<text x="' + cx + '" y="' + cy + '" dy="2.1" text-anchor="middle">' + (i + 1) + '</text>' +
                '</g>';
            });
            return s + '</svg>';
        }
        function listHtml() {
            const opts = function (sel) {
                return VIEWS.map(function (v) {
                    return '<option value="' + esc(v.key) + '"' + (v.key === sel ? ' selected' : '') + '>' + esc(v.label) + '</option>';
                }).join('');
            };
            return (markers.length
                ? '<ol class="cap-body-list">' + markers.map(function (m, i) {
                    const n = i + 1;
                    const off = m.x == null || m.y == null;
                    return '<li class="cap-body-mk' + (off ? ' unplaced' : '') + '" data-mk-row="' + i + '">' +
                        '<span class="cap-body-num" aria-hidden="true"' + (off ? ' title="Not on the diagram — listed only"' : '') + '>' + n + '</span>' +
                        '<select class="cap-tf" data-mk-view="' + i + '" aria-label="Marker ' + n + ' — view' + (off ? ' (not on the diagram)' : '') + '">' + opts(m.view) + '</select>' +
                        '<textarea class="cap-tf cap-h2t-tf" rows="1" data-mk-note="' + i + '" aria-label="Marker ' + n + ' — finding"' +
                            ' placeholder="Finding, e.g. stage 2 pressure injury 2 × 3 cm">' + esc(m.note) + '</textarea>' +
                        '<button type="button" class="cap-row-del" data-mk-del="' + i + '" title="Remove marker ' + n + '" aria-label="Remove marker ' + n + '">&times;</button>' +
                    '</li>';
                }).join('') + '</ol>'
                : '<p class="cap-fineprint">No markers yet.</p>') +
                '<button type="button" class="cap-add-row" data-mk-add>+ Add a marker without the diagram</button>';
        }
        function setActive(i) {
            bodyEl.querySelectorAll('.cap-body-marker').forEach(function (g) {
                g.classList.toggle('active', g.getAttribute('data-mk') === String(i));
            });
        }
        function focusNote(i) {
            const ta = bodyEl.querySelector('textarea[data-mk-note="' + i + '"]');
            if (ta) { ta.focus(); setActive(i); }
        }
        function renderBody() {
            bodyEl.innerHTML =
                '<div class="cap-h2t-lbl cap-h2t-grouplbl">' + esc(bodyItem.label) + '</div>' +
                '<p class="cap-fineprint" id="' + fid('body-help') + '">Tap the diagram where a finding is to place a numbered marker, then describe it below. ' +
                    'Without the diagram: add a marker, pick its view and describe where it is — it is listed (dashed number) but not drawn on the figure.</p>' +
                svgHtml() +
                listHtml();
            const svg = bodyEl.querySelector('svg');
            svg.addEventListener('click', function (ev) {
                const hit = ev.target && ev.target.closest ? ev.target.closest('[data-mk]') : null;
                if (hit) { focusNote(parseInt(hit.getAttribute('data-mk'), 10)); return; }
                const rect = svg.getBoundingClientRect();
                if (!rect.width || !rect.height) return;
                const px = (ev.clientX - rect.left) * 230 / rect.width;
                const py = (ev.clientY - rect.top) * 352 / rect.height;
                let placed = null;
                VIEWS.forEach(function (v) {
                    const o = BODY_POS[v.key];
                    if (!o || placed) return;
                    if (px >= o.x && px <= o.x + v.w && py >= o.y && py <= o.y + v.h) {
                        placed = { view: v.key, x: round4((px - o.x) / v.w), y: round4((py - o.y) / v.h), note: '' };
                    }
                });
                if (!placed) return;
                markers.push(placed);
                commitMarkers();
                renderBody();
                focusNote(markers.length - 1);
            });
            bodyEl.querySelectorAll('textarea[data-mk-note]').forEach(function (ta) {
                grow(ta);
                const i = parseInt(ta.getAttribute('data-mk-note'), 10);
                ta.addEventListener('focus', function () { setActive(i); });
                ta.addEventListener('input', function () {
                    if (!markers[i]) return;
                    markers[i].note = ta.value;
                    grow(ta);
                    commitMarkers();
                });
            });
            bodyEl.querySelectorAll('select[data-mk-view]').forEach(function (sel) {
                const i = parseInt(sel.getAttribute('data-mk-view'), 10);
                sel.addEventListener('focus', function () { setActive(i); });
                sel.addEventListener('change', function () {
                    if (!markers[i] || !H2T.BODY.VIEW_BY_KEY[sel.value]) return;
                    markers[i].view = sel.value;
                    commitMarkers();
                    renderBody();
                    const again = bodyEl.querySelector('select[data-mk-view="' + i + '"]');
                    if (again) { again.focus(); setActive(i); }
                });
            });
            bodyEl.querySelectorAll('[data-mk-del]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    const i = parseInt(btn.getAttribute('data-mk-del'), 10);
                    if (!markers[i]) return;
                    function remove() {
                        markers.splice(i, 1);
                        commitMarkers();
                        renderBody();
                        const next = bodyEl.querySelector('[data-mk-del="' + Math.min(i, markers.length - 1) + '"]') || bodyEl.querySelector('[data-mk-add]');
                        if (next) next.focus();
                    }
                    if (String(markers[i].note || '').trim() && typeof window.showConfirmModal === 'function') {
                        window.showConfirmModal('Remove marker ' + (i + 1) + '?', 'Its note (' + viewLabel(markers[i].view) + ') will be deleted and the markers after it renumbered.', remove, { confirmText: 'Remove', danger: true });
                    } else {
                        remove();
                    }
                });
            });
            const add = bodyEl.querySelector('[data-mk-add]');
            if (add) add.addEventListener('click', function () {
                // No position: a list-only marker is never drawn on the figure,
                // so it can't point the instructor at the wrong spot.
                markers.push({ view: 'front', x: null, y: null, note: '' });
                commitMarkers();
                renderBody();
                focusNote(markers.length - 1);
            });
        }
        renderBody();
    };

    // ---------- HENDRICH II FALL MODEL ----------
    // Factor checkboxes with a findings column beside each (state.notes[id],
    // additive — older packets simply have none), then the Get Up & Go Test.
    R.hendrich = function (rootEl, state, onChange) {
        if (!state.factors) state.factors = {};
        if (state.getUpGo == null) state.getUpGo = '';
        function render() {
            const notes = (state.notes && typeof state.notes === 'object') ? state.notes : {};
            const factorsHtml = HENDRICH.FACTORS.map(function (f) {
                const isOn = !!state.factors[f.id];
                // Findings box once the factor is ticked (or already has text)
                const showNote = isOn || String(notes[f.id] == null ? '' : notes[f.id]).trim() !== '';
                return '<div class="cap-hendrich-item' + (showNote ? '' : ' no-note') + '">' +
                    '<label class="cap-hendrich-row' + (isOn ? ' selected' : '') + '">' +
                        '<input type="checkbox" data-hendrich="' + f.id + '"' + (isOn ? ' checked' : '') + '>' +
                        '<span class="cap-hendrich-label">' + esc(f.label) + '</span>' +
                        '<span class="cap-hendrich-pts">' + f.pts + '</span>' +
                    '</label>' +
                    (showNote
                        ? '<textarea class="cap-tf cap-hendrich-note" rows="1" data-hnote="' + f.id + '" placeholder="Findings" aria-label="' + esc('Findings — ' + f.label) + '">' + esc(notes[f.id]) + '</textarea>'
                        : '') +
                '</div>';
            }).join('');
            const ugHtml = HENDRICH.GUG.map(function (o) {
                const isOn = state.getUpGo !== '' && state.getUpGo != null && String(state.getUpGo) === String(o.val);
                return '<label class="cap-morse-opt' + (isOn ? ' selected' : '') + '">' +
                    '<input type="radio" name="cap-hendrich-ug" value="' + o.val + '" data-ug' + (isOn ? ' checked' : '') + '>' +
                    '<span>' + esc(o.label) +
                        (o.qualifier ? '<small class="cap-ug-qual">' + esc(o.qualifier) + '</small>' : '') +
                        (o.note ? '<small class="cap-ug-qual">' + esc(o.note) + '</small>' : '') +
                    '</span>' +
                    '<span class="cap-morse-pts">' + o.val + '</span>' +
                '</label>';
            }).join('');
            const sc = CAP.scoreHendrich(state);
            // Patient Info cross-checks: explicit buttons only, nothing is
            // ticked for the student.
            const info = otherState('info');
            const sex = infoSex();
            const maleOn = !!state.factors.male;
            const ageTxt = String(info.res_age == null ? '' : info.res_age).trim();
            const age = /^\d+(?:\.\d+)?$/.test(ageTxt) ? parseFloat(ageTxt) : NaN;
            let checks = '';
            if (sex === 'male' && !maleOn) {
                checks += '<div class="cap-notice">' +
                    '<span class="cap-notice-text">Male Gender scores 1 point and isn\'t ticked.</span>' +
                    '<button type="button" class="cap-btn-sm" data-hendrich-male="1">Patient Info says male — tick Male Gender (+1)</button>' +
                '</div>';
            } else if (sex === 'female' && maleOn) {
                checks += '<div class="cap-notice warn">' +
                    '<span class="cap-notice-text">Patient Info says female, but Male Gender is ticked.</span>' +
                    '<button type="button" class="cap-btn-sm" data-hendrich-male="0">Untick Male Gender (−1)</button>' +
                '</div>';
            }
            if (!sex) {
                checks += '<p class="cap-fineprint cap-hendrich-check">Set Sex in ' +
                    '<button type="button" class="cap-link-btn" data-goto-tab="info">Patient Info</button>' +
                    ' so Male Gender is scored correctly.</p>';
            }
            if (age >= 65) {
                checks += '<p class="cap-fineprint cap-hendrich-check">This ' + who() + ' is 65 or older. The packet uses Hendrich II for older adults and Morse for the general population.</p>';
            }
            rootEl.innerHTML = panelHint(
                HENDRICH.TITLE,
                'Check each risk factor present and note the findings beside it, then score the Get Up &amp; Go Test.',
                (checks ? '<div class="cap-hendrich-checks">' + checks + '</div>' : '') +
                '<div class="cap-hendrich-head" aria-hidden="true"><span>Risk factor · points</span><span>Findings</span></div>' +
                '<div class="cap-hendrich-list">' + factorsHtml + '</div>' +
                '<h4 style="margin:14px 0 6px;font-size:13px;color:var(--clx-text-primary);">' + esc(HENDRICH.GUG_TITLE) + '</h4>' +
                '<div class="cap-morse-opts" role="radiogroup" aria-label="' + esc(HENDRICH.GUG_TITLE) + '">' + ugHtml + '</div>' +
                scoreBlock(sc.scored ? sc.total : '—', 'Total Score', sc.label, sc.cls) +
                '<p class="cap-fineprint cap-scale-legend">' + esc(HENDRICH.HIGH) + '</p>' + '<p class="cap-fineprint" style="font-style:italic;">Hendrich II Fall Risk Model™ © AHI of Indiana, Inc. All rights reserved. (Hendrich, Bender and Nyhuis, 2003)</p>'
            );
            rootEl.querySelectorAll('input[type="checkbox"][data-hendrich]').forEach(function (cb) {
                cb.addEventListener('change', function () {
                    const id = cb.dataset.hendrich;
                    state.factors[id] = cb.checked;
                    if (typeof onChange === 'function') onChange();
                    render();
                    refocus(rootEl, 'input[type="checkbox"][data-hendrich]', { 'data-hendrich': id });
                });
            });
            rootEl.querySelectorAll('input[type="radio"][data-ug]').forEach(function (r) {
                r.addEventListener('change', function () {
                    const val = r.value;
                    state.getUpGo = val;
                    if (typeof onChange === 'function') onChange();
                    render();
                    refocus(rootEl, 'input[type="radio"][data-ug]', { value: val });
                });
            });
            rootEl.querySelectorAll('textarea[data-hnote]').forEach(function (ta) {
                autoGrow(ta);
                ta.addEventListener('input', function () {
                    if (!state.notes || typeof state.notes !== 'object') state.notes = {};
                    state.notes[ta.getAttribute('data-hnote')] = ta.value;
                    autoGrow(ta);
                    if (typeof onChange === 'function') onChange();
                });
            });
            const maleBtn = rootEl.querySelector('[data-hendrich-male]');
            if (maleBtn) maleBtn.addEventListener('click', function () {
                state.factors.male = maleBtn.getAttribute('data-hendrich-male') === '1';
                if (typeof onChange === 'function') onChange();
                render();
                // The button is gone; land on the box it changed
                refocus(rootEl, 'input[type="checkbox"][data-hendrich]', { 'data-hendrich': 'male' });
            });
            wireTabLinks(rootEl);
        }
        render();
    };

    // ---------- APA REFERENCES ----------
    R.references = function (rootEl, state, onChange) {
        if (!Array.isArray(state.refs)) state.refs = [''];
        function render() {
            const rowsHtml = state.refs.map(function (r, i) {
                return '<div class="cap-ref-row">' +
                    '<span class="cap-ref-num">' + (i + 1) + '.</span>' +
                    '<textarea data-ref="' + i + '" rows="3" class="cap-tf" placeholder="Author, A. A. (Year). Title of work. Journal Name, Volume(Issue), pages. https://doi.org/...">' + esc(r) + '</textarea>' +
                    '<button type="button" class="cap-row-del" data-del="' + i + '" title="Delete reference" aria-label="Delete reference ' + (i + 1) + '">&times;</button>' +
                '</div>';
            }).join('');
            rootEl.innerHTML = panelHint(
                'APA References',
                'Hanging-indent format. Minimum 2 references published within the last 5 years (typical NUR requirement). For URL-based citations, use the <a href="/apa/" target="_blank" style="color:var(--clx-accent);">APA Generator</a> tool to autobuild and paste here.',
                rowsHtml +
                '<button class="cap-add-row" id="cap-ref-add">+ Add reference</button>'
            );
            rootEl.querySelectorAll('textarea[data-ref]').forEach(function (ta) {
                ta.addEventListener('input', function () {
                    const i = parseInt(ta.dataset.ref, 10);
                    state.refs[i] = ta.value;
                    if (typeof onChange === 'function') onChange();
                });
            });
            rootEl.querySelectorAll('[data-del]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    deleteRow(rootEl, state, function () { return state.refs; }, parseInt(btn.dataset.del, 10), {
                        what: 'Reference', render: render, onChange: onChange,
                        reseed: function (list) { list.push(''); },
                        delAttr: 'data-del', addSel: '#cap-ref-add'
                    });
                });
            });
            const addBtn = rootEl.querySelector('#cap-ref-add');
            if (addBtn) addBtn.addEventListener('click', function () {
                state.refs.push('');
                if (typeof onChange === 'function') onChange();
                render();
            });
        }
        render();
    };

    // ---------- NURSING CONCEPT MAP (Word form, page 1) ----------
    // The form's boxes (FORM.CONCEPT_MAP) laid out as the map on wide screens
    // (each box placed on a 3 x 3 grid, Diagnosis / PMH / HPI in the centre,
    // connectors drawn in an SVG overlay), stacked row by row on phones.
    // Below it, the optional "Care plan detail" block: the pre-6/24 problem
    // list (state.problems), unchanged.
    // Old packets are read through CAP.readConceptMap(): nothing is written
    // until the student edits; the first edit adopts the migrated values in
    // the new shape (state._schema = 6). state.problems / state.center are
    // never deleted — center shows as "Previous notes" in the Diagnosis box.
    const CONCEPT_MAP = FORM.CONCEPT_MAP || { BOXES: [], CONNECT: [], TEXT_KEYS: [], PROBLEM_FIELDS: [] };
    R.conceptMap = function (rootEl, state, onChange) {
        const CM = CONCEPT_MAP;
        let view = null;
        let m = null;            // { dx: [], problems: [] } — the lists the inputs edit
        let detailOpen = null;   // remembered across re-renders once toggled
        let ro = null;
        let mapEl = null;
        function changed() { if (typeof onChange === 'function') onChange(); }
        function emptyProblem() {
            return { name:'', data:'', dx:'', goals:'', interventions:'', evaluation:'' };
        }
        function strv(v) { return v == null ? '' : String(v); }
        // Another module's state slice (Patient Info, Medications), when the
        // editor provides it
        function other(id) {
            const s = typeof CTX.getState === 'function' ? CTX.getState(id) : null;
            return s && typeof s === 'object' ? s : {};
        }
        // First edit of an old-shape slice: write the migrated view in the
        // new shape. Old keys are left as they are.
        function adopt() {
            if (state._schema >= 6) return;
            CM.TEXT_KEYS.forEach(function (k) {
                if (state[k] == null) state[k] = view.fields[k];
            });
            state.nursingDx = m.dx;
            state.problems = m.problems;
            state._schema = 6;
        }
        function problemHasData(p) {
            return ['name'].concat(CM.PROBLEM_FIELDS.map(function (f) { return f.key; }))
                .some(function (k) { return strv(p[k]).trim() !== ''; });
        }
        function medNames() {
            const rows = other('meds').rows;
            const list = Array.isArray(rows) ? rows : (rows && typeof rows === 'object'
                ? Object.keys(rows).sort(function (a, b) { return Number(a) - Number(b); }).map(function (k) { return rows[k]; }) : []);
            return list.map(function (r) {
                return r && typeof r === 'object' ? strv(r.order).split('\n')[0].trim() : '';
            }).filter(function (t) { return t !== ''; });
        }

        function fieldHtml(f) {
            const id = 'capCm-' + f.key;
            if (f.multi) {
                return '<div class="cap-cm-lbl" id="' + id + '-lbl">' + esc(f.label) + '</div>' +
                    '<ol class="cap-cm-list" aria-labelledby="' + id + '-lbl">' +
                    m.dx.map(function (t, i) {
                        // The example shows in the first entry only
                        const ph = i === 0 && f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : '';
                        return '<li class="cap-cm-item">' +
                            '<span class="cap-cm-num" aria-hidden="true">' + (i + 1) + '.</span>' +
                            '<textarea data-cmdx="' + i + '" rows="2" class="cap-tf cap-cm-tf" aria-label="Nursing diagnosis ' + (i + 1) + '"' + ph + '>' + esc(t) + '</textarea>' +
                            '<button type="button" class="cap-row-del" data-cmdx-del="' + i + '" title="Remove nursing diagnosis" aria-label="Remove nursing diagnosis ' + (i + 1) + '">&times;</button>' +
                        '</li>';
                    }).join('') +
                    '</ol>' +
                    '<button type="button" class="cap-add-row cap-cm-add" data-cmdx-add="1">+ Add nursing diagnosis</button>';
            }
            let extra = '';
            const cur = view.fields[f.key] || '';
            if (f.key === 'diagnosis' && !cur.trim()) {
                const dx = strv(other('info').res_dx).trim();
                if (dx) {
                    extra = '<button type="button" class="cap-btn-sm cap-cm-copy" data-cm-copy="diagnosis">' +
                        '<span>Use Primary Diagnosis from Patient Info: <strong>' + esc(dx.length > 60 ? dx.slice(0, 57) + '…' : dx) + '</strong></span></button>';
                }
            }
            if (f.key === 'medications' && !cur.trim()) {
                const n = medNames().length;
                if (n) {
                    extra = '<button type="button" class="cap-btn-sm cap-cm-copy" data-cm-copy="medications">' +
                        'Copy names from Medications (' + n + ')</button>';
                }
            }
            return '<label class="cap-cm-lbl" for="' + id + '">' + esc(f.label) + '</label>' +
                '<textarea id="' + id + '" data-cmf="' + esc(f.key) + '" rows="3" class="cap-tf cap-cm-tf"' +
                    (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : '') + '>' + esc(cur) + '</textarea>' +
                extra;
        }

        function boxHtml(b) {
            let inner = b.fields.map(fieldHtml).join('');
            if (b.center && view.center.trim()) {
                inner += '<div class="cap-cm-prev">' +
                    '<label class="cap-cm-lbl" for="capCm-center">' + esc(CM.PREVIOUS_CENTER) + '</label>' +
                    '<textarea id="capCm-center" data-cmc="1" rows="2" class="cap-tf cap-cm-tf">' + esc(view.center) + '</textarea>' +
                '</div>';
            }
            return '<div class="cap-cm-box' + (b.center ? ' center' : '') + '" data-box="' + esc(b.id) + '"' +
                ' style="--cm-row:' + (b.row | 0) + ';--cm-col:' + (b.col | 0) + ';">' + inner + '</div>';
        }

        function problemHtml(p, i) {
            return '<div class="cap-cm-problem">' +
                '<div class="cap-cm-head">' +
                    '<input type="text" data-cm="' + i + '" data-col="name" value="' + esc(p.name) + '" placeholder="Problem name (e.g., Impaired Skin Integrity)" class="cap-tf cap-cm-name" aria-label="Problem ' + (i + 1) + ' name">' +
                    '<button type="button" class="cap-row-del" data-cm-del="' + i + '" title="Remove problem" aria-label="Remove problem ' + (i + 1) + '">&times;</button>' +
                '</div>' +
                '<div class="cap-cm-grid">' +
                    CM.PROBLEM_FIELDS.map(function (f) {
                        const id = 'capCmP' + i + '-' + f.key;
                        return '<div class="cap-field"><label class="cap-label" for="' + id + '">' + esc(f.label) + '</label>' +
                            '<textarea id="' + id + '" data-cm="' + i + '" data-col="' + esc(f.key) + '" rows="2" class="cap-tf">' + esc(p[f.key]) + '</textarea></div>';
                    }).join('') +
                '</div>' +
            '</div>';
        }

        // Connectors between the boxes (wide layout only). Each line runs
        // centre to centre, clipped at both boxes' borders.
        function drawLinks() {
            const map = mapEl;
            const svg = map && map.querySelector('.cap-cm-links');
            if (!map || !svg || !map.isConnected) { if (ro) ro.disconnect(); return; }
            if (window.getComputedStyle(svg).display === 'none') return;
            const mr = map.getBoundingClientRect();
            const boxes = {};
            map.querySelectorAll('.cap-cm-box[data-box]').forEach(function (el) {
                const r = el.getBoundingClientRect();
                boxes[el.getAttribute('data-box')] = { cx: r.left - mr.left + r.width / 2, cy: r.top - mr.top + r.height / 2, hw: r.width / 2, hh: r.height / 2 };
            });
            function edge(b, dx, dy) {
                const t = Math.min(dx ? b.hw / Math.abs(dx) : Infinity, dy ? b.hh / Math.abs(dy) : Infinity);
                return [b.cx + dx * t, b.cy + dy * t];
            }
            let lines = '';
            (CM.CONNECT || []).forEach(function (c) {
                const a = boxes[c[0]], b = boxes[c[1]];
                if (!a || !b) return;
                const dx = b.cx - a.cx, dy = b.cy - a.cy;
                if (!dx && !dy) return;
                const p = edge(a, dx, dy), q = edge(b, -dx, -dy);
                lines += '<line x1="' + p[0].toFixed(1) + '" y1="' + p[1].toFixed(1) + '" x2="' + q[0].toFixed(1) + '" y2="' + q[1].toFixed(1) + '"' +
                    (c[2] ? ' marker-end="url(#capCmArrow)"' : '') + '></line>';
            });
            svg.setAttribute('viewBox', '0 0 ' + Math.max(1, mr.width).toFixed(0) + ' ' + Math.max(1, mr.height).toFixed(0));
            svg.innerHTML = '<defs><marker id="capCmArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">' +
                '<path d="M0,0 L10,5 L0,10 z" class="cap-cm-arrowhead"></path></marker></defs>' + lines;
        }

        function render() {
            if (ro) { ro.disconnect(); ro = null; }
            view = CAP.readConceptMap ? CAP.readConceptMap(state)
                : { fields: {}, nursingDx: [], problems: [], center: '', isNew: true, migrated: false };
            if (view.isNew) {
                // Normalised in memory (RTDB may hand lists back as objects)
                state.nursingDx = view.nursingDx.slice();
                state.problems = view.problems;
                m = { dx: state.nursingDx, problems: state.problems };
            } else {
                m = { dx: view.nursingDx.slice(), problems: view.problems };
            }
            if (!m.dx.length) m.dx.push('');
            const anyDetail = m.problems.some(problemHasData);
            const open = detailOpen != null ? detailOpen : anyDetail;
            // The pre-6/24 "Care plan detail" isn't on the program form: a
            // program-cap packet shows it only when it already has entries
            // (an empty one doesn't print either). Nothing is deleted.
            const showDetail = CTX.preset !== 'program-cap' || anyDetail;

            rootEl.innerHTML = panelHint(
                CM.TITLE || 'Nursing Concept Map',
                'Put the ' + who() + '\'s primary diagnosis at the center and fill in each box of the program form. ' +
                'The map prints on its own landscape page; anything too long for a box continues on the next page.',
                (view.migrated
                    ? '<p class="cap-fineprint cap-ncsbn-migrated">This concept map now follows the program\'s form. ' +
                      'Your earlier nursing diagnoses and interventions were copied into <strong>Nursing Diagnoses</strong> and <strong>Nursing Interventions</strong>; ' +
                      'every problem you wrote is still below under <strong>Care plan detail</strong>.</p>'
                    : '') +
                '<div class="cap-cm-map">' +
                    '<svg class="cap-cm-links" aria-hidden="true" focusable="false"></svg>' +
                    // Row by row, as the wide map (and the printed form)
                    // reads, so Tab / screen-reader order follows the layout
                    CM.BOXES.slice().sort(function (a, b) { return (a.row - b.row) || (a.col - b.col); }).map(boxHtml).join('') +
                '</div>' +
                (showDetail
                    ? '<details class="cap-cm-detail"' + (open ? ' open' : '') + '>' +
                          '<summary>' + esc(CM.DETAIL_TITLE || 'Care plan detail') + ' <span class="cap-cm-opt">(optional)</span></summary>' +
                          '<div class="cap-cm-detail-body">' +
                              '<p class="cap-hint">For each problem: supporting data → NANDA diagnosis → goals → interventions and rationales → evaluation criteria. Prints after the map.</p>' +
                              m.problems.map(problemHtml).join('') +
                              '<button type="button" class="cap-add-row" data-cm-add="1">+ Add problem</button>' +
                          '</div>' +
                      '</details>'
                    : '')
            );

            // Map text boxes
            rootEl.querySelectorAll('textarea[data-cmf]').forEach(function (ta) {
                const key = ta.getAttribute('data-cmf');
                // "Use Primary Diagnosis…" / "Copy names…" go once the box has text
                const copyBtn = ta.parentNode ? ta.parentNode.querySelector('[data-cm-copy="' + key + '"]') : null;
                autoGrow(ta);
                ta.addEventListener('input', function () {
                    adopt();
                    state[key] = ta.value;
                    autoGrow(ta);
                    if (copyBtn) copyBtn.hidden = ta.value.trim() !== '';
                    changed();
                });
            });
            // Nursing Diagnoses entries
            rootEl.querySelectorAll('textarea[data-cmdx]').forEach(function (ta) {
                const i = parseInt(ta.getAttribute('data-cmdx'), 10);
                autoGrow(ta);
                ta.addEventListener('input', function () {
                    adopt();
                    m.dx[i] = ta.value;
                    autoGrow(ta);
                    changed();
                });
            });
            rootEl.querySelectorAll('[data-cmdx-del]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    deleteRow(rootEl, state, function () { return state.nursingDx; }, parseInt(btn.getAttribute('data-cmdx-del'), 10), {
                        what: 'Nursing diagnosis', render: render, onChange: onChange, before: adopt,
                        delAttr: 'data-cmdx-del', addSel: '[data-cmdx-add]'
                    });
                });
            });
            const dxAdd = rootEl.querySelector('[data-cmdx-add]');
            if (dxAdd) dxAdd.addEventListener('click', function () {
                adopt();
                m.dx.push('');
                changed();
                render();
                const last = rootEl.querySelector('textarea[data-cmdx="' + (m.dx.length - 1) + '"]');
                if (last) last.focus();
            });
            // Previous notes (old center summary), bound to its old key
            const prev = rootEl.querySelector('textarea[data-cmc]');
            if (prev) {
                autoGrow(prev);
                prev.addEventListener('input', function () {
                    adopt();
                    state.center = prev.value;
                    autoGrow(prev);
                    changed();
                });
            }
            // Copy from Patient Info / Medications
            rootEl.querySelectorAll('[data-cm-copy]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    const key = btn.getAttribute('data-cm-copy');
                    const text = key === 'diagnosis' ? strv(other('info').res_dx).trim() : medNames().join('\n');
                    if (!text) return;
                    adopt();
                    state[key] = text;
                    changed();
                    render();
                });
            });
            // Care plan detail
            const det = rootEl.querySelector('.cap-cm-detail');
            if (det) det.addEventListener('toggle', function () { detailOpen = det.open; });
            rootEl.querySelectorAll('[data-cm][data-col]').forEach(function (el) {
                const i = parseInt(el.getAttribute('data-cm'), 10);
                const col = el.getAttribute('data-col');
                el.addEventListener('input', function () {
                    if (!m.problems[i]) return;
                    adopt();
                    m.problems[i][col] = el.value;
                    changed();
                });
            });
            rootEl.querySelectorAll('[data-cm-del]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    deleteRow(rootEl, state, function () { return state.problems; }, parseInt(btn.getAttribute('data-cm-del'), 10), {
                        what: 'Problem', render: render, onChange: onChange, before: adopt,
                        delAttr: 'data-cm-del', addSel: '[data-cm-add]'
                    });
                });
            });
            const addBtn = rootEl.querySelector('[data-cm-add]');
            if (addBtn) addBtn.addEventListener('click', function () {
                adopt();
                m.problems.push(emptyProblem());
                detailOpen = true;
                changed();
                render();
            });

            // Connectors: redraw whenever a box changes size
            mapEl = rootEl.querySelector('.cap-cm-map');
            drawLinks();
            if (typeof window.ResizeObserver === 'function') {
                ro = new window.ResizeObserver(function (entries) {
                    // A box that changed width (breakpoint, rotation, sidebar)
                    // re-wraps its text: size its text boxes again, next frame
                    // so the observer can't loop.
                    let rewrap = false;
                    entries.forEach(function (en) {
                        const t = en.target;
                        if (!t.classList || !t.classList.contains('cap-cm-box')) return;
                        const w = String(Math.round(en.contentRect.width));
                        const was = t.getAttribute('data-cm-w');
                        if (was != null && was !== w) rewrap = true;
                        t.setAttribute('data-cm-w', w);
                    });
                    drawLinks();
                    if (rewrap && typeof window.requestAnimationFrame === 'function') {
                        window.requestAnimationFrame(function () {
                            if (!mapEl || !mapEl.isConnected) return;
                            mapEl.querySelectorAll('textarea.cap-cm-tf').forEach(autoGrow);
                            drawLinks();
                        });
                    }
                });
                if (mapEl) {
                    ro.observe(mapEl);
                    mapEl.querySelectorAll('.cap-cm-box').forEach(function (el) { ro.observe(el); });
                }
            }
        }
        render();
    };

    // ---------- CONCEPT MAP ESSAY (instructor's essay template) ----------
    // One panel per template section (FORM.ESSAY.SECTIONS) with its rubric
    // points; each part shows the template's prompt as its hint and a live
    // word count (updated in place, so typing never re-renders). Stored flat
    // in the module's slice under FORM.ESSAY.KEYS.
    // "Start from my concept map" copies the box map's text (read through
    // CAP.readConceptMap) into EMPTY parts only (FORM.ESSAY.FROM_MAP), with
    // Undo. Nothing the student typed is ever replaced, and nothing is
    // written for them.
    const ESSAY = FORM.ESSAY || { SECTIONS: [], FROM_MAP: [], KEYS: [] };
    R.essay = function (rootEl, state, onChange) {
        let essayEl = null;
        function changed() { if (typeof onChange === 'function') onChange(); }
        function strv(v) { return v == null ? '' : String(v); }
        function other(id) {
            const s = typeof CTX.getState === 'function' ? CTX.getState(id) : null;
            return s && typeof s === 'object' ? s : {};
        }
        const countWords = CAP.countWords || function (s) {
            return strv(s).split(/\s+/).filter(function (t) { return /[A-Za-z0-9]/.test(t); }).length;
        };
        function wordsLabel(n) { return n + (n === 1 ? ' word' : ' words'); }
        const nameKeys = ESSAY.SECTIONS.map(function (sec) { return sec.nameKey; }).filter(Boolean);
        // The essay body (the parts, not the diagnosis names)
        function totalWords() {
            let n = 0;
            ESSAY.SECTIONS.forEach(function (sec) {
                sec.fields.forEach(function (f) { n += countWords(state[f.key]); });
            });
            return n;
        }
        // Concept-map text per essay key, in FROM_MAP order: { order[], by{key: [text]} }
        function mapSources() {
            const cm = CAP.readConceptMap ? CAP.readConceptMap(other('conceptMap')).fields : {};
            const out = { order: [], by: {} };
            (ESSAY.FROM_MAP || []).forEach(function (row) {
                const text = strv(cm[row[0]]).trim();
                if (!text) return;
                if (!out.by[row[1]]) { out.by[row[1]] = []; out.order.push(row[1]); }
                out.by[row[1]].push((row[2] || '') + text);
            });
            return out;
        }

        // ---- Pertinent Data helpers: move the student's OWN lab table and
        // medication rows into the text (appended, with Undo); they write
        // no prose of their own.
        function clean(v) { return strv(v).replace(/\s+/g, ' ').trim(); }
        function noEnd(v) { return clean(v).replace(/[\s.;,:]+$/, ''); }
        // Medications tab rows with any text (RTDB may hand rows back as an
        // integer-keyed object): [{ row, i, name }]
        function medRows() {
            let rows = other('meds').rows;
            if (rows && !Array.isArray(rows) && typeof rows === 'object') {
                const o = rows;
                rows = Object.keys(o).sort(function (a, b) { return Number(a) - Number(b); }).map(function (k) { return o[k]; });
            }
            return (Array.isArray(rows) ? rows : []).map(function (row, i) {
                if (!row || typeof row !== 'object') return null;
                if (!['order', 'class', 'indication', 'implications'].some(function (k) { return clean(row[k]); })) return null;
                const first = strv(row.order).split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean)[0] || '';
                return { row: row, i: i, name: first || ('Medication row ' + (i + 1)) };
            }).filter(Boolean);
        }
        // "<order> — <class>. Why: <indication>. Nursing considerations: <implications>"
        function medLine(row) {
            const head = [noEnd(row.order), noEnd(row['class'])].filter(Boolean).join(' — ');
            const parts = [head];
            if (noEnd(row.indication)) parts.push('Why: ' + noEnd(row.indication));
            if (noEnd(row.implications)) parts.push('Nursing considerations: ' + noEnd(row.implications));
            return parts.filter(Boolean).join('. ') + '.';
        }
        // The Lab Values table's high / low results (CAP.labView), split by
        // what they were read against:
        //   offer     the Normal Values the student entered — the same rule
        //             the PDF flags by, so these are the only ones offered
        //   textbook  flagged only against the textbook range (a facility
        //             range may call them normal): named, not offered
        //   units     marked ? (check units): named, not offered
        function flaggedLabs() {
            const rows = typeof CAP.labView === 'function' ? CAP.labView(other('labs'), infoSex()) : [];
            const out = { offer: [], textbook: [], units: [] };
            rows.forEach(function (r) {
                if (r.flag === '?') out.units.push(r);
                else if (r.flag === 'H' || r.flag === 'L') (r.flagSource === 'entered' ? out.offer : out.textbook).push(r);
            });
            return out;
        }
        // "<Label> <result> <unit> (<H|L>; normal <Normal Values>) — <interp>",
        // all from the student's own row. The textbook unit goes after a
        // bare-number result only when their Normal Values names that unit
        // (their facility may report another one).
        function labLine(r, sex) {
            const ref = r.refKey && typeof CAP.refFor === 'function' ? CAP.refFor(r.refKey, sex) : null;
            const unit = ref ? ref.unit : '';
            const result = clean(r.result);
            const normal = clean(r.normal);
            const addUnit = !!unit && /^[<>]?\s*-?(?:\d[\d,]*(?:\.\d+)?|\.\d+)$/.test(result) &&
                normal.toLowerCase().indexOf(unit.toLowerCase()) !== -1;
            const interp = clean(r.interp);
            return r.label + ' ' + result + (addUnit ? (unit === '%' ? '' : ' ') + unit : '') +
                ' (' + r.flag + '; normal ' + normal + ')' + (interp ? ' — ' + interp : '');
        }
        function labNames(list) { return list.map(function (r) { return r.label; }).join(', '); }
        function helperHtml(key) {
            if (key === 'data_labs') {
                // A checklist, nothing ticked: the template asks for the
                // abnormal labs tied to the primary diagnosis, not all of them
                const f = flaggedLabs();
                const have = strv(state.data_labs);
                const labsLink = '<button type="button" class="cap-link-btn" data-goto-tab="labs"' +
                    ' data-goto-off="Turn on Lab Values under ⚙️ Modules to fill in your lab table.">Lab Values</button>';
                const notes = [];
                if (f.textbook.length) {
                    const n = f.textbook.length;
                    notes.push(n + (n === 1 ? ' lab is' : ' labs are') + ' flagged only against the textbook range (' + esc(labNames(f.textbook)) +
                        ') — fill or confirm ' + (n === 1 ? 'its' : 'their') + ' Normal Values in ' + labsLink + ' first.');
                }
                if (f.units.length) {
                    notes.push('Not listed: ' + esc(labNames(f.units)) + ' — marked ? (check units) in ' + labsLink + '.');
                }
                if (!f.offer.length && !notes.length) notes.push('No high or low results in your ' + labsLink + ' table yet.');
                const list = f.offer.length
                    ? '<p class="cap-fineprint">Tick the abnormal labs involved with your primary diagnosis. Each is added after your text as "lab result (H or L; normal …) — your interpretation" for you to explain.</p>' +
                      '<ul class="cap-essay-medlist">' + f.offer.map(function (r) {
                          const sub = ['normal ' + clean(r.normal), clean(r.interp)].filter(Boolean).join(' · ');
                          const mentioned = typeof CAP.labMentioned === 'function' && CAP.labMentioned(have, r);
                          return '<li><label class="cap-essay-medopt">' +
                              '<input type="checkbox" data-lab-pick="' + esc(r.id) + '">' +
                              '<span class="cap-essay-medtext"><span class="cap-essay-medname">' + esc(r.label + ' ' + clean(r.result) + ' (' + r.flag + ')') + '</span>' +
                                  (mentioned ? ' <span class="cap-essay-medin">in your text</span>' : '') +
                                  '<span class="cap-essay-medsub">' + esc(sub) + '</span>' +
                              '</span>' +
                          '</label></li>';
                      }).join('') + '</ul>' +
                      '<div class="cap-essay-meds-actions">' +
                          '<button type="button" class="cap-btn-sm primary" data-lab-insert="1">Insert selected</button>' +
                      '</div>'
                    : '';
                return '<details class="cap-essay-labs">' +
                    '<summary>Insert abnormal labs from my lab table</summary>' +
                    '<div class="cap-essay-meds-body">' +
                        list +
                        notes.map(function (h) { return '<p class="cap-fineprint cap-essay-labnote">' + h + '</p>'; }).join('') +
                    '</div>' +
                '</details>';
            }
            if (key !== 'data_meds') return '';
            const meds = medRows();
            const have = strv(state.data_meds).toLowerCase();
            const list = meds.length
                ? '<ul class="cap-essay-medlist">' + meds.map(function (m) {
                      const word = (m.name.match(/[A-Za-z][A-Za-z-]{2,}/) || [''])[0].toLowerCase();
                      const sub = [clean(m.row['class']), clean(m.row.indication)].filter(Boolean).join(' · ');
                      return '<li><label class="cap-essay-medopt">' +
                          '<input type="checkbox" data-med-pick="' + m.i + '">' +
                          '<span class="cap-essay-medtext"><span class="cap-essay-medname">' + esc(m.name) + '</span>' +
                              (word && have.indexOf(word) !== -1 ? ' <span class="cap-essay-medin">in your text</span>' : '') +
                              (sub ? '<span class="cap-essay-medsub">' + esc(sub) + '</span>' : '') +
                          '</span>' +
                      '</label></li>';
                  }).join('') + '</ul>' +
                  '<div class="cap-essay-meds-actions">' +
                      '<button type="button" class="cap-btn-sm primary" data-med-insert="1">Insert selected</button>' +
                      '<button type="button" class="cap-btn-sm" data-med-all="1">Select all</button>' +
                  '</div>'
                : '<p class="cap-fineprint">No medications in your ' +
                      '<button type="button" class="cap-link-btn" data-goto-tab="meds" data-goto-off="Turn on Medications under ⚙️ Modules to list the medications.">Medications</button> tab yet.</p>';
            return '<details class="cap-essay-meds">' +
                '<summary>Insert from my medication table</summary>' +
                '<div class="cap-essay-meds-body">' +
                    (meds.length ? '<p class="cap-fineprint">Tick the medications related to your primary diagnosis. Each is added after your text as "order — class. Why: indication. Nursing considerations: …" for you to build on.</p>' : '') +
                    list +
                '</div>' +
            '</details>';
        }

        function partHtml(f) {
            const id = 'capEssay-' + f.key;
            return '<div class="cap-essay-part">' +
                '<div class="cap-essay-parthead">' +
                    '<label class="cap-essay-h" for="' + id + '">' + esc(f.head) + '</label>' +
                    '<span class="cap-pts">' + esc(f.pts) + ' pts</span>' +
                '</div>' +
                '<p class="cap-hint cap-essay-prompt" id="' + id + '-hint">' + esc(f.prompt) +
                    (f.note ? '<em class="cap-essay-note">' + esc(f.note) + '</em>' : '') +
                '</p>' +
                helperHtml(f.key) +
                '<textarea id="' + id + '" data-cap-field="' + esc(f.key) + '" class="cap-tf cap-essay-tf" rows="6"' +
                    ' spellcheck="true" lang="en-US" autocapitalize="sentences" aria-describedby="' + id + '-hint"></textarea>' +
                '<div class="cap-wc" data-wc="' + esc(f.key) + '">' + wordsLabel(countWords(state[f.key])) + '</div>' +
            '</div>';
        }

        function sectionHtml(sec) {
            const nameId = sec.nameKey ? 'capEssay-' + sec.nameKey : '';
            return '<section class="cap-panel cap-essay-sec" data-essay-sec="' + esc(sec.id) + '">' +
                '<header class="cap-panel-head cap-essay-head"><h3>' + esc(sec.title) + '</h3>' +
                    '<span class="cap-pts">' + esc(sec.points) + ' pts</span></header>' +
                '<div class="cap-panel-body">' +
                    (sec.nameKey
                        ? '<div class="cap-field cap-essay-name">' +
                              '<label class="cap-label" for="' + nameId + '">' + esc(sec.title) + ' name</label>' +
                              '<input type="text" id="' + nameId + '" data-cap-field="' + esc(sec.nameKey) + '" class="cap-tf"' +
                              ' placeholder="' + esc(sec.namePrompt || '') + '" spellcheck="true" lang="en-US" autocapitalize="sentences">' +
                          '</div>'
                        : '') +
                    sec.fields.map(partHtml).join('') +
                '</div>' +
            '</section>';
        }

        function render() {
            const src = mapSources();
            const dx = strv(other('info').res_dx).trim();
            const showDx = !!dx && !strv(state.p_name).trim();
            const prof = CTX.profile || null;
            rootEl.innerHTML = panelHint(
                'Concept Map Essay',
                'Write each part in full sentences. Cite your sources in APA (Author, Year) under every part that used one; list them in APA References.',
                // Course-profile packets print the essay in rubric order
                (prof
                    ? '<p class="cap-fineprint cap-essay-profnote">Prints in rubric order as "' +
                          esc((prof.essay && prof.essay.title) || 'Concept Map') +
                          '" (instructor\'s essay template). Nursing Care Plan, NCSBN and References print right after it.</p>'
                    : '') +
                // The template goes on past these four sections; point at the
                // tabs that hold the rest (neither is in the program-cap preset)
                '<p class="cap-fineprint cap-essay-refnote">Next in the template: the Nursing Care Plan (with Summary of Care and Discharge Plan) is in the ' +
                    '<button type="button" class="cap-essay-link" data-essay-tab="carePlan">Care Plan</button> tab, and your reference list is in the ' +
                    '<button type="button" class="cap-essay-link" data-essay-tab="references">APA References</button> tab.</p>' +
                '<div class="cap-essay-bar">' +
                    '<span class="cap-essay-total" data-wc-total="1">' + wordsLabel(totalWords()) + '</span>' +
                    '<div class="cap-essay-actions">' +
                        (src.order.length
                            ? '<button type="button" class="cap-btn-sm" data-essay-map="1" aria-describedby="capEssayMapNote" title="Copies your concept-map boxes into the essay parts that are still empty">Start from my concept map</button>'
                            : '') +
                        (dx
                            ? '<button type="button" class="cap-btn-sm" data-essay-dx="1"' + (showDx ? '' : ' hidden') + '>' +
                                  '<span>Use diagnosis from Patient Info: <strong>' + esc(dx.length > 60 ? dx.slice(0, 57) + '…' : dx) + '</strong></span></button>'
                            : '') +
                    '</div>' +
                '</div>' +
                // Said up front, not only in a tooltip (touch shows none)
                (src.order.length
                    ? '<p class="cap-fineprint cap-essay-mapnote" id="capEssayMapNote">Start from my concept map copies your box text into parts that are still empty. It never replaces what you wrote, and you can Undo.</p>'
                    : '')
            ) + '<div class="cap-essay">' + ESSAY.SECTIONS.map(sectionHtml).join('') + '</div>';
            essayEl = rootEl.querySelector('.cap-essay');
            // Lets an Undo from an earlier render (or tab visit) redraw
            // whichever essay view is on screen now
            if (essayEl) essayEl._capRender = render;
            bindFields(rootEl, state, onChange);

            const totalEl = rootEl.querySelector('[data-wc-total]');
            rootEl.querySelectorAll('textarea.cap-essay-tf').forEach(function (ta) {
                const key = ta.getAttribute('data-cap-field');
                const wc = rootEl.querySelector('[data-wc="' + key + '"]');
                autoGrow(ta);
                ta.addEventListener('input', function () {
                    autoGrow(ta);
                    if (wc) wc.textContent = wordsLabel(countWords(ta.value));
                    if (totalEl) totalEl.textContent = wordsLabel(totalWords());
                });
            });
            // The Patient Info button only shows while the primary name is empty
            const dxBtn = rootEl.querySelector('[data-essay-dx]');
            const pName = rootEl.querySelector('input[data-cap-field="p_name"]');
            if (pName && dxBtn) pName.addEventListener('input', function () { dxBtn.hidden = !!pName.value.trim(); });
            if (dxBtn) dxBtn.addEventListener('click', function () {
                const text = strv(other('info').res_dx).trim();
                if (text && !strv(state.p_name).trim()) {
                    state.p_name = text.replace(/\s+/g, ' ');
                    changed();
                }
                render();
            });
            const mapBtn = rootEl.querySelector('[data-essay-map]');
            if (mapBtn) mapBtn.addEventListener('click', startFromMap);
            // The two checklists: the selected style follows each tick;
            // Select all is on the medication list only
            const wireChecklist = function (box, insertSel, onInsert) {
                const picks = box.querySelectorAll('.cap-essay-medopt input[type="checkbox"]');
                const allBtn = box.querySelector('[data-med-all]');
                const syncPicks = function () {
                    picks.forEach(function (cb) {
                        const lbl = cb.closest('.cap-essay-medopt');
                        if (lbl) lbl.classList.toggle('selected', cb.checked);
                    });
                    if (allBtn) allBtn.textContent = Array.prototype.every.call(picks, function (cb) { return cb.checked; }) ? 'Clear all' : 'Select all';
                };
                picks.forEach(function (cb) { cb.addEventListener('change', syncPicks); });
                if (allBtn) allBtn.addEventListener('click', function () {
                    const every = Array.prototype.every.call(picks, function (cb) { return cb.checked; });
                    picks.forEach(function (cb) { cb.checked = !every; });
                    syncPicks();
                });
                const insBtn = box.querySelector(insertSel);
                if (insBtn) insBtn.addEventListener('click', onInsert);
            };
            const labsBox = rootEl.querySelector('.cap-essay-labs');
            if (labsBox) wireChecklist(labsBox, '[data-lab-insert]', insertLabs);
            const medsBox = rootEl.querySelector('.cap-essay-meds');
            if (medsBox) wireChecklist(medsBox, '[data-med-insert]', insertMeds);
            wireTabLinks(rootEl);
            // Links to the template's other tabs: switch when the tab is on,
            // otherwise say where to turn it on
            const TAB_OFF = {
                carePlan: 'Turn on Care Plan under ⚙️ Modules to write the Nursing Care Plan.',
                references: 'Turn on APA References under ⚙️ Modules to add your reference list.'
            };
            rootEl.querySelectorAll('[data-essay-tab]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    const id = btn.getAttribute('data-essay-tab');
                    const doc = rootEl.ownerDocument || document;
                    if (doc.querySelector('.cap-tab[data-mod="' + id + '"]') && typeof window.switchTab === 'function') {
                        window.switchTab(id);
                    } else if (TAB_OFF[id] && typeof window.showToast === 'function') {
                        window.showToast(TAB_OFF[id], 'info');
                    }
                });
            });
        }

        // Redraw the essay view on screen (this one, or a later one if the
        // student switched tabs and came back); none when another tab is open.
        function redraw() {
            if (essayEl && essayEl.isConnected) { render(); return; }
            const live = rootEl.querySelector('.cap-essay');
            if (live && typeof live._capRender === 'function') live._capRender();
        }

        // Append `block` to a part (after a blank line when it has text) and
        // save; returns the Undo, which puts back the exact previous text
        // unless the part was edited since.
        function appendText(key, block) {
            const had = Object.prototype.hasOwnProperty.call(state, key);
            const prev = state[key];
            const prevText = strv(prev);
            const next = (prevText.trim() ? prevText.replace(/\s+$/, '') + '\n\n' : '') + block;
            state[key] = next;
            changed();
            return function () {
                if (strv(state[key]) !== next) {
                    toastInfo('Kept your text — it changed after the insert.');
                    return;
                }
                if (had) state[key] = prev;
                else delete state[key];
                changed();
                redraw();
            };
        }

        // Only the labs the student ticked (flagged against their own Normal
        // Values), in table order
        function insertLabs() {
            const box = rootEl.querySelector('.cap-essay-labs');
            const picked = box ? Array.prototype.map.call(box.querySelectorAll('input[data-lab-pick]:checked'), function (cb) {
                return cb.getAttribute('data-lab-pick');
            }) : [];
            if (!picked.length) { toastInfo('Tick at least one lab first.'); return; }
            const sex = infoSex();
            const lines = flaggedLabs().offer.filter(function (r) { return picked.indexOf(r.id) !== -1; })
                .map(function (r) { return labLine(r, sex); });
            if (!lines.length) { toastInfo('Those labs are no longer flagged in your lab table.'); return; }
            const undo = appendText('data_labs', lines.join('\n'));
            render();
            refocus(rootEl, '.cap-essay-labs > summary', {});
            toastUndo(
                'Added ' + lines.length + ' abnormal lab' + (lines.length === 1 ? '' : 's') + ' to Abnormal Lab Results',
                'Now explain how each ties to your primary diagnosis or its treatment — the template asks for more than a copy of your lab table.',
                undo
            );
        }

        function insertMeds() {
            const box = rootEl.querySelector('.cap-essay-meds');
            const picked = box ? Array.prototype.map.call(box.querySelectorAll('input[data-med-pick]:checked'), function (cb) {
                return parseInt(cb.getAttribute('data-med-pick'), 10);
            }) : [];
            if (!picked.length) { toastInfo('Tick at least one medication first.'); return; }
            const byI = {};
            medRows().forEach(function (m) { byI[m.i] = m; });
            const lines = picked.map(function (i) { return byI[i] ? medLine(byI[i].row) : ''; }).filter(Boolean);
            if (!lines.length) { toastInfo('Those medication rows have no text.'); return; }
            const undo = appendText('data_meds', lines.join('\n'));
            render();
            refocus(rootEl, '.cap-essay-meds > summary', {});
            toastUndo(
                'Added ' + lines.length + ' medication' + (lines.length === 1 ? '' : 's') + ' to Medications',
                'Now explain how each relates to your primary diagnosis, and which labs you are watching because of it.',
                undo
            );
        }

        function startFromMap() {
            const src = mapSources();
            if (!src.order.length) {
                if (typeof window.showToast === 'function') window.showToast('Your concept map has no text to copy yet.', 'info');
                return;
            }
            const snapshot = JSON.parse(JSON.stringify(state));
            const filled = {};   // essay key → the text copied into it
            // Both counts are essay parts (one part can take several boxes)
            let skipped = 0;
            src.order.forEach(function (key) {
                if (strv(state[key]).trim()) { skipped++; return; }
                let text = src.by[key].join('\n\n');
                // A diagnosis name is one line
                if (nameKeys.indexOf(key) !== -1) text = text.replace(/\s+/g, ' ').trim();
                state[key] = text;
                filled[key] = text;
            });
            const copied = Object.keys(filled).length;
            if (!copied) {
                if (typeof window.showToast === 'function') {
                    window.showToast('Nothing copied — every essay part your concept map fills already has text.', 'info');
                }
                return;
            }
            changed();
            render();
            const msg = (skipped ? 'Skipped ' + skipped + ' part' + (skipped === 1 ? '' : 's') + ' that already had text. ' : '') +
                'These are starting notes — rewrite them as full paragraphs.';
            const title = 'Filled ' + copied + ' essay part' + (copied === 1 ? '' : 's') + ' from your concept map';
            if (typeof window.showToastAction === 'function') {
                window.showToastAction({
                    type: 'success',
                    title: title,
                    message: msg,
                    duration: 10000,
                    actions: [{ label: 'Undo', onClick: function () {
                        // Put the copied parts back as they were in the snapshot,
                        // in place (the editor saves this object). A part edited
                        // since the copy, and every other part, is left alone.
                        let kept = 0;
                        Object.keys(filled).forEach(function (k) {
                            if (strv(state[k]) !== filled[k]) { kept++; return; }
                            if (Object.prototype.hasOwnProperty.call(snapshot, k)) state[k] = snapshot[k];
                            else delete state[k];
                        });
                        changed();
                        redraw();
                        if (kept && typeof window.showToast === 'function') {
                            window.showToast('Kept ' + kept + ' part' + (kept === 1 ? '' : 's') + ' you edited after copying.', 'info');
                        }
                    } }]
                });
            } else if (typeof window.showToast === 'function') {
                window.showToast(title + '. ' + msg, 'success');
            }
        }

        render();
    };

    // ---------- CASE STUDY (8-section academic format) ----------
    R.caseStudy = function (rootEl, state, onChange) {
        rootEl.innerHTML = panelHint(
            'Case Study (Patient Care Assignment)',
            'Academic case-study assignment. Some sections may be longer than what fits on screen — sections are collapsible.',
            // 1
            '<details class="cap-cs-section" open>' +
                '<summary><span class="cap-cs-num">1</span>Assessment</summary>' +
                '<div class="cap-cs-body">' +
                    field('Subjective Data', 'subjective', { rows: 4 }) +
                    field('Objective Data',  'objective',  { rows: 4 }) +
                '</div>' +
            '</details>' +
            // 2
            '<details class="cap-cs-section" open>' +
                '<summary><span class="cap-cs-num">2</span>Nursing Diagnoses</summary>' +
                '<div class="cap-cs-body">' +
                    '<p class="cap-hint">Three priority diagnoses, one from each category (NANDA-I format).</p>' +
                    field('Skin Integrity', 'dx_skin', { rows: 2 }) +
                    field('Mobility',       'dx_mobility', { rows: 2 }) +
                    field('Psychosocial / Emotional Health', 'dx_psych', { rows: 2 }) +
                '</div>' +
            '</details>' +
            // 3
            '<details class="cap-cs-section">' +
                '<summary><span class="cap-cs-num">3</span>Planning (Goals / Outcomes)</summary>' +
                '<div class="cap-cs-body">' +
                    '<p class="cap-hint">Short-term and long-term goals for each diagnosis.</p>' +
                    field('Skin — short-term',   'plan_skin_st', { rows: 2 }) +
                    field('Skin — long-term',    'plan_skin_lt', { rows: 2 }) +
                    field('Mobility — short-term', 'plan_mobility_st', { rows: 2 }) +
                    field('Mobility — long-term',  'plan_mobility_lt', { rows: 2 }) +
                    field('Psychosocial — short-term', 'plan_psych_st', { rows: 2 }) +
                    field('Psychosocial — long-term',  'plan_psych_lt', { rows: 2 }) +
                '</div>' +
            '</details>' +
            // 4
            '<details class="cap-cs-section">' +
                '<summary><span class="cap-cs-num">4</span>Nursing Interventions and Rationales</summary>' +
                '<div class="cap-cs-body">' +
                    '<p class="cap-hint">At least 3 evidence-based interventions per diagnosis; include rationale and expected outcome.</p>' +
                    field('Skin Integrity — interventions, rationales, outcomes', 'iv_skin', { rows: 5 }) +
                    field('Mobility — interventions, rationales, outcomes',       'iv_mobility', { rows: 5 }) +
                    field('Psychosocial — interventions, rationales, outcomes',   'iv_psych', { rows: 5 }) +
                '</div>' +
            '</details>' +
            // 5
            '<details class="cap-cs-section">' +
                '<summary><span class="cap-cs-num">5</span>Evaluation</summary>' +
                '<div class="cap-cs-body">' +
                    '<p class="cap-hint">How would you evaluate the effectiveness of your interventions? What data would indicate improvement? What might require modification of the care plan?</p>' +
                    field('Evaluation plan', 'evaluation', { rows: 4 }) +
                '</div>' +
            '</details>' +
            // 6
            '<details class="cap-cs-section">' +
                '<summary><span class="cap-cs-num">6</span>Interdisciplinary Collaboration</summary>' +
                '<div class="cap-cs-body">' +
                    '<p class="cap-hint">Members of the healthcare team to involve and their roles (PT/OT, RD, SW, WOCN, MH, etc.).</p>' +
                    field('Team members + roles', 'collaboration', { rows: 3 }) +
                '</div>' +
            '</details>' +
            // 7
            '<details class="cap-cs-section">' +
                '<summary><span class="cap-cs-num">7</span>Patient and Family Education</summary>' +
                '<div class="cap-cs-body">' +
                    '<p class="cap-hint">Teaching points for the ' + who() + ' and family.</p>' +
                    field('Pressure injury prevention / repositioning', 'edu_skin', { rows: 2 }) +
                    field('Nutrition and hydration', 'edu_nutrition', { rows: 2 }) +
                    field('Emotional health and social engagement', 'edu_psych', { rows: 2 }) +
                    field('Medication management / chronic disease control', 'edu_meds', { rows: 2 }) +
                '</div>' +
            '</details>' +
            // 8
            '<details class="cap-cs-section">' +
                '<summary><span class="cap-cs-num">8</span>Reflection</summary>' +
                '<div class="cap-cs-body">' +
                    '<p class="cap-hint">Reflect on the experience: what you learned, how psychosocial factors affect recovery, how to promote dignity, what risk factors are present, and how the team should collaborate.</p>' +
                    field('Reflection', 'reflection', { rows: 6 }) +
                '</div>' +
            '</details>'
        );
        bindFields(rootEl, state, onChange);
    };

    // ============================================================
    // SCREENING TOOL RENDERERS (PHQ-9, GAD-7, C-SSRS, CAGE, CAM)
    // Mirror the renderer pattern used by Morse/Braden — radios per row,
    // auto-tally, risk box, optional date + signature.
    // ============================================================
    function renderScored04(rootEl, state, onChange, opts) {
        // opts: { id, title, hint, questions:[strings], optsList:[{val,label}], severityFn, footnoteHtml }
        if (!state.choices) state.choices = {};
        function render() {
            let total = 0;
            const rowsHtml = opts.questions.map(function (q, idx) {
                const optsHtml = opts.optsList.map(function (o) {
                    const isOn = state.choices[idx] === o.val;
                    if (isOn) total += o.val;
                    return '<label class="cap-morse-opt' + (isOn ? ' selected' : '') + '">' +
                        '<input type="radio" name="' + opts.id + '_q' + idx + '" value="' + o.val + '" data-screen-q="' + idx + '"' + (isOn ? ' checked' : '') + '>' +
                        '<span>' + esc(o.label) + '</span>' +
                        '<span class="cap-morse-pts">+' + o.val + '</span>' +
                    '</label>';
                }).join('');
                return '<div class="cap-morse-var">' +
                    '<h4>' + (idx + 1) + '. ' + esc(q) + '</h4>' +
                    '<div class="cap-morse-opts">' + optsHtml + '</div>' +
                '</div>';
            }).join('');
            const answered = Object.keys(state.choices).length;
            const sev = answered ? opts.severityFn(total) : { label: 'Not scored', cls: '' };
            rootEl.innerHTML = panelHint(
                opts.title,
                opts.hint,
                rowsHtml +
                scoreBlock(answered ? total : '—', 'Total ' + opts.title.split(' ')[0] + ' Score', sev.label, sev.cls) +
                (opts.footnoteHtml || '') +
                '<div class="cap-grid g2" style="margin-top:14px;">' +
                    field('Date', 'date', { tag: 'input', type: 'date' }) +
                    field('Notes', 'notes', { tag: 'textarea', rows: 2, placeholder: 'Clinical context, plan, follow-up…' }) +
                '</div>'
            );
            rootEl.querySelectorAll('input[type="radio"][data-screen-q]').forEach(function (r) {
                r.addEventListener('change', function () {
                    state.choices[parseInt(r.dataset.screenQ, 10)] = parseInt(r.value, 10);
                    if (typeof onChange === 'function') onChange();
                    render();
                });
            });
            bindFields(rootEl, state, onChange);
        }
        render();
    }

    R.phq9 = function (rootEl, state, onChange) {
        renderScored04(rootEl, state, onChange, {
            id: 'phq9',
            title: 'PHQ-9 — Depression Screening',
            hint: 'Over the last 2 weeks, how often has the ' + who() + ' been bothered by the following? 0–4 Minimal · 5–9 Mild · 10–14 Moderate · 15–19 Moderately Severe · 20+ Severe.',
            questions: PHQ9_QUESTIONS,
            optsList: PHQ9_OPTS,
            severityFn: phq9Severity,
            footnoteHtml: '<p class="cap-fineprint" style="color:var(--clx-danger,#c62828);font-weight:600;">⚠ Question 9 (suicidal ideation): if scored ≥1, perform an immediate safety assessment and notify provider.</p>'
        });
    };

    R.gad7 = function (rootEl, state, onChange) {
        renderScored04(rootEl, state, onChange, {
            id: 'gad7',
            title: 'GAD-7 — Anxiety Screening',
            hint: 'Over the last 2 weeks, how often has the ' + who() + ' been bothered by the following? 0–4 Minimal · 5–9 Mild · 10–14 Moderate · 15+ Severe.',
            questions: GAD7_QUESTIONS,
            optsList: PHQ9_OPTS,  // same 0-3 scale
            severityFn: gad7Severity
        });
    };

    R.cssrs = function (rootEl, state, onChange) {
        if (!state.answers) state.answers = {};
        function render() {
            const rowsHtml = CSSRS_QUESTIONS.map(function (q, idx) {
                const a = state.answers[q.id];
                const yesOn = a === 'yes', noOn = a === 'no';
                return '<div class="cap-morse-var">' +
                    '<h4>' + (idx + 1) + '. ' + esc(q.text) + '</h4>' +
                    '<div class="cap-morse-opts">' +
                        '<label class="cap-morse-opt' + (yesOn ? ' selected' : '') + '">' +
                            '<input type="radio" name="cssrs_' + q.id + '" value="yes" data-cssrs="' + q.id + '"' + (yesOn ? ' checked' : '') + '>' +
                            '<span>Yes</span>' +
                        '</label>' +
                        '<label class="cap-morse-opt' + (noOn ? ' selected' : '') + '">' +
                            '<input type="radio" name="cssrs_' + q.id + '" value="no" data-cssrs="' + q.id + '"' + (noOn ? ' checked' : '') + '>' +
                            '<span>No</span>' +
                        '</label>' +
                    '</div>' +
                    (q.followUp && yesOn ? '<p class="cap-fineprint">' + esc(q.followUp) + '</p>' : '') +
                '</div>';
            }).join('');
            const tri = cssrsTriage(state.answers);
            rootEl.innerHTML = panelHint(
                'C-SSRS — Suicide Severity Rating',
                'Six yes/no questions asked of the ' + who() + '. Questions 1–5 ask about the past month. Use the most-severe positive answer to drive the triage level. Document immediately if any escalating answer is positive.',
                rowsHtml +
                '<div class="cap-score-block ' + tri.cls + '" style="margin-top:14px;">' +
                    '<span class="cap-score-num">⚠</span>' +
                    '<span class="cap-score-label">Triage Level</span>' +
                    '<span class="cap-score-risk">' + esc(tri.label) + '</span>' +
                '</div>' +
                '<div class="cap-grid g2" style="margin-top:14px;">' +
                    field('Date', 'date', { tag: 'input', type: 'date' }) +
                    field('Action / Notification', 'action', { tag: 'textarea', rows: 2, placeholder: 'Provider notified, safety plan, monitoring level…' }) +
                '</div>'
            );
            rootEl.querySelectorAll('input[type="radio"][data-cssrs]').forEach(function (r) {
                r.addEventListener('change', function () {
                    state.answers[r.dataset.cssrs] = r.value;
                    if (typeof onChange === 'function') onChange();
                    render();
                });
            });
            bindFields(rootEl, state, onChange);
        }
        render();
    };

    R.cage = function (rootEl, state, onChange) {
        if (!state.answers) state.answers = {};
        function render() {
            let yesCount = 0;
            const rowsHtml = CAGE_QUESTIONS.map(function (q) {
                const a = state.answers[q.id];
                const yesOn = a === 'yes', noOn = a === 'no';
                if (yesOn) yesCount += 1;
                return '<div class="cap-morse-var">' +
                    '<h4><strong>' + q.letter + '</strong> — ' + esc(q.text) + '</h4>' +
                    '<div class="cap-morse-opts">' +
                        '<label class="cap-morse-opt' + (yesOn ? ' selected' : '') + '">' +
                            '<input type="radio" name="cage_' + q.id + '" value="yes" data-cage="' + q.id + '"' + (yesOn ? ' checked' : '') + '>' +
                            '<span>Yes</span><span class="cap-morse-pts">+1</span>' +
                        '</label>' +
                        '<label class="cap-morse-opt' + (noOn ? ' selected' : '') + '">' +
                            '<input type="radio" name="cage_' + q.id + '" value="no" data-cage="' + q.id + '"' + (noOn ? ' checked' : '') + '>' +
                            '<span>No</span>' +
                        '</label>' +
                    '</div>' +
                '</div>';
            }).join('');
            const answered = Object.keys(state.answers).length;
            const sev = answered ? cageSeverity(yesCount) : { label: 'Not scored', cls: '' };
            rootEl.innerHTML = panelHint(
                'CAGE — Alcohol Screening',
                'Four yes/no questions. ≥2 "yes" answers = clinically significant; consider AUDIT or further assessment.',
                rowsHtml +
                scoreBlock(answered ? yesCount : '—', 'Total CAGE Score (0–4)', sev.label, sev.cls) +
                '<div class="cap-grid g2" style="margin-top:14px;">' +
                    field('Date', 'date', { tag: 'input', type: 'date' }) +
                    field('Notes', 'notes', { tag: 'textarea', rows: 2, placeholder: 'Drinking history, frequency, last drink, plan…' }) +
                '</div>'
            );
            rootEl.querySelectorAll('input[type="radio"][data-cage]').forEach(function (r) {
                r.addEventListener('change', function () {
                    state.answers[r.dataset.cage] = r.value;
                    if (typeof onChange === 'function') onChange();
                    render();
                });
            });
            bindFields(rootEl, state, onChange);
        }
        render();
    };

    R.cam = function (rootEl, state, onChange) {
        if (!state.features) state.features = {};
        function render() {
            const rowsHtml = CAM_FEATURES.map(function (f) {
                const a = state.features[f.id];
                const yesOn = a === 'yes', noOn = a === 'no';
                return '<div class="cap-braden-factor">' +
                    '<h4>' + esc(f.id) + ' — ' + esc(f.name) + '</h4>' +
                    '<p class="cap-braden-defn">' + esc(f.defn) + '</p>' +
                    '<div class="cap-morse-opts" style="margin-top:8px;">' +
                        '<label class="cap-morse-opt' + (yesOn ? ' selected' : '') + '">' +
                            '<input type="radio" name="cam_' + f.id + '" value="yes" data-cam="' + f.id + '"' + (yesOn ? ' checked' : '') + '>' +
                            '<span>Present</span>' +
                        '</label>' +
                        '<label class="cap-morse-opt' + (noOn ? ' selected' : '') + '">' +
                            '<input type="radio" name="cam_' + f.id + '" value="no" data-cam="' + f.id + '"' + (noOn ? ' checked' : '') + '>' +
                            '<span>Absent</span>' +
                        '</label>' +
                    '</div>' +
                '</div>';
            }).join('');
            const result = camResult(state.features);
            rootEl.innerHTML = panelHint(
                'CAM — Confusion Assessment Method',
                'Diagnostic algorithm for delirium. POSITIVE if Feature 1 AND Feature 2 are present, AND either Feature 3 OR Feature 4 is present. Rule out reversible causes immediately.',
                rowsHtml +
                '<div class="cap-score-block ' + result.cls + '" style="margin-top:14px;">' +
                    '<span class="cap-score-num">' + (result.cls === 'high' ? '⚠' : '✓') + '</span>' +
                    '<span class="cap-score-label">Algorithm Result</span>' +
                    '<span class="cap-score-risk">' + esc(result.label) + '</span>' +
                '</div>' +
                '<div class="cap-grid g2" style="margin-top:14px;">' +
                    field('Date / Time', 'date', { tag: 'input', type: 'datetime-local' }) +
                    field('Suspected Cause(s)', 'cause', { tag: 'textarea', rows: 2, placeholder: 'Infection, dehydration, meds (anticholinergics, opioids), pain, sleep deprivation…' }) +
                '</div>'
            );
            rootEl.querySelectorAll('input[type="radio"][data-cam]').forEach(function (r) {
                r.addEventListener('change', function () {
                    state.features[r.dataset.cam] = r.value;
                    if (typeof onChange === 'function') onChange();
                    render();
                });
            });
            bindFields(rootEl, state, onChange);
        }
        render();
    };

    // ---------- LAB VALUES (TABLE 3) ----------
    // Fixed rows in Word order (FORM.LAB_GROUPS) stored as
    // state.rows[labId] = { normal, date, result, interp }; rows the student
    // adds under Other are state.extra[] = { lab, normal, date, result, interp }.
    // Notes typed into the earlier placeholder (state._sandboxText) stay
    // visible and editable as "Previous notes".
    // Fit a textarea to its text (border included, as grow() does in the
    // H2T editor). Every box sized this way is sized again when the window
    // width changes: rotation or a breakpoint re-wraps the text, and these
    // boxes are overflow:hidden.
    function autoGrow(el) {
        if (!el || el.tagName !== 'TEXTAREA') return;
        el.setAttribute('data-cap-grow', '');
        bindRegrow();
        el.style.height = 'auto';
        const border = el.offsetHeight - el.clientHeight;
        if (el.scrollHeight) el.style.height = (el.scrollHeight + Math.max(0, border)) + 'px';
    }
    let regrowBound = false;
    function bindRegrow() {
        if (regrowBound || typeof window.addEventListener !== 'function') return;
        regrowBound = true;
        let lastW = window.innerWidth, pending = false;
        function regrow() {
            pending = false;
            document.querySelectorAll('textarea[data-cap-grow]').forEach(autoGrow);
        }
        window.addEventListener('resize', function () {
            // Height-only resizes (mobile URL bar) re-wrap nothing
            if (window.innerWidth === lastW || pending) return;
            lastW = window.innerWidth;
            pending = true;
            if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(regrow);
            else setTimeout(regrow, 50);
        });
    }
    // Data-quality helpers (flags are computed, never stored):
    //   • a blank Normal Values cell shows the textbook range (CAP.refFor,
    //     sex from Patient Info) as an italic 'Textbook: …' placeholder, and [Fill blank Normal
    //     Values] writes it into blank cells only, with Undo
    //   • an H / L / ? chip after each result (CAP.labView: the Normal
    //     Values the student entered when they read as a range, else the
    //     textbook range), updated in place while typing
    //   • [Not drawn] on a standard row with no result: the instructions
    //     still want its normal value and interpretation
    R.labs = function (rootEl, state, onChange) {
        function emptyExtra() { return { lab:'', normal:'', date:'', result:'', interp:'' }; }
        // RTDB can hand an array back as an integer-keyed object (or with
        // null gaps); normalise without dropping anything.
        if (state.extra && !Array.isArray(state.extra) && typeof state.extra === 'object') {
            const e = state.extra;
            state.extra = Object.keys(e).sort(function (a, b) { return Number(a) - Number(b); }).map(function (k) { return e[k]; });
        }
        if (Array.isArray(state.extra)) state.extra = state.extra.filter(function (r) { return r && typeof r === 'object'; });

        const FLAG_WORD = { H: 'High', L: 'Low', '?': 'Check units' };
        // Fits one line in the desktop column (the full sentence is in the
        // panel hint)
        const INTERP_PH = 'Why drawn / what high or low means';
        const hasRef = typeof CAP.refFor === 'function';
        // A blank Normal Values cell shows the textbook range as a
        // suggestion (prefixed and italic, so it doesn't read as entered —
        // the PDF prints the cell blank); only [Fill blank Normal Values]
        // writes it.
        function normalPh(ref) { return ref && ref.text ? 'Textbook: ' + ref.text : ''; }
        let tableEl = null;
        function changed() { if (typeof onChange === 'function') onChange(); }
        function strv(v) { return v == null ? '' : String(v); }
        function blank(v) { return !strv(v).trim(); }
        function oneLine(v) { return strv(v).replace(/\s+/g, ' ').trim(); }
        function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
        function rowRef(id, sex) { return hasRef ? CAP.refFor(id, sex) : null; }
        function extraRef(name, sex) { return typeof CAP.extraRefFor === 'function' ? CAP.extraRefFor(name, sex) : null; }

        // Tooltip: which range the flag was read against
        function flagTitle(row) {
            const entered = row.flagSource === 'entered';
            const against = entered
                ? 'the Normal Values you entered (' + oneLine(row.normal) + ')'
                : 'the textbook range ' + row.refText +
                  (blank(row.normal) ? '' : ' (your Normal Values entry isn\'t a range that can be read)');
            if (row.flag === '?') return 'Check units: ' + oneLine(row.result) + ' is far outside ' + against + '. Is the result in the same units?';
            return FLAG_WORD[row.flag] + ' — read against ' + against;
        }
        function setChip(chip, row) {
            const f = row && (row.flag === 'H' || row.flag === 'L' || row.flag === '?') ? row.flag : '';
            chip.textContent = f;
            chip.setAttribute('data-flag', f);
            if (f) {
                chip.setAttribute('role', 'img');
                chip.setAttribute('aria-label', FLAG_WORD[f]);
                chip.title = flagTitle(row);
            } else {
                chip.removeAttribute('role');
                chip.removeAttribute('aria-label');
                chip.removeAttribute('title');
            }
        }
        // Every chip from the current text (labView row ids: lab ids and
        // 'extra-<i>', i as numbered here)
        function refreshFlags() {
            if (typeof CAP.labView !== 'function') return;
            CAP.labView(state, infoSex()).forEach(function (row) {
                const chip = rootEl.querySelector('.cap-lab-flag[data-flag-for="' + row.id + '"]');
                if (chip) setChip(chip, row);
            });
        }

        // opts: { flagId, normalPh, ndId (standard rows only) }
        function cellsHtml(attr, labLabel, vals, opts) {
            opts = opts || {};
            return LAB_COLUMNS.map(function (c) {
                const ph = c.key === 'normal' ? opts.normalPh : (c.key === 'interp' ? INTERP_PH : '');
                const ta = '<textarea rows="1" class="cap-tf" ' + attr + ' data-col="' + esc(c.key) + '"' +
                    (ph ? ' placeholder="' + esc(ph) + '"' : '') +
                    ' aria-label="' + esc((labLabel || 'Added lab') + ' — ' + c.title) + '">' + esc(vals[c.key]) + '</textarea>';
                if (c.key !== 'result') return '<td data-label="' + esc(c.title) + '">' + ta + '</td>';
                return '<td data-label="' + esc(c.title) + '" class="cap-labs-res">' +
                    '<div class="cap-lab-resline">' + ta +
                        '<span class="cap-lab-flag" data-flag-for="' + esc(opts.flagId) + '"></span>' +
                    '</div>' +
                    (opts.ndId
                        ? '<button type="button" class="cap-lab-nd" data-nd="' + esc(opts.ndId) + '"' + (blank(vals.result) ? '' : ' hidden') +
                              ' aria-label="' + esc('Not drawn: ' + labLabel) + '">Not drawn</button>'
                        : '') +
                '</td>';
            }).join('');
        }

        function render() {
            const sex = infoSex();
            const rows = (state.rows && typeof state.rows === 'object') ? state.rows : {};
            const extra = Array.isArray(state.extra) ? state.extra : [];
            let body = '';
            LAB_GROUPS.forEach(function (g, gi) {
                body += '<tr class="cap-labs-group"><th colspan="' + (LAB_COLUMNS.length + 2) + '" scope="colgroup">' + esc(g.group) + '</th></tr>';
                g.rows.forEach(function (r) {
                    const ref = rowRef(r.id, sex);
                    body += '<tr><th scope="row" class="cap-labs-name">' + esc(r.label) + '</th>' +
                        cellsHtml('data-lab="' + esc(r.id) + '"', r.label, rows[r.id] || {},
                            { flagId: r.id, normalPh: normalPh(ref), ndId: r.id }) +
                        '<td class="cap-labs-act"></td></tr>';
                });
                if (gi === LAB_GROUPS.length - 1) {
                    extra.forEach(function (x, i) {
                        const ref = extraRef(x.lab, sex);
                        body += '<tr class="cap-labs-extra"><th scope="row" class="cap-labs-name">' +
                            '<textarea rows="1" class="cap-tf" data-extra="' + i + '" data-col="lab" placeholder="Lab name" aria-label="Added lab ' + (i + 1) + ' — Lab">' + esc(x.lab) + '</textarea></th>' +
                            cellsHtml('data-extra="' + i + '"', x.lab || ('Added lab ' + (i + 1)), x,
                                { flagId: 'extra-' + i, normalPh: normalPh(ref) }) +
                            '<td class="cap-labs-act"><button type="button" class="cap-row-del" data-del-extra="' + i + '" title="Delete row" aria-label="Delete added lab ' + (i + 1) + '">&times;</button></td></tr>';
                    });
                    body += '<tr class="cap-labs-addrow"><td colspan="' + (LAB_COLUMNS.length + 2) + '"><button type="button" class="cap-add-row" id="capLabsAdd">+ Add lab under Other</button></td></tr>';
                }
            });
            const prev = String(state._sandboxText || '').trim()
                ? '<div class="cap-field" style="margin-top:14px;"><label class="cap-label" for="capLabsPrev">Previous notes</label>' +
                  '<textarea id="capLabsPrev" data-cap-field="_sandboxText" rows="4" class="cap-tf"></textarea></div>'
                : '';
            // Hgb, Hct, RBC and creatinine are always in the table, so the
            // hint shows whenever Sex is unset
            const tools = hasRef
                ? '<div class="cap-labs-tools">' +
                      '<button type="button" class="cap-btn-sm" data-labs-fill="1" aria-describedby="capLabsSrc">Fill blank Normal Values</button>' +
                      '<p class="cap-fineprint" id="capLabsSrc">' + esc(CAP.LAB_REF_SOURCE || '') + '</p>' +
                  '</div>' +
                  (sex ? '' : '<p class="cap-fineprint cap-labs-sexhint">Set Sex in ' +
                      '<button type="button" class="cap-link-btn" data-goto-tab="info">Patient Info</button>' +
                      ' for sex-specific ranges (Hgb, Hct, RBC, creatinine).</p>')
                : '';
            // One draw date into every drawn row's blank Test (Date) cell.
            // The picker starts on Patient Info's Clinical date; it is never
            // saved itself.
            const dateTool = '<div class="cap-labs-tools cap-labs-datetool">' +
                '<label class="cap-labs-datelbl" for="capLabsDate">Draw date</label>' +
                '<input type="date" id="capLabsDate" class="cap-tf cap-labs-date" value="' + esc(drawDate) + '">' +
                '<button type="button" class="cap-btn-sm" data-labs-date="1" aria-describedby="capLabsDateHint">Same date for all drawn labs</button>' +
                '<p class="cap-fineprint" id="capLabsDateHint">Fills blank Test (Date) cells on rows with a result (not "Not drawn").</p>' +
            '</div>';
            rootEl.innerHTML = panelHint(
                'Lab Values',
                'Use your facility\'s normal values. Give every lab its normal value and interpretation, even one that wasn\'t drawn. Blank rows print as blank lines for your instructor.',
                tools + dateTool +
                '<div class="cap-labs-wrap"><table class="cap-labs-table">' +
                    '<thead><tr><th scope="col">Lab</th>' +
                        LAB_COLUMNS.map(function (c) { return '<th scope="col">' + esc(c.title) + '</th>'; }).join('') +
                        '<th scope="col" class="cap-labs-act"><span class="cap-sr">Actions</span></th></tr></thead>' +
                    '<tbody>' + body + '</tbody>' +
                '</table></div>' +
                prev
            );
            tableEl = rootEl.querySelector('.cap-labs-table');
            // Lets an Undo from an earlier render (or tab visit) redraw
            // whichever labs view is on screen now
            if (tableEl) tableEl._capRender = render;
            bindFields(rootEl, state, onChange);
            rootEl.querySelectorAll('.cap-labs-table textarea').forEach(function (ta) {
                autoGrow(ta);
                ta.addEventListener('input', function () {
                    const col = ta.getAttribute('data-col');
                    if (ta.hasAttribute('data-lab')) {
                        const id = ta.getAttribute('data-lab');
                        if (!state.rows || typeof state.rows !== 'object') state.rows = {};
                        if (!state.rows[id] || typeof state.rows[id] !== 'object') state.rows[id] = {};
                        state.rows[id][col] = ta.value;
                        if (col === 'result') {
                            const nd = rootEl.querySelector('.cap-lab-nd[data-nd="' + id + '"]');
                            if (nd) nd.hidden = !blank(ta.value);
                        }
                    } else {
                        const i = parseInt(ta.getAttribute('data-extra'), 10);
                        if (!Array.isArray(state.extra) || !state.extra[i]) return;
                        state.extra[i][col] = ta.value;
                        // The added lab's name picks its textbook range
                        if (col === 'lab') {
                            const nTa = rootEl.querySelector('textarea[data-extra="' + i + '"][data-col="normal"]');
                            const ref = extraRef(ta.value, infoSex());
                            if (nTa) {
                                if (ref && ref.text) nTa.setAttribute('placeholder', normalPh(ref));
                                else nTa.removeAttribute('placeholder');
                                autoGrow(nTa);
                            }
                        }
                    }
                    autoGrow(ta);
                    if (col === 'result' || col === 'normal' || col === 'lab') refreshFlags();
                    changed();
                });
            });
            rootEl.querySelectorAll('.cap-lab-nd').forEach(function (btn) {
                btn.addEventListener('click', function () { notDrawn(btn.getAttribute('data-nd')); });
            });
            rootEl.querySelectorAll('[data-del-extra]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    deleteRow(rootEl, state, function () { return state.extra; }, parseInt(btn.getAttribute('data-del-extra'), 10), {
                        what: 'Added lab', render: render, onChange: onChange,
                        delAttr: 'data-del-extra', addSel: '#capLabsAdd'
                    });
                });
            });
            const add = rootEl.querySelector('#capLabsAdd');
            if (add) add.addEventListener('click', function () {
                if (!Array.isArray(state.extra)) state.extra = [];
                state.extra.push(emptyExtra());
                changed();
                render();
                const last = rootEl.querySelector('textarea[data-extra="' + (state.extra.length - 1) + '"][data-col="lab"]');
                if (last) last.focus();
            });
            const fill = rootEl.querySelector('[data-labs-fill]');
            if (fill) fill.addEventListener('click', fillNormals);
            const dIn = rootEl.querySelector('#capLabsDate');
            if (dIn) dIn.addEventListener('change', function () { drawDate = dIn.value; });
            const dBtn = rootEl.querySelector('[data-labs-date]');
            if (dBtn) dBtn.addEventListener('click', fillDates);
            wireTabLinks(rootEl);
            refreshFlags();
        }

        // Redraw the labs view on screen (this one, or a later one after a
        // tab switch); none when another tab is open.
        function redraw() {
            if (tableEl && tableEl.isConnected) { render(); return; }
            const live = rootEl.querySelector('.cap-labs-table');
            if (live && typeof live._capRender === 'function') live._capRender();
        }

        // Result 'Not drawn' (only into a blank result), then on to the
        // interpretation, which the instructions still want
        function notDrawn(id) {
            if (!state.rows || typeof state.rows !== 'object') state.rows = {};
            if (!state.rows[id] || typeof state.rows[id] !== 'object') state.rows[id] = {};
            const ta = rootEl.querySelector('textarea[data-lab="' + id + '"][data-col="result"]');
            if (blank(state.rows[id].result)) {
                state.rows[id].result = 'Not drawn';
                if (ta) { ta.value = 'Not drawn'; autoGrow(ta); }
                changed();
            }
            const btn = rootEl.querySelector('.cap-lab-nd[data-nd="' + id + '"]');
            if (btn) btn.hidden = true;
            refreshFlags();
            const interp = rootEl.querySelector('textarea[data-lab="' + id + '"][data-col="interp"]');
            if (interp) {
                try { interp.focus({ preventScroll: true }); } catch (e) { interp.focus(); }
            }
        }

        // The draw date into BLANK Test (Date) cells of rows that have a
        // result other than "Not drawn" (standard and added rows), typed as
        // M/D/YYYY like a student would; Undo puts back only the cells still
        // holding it.
        let drawDate = String(otherState('info').date == null ? '' : otherState('info').date).trim();
        function drawn(o) { return !blank(o.result) && !/^\s*not drawn\s*$/i.test(strv(o.result)); }
        function fillDates() {
            const dIn = rootEl.querySelector('#capLabsDate');
            if (dIn) drawDate = dIn.value;
            const text = fmtDate(drawDate).trim();
            if (!text) {
                toastInfo('Pick the draw date first.');
                if (dIn) dIn.focus();
                return;
            }
            const done = [];   // { obj, had, prev }
            const rows = state.rows && typeof state.rows === 'object' ? state.rows : {};
            LAB_GROUPS.forEach(function (g) {
                g.rows.forEach(function (r) {
                    const o = rows[r.id];
                    if (!o || typeof o !== 'object' || !drawn(o) || !blank(o.date)) return;
                    done.push({ obj: o, had: own(o, 'date'), prev: o.date });
                    o.date = text;
                });
            });
            (Array.isArray(state.extra) ? state.extra : []).forEach(function (x) {
                if (!x || !drawn(x) || !blank(x.date)) return;
                done.push({ obj: x, had: own(x, 'date'), prev: x.date });
                x.date = text;
            });
            if (!done.length) {
                toastInfo('No drawn lab has a blank Test (Date) cell. Enter a result first; rows marked Not drawn are skipped.');
                return;
            }
            changed();
            redraw();
            refocus(rootEl, '[data-labs-date]', {});
            const n = done.length;
            toastUndo('Dated ' + n + ' lab' + (n === 1 ? '' : 's') + ' ' + text, '', function () {
                done.forEach(function (d) {
                    if (strv(d.obj.date) !== text) return;
                    if (d.had) d.obj.date = d.prev;
                    else delete d.obj.date;
                });
                changed();
                redraw();
            });
        }

        // Textbook ranges into BLANK Normal Values cells only (standard rows,
        // and added labs whose name has one); Undo puts back only the cells
        // still holding what was filled.
        function fillNormals() {
            const sex = infoSex();
            const done = [];   // { obj, had, prev, text, createdId }
            LAB_GROUPS.forEach(function (g) {
                g.rows.forEach(function (r) {
                    const ref = rowRef(r.id, sex);
                    if (!ref || !ref.text) return;
                    const rows = state.rows && typeof state.rows === 'object' ? state.rows : null;
                    let obj = rows && rows[r.id] && typeof rows[r.id] === 'object' ? rows[r.id] : null;
                    if (obj && !blank(obj.normal)) return;
                    let createdId = null;
                    if (!obj) {
                        if (!rows) state.rows = {};
                        obj = state.rows[r.id] = {};
                        createdId = r.id;
                    }
                    done.push({ obj: obj, had: own(obj, 'normal'), prev: obj.normal, text: ref.text, createdId: createdId });
                    obj.normal = ref.text;
                });
            });
            (Array.isArray(state.extra) ? state.extra : []).forEach(function (x) {
                const ref = extraRef(x.lab, sex);
                if (!ref || !ref.text || !blank(x.normal)) return;
                done.push({ obj: x, had: own(x, 'normal'), prev: x.normal, text: ref.text, createdId: null });
                x.normal = ref.text;
            });
            if (!done.length) {
                toastInfo('Every Normal Values cell with a textbook range already has text.');
                return;
            }
            changed();
            redraw();
            refocus(rootEl, '[data-labs-fill]', {});
            const n = done.length;
            toastUndo(
                'Filled ' + n + ' Normal Values cell' + (n === 1 ? '' : 's'),
                'Textbook adult ranges — change any that differ from your facility\'s.' +
                    (sex ? '' : ' Hgb, Hct, RBC and creatinine show both sexes — set Sex in Patient Info before filling to get only your patient\'s range.'),
                function () {
                    let kept = 0;
                    done.forEach(function (d) {
                        if (strv(d.obj.normal) !== d.text) { kept++; return; }
                        if (d.had) d.obj.normal = d.prev;
                        else delete d.obj.normal;
                        // A row this created, still empty, goes again
                        if (d.createdId && state.rows && state.rows[d.createdId] === d.obj &&
                            !Object.keys(d.obj).some(function (k) { return !blank(d.obj[k]); })) {
                            delete state.rows[d.createdId];
                        }
                    });
                    changed();
                    redraw();
                    if (kept) toastInfo('Kept ' + kept + ' Normal Values cell' + (kept === 1 ? '' : 's') + ' you changed after filling.');
                }
            );
        }
        render();
    };

    // ---------- Second instances (catalog `base`) ----------
    // Looked up at call time so a later rebuild of the base renderer applies
    // to its Day 2 copy too.
    (CAP.MODULE_CATALOG || []).forEach(function (m) {
        if (!m.base || R[m.id]) return;
        R[m.id] = function (rootEl, state, onChange) {
            const base = R[m.base];
            if (typeof base !== 'function') return;
            return base(rootEl, state, onChange, {
                moduleId: m.id,
                title: m.label,
                day: m.day || 2,
                hint: 'Second assessment day (Disregard for Five-Week Courses).'
            });
        };
    });

    // Wording + course-profile context, set by the editor before rendering:
    // { person, profile, getState }.
    R.setContext = function (c) {
        CTX = Object.assign({ person: 'patient', profile: null }, c || {});
    };

    window.CAP_RENDERERS = R;
})();
