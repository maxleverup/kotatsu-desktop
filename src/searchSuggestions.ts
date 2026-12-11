// src/searchSuggestions.ts — pure TypeScript search suggestion matching
import type { Source } from './api';
import type { MangaSeed, TagItem } from './types';

const RECENT_QUERIES_KEY = 'kotatsu.recentQueries.v1';

export interface LocalSuggestionSet {
  localManga: MangaSeed[];
  matchingSources: Source[];
  matchingTags: { source: string; tag: TagItem }[];
}

export function normalizeSearchSuggestPayload(raw: unknown): MangaSeed[] {
  if (Array.isArray(raw)) return raw as MangaSeed[];
  if (raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)) {
    return (raw as { items: MangaSeed[] }).items;
  }
  return [];
}

export function loadRecentQueries(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_QUERIES_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((v): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 200).slice(0, 8);
  } catch {
    return [];
  }
}

export function recordRecentQuery(
  query: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): string[] {
  const clean = query.trim().slice(0, 200);
  if (!clean) return loadRecentQueries(storage);
  const existing = loadRecentQueries(storage);
  const norm = clean.toLocaleLowerCase('vi');
  const next = [clean, ...existing.filter((item) => item.toLocaleLowerCase('vi') !== norm)].slice(0, 8);
  try {
    storage?.setItem(RECENT_QUERIES_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota errors.
  }
  return next;
}

export function removeRecentQuery(
  query: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): string[] {
  const norm = query.trim().toLocaleLowerCase('vi');
  const next = loadRecentQueries(storage).filter((item) => item.toLocaleLowerCase('vi') !== norm);
  try {
    storage?.setItem(RECENT_QUERIES_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota errors.
  }
  return next;
}

export function buildLocalSuggestions(
  query: string,
  localItems: MangaSeed[] = [],
  sources: Source[] = [],
): LocalSuggestionSet {
  const q = query.normalize('NFKC').trim().toLocaleLowerCase('vi');
  if (!q) return { localManga: [], matchingSources: [], matchingTags: [] };
  const seen = new Set<string>();
  const localManga: MangaSeed[] = [];
  const tagMap = new Map<string, { source: string; tag: TagItem }>();
  for (const m of localItems) {
    for (const tag of m.tags ?? []) {
      const titleNorm = tag.title?.normalize('NFKC').trim().toLocaleLowerCase('vi') ?? '';
      if (tag.key && titleNorm && titleNorm.includes(q) && !tagMap.has(titleNorm)) {
        tagMap.set(titleNorm, { source: m.source, tag });
      }
    }
    const key = `${m.source}:${m.id}`;
    if (seen.has(key)) continue;
    const hay = [
      m.title,
      ...(m.altTitles ?? []),
      ...(m.authors ?? []),
      ...(m.tags ?? []).map((t) => t.title),
    ]
      .filter(Boolean)
      .join(' ')
      .normalize('NFKC')
      .toLocaleLowerCase('vi');
    if (hay.includes(q)) {
      seen.add(key);
      localManga.push(m);
    }
  }
  const matchingSources = sources
    .filter((s) => `${s.title} ${s.name}`.normalize('NFKC').toLocaleLowerCase('vi').includes(q))
    .slice(0, 4);
  return {
    localManga: localManga.slice(0, 8),
    matchingSources,
    matchingTags: Array.from(tagMap.values()).slice(0, 8),
  };
}
