const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { transformSync } = require('esbuild');

function loadTs(file, imports = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
  const { code } = transformSync(source, { loader: 'ts', format: 'cjs' });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', code)(module, module.exports, (name) => {
    assert.ok(Object.hasOwn(imports, name), `Unexpected import ${name}`);
    return imports[name];
  });
  return module.exports;
}

const daily = loadTs('daily_plan.ts');
const reservoir = loadTs('reservoir_plan.ts', { './daily_plan': daily });
const titles = {
  vital: '🔥 Práctica móvil · VITAL',
  important: '⭐ Práctica móvil · IMPORTANTE',
  podcast: '🧭 Práctica móvil · PODCASTS',
};

function fixture() {
  const syncStampKey = 'priority-tags.mobile-reservoir-v5:last-sync';
  const local = new Map([[syncStampKey, { version: 5, day: daily.localDay(Date.now()) }]]);
  const rems = new Map();
  const books = new Map();
  let creates = 0;
  let writes = 0;
  let starts = 0;
  let rejectAdd;
  let retainOnRemove;

  const addRem = (id, text = [], cards = []) => {
    const rem = {
      _id: id,
      text,
      getCards: async () => cards,
      addToPortal: async (portal) => {
        if (rejectAdd === id) throw Error(`Rejected ${id}`);
        portal.members.push(rem);
      },
    };
    rems.set(id, rem);
    return rem;
  };
  const portal = (id, members = []) => ({
    _id: id,
    members: [...members],
    getType: async () => 6,
    async getPortalDirectlyIncludedRem() { return [...this.members]; },
    async setParent(doc) { doc.children.push(this); this.doc = doc; },
    async remove() {
      if (retainOnRemove === this._id) return;
      this.doc.children = this.doc.children.filter(({ _id }) => _id !== id);
    },
  });

  addRem('root', ['Priority Review Queue']);
  const docs = Object.fromEntries(Object.entries(titles).map(([key, title]) => {
    const doc = addRem(`doc-${key}`, [title]);
    doc.children = [];
    doc.getChildrenRem = async () => [...doc.children];
    return [key, doc];
  }));
  const source = addRem('podcast-episode', ['Episode']);
  const cards = {};
  const linked = [];
  const first = [];
  for (const key of Object.keys(docs)) {
    // Rem zero generates two scheduler cards and comes first despite being created last.
    const rows = Array.from({ length: 106 }, (_, position) => {
      const remId = `${key}-${position}`;
      const pair = Array.from({ length: position === 0 ? 2 : 1 }, (_, index) => ({
        _id: `card-${remId}-${index}`,
        remId,
        createdAt: Date.now() - position * 1000,
        repetitionHistory: [],
      }));
      const rem = addRem(remId, [], pair);
      books.set(remId, { bookId: key, bookName: key, sourceOrder: [position] });
      return { rem, cards: pair, source: { document: source, order: position } };
    });
    cards[key] = rows.slice().reverse().flatMap((row) => row.cards);
    first.push(rows[0].rem);
    if (key === 'podcast') linked.push(...rows);
  }
  const remList = (key, count) => Array.from({ length: count }, (_, i) => rems.get(`${key}-${i}`));
  const seed = async (key, id, ids) => {
    const item = portal(id, ids);
    await item.setParent(docs[key]);
    return item;
  };
  const plugin = {
    rem: {
      findByName: async ([title]) => [...rems.values()].find((rem) => rem.text[0] === title),
      findOne: async (id) => rems.get(id),
      createPortal: async () => portal(`portal-${++creates}`),
    },
    search: { search: async () => [] },
    app: { waitForInitialSync: async () => { starts++; } },
    storage: {
      getLocal: async (key) => local.get(key),
      setLocal: async (key, value) => { local.set(key, value); writes++; },
    },
  };
  const { syncMobileReservoirs } = loadTs('mobile_reservoir.ts', {
    './daily_plan': daily,
    './reservoir_plan': reservoir,
    './vital_v2_data': { getVitalV2BookMap: async () => ({ books: [] }) },
    './vital_data': {
      loadPriorityCards: async (_, key) => ({ cards: cards[key] }),
      mapConcurrent: async (items, worker) => Promise.all(items.map(worker)),
    },
    './priority_tags': { richTextToPlainText: (text) => text.join('') },
    './podcast_sources': {
      loadPodcastSources: async () => ({ linked }),
      getPodcastTaggedRems: async () => linked.map((row) => row.rem),
    },
    '../shared/study_order': { studyOrderResolver: () => async (id) => books.get(id) },
  });
  return { docs, seed, remList, first, sync: (force) => syncMobileReservoirs(plugin, force),
    counts: () => ({ creates, writes, starts }), stamp: () => local.get(syncStampKey),
    failAdd: (id) => { rejectAdd = id; }, ignoreRemove: (id) => { retainOnRemove = id; } };
}

test('regenerates an older reservation, retaining an exact duplicate survivor and counting scheduler cards', async () => {
  const f = fixture();
  await f.seed('vital', 'oversized', f.remList('vital', 106));
  await f.seed('important', 'z-duplicate', f.remList('important', 104));
  const survivor = await f.seed('important', 'a-survivor', f.remList('important', 104));
  await f.seed('podcast', 'too-many-cards-for-105-rems', f.remList('podcast', 105));
  const originalCards = JSON.stringify(await Promise.all(f.first.map((rem) => rem.getCards())));
  const [results, repeated] = await Promise.all([f.sync(), f.sync(true), f.sync()]);
  assert.equal(results, repeated);
  assert.deepEqual(f.counts(), { creates: 2, writes: 1, starts: 1 });
  assert.equal(f.docs.important.children[0], survivor);
  for (const { key, remCount, cardCount } of results) {
    assert.equal(f.docs[key].children.length, 1);
    const members = await f.docs[key].children[0].getPortalDirectlyIncludedRem();
    assert.deepEqual(new Set(members), new Set(f.remList(key, 104)));
    const schedulerCards = (await Promise.all(members.map((rem) => rem.getCards()))).flat();
    assert.ok(schedulerCards.every((card) => members.some((rem) => rem._id === card.remId)));
    assert.equal(new Set(schedulerCards.map((card) => card._id)).size, 105);
    assert.equal(cardCount, 105);
    assert.equal(remCount, 104);
  }
  assert.equal(JSON.stringify(await Promise.all(f.first.map((rem) => rem.getCards()))), originalCards);
  assert.deepEqual(await f.sync(), []);
  const [, manual] = await Promise.all([f.sync(), f.sync(true)]);
  assert.equal(manual.length, 3);
  assert.deepEqual(f.counts(), { creates: 2, writes: 2, starts: 2 });
});

test('a partial replacement leaves the older portal and permits a safe retry', async () => {
  const f = fixture();
  const previous = await f.seed('vital', 'previous', f.remList('vital', 106));
  f.failAdd('vital-0');
  await assert.rejects(f.sync(), /no coincidió/);
  assert.deepEqual(f.docs.vital.children, [previous]);
  assert.equal(f.stamp().version, 5);
  f.failAdd(undefined);
  assert.equal((await f.sync()).length, 3);
  assert.equal(f.docs.vital.children.length, 1);
  assert.ok(!f.docs.vital.children.includes(previous));
});

test('an obsolete portal left visible blocks success and the retry reuses the verified portal', async () => {
  const f = fixture();
  await f.seed('vital', 'previous', f.remList('vital', 106));
  f.ignoreRemove('previous');
  await assert.rejects(f.sync(), /un solo portal/);
  assert.equal(f.docs.vital.children.length, 2);
  const verified = f.docs.vital.children[1];
  assert.equal(f.stamp().version, 5);
  f.ignoreRemove(undefined);
  assert.equal((await f.sync()).length, 3);
  assert.deepEqual(f.docs.vital.children, [verified]);
  assert.equal(f.counts().creates, 3);
});
