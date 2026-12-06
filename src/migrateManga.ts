// src/migrateManga.ts — TypeScript / manga source migration planner / WebView2
import type {ChapterItem} from './types.ts';
import {calcMangaProgress} from './utils.ts';

export type MigrationDbPayload = {
  chapterId?: string;
  page?: number;
  scroll?: number;
  percent?: number;
  chapters?: number;
  bookmarkChapterMap?: Record<string, string>;
};

export type MigrationPlan = {
  dbMigration: MigrationDbPayload;
  readChapterIds: string[];
  targetChapterId?: string;
  targetChapterLabel?: string;
  targetChaptersCount: number;
};

export function parseChapterNumberFallback(chapter: Pick<ChapterItem, 'number' | 'title'>): number | undefined {
  if (typeof chapter.number === 'number' && Number.isFinite(chapter.number) && chapter.number > 0) {
    return chapter.number;
  }
  const title = chapter.title?.trim();
  if (!title) return undefined;
  const keywordMatch = /(?:ch(?:apter|\.)?|chương|chuong|tập|tap|ep\.?|episode|第)\s*(\d+(?:\.\d+)?)/i.exec(title)
    ?? /(\d+(?:\.\d+)?)\s*(?:話|话|화)/.exec(title)
    ?? /(?:^|\s|#)(\d+(?:\.\d+)?)(?=\s*(?:$|:|-|\.|–))/.exec(title);
  if (!keywordMatch) return undefined;
  const parsed = Number(keywordMatch[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export function pickPreferredBranch(chapters: ReadonlyArray<ChapterItem>, preferredBranch?: string | null): string {
  const counts = new Map<string, number>();
  for (const ch of chapters) {
    const branch = ch.branch ?? '';
    counts.set(branch, (counts.get(branch) ?? 0) + 1);
  }
  if (preferredBranch !== undefined && preferredBranch !== null && (counts.get(preferredBranch) ?? 0) > 0) {
    return preferredBranch;
  }
  let bestBranch = '';
  let bestCount = -1;
  for (const [branch, count] of counts) {
    if (count > bestCount || (count === bestCount && branch === '')) {
      bestBranch = branch;
      bestCount = count;
    }
  }
  return bestBranch;
}

export function sortBranchChapters(chapters: ReadonlyArray<ChapterItem>, branch: string): ChapterItem[] {
  return chapters
    .map((c, i) => ({c, i}))
    .filter(({c}) => (c.branch ?? '') === branch)
    .sort((a, b) => (a.c.number ?? Infinity) - (b.c.number ?? Infinity) || a.i - b.i)
    .map(({c}) => c);
}

export function findMatchingTargetChapter(
  oldChapter: Pick<ChapterItem, 'number' | 'title'> | undefined,
  oldIndex: number,
  targetChapters: ReadonlyArray<ChapterItem>,
): {chapter: ChapterItem; index: number} {
  if (targetChapters.length === 0) {
    throw new Error('Nguồn mới chưa có danh sách chương để chuyển tiến trình.');
  }
  if (oldChapter) {
    const targetNumber = parseChapterNumberFallback(oldChapter);
    if (targetNumber !== undefined) {
      const exactIdx = targetChapters.findIndex(candidate => {
        const candNumber = parseChapterNumberFallback(candidate);
        return candNumber !== undefined && Math.abs(candNumber - targetNumber) < 1e-4;
      });
      if (exactIdx >= 0) {
        return {chapter: targetChapters[exactIdx], index: exactIdx};
      }
    }
  }
  if (oldIndex >= 0 && oldIndex < targetChapters.length) {
    return {chapter: targetChapters[oldIndex], index: oldIndex};
  }
  const lastIndex = targetChapters.length - 1;
  return {chapter: targetChapters[lastIndex], index: lastIndex};
}

function clampPercent(percent: unknown): number | undefined {
  return typeof percent === 'number' && Number.isFinite(percent) && percent >= 0 && percent <= 1 ? percent : undefined;
}

export function planMangaMigration(input: {
  oldChapters?: ReadonlyArray<ChapterItem>;
  newChapters: ReadonlyArray<ChapterItem>;
  history?: {chapterId?: string; page?: number; scroll?: number; percent?: number};
  bookmarks?: ReadonlyArray<{chapter_id: string}>;
  oldReadChapterIds?: ReadonlyArray<string>;
}): MigrationPlan {
  if (!input.newChapters.length) {
    throw new Error('Nguồn mới chưa có danh sách chương để chuyển tiến trình.');
  }
  const hasOldChapters = Boolean(input.oldChapters && input.oldChapters.length > 0);
  const oldById = new Map<string, ChapterItem>();
  if (input.oldChapters) {
    for (const ch of input.oldChapters) oldById.set(ch.id, ch);
  }

  let oldBranch = '';
  let oldSorted: ChapterItem[] = [];
  if (hasOldChapters && input.oldChapters) {
    const histChapter = input.history?.chapterId ? oldById.get(input.history.chapterId) : undefined;
    oldBranch = histChapter ? (histChapter.branch ?? '') : pickPreferredBranch(input.oldChapters);
    oldSorted = sortBranchChapters(input.oldChapters, oldBranch);
  }

  const targetBranch = pickPreferredBranch(input.newChapters, hasOldChapters ? oldBranch : undefined);
  const targetSorted = sortBranchChapters(input.newChapters, targetBranch);

  const dbMigration: MigrationDbPayload = {};
  const readSet = new Set<string>();
  let targetChapter: ChapterItem | undefined;
  let targetIndex = -1;
  let targetChapterLabel: string | undefined;

  if (input.history) {
    const pct = clampPercent(input.history.percent);
    if (hasOldChapters && oldSorted.length > 0) {
      let oldIndex = oldSorted.findIndex(c => c.id === input.history?.chapterId);
      if (oldIndex < 0) {
        oldIndex = pct !== undefined
          ? Math.min(oldSorted.length - 1, Math.max(0, Math.round((oldSorted.length - 1) * pct)))
          : 0;
      }
      const matched = findMatchingTargetChapter(oldSorted[oldIndex], oldIndex, targetSorted);
      targetChapter = matched.chapter;
      targetIndex = matched.index;
    } else {
      targetIndex = pct !== undefined
        ? Math.min(targetSorted.length - 1, Math.max(0, Math.round((targetSorted.length - 1) * pct)))
        : 0;
      targetChapter = targetSorted[targetIndex];
    }

    const page = Math.max(0, Math.trunc(input.history.page ?? 0));
    const scroll = Math.max(0, Math.trunc(input.history.scroll ?? 0));
    const percent = targetIndex === 0 && page === 0 && scroll === 0 && (pct ?? 0) === 0
      ? 0
      : calcMangaProgress(targetIndex, targetSorted.length, 0, 1);

    dbMigration.chapterId = targetChapter.id;
    dbMigration.page = page;
    dbMigration.scroll = scroll;
    dbMigration.percent = percent;
    dbMigration.chapters = targetSorted.length;

    const num = targetChapter.number ?? parseChapterNumberFallback(targetChapter);
    targetChapterLabel = targetChapter.title || (num !== undefined ? `Chương ${num}` : `Chương ${targetIndex + 1}`);

    for (let i = 0; i < targetIndex; i++) {
      readSet.add(targetSorted[i].id);
    }
  }

  if (input.bookmarks?.length) {
    const bookmarkMap: Record<string, string> = {};
    for (const mark of input.bookmarks) {
      if (!mark.chapter_id || bookmarkMap[mark.chapter_id]) continue;
      if (hasOldChapters) {
        const oldCh = oldById.get(mark.chapter_id);
        const branchChapters = oldCh ? sortBranchChapters(input.oldChapters!, oldCh.branch ?? '') : oldSorted;
        const idx = branchChapters.findIndex(c => c.id === mark.chapter_id);
        const matched = findMatchingTargetChapter(oldCh, idx >= 0 ? idx : 0, targetSorted);
        bookmarkMap[mark.chapter_id] = matched.chapter.id;
      } else {
        bookmarkMap[mark.chapter_id] = (targetChapter ?? targetSorted[0]).id;
      }
    }
    if (Object.keys(bookmarkMap).length > 0) {
      dbMigration.bookmarkChapterMap = bookmarkMap;
    }
  }

  if (input.oldReadChapterIds?.length && hasOldChapters) {
    for (const oldId of input.oldReadChapterIds) {
      const oldCh = oldById.get(oldId);
      if (!oldCh) continue;
      const branchChapters = sortBranchChapters(input.oldChapters!, oldCh.branch ?? '');
      const idx = branchChapters.findIndex(c => c.id === oldId);
      const matched = findMatchingTargetChapter(oldCh, idx, targetSorted);
      readSet.add(matched.chapter.id);
    }
  }

  return {
    dbMigration,
    readChapterIds: [...readSet],
    targetChapterId: targetChapter?.id,
    targetChapterLabel,
    targetChaptersCount: targetSorted.length,
  };
}
