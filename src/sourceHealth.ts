// src/sourceHealth.ts — TypeScript / source status persistence / WebView2
export type SourceHealthStatus = 'ok' | 'empty' | 'protected' | 'error';
export type SourceHealthEntry = {status:SourceHealthStatus; count:number; latencyMs:number; checkedAt:number};
export type SourceHealthMap = Record<string, SourceHealthEntry>;
export type SourceHealthUpdate = {source:string} & Omit<SourceHealthEntry,'checkedAt'>;
const key = 'kotatsu_source_health_v1';
const statusSet = new Set<unknown>(['ok','empty','protected','error']);
const sourceName = (name:string) => /^[A-Z0-9_]{1,80}$/.test(name);
function valid(value:unknown): value is SourceHealthEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string,unknown>;
  return statusSet.has(entry.status) && ['count','latencyMs','checkedAt'].every(k => typeof entry[k] === 'number' && Number.isFinite(entry[k]) && entry[k] >= 0);
}
export function loadSourceHealth():SourceHealthMap {
  try {
    const raw:unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([name,value]) => sourceName(name) && valid(value)));
  } catch { return {}; }
}
export function saveSourceHealth(map:SourceHealthMap):void {
  try { localStorage.setItem(key, JSON.stringify(map)); } catch { /* settings remain usable without local storage */ }
}
export function markSourceHealth(map:SourceHealthMap, updates:ReadonlyArray<SourceHealthUpdate>, checkedAt = Date.now()):SourceHealthMap {
  const next = {...map};
  for (const {source,status,count,latencyMs} of updates) {
    const entry = {status,count,latencyMs,checkedAt};
    if (sourceName(source) && valid(entry) && (next[source]?.checkedAt ?? 0) <= checkedAt) next[source] = entry;
  }
  return next;
}
export function filterSourcesByHealth<T extends {name:string;isBroken:boolean}>(sources:ReadonlyArray<T>, health:SourceHealthMap,
  {onlyWorking=false,hideUnreachable=false,hideBroken=false}: {onlyWorking?:boolean;hideUnreachable?:boolean;hideBroken?:boolean}):T[] {
  return sources.filter(source => {
    const status = health[source.name]?.status;
    return !(hideBroken && source.isBroken) && (!onlyWorking || status === 'ok') &&
      !(hideUnreachable && (status === 'protected' || status === 'error'));
  });
}
