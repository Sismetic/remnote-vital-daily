import type { Card, PluginRem as Rem, ReactRNPlugin } from '@remnote/plugin-sdk';
import { richTextToPlainText } from './priority_tags';
import { mapConcurrent } from './vital_data';

export const PODCAST_ROOT_TITLE = 'Podcasts';

export interface PodcastSource {
  document: Rem;
  order: number;
}

async function findExact(plugin: ReactRNPlugin, title: string): Promise<Rem | undefined> {
  const top = await plugin.rem.findByName([title], null);
  if (top && richTextToPlainText(top.text).trim() === title) return top;
  const matches = await plugin.search.search([title], undefined, { numResults: 100 });
  return matches.find((rem) => richTextToPlainText(rem.text).trim() === title);
}

export async function getPodcastTaggedRems(plugin: ReactRNPlugin): Promise<Rem[]> {
  const tag = await findExact(plugin, 'podcast');
  return tag ? tag.taggedRem() : [];
}

export async function loadPodcastSources(plugin: ReactRNPlugin) {
  const root = await findExact(plugin, PODCAST_ROOT_TITLE);
  if (!root) throw new Error(`No encontré la carpeta “${PODCAST_ROOT_TITLE}”.`);
  const descendants = await root.getDescendants();
  const documentEntries = (await mapConcurrent(descendants.map((rem, order) => ({ rem, order })),
    async ({ rem, order }) =>
      await rem.isDocument() && !(await rem.isFolder()) ? { rem, order } : undefined))
    .filter((entry): entry is { rem: Rem; order: number } => entry !== undefined);
  const sources = new Map<string, PodcastSource>(documentEntries.map(({ rem, order }) =>
    [rem._id, { document: rem, order }]));
  const tagged = await getPodcastTaggedRems(plugin);
  const linked = (await mapConcurrent(tagged, async (rem) => {
    if (!(await rem.getEnablePractice())) return undefined;
    const source = (await rem.getSources()).map((item) => sources.get(item._id))
      .find((item): item is PodcastSource => item !== undefined);
    if (!source) return undefined;
    return { rem, source, cards: await rem.getCards() };
  })).filter((item): item is { rem: Rem; source: PodcastSource; cards: Card[] } => item !== undefined);
  return { root, sources, linked };
}
