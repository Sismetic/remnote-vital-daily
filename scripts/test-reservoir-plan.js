const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

function loadTs(file, fakeRequire = () => { throw new Error('Unexpected import'); }) {
  const code = esbuild.transformSync(
    fs.readFileSync(path.join(__dirname, '../src', file), 'utf8'),
    { loader: 'ts', format: 'cjs' },
  ).code;
  const module = { exports: {} };
  new Function('module', 'exports', 'require', code)(module, module.exports, fakeRequire);
  return module.exports;
}

const daily = loadTs('daily_plan.ts');
const reservoir = loadTs('reservoir_plan.ts', (request) => {
  assert.equal(request, './daily_plan');
  return daily;
});
const { packReservoirRems, selectReservoirCards } = reservoir;
const now = new Date(2026, 10, 11, 9).getTime();
const card = (id, bookId, position, fields = {}) => ({
  id,
  remId: `rem-${id}`,
  bookId,
  bookName: bookId,
  sourceOrder: [position],
  createdAt: position,
  isNew: true,
  practicedToday: false,
  ...fields,
});
const books = ['A', 'B', 'C', 'D', 'E'];
const newCards = books.flatMap((book) =>
  Array.from({ length: 40 }, (_, position) => card(`${book}${position}`, book, position)));

let checks = 0;
function test(name, work) { work(); checks++; console.log(`PASS ${name}`); }

test('three sessions create a 105-card reservoir', () => {
  const selected = selectReservoirCards(newCards, now);
  assert.equal(selected.length, 105);
  assert.equal(new Set(selected.map((item) => item.id)).size, 105);
});

test('each 35-card slice is balanced across books', () => {
  const selected = selectReservoirCards(newCards, now);
  for (let start = 0; start < 105; start += 35) {
    const batch = selected.slice(start, start + 35);
    const counts = books.map((book) => batch.filter((item) => item.bookId === book).length);
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1);
  }
});

test('new cards advance in source order inside every book', () => {
  const scrambled = [...newCards].reverse();
  const selected = selectReservoirCards(scrambled, now);
  for (const book of books) {
    const positions = selected.filter((item) => item.bookId === book)
      .map((item) => item.sourceOrder[0]);
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
    assert.deepEqual(positions, Array.from({ length: positions.length }, (_, index) => index));
  }
});

test('each source uses due reviews before chronological new intake', () => {
  const day = 24 * 60 * 60 * 1000;
  const cards = [
    ...newCards,
    card('due-now', 'A', 100, { isNew: false, dueAt: now - 1 }),
    card('due-day-two', 'B', 100, { isNew: false, dueAt: now + day }),
    card('future', 'C', 100, { isNew: false, dueAt: now + 4 * day }),
  ];
  const selected = selectReservoirCards(cards, now);
  const firstA = selected.find((item) => item.bookId === 'A');
  assert.equal(firstA.id, 'due-now');
  const secondSessionB = selected.slice(35, 70).filter((item) => item.bookId === 'B');
  assert.equal(secondSessionB[0].id, 'due-day-two');
  assert.ok(selected.slice(35, 70).some((item) => item.id === 'due-day-two'));
  assert.ok(!selected.some((item) => item.id === 'future'));
});
test('mobile reservoir sessions do not starve new cards behind due reviews', () => {
  const reviews = books.flatMap((book) => Array.from({ length: 50 }, (_, position) =>
    card(`review-${book}-${position}`, book, position, { isNew: false, dueAt: now - position })));
  const selected = selectReservoirCards([...reviews, ...newCards], now, 1);
  assert.equal(selected.length, 35);
  assert.equal(selected.filter((item) => item.isNew).length, 5);
});

test('one-source review backlog cannot monopolize a session', () => {
  const reviews = Array.from({ length: 80 }, (_, position) =>
    card(`review-${position}`, 'A', position, { isNew: false, dueAt: now - position }));
  const selected = selectReservoirCards([...reviews, ...newCards.filter((item) => item.bookId !== 'A')], now, 1);
  const counts = books.map((book) => selected.filter((item) => item.bookId === book).length);
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1);
});

test('empty books yield their places to books with eligible cards', () => {
  const selected = selectReservoirCards(newCards.filter((item) => item.bookId !== 'E'), now, 1);
  assert.equal(selected.length, 35);
  assert.ok(selected.every((item) => item.bookId !== 'E'));
});

test('whole-Rem bundles never expose more than 105 native cards', () => {
  const bundles = [
    ...Array.from({ length: 102 }, (_, index) => ({ remId: `single-${index}`, cardCount: 1 })),
    { remId: 'too-large-for-gap', cardCount: 5 },
    { remId: 'fills-gap', cardCount: 3 },
  ];
  const packed = packReservoirRems(bundles);
  assert.equal(packed.reduce((sum, bundle) => sum + bundle.cardCount, 0), 105);
  assert.ok(!packed.some((bundle) => bundle.remId === 'too-large-for-gap'));
  assert.ok(packed.some((bundle) => bundle.remId === 'fills-gap'));
});

console.log(`${checks} mobile-reservoir planning checks passed.`);
