import type { PluginRem as Rem, ReactRNPlugin } from '@remnote/plugin-sdk';
import { studyOrderResolver } from '../shared/study_order';
import { DAILY_LIMIT, localDay, milliseconds } from './daily_plan';
import { richTextToPlainText } from './priority_tags';
import { PODCAST_ROOT_TITLE, getPodcastTaggedRems } from './podcast_sources';
import { loadPriorityCards, mapConcurrent, practicedOnDay } from './vital_data';
import { mergeVitalV2Days, selectVitalV2Day,
  type VitalV2Card, type VitalV2SavedDay } from './vital_v2_plan';

interface VitalV2Pool {
  prepared: VitalV2Card[];
  storageKey: string;
  practicedIds: string[];
}

export interface VitalV2BookMap {
  version: 1;
  books: { id: string; name: string; roots: string[]; newCardOrder?: string[] }[];
}

const UNGROUPED_BOOK_ID = 'priority-tags:vital-v2:ungrouped';
const UNGROUPED_BOOK_NAME = 'Otros documentos VITAL';
const BOOK_MAP_PREFIX = 'priority-tags.vital-v2-book-map:';

function validateBookMap(value: unknown): VitalV2BookMap {
  if (!value || typeof value !== 'object') throw new Error('El mapa de libros debe ser un objeto JSON.');
  const map = value as VitalV2BookMap;
  if (map.version !== 1 || !Array.isArray(map.books)) throw new Error('El mapa necesita version: 1 y una lista books.');
  const ids = new Set<string>();
  const roots = new Set<string>();
  for (const book of map.books) {
    if (!book || typeof book.id !== 'string' || !book.id.trim() ||
        typeof book.name !== 'string' || !book.name.trim() || !Array.isArray(book.roots) ||
        !book.roots.length || book.roots.some((root) => typeof root !== 'string' || !root.trim()) ||
        (book.newCardOrder !== undefined && (!Array.isArray(book.newCardOrder) ||
          book.newCardOrder.some((id) => typeof id !== 'string' || !id.trim()) ||
          new Set(book.newCardOrder).size !== book.newCardOrder.length))) {
      throw new Error('Cada libro necesita id, name y una lista no vacía de roots.');
    }
    if (ids.has(book.id)) throw new Error(`Libro duplicado: ${book.id}`);
    ids.add(book.id);
    for (const root of book.roots) {
      if (roots.has(root)) throw new Error(`Documento asignado dos veces: ${root}`);
      roots.add(root);
    }
  }
  return map;
}

async function loadBookMap(plugin: ReactRNPlugin, namespace: string) {
  const key = `${BOOK_MAP_PREFIX}${namespace}`;
  const synced = await plugin.storage.getSynced<unknown>(key);
  if (synced !== undefined && synced !== null) return validateBookMap(synced);
  const local = await plugin.storage.getLocal<unknown>(key);
  return local === undefined || local === null ? { version: 1, books: [] } as VitalV2BookMap : validateBookMap(local);
}

export async function getVitalV2BookMap(plugin: ReactRNPlugin): Promise<VitalV2BookMap> {
  const { storageKey } = await loadPriorityCards(plugin, 'vital');
  const namespace = storageKey.slice(storageKey.lastIndexOf(':') + 1);
  return loadBookMap(plugin, namespace);
}

export async function saveVitalV2BookMap(plugin: ReactRNPlugin, json: string) {
  const map = validateBookMap(JSON.parse(json) as unknown);
  const { storageKey } = await loadPriorityCards(plugin, 'vital');
  const namespace = storageKey.slice(storageKey.lastIndexOf(':') + 1);
  const key = `${BOOK_MAP_PREFIX}${namespace}`;
  await plugin.storage.setSynced(key, map);
  await plugin.storage.setLocal(key, map);
  return map.books.length;
}

function resolveBooks(plugin: ReactRNPlugin, bookMap: VitalV2BookMap) {
  const rems = new Map<string, Promise<Rem | undefined>>();
  const children = new Map<string, Promise<string[]>>();
  const folders = new Map<string, Promise<boolean>>();
  const documents = new Map<string, Promise<boolean>>();
  const find = (id: string) => {
    if (!rems.has(id)) rems.set(id, plugin.rem.findOne(id));
    return rems.get(id)!;
  };
  const childIds = (rem: Rem) => {
    if (!children.has(rem._id)) children.set(rem._id, rem.children
      ? Promise.resolve(rem.children)
      : rem.getChildrenRem().then((items) => items.map((item) => item._id)));
    return children.get(rem._id)!;
  };
  const isFolder = (rem: Rem) => {
    if (!folders.has(rem._id)) folders.set(rem._id, rem.isFolder());
    return folders.get(rem._id)!;
  };
  const isDocument = (rem: Rem) => {
    if (!documents.has(rem._id)) documents.set(rem._id, rem.isDocument());
    return documents.get(rem._id)!;
  };
  return async (id: string) => {
    const chain: Rem[] = [];
    const seen = new Set<string>();
    let current: Rem | undefined = await find(id);
    while (current && !seen.has(current._id) && chain.length < 60) {
      seen.add(current._id); chain.push(current);
      current = current.parent ? await find(current.parent) : undefined;
    }
    chain.reverse();
    if (!chain.length) return undefined;
    const podcast = chain.some((rem) => richTextToPlainText(rem.text).trim() === PODCAST_ROOT_TITLE);
    if (podcast) return undefined;
    const mapped = bookMap.books.find((book) => chain.some((rem) => book.roots.includes(rem._id)));
    if (mapped) {
      const rootIndex = chain.findIndex((rem) => mapped.roots.includes(rem._id));
      const rootOrder = mapped.roots.indexOf(chain[rootIndex]._id);
      const hierarchyOrder = await pathOrder(chain, rootIndex, childIds);
      const explicitOrder = mapped.newCardOrder?.indexOf(id) ?? -1;
      const sourceOrder = explicitOrder >= 0
        ? [rootOrder, explicitOrder]
        : [rootOrder, Number.MAX_SAFE_INTEGER, ...hierarchyOrder];
      return { bookId: mapped.id, bookName: mapped.name, sourceOrder };
    }
    // Book decks live below a library folder. Standalone concept Rems and
    // Podcast cards do not become spurious one-card books.
    const folderFlags = await Promise.all(chain.slice(0, -1).map(isFolder));
    const lastFolder = folderFlags.lastIndexOf(true);
    if (lastFolder < 0) return {
      bookId: UNGROUPED_BOOK_ID, bookName: UNGROUPED_BOOK_NAME,
      sourceOrder: await pathOrder(chain, 0, childIds),
    };
    let bookIndex = -1;
    for (let i = lastFolder + 1; i < chain.length - 1; i++) {
      if (await isDocument(chain[i]) && !(await isFolder(chain[i]))) {
        bookIndex = i; break;
      }
    }
    if (bookIndex < 0) return {
      bookId: UNGROUPED_BOOK_ID, bookName: UNGROUPED_BOOK_NAME,
      sourceOrder: await pathOrder(chain, lastFolder + 1, childIds),
    };
    const book = chain[bookIndex];
    const sourceOrder = await pathOrder(chain, bookIndex, childIds);
    return {
      bookId: book._id,
      bookName: richTextToPlainText(book.text).trim().replace(/_/g, ' ').replace(/\s+/g, ' ') || 'Documento sin título',
      sourceOrder,
    };
  };
}

async function pathOrder(chain: Rem[], start: number, childIds: (rem: Rem) => Promise<string[]>) {
  const order: number[] = [];
  for (let i = start; i < chain.length - 1; i++) {
    const siblings = await childIds(chain[i]);
    const index = siblings.indexOf(chain[i + 1]._id);
    order.push(index < 0 ? Number.MAX_SAFE_INTEGER : index);
  }
  return order;
}

async function loadPool(plugin: ReactRNPlugin): Promise<VitalV2Pool> {
  const { cards, storageKey } = await loadPriorityCards(plugin, 'vital');
  const podcastIds = new Set((await getPodcastTaggedRems(plugin)).map((rem) => rem._id));
  const namespace = storageKey.slice(storageKey.lastIndexOf(':') + 1);
  const bookMap = await loadBookMap(plugin, namespace);
  const resolve = resolveBooks(plugin, bookMap);
  const published = studyOrderResolver(plugin);
  const day = localDay(Date.now());
  const practicedIds = cards.filter((card) => practicedOnDay(card, day)).map((card) => card._id);
  const prepared = (await mapConcurrent(cards, async (card) => {
    if (podcastIds.has(card.remId)) return undefined;
    const book = await published(card.remId) ?? await resolve(card.remId);
    return book ? {
      id: card._id, ...book,
      createdAt: milliseconds(card.createdAt) ?? 0,
      dueAt: milliseconds(card.nextRepetitionTime),
      isNew: !card.repetitionHistory?.length,
      practicedToday: practicedOnDay(card, day),
    } : undefined;
  })).filter((card): card is NonNullable<typeof card> => card !== undefined);
  return { prepared, practicedIds, storageKey: `priority-tags.vital-day-v3:${namespace}` };
}

async function readState(plugin: ReactRNPlugin, key: string, day: string) {
  const [synced, cached] = await Promise.all([
    plugin.storage.getSynced<VitalV2SavedDay>(key),
    plugin.storage.getLocal<VitalV2SavedDay>(key),
  ]);
  return mergeVitalV2Days(day, synced, cached);
}

async function saveState(plugin: ReactRNPlugin, key: string, state: VitalV2SavedDay) {
  const [synced, cached] = await Promise.all([
    plugin.storage.getSynced<VitalV2SavedDay>(key),
    plugin.storage.getLocal<VitalV2SavedDay>(key),
  ]);
  const serialized = JSON.stringify(state);
  if (JSON.stringify(synced) !== serialized) await plugin.storage.setSynced(key, state);
  if (JSON.stringify(cached) !== serialized) await plugin.storage.setLocal(key, state);
}

export async function buildVitalV2Catalog(plugin: ReactRNPlugin) {
  const pool = await loadPool(plugin);
  const now = Date.now(), day = localDay(now);
  const state = await readState(plugin, pool.storageKey, day);
  const practiced = new Set([
    ...(state?.practicedIds ?? []),
    ...pool.practicedIds,
  ]);
  const bookIds = [...new Set(pool.prepared.map((card) => card.bookId))];
  const books = bookIds.map((id) => {
    const cards = pool.prepared.filter((card) => card.bookId === id);
    return { id, name: cards[0]?.bookName ?? 'Libro sin título',
      total: cards.length,
      due: cards.filter((card) => !card.isNew && card.dueAt !== undefined && card.dueAt <= now).length,
      fresh: cards.filter((card) => card.isNew).length };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { books, total: pool.prepared.length, practicedCount: practiced.size,
    remaining: Math.max(0, DAILY_LIMIT - practiced.size),
    activeBookId: state?.bookId ?? null };
}

export async function buildVitalV2Plan(plugin: ReactRNPlugin, bookId: string | null) {
  const pool = await loadPool(plugin);
  if (bookId !== null && !pool.prepared.some((card) => card.bookId === bookId)) {
    throw new Error('Ese libro ya no tiene tarjetas VITAL activas. Actualiza la lista.');
  }
  const now = Date.now(), day = localDay(now);
  const previous = await readState(plugin, pool.storageKey, day);
  const result = selectVitalV2Day(pool.prepared, now, bookId, previous, pool.practicedIds);
  await saveState(plugin, pool.storageKey, result.state);
  const selected = new Set(result.cardIds);
  const scopeCards = pool.prepared.filter((card) => bookId === null || card.bookId === bookId);
  const planned = scopeCards.filter((card) => selected.has(card.id));
  return { ...result, bookId,
    newCardIds: result.cardIds.filter((id) => pool.prepared.find((card) => card.id === id)?.isNew),
    bookName: bookId === null ? 'Todos los libros' : scopeCards[0]?.bookName ?? 'Libro sin título',
    storageKey: pool.storageKey,
    totalCards: scopeCards.length,
    dueCount: planned.filter((card) => !card.isNew).length,
    newCount: planned.filter((card) => card.isNew).length,
    trackedIds: [...new Set([...result.cardIds, ...result.state.practicedIds])],
  };
}

export type VitalV2Plan = Awaited<ReturnType<typeof buildVitalV2Plan>>;

export async function recordVitalV2Progress(
  plugin: ReactRNPlugin, trackedIds: string[], day: string, storageKey: string,
) {
  const [cards, stored] = await Promise.all([
    plugin.card.findMany(trackedIds), readState(plugin, storageKey, day),
  ]);
  if (!stored || stored.day !== day) return undefined;
  const ids = [...new Set([
    ...stored.practicedIds,
    ...cards.filter((card) => practicedOnDay(card, day)).map((card) => card._id),
  ])];
  await saveState(plugin, storageKey, {
    ...stored,
    practicedIds: ids,
    selectedIds: stored.selectedIds.filter((id) => !ids.includes(id)),
  });
  return ids.length;
}
