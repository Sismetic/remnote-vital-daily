const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const compiled = esbuild.transformSync(
  fs.readFileSync(path.join(__dirname, '../src/personal_plan.ts'), 'utf8'),
  { loader: 'ts', format: 'cjs' },
).code;
const dailySource = esbuild.transformSync(
  fs.readFileSync(path.join(__dirname, '../src/daily_plan.ts'), 'utf8'),
  { loader: 'ts', format: 'cjs' },
).code;
const dailyModule = { exports: {} };
new Function('module', 'exports', dailySource)(dailyModule, dailyModule.exports);
const fakeRequire = (request) => {
  if (request === './daily_plan') return dailyModule.exports;
  throw new Error(`Unexpected require: ${request}`);
};
const personalModule = { exports: {} };
new Function('module', 'exports', 'require', compiled)(personalModule, personalModule.exports, fakeRequire);
const { mergePersonalDays, selectPersonalDay } = personalModule.exports;
const { DAILY_LIMIT, localDay } = dailyModule.exports;

const now = new Date(2026, 9, 24, 11).getTime();
const day = localDay(now);
const card = (id, topicId, sequence, fields = {}) => ({
  id,
  topicId,
  topicName: topicId,
  sequence,
  bookId: topicId,
  bookName: topicId,
  createdAt: sequence,
  isNew: true,
  practicedToday: false,
  ...fields,
});
const bronze = Array.from({ length: 60 }, (_, index) => card(`b${index}`, 'bronze', index));
const egypt = Array.from({ length: 60 }, (_, index) => card(`e${index}`, 'egypt', index));
let tests = 0;
function test(name, work) { work(); tests++; console.log(`PASS ${name}`); }

test('one selected topic receives at most 35 cards in chronological order', () => {
  const plan = selectPersonalDay([...bronze, ...egypt], now, 'bronze');
  assert.equal(plan.cardIds.length, DAILY_LIMIT);
  assert.deepEqual(plan.cardIds, bronze.slice(0, DAILY_LIMIT).map((item) => item.id));
});

test('due reviews precede chronological new cards', () => {
  const due = card('due', 'bronze', 58, { isNew: false, dueAt: now - 1000 });
  const plan = selectPersonalDay([...bronze.slice(0, 40), due], now, 'bronze');
  assert.equal(plan.cardIds[0], 'due');
  assert.deepEqual(plan.cardIds.slice(1), bronze.slice(0, DAILY_LIMIT - 1).map((item) => item.id));
});
test('a podcast backlog preserves five places for new cards', () => {
  const due = Array.from({ length: 50 }, (_, i) =>
    card(`due${i}`, 'bronze', i, { isNew: false, dueAt: now - i }));
  const plan = selectPersonalDay([...due, ...bronze], now, 'bronze');
  assert.equal(plan.cardIds.filter((id) => id.startsWith('due')).length, 30);
  assert.deepEqual(plan.cardIds.slice(30), bronze.slice(0, 5).map((item) => item.id));
});

test('switching topic keeps the global quota and releases unstudied reservations', () => {
  const first = selectPersonalDay([...bronze, ...egypt], now, 'bronze');
  first.state.practicedIds = first.cardIds.slice(0, 12);
  const changed = [...bronze, ...egypt].map((item) => first.state.practicedIds.includes(item.id)
    ? { ...item, practicedToday: true, isNew: false, dueAt: now + 86400000 }
    : item);
  const second = selectPersonalDay(changed, now, 'egypt', first.state);
  assert.equal(second.practicedCount, 12);
  assert.equal(second.cardIds.length, DAILY_LIMIT - 12);
  assert.ok(second.cardIds.every((id) => id.startsWith('e')));
});

test('reopening the same topic preserves the allocation', () => {
  const first = selectPersonalDay([...bronze, ...egypt], now, 'bronze');
  const next = selectPersonalDay([...bronze, ...egypt], now, 'bronze', first.state);
  assert.deepEqual(next.cardIds, first.cardIds);
});

test('practice in another topic consumes the shared budget', () => {
  const practicedEgypt = egypt.slice(0, 20).map((item) => ({
    ...item, practicedToday: true, isNew: false, dueAt: now + 86400000,
  }));
  const plan = selectPersonalDay([...bronze, ...practicedEgypt, ...egypt.slice(20)], now, 'bronze');
  assert.equal(plan.practicedCount, 20);
  assert.equal(plan.cardIds.length, DAILY_LIMIT - 20);
});

test('forgotten cards can retry without consuming another place', () => {
  const first = selectPersonalDay([...bronze, ...egypt], now, 'bronze');
  const retryId = first.cardIds[0];
  const changed = [...bronze, ...egypt].map((item) => item.id === retryId
    ? { ...item, practicedToday: true, isNew: false, dueAt: now - 1 }
    : item);
  const next = selectPersonalDay(changed, now, 'bronze', first.state);
  assert.equal(next.practicedCount, 1);
  assert.equal(next.cardIds.length, DAILY_LIMIT);
  assert.ok(next.cardIds.includes(retryId));
});

test('synced states merge practice without reopening quota', () => {
  const merged = mergePersonalDays(day,
    { version: 1, day, topicId: 'bronze', selectedIds: ['b2', 'b3'], practicedIds: ['b0'] },
    { version: 1, day, topicId: 'egypt', selectedIds: ['e2'], practicedIds: ['e0'] });
  assert.deepEqual(merged.practicedIds, ['b0', 'e0']);
  assert.equal(merged.topicId, 'egypt');
  assert.deepEqual(merged.selectedIds, ['b2', 'b3', 'e2']);
});

test('a new local day restores the 35-card budget', () => {
  const first = selectPersonalDay([...bronze, ...egypt], now, 'bronze');
  first.state.practicedIds = [...first.cardIds];
  const next = selectPersonalDay([...bronze, ...egypt], now + 86400000, 'egypt', first.state);
  assert.equal(next.cardIds.length, DAILY_LIMIT);
});

console.log(`${tests} personal-plan checks passed; no real cards modified.`);
