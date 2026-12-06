// src/components/SourceFavicon.tsx — TypeScript / React WebView2 / Windows
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { api } from '../api';
import { CoverCache, createLimiter } from '../utils';

const faviconCache = new CoverCache({
  maxEntries: 360,
  maxBytes: 10 * 1024 * 1024,
  revoke: (url) => {
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore already-revoked URL.
      }
    }, 5000);
  },
});

const limit = createLimiter(6);
const inflight = new Map<string, Promise<string | undefined>>();
const missingUntil = new Map<string, number>();
let failureEpoch = 0;

export function clearFaviconFailures() {
  missingUntil.clear();
  failureEpoch += 1;
}

export function sourceHue(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + (name.codePointAt(i) ?? 0)) % 360;
  }
  return hash;
}

export function sourceInitial(title: string, source: string): string {
  const ch = Array.from((title || source).trim())[0];
  return ch ? ch.toLocaleUpperCase() : 'K';
}

function loadFavicon(source: string): Promise<string | undefined> {
  const key = source;
  const cached = faviconCache.get(key);
  if (cached) return Promise.resolve(cached);
  const blocked = missingUntil.get(key);
  if (blocked && blocked > Date.now()) return Promise.resolve(undefined);
  const existing = inflight.get(key);
  if (existing) return existing;

  const task = limit(() => api.faviconBinary(source))
    .then((res) => {
      missingUntil.delete(key);
      faviconCache.set(key, res);
      return res.url;
    })
    .catch(() => {
      missingUntil.set(key, Date.now() + 5 * 60 * 1000);
      return undefined;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, task);
  return task;
}

export function SourceFavicon({
  source,
  title,
  size = 'md',
  className = '',
}: {
  source: string;
  title?: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string | undefined>(() => faviconCache.get(source));
  const [epoch, setEpoch] = useState(failureEpoch);

  useEffect(() => {
    setEpoch(failureEpoch);
  }, [source]);

  useEffect(() => {
    const cached = faviconCache.get(source);
    if (cached) {
      setUrl(cached);
      return;
    }
    setUrl(undefined);
    const el = ref.current;
    if (!el) return;
    let alive = true;
    let started = false;
    let io: IntersectionObserver | undefined;
    const run = () => {
      if (started) return;
      started = true;
      io?.disconnect();
      void loadFavicon(source).then((loaded) => {
        if (alive && loaded) setUrl(loaded);
      });
    };
    if (typeof IntersectionObserver === 'undefined') {
      run();
    } else {
      io = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) run();
        },
        { rootMargin: '220px' },
      );
      io.observe(el);
    }
    return () => {
      alive = false;
      io?.disconnect();
    };
  }, [source, epoch]);

  const initial = sourceInitial(title ?? '', source);
  return (
    <span
      ref={ref}
      className={`source-favicon is-${size}${url ? ' has-image' : ''} ${className}`.trim()}
      data-source-favicon={source}
      style={{ '--tile-hue': sourceHue(source) } as CSSProperties}
      aria-hidden="true"
    >
      {url ? (
        <img
          alt=""
          src={url}
          draggable={false}
          onError={() => {
            missingUntil.set(source, Date.now() + 5 * 60 * 1000);
            setUrl(undefined);
          }}
        />
      ) : (
        <span className="source-favicon-fallback">{initial}</span>
      )}
    </span>
  );
}
