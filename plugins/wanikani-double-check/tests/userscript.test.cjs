const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { JSDOM } = require('jsdom');

const script = readFileSync(join(__dirname, '../wanikani-double-check.user.js'), 'utf8');
const tick = (ms = 80) => new Promise(resolve => setTimeout(resolve, ms));
const OFF = 'is-disabled';
const NAMES = ['quiz-input', 'quiz-queue', 'additional-content', 'item-info', 'quiz-audio', 'quiz-statistics', 'quiz-progress', 'quiz-header'];
const QUIZ = `<a class="summary-button" href="/">Home</a>${NAMES.filter(name => name !== 'additional-content').map(name => `<div data-controller="${name}"></div>`).join('')}
<div id="additional-content" data-controller="additional-content"><ul><li class="additional-content__menu-item">Native</li></ul></div>`;
const RURA = { id: 1, type: 'Vocabulary', readings: [{ text: 'うら', reading: 'うら' }], meanings: [{ text: 'Backside' }] };

// Stands in for WaniKani. Controllers belong to elements, as in Stimulus, so new markup gets new ones.
function setup(t, { html = QUIZ, settings = {}, wkof = true, connected = true, before, path = '/subjects/review', slow = 10000 } = {}) {
    const dom = new JSDOM(html, { url: `https://www.wanikani.com${path}`, runScripts: 'outside-only' });
    t.after(() => dom.window.close());
    const w = dom.window, document = w.document, controllers = new Map(), commits = [], errors = [];
    w.console.error = (...args) => errors.push(args); w.console.warn = () => {}; w.console.log = () => {};
    const make = {
        'quiz-input'(element) {
            const inputTarget = element.appendChild(document.createElement('input')), inputContainerTarget = element.appendChild(document.createElement('div'));
            const proto = { submitAnswer() { commits.push(['native', inputTarget.value]); } };
            return Object.assign(Object.create(proto), { element, inputTarget, inputContainerTarget, exceptionTarget: document.createElement('p'), exceptionContainerTarget: document.createElement('p'),
                currentSubject: RURA, currentQuestionType: 'reading', inputChars: '', inputEnabled: true, shakes: 0, shakeForm() { this.shakes++; } });
        },
        'quiz-queue': () => ({ next: 0, submitAnswer(answer, results) { commits.push([answer, results.passed]); }, nextItem() { this.next++; } }),
        'additional-content': () => ({ toggleDisabledClass: OFF, close() {} }),
        'item-info': () => ({ disable() {}, toggleTarget: document.createElement('a'), showException() {} }),
        'quiz-audio': element => ({ disabledClass: OFF, playButtonTarget: document.createElement('a'), audioTarget: element.appendChild(document.createElement('audio')), connect() {}, disconnect() {} }),
        'quiz-statistics': () => ({ completeCountTarget: { innerText: '0' }, remainingCountTarget: { innerText: '5' }, percentCorrectTarget: {}, connect() {}, disconnect() {} }),
        'quiz-progress': () => ({ updateProgress() {} }),
        'quiz-header': () => ({}),
    };
    const app = { w, commits, errors, connected, quiz: name => w.Stimulus.getControllerForElementAndIdentifier(document.querySelector(`[data-controller="${name}"]`), name) };
    w.Stimulus = { controllers: [{ answerChecker: { evaluate: ({ response, item }) => item.readings.some(r => r.text === response) ? { action: 'pass', message: null } : { action: 'fail', message: { text: 'Need help?' } } } }],
        getControllerForElementAndIdentifier(element, name) {
            if (!element || !make[name] || !app.connected) return null;
            if (!controllers.has(element)) controllers.set(element, make[name](element));
            return controllers.get(element);
        } };
    w.importShim = async name => name === 'wanakana' ? { toKana: s => s, toHiragana: s => s } : { normalizeReadingResponse: s => s, questionTypeAndResponseMatch: () => true };
    w.dbManager = { getStudyMaterial: async () => ({ meaning_synonyms: [] }) };
    if (wkof) w.wkof = { settings: {}, include() {}, ready: async () => {}, Menu: { insert_script_link() {} }, Settings: { load: async (id, defaults) => { w.wkof.settings[id] = { ...defaults, delay_wrong: false, ...settings }; }, save() {} } };
    before?.(w);
    w.eval(script.replace('SLOW_MS = 10000', `SLOW_MS = ${slow}`));
    app.buttons = () => [...document.querySelectorAll('#option-retype')];
    app.usable = () => app.buttons().map(button => !button.querySelector('a').classList.contains(OFF));
    app.show = body => { document.body.innerHTML = body; };
    app.submit = () => app.quiz('quiz-input').submitAnswer({});
    app.answer = async text => { app.quiz('quiz-input').inputTarget.value = text; await app.submit(); };
    app.key = key => document.body.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true }));
    app.graded = () => app.quiz('quiz-input').inputContainerTarget.getAttribute('correct');
    app.notice = () => document.querySelector('#doublecheck-notice')?.textContent || '';
    return app;
}

test('an answer is held until confirmed, then submitted once', async t => {
    const app = setup(t); await tick();
    assert.deepEqual(app.usable(), [false]);
    await app.answer('うら');
    assert.equal(app.graded(), 'true');
    assert.deepEqual(app.usable(), [true]);
    assert.deepEqual(app.commits, []);
    await app.submit();
    assert.deepEqual(app.commits, [['うら', true]]);
    assert.equal(app.quiz('quiz-queue').next, 1);
    assert.deepEqual(app.usable(), [false]);
});

for (const [how, retype] of [['button', app => app.buttons()[0].click()], ['Escape', app => app.key('Escape')], ['Backspace', app => app.key('Backspace')]]) {
    test(`retyping with ${how} discards the mistake`, async t => {
        const app = setup(t); await tick();
        await app.answer('うう');
        retype(app);
        assert.equal(app.graded(), null);
        await app.answer('うら'); await app.submit();
        assert.deepEqual(app.commits, [['うら', true]]);
    });
}

test('installs in a quiz reached without a page load', async t => {
    const app = setup(t, { html: '<h1>Dashboard</h1>' }); await tick();
    assert.equal(app.buttons().length, 0);
    app.show(QUIZ); await tick();
    await app.answer('うら');
    assert.deepEqual(app.usable(), [true]);
    app.show('<h1>Dashboard</h1>'); await tick();
    assert.equal(app.w.document.querySelectorAll('[data-doublecheck]').length, 0);
});

test('a cached page with dead copies of the buttons ends up with one working set', async t => {
    const app = setup(t); await tick();
    const cached = app.w.document.body.innerHTML;
    app.show('<h1>Dashboard</h1>'); await tick();
    app.show(cached); await tick();
    await app.answer('うら');
    assert.deepEqual(app.usable(), [true]);
    assert.equal(app.w.document.querySelectorAll('.lightning-mode').length, 1);
    app.buttons()[0].click();
    assert.equal(app.graded(), null);
});

test('repeated page-load events neither duplicate buttons nor lose a pending answer', async t => {
    const app = setup(t); await tick();
    await app.answer('うら');
    for (let i = 0; i < 3; i++) app.w.document.dispatchEvent(new app.w.Event('turbo:load', { bubbles: true }));
    await tick();
    assert.deepEqual(app.usable(), [true]);
    app.key('Escape');
    assert.equal(app.graded(), null);
});

test('buttons come back enabled when WaniKani redraws the bar mid-answer', async t => {
    const app = setup(t); await tick();
    await app.answer('うら');
    app.w.document.querySelector('#additional-content ul').innerHTML = '<li class="additional-content__menu-item">Native</li>'; await tick(350);
    assert.deepEqual(app.usable(), [true]);
});

test('answering while the buttons are missing still works, and they catch up', async t => {
    const app = setup(t); await tick();
    app.buttons()[0].parentElement.innerHTML = '<li class="additional-content__menu-item">Native</li>';
    await app.answer('うら');
    assert.equal(app.graded(), 'true');
    await tick(350);
    assert.deepEqual(app.usable(), [true]);
});

test('a script that keeps removing the buttons cannot freeze the page', async t => {
    const app = setup(t); await tick();
    let removed = 0;
    new app.w.MutationObserver(() => { for (const button of app.buttons()) { removed++; button.remove(); } }).observe(app.w.document.body, { childList: true, subtree: true });
    app.buttons()[0].remove(); await tick(600);
    assert.ok(removed >= 1 && removed <= 3, `redrawn ${removed} times`);
});

test('waits for controllers that connect late, and ignores Turbo previews', async t => {
    const app = setup(t, { connected: false }); await tick();
    assert.equal(app.buttons().length, 0);
    app.w.document.documentElement.setAttribute('data-turbo-preview', '');
    app.connected = true; await tick();
    assert.equal(app.buttons().length, 0);
    app.w.document.documentElement.removeAttribute('data-turbo-preview'); await tick();
    assert.equal(app.buttons().length, 1);
});

test('says what is missing if it cannot attach, and recovers', async t => {
    const app = setup(t, { slow: 60, html: QUIZ.replace('data-controller="quiz-statistics"', 'id="later"') }); await tick(200);
    assert.match(app.notice(), /could not attach/);
    assert.match(app.errors[0][0], /Still waiting for: quiz-statistics$/);
    app.w.document.querySelector('#later').dataset.controller = 'quiz-statistics'; await tick(1100);
    assert.equal(app.notice(), '');
    assert.equal(app.buttons().length, 1);
});

test('stays out of lesson quizzes without a notice', async t => {
    const app = setup(t, { path: '/subject-lessons/123/quiz?queue=1-2-3', slow: 60 }); await tick(250);
    assert.equal(app.buttons().length, 0);
    assert.equal(app.notice(), '');
    app.submit();
    assert.equal(app.commits[0][0], 'native');
});

test('going from reviews to a lesson quiz removes everything it added', async t => {
    const app = setup(t); await tick();
    app.w.history.pushState(null, '', '/subject-lessons/123/quiz');
    app.show(QUIZ); await tick();
    assert.equal(app.w.document.querySelectorAll('[data-doublecheck]').length, 0);
    app.submit();
    assert.equal(app.commits[0][0], 'native');
});

test('installs in reviews when the URL changes only after the page does', async t => {
    const app = setup(t, { path: '/subject-lessons/123/quiz', html: '<h1>Done</h1>' }); await tick();
    app.show(QUIZ); await tick();
    assert.equal(app.buttons().length, 0);
    app.w.history.replaceState(null, '', '/subjects/review');
    app.w.document.dispatchEvent(new app.w.Event('turbo:load', { bubbles: true })); await tick();
    assert.equal(app.buttons().length, 1);
});

test('a helper module that cannot be imported is retried slowly, not in a loop', async t => {
    let attempts = 0;
    const app = setup(t, { slow: 60, before: w => { w.importShim = async () => { if (++attempts > 1000) return new Promise(() => {}); throw new Error('renamed'); }; } }); await tick(300);
    assert.ok(attempts > 1 && attempts < 30, `${attempts} attempts`);
    assert.match(app.errors[0][0], /answer helpers/);
    assert.equal(app.errors[0][1].message, 'renamed');
});

test('a quick second Enter is not applied to the next question', async t => {
    const app = setup(t, { settings: { lightning_enabled: true } }); await tick();
    app.w.dbManager.getStudyMaterial = async () => { await tick(20); return { meaning_synonyms: [] }; };
    await Promise.all([app.answer('うら'), app.submit()]); await tick();
    assert.deepEqual(app.commits, [['うら', true]]);
    assert.equal(app.quiz('quiz-queue').next, 1);
});

test('the last answer cannot be submitted twice while the session ends', async t => {
    const app = setup(t); await tick();
    app.w.eval(`Stimulus.getControllerForElementAndIdentifier(document.querySelector('[data-controller="quiz-statistics"]'), 'quiz-statistics').remainingCountTarget.innerText = '1'`);
    app.quiz('quiz-input').currentSubject = { ...RURA, type: 'KanaVocabulary', characters: 'うら' };
    const input = app.quiz('quiz-input');
    input.currentQuestionType = 'meaning'; // Kana vocabulary has only a meaning, so this completes the subject.
    await app.answer('うら'); await app.submit(); await app.submit(); app.key('Escape'); await app.submit();
    assert.equal(app.commits.length, 1);
    await tick(600);
    assert.equal(app.quiz('quiz-queue').next, 1);
});

test('retyping works without Open Framework', async t => {
    const app = setup(t, { wkof: false }); await tick();
    await app.answer('うら');
    assert.deepEqual(app.usable(), [true]);
});

test('if a WaniKani call fails, the quiz falls back to native behavior and nothing is submitted for you', async t => {
    const app = setup(t); await tick();
    app.w.dbManager.getStudyMaterial = async () => { throw new Error('changed'); };
    await app.answer('うら'); await tick();
    assert.deepEqual(app.commits, []);
    assert.equal(app.quiz('quiz-input').inputEnabled, true);
    assert.match(app.notice(), /was not submitted/);
    assert.equal(app.buttons().length, 0);
    app.submit();
    assert.deepEqual(app.commits, [['native', 'うら']]);
});

test('stands by, visibly, when the original script is also enabled', async t => {
    const app = setup(t, { before: w => { w.doublecheck = {}; } }); await tick();
    assert.equal(app.buttons().length, 0);
    assert.match(app.notice(), /Another copy/);
    app.submit();
    assert.equal(app.commits[0][0], 'native');
});
