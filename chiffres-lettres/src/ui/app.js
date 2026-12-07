import { pickUiLanguage, translateDom, translator, WORD_LANGUAGES } from './i18n.js';
import { bestWords, canSpell, commonFirst, drawLetter, LETTER_COUNTS } from '../core/letters.js';
import { Calculation, drawNumbers, LEVELS, numbersScore, OPS, solve } from '../core/numbers.js';
import { hintShape } from '../core/methods.js';
import { lettersScore, MODES, ROUND_SECONDS, roundKind } from '../core/session.js';

const STORAGE_KEY = 'chiffres-lettres';
// How many of the computer's best words to show; the rest are counted.
const SHOWN_WORDS = 3;
// Typographic signs for display; the core uses plain '-'.
const SIGN = { '+': '+', '-': '−', '×': '×', '÷': '÷' };
const $ = (id) => document.getElementById(id);
const ui = { mode: $('mode'), level: $('level'), language: $('language'), score: $('score'), round: $('round'), timer: $('timer'), stage: $('stage') };

const t = translator(pickUiLanguage(navigator.languages ?? [navigator.language]));
const saved = loadSaved();
const score = saved.score;
const packs = new Map();
let round;
let timerId;
let hintTimerId;

document.documentElement.lang = t.code;
document.title = t('title');
translateDom(document, t);
const MODE_LABELS = { both: 'modeBoth', numbers: 'modeNumbers', letters: 'modeLetters' };
for (const mode of Object.keys(MODES)) ui.mode.add(new Option(t(MODE_LABELS[mode]), mode));
for (const { code, name } of WORD_LANGUAGES) ui.language.add(new Option(name, code));
const LEVEL_LABELS = { normal: 'levelNormal', kids: 'levelKids' };
for (const level of Object.keys(LEVELS)) ui.level.add(new Option(t(LEVEL_LABELS[level]), level));
ui.mode.value = saved.mode;
ui.level.value = saved.level;
ui.language.value = saved.language;

ui.mode.addEventListener('change', () => {
  save();
  startRound(saved.index);
});
ui.level.addEventListener('change', () => {
  save();
  if (round.kind === 'numbers') startRound(round.index);
});
ui.language.addEventListener('change', () => {
  save();
  if (round.kind === 'letters') startRound(round.index);
});
ui.score.addEventListener('click', () => {
  if (!confirm(t('resetScore') + ' ?')) return;
  score.you = 0;
  score.computer = 0;
  save();
  renderScore();
});
document.addEventListener('keydown', onKey);

renderScore();
if (!resumeRound(saved.round)) startRound(saved.index);

function startRound(index) {
  stopTimer();
  const kind = roundKind(ui.mode.value, index);
  round = { index, kind, phase: 'draw' };
  saved.index = index;
  save();
  showRoundTitle();
  if (kind === 'numbers') {
    Object.assign(round, drawNumbers(Math.random, LEVELS[ui.level.value]));
    round.calc = new Calculation(round.plates);
    startThinking();
  } else {
    round.letters = [];
    round.picked = [];
    round.size = saved.letterCount;
    waitForPack();
  }
}

// A reload continues the saved round; its timer kept running meanwhile.
function resumeRound(state) {
  try {
    if (!state || roundKind(ui.mode.value, state.index) !== state.kind) return false;
    if (state.index !== saved.index && !(state.result && state.index + 1 === saved.index)) return false;
    // Reloaded while the answer was being checked: check it again.
    round = { ...state, phase: state.phase === 'result' && !state.result ? 'answer' : state.phase };
    if (round.kind === 'numbers') round.calc = Calculation.from(round.calc);
    showRoundTitle();
    if (round.phase === 'think' && round.deadline > Date.now()) startThinking(round.deadline);
    else if (round.phase === 'think') toAnswer(true);
    else if (round.kind === 'letters' && round.phase === 'draw') waitForPack();
    else render();
    return true;
  } catch {
    return false;
  }
}

function showRoundTitle() {
  ui.round.textContent = t(round.kind === 'numbers' ? 'roundNumbers' : 'roundLetters', { n: t.number(round.index + 1) });
}

// Letters can't be drawn before the dictionary (with the draw weights) has arrived.
function waitForPack() {
  const current = round;
  round.pack = 'loading';
  render();
  loadPack(ui.language.value).then(
    () => (current.pack = 'ready'),
    () => (current.pack = 'failed'),
  ).then(() => current === round && render());
}

function loadPack(code) {
  if (!packs.has(code)) {
    const url = new URL(`../../words/${code}.json`, import.meta.url);
    const pending = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((pack) => {
        const words = pack.words.split(' ');
        return { ...pack, words, set: new Set(words), common: new Set(pack.common.split(' ')) };
      });
    packs.set(code, pending);
    pending.catch(() => packs.delete(code));
  }
  return packs.get(code);
}

function startThinking(deadline = Date.now() + ROUND_SECONDS * 1000) {
  round.phase = 'think';
  round.deadline = deadline;
  ui.timer.hidden = false;
  tick();
  timerId = setInterval(tick, 250);
  render();
}

function tick() {
  const left = Math.max(0, round.deadline - Date.now());
  ui.timer.firstElementChild.textContent = t.number(Math.ceil(left / 1000));
  ui.timer.querySelector('.bar > div').style.width = `${(left / (ROUND_SECONDS * 1000)) * 100}%`;
  ui.timer.classList.toggle('low', left <= 10000);
  if (left === 0) {
    navigator.vibrate?.([80, 60, 80]);
    toAnswer(true);
  }
}

function stopTimer() {
  clearInterval(timerId);
  timerId = undefined;
}

function toAnswer(timeUp = false) {
  stopTimer();
  round.phase = 'answer';
  round.timeUp = timeUp;
  ui.timer.hidden = true;
  render();
}

async function pickLetter(kind) {
  if (round.pack !== 'ready' || round.phase !== 'draw' || round.letters.length >= round.size) return;
  const pack = await loadPack(ui.language.value);
  round.letters.push(drawLetter(kind === 'vowel' ? pack.vowels : pack.consonants));
  if (round.letters.length === round.size) startThinking();
  else render();
}

async function submitLetters(word) {
  round.phase = 'result';
  const pack = await loadPack(ui.language.value);
  const you = lettersScore(word, round.letters, (w) => pack.set.has(w), canSpell);
  const best = commonFirst(bestWords(pack.words, round.letters), pack.common);
  const computer = best[0]?.length ?? 0;
  round.result = { word, you, best, computer, reason: !word || you ? '' : pack.set.has(word) ? 'cantSpell' : 'notAWord', source: pack.attribution };
  finish(you, computer);
}

function submitNumbers() {
  round.phase = 'result';
  const value = round.calc.closest(round.target);
  const best = solve(round.plates, round.target);
  round.result = { value, steps: round.calc.steps, best, you: numbersScore(value, round.target), computer: numbersScore(best.value, round.target) };
  // Read by the solutions explorer (explore.html).
  saved.lastNumbers = {
    plates: round.plates,
    target: round.target,
    you: { value, moves: round.calc.toJSON().moves },
    computer: { value: best.value, steps: best.steps },
  };
  finish(round.result.you, round.result.computer);
}

function finish(you, computer) {
  score.you += you;
  score.computer += computer;
  saved.index = round.index + 1;
  save();
  renderScore(true);
  render();
}

function renderScore(bump = false) {
  ui.score.replaceChildren(
    el('span', { className: 'who' }, t('you')),
    el('b', {}, t.number(score.you)),
    el('span', { className: 'sep' }, '·'),
    el('b', {}, t.number(score.computer)),
    el('span', { className: 'who' }, t('computer')),
  );
  if (bump) {
    ui.score.classList.remove('bump');
    void ui.score.offsetWidth;
    ui.score.classList.add('bump');
  }
}

// Every change to the round renders, so this is also where it is saved.
function render() {
  const view = round.kind === 'numbers' ? renderNumbers() : renderLetters();
  ui.stage.replaceChildren(...view);
  save();
}

// Letters -----------------------------------------------------------------------------

function tiles(onTap) {
  const row = el(
    'div',
    { className: 'tiles' },
    ...Array.from({ length: round.size }, (_, i) => {
      const letter = round.letters[i];
      const used = round.picked?.includes(i);
      const tile = el(onTap && letter ? 'button' : 'span', { className: `tile ${letter ? '' : 'empty'} ${used ? 'used' : ''}` }, letter ?? '');
      if (onTap && letter) {
        tile.disabled = used;
        tile.addEventListener('click', () => onTap(i));
      }
      return tile;
    }),
  );
  row.style.setProperty('--count', round.size);
  return row;
}

// Only offered before the first letter, so a round never changes size once started.
function letterCountSwitch() {
  return el(
    'div',
    { className: 'count' },
    el('span', {}, t('letterCount')),
    ...LETTER_COUNTS.map((n) => {
      const b = button(t.number(n), () => {
        saved.letterCount = n;
        round.size = n;
        save();
        render();
      });
      b.setAttribute('aria-pressed', String(n === round.size));
      return b;
    }),
  );
}

function renderLetters() {
  if (round.phase === 'draw') {
    if (round.pack === 'failed') {
      return [tiles(), el('p', { className: 'hint alert' }, t('loadFailed')), el('div', { className: 'choices' }, button(t('retry'), waitForPack, 'big primary'))];
    }
    const loading = round.pack !== 'ready';
    const left = round.size - round.letters.length;
    return [
      tiles(),
      el('p', { className: 'hint' }, loading ? t('loading') : t('pickLetters', { count: left })),
      el(
        'div',
        { className: 'choices' },
        button(t('vowel'), () => pickLetter('vowel'), 'big', undefined, loading),
        button(t('consonant'), () => pickLetter('consonant'), 'big', undefined, loading),
      ),
      round.letters.length ? '' : letterCountSwitch(),
    ];
  }
  if (round.phase === 'think') {
    return [tiles(), el('div', { className: 'choices' }, button(t('answer'), () => toAnswer(), 'big primary'))];
  }
  if (round.phase === 'answer') {
    const word = round.picked.map((i) => round.letters[i]).join('');
    return [
      round.timeUp ? el('p', { className: 'hint alert' }, t('timeUp')) : el('p', { className: 'hint' }, t('yourWord')),
      el('p', { className: 'word' }, word || ' '),
      tiles((i) => {
        round.picked.push(i);
        render();
      }),
      el(
        'div',
        { className: 'choices' },
        button('⌫', () => {
          round.picked.pop();
          render();
        }, 'icon', t('clear')),
        button(t('noWord'), () => submitLetters('')),
        button(t('submit'), () => submitLetters(word), 'primary', undefined, !word),
      ),
    ];
  }
  const { word, you, best, computer, reason, source } = round.result;
  return [
    tiles(),
    resultRow(t('you'), word || '—', you, reason ? t(reason) : ''),
    resultRow(
      t('computer'),
      best.slice(0, SHOWN_WORDS).join(' · ') || '—',
      computer,
      best.length > SHOWN_WORDS ? t('computerWords', { count: best.length - SHOWN_WORDS }) : best.length ? '' : t('computerNone'),
    ),
    el('div', { className: 'choices' }, button(t('next'), () => startRound(round.index + 1), 'big primary')),
    el('p', { className: 'credits' }, t('credits', { source })),
  ];
}

// Numbers -----------------------------------------------------------------------------

// First tap: how close the best answer gets. Second: the shape of its last step. Then one digit a tap.
function revealHint() {
  const hint = (round.hint ??= {});
  if (hint.best === undefined) hint.best = solve(round.plates, round.target).value;
  else {
    hint.shown = hint.digits === undefined ? 0 : hint.shown + 1;
    Object.assign(hint, hintShape(round.plates, hint.best, hint.shown));
  }
  render();
}

// The hint opens with a third of the time left, also after an early Answer.
function hintButton(className) {
  const opensAt = round.deadline - (ROUND_SECONDS * 1000) / 3;
  clearTimeout(hintTimerId);
  if (Date.now() < opensAt) {
    const current = round;
    hintTimerId = setTimeout(() => current === round && round.phase !== 'result' && render(), opensAt - Date.now());
  }
  const used = round.hint?.digits !== undefined && round.hint.shown >= round.hint.digits;
  return button(t('hint'), revealHint, className, undefined, Date.now() < opensAt || used);
}

function hintText() {
  const { best, shape } = round.hint ?? {};
  if (best === undefined) return '';
  const away = Math.abs(best - round.target);
  const distance = away ? t('away', { count: away }) : t('hintExact');
  return [t('hintBest', { distance }), shape].filter(Boolean).join(' · ');
}

function renderNumbers() {
  const clue = round.phase === 'result' ? '' : hintText();
  // The clue line is kept while empty, so revealing a hint doesn't move the buttons.
  const target = el('div', { className: 'target' }, el('span', {}, t('target')), el('b', {}, String(round.target)), round.phase === 'result' ? '' : el('span', { className: 'clue' }, clue));
  if (round.phase === 'think') {
    return [
      target,
      el('div', { className: 'plates' }, ...round.plates.map((p) => el('span', { className: 'plate' }, String(p)))),
      el('div', { className: 'choices' }, hintButton('big'), button(t('answer'), () => toAnswer(), 'big primary')),
    ];
  }
  if (round.phase === 'answer') {
    const { calc } = round;
    const pick = round.pick ?? {};
    const tapNumber = (n) => {
      round.touched = true;
      if (pick.a === undefined || pick.op === undefined) round.pick = { a: n.id };
      else if (n.id === pick.a) round.pick = {};
      else {
        const made = calc.combine(pick.a, pick.op, n.id);
        round.pick = made ? { a: made.id } : { a: pick.a, op: pick.op };
        round.error = !made;
        if (!made) navigator.vibrate?.(40);
      }
      render();
    };
    const value = calc.closest(round.target);
    return [
      target,
      el('p', { className: `hint ${round.error ? 'alert' : ''}` }, round.error ? t('notAllowed') : round.timeUp ? t('timeUp') : t('yourNumbers')),
      el(
        'div',
        { className: 'plates' },
        ...calc.slots.map((n) => {
          if (!n) return el('span', { className: 'plate empty' });
          const b = button(String(n.value), () => tapNumber(n), `plate ${n.id === pick.a ? 'selected' : ''} ${n.id >= round.plates.length ? 'made' : ''}`);
          return b;
        }),
      ),
      el(
        'div',
        { className: 'ops' },
        ...OPS.map((op) =>
          button(SIGN[op], () => {
            if (pick.a === undefined) return;
            round.pick = { a: pick.a, op };
            round.error = false;
            render();
          }, `op ${pick.op === op ? 'selected' : ''}`, undefined, pick.a === undefined),
        ),
      ),
      el(
        'div',
        { className: 'choices fixed' },
        button(t('undo'), () => {
          calc.undo();
          round.pick = {};
          round.error = false;
          render();
        }, '', undefined, !calc.steps.length),
        hintButton(''),
        // Disabled until a card is tapped, so a tap meant for Answer as time runs out can't announce.
        button(t('announce', { value: t.number(value) }), submitNumbers, 'primary', undefined, !round.touched),
      ),
      stepsList(calc.steps.map(({ a, op, b, made }) => ({ a: a.value, op, b: b.value, result: made.value }))),
    ];
  }
  const { value, steps, best, you, computer } = round.result;
  const distance = (v) => (v === round.target ? t('exact') : t('away', { count: Math.abs(v - round.target) }));
  target.classList.add('small');
  return [
    target,
    resultRow(t('you'), `${value}`, you, distance(value), stepsList(steps.map(({ a, op, b, made }) => ({ a: a.value, op, b: b.value, result: made.value })))),
    resultRow(t('computer'), `${best.value}`, computer, distance(best.value), stepsList(best.steps)),
    el(
      'div',
      { className: 'choices' },
      button(t('explore'), () => location.assign('explore.html')),
      button(t('next'), () => startRound(round.index + 1), 'big primary'),
    ),
  ];
}

function stepsList(steps) {
  return el('ol', { className: 'steps' }, ...steps.map(({ a, op, b, result }) => el('li', {}, `${a} ${SIGN[op]} ${b} = ${result}`)));
}

// Shared ------------------------------------------------------------------------------

function resultRow(who, answer, points, note, extra = '') {
  return el(
    'div',
    { className: 'result' },
    el('span', { className: 'who' }, who),
    el('b', { className: `answer ${points ? 'good' : 'bad'}` }, answer),
    el('span', { className: 'points' }, t('points', { count: points })),
    note ? el('span', { className: 'note' }, note) : '',
    extra,
  );
}

function button(label, onClick, className = '', ariaLabel, disabled = false) {
  const b = el('button', { className, disabled }, label);
  if (ariaLabel) b.setAttribute('aria-label', ariaLabel);
  b.addEventListener('click', onClick);
  return b;
}

function el(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function onKey(e) {
  if (e.metaKey || e.ctrlKey || e.altKey || e.target.tagName === 'SELECT') return;
  if (round.kind !== 'letters') return;
  const key = e.key.toUpperCase();
  if (round.phase === 'draw' && (key === 'V' || key === 'C')) pickLetter(key === 'V' ? 'vowel' : 'consonant');
  else if (round.phase === 'think' && e.key === 'Enter') toAnswer();
  else if (round.phase === 'answer') {
    if (e.key === 'Backspace') round.picked.pop();
    else if (e.key === 'Enter') return submitLetters(round.picked.map((i) => round.letters[i]).join(''));
    else if (/^[A-Z]$/.test(key)) {
      const i = round.letters.findIndex((l, k) => l === key && !round.picked.includes(k));
      if (i < 0) return;
      round.picked.push(i);
    } else return;
    e.preventDefault();
    render();
  }
}

function loadSaved() {
  const uiLanguage = pickUiLanguage(navigator.languages ?? [navigator.language]);
  const defaults = { mode: 'both', level: 'normal', language: uiLanguage, letterCount: 9, index: 0, score: { you: 0, computer: 0 }, round: null, lastNumbers: null };
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    return {
      mode: MODES[s.mode] ? s.mode : defaults.mode,
      level: LEVELS[s.level] ? s.level : defaults.level,
      language: WORD_LANGUAGES.some((l) => l.code === s.language) ? s.language : defaults.language,
      letterCount: LETTER_COUNTS.includes(s.letterCount) ? s.letterCount : defaults.letterCount,
      index: Number.isInteger(s.index) && s.index >= 0 ? s.index : defaults.index,
      score: { ...defaults.score, ...s.score },
      round: s.round && typeof s.round === 'object' ? s.round : null,
      lastNumbers: s.lastNumbers && typeof s.lastNumbers === 'object' ? s.lastNumbers : null,
    };
  } catch {
    return defaults;
  }
}

function save() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ mode: ui.mode.value, level: ui.level.value, language: ui.language.value, letterCount: saved.letterCount, index: saved.index, score, round: round && { ...round, pack: undefined }, lastNumbers: saved.lastNumbers }),
    );
  } catch {
    // Private mode: nothing persists.
  }
}
