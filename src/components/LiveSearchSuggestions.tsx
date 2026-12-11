// src/components/LiveSearchSuggestions.tsx — TypeScript React / Tauri WebView2 / Windows
import React from 'react';
import { History as HistoryIcon, X } from 'lucide-react';
import type { MangaSeed, TagItem } from '../types';
import type { Api, Source } from '../api';
import { CoverImage } from './CoverImage';
import { SourceFavicon } from './SourceFavicon';
import { buildLocalSuggestions, loadRecentQueries, normalizeSearchSuggestPayload, removeRecentQuery } from '../searchSuggestions';
import { useI18n } from '../i18n';

export function LiveSearchSuggestions({
  query,
  open,
  api,
  sources,
  localItems = [],
  onOpenManga,
  onOpenSource,
  onOpenTag,
  onPickQuery,
  onSubmitGlobal,
  onClose,
}: {
  query: string;
  open: boolean;
  api: Api;
  sources: Source[];
  localItems?: MangaSeed[];
  onOpenManga: (manga: MangaSeed, source?: string) => void;
  onOpenSource?: (source: Source) => void;
  onOpenTag?: (source: string, tag: TagItem) => void;
  onPickQuery?: (query: string) => void;
  onSubmitGlobal?: () => void;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const [remote, setRemote] = React.useState<MangaSeed[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [recentQueries, setRecentQueries] = React.useState<string[]>(() => loadRecentQueries());
  const seqRef = React.useRef(0);
  const trimmed = query.trim();

  React.useEffect(() => {
    if (open) setRecentQueries(loadRecentQueries());
  }, [open, trimmed]);

  React.useEffect(() => {
    if (!open || trimmed.length < 2) {
      seqRef.current += 1;
      setRemote([]);
      setLoading(false);
      return;
    }
    const seq = ++seqRef.current;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void api
        .searchSuggest(trimmed, 10)
        .then((items) => {
          if (seqRef.current === seq) {
            setRemote(normalizeSearchSuggestPayload(items));
            setLoading(false);
          }
        })
        .catch(() => {
          if (seqRef.current === seq) {
            setRemote([]);
            setLoading(false);
          }
        });
    }, 240);
    return () => window.clearTimeout(timer);
  }, [api, open, trimmed]);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const { localManga, matchingSources, matchingTags } = buildLocalSuggestions(trimmed, localItems, sources);
  const qNorm = trimmed.normalize('NFKC').toLocaleLowerCase(lang);
  const remoteTags: { source: string; tag: TagItem }[] = [];
  const seenTagNames = new Set(matchingTags.map((x) => x.tag.title.normalize('NFKC').toLocaleLowerCase(lang)));
  const safeRemote = normalizeSearchSuggestPayload(remote);
  if (qNorm) {
    for (const m of safeRemote) {
      for (const t of m.tags ?? []) {
        const tn = t.title?.normalize('NFKC').trim().toLocaleLowerCase(lang) ?? '';
        if (t.key && tn && tn.includes(qNorm) && !seenTagNames.has(tn)) {
          seenTagNames.add(tn);
          remoteTags.push({ source: m.source, tag: t });
          if (matchingTags.length + remoteTags.length >= 8) break;
        }
      }
      if (matchingTags.length + remoteTags.length >= 8) break;
    }
  }
  const allTags = [...matchingTags, ...remoteTags].slice(0, 8);
  const localKeys = new Set(localManga.map((m) => `${m.source}:${m.id}`));
  const shelfItems = [...localManga, ...safeRemote.filter((m) => !localKeys.has(`${m.source}:${m.id}`))].slice(0, 12);
  const filteredRecents = trimmed
    ? recentQueries.filter((r) => r.toLocaleLowerCase(lang).includes(qNorm))
    : recentQueries;
  const sourceTitle = (code: string) => sources.find((s) => s.name === code)?.title ?? code;

  if (!trimmed && filteredRecents.length === 0) return null;

  const nothingYet =
    !!trimmed && !loading && shelfItems.length === 0 && matchingSources.length === 0 && allTags.length === 0 && filteredRecents.length === 0;

  return (
    <div className="search-suggest-popover" role="listbox" aria-label={t('suggest.listAria')}>
      {allTags.length > 0 && (
        <div className="suggest-tags-row" aria-label={t('suggest.tagsAria')}>
          {allTags.map(({ source, tag }) => (
            <button
              key={`tag-${tag.key}-${tag.title}`}
              type="button"
              className="suggest-tag-chip"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onClose();
                if (onOpenTag) onOpenTag(source, tag);
                else onPickQuery?.(tag.title);
              }}
            >
              {tag.title}
            </button>
          ))}
        </div>
      )}
      {trimmed.length >= 1 && (loading || shelfItems.length > 0) && (
        <div className="suggest-section">
          <div className="suggest-heading">
            <span>{t('suggest.mangaHeading')}</span>
            {loading && <span className="suggest-spinner">{t('suggest.searching')}</span>}
          </div>
          {shelfItems.length > 0 && (
            <div className="suggest-manga-strip">
              {shelfItems.map((m) => (
                <button
                  key={`sg-${m.source}-${m.id}`}
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="suggest-cover-card"
                  title={`${m.title} · ${sourceTitle(m.source)}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    onClose();
                    onOpenManga(m, m.source);
                  }}
                >
                  <div className="suggest-cover-box">
                    <CoverImage manga={m} />
                    {m.chaptersCount !== undefined && (
                      <span className="chapter-count-badge">{m.chaptersCount}</span>
                    )}
                  </div>
                  <strong>{m.title}</strong>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {matchingSources.length > 0 && onOpenSource && (
        <div className="suggest-section">
          <div className="suggest-heading">{t('suggest.sourcesHeading')}</div>
          {matchingSources.map((s) => (
            <button
              key={`src-${s.name}`}
              type="button"
              role="option"
              aria-selected={false}
              className="suggest-item suggest-source-item"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onClose();
                onOpenSource(s);
              }}
            >
              <SourceFavicon source={s.name} title={s.title} size="md" />
              <div className="suggest-meta">
                <strong>{s.title}</strong>
                <span>{t('suggest.openCatalogOf', { title: s.title })}</span>
              </div>
            </button>
          ))}
        </div>
      )}
      {filteredRecents.length > 0 && (
        <div className="suggest-section">
          <div className="suggest-heading">{t('suggest.recentHeading')}</div>
          {filteredRecents.slice(0, 5).map((r) => (
            <div className="suggest-recent-row" key={`rec-${r}`}>
              <button
                type="button"
                className="suggest-recent-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onClose();
                  onPickQuery?.(r);
                }}
              >
                <HistoryIcon size={15} aria-hidden="true" />
                <span>{r}</span>
              </button>
              <button
                type="button"
                className="suggest-recent-del icon-button"
                aria-label={t('suggest.removeRecentAria', { query: r })}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  setRecentQueries(removeRecentQuery(r));
                }}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}
      {nothingYet && (
        <div className="suggest-empty">{t('suggest.emptyFor', { query: trimmed })}</div>
      )}
      {!!trimmed && onSubmitGlobal && (
        <button
          type="button"
          className="suggest-footer-btn"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onClose();
            onSubmitGlobal();
          }}
        >
          {t('suggest.searchAllFor', { query: trimmed })}
        </button>
      )}
    </div>
  );
}
