const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { JSDOM } = require('jsdom');

const script = readFileSync(join(__dirname, '../wanikani-allowed-answers.user.js'), 'utf8');
const aux = (type, ...meanings) => meanings.map(meaning => ({ type, meaning }));
const subject = (id, object, slug, meanings, auxiliary_meanings) => ({ id, object, data: { slug, meanings: meanings.map(meaning => ({ meaning })), auxiliary_meanings } });
const items = [
    subject(1, 'kanji', '裏', ['Backside'], aux('whitelist', 'Kanji only')),
    subject(2, 'vocabulary', '裏', ['Backside'], aux('whitelist', 'Reverse side')),
    subject(3, 'vocabulary', '裏切り', ['Betrayal', 'Treachery'],
        [...aux('whitelist', 'Backstabbing', 'treachery', 'Disloyalty', 'disloyalty'), ...aux('blacklist', 'Loyalty')]),
    subject(4, 'vocabulary', '学校', ['School'], aux('blacklist', 'University')),
    subject(5, 'radical', 'ground', ['Ground'], aux('whitelist', 'Floor')),
    subject(6, 'kana_vocabulary', 'おやつ', ['Snack'], aux('whitelist', 'Treat')),
];
const row = (name, title, text) => `<div class="subject-subsection" data-name="${name}"><h3 class="subject-subsection__subtitle">${title}</h3><div class="subject-subsection__content">${text}</div></div>`;
const section = ({ alternative = 'Treachery', type = 'noun', noteId } = {}) => `<wk-collapsible-section data-name="meaning"><div class="subject-subsection--stacked">
${row('primaryMeaning', 'Primary', 'Betrayal')}${alternative ? row('alternativeMeanings', 'Alternative', alternative) : ''}${type ? row('partsOfSpeech', 'Word Type', type) : ''}</div>
${noteId ? `<div data-controller="note" data-note-item-id-value="${noteId}"></div>` : ''}</wk-collapsible-section>`;
const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

function setup(t, { path = '/vocabulary/裏切り', html = section(), get_items = async () => items, wkof = true } = {}) {
    const dom = new JSDOM(html, { url: 'https://www.wanikani.com' + path, runScripts: 'outside-only' });
    t.after(() => dom.window.close());
    const w = dom.window;
    w.console.error = () => {};
    const framework = { include() {}, ready: async () => {}, ItemData: { get_items } };
    if (wkof) w.wkof = framework;
    w.eval(script);
    const rows = () => [...w.document.querySelectorAll('[data-wk-allowed-answers]')];
    return { w, framework, rows, go: (url, body) => { w.history.pushState({}, '', url); w.document.body.innerHTML = body; } };
}
const text = node => node.querySelector('.subject-subsection__content').textContent;

test('item page lists only hidden allowed meanings, after Alternative, without repeats', async t => {
    const app = setup(t); await tick();
    assert.equal(app.rows().length, 1);
    const [added] = app.rows();
    assert.equal(added.querySelector('h3').textContent, 'Allowed');
    assert.equal(text(added), 'Backstabbing, Disloyalty');
    assert.equal(added.previousElementSibling.dataset.name, 'alternativeMeanings');
    assert.equal(added.nextElementSibling.dataset.name, 'partsOfSpeech');
    assert.equal(text(app.w.document.querySelector('[data-name="alternativeMeanings"]')), 'Treachery');
});

test('items without allowed answers get no row', async t => {
    const app = setup(t, { path: '/vocabulary/学校' }); await tick();
    assert.equal(app.rows().length, 0);
});

for (const [path, expected] of [['/kanji/裏', 'Kanji only'], ['/vocabulary/裏', 'Reverse side'], ['/radicals/ground', 'Floor'], ['/vocabulary/おやつ', 'Treat']]) {
    test(`${path} resolves by type and slug, without an Alternative row`, async t => {
        const app = setup(t, { path, html: section({ alternative: '', type: '' }) }); await tick();
        assert.equal(text(app.rows()[0]), expected);
        assert.equal(app.rows()[0].previousElementSibling.dataset.name, 'primaryMeaning');
    });
}

test('navigation replaces the row and never duplicates it, including cached pages', async t => {
    const app = setup(t); await tick();
    const cached = app.w.document.body.innerHTML;
    app.go('/vocabulary/裏', section()); await tick();
    assert.deepEqual(app.rows().map(text), ['Reverse side']);
    app.go('/vocabulary/学校', section()); await tick();
    assert.equal(app.rows().length, 0);
    app.go('/vocabulary/裏切り', cached); await tick();
    assert.deepEqual(app.rows().map(text), ['Backstabbing, Disloyalty']);
    app.go('/vocabulary/裏', cached); await tick();
    assert.deepEqual(app.rows().map(text), ['Reverse side']);
    app.go('/dashboard', ''); await tick();
    assert.equal(app.rows().length, 0);
});

test('review rows stay inside the Meaning section and follow the rendered item', async t => {
    const app = setup(t, { path: '/subjects/review', html: '<div id="info"></div>' }); await tick();
    assert.equal(app.rows().length, 0);
    const info = app.w.document.getElementById('info');
    info.innerHTML = section({ noteId: 3 }); await tick();
    assert.equal(text(app.rows()[0]), 'Backstabbing, Disloyalty');
    assert.ok(app.rows()[0].closest('wk-collapsible-section[data-name="meaning"]'));
    info.querySelector('[data-note-item-id-value]').dataset.noteItemIdValue = '2'; await tick();
    assert.deepEqual(app.rows().map(text), ['Reverse side']);
    info.innerHTML = section({ noteId: 4 }); await tick();
    assert.equal(app.rows().length, 0);
    info.innerHTML = section(); await tick(); // No ID: never guess during a review.
    assert.equal(app.rows().length, 0);
});

const slide = titles => `<div class="character-header--vocabulary"><span class="character-header__characters">裏切り</span></div><div id="meaning"><div class="subject-slide__sections">${titles.map(title => `<section class="subject-section"><h2 class="subject-section__title"><span class="subject-section__title-text">${title}</span></h2></section>`).join('')}</div></div>`;
const order = app => [...app.w.document.querySelector('.subject-slide__sections').children].map(node => node.querySelector('h2').textContent.trim());

test('lessons add a section after User Synonyms, or last when there is none', async t => {
    const app = setup(t, { path: '/subject-lessons/1-2/3', html: slide(['Other Meanings', 'Word Type', 'Meaning Notes', 'User Synonyms']) }); await tick();
    assert.deepEqual(order(app), ['Other Meanings', 'Word Type', 'Meaning Notes', 'User Synonyms', 'Allowed']);
    assert.match(app.rows()[0].textContent, /Backstabbing, Disloyalty/);
    app.go('/subject-lessons/1-2/2', slide(['Word Type'])); await tick();
    assert.deepEqual(order(app), ['Word Type', 'Allowed']);
    assert.match(app.rows()[0].textContent, /Reverse side/);
});

const generatedNotes = readFileSync(join(__dirname, '../../wanikani-generated-notes/wanikani-generated-notes.user.js'), 'utf8');
for (const notesFirst of [true, false]) {
    test(`lessons place Allowed before Generated Notes when notes load ${notesFirst ? 'first' : 'second'}`, async t => {
        let finish;
        const app = setup(t, { path: '/subject-lessons/1-2/3#meaning', html: slide(['Other Meanings', 'User Synonyms']), get_items: () => new Promise(resolve => { finish = resolve; }) });
        await tick();
        const loadNotes = async () => {
            Object.assign(app.w, { GM_getValue: (_key, fallback) => fallback, GM_setValue() {}, GM_xmlhttpRequest() {} });
            app.w.eval(generatedNotes); await tick();
        };
        if (notesFirst) await loadNotes();
        finish(items); await tick();
        if (!notesFirst) await loadNotes();
        assert.deepEqual(order(app), ['Other Meanings', 'User Synonyms', 'Allowed', 'Generated Notes']);
    });
}

test('content rendered before items finish loading is filled in afterwards', async t => {
    let finish;
    const app = setup(t, { get_items: () => new Promise(resolve => { finish = resolve; }) }); await tick();
    assert.equal(app.rows().length, 0);
    finish(items); await tick();
    assert.equal(app.rows().length, 1);
});

test('a framework that starts late still works', async t => {
    const app = setup(t, { wkof: false }); await tick();
    app.w.wkof = app.framework; await tick(150);
    assert.equal(app.rows().length, 1);
});

test('load failures are shown instead of looking like an item with no allowed answers', async t => {
    const app = setup(t, { get_items: async () => { throw new Error('API down'); } }); await tick();
    assert.equal(text(app.rows()[0]), 'Unavailable: API down');
});

test('the script settles instead of reacting to its own changes', async t => {
    const app = setup(t); await tick();
    let changes = 0;
    const observer = new app.w.MutationObserver(records => { changes += records.length; });
    observer.observe(app.w.document, { childList: true, subtree: true });
    app.w.document.body.append(app.w.document.createElement('p')); await tick(60);
    assert.equal(changes, 1);
});
