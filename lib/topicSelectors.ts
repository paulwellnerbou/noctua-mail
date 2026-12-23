import { listTopics } from "@/lib/topics";

export function normalizeStringList(values?: string[] | null) {
  return Array.from(
    new Set((values ?? []).map((value) => value.trim()).filter(Boolean))
  );
}

/** Turns topic ids or names into ids. Throws for an unknown or ambiguous name. */
export async function resolveTopicSelectors(accountId: string, selectors: string[]) {
  const normalizedSelectors = normalizeStringList(selectors);
  if (normalizedSelectors.length === 0) return [];

  const topics = await listTopics(accountId);
  const topicById = new Map<string, (typeof topics)[number]>(
    topics.map((topic) => [topic.id, topic] as const)
  );
  const topicsByName = new Map<string, (typeof topics)[number][]>();
  topics.forEach((topic) => {
    const key = topic.name.trim().toLowerCase();
    const list = topicsByName.get(key) ?? [];
    list.push(topic);
    topicsByName.set(key, list);
  });

  const resolvedIds: string[] = [];
  normalizedSelectors.forEach((selector) => {
    const exactId = topicById.get(selector);
    if (exactId) {
      resolvedIds.push(exactId.id);
      return;
    }

    const byName = topicsByName.get(selector.toLowerCase()) ?? [];
    if (byName.length === 1) {
      resolvedIds.push(byName[0]!.id);
      return;
    }
    if (byName.length > 1) {
      throw new Error(`Topic selector "${selector}" is ambiguous; use an exact topic ID.`);
    }
    throw new Error(`Unknown topic selector "${selector}".`);
  });

  return Array.from(new Set(resolvedIds));
}

export function appendTopicTerms(query: string, topicIds: string[]) {
  const topicTerms = topicIds.map((topicId) => `topic:${topicId}`);
  return [...[query.trim()].filter(Boolean), ...topicTerms].join(" ").trim();
}
