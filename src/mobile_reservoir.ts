import type { Card, PluginRem as Rem, ReactRNPlugin } from '@remnote/plugin-sdk';
import { localDay, milliseconds } from './daily_plan';
import { getVitalV2BookMap, type VitalV2BookMap } from './vital_v2_data';
import { loadPriorityCards, mapConcurrent, type DailyPriority } from './vital_data';
import { richTextToPlainText } from './priority_tags';
import { getPodcastTaggedRems, loadPodcastSources, PODCAST_ROOT_TITLE } from './podcast_sources';
import {
  RESERVOIR_CARD_LIMIT,
  RESERVOIR_SESSIONS,
  packReservoirRems,
  selectReservoirCards,
  type ReservoirCard,
} from './reservoir_plan';

const PARENT_TITLE = 'Priority Review Queue';
const RESERVOIR_VERSION = 6;
// Keep the existing key so the stored version can trigger regeneration.
const LAST_SYNC_KEY = 'priority-tags.mobile-reservoir-v5:last-sync';

const RESERVOIRS = [
  { key: 'vital', title: '🔥 Práctica móvil · VITAL' },
  { key: 'important', title: '⭐ Práctica móvil · IMPORTANTE' },
  { key: 'podcast', title: '🧭 Práctica móvil · PODCASTS' },
] as const;

type ReservoirKey = typeof RESERVOIRS[number]['key'];
import { studyOrderResolver } from '../shared/study_order';
interface BookInfo { bookId: string; bookName: string; sourceOrder: number[] }
interface SyncStamp { version: number; day: string }

let syncPromise: Promise<MobileReservoirResult[]> | undefined;

async function findExact(plugin: ReactRNPlugin, title: string): Promise<Rem | undefined> {
  const top = await plugin.rem.findByName([title], null);
  if (top && richTextToPlainText(top.text).trim() === title) return top;
  const matches = await plugin.search.search([title], undefined, { numResults: 100 });
  return matches.find((rem) => richTextToPlainText(rem.text).trim() === title);
}

function resolver(plugin: ReactRNPlugin, bookMap: VitalV2BookMap) {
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
  const pathOrder = async (chain: Rem[], start: number) => {
    const order: number[] = [];
    for (let index = start; index < chain.length - 1; index++) {
      const siblings = await childIds(chain[index]);
      const position = siblings.indexOf(chain[index + 1]._id);
      order.push(position < 0 ? Number.MAX_SAFE_INTEGER : position);
    }
    return order;
  };

  return async (id: string): Promise<BookInfo | undefined> => {
    const chain: Rem[] = [];
    const seen = new Set<string>();
    let current = await find(id);
    while (current && !seen.has(current._id) && chain.length < 60) {
      seen.add(current._id);
      chain.push(current);
      current = current.parent ? await find(current.parent) : undefined;
    }
    chain.reverse();
    if (!chain.length) return undefined;

    const podcastRootIndex = chain.findIndex((rem) =>
      richTextToPlainText(rem.text).trim() === PODCAST_ROOT_TITLE);
    if (podcastRootIndex >= 0) return undefined;

    const mapped = bookMap.books.find((book) => chain.some((rem) => book.roots.includes(rem._id)));
    if (mapped) {
      const rootIndex = chain.findIndex((rem) => mapped.roots.includes(rem._id));
      const rootOrder = mapped.roots.indexOf(chain[rootIndex]._id);
      const explicitOrder = mapped.newCardOrder?.indexOf(id) ?? -1;
      return {
        bookId: mapped.id,
        bookName: mapped.name,
        sourceOrder: explicitOrder >= 0
          ? [rootOrder, explicitOrder]
          : [rootOrder, Number.MAX_SAFE_INTEGER, ...(await pathOrder(chain, rootIndex))],
      };
    }

    const folderFlags = await Promise.all(chain.slice(0, -1).map(isFolder));
    const lastFolder = folderFlags.lastIndexOf(true);
    let bookIndex = -1;
    for (let index = Math.max(0, lastFolder + 1); index < chain.length - 1; index++) {
      if (await isDocument(chain[index]) && !(await isFolder(chain[index]))) {
        bookIndex = index;
        break;
      }
    }
    if (bookIndex < 0) bookIndex = Math.max(0, lastFolder + 1);
    const book = chain[bookIndex];
    return {
      bookId: book?._id ?? 'priority-tags:ungrouped',
      bookName: book ? richTextToPlainText(book.text).trim() || 'Otros documentos' : 'Otros documentos',
      sourceOrder: await pathOrder(chain, bookIndex),
    };
  };
}

async function prepareCards(
  plugin: ReactRNPlugin,
  priority: DailyPriority,
  podcast: boolean,
): Promise<ReservoirCard[]> {
  const day = localDay(Date.now());
  if (podcast) {
    const { linked } = await loadPodcastSources(plugin);
    return linked.flatMap(({ rem, source, cards }) => cards.map((card): ReservoirCard => ({
      id: card._id,
      remId: rem._id,
      bookId: source.document._id,
      bookName: richTextToPlainText(source.document.text).trim() || 'Podcast sin título',
      sourceOrder: [source.order, milliseconds(card.createdAt) ?? 0],
      createdAt: milliseconds(card.createdAt) ?? 0,
      ...(milliseconds(card.nextRepetitionTime) === undefined ? {} :
        { dueAt: milliseconds(card.nextRepetitionTime) }),
      isNew: !card.repetitionHistory?.length,
      practicedToday: (card.repetitionHistory ?? []).some((review) => {
        const time = milliseconds(review.date);
        return time !== undefined && localDay(time) === day;
      }),
    })));
  }
  const [{ cards }, bookMap] = await Promise.all([
    loadPriorityCards(plugin, priority),
    getVitalV2BookMap(plugin),
  ]);
  const resolve = resolver(plugin, bookMap);
  const published = studyOrderResolver(plugin);
  const podcastIds = new Set((await getPodcastTaggedRems(plugin)).map((rem) => rem._id));
  const prepared = await mapConcurrent(cards, async (card: Card): Promise<ReservoirCard | undefined> => {
    if (podcastIds.has(card.remId)) return undefined;
    const book = await published(card.remId) ?? await resolve(card.remId);
    if (!book) return undefined;
    const dueAt = milliseconds(card.nextRepetitionTime);
    return {
      id: card._id,
      remId: card.remId,
      ...book,
      createdAt: milliseconds(card.createdAt) ?? 0,
      ...(dueAt === undefined ? {} : { dueAt }),
      isNew: !card.repetitionHistory?.length,
      practicedToday: (card.repetitionHistory ?? []).some((review) => {
        const time = milliseconds(review.date);
        return time !== undefined && localDay(time) === day;
      }),
    };
  });
  return prepared.filter((card): card is ReservoirCard => card !== undefined);
}

async function selectedFor(plugin: ReactRNPlugin, key: ReservoirKey) {
  const cards = key === 'podcast'
    ? await prepareCards(plugin, 'vital', true)
    : await prepareCards(plugin, key, false);
  // One spare session supplies replacement Rems when a multi-card Rem would
  // cross the real 105-card portal limit.
  return selectReservoirCards(cards, Date.now(), RESERVOIR_SESSIONS + 1);
}

async function ensureDocument(plugin: ReactRNPlugin, parent: Rem, title: string) {
  let doc = await findExact(plugin, title);
  if (!doc) {
    doc = await plugin.rem.createRem();
    if (!doc) throw new Error(`No pude crear ${title}.`);
    await doc.setText([title]);
    await doc.setIsDocument(true);
    await doc.setParent(parent);
  }
  return doc;
}

async function documentPortals(doc: Rem) {
  const children = await doc.getChildrenRem();
  const types = await mapConcurrent(children, async (child) => ({
    child, type: await child.getType(),
  }));
  // getPortalType() is undefined for ordinary portals in the current SDK.
  return types.filter((item) => item.type === 6).map((item) => item.child);
}

async function replacePortal(plugin: ReactRNPlugin, doc: Rem, selected: ReservoirCard[]) {
  const candidateRemIds = [...new Set(selected.map((card) => card.remId))];
  const sources = new Map<string, Rem>();
  const resolvedBundles = await mapConcurrent(candidateRemIds, async (remId) => {
    const source = await plugin.rem.findOne(remId);
    if (!source) return undefined;
    sources.set(remId, source);
    return { remId, cardCount: (await source.getCards()).length };
  });
  const bundles = resolvedBundles.filter((bundle): bundle is NonNullable<typeof bundle> => bundle !== undefined);
  const accepted = packReservoirRems(bundles, RESERVOIR_CARD_LIMIT);
  const desired = new Set(accepted.map((bundle) => bundle.remId));
  const matches = async (portal: Rem) => {
    const members = await portal.getPortalDirectlyIncludedRem();
    const ids = new Set(members.map((rem) => rem._id));
    return members.length === desired.size && ids.size === desired.size &&
      [...desired].every((id) => ids.has(id));
  };
  const oldPortals = await documentPortals(doc);
  oldPortals.sort((a, b) => a._id.localeCompare(b._id));
  const matching = await mapConcurrent(oldPortals, matches);
  let portal = oldPortals.find((_, index) => matching[index]);
  if (!portal) {
    const replacement = await plugin.rem.createPortal();
    if (!replacement) throw new Error('No pude crear el portal de la reserva móvil.');
    try {
      await replacement.setParent(doc);
      await mapConcurrent(accepted, async ({ remId }) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            sources.get(remId)!.addToPortal(replacement),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error(`No respondió el Rem ${remId}.`)), 5_000);
            }),
          ]);
        } catch (error) {
          console.warn('[Priority Tags] Could not add Rem to mobile reservoir', remId, error);
        } finally {
          clearTimeout(timer);
        }
      });
      if (!await matches(replacement)) {
        throw new Error('La reserva móvil no coincidió con la selección.');
      }
    } catch (error) {
      await replacement.remove();
      throw error;
    }
    portal = replacement;
  }
  // The verified portal holds references. Removing obsolete portals leaves the originals intact.
  const portalId = portal._id;
  for (const old of oldPortals.filter((item) => item._id !== portalId)) await old.remove();
  const remaining = await documentPortals(doc);
  if (remaining.length !== 1 || remaining[0]._id !== portalId) {
    throw new Error('No pude dejar un solo portal en la reserva móvil.');
  }
  return {
    cardCount: accepted.reduce((sum, bundle) => sum + bundle.cardCount, 0),
    remCount: accepted.length,
    accepted,
  };
}

export interface MobileReservoirResult {
  key: ReservoirKey;
  title: string;
  cardCount: number;
  remCount: number;
  books: { id: string; name: string; count: number }[];
}

async function runSync(plugin: ReactRNPlugin): Promise<MobileReservoirResult[]> {
  await plugin.app.waitForInitialSync();
  const parent = await findExact(plugin, PARENT_TITLE);
  if (!parent) throw new Error(`No encontré ${PARENT_TITLE}.`);
  const results: MobileReservoirResult[] = [];
  for (const config of RESERVOIRS) {
    const selected = await selectedFor(plugin, config.key);
    if (config.key === 'podcast') {
      const legacy = await findExact(plugin, '🧭 Práctica móvil · PERSONALES');
      if (legacy?.parent === parent._id) await legacy.setText([config.title]);
    }
    const doc = await ensureDocument(plugin, parent, config.title);
    const membership = await replacePortal(plugin, doc, selected);
    const acceptedIds = new Set(membership.accepted.map((bundle) => bundle.remId));
    const acceptedCards = selected.filter((card) => acceptedIds.has(card.remId));
    const bundleCount = new Map(membership.accepted.map((bundle) => [bundle.remId, bundle.cardCount]));
    const books = [...new Set(acceptedCards.map((card) => card.bookId))].map((id) => ({
      id,
      name: acceptedCards.find((card) => card.bookId === id)?.bookName ?? id,
      count: [...new Set(acceptedCards.filter((card) => card.bookId === id).map((card) => card.remId))]
        .reduce((sum, remId) => sum + (bundleCount.get(remId) ?? 0), 0),
    })).sort((a, b) => a.name.localeCompare(b.name));
    results.push({
      ...config,
      cardCount: membership.cardCount,
      remCount: membership.remCount,
      books,
    });
  }
  await plugin.storage.setLocal(LAST_SYNC_KEY, {
    version: RESERVOIR_VERSION,
    day: localDay(Date.now()),
  });
  return results;
}

export async function syncMobileReservoirs(plugin: ReactRNPlugin, force = false): Promise<MobileReservoirResult[]> {
  if (syncPromise) {
    const result = await syncPromise;
    return force && !result.length ? syncMobileReservoirs(plugin, true) : result;
  }
  // Claim the lock before the asynchronous freshness check, including on automatic refresh.
  syncPromise = (async () => {
    if (!force) {
      const stamp = await plugin.storage.getLocal<SyncStamp>(LAST_SYNC_KEY);
      if (stamp?.version === RESERVOIR_VERSION && stamp.day === localDay(Date.now())) return [];
    }
    return runSync(plugin);
  })();
  try {
    return await syncPromise;
  } finally {
    syncPromise = undefined;
  }
}
