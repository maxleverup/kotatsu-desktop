// src/components/DiscoverView.tsx
// TSX / React WebView2 / Windows
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Check,Compass,Layers,MoreVertical,RefreshCw,RotateCcw,Search,SlidersHorizontal,X} from 'lucide-react';
import {api,type DiscoverDismissedRow,type DiscoverLibraryRow,type DismissedManga,type MangaOverride,type Source} from '../api';
import {type ChapterCounts,withChapterCount} from '../chapterFilter';
import {useBackHandler} from '../backNavigation';
import {recordRecentQuery} from '../searchSuggestions';
import type {DiscoverContentType,DiscoverForYouResult,DiscoverRow,DiscoverTopResult,DiscoverWindow,MangaSeed,ReaderSettings,TagItem} from '../types';
import {MangaGrid,type Card} from './MangaGrid';
import {LiveSearchSuggestions} from './LiveSearchSuggestions';
import {ThemeToggle} from './LibraryViews';
import {useI18n} from '../i18n';

const COMMON_GENRES = [
 'Action','Adventure','Comedy','Drama','Fantasy','Romance','Isekai','Reincarnation',
 'Martial arts','Slice of life','School life','Mystery','Horror','Psychological',
 'Supernatural','Sci-fi','Sports','Historical','Thriller','Villainess',
];
const TYPES:readonly {value:DiscoverContentType;label:string}[]=[
 {value:'MANGA',label:'Manga'},
 {value:'MANHWA',label:'Manhwa'},
 {value:'MANHUA',label:'Manhua'},
];
const WINDOWS:readonly DiscoverWindow[]=['day','week','month'];
const DISMISSED_TAGS_KEY='kotatsu.dismissedTags.v1';
const DISCOVER_CACHE_KEY='kotatsu.discoverCache.v1';
const FRESH_TTL_MS=20*60*1000;
const STALE_TTL_MS=24*60*60*1000;
const MAX_PERSISTED_CACHE=6;

type DiscoverCachedEntry={key:string;savedAt:number;data:DiscoverForYouResult|DiscoverTopResult};

function readPersistedDiscoverCache():Map<string,DiscoverCachedEntry>{
 const map=new Map<string,DiscoverCachedEntry>();
 try{
  const raw=localStorage.getItem(DISCOVER_CACHE_KEY);
  const arr=raw?JSON.parse(raw):null;
  if(!Array.isArray(arr))return map;
  const now=Date.now();
  for(const item of arr){
   if(item&&typeof item.key==='string'&&typeof item.savedAt==='number'&&item.data&&now-item.savedAt<STALE_TTL_MS){
    map.set(item.key,item as DiscoverCachedEntry);
   }
  }
 }catch{}
 return map;
}
function writePersistedDiscoverCache(cache:Map<string,DiscoverCachedEntry>){
 try{
  const now=Date.now();
  const list=Array.from(cache.values())
   .filter(e=>now-e.savedAt<STALE_TTL_MS)
   .sort((a,b)=>a.savedAt-b.savedAt)
   .slice(-MAX_PERSISTED_CACHE);
  localStorage.setItem(DISCOVER_CACHE_KEY,JSON.stringify(list));
 }catch{}
}

function loadDismissedTags():Record<string,string[]>{
 try{
  const raw=localStorage.getItem(DISMISSED_TAGS_KEY);
  const parsed=raw?JSON.parse(raw):null;
  return parsed&&typeof parsed==='object'?parsed as Record<string,string[]>: {};
 }catch{return {};}
}
function saveDismissedTag(key:string,tags:string[]){
 try{
  const map=loadDismissedTags();
  map[key]=tags;
  const entries=Object.entries(map).slice(-300);
  localStorage.setItem(DISMISSED_TAGS_KEY,JSON.stringify(Object.fromEntries(entries)));
 }catch{}
}
function normalizeTitleKey(title:string){
 return title.toLocaleLowerCase('vi').replace(/[^\p{L}\p{N}]+/gu,'');
}

export type DiscoverProps={
 visible:boolean;
 sources:Source[];
 enabledSources:string[];
 localSuggestItems:MangaSeed[];
 libraryRows:DiscoverLibraryRow[];
 dismissed:DismissedManga[];
 dismissedKeys:Set<string>;
 mangaOverrides:Record<string,MangaOverride>;
 chapterCounts:ChapterCounts;
 settings:ReaderSettings;
 update:(patch:Partial<ReaderSettings>)=>void;
 onOpenDetail:(manga:MangaSeed)=>void;
 onOpenSource:(source:string)=>void;
 onOpenTag:(source:string,tag:TagItem)=>void;
 onOpenSourcesTab:()=>void;
 onGlobalSearch:(query:string)=>void;
 onOpenAdvancedSearch?:()=>void;
 onDismissManga:(manga:MangaSeed)=>Promise<void>;
 onClearDismissed:()=>Promise<void>;
};

export function DiscoverView(p:DiscoverProps){
 const {t}=useI18n();
 const [tab,setTab]=useState<'for_you'|'top'>('for_you');
 const [win,setWin]=useState<DiscoverWindow>('day');
 const [typeFilter,setTypeFilter]=useState<DiscoverContentType|undefined>(undefined);
 const [genreFilter,setGenreFilter]=useState<string|undefined>(undefined);
 const [query,setQuery]=useState('');
 const [suggestOpen,setSuggestOpen]=useState(false);
 const [menuOpen,setMenuOpen]=useState(false);
 const [refreshNonce,setRefreshNonce]=useState(0);
 const cacheKey=`${tab}:${win}:${typeFilter??''}:${genreFilter??''}:${p.enabledSources.join(',')}`;
 const cacheRef=useRef<Map<string,DiscoverCachedEntry>|null>(null);
 if(!cacheRef.current)cacheRef.current=readPersistedDiscoverCache();
 const [forYou,setForYou]=useState<DiscoverForYouResult|undefined>(()=>cacheRef.current?.get(`for_you:day:::${p.enabledSources.join(',')}`)?.data as DiscoverForYouResult|undefined);
 const [top,setTop]=useState<DiscoverTopResult|undefined>();
 const [loading,setLoading]=useState(false);
 const [refreshing,setRefreshing]=useState(false);
 const [error,setError]=useState('');

 const forceNextRef=useRef(false);
 const prewarmedRef=useRef(false);
 const menuRef=useRef<HTMLDivElement>(null),menuTrigger=useRef<HTMLButtonElement>(null),reqRef=useRef(0);

 useEffect(()=>{if(!p.visible){setSuggestOpen(false);setMenuOpen(false);}},[p.visible]);
 useBackHandler(p.visible&&(suggestOpen||menuOpen),95,()=>{if(menuOpen)setMenuOpen(false);else setSuggestOpen(false);});
 useEffect(()=>{
  if(!menuOpen||!p.visible)return;
  const outside=(e:PointerEvent)=>{if(e.target instanceof Node&&!menuRef.current?.contains(e.target))setMenuOpen(false);};
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.defaultPrevented){e.preventDefault();setMenuOpen(false);menuTrigger.current?.focus();}};
  document.addEventListener('pointerdown',outside);
  document.addEventListener('keydown',escape);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
 },[menuOpen,p.visible]);

 const dismissedPayload=useMemo<DiscoverDismissedRow[]>(()=>{
  const tagMap=loadDismissedTags();
  return p.dismissed.map(d=>({source:d.source,mangaId:d.mangaId,title:d.title,tags:tagMap[d.key]??[]}));
 },[p.dismissed]);

 const dismissedTitleKeys=useMemo(()=>new Set(p.dismissed.map(d=>normalizeTitleKey(d.title)).filter(Boolean)),[p.dismissed]);

 useEffect(()=>{
  if(!p.visible)return;
  const cache=cacheRef.current!;
  const force=forceNextRef.current;
  forceNextRef.current=false;
  const hit=force?undefined:cache.get(cacheKey);
  const age=hit?Date.now()-hit.savedAt:Infinity;
  const hasCached=!!hit&&age<STALE_TTL_MS;
  if(hasCached&&hit){
   setError('');
   setLoading(false);
   if(tab==='for_you')setForYou(hit.data as DiscoverForYouResult);
   else setTop(hit.data as DiscoverTopResult);
   if(age<FRESH_TTL_MS){
    setRefreshing(false);
    return;
   }
  }
  const req=++reqRef.current;
  if(hasCached){setRefreshing(true);}else{setLoading(true);setRefreshing(false);}
  setError('');
  const commonPayload={
   sources:p.enabledSources,
   library:p.libraryRows,
   dismissed:dismissedPayload,
   type:typeFilter,
   genre:genreFilter,
   force,
  };
  const callPromise=tab==='for_you'
   ?api.discoverForYou(commonPayload)
   :api.discoverTop({...commonPayload,window:win});
  void callPromise.then(res=>{
   if(req!==reqRef.current)return;
   const entry:DiscoverCachedEntry={key:cacheKey,savedAt:Date.now(),data:res};
   cache.set(cacheKey,entry);
   writePersistedDiscoverCache(cache);
   if(tab==='for_you')setForYou(res as DiscoverForYouResult);
   else setTop(res as DiscoverTopResult);
  },err=>{
   if(req!==reqRef.current)return;
   if(!hasCached)setError(String(err));
  }).finally(()=>{
   if(req===reqRef.current){setLoading(false);setRefreshing(false);}
  });
 },[p.visible,cacheKey,tab,win,typeFilter,genreFilter,refreshNonce]);

 // Quietly pre-warm default "For you" recommendations once after launch if missing or stale.
 useEffect(()=>{
  if(p.visible||prewarmedRef.current||!p.sources.length)return;
  const cache=cacheRef.current!;
  const warmKey=`for_you:day:::${p.enabledSources.join(',')}`;
  const hit=cache.get(warmKey);
  if(hit&&Date.now()-hit.savedAt<FRESH_TTL_MS){prewarmedRef.current=true;return;}
  let cancelled=false;
  const timer=window.setTimeout(()=>{
   if(cancelled||prewarmedRef.current)return;
   prewarmedRef.current=true;
   void api.discoverForYou({sources:p.enabledSources,library:p.libraryRows,dismissed:dismissedPayload}).then(res=>{
    if(cancelled)return;
    const entry:DiscoverCachedEntry={key:warmKey,savedAt:Date.now(),data:res};
    cache.set(warmKey,entry);
    writePersistedDiscoverCache(cache);
    if(cacheKey===warmKey)setForYou(res);
   },()=>{prewarmedRef.current=false;});
  },1200);
  return()=>{cancelled=true;window.clearTimeout(timer);};
 },[p.visible,p.sources.length,p.enabledSources,p.libraryRows,dismissedPayload,cacheKey]);

 const handleRefresh=()=>{
  setMenuOpen(false);
  cacheRef.current?.clear();
  try{localStorage.removeItem(DISCOVER_CACHE_KEY);}catch{}
  forceNextRef.current=true;
  setRefreshNonce(n=>n+1);
 };

 const handleDismiss=useCallback((manga:MangaSeed)=>{
  const tags=(manga.tags??[]).map(t=>t.title).filter(Boolean);
  if(tags.length)saveDismissedTag(`${manga.source}:${manga.id}`,tags);
  void p.onDismissManga(manga);
 },[p.onDismissManga]);

 const isItemVisible=useCallback((m:MangaSeed)=>{
  if(p.dismissedKeys.has(`${m.source}:${m.id}`))return false;
  const k=normalizeTitleKey(m.title);
  return !k||!dismissedTitleKeys.has(k);
 },[p.dismissedKeys,dismissedTitleKeys]);

 const toCard=useCallback((m:MangaSeed,prefix:string,rank?:number):Card=>{
  const ov=p.mangaOverrides[`${m.source}:${m.id}`];
  const merged:MangaSeed={
   ...withChapterCount(m,p.chapterCounts),
   title:ov?.title||m.title,
   coverUrl:ov?.coverUrl||m.coverUrl,
   contentRating:ov?.contentRating||m.contentRating,
  };
  return {
   key:`${prefix}:${m.source}:${m.id}`,
   manga:merged,
   rank,
   open:()=>p.onOpenDetail(merged),
   onRemove:()=>handleDismiss(merged),
   removeIcon:'dismiss',
   removeLabel:t('discover.dismissLabel'),
  };
 },[p.chapterCounts,p.mangaOverrides,p.onOpenDetail,handleDismiss,t]);

 const rowTitle=(row:DiscoverRow)=>{
  if(row.id==='for_you'||row.kind==='for_you')return t('discover.forYou');
  if(row.id==='new_finds'||row.kind==='new_finds')return t('discover.newFinds');
  if(row.kind==='like'&&row.subtitle)return t('discover.becauseYouRead',{title:row.subtitle});
  return row.title;
 };

 const genres=useMemo(()=>{
  const base=(tab==='for_you'?forYou?.genres:top?.genres)??[];
  const list=base.length?base:COMMON_GENRES;
  if(genreFilter&&!list.includes(genreFilter))return [...list,genreFilter];
  return list;
 },[tab,forYou?.genres,top?.genres,genreFilter]);

 const filteredRows=useMemo(()=>{
  if(!forYou)return [] as DiscoverRow[];
  return forYou.rows
   .map(r=>({...r,items:r.items.filter(isItemVisible)}))
   .filter(r=>r.items.length>0);
 },[forYou,isItemVisible]);

 const filteredMore=useMemo(()=>(forYou?.more??[]).filter(isItemVisible),[forYou,isItemVisible]);
 const filteredTop=useMemo(()=>(top?.items??[]).filter(x=>isItemVisible(x.manga)),[top,isItemVisible]);

 const submitGlobal=(word:string)=>{
  const clean=word.trim();
  if(!clean)return;
  recordRecentQuery(clean);
  setSuggestOpen(false);
  p.onGlobalSearch(clean);
 };

 return <div className="discover-view">
  <header className="view-topbar">
   <div className="search-suggest-wrap">
    <form className="m3-searchbar" onSubmit={e=>{e.preventDefault();submitGlobal(query);}}>
     <Search size={17} className="m3-searchbar-lead" aria-hidden="true"/>
     <input type="search" aria-label={t('common.searchPlaceholder')} placeholder={t('common.searchPlaceholder')} maxLength={250} value={query} onFocus={()=>setSuggestOpen(true)} onBlur={()=>setSuggestOpen(false)} onChange={e=>{setQuery(e.target.value);setSuggestOpen(true);}}/>
     {!!query&&<button type="button" className="icon-button" aria-label={t('common.clear')} title={t('common.clear')} onClick={()=>setQuery('')}><X size={16} aria-hidden="true"/></button>}
     <button type="button" className="icon-button" title={t('advSearch.title')} aria-label={t('advSearch.title')} onClick={()=>p.onOpenAdvancedSearch?.()}><SlidersHorizontal size={17} aria-hidden="true"/></button>
     <button type="button" className="icon-button" title={t('tab.sources')} aria-label={t('tab.sources')} onClick={p.onOpenSourcesTab}><Layers size={18} aria-hidden="true"/></button>
     <ThemeToggle settings={p.settings} update={p.update}/>
     <div className="library-menu-wrap" ref={menuRef}>
      <button ref={menuTrigger} type="button" className="icon-button library-menu-trigger" aria-label={t('discover.options')} title={t('discover.options')} aria-expanded={menuOpen} aria-haspopup="menu" onClick={()=>setMenuOpen(v=>!v)}><MoreVertical aria-hidden="true"/></button>
      {menuOpen&&<div className="library-menu-popover" role="menu" aria-label={t('discover.options')}>
       <button type="button" role="menuitem" onClick={handleRefresh}><RefreshCw size={15} aria-hidden="true"/>{t('discover.refresh')}</button>
       <button type="button" role="menuitem" onClick={()=>{setMenuOpen(false);p.onOpenSourcesTab();}}><Layers size={15} aria-hidden="true"/>{t('discover.manageSources')}</button>
       {p.dismissed.length>0&&<button type="button" role="menuitem" onClick={()=>{setMenuOpen(false);void p.onClearDismissed();}}><RotateCcw size={15} aria-hidden="true"/>{t('discover.restoreDismissed',{count:p.dismissed.length})}</button>}
      </div>}
     </div>
    </form>
    <LiveSearchSuggestions open={p.visible&&suggestOpen} query={query} api={api} sources={p.sources} localItems={p.localSuggestItems} onOpenManga={m=>p.onOpenDetail(m)} onOpenSource={s=>p.onOpenSource(s.name)} onOpenTag={p.onOpenTag} onPickQuery={q=>{setQuery(q);submitGlobal(q);}} onSubmitGlobal={()=>submitGlobal(query)} onClose={()=>setSuggestOpen(false)}/>
   </div>
  </header>

  <div className="discover-chips" role="toolbar" aria-label={t('tab.explore')}>
   <button type="button" className="quick-chip" aria-pressed={tab==='for_you'} onClick={()=>setTab('for_you')}>{tab==='for_you'&&<Check size={14} aria-hidden="true"/>}{t('discover.forYou')}</button>
   <button type="button" className="quick-chip" aria-pressed={tab==='top'} onClick={()=>setTab('top')}>{tab==='top'&&<Check size={14} aria-hidden="true"/>}{t('discover.top')}</button>
   {tab==='top'&&WINDOWS.map(w=><button key={w} type="button" className="quick-chip" aria-pressed={win===w} onClick={()=>setWin(w)}>{win===w&&<Check size={14} aria-hidden="true"/>}{t(`discover.${w}`)}</button>)}
   {TYPES.map(tp=><button key={tp.value} type="button" className="quick-chip" aria-pressed={typeFilter===tp.value} onClick={()=>setTypeFilter(prev=>prev===tp.value?undefined:tp.value)}>{typeFilter===tp.value&&<Check size={14} aria-hidden="true"/>}{tp.label}</button>)}
   {genres.map(g=><button key={g} type="button" className="quick-chip" aria-pressed={genreFilter===g} onClick={()=>setGenreFilter(prev=>prev===g?undefined:g)}>{genreFilter===g&&<Check size={14} aria-hidden="true"/>}{g}</button>)}
   {refreshing&&<span className="discover-refreshing muted" aria-live="polite"><RefreshCw size={12} className="spin" aria-hidden="true"/>{t('discover.updating')}</span>}
  </div>

  {error&&<p className="error" role="alert">{error} <button type="button" onClick={handleRefresh}>{t('common.retry')}</button></p>}

  {tab==='for_you'?<>
   {loading&&!filteredRows.length&&!error&&<div className="discover-loading" aria-label={t('common.loading')}>
    {[t('discover.forYou'),t('tab.explore'),t('discover.newFinds')].map((label,idx)=><section key={idx} className="discover-shelf"><header className="discover-shelf-head"><h2>{label}</h2></header><div className="discover-skeleton-row">{Array.from({length:8}).map((_,i)=><div key={i} className="discover-skeleton-card"><div className="skeleton poster"/><div className="discover-skeleton-line"/></div>)}</div></section>)}
   </div>}
   {filteredRows.map(row=><section key={row.id} className="discover-shelf">
    <header className="discover-shelf-head"><h2>{rowTitle(row)}</h2></header>
    <div className="global-shelf">
     <MangaGrid density="compact" showChaptersBadge={p.settings.show_chapters_badge} showNsfwBadge={p.settings.show_nsfw_badge} cards={row.items.map(m=>toCard(m,row.id))}/>
    </div>
   </section>)}
   {filteredMore.length>0&&<section className="discover-more">
    <header className="discover-shelf-head"><h2>{t('discover.moreForYou')}</h2></header>
    <MangaGrid density={p.settings.grid_density} columns={p.settings.grid_columns} showChaptersBadge={p.settings.show_chapters_badge} showNsfwBadge={p.settings.show_nsfw_badge} cards={filteredMore.map(m=>toCard(m,'more'))}/>
   </section>}
   {!loading&&!error&&!filteredRows.length&&!filteredMore.length&&<div className="discover-empty">
    <Compass size={32} aria-hidden="true"/>
    <p className="muted">{t('discover.emptyForYou')}</p>
    <div className="toolbar"><button type="button" onClick={handleRefresh}>{t('common.refresh')}</button><button type="button" onClick={p.onOpenSourcesTab}>{t('discover.pickSources')}</button></div>
   </div>}
  </>:<>
   {loading&&!filteredTop.length&&!error&&<div className="discover-skeleton-grid">{Array.from({length:12}).map((_,i)=><div key={i} className="discover-skeleton-card"><div className="skeleton poster"/><div className="discover-skeleton-line"/></div>)}</div>}
   {filteredTop.length>0&&<MangaGrid density={p.settings.grid_density} columns={p.settings.grid_columns} showChaptersBadge={p.settings.show_chapters_badge} showNsfwBadge={p.settings.show_nsfw_badge} cards={filteredTop.map(entry=>toCard(entry.manga,`top:${win}`,entry.rank))}/>}
   {!loading&&!error&&!filteredTop.length&&<div className="discover-empty">
    <Compass size={32} aria-hidden="true"/>
    <p className="muted">{t('discover.emptyTop')}</p>
    <button type="button" onClick={handleRefresh}>{t('common.retry')}</button>
   </div>}
  </>}
 </div>;
}
