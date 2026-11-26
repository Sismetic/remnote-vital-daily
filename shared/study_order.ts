/** Shared, synced Rem metadata. Both plugins read exactly this format.
 * Only new-card selection uses it; no card content, hierarchy or SRS is written.
 */
export const ORDER_PREFIX = 'RemNote · Orden de introducción\n';
export interface StudyOrder {
  version: 1; bookId: string; bookName: string; scopeId: string;
  runId: string; packageSha256: string; remIds: string[];
}
// Structural API keeps this transport compatible with both installed SDK versions.
interface OrderRem {
  _id: string; parent?: string | null; text: unknown;
  getChildrenRem(): Promise<OrderRem[]>;
  setText(text: string[]): Promise<void>;
  setParent(parent: string): Promise<void>;
  setEnablePractice(value: boolean): Promise<void>;
  getEnablePractice(): Promise<boolean>;
}
interface OrderPlugin {
  rem: { findOne(id: string): Promise<OrderRem | undefined>; createRem(): Promise<OrderRem | undefined> };
}
function plain(value: unknown): string {
  return Array.isArray(value) ? value.map((x) => typeof x === 'string' ? x : x?.text ?? '').join('') : '';
}
export function validateOrder(value: unknown, scopeId: string): StudyOrder {
  const p = value as StudyOrder;
  if (!p || p.version !== 1 || p.scopeId !== scopeId ||
      ['bookId', 'bookName', 'scopeId', 'runId', 'packageSha256'].some((k) =>
        typeof (p as any)[k] !== 'string' || !(p as any)[k].trim()) ||
      !/^[a-f0-9]{64}$/.test(p.packageSha256) || !Array.isArray(p.remIds) || !p.remIds.length ||
      p.remIds.some((id) => typeof id !== 'string' || !id || id.startsWith('new:')) ||
      new Set(p.remIds).size !== p.remIds.length) throw new Error('Invalid published study order');
  return p;
}
export async function readStudyOrder(plugin: OrderPlugin, scopeId: string) {
  const scope = await plugin.rem.findOne(scopeId);
  if (!scope) throw new Error('Study scope is inaccessible');
  const notes = (await scope.getChildrenRem()).filter((r) => plain(r.text).startsWith(ORDER_PREFIX));
  if (notes.length > 1) throw new Error('Duplicate published study orders');
  if (notes.length && await notes[0].getEnablePractice()) throw new Error('Study-order metadata must not be practiceable');
  const raw = notes.length ? plain(notes[0].text) : null;
  const order = raw ? validateOrder(JSON.parse(raw.slice(ORDER_PREFIX.length)), scopeId) : null;
  return { noteId: notes[0]?._id ?? null, raw, order };
}
async function ancestry(plugin: OrderPlugin, id: string) {
  const chain: OrderRem[] = [], seen = new Set<string>();
  let rem = await plugin.rem.findOne(id);
  while (rem) {
    if (seen.has(rem._id) || chain.length >= 80) throw new Error('Invalid study hierarchy');
    seen.add(rem._id); chain.unshift(rem);
    rem = rem.parent ? await plugin.rem.findOne(rem.parent) : undefined;
  }
  return chain;
}
export async function publishStudyOrder(plugin: OrderPlugin, value: unknown, expectedRaw: string | null) {
  const order = validateOrder(value, (value as StudyOrder)?.scopeId);
  const chain = await ancestry(plugin, order.scopeId);
  if (!chain.some((r) => r._id === order.bookId)) throw new Error('Scope lies outside the bound book');
  // An existing whole-book order must be revised as a whole, never silently shadowed by a pilot.
  for (const ancestor of chain.slice(0, -1)) {
    if ((await readStudyOrder(plugin, ancestor._id)).order) throw new Error('A broader study order already governs this scope');
  }
  for (const id of order.remIds) {
    const path = await ancestry(plugin, id);
    if (!path.some((r) => r._id === order.scopeId) || id === order.scopeId) {
      throw new Error('Study card lies outside the bound scope');
    }
  }
  const before = await readStudyOrder(plugin, order.scopeId);
  const raw = ORDER_PREFIX + JSON.stringify(order);
  if (before.raw === raw) return before; // Recovery after a successful write with a lost response.
  if (before.raw !== expectedRaw) throw new Error('Published study order changed since preflight');
  let note = before.noteId ? await plugin.rem.findOne(before.noteId) : undefined;
  if (!note) {
    note = await plugin.rem.createRem();
    if (!note) throw new Error('Could not create study-order metadata');
    await note.setEnablePractice(false);
    await note.setText([raw]);
    await note.setParent(order.scopeId);
  } else {
    await note.setEnablePractice(false);
    await note.setText([raw]);
  }
  const after = await readStudyOrder(plugin, order.scopeId);
  if (after.raw !== raw) throw new Error('Study-order read-back failed');
  return after;
}

/** Cached per inventory. Broadest validated scope wins over older child pilots. */
export function studyOrderResolver(plugin: OrderPlugin) {
  const reads = new Map<string, ReturnType<typeof readStudyOrder>>();
  const rems = new Map<string, Promise<OrderRem | undefined>>();
  const children = new Map<string, Promise<string[]>>();
  const find = (id: string) => {
    if (!rems.has(id)) rems.set(id, plugin.rem.findOne(id));
    return rems.get(id)!;
  };
  return async (id: string) => {
    const chain: OrderRem[] = [], seen = new Set<string>();
    let rem = await find(id);
    while (rem) {
      if (seen.has(rem._id) || chain.length >= 80) throw new Error('Invalid study hierarchy');
      seen.add(rem._id); chain.unshift(rem);
      rem = rem.parent ? await find(rem.parent) : undefined;
    }
    // An unbound book keeps its existing selector; a bound book cannot silently ignore a missing ID.
    for (let i = 0; i < chain.length - 1; i++) {
      if (!reads.has(chain[i]._id)) reads.set(chain[i]._id, readStudyOrder(plugin, chain[i]._id));
      const { order } = await reads.get(chain[i]._id)!;
      if (!order) continue;
      const bookIndex = chain.findIndex((r) => r._id === order.bookId);
      const rank = order.remIds.indexOf(id);
      if (rank < 0 || bookIndex < 0 || bookIndex > i) throw new Error('Published study order is stale; rebind the deck');
      const sourceOrder: number[] = [];
      for (let j = bookIndex; j < i; j++) {
        if (!children.has(chain[j]._id)) children.set(chain[j]._id,
          chain[j].getChildrenRem().then((items) => items.map((r) => r._id)));
        const position = (await children.get(chain[j]._id)!).indexOf(chain[j + 1]._id);
        if (position < 0) throw new Error('Study hierarchy changed during read');
        sourceOrder.push(position);
      }
      sourceOrder.push(rank);
      return { bookId: order.bookId, bookName: order.bookName, sourceOrder,
               orderRevision: order.scopeId + ':' + order.packageSha256 };
    }
    return undefined;
  };
}
