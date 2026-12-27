// ==UserScript==
// @name         WaniKani Allowed Answers
// @namespace    https://github.com/vbomedeiros/tampermonkey-plugins
// @version      1.0.1
// @description  Show the hidden meanings WaniKani accepts, on item pages, lessons, and reviews
// @author       Victor Medeiros
// @match        https://www.wanikani.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=wanikani.com
// @grant        none
// @license      MIT
// @updateURL    https://raw.githubusercontent.com/vbomedeiros/tampermonkey-plugins/main/plugins/wanikani-allowed-answers/wanikani-allowed-answers.user.js
// @downloadURL  https://raw.githubusercontent.com/vbomedeiros/tampermonkey-plugins/main/plugins/wanikani-allowed-answers/wanikani-allowed-answers.user.js
// ==/UserScript==

(function () {
    'use strict';

    const MARK = 'data-wk-allowed-answers';
    const TITLE = 'Allowed';
    const PAGE_TYPES = { radicals: ['radical'], kanji: ['kanji'], vocabulary: ['vocabulary', 'kana_vocabulary'] };
    let subjects = null; // Map of subject ID to WaniKani API subject, once loaded.
    let problem = '';

    // Open Framework caches subjects in IndexedDB and only downloads changes.
    async function load() {
        for (let tries = 0; !window.wkof && tries < 50; tries++) await new Promise(resolve => setTimeout(resolve, 100));
        try {
            if (!window.wkof) throw new Error('WaniKani Open Framework is not installed or not enabled.');
            window.wkof.include('ItemData');
            await window.wkof.ready('ItemData');
            const items = await window.wkof.ItemData.get_items('subjects');
            subjects = new Map(items.map(item => [item.id, item]));
        } catch (error) {
            problem = `Unavailable: ${error?.message || error || 'could not load WaniKani items.'}`;
            console.error('[WaniKani Allowed Answers]', error);
        }
        schedule();
    }

    function allowedText(subject) {
        const key = text => text.trim().toLowerCase();
        const seen = new Set((subject.data.meanings || []).map(entry => key(entry.meaning)));
        const allowed = [];
        for (const { type, meaning } of subject.data.auxiliary_meanings || []) {
            if (type !== 'whitelist' || seen.has(key(meaning))) continue;
            seen.add(key(meaning));
            allowed.push(meaning);
        }
        return allowed.join(', ');
    }

    function subjectFromItemUrl() {
        const [, page, encoded] = location.pathname.match(/^\/(radicals|kanji|vocabulary)\/([^/]+)\/?$/) || [];
        if (!page) return null;
        let slug;
        try { slug = decodeURIComponent(encoded).normalize('NFC'); } catch { return null; }
        for (const subject of subjects.values()) {
            if (PAGE_TYPES[page].includes(subject.object) && subject.data.slug.normalize('NFC') === slug) return subject;
        }
        return null;
    }

    // Item pages, reviews, lesson quizzes, and extra study share this markup.
    // Rows live inside WaniKani's Meaning section, so they stay hidden whenever it is.
    function sectionTargets() {
        return [...document.querySelectorAll('[data-name="primaryMeaning"]')].map(primary => {
            const section = primary.closest('[data-name="meaning"], wk-collapsible-section, .subject-section') || primary.parentElement;
            const alternative = section.querySelector('[data-name="alternativeMeanings"]');
            return {
                container: section,
                // The rendered item can differ from the current question, so trust its own ID.
                subject() {
                    const id = section.querySelector('[data-note-item-id-value]')?.dataset.noteItemIdValue;
                    return id ? subjects.get(Number(id)) : subjectFromItemUrl();
                },
                insert(text) {
                    // Copy a native row so that WaniKani's current styling applies.
                    const row = (alternative || section.querySelector('[data-name="partsOfSpeech"]') || primary).cloneNode(true);
                    row.dataset.name = 'allowedAnswers';
                    for (const node of [row, ...row.querySelectorAll('[id]')]) node.removeAttribute('id');
                    const title = row.querySelector('h1, h2, h3, h4');
                    const content = row.querySelector('.subject-subsection__content') || title?.nextElementSibling;
                    if (!title || !content) return null;
                    title.textContent = TITLE;
                    content.textContent = text;
                    if (!alternative) title.style.fontWeight = content.style.fontWeight = 'normal';
                    (alternative || primary).after(row);
                    return row;
                },
            };
        });
    }

    function lessonTargets() {
        const id = location.pathname.match(/^\/subject-lessons\/[^/]+\/(\d+)\/?$/)?.[1];
        const container = id && document.querySelector('#meaning .subject-slide__sections');
        if (!container) return [];
        return [{
            container,
            subject: () => subjects.get(Number(id)),
            insert(text) {
                const row = element('section', 'subject-section');
                const title = element('h2', 'subject-section__title');
                title.append(element('span', 'subject-section__title-text', TITLE));
                const content = element('section', 'subject-section__content');
                content.append(element('p', 'subject-section__text', text));
                row.append(title, content);
                const synonyms = [...container.children].find(section =>
                    [...section.querySelectorAll('.subject-section__title-text')].some(node => node.textContent.trim() === 'User Synonyms'));
                // Generated Notes, a separate script, may already have added its panel.
                const notes = container.querySelector(':scope > #wk-generated-notes');
                if (synonyms) synonyms.after(row); else if (notes) notes.before(row); else container.append(row);
                return row;
            },
        }];
    }

    function element(tag, className, text = '') {
        const node = document.createElement(tag);
        node.className = className;
        node.textContent = text;
        return node;
    }

    // Safe to run after any page change: correct rows are left untouched.
    function reconcile() {
        if (!window.document || (!subjects && !problem)) return;
        const current = new Set();
        for (const target of [...sectionTargets(), ...lessonTargets()]) {
            const subject = subjects && target.subject();
            const text = subjects ? subject && allowedText(subject) : problem;
            if (!text) continue;
            const key = `${subject?.id || ''}:${text}`;
            let row = target.container.querySelector(`[${MARK}]`);
            if (row?.getAttribute(MARK) !== key) {
                row?.remove();
                row = target.insert(text);
                row?.setAttribute(MARK, key);
            }
            if (row) current.add(row);
        }
        for (const row of document.querySelectorAll(`[${MARK}]`)) if (!current.has(row)) row.remove();
    }

    let scheduled = false;
    function schedule() {
        if (scheduled) return;
        scheduled = true;
        queueMicrotask(() => { scheduled = false; reconcile(); });
    }

    // WaniKani replaces content through Turbo and asynchronous rendering, so watch
    // the document rather than depend on particular navigation events.
    new MutationObserver(schedule).observe(document.documentElement, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['data-note-item-id-value'],
    });
    window.addEventListener('popstate', schedule);
    load();
})();
