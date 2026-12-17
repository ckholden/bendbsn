/* =============================================================
   Clinical Packet: medication search (Dec 2026)

   A thin layer over the shared search (shared/med-search.js +
   shared/med-formulary.js), which RN Notes and Resources use too.

   window.CAP_MED_SEARCH
     mount(el, { onAdd(order, name) })  search box + Recent chips. Picking a
         drug shows its checked typical orders (formulary drugs) or its
         RxNorm products (other drugs). The chosen text goes to onAdd.
     suggestClass(text) -> Promise<{ therapeutic, pharmacologic, text } | null>

   Nothing is filled in for the student beyond the order text and an
   optional class suggestion: indication, side effects and nursing
   implications stay theirs to write.
   ============================================================= */
(function () {
    'use strict';
    if (window.CAP_MED_SEARCH) return;
    const M = window.BsnMeds;
    if (!M) return; // shared scripts missing: the table still works by typing

    function esc(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    let uidSeq = 0;
    function mount(el, opts) {
        opts = opts || {};
        const id = 'capMedSearch' + (++uidSeq);
        el.innerHTML =
            '<div class="cap-medsearch">' +
                '<label class="cap-label" for="' + id + '">Add a medication</label>' +
                '<div class="cap-medsearch-box">' +
                    '<input id="' + id + '" class="cap-tf" type="text" autocomplete="off" spellcheck="false" ' +
                        'placeholder="Search brand or generic name, e.g. Lopressor or metoprolol">' +
                    '<div class="cap-medsearch-list" hidden></div>' +
                '</div>' +
                '<div class="cap-medsearch-recent"></div>' +
                '<div class="cap-medsearch-pick" hidden></div>' +
            '</div>';
        const input = el.querySelector('input');
        const list = el.querySelector('.cap-medsearch-list');
        const recentEl = el.querySelector('.cap-medsearch-recent');
        const pickEl = el.querySelector('.cap-medsearch-pick');

        M.attach(input, list, { itemClass: 'cap-medsearch-opt', msgClass: 'cap-medsearch-msg', onPick: choose });

        function renderRecent() {
            const r = M.getRecents();
            recentEl.innerHTML = r.length
                ? '<span class="cap-medsearch-rlabel">Recent</span>' + r.map(function (n, i) {
                    return '<button type="button" class="cap-medsearch-chip" data-r="' + i + '">' + esc(n) + '</button>';
                }).join('')
                : '';
            recentEl.querySelectorAll('[data-r]').forEach(function (b) {
                b.addEventListener('click', function () { choose(M.resultFor(r[+b.getAttribute('data-r')])); });
            });
        }

        function choose(res) {
            if (!res) return;
            input.value = '';
            pickEl.hidden = false;
            pickEl.innerHTML = '<p class="cap-medsearch-head"><strong>' + esc(res.label) + '</strong>' +
                (M.isHighAlert(res, '') ? ' <span class="bsn-med-ha">High-alert</span>' : '') +
                ' · pick the order, then match it to the actual order</p>' +
                '<div class="cap-medsearch-opts">Loading…</div>';
            M.orders(res).then(function (o) {
                const name = M.orderName(res);
                const options = o.typical.map(function (t) { return { text: t, tag: 'Typical order' }; })
                    .concat(o.products.map(function (p) { return { text: p, tag: 'Product: add route and frequency' }; }));
                options.push({ text: name, tag: 'Name only, I\'ll type the rest' });
                pickEl.querySelector('.cap-medsearch-opts').innerHTML = options.map(function (op, i) {
                    return '<button type="button" class="cap-medsearch-order" data-o="' + i + '">' +
                        '<small>' + esc(op.tag) + '</small>' + esc(op.text) + '</button>';
                }).join('') + '<button type="button" class="cap-medsearch-cancel">Cancel</button>';
                pickEl.querySelectorAll('[data-o]').forEach(function (b) {
                    b.addEventListener('click', function () {
                        const op = options[+b.getAttribute('data-o')];
                        M.saveRecent(res.label);
                        pickEl.hidden = true; pickEl.innerHTML = '';
                        renderRecent();
                        if (typeof opts.onAdd === 'function') opts.onAdd(op.text, res.label);
                        input.focus();
                    });
                });
                pickEl.querySelector('.cap-medsearch-cancel').addEventListener('click', function () {
                    pickEl.hidden = true; pickEl.innerHTML = ''; input.focus();
                });
                const first = pickEl.querySelector('[data-o]');
                if (first) first.focus();
            });
        }
        renderRecent();
    }

    function suggestClass(text) { return M.classes(String(text || '')); }

    window.CAP_MED_SEARCH = { mount: mount, suggestClass: suggestClass };
}());
