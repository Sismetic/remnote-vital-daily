import { DAILY_LIMIT, MIN_NEW_CARDS, balanced, localDay, type PlanCard } from './daily_plan';

export const RESERVOIR_SESSIONS = 3;
export const RESERVOIR_CARD_LIMIT = DAILY_LIMIT * RESERVOIR_SESSIONS;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ReservoirCard extends PlanCard {
  remId: string;
  sourceOrder: number[];
}

export interface ReservoirRemBundle {
  remId: string;
  cardCount: number;
}

/** Portals include whole Rems, so every generated card on a Rem must fit. */
export function packReservoirRems(
  bundles: ReservoirRemBundle[],
  limit = RESERVOIR_CARD_LIMIT,
): ReservoirRemBundle[] {
  const accepted: ReservoirRemBundle[] = [];
  let total = 0;
  for (const bundle of bundles) {
    if (bundle.cardCount <= 0 || bundle.cardCount > limit - total) continue;
    accepted.push(bundle);
    total += bundle.cardCount;
    if (total === limit) break;
  }
  return accepted;
}

function compareSourceOrder(a: ReservoirCard, b: ReservoirCard): number {
  const length = Math.max(a.sourceOrder.length, b.sourceOrder.length);
  for (let index = 0; index < length; index++) {
    const left = a.sourceOrder[index] ?? -1;
    const right = b.sourceOrder[index] ?? -1;
    if (left !== right) return left - right;
  }
  return a.id.localeCompare(b.id);
}

/**
 * Build several consecutive 35-card sessions. Each session gives due reviews
 * precedence, then fills the remaining places with new cards. Both pools are
 * round-robined across books while preserving source order inside every book.
 */
export function selectReservoirCards(
  cards: ReservoirCard[],
  now: number,
  sessions = RESERVOIR_SESSIONS,
): ReservoirCard[] {
  const selected: ReservoirCard[] = [];
  const selectedIds = new Set<string>();

  for (let session = 0; session < sessions; session++) {
    const sessionTime = now + session * DAY_MS;
    const day = localDay(sessionTime);
    const candidates = cards.filter((card) => !selectedIds.has(card.id));
    const bookIds = [...new Set(candidates.map((card) => card.bookId))].sort();
    const eligible = bookIds.flatMap((bookId) => {
      const bookCards = candidates.filter((card) => card.bookId === bookId);
      const due = bookCards
        .filter((card) => !card.isNew && card.dueAt !== undefined && card.dueAt <= sessionTime)
        .sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0) || compareSourceOrder(a, b));
      const fresh = bookCards.filter((card) => card.isNew).sort(compareSourceOrder);
      return [...due, ...fresh];
    });
    const fresh = eligible.filter((card) => card.isNew);
    const baseline = balanced(eligible, DAILY_LIMIT, day) as ReservoirCard[];
    const reservedNew = Math.min(MIN_NEW_CARDS, fresh.length, baseline.length);
    const baselineIds = new Set(baseline.map((card) => card.id));
    const missingNew = reservedNew - baseline.filter((card) => card.isNew).length;
    const addedNew = balanced(fresh.filter((card) => !baselineIds.has(card.id)),
      Math.max(0, missingNew), day) as ReservoirCard[];
    const displacedDue = new Set((addedNew.length
      ? baseline.filter((card) => !card.isNew).slice(-addedNew.length)
      : []).map((card) => card.id));
    const kept = baseline.filter((card) => !displacedDue.has(card.id));
    const sessionCards = [...kept.filter((card) => !card.isNew),
      ...kept.filter((card) => card.isNew), ...addedNew];
    for (const card of sessionCards) {
      selected.push(card);
      selectedIds.add(card.id);
    }
  }

  return selected;
}
