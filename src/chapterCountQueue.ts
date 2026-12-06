// src/chapterCountQueue.ts — TypeScript / Automatic viewport chapter-count enrichment
import type { ChapterCountItem, MangaSeed } from './types';

const itemCountKey = ({ source, id }: Pick<MangaSeed, 'source' | 'id'>) => `${source}:${id}`;

export interface ChapterCountDeps {
  resolve: (manga: MangaSeed) => Promise<{ mangaHandle: string }>;
  chapterCounts: (handles: string[]) => Promise<{ items: ChapterCountItem[] }>;
  onCounts: (patch: Record<string, number>) => void;
  debounceMs?: number;
  batchGapMs?: number;
  busyRetryMs?: number;
}

export function createChapterCountQueue(deps: ChapterCountDeps) {
  const debounceMs = deps.debounceMs ?? 25;
  const batchGapMs = deps.batchGapMs ?? 20;
  const busyRetryMs = deps.busyRetryMs ?? 250;

  const doneOrInFlight = new Set<string>();
  const blockedSources = new Set<string>();
  const pending = new Map<string, MangaSeed>();
  let running = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = (delay: number) => {
    if (disposed || running || !pending.size) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void drain();
    }, delay);
  };

  const drain = async () => {
    if (disposed || running || !pending.size) return;
    running = true;
    let nextDelay = batchGapMs;
    try {
      while (!disposed && pending.size > 0) {
        const all = Array.from(pending.entries());
        const batchEntries = all.slice(-20).reverse();
        for (const [k] of batchEntries) pending.delete(k);

        const eligible = batchEntries
          .map(([k, m]) => ({ key: k, manga: m }))
          .filter(({ manga }) => !blockedSources.has(manga.source));
        if (!eligible.length) continue;

        const handles = new Map<string, { key: string; manga: MangaSeed }>();
        const needsResolve = eligible.filter((x) => !x.manga.mangaHandle);
        for (const item of eligible) {
          if (item.manga.mangaHandle) handles.set(item.manga.mangaHandle, item);
        }

        if (needsResolve.length) {
          for (let i = 0; i < needsResolve.length && !disposed; i += 10) {
            const chunk = needsResolve.slice(i, i + 10);
            await Promise.all(
              chunk.map(async (item) => {
                try {
                  const resolved = await deps.resolve(item.manga);
                  if (resolved?.mangaHandle) {
                    handles.set(resolved.mangaHandle, item);
                  } else {
                    doneOrInFlight.add(item.key);
                  }
                } catch (err) {
                  if (/protected|HTTP (401|403|503)/i.test(String(err))) {
                    blockedSources.add(item.manga.source);
                  }
                  doneOrInFlight.add(item.key);
                }
              }),
            );
          }
        }

        const handleList = Array.from(handles.keys());
        if (!handleList.length || disposed) continue;

        try {
          const { items } = await deps.chapterCounts(handleList);
          if (disposed) return;
          const patch: Record<string, number> = {};
          const seenHandles = new Set<string>();
          for (const res of items) {
            seenHandles.add(res.mangaHandle);
            const entry = handles.get(res.mangaHandle);
            if (!entry) continue;
            doneOrInFlight.add(entry.key);
            if (res.status === 'ok' && res.chaptersCount !== undefined) {
              patch[entry.key] = res.chaptersCount;
            } else if (res.status === 'blocked') {
              blockedSources.add(entry.manga.source);
            }
          }
          for (const [h, entry] of handles) {
            if (!seenHandles.has(h)) doneOrInFlight.add(entry.key);
          }
          if (Object.keys(patch).length > 0) deps.onCounts(patch);
        } catch (err) {
          if (/chapter_count_busy|HTTP 503/i.test(String(err))) {
            for (const item of eligible) {
              doneOrInFlight.delete(item.key);
              pending.set(item.key, item.manga);
            }
            nextDelay = busyRetryMs;
            break;
          }
          for (const item of eligible) doneOrInFlight.add(item.key);
        }

        if (pending.size > 0 && !disposed) {
          await new Promise((r) => setTimeout(r, batchGapMs));
        }
      }
    } finally {
      running = false;
      if (!disposed && pending.size > 0) schedule(nextDelay);
    }
  };

  const enqueue = (manga: MangaSeed) => {
    if (disposed || manga.chaptersCount !== undefined) return;
    if (!manga.source || !manga.id || blockedSources.has(manga.source)) return;
    if (!manga.mangaHandle && !manga.url && !manga.publicUrl) return;
    const key = itemCountKey(manga);
    if (doneOrInFlight.has(key)) return;
    if (pending.has(key)) pending.delete(key);
    pending.set(key, manga);
    schedule(debounceMs);
  };

  const clearBlocked = () => {
    blockedSources.clear();
  };

  const dispose = () => {
    disposed = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    pending.clear();
  };

  return { enqueue, clearBlocked, dispose };
}

type QueueInstance = ReturnType<typeof createChapterCountQueue>;

let sharedQueue: QueueInstance | null = null;
let sharedObserver: IntersectionObserver | null = null;
const observedTargets = new WeakMap<Element, MangaSeed>();

function getObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  if (!sharedObserver) {
    sharedObserver = new IntersectionObserver(
      (entries) => {
        if (!sharedQueue) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const manga = observedTargets.get(entry.target);
          if (manga) {
            sharedQueue.enqueue(manga);
            sharedObserver?.unobserve(entry.target);
            observedTargets.delete(entry.target);
          }
        }
      },
      { rootMargin: '200px 120px' },
    );
  }
  return sharedObserver;
}

export function configureChapterCountQueue(deps: ChapterCountDeps): () => void {
  sharedQueue?.dispose();
  const queue = createChapterCountQueue(deps);
  sharedQueue = queue;
  return () => {
    if (sharedQueue === queue) sharedQueue = null;
    queue.dispose();
  };
}

export function clearBlockedChapterSources() {
  sharedQueue?.clearBlocked();
}

export function observeMangaChapterCount(el: Element | null, manga: MangaSeed): () => void {
  if (!el || !sharedQueue || manga.chaptersCount !== undefined) return () => {};
  const observer = getObserver();
  if (!observer) {
    sharedQueue.enqueue(manga);
    return () => {};
  }
  observedTargets.set(el, manga);
  observer.observe(el);
  return () => {
    observedTargets.delete(el);
    observer.unobserve(el);
  };
}
