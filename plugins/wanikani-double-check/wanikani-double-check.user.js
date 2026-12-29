// ==UserScript==
// @name         WaniKani Double-Check (vbomedeiros)
// @namespace    https://github.com/vbomedeiros/tampermonkey-plugins
// @version      1.0.1
// @description  Retype or re-mark answers in reviews and extra study. Double-Check 3.2.10 with a rewritten install that survives in-app navigation.
// @author       Robin Findley (original), Victor Medeiros (this version)
// @match        https://www.wanikani.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=wanikani.com
// @run-at       document-end
// @grant        none
// @copyright    2017-2026, Robin Findley
// @license      MIT; http://opensource.org/licenses/MIT
// @updateURL    https://raw.githubusercontent.com/vbomedeiros/tampermonkey-plugins/main/plugins/wanikani-double-check/wanikani-double-check.user.js
// @downloadURL  https://raw.githubusercontent.com/vbomedeiros/tampermonkey-plugins/main/plugins/wanikani-double-check/wanikani-double-check.user.js
// ==/UserScript==

// Based on Wanikani Double-Check 3.2.10 by Robin Findley (MIT):
//   https://greasyfork.org/en/scripts/35063-wanikani-double-check
// Disable that script while this one is enabled. Settings are shared with it.

// HOTKEYS:
//   "+"      - Marks answer as 'correct'.
//   "-"      - Marks answer as 'incorrect'.
//   "Escape" or "Backspace" - Resets question, allowing you to retype.

// SEE SETTINGS BELOW.

(function() {
    'use strict';

    /* global wkof, Stimulus, importShim */

    const script_name = 'Double-Check';
    const MARK = 'data-doublecheck'; // On every node we add, so that copies can be found and removed.
    const REQUIRED = ['quiz-input', 'quiz-queue', 'additional-content', 'item-info', 'quiz-audio', 'quiz-statistics', 'quiz-progress', 'quiz-header'];
    const RETRY_MS = 50;
    const REDRAW_MS = 250; // Never redraw more often, in case another script fights over the buttons.
    const SLOW_MS = 10000; // Tell the user if we still can't attach after this long.

    const other_copy = window.doublecheck;
    const gobj = window.doublecheck = {};

    const defaults = {
        allow_retyping: true,
        allow_change_correct: false,
        show_corrected_answer: false,
        allow_change_incorrect: false,
        typo_action: 'ignore',
        wrong_answer_type_action: 'warn',
        wrong_number_n_action: 'warn',
        small_kana_action: 'warn',
        kanji_reading_for_vocab_action: 'warn',
        kanji_meaning_for_vocab_action: 'warn',
        delay_wrong: true,
        delay_multi_meaning: false,
        delay_slightly_off: false,
        delay_period: 1.5,
        warn_burn: 'never',
        burn_delay_period: 1.5,
        show_lightning_button: true,
        lightning_enabled: false,
        srs_msg_period: 1.2,
        autoinfo_correct: false,
        autoinfo_incorrect: false,
        autoinfo_multi_meaning: false,
        autoinfo_slightly_off: false,
        show_retype_button: true,
        show_change_button: true
    };

    let settings = Object.assign({}, defaults); // Used until Open Framework loads the saved ones.
    let quiz_input, quiz_queue, additional_content, item_info, quiz_audio, quiz_stats, quiz_progress, quiz_header, last_answers, response_helpers, wanakana;
    let answer_checker, answer_check, subject_stats, subject_stats_cache, session_stats;
    let ignore_submit, evaluating, committed, state, delay_timer, end_of_session_delay;
    let subject, synonyms, accepted_meanings, accepted_readings, srs_mgr;
    let qtype, new_answer_check, first_answer_check;

    //========================================================================
    // Lifecycle
    //
    // WaniKani changes pages without reloading, may show a cached copy of a page
    // (with our buttons in it, but dead), and connects its controllers whenever they
    // finish loading. So don't count page-load events: compare what is installed
    // with what is on the page, and fix the difference. Safe to run at any time.
    //========================================================================
    let hooks;             // AbortController for the current quiz's listeners.
    let our_nodes = [];    // Everything we added to the current page.
    let blocked;           // Quiz element where we failed, and so left WaniKani alone.
    let menu_ready = false;
    let retry_timer, waiting_since, warned, importing, import_error, last_render;

    // The quiz on this page, if it is one we handle.
    function find_quiz_element() {
        // Lesson quizzes lack the score counters we rely on, and mistakes there are not recorded anyway.
        // Not an @exclude: from a lesson you can reach reviews without a page load, and we must be there.
        if (location.pathname.startsWith('/subject-lessons/')) return;
        // A cached copy, shown while the real page loads.
        if (document.documentElement.hasAttribute('data-turbo-preview')) return;
        const element = document.querySelector('[data-controller~="quiz-input"]');
        if (element !== blocked) return element;
    }

    function reconcile() {
        clearTimeout(retry_timer);
        if (!window.document) return;
        const element = find_quiz_element();
        const quiz = element && window.Stimulus && get_controller('quiz-input');
        if (quiz_input && quiz !== quiz_input) detach();
        if (!element) {
            waiting_since = undefined;
            return;
        }
        if (other_copy || window.doublecheck !== gobj) {
            detach();
            blocked = element;
            notice('Another copy of Double-Check is enabled, so this one is standing by. Disable the old one in Tampermonkey, then reload.');
            return;
        }
        if (!quiz_input) {
            if (!ready()) return wait();
            attach(quiz);
        }
        const intact = our_nodes.length && our_nodes.every(node => node.isConnected);
        if (intact && document.querySelectorAll(`[${MARK}]`).length === our_nodes.length) return;
        const too_soon = last_render + REDRAW_MS - Date.now();
        if (too_soon > 0) retry_timer = setTimeout(reconcile, too_soon); else render();
    }

    function missing_parts() {
        const missing = window.Stimulus ? REQUIRED.filter(name => !get_controller(name)) : ['Stimulus'];
        if (!response_helpers || !wanakana) missing.push('answer helpers');
        return missing;
    }

    function ready() {
        if (!response_helpers || !wanakana) import_helpers();
        return !missing_parts().length;
    }

    // Controllers can connect without changing the page, so look again soon.
    function wait() {
        waiting_since = waiting_since || Date.now();
        const slow = Date.now() - waiting_since > SLOW_MS;
        if (slow && !warned) {
            warned = true;
            console.error(`[${script_name}] Still waiting for: ${missing_parts().join(', ')}`, import_error || '');
            notice('Double-Check could not attach to this quiz yet, so answers cannot be undone. Details are in the console.');
        }
        retry_timer = setTimeout(reconcile, slow ? 1000 : RETRY_MS);
    }

    async function import_helpers() {
        if (importing) return;
        importing = true;
        try {
            [response_helpers, wanakana] = await Promise.all([
                importShim('lib/answer_checker/utils/response_helpers'),
                importShim('wanakana'),
            ]);
            schedule();
        } catch (err) {
            import_error = err; // wait() retries at its own pace. Retrying from here could freeze the page.
        }
        importing = false;
    }

    function attach(quiz) {
        if (warned) document.querySelector('#doublecheck-notice')?.remove();
        waiting_since = warned = undefined;
        quiz_input = quiz;
        last_render = 0;
        additional_content = get_controller('additional-content');
        answer_checker = undefined;
        subject_stats_cache = new Map();
        session_stats = {};
        state = 'first_submit';
        ignore_submit = evaluating = committed = false;
        hooks = new AbortController();
        document.body.addEventListener('keypress', handle_rightwrong_hotkey, {signal: hooks.signal});
        document.body.addEventListener('keydown', handle_retype_hotkey, {signal: hooks.signal});
        quiz_input.submitAnswer = submit_handler;
    }

    function detach() {
        if (!quiz_input) return;
        hooks.abort();
        clear_delay();
        if (quiz_input.submitAnswer === submit_handler) delete quiz_input.submitAnswer; // Uncovers WaniKani's own.
        quiz_input = undefined;
        remove_ui();
    }

    function remove_ui() {
        for (const node of document.querySelectorAll(`[${MARK}], #doublecheck_script_link`)) node.remove();
        our_nodes = [];
    }

    let scheduled = false;
    function schedule() {
        if (scheduled) return;
        scheduled = true;
        queueMicrotask(() => { scheduled = false; reconcile(); });
    }

    // Undo needs WaniKani's cooperation in many places. If one changes, step aside
    // for this quiz instead of leaving it stuck.
    async function submit_handler(e) {
        const quiz = quiz_input;
        try {
            return await new_submit_handler(e);
        } catch (err) {
            console.error(`[${script_name}]`, err);
            if (quiz !== quiz_input) return; // The quiz was replaced while we were working.
            blocked = quiz.element;
            detach();
            if (committed) {
                notice('Double-Check hit an error after submitting this answer. Reload the page to continue safely.');
            } else {
                quiz.inputContainerTarget.removeAttribute('correct');
                quiz.inputEnabled = true;
                notice('Double-Check hit an error and turned itself off for this quiz. Your answer was not submitted: press Enter to submit it without undo, or reload to try again.');
            }
        }
    }

    function notice(text) {
        document.querySelector('#doublecheck-notice')?.remove();
        const bar = document.createElement('div');
        bar.id = 'doublecheck-notice';
        bar.setAttribute('role', 'status');
        bar.title = 'Click to dismiss';
        bar.textContent = text;
        bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:1000;padding:12px;background:#333;color:#fff;text-align:center;cursor:pointer';
        bar.addEventListener('click', () => bar.remove());
        document.body.append(bar);
    }

    // Open Framework only provides the settings, so retyping must not depend on it.
    async function load_settings() {
        for (let tries = 0; !window.wkof && tries < 50; tries++) await new Promise(resolve => setTimeout(resolve, 100));
        if (!window.wkof) return console.warn(`[${script_name}] Wanikani Open Framework not found. Using default settings.`);
        try {
            wkof.include('Menu,Settings');
            await wkof.ready('Menu,Settings');
            await wkof.Settings.load('doublecheck', defaults);
            settings = wkof.settings.doublecheck;
            menu_ready = true;
            if (quiz_input) render();
        } catch (err) {
            console.warn(`[${script_name}] Could not load settings. Using defaults.`, err);
        }
    }

    //------------------------------------------------------------------------
    // open_settings() - Open the Settings dialog.
    //------------------------------------------------------------------------
    function open_settings() {
        let dialog = new wkof.Settings({
            script_id: 'doublecheck',
            title: 'Double-Check Settings',
            on_save: update_ui,
            pre_open: settings_preopen,
            content: {
                tabAnswers: {type:'page',label:'Answers',content:{
                    grpChangeAnswers: {type:'group',label:'Change Answer',content:{
                        allow_retyping: {type:'checkbox',label:'Allow retyping answer',default:true,hover_tip:'When enabled, you can retype your answer by pressing Escape or Backspace.',on_change:retype_setting_changed},
                        allow_change_incorrect: {type:'checkbox',label:'Allow changing to "incorrect"',default:true,hover_tip:'When enabled, you can change your answer\nto "incorrect" by pressing the "-" key.',on_change:change_setting_changed},
                        allow_change_correct: {type:'checkbox',label:'Allow changing to "correct"',default:true,hover_tip:'When enabled, you can change your answer\nto "correct" by pressing the "+" key.',on_change:change_setting_changed},
                        show_corrected_answer: {type:'checkbox',label:'Show corrected answer',default:false,hover_tip:'When enabled, pressing \'+\' to correct your answer puts the\ncorrected answer in the input field. Pressing \'+\' multiple\ntimes cycles through all acceptable answers.'},
                    }},
                    grpAnswerButtons: {type:'group',label:'Button Visibility',content:{
                        show_retype_button: {type:'checkbox',label:'Show "Retype" button',default:true,hover_tip:'When enabled, the Retype button is visible (when retyping is allowed).'},
                        show_change_button: {type:'checkbox',label:'Show "Mark Right/Wrong"',default:true,hover_tip:'When enabled, the Mark Right / Mark Wrong button is visible (when changing answer is allowed).'},
                    }},
                }},
                tabMistakeDelay: {type:'page',label:'Mistakes',content:{
                    grpCarelessMistakes: {type:'group',label:'Mistake Handling',content:{
                        typo_action: {type:'dropdown',label:'Typos in meaning',default:'ignore',content:{ignore:'Ignore',warn:'Warn/shake',wrong:'Mark wrong'},hover_tip:'Choose an action to take when meaning contains typos.'},
                        wrong_answer_type_action: {type:'dropdown',label:'Wrong answer type',default:'warn',content:{warn:'Warn/shake',wrong:'Mark wrong'},hover_tip:'Choose an action to take when reading was entered instead of meaning, or vice versa.'},
                        wrong_number_n_action: {type:'dropdown',label:'Wrong number of n\'s',default:'warn',content:{warn:'Warn/shake',wrong:'Mark wrong'},hover_tip:'Choose an action to take when you type the wrong number of n\'s in certain reading questions.'},
                        small_kana_action: {type:'dropdown',label:'Big kana instead of small',default:'warn',content:{warn:'Warn/shake',wrong:'Mark wrong'},hover_tip:'Choose an action to take when you type a big kana instead of small (e.g. ゆ instead of ゅ).'},
                        kanji_reading_for_vocab_action: {type:'dropdown',label:'Kanji reading instead of vocab',default:'warn',content:{warn:'Warn/shake',wrong:'Mark wrong'},hover_tip:'Choose an action to take when the reading of a kanji is entered for a single character vocab word instead of the correct vocab reading.'},
                        kanji_meaning_for_vocab_action: {type:'dropdown',label:'Kanji meaning instead of vocab',default:'warn',content:{warn:'Warn/shake',wrong:'Mark wrong'},hover_tip:'Choose an action to take when the meaning of a kanji is entered for a single character vocab word instead of the correct vocab meaning.'},
                    }},
                    grpDelay: {type:'group',label:'Mistake Delay',content:{
                        delay_wrong: {type:'checkbox',label:'Delay when wrong',default:true,refresh_on_change:true,hover_tip:'If your answer is wrong, you cannot advance\nto the next question for at least N seconds.'},
                        delay_multi_meaning: {type:'checkbox',label:'Delay when multiple meanings',default:false,hover_tip:'If the item has multiple meanings, you cannot advance\nto the next question for at least N seconds.'},
                        delay_slightly_off: {type:'checkbox',label:'Delay when answer has typos',default:false,hover_tip:'If your answer contains typos, you cannot advance\nto the next question for at least N seconds.'},
                        delay_period: {type:'number',label:'Delay period (in seconds)',default:1.5,hover_tip:'Number of seconds to delay before allowing\nyou to advance to the next question.'},
                    }},
                }},
                tabBurnReviews: {type:'page',label:'Burn Reviews',content:{
                    grpBurnReviews: {type:'group',label:'Burn Reviews',content:{
                        warn_burn: {type:'dropdown',label:'Warn before burning',default:'never',content:{never:'Never',cheated:'If you changed answer',always:'Always'},hover_tip:'Choose when to warn before burning an item.'},
                        burn_delay_period: {type:'number',label:'Delay after warning (in seconds)',default:1.5,hover_tip:'Number of seconds to delay before allowing\nyou to advance to the next question after seeing a burn warning.'},
                    }},
                }},
                tabLightning: {type:'page',label:'Lightning',content:{
                    grpLightning: {type:'group',label:'Lightning Mode',content:{
                        show_lightning_button: {type:'checkbox',label:'Show "Lightning Mode" button',default:true,hover_tip:'Show the "Lightning Mode" toggle\nbutton on the review screen.'},
                        lightning_enabled: {type:'checkbox',label:'Enable "Lightning Mode"',default:true,refresh_on_change:true,hover_tip:'Enable "Lightning Mode", which automatically advances to\nthe next question if you answer correctly.'},
                        srs_msg_period: {type:'number',label:'SRS popup time (in seconds)',default:1.2,min:0,hover_tip:'How long to show SRS up/down popup when in lightning mode.  (0 = don\'t show)'},
                    }},
                }},
                tabAutoInfo: {type:'page',label:'Item Info',content:{
                    grpAutoInfo: {type:'group',label:'Show Item Info',content:{
                        autoinfo_correct: {type:'checkbox',label:'After correct answer',default:false,hover_tip:'Automatically show the Item Info after correct answers.', validate:validate_autoinfo_correct},
                        autoinfo_incorrect: {type:'checkbox',label:'After incorrect answer',default:false,hover_tip:'Automatically show the Item Info after incorrect answers.', validate:validate_autoinfo_incorrect},
                        autoinfo_multi_meaning: {type:'checkbox',label:'When multiple meanings',default:false,hover_tip:'Automatically show the Item Info when an item has multiple meanings.', validate:validate_autoinfo_correct},
                        autoinfo_slightly_off: {type:'checkbox',label:'When answer has typos',default:false,hover_tip:'Automatically show the Item Info when your answer has typos.', validate:validate_autoinfo_correct},
                    }},
                }},
            }
        });
        dialog.open();
    }

    //------------------------------------------------------------------------
    // retype_setting_changed() - Enable/disable "show retype button" based on retype setting.
    //------------------------------------------------------------------------
    function retype_setting_changed(elem, name, value, item) {
        document.querySelector('#doublecheck_show_retype_button').toggleAttribute('disabled', !settings.allow_retyping);
    }

    //------------------------------------------------------------------------
    // change_setting_changed() - Enable/disable "show mark right/wrong" based on change setting.
    //------------------------------------------------------------------------
    function change_setting_changed() {
        document.querySelector('#doublecheck_show_change_button').toggleAttribute('disabled', !(settings.allow_change_correct || settings.allow_change_incorrect));
    }

    //------------------------------------------------------------------------
    // validate_autoinfo_correct() - Notify user if iteminfo and lightning are both enabled.
    //------------------------------------------------------------------------
    function validate_autoinfo_correct(enabled) {
        if (enabled && settings.lightning_enabled) {
            return 'Disable "Lightning Mode"!';
        }
    }

    //------------------------------------------------------------------------
    // validate_autoinfo_incorrect() - Notify user if iteminfo and lightning are both enabled, and wrong_delay disabled.
    //------------------------------------------------------------------------
    function validate_autoinfo_incorrect(enabled) {
        if (enabled && settings.lightning_enabled && !settings.delay_wrong) {
            return 'Disable "Lightning Mode", or<br>enable "Delay when wrong"!';
        }
    }

    //------------------------------------------------------------------------
    // settings_preopen() - Notify user if iteminfo and lightning are both enabled.
    //------------------------------------------------------------------------
    function settings_preopen(dialog) {
        dialog.dialog({width:525});
        dialog.find('#doublecheck_show_retype_button').prop('disabled', !settings.allow_retyping);
        dialog.find('#doublecheck_show_change_button').prop('disabled', !(settings.allow_change_correct || settings.allow_change_incorrect));
    }

    //------------------------------------------------------------------------
    // render() - Put exactly one copy of our interface on the page, wired to the current quiz.
    //------------------------------------------------------------------------
    function render() {
        last_render = Date.now();
        remove_ui();
        add_settings_link();

        add(document.head, 'beforeend',
            `<style ${MARK}>
            #lightning-mode {fill:#ff0; opacity:0.5; width:1rem; display:inline-block;}
            #lightning-mode.doublecheck-active {opacity:1.0;}
            wk-icon[icon="thumbs-up"].dblchk--invert {transform:rotate(180deg);}
            #additional-content>ul>li.hidden {display:none;}
            </style>`
        );

        const menu_item = document.querySelector('#scripts-menu') || document.querySelector('.summary-button');
        if (menu_item) {
            add(menu_item, 'afterend',
                `<div id="lightning-mode" ${MARK} class="character-header__menu-navigation-link" hidden>
                    <a class="lightning-mode summary-button" href="#" title="Lightning Mode - When enabled, auto-\nadvance after answering correctly.">
                        <svg class="wk-icon wk-icon--lightning" viewBox="0 0 500 500" aria-hidden="true">
                            <path d="M160,12L126,265L272,265L230,488L415,170L270,170L320,12Z"></path>
                        </svg>
                    </a>
                </div>`
            ).querySelector('a').addEventListener('click', lightning_clicked);
        }

        const list = document.querySelector('#additional-content ul');
        list.style.textAlign = 'center';
        add(list, 'beforeend',
            `<li id="option-toggle-rightwrong" ${MARK} class="additional-content__menu-item additional-content__menu-item--5">
                <a title="Mark Right" class="additional-content__item ${additional_content.toggleDisabledClass}">
                    <div class="additional-content__item-text">Mark Right</div>
                    <div class="additional-content__item-icon-container">
                        <wk-icon icon="thumbs-up" title="Mark Right" viewBox="0 0 512 512" aria-hidden="true"></wk-icon>
                    </div>
                </a>
            </li>`
        ).addEventListener('click', toggle_result.bind(null,'toggle'));
        add(list, 'beforeend',
            `<li id="option-retype" ${MARK} class="additional-content__menu-item additional-content__menu-item--5">
                <a title="Retype" class="additional-content__item ${additional_content.toggleDisabledClass}">
                    <div class="additional-content__item-text">Re-type</div>
                    <div class="additional-content__item-icon-container">
                        <wk-icon icon="redo" title="Re-type Answer" viewBox="0 0 512 512" aria-hidden="true"></wk-icon>
                    </div>
                </a>
            </li>`
        ).addEventListener('click', toggle_result.bind(null,'retype'));

        update_ui();
    }

    function add_settings_link() {
        if (!menu_ready || !quiz_input || document.querySelector('#doublecheck_script_link')) return;
        try {
            wkof.Menu.insert_script_link({name:'doublecheck',submenu:'Settings',title:'Double-Check',on_click:open_settings});
        } catch (err) {
            console.warn(`[${script_name}] Could not add the settings link.`, err);
        }
    }

    function add(target, position, html) {
        const template = document.createElement('template');
        template.innerHTML = html.trim();
        const node = template.content.firstElementChild;
        target.insertAdjacentElement(position, node);
        our_nodes.push(node);
        return node;
    }

    //------------------------------------------------------------------------
    // update_ui() - Match our buttons to the settings and the current answer.
    //------------------------------------------------------------------------
    function update_ui() {
        settings = window.wkof?.settings?.doublecheck || settings;
        if (!quiz_input) return; // Settings can be saved from a page without a quiz.

        const lightning_icon = document.querySelector('#lightning-mode');
        if (lightning_icon) {
            lightning_icon.classList.toggle('doublecheck-active', settings.lightning_enabled);
            lightning_icon.hidden = !settings.show_lightning_button;
        }

        const rightwrong_btn = document.querySelector('#option-toggle-rightwrong');
        const retype_btn = document.querySelector('#option-retype');
        rightwrong_btn.classList.toggle('hidden', !((settings.allow_change_correct || settings.allow_change_incorrect) && settings.show_change_button));
        retype_btn.classList.toggle('hidden', !(settings.allow_retyping && settings.show_retype_button));
        resize_buttons();

        const answered = (state === 'second_submit');
        update_rightwrong(answered ? new_answer_check : {reset:true});
        retype_btn.querySelector('a').classList.toggle(additional_content.toggleDisabledClass, !(answered && settings.allow_retyping));
    }

    //------------------------------------------------------------------------
    // update_rightwrong() - Set the label and availability of the Mark Right/Wrong button.
    //------------------------------------------------------------------------
    function update_rightwrong(results) {
        const button = document.querySelector('#option-toggle-rightwrong a');
        if (!button) return; // Being redrawn; render() will catch up.
        const mark_wrong = !!results.passed && !results.reset;
        const allowed = !results.reset && (mark_wrong ?
            (settings.allow_change_incorrect || !first_answer_check.passed) :
            (settings.allow_change_correct || first_answer_check.passed));
        button.classList.toggle(additional_content.toggleDisabledClass, !allowed);
        button.querySelector('.additional-content__item-text').innerText = (mark_wrong ? 'Mark Wrong' : 'Mark Right');
        button.querySelector('wk-icon').classList.toggle('dblchk--invert', mark_wrong);
    }

    //------------------------------------------------------------------------
    // lightning_clicked() - Lightning button handler.
    //------------------------------------------------------------------------
    function lightning_clicked(e) {
        if (e) e.preventDefault();
        settings.lightning_enabled = !settings.lightning_enabled;
        if (menu_ready) wkof.Settings.save('doublecheck');
        document.querySelector('#lightning-mode')?.classList.toggle('doublecheck-active', settings.lightning_enabled);
        return false;
    }

    //------------------------------------------------------------------------
    // get_correct_answers() - Returns an array of acceptable answers.
    //------------------------------------------------------------------------
    function get_correct_answers() {
        if (qtype === 'reading') {
            if (subject.type === 'Kanji') {
                return subject.readings.filter((r) => r.type == subject.primary_reading_type).map((r) => r.text);
            } else {
                return [].concat(
                    subject.readings.map((r) => r.text),
                ).filter((r) => typeof r === 'string');
            }
        } else {
            return [].concat(
                synonyms,
                subject.meanings.map((m) => m.text),
            ).filter((m) => typeof m === 'string');
        }
    }

    //------------------------------------------------------------------------
    // get_next_correct_answer() - Returns the next acceptable answer from the
    //    array returned by get_correct_answers().
    //------------------------------------------------------------------------
    function get_next_correct_answer() {
        let result = first_answer_check.correct_answers[first_answer_check.correct_answer_index];
        first_answer_check.correct_answer_index = (first_answer_check.correct_answer_index + 1) % first_answer_check.correct_answers.length;
        return result;
    }

    //------------------------------------------------------------------------
    // toggle_result() - Toggle an answer from right->wrong or wrong->right.
    //------------------------------------------------------------------------
    function toggle_result(new_state) {
        if (state !== 'second_submit' || committed) return false;
        if (new_state === 'toggle') new_state = (new_answer_check.passed ? 'incorrect' : 'correct');

        let input = quiz_input.inputTarget;
        let current_state = (quiz_input.inputContainerTarget.getAttribute('correct') === 'true' ? 'correct' : 'incorrect');
        let answer_to_show, answer_to_grade;
        clear_delay();
        switch (new_state) {
            case 'correct':
                if (!settings.allow_change_correct) {
                    if (!first_answer_check.passed) return;
                    answer_to_grade = first_answer_check.answer;
                    answer_to_show = answer_to_grade;
                } else if (current_state === 'correct') {
                    answer_to_grade = get_next_correct_answer();
                    answer_to_show = answer_to_grade;
                } else {
                    first_answer_check.correct_answer_index = 0;
                    answer_to_grade = get_next_correct_answer();
                    answer_to_show = (settings.show_corrected_answer ? answer_to_grade : first_answer_check.answer);
                }
                input.value = answer_to_grade;
                new_answer_check = {
                    action:'pass',
                    message:null,
                    passed:true,
                    accurate:true,
                    multipleAnswers:false,
                    exception:false,
                    answer:answer_to_grade
                };
                set_answer_state(new_answer_check);
                input.value = answer_to_show;
                break;
            case 'incorrect':
                if (!settings.allow_change_incorrect) {
                    if (first_answer_check.passed) return;
                    answer_to_show = first_answer_check.answer;
                } else {
                    answer_to_show = (settings.show_corrected_answer ? 'xxxxxx' : first_answer_check.answer);
                }
                answer_to_grade = 'xxxxxx';
                input.value = answer_to_grade;
                new_answer_check = {
                    action:'fail',
                    message:{
                        type:'itemInfoException',
                        text:`Need help? View the correct ${qtype} and mnemonic.`
                    },
                    passed:false,
                    accurate:false,
                    multipleAnswers:false,
                    exception:false,
                    answer:answer_to_grade
                };
                set_answer_state(new_answer_check);
                input.value = answer_to_show;
                break;
            case 'retype':
                if (!settings.allow_retyping) return false;
                set_answer_state({reset:true, retype:true, unanswer:true});
                break;
        }
    }

    //------------------------------------------------------------------------
    // do_delay() - Disable the submit button briefly to prevent clicking past wrong answers.
    //------------------------------------------------------------------------
    function do_delay(period) {
        if (period === undefined) period = settings.delay_period;
        ignore_submit = true;
        delay_timer = setTimeout(function() {
            delay_timer = -1;
            ignore_submit = false;
        }, period*1000);
    }

    //------------------------------------------------------------------------
    // clear_delay() - Clear the delay timer.
    //------------------------------------------------------------------------
    function clear_delay() {
        if (delay_timer) {
            ignore_submit = false;
            clearTimeout(delay_timer);
            delay_timer = undefined;
        }
    }

    //------------------------------------------------------------------------
    function show_exception(message) {
        if (typeof message !== 'string') return;
        quiz_input.exceptionTarget.textContent = message;
        quiz_input.exceptionContainerTarget.hidden = false;
    }

    //------------------------------------------------------------------------
    function hide_exception() {
        quiz_input.exceptionContainerTarget.hidden = true;
        quiz_input.exceptionTarget.textContent = '';
    }

    //------------------------------------------------------------------------
    function set_answer_state(results, final_submit) {
        quiz_stats = get_controller('quiz-statistics');
        quiz_queue = get_controller('quiz-queue');
        additional_content = get_controller('additional-content');
        item_info = get_controller('item-info');
        quiz_progress = get_controller('quiz-progress');
        quiz_audio = get_controller('quiz-audio');
        quiz_header = get_controller('quiz-header');
        last_answers = get_controller('last-answers');
        srs_mgr = quiz_queue.hasSubjectIdsWithSRSTarget ? quiz_queue.quizQueue.srsManager : undefined;
        if (!final_submit) {
            if (results.exception) {
                quiz_input.shakeForm();
                show_exception(answer_check.exception);
                quiz_input.inputEnabled = true;
                quiz_input.inputTarget.focus();
                return;
            }
            update_rightwrong(results);
            document.querySelector('#option-retype a')?.classList.toggle(additional_content.toggleDisabledClass, !!results.reset || !settings.allow_retyping);

            if (results.reset) {
                additional_content.close();
                item_info.disable();
                quiz_audio.playButtonTarget.classList.add(quiz_audio.disabledClass)
                quiz_input.inputContainerTarget.removeAttribute('correct');
                quiz_input.inputTarget.value = '';
                quiz_input.inputChars = '';
                if (results.unanswer) window.dispatchEvent(new CustomEvent('didUnanswerQuestion'));
                quiz_input.inputEnabled = true;
                quiz_input.inputTarget.focus();

                quiz_stats.completeCountTarget.innerText = session_stats.complete.toString();
                quiz_stats.remainingCountTarget.innerText = session_stats.remaining.toString();
                let percent_complete = Math.round(100*session_stats.complete/(session_stats.complete + session_stats.remaining));
                quiz_progress.updateProgress({detail:{percentComplete:percent_complete}});
                quiz_stats.percentCorrectTarget.innerText = (session_stats.answered ? Math.round(100 * session_stats.correct / session_stats.answered).toString() + '%' : '100%');
                if (quiz_header.hasSrsContainerTarget) quiz_header.srsContainerTarget.dataset.hidden = true;
                state = 'first_submit';
                return;
            }
            quiz_input.inputEnabled = false;
            quiz_input.inputContainerTarget.setAttribute('correct', results.passed);
        }

        subject_stats = JSON.parse(subject_stats_cache.get(subject.id) || JSON.stringify({
            meaning:{
                incorrect:0,
                complete:false
            },
            reading:{
                incorrect:0,
                complete:(['Radical','KanaVocabulary'].indexOf(quiz_input.currentSubject.type) >= 0)
            }
        }));
        if (results.passed) {
            subject_stats[quiz_input.currentQuestionType].complete = true;
        } else {
            subject_stats[quiz_input.currentQuestionType].incorrect++;
        }
        if (final_submit) {
            subject_stats_cache.set(subject.id, JSON.stringify(subject_stats));
        }

        if (session_stats.remaining == null) {
            session_stats = {
                complete: 0,
                remaining: Number(quiz_stats.remainingCountTarget.innerText),
                correct: 0,
                answered: 0
            }
        }
        let temp_session_stats = Object.assign({}, session_stats);
        temp_session_stats.answered++;
        if (results.passed) temp_session_stats.correct++;
        let complete = (subject_stats.meaning.complete && subject_stats.reading.complete);
        if (complete) {
            temp_session_stats.complete++;
            temp_session_stats.remaining--;
        }
        end_of_session_delay = false;
        if (final_submit) {
            Object.assign(session_stats, temp_session_stats);
            if (session_stats.remaining === 0) end_of_session_delay = true;
        } else {
            quiz_stats.completeCountTarget.innerText = temp_session_stats.complete.toString();
            quiz_stats.remainingCountTarget.innerText = temp_session_stats.remaining.toString();
            let percent_complete = Math.round(100*temp_session_stats.complete/(temp_session_stats.complete + temp_session_stats.remaining));
            quiz_progress.updateProgress({detail:{percentComplete:percent_complete}});
            quiz_stats.percentCorrectTarget.innerText = Math.round(100 * temp_session_stats.correct / temp_session_stats.answered).toString() + '%';

            quiz_stats.disconnect();
            if (last_answers) last_answers.disconnect();
            let event = {detail:{
                subjectWithStats:{subject:subject,stats:subject_stats},
                questionType:quiz_input.currentQuestionType,
                answer:quiz_input.inputTarget.value,
                results:results,
                complete:complete,
                srs:srs_mgr?.updateSRS({subject:subject,stats:subject_stats})
            }};
            window.dispatchEvent(new CustomEvent('didAnswerQuestion',event));
            if (last_answers) last_answers.connect();
            quiz_stats.connect();

            if (quiz_header.hasSrsContainerTarget) {
                quiz_header.srsContainerTarget.dataset.hidden = !complete || (settings.lightning_enabled && answer_check.passed);
            }

            if ((results.passed && settings.autoinfo_correct && !settings.lightning_enabled) ||
                (!results.passed && settings.autoinfo_incorrect) ||
                (results.passed && results.multipleAnswers && settings.autoinfo_multi_meaning && !settings.lightning_enabled) ||
                (results.passed && !results.accurate && settings.autoinfo_slightly_off && !settings.lightning_enabled))
            {
                item_info.toggleTarget.click();
                if (results.passed) item_info.showException(qtype,results)
            }
        }
    }

    //------------------------------------------------------------------------
    // new_submit_handler() - Intercept handler for 'submit' button.  Overrides default behavior as needed.
    //------------------------------------------------------------------------
    async function new_submit_handler(e) {
        // Don't process 'submit' if we are ignoring temporarily (to prevent double-tapping past important info)
        // or are still looking up the last answer (or a second Enter would be applied to the next question).
        if (ignore_submit || evaluating) return;

        hide_exception();

        let input = quiz_input.inputTarget;
        qtype = quiz_input.currentQuestionType;
        subject = quiz_input.currentSubject;

        switch (state) {
            case 'first_submit': {
                // We intercept the first 'submit' click, and simulate normal Wanikani screen behavior.

                // Do WK's standard checks for shake.
                let answer = quiz_input.inputTarget.value.trim();
                if (qtype === 'reading') {
                    answer = response_helpers.normalizeReadingResponse(answer);
                    input.value = answer;
                }
                if (!response_helpers.questionTypeAndResponseMatch(qtype, answer) || (answer.length === 0)) {
                    quiz_input.shakeForm();
                    quiz_input.inputEnabled = true;
                    quiz_input.inputTarget.focus();
                    return;
                }

                quiz_input.inputEnabled = false;
                quiz_input.lastAnswer = answer;

                // Do WK's standard answer evaluation.
                const quiz = quiz_input;
                evaluating = true;
                try {
                    synonyms = (await window.dbManager.getStudyMaterial(subject.id))?.meaning_synonyms || [];
                    answer_checker = answer_checker || await find_answer_checker();
                } finally {
                    if (quiz === quiz_input) evaluating = false;
                }
                if (quiz !== quiz_input) return false; // The page changed while we were waiting.

                answer_check = answer_checker.evaluate({questionType:qtype, response:answer, item:subject, userSynonyms:synonyms, inputChars:quiz_input.inputChars});
                if (answer_check.hasOwnProperty('action')) {
                    if (answer_check.action === 'retry') {
                        answer_check.passed = false;
                        answer_check.accurate = false;
                        answer_check.multipleAnswers = false;
                        answer_check.exception = answer_check.message?.text;
                    } else {
                        answer_check.passed = (answer_check.action === 'pass');
                        if (answer_check.message === null) {
                            answer_check.accurate = true;
                            answer_check.multipleAnswers = false;
                            answer_check.exception = false;
                        } else if (/has multiple/.test(answer_check.message?.text)) {
                            answer_check.accurate = true;
                            answer_check.multipleAnswers = true;
                            answer_check.exception = false;
                        } else if (/one of your synonyms/.test(answer_check.message?.text)) {
                            answer_check.accurate = false;
                            answer_check.multipleAnswers = false;
                            answer_check.exception = answer_check.message?.text;
                        } else if (/a bit off/.test(answer_check.message?.text)) {
                            answer_check.accurate = false;
                            answer_check.multipleAnswers = false;
                            answer_check.exception = false;
                        }
                    }
                }

                // Process typos according to settings.
                if (answer_check.passed && !answer_check.accurate) {
                    switch (settings.typo_action) {
                        case 'warn': answer_check.exception = 'Your answer was close, but not exact'; break;
                        case 'wrong': answer_check.passed = false; answer_check.custom_msg = 'Your answer was not exact, as required by your settings.'; break;
                    }
                }

                // Process answer-type errors according to settings.
                if (!answer_check.passed) {
                    if (qtype === 'meaning') {
                        // Although Wanikani checks for readings entered as meanings, it only
                        // checks the 'preferred' reading.  Here, we check all readings.
                        if (subject.type === 'KanaVocabulary') {
                            accepted_readings = [subject.characters];
                        } else {
                            accepted_readings = [].concat(
                                subject.readings?.map((r)=>r.reading),
                                subject.onyomi,
                                subject.kunyomi,
                                subject.nanori
                            );
                        }
                        let answer_as_kana = to_kana(answer);
                        if (accepted_readings.indexOf(answer_as_kana) >= 0) {
                            if (settings.wrong_answer_type_action === 'warn') {
                                answer_check.exception = answer_check.exception || 'Oops, we want the meaning, not the reading.';
                            } else {
                                answer_check.exception = false;
                            }
                        }
                    } else {
                        accepted_meanings = [].concat(
                            subject.meanings,
//                            subject.auxiliary_meanings?.filter((r)=>r.type==='whitelist').map((r)=>r.meaning),
                            synonyms
                        ).filter((s) => typeof s === 'string').map((s) => s.trim().toLowerCase().replace(/\s\s+/g,' '));
                        let meanings_as_hiragana = accepted_meanings.map(m => to_kana(m));
                        let answer_as_hiragana = Array.from(answer.toLowerCase()).map(c => wanakana.toHiragana(c)).join('');
                        if (meanings_as_hiragana.indexOf(answer_as_hiragana) >= 0) {
                            if (settings.wrong_answer_type_action === 'warn') {
                                answer_check.exception = 'Oops, we want the reading, not the meaning.';
                            } else {
                                answer_check.exception = false;
                            }
                        }
                    }
                }

                // Process all other exceptions according to settings.
                if (typeof answer_check.exception === 'string') {
                    if (((settings.kanji_meaning_for_vocab_action === 'wrong') && answer_check.exception.toLowerCase().includes('want the vocabulary meaning, not the kanji meaning')) ||
                        ((settings.kanji_reading_for_vocab_action === 'wrong') && answer_check.exception.toLowerCase().includes('want the vocabulary reading, not the kanji reading')) ||
                        ((settings.wrong_number_n_action === 'wrong') && answer_check.exception.toLowerCase().includes('forget that ん')) ||
                        ((settings.small_kana_action === 'wrong') && answer_check.exception.toLowerCase().includes('watch out for the small')))
                    {
                        answer_check.exception = false;
                        answer_check.passed = false;
                    }
                }

                // Remain in 'first_submit' if there was an exceptions.
                if (answer_check.exception) {
                    set_answer_state(answer_check);
                    return false;
                }
                state = 'second_submit';

                new_answer_check = Object.assign({answer:answer}, answer_check);
                first_answer_check = Object.assign({
                    answer:answer,
                    correct_answers:get_correct_answers(),
                    correct_answer_index: 0,
                }, answer_check);

                // Process "Mistake Delay" according to settings.
                if ((!answer_check.passed && settings.delay_wrong) ||
                    (answer_check.passed &&
                     ((!answer_check.accurate && settings.delay_slightly_off) ||
                      (answer_check.multipleAnswers && settings.delay_multi_meaning))
                    )
                   )
                {
                    set_answer_state(new_answer_check);
                    do_delay();
                    return false;
                }

                set_answer_state(answer_check);

                // Process lightning mode according to settings.
                if (settings.lightning_enabled && answer_check.passed) {
                    return new_submit_handler(e);
                }

                return false;
            }
            case 'second_submit': {
                // We intercepted the first submit, allowing the user to optionally modify their answer.
                // Now, either the user has clicked submit again, or lightning is enabled and we are automatically clicking submit again.

                let answer = new_answer_check.answer;
                input.value = answer;
                set_answer_state(new_answer_check, true /* final_submit */);
                delete new_answer_check.answer;

                // Nasty hack to prevent audio from playing twice or stopping upon next question.
                let audio = quiz_audio.audioTarget;
                audio.setAttribute('data-quiz-audio-target', 'noplay');
                audio.insertAdjacentHTML('afterend', '<audio class="quiz-audio__audio dblchk" data-quiz-audio-target="audio"></audio>');
                let tmp_audio = document.querySelector('audio.dblchk');
                quiz_audio.disconnect();

                function dispatch_didFinalAnswer(e) {
                    window.dispatchEvent(new CustomEvent('didFinalAnswer',{detail:e.detail}));
                    window.removeEventListener('didAnswerQuestion', dispatch_didFinalAnswer);
                }
                window.addEventListener('didAnswerQuestion', dispatch_didFinalAnswer);
                committed = true;
                quiz_queue.submitAnswer(answer, new_answer_check);

                // Nasty audio hack, continued.
                setTimeout(() => {
                    tmp_audio.remove();
                    audio.setAttribute('data-quiz-audio-target', 'audio');
                    quiz_audio.connect();
                }, 1);

                if (end_of_session_delay) {
                    const quiz = quiz_input;
                    ignore_submit = true;
                    setTimeout(() => {
                        if (quiz !== quiz_input) return;
                        ignore_submit = false;
                        next_item();
                    }, 500);
                } else {
                    next_item();
                }

                function next_item() {
                    committed = false;
                    quiz_queue.nextItem();
                    set_answer_state({reset:true, unanswer:false});

                    quiz_header = get_controller('quiz-header');
                    if (quiz_header.hasSrsContainerTarget && settings.lightning_enabled && new_answer_check.passed &&
                        subject_stats.meaning.complete && subject_stats.reading.complete && srs_mgr) {
                        setTimeout(() => {
                            quiz_header.srsContainerTarget.dataset.hidden = false;
                            setTimeout(()=>{
                                quiz_header.srsContainerTarget.dataset.hidden = true;
                            }, 1000 * settings.srs_msg_period);
                        }, 1);
                    }

                    state = 'first_submit';
                }
                return false;
            }
            default:
                return false;
        }

        return false;
    }

    //------------------------------------------------------------------------
    // Simulate input character by character and convert with WanaKana to kana
    //  -- Contributed by user @Sinyaven
    //------------------------------------------------------------------------
    function to_kana(text) {
        return Array.from(text).reduce((total, c) => wanakana.toKana(total + c, {IMEMode: true}), "").replace(/n$/, String.fromCharCode(12435));
    }

    //------------------------------------------------------------------------
    // Resize the buttons according to how many are visible.
    //------------------------------------------------------------------------
    function resize_buttons() {
        let buttons = Array.from(document.querySelectorAll('#additional-content .additional-content__menu-item'));
        let visible_buttons = buttons.filter((elem)=>!elem.matches('.hidden,[hidden]'));
        let btn_count = visible_buttons.length;
        for (let btn of visible_buttons) {
            let percent = Math.floor(10000/btn_count)/100 + '%';
            btn.style.width = `calc(${percent} - 10px)`;
            btn.style.flex = `0 0 calc(${percent} - 10px)`;
        }
        visible_buttons.slice(-1)[0].style.marginRight = '0px';
    }

    //------------------------------------------------------------------------
    // External hook for @polv's script, "WaniKani Disable Default Answers"
    //------------------------------------------------------------------------
    gobj.set_state = function(_state) {
        state = _state;
    };

    function get_controller(name) {
        return Stimulus.getControllerForElementAndIdentifier(document.querySelector(`[data-controller~="${name}"]`),name);
    }

    async function find_answer_checker() {
        const existing = Stimulus.controllers.find((c)=>c.answerChecker)?.answerChecker;
        return existing || new (await importShim('lib/answer_checker/answer_checker')).default;
    }

    //------------------------------------------------------------------------
    // Hotkeys
    //------------------------------------------------------------------------
    function hotkeys_active(event) {
        return state !== 'first_submit' && !document.querySelector('#wkofs_doublecheck') &&
            (event.target === quiz_input.inputTarget || event.target === document.body);
    }

    function handle_rightwrong_hotkey(event) {
        const new_state = {'+':'correct', '-':'incorrect'}[event.key];
        if (!new_state || !hotkeys_active(event)) return;
        toggle_result(new_state);
        event.preventDefault();
        event.stopPropagation();
    }

    function handle_retype_hotkey(event) {
        if (!hotkeys_active(event)) return;
        if (event.key === 'Escape' || event.key === 'Backspace') {
            toggle_result('retype');
        } else if (event.ctrlKey && event.key === 'l') {
            lightning_clicked();
        } else {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
    }

    new MutationObserver(schedule).observe(document.documentElement, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['data-turbo-preview'],
    });
    // When redirected, Turbo updates the URL after the page. Both of these depend on it.
    document.addEventListener('turbo:load', schedule);
    document.addEventListener('turbo:load', add_settings_link);
    load_settings();
    reconcile();
})();
