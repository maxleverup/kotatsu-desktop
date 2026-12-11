// src/components/LibraryViews.tsx — TSX / React / Windows
import {VerifyHandoffButton,isVerificationError,sourceOriginFromUrl} from './VerifyHandoffButton';
import {listen} from '@tauri-apps/api/event';
import {SegmentedControl,ToggleSwitch} from './FormControls';
import {LiveSearchSuggestions} from './LiveSearchSuggestions';
import {SourceFavicon} from './SourceFavicon';
import {memo,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {open,save} from '@tauri-apps/plugin-dialog';
import {api,type Category,type DiscoverLibraryRow,type DismissedManga,type FilterOptions,type HiddenImage,type ListFilter,type MangaOverride,type Preview,type Source,type SourceDomainInfo,type SourceDomainOverride} from '../api';
import {DiscoverView} from './DiscoverView';
import {tabs,type AppUpdateInfo,type MangaSeed,type NavTab,type ReaderSettings,type Resume} from '../types';
import {appendUniqueById,applyMangaOverride,computeInfinitePrefetchTarget,createLimiter,groupHistoryByDate,normalizeDomainInput,normalizeSuffixInput,splitDomainAndSuffix,scoreTitleMatch} from '../utils';
import {MangaGrid,type Card} from './MangaGrid';
import {ArrowLeft,Search,Square,Check,Minus,X,Shuffle,Sun,Moon,MoreVertical,Pin,SlidersHorizontal,Globe,Plus,Palette,Languages,BookOpen,Keyboard,DatabaseBackup,Bookmark,ChartColumn,Heart,HeartOff,Pencil,Trash2,LayoutGrid,List,RefreshCw,Wifi,Download} from 'lucide-react';
import {filterSourcesByHealth,type SourceHealthMap,type SourceHealthUpdate} from '../sourceHealth';
import type {ExploreIntent,GlobalSearchResult,TagItem} from '../types';
import {ReaderPreferences} from './SettingsView';
import {CURATED_LANGUAGES,allLanguageOptions,filterSourcesByLanguages,languageLabel,sourceLanguage,sourceLanguageOptions,sourceSearchText} from '../sourceLanguages';
import {useI18n} from '../i18n';
import {APP_LANGUAGES,appLocaleTag} from '../i18nData';
import {LanguageFlag} from './LanguageFlag';
import {ShortcutEditor} from './ShortcutEditor';
import {CHAPTER_PRESETS,countKey,filterByChapterCount,knownCount,parseMinChapters,withChapterCount,type ChapterCounts} from '../chapterFilter';
import {recordRecentQuery} from '../searchSuggestions';
import {useBackHandler} from '../backNavigation';
export type Saved={id:string;title:string;source:string;url:string;public_url?:string;cover_url?:string;large_cover_url?:string;content_rating?:string;tags?:TagItem[]};
export type History={manga:Saved;manga_id:string;chapter_id:string;page:number;scroll?:number;percent:number;chapters?:number;updated_at:number};
export type Favourite={manga:Saved;manga_id:string;category_id:string;created_at:number;pinned:boolean};
export type Mark={chapter_id:string;page_id:string;page:number;scroll?:number};
export type Bookmarks={manga:Saved;bookmarks:Mark[]};
export type SourceState={source:string;enabled:boolean;pinned:boolean};
export type Local={history:History[];favourites:Favourite[];bookmarks:Bookmarks[];categories:Category[];sources:SourceState[];hidden:HiddenImage[]};
export const seed=(m:Saved):MangaSeed=>({...m,publicUrl:m.public_url??'',coverUrl:m.cover_url,largeCoverUrl:m.large_cover_url,contentRating:m.content_rating,tags:m.tags});
const match=(s:string,q:string)=>s.toLocaleLowerCase().includes(q.trim().toLocaleLowerCase());
type Props={mangaOverrides:Record<string,MangaOverride>;sourceDomains:Record<string,SourceDomainOverride>;onSourceDomainsChange:(domains:Record<string,SourceDomainOverride>)=>void;chapterCounts:ChapterCounts;rememberCounts:(patch:ChapterCounts)=>void;sourceHealth:SourceHealthMap;onHealthUpdate:(updates:ReadonlyArray<SourceHealthUpdate>,checkedAt?:number)=>void;onClearHealth:()=>void;exploreIntent?:ExploreIntent;dismissed?:DismissedManga[];dismissedKeys?:Set<string>;enabledSources?:string[];onDismissManga?:(m:MangaSeed)=>Promise<void>;onClearDismissed?:()=>Promise<void>;onOpenSourcesTab?:()=>void;onOpenOnboarding?:()=>void;visible:boolean;tab:NavTab;local:Local;sources:Source[];openSource:(s:string)=>void;onOpenTag:(source:string,tag:TagItem)=>void;onCloseSource:()=>void;onGlobalSearch:(query:string)=>void;onOpenAdvancedSearch?:()=>void;settings:ReaderSettings;update:(p:Partial<ReaderSettings>)=>void;openDetail:(m:MangaSeed,r?:Resume)=>void;reload:()=>Promise<void>;reloadSettings:()=>Promise<void>;updateInfo?:AppUpdateInfo|null;updateChecking?:boolean;updateError?:string;updateCheckedAt?:number|null;onCheckUpdates?:()=>Promise<void>|void;onOpenUpdateModal?:()=>void;onClearSkippedUpdate?:()=>void};
const settingsGroups=[['appearance','settings.appearance',Palette],['language','settings.language',Languages],['reader','settings.reader',BookOpen],['shortcuts','settings.shortcuts',Keyboard],['sync','settings.sync',Wifi],['backup','settings.backup',DatabaseBackup],['updates','settings.updates',Download]] as const;
const gridColumnOptions=['2','3','4','5','6'].map(v=>({value:v,label:v}));
const EMPTY_STRING_SET:Set<string>=new Set();
const EMPTY_DISMISSED:DismissedManga[]=[];
const EMPTY_STRINGS:string[]=[];
const EMPTY_SEEDS:MangaSeed[]=[];
const EMPTY_DISCOVER_ROWS:DiscoverLibraryRow[]=[];
const EMPTY_TOP_TAGS:{key:string;title:string}[]=[];
const EMPTY_CATEGORIES:Category[]=[];
const EMPTY_CARDS:Card[]=[];
const EMPTY_HISTORY_GROUPS:{title:string;cards:Card[]}[]=[];
const EMPTY_HISTORY_MAP=new Map<string,History>();
const EMPTY_SOURCE_STATE_MAP=new Map<string,SourceState>();
const EMPTY_TOP_SOURCES:[string,number][]=[];
const NOOP=()=>{};
const ASYNC_NOOP=async()=>{};
export const LibraryViews=memo(function LibraryViews(p:Props){
 const {t,lang,tabLabel,langLabel}=useI18n();
 const [query,Q]=useState(''),[category,C]=useState(''),[sort,O]=useState('recent'),[form,Fm]=useState(''),[title,T]=useState(''),[error,E]=useState(''),[note,N]=useState(''),[busy,B]=useState(false),[preview,P]=useState<{path:string;data:Preview}>();
 const [localMinimum,setLocalMinimum]=useState(0),[finished,setFinished]=useState(false),[adultOnly,setAdultOnly]=useState(false),[favStateFilter,setFavStateFilter]=useState<'all'|'inFav'|'notFav'>('all'),[favTagFilter,setFavTagFilter]=useState(''),[catToolsOpen,setCatToolsOpen]=useState(false),[settingsGroup,setSettingsGroup]=useState<(typeof settingsGroups)[number][0]>('appearance');
 const [menuOpen,setMenuOpen]=useState(false),[suggestOpen,setSuggestOpen]=useState(false),menuRef=useRef<HTMLDivElement>(null),menuTrigger=useRef<HTMLButtonElement>(null);
 const activeFilters=Number(finished)+Number(adultOnly)+Number(localMinimum>0)+Number(favStateFilter!=='all')+Number(!!favTagFilter);
 useEffect(()=>{setMenuOpen(false);setSuggestOpen(false);},[p.tab,p.visible]);
 useBackHandler(p.visible&&(menuOpen||suggestOpen),100,()=>{if(menuOpen)setMenuOpen(false);else setSuggestOpen(false);});
 useBackHandler(p.visible&&p.tab==='favourites'&&(!!form||catToolsOpen),40,()=>{if(form)Fm('');else setCatToolsOpen(false);});
 useEffect(()=>{
  if(!menuOpen||!p.visible)return;
  const outside=(e:PointerEvent)=>{if(e.target instanceof Node&&!menuRef.current?.contains(e.target))setMenuOpen(false);};
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.defaultPrevented){e.preventDefault();setMenuOpen(false);menuTrigger.current?.focus();}};
  document.addEventListener('pointerdown',outside);
  document.addEventListener('keydown',escape);
  return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
 },[menuOpen,p.visible]);
 const {tab,local,settings,chapterCounts,mangaOverrides,openDetail,reload}=p;
 const counted=useCallback((m:Saved)=>applyMangaOverride(withChapterCount(seed(m),chapterCounts),mangaOverrides),[chapterCounts,mangaOverrides]);
 const progressByManga=useMemo(()=>(tab==='favourites'||tab==='history')?new Map(local.history.filter(r=>r.manga).map(r=>[countKey({source:r.manga.source,id:r.manga_id}),r])):EMPTY_HISTORY_MAP,[tab,local.history]);
 const favKeySet=useMemo(()=>tab==='history'?new Set(local.favourites.filter(r=>r.manga).map(r=>countKey({source:r.manga.source,id:r.manga_id}))):EMPTY_STRING_SET,[tab,local.favourites]);
 const run=useCallback(async(fn:()=>Promise<void>)=>{B(true);E('');N('');try{await fn();}catch(e){E(String(e));}finally{B(false);}},[]);
 const action=useCallback((fn:()=>Promise<unknown>)=>void run(async()=>{await fn();await reload();}),[run,reload]);
 const grid=(cards:Card[])=>cards.length?<MangaGrid cards={cards} mode={settings.view_mode} density={settings.grid_density} columns={settings.grid_columns} showProgressBadge={settings.show_progress_badge} showChaptersBadge={settings.show_chapters_badge} showNsfwBadge={settings.show_nsfw_badge}/>:<p className="muted">{t('common.noMatchingManga')}</p>;
 const needsSuggest=tab==='history'||tab==='favourites'||tab==='explore'||tab==='sources';
 const localSuggestItems=useMemo(()=>needsSuggest?[...new Map([...local.history.filter(r=>r.manga).map(r=>counted(r.manga)),...local.favourites.filter(r=>r.manga).map(r=>counted(r.manga))].map(m=>[`${m.source}:${m.id}`,m])).values()]:EMPTY_SEEDS,[needsSuggest,local.history,local.favourites,counted]);
 const discoverLibraryRows=useMemo<DiscoverLibraryRow[]>(()=>{
  if(tab!=='explore')return EMPTY_DISCOVER_ROWS;
  const favIds=new Set(local.favourites.filter(f=>f.manga).map(f=>`${f.manga.source}:${f.manga_id}`));
  const seen=new Set<string>();
  const out:DiscoverLibraryRow[]=[];
  for(const h of local.history){
   if(!h.manga)continue;
   const k=`${h.manga.source}:${h.manga_id}`;
   if(seen.has(k))continue;
   seen.add(k);
   out.push({source:h.manga.source,id:h.manga_id,url:h.manga.url,publicUrl:h.manga.public_url,coverUrl:h.manga.cover_url,title:h.manga.title,tags:(h.manga.tags??[]).map(t=>t.title),percent:h.percent,chapters:h.chapters,updatedAt:h.updated_at,isFavourite:favIds.has(k)});
  }
  for(const f of local.favourites){
   if(!f.manga)continue;
   const k=`${f.manga.source}:${f.manga_id}`;
   if(seen.has(k))continue;
   seen.add(k);
   out.push({source:f.manga.source,id:f.manga_id,url:f.manga.url,publicUrl:f.manga.public_url,coverUrl:f.manga.cover_url,title:f.manga.title,tags:(f.manga.tags??[]).map(t=>t.title),isFavourite:true});
  }
  return out.slice(0,400);
 },[tab,local.history,local.favourites]);
 const favTopTags=useMemo(()=>{
  if(tab!=='favourites')return EMPTY_TOP_TAGS;
  const counts=new Map<string,{title:string;count:number}>();
  for(const r of local.favourites){
   for(const t of r.manga?.tags??[]){
    const k=t.title?.trim().toLocaleLowerCase(lang);
    if(!k)continue;
    const prev=counts.get(k);
    counts.set(k,{title:prev?.title??t.title.trim(),count:(prev?.count??0)+1});
   }
  }
  return [...counts.entries()].sort((a,b)=>b[1].count-a[1].count).slice(0,8).map(([key,v])=>({key,title:v.title}));
 },[tab,local.favourites,lang]);
 const submitGlobal=(word:string)=>{
  const clean=word.trim();
  if(!clean)return;
  recordRecentQuery(clean);
  setSuggestOpen(false);
  p.onGlobalSearch(clean);
 };
 const searchBar=(tab==='history'||tab==='favourites')?<div className="search-suggest-wrap"><form className="m3-searchbar" onSubmit={e=>{e.preventDefault();submitGlobal(query);}}>
  <Search size={17} className="m3-searchbar-lead" aria-hidden="true"/>
  <input type="search" aria-label={t('library.searchAria')} placeholder={tab==='history'?t('common.historySearchPlaceholder'):t('common.searchPlaceholder')} title={t('library.searchTitle')} maxLength={250} value={query} onFocus={()=>setSuggestOpen(true)} onBlur={()=>setSuggestOpen(false)} onChange={e=>{Q(e.target.value);setSuggestOpen(true);}}/>
  {!!query&&<button type="button" className="icon-button" aria-label={t('common.clear')} title={t('common.clear')} onClick={()=>Q('')}><X size={16} aria-hidden="true"/></button>}
  <ThemeToggle settings={settings} update={p.update}/>
  <div className="library-menu-wrap" ref={menuRef}>
   <button ref={menuTrigger} type="button" className="icon-button library-menu-trigger" aria-label={activeFilters?t('library.menuActiveAria',{count:activeFilters}):t('library.menuAria')} title={t('library.menuAria')} aria-expanded={menuOpen} aria-haspopup="dialog" data-active-filters={activeFilters} onClick={()=>setMenuOpen(v=>!v)}><MoreVertical aria-hidden="true"/></button>
   {menuOpen&&<div className="library-menu-popover" role="dialog" aria-label={t('library.menuAria')}>
    <SegmentedControl label={t('settings.layout')} value={settings.view_mode} options={[{value:'grid',label:t('settings.grid')},{value:'list',label:t('settings.list')}]} onChange={v=>p.update({view_mode:v})}/>
    {settings.view_mode==='grid'&&<SegmentedControl label={t('settings.columnsPerRow')} value={String(settings.grid_columns)} options={gridColumnOptions} onChange={v=>p.update({grid_columns:Number(v)})}/>}
    <ToggleSwitch checked={finished} label={t('filter.finished')} onChange={setFinished}/>
    <ToggleSwitch checked={adultOnly} label="18+" onChange={setAdultOnly}/>
    <ToggleSwitch checked={settings.blur_nsfw_covers} label={t('settings.blurNsfw')} onChange={v=>p.update({blur_nsfw_covers:v})}/>
    <label>{t('filter.minChapters')}<select value={localMinimum} onChange={e=>setLocalMinimum(parseMinChapters(e.target.value))}>{CHAPTER_PRESETS.map(n=><option key={n} value={n}>{n?t('library.minChaptersOption',{count:n}):t('filter.anyLength')}</option>)}</select></label>
    {activeFilters>0&&<button type="button" onClick={()=>{setFinished(false);setAdultOnly(false);setLocalMinimum(0);setFavStateFilter('all');setFavTagFilter('');menuTrigger.current?.focus();}}>{t('filter.resetFilters')}</button>}
   </div>}
  </div>
 </form><LiveSearchSuggestions open={p.visible&&suggestOpen} query={query} api={api} sources={p.sources} localItems={localSuggestItems} onOpenManga={m=>openDetail(m)} onOpenSource={s=>p.openSource(s.name)} onOpenTag={p.onOpenTag} onPickQuery={q=>{Q(q);submitGlobal(q);}} onSubmitGlobal={()=>submitGlobal(query)} onClose={()=>setSuggestOpen(false)}/></div>:null;
 const categories=useMemo(()=>tab==='favourites'?[...local.categories].sort((a,b)=>a.sort_key-b.sort_key):EMPTY_CATEGORIES,[tab,local.categories]);
 const selected=useMemo(()=>categories.find(c=>c.category_id===category),[categories,category]);
 const favCards=useMemo(()=>{
  if(tab!=='favourites')return EMPTY_CARDS;
  const rows:Array<{r:Favourite;item:MangaSeed;key:string}>=[];
  const seen=new Set<string>();
  const q=query.trim().toLocaleLowerCase();
  for(const r of local.favourites){
   if(!r.manga)continue;
   if(selected&&r.category_id!==category)continue;
   const item=counted(r.manga);
   if(q&&!item.title.toLocaleLowerCase().includes(q))continue;
   const key=countKey(r.manga);
   const row=progressByManga.get(key),total=item.chaptersCount??row?.chapters;
   if(localMinimum&&(total??-1)<localMinimum)continue;
   if(adultOnly&&!['ADULT','PORNOGRAPHIC'].includes(item.contentRating??''))continue;
   if(finished&&(row?.percent??0)<0.99)continue;
   if(favTagFilter&&!(item.tags??[]).some(tg=>tg.title.toLocaleLowerCase(lang)===favTagFilter))continue;
   rows.push({r,item,key});
  }
  rows.sort((a,b)=>Number(b.r.pinned)-Number(a.r.pinned)||(sort==='name'?a.item.title.localeCompare(b.item.title,lang):sort==='source'?a.r.manga.source.localeCompare(b.r.manga.source):b.r.created_at-a.r.created_at));
  const out:Card[]=[];
  for(const {r,item,key} of rows){
   if(seen.has(key))continue;
   seen.add(key);
   const rawSeed=seed(r.manga);
   out.push({
    key,
    manga:item,
    progress:progressByManga.get(key)?.percent,
    subtitle:r.pinned?t('favourites.pinnedSubtitle',{source:r.manga.source}):undefined,
    open:()=>openDetail(rawSeed),
    onRemove:()=>action(()=>api.setMangaCategories(rawSeed,selected?local.favourites.filter(f=>f.manga_id===r.manga_id&&f.category_id!==selected.category_id).map(f=>f.category_id):[])),
    removeLabel:selected?t('favourites.removeFromCategory',{category:selected.title}):t('favourites.removeFromFavourites'),
    removing:busy,
   });
  }
  return out;
 },[tab,local.favourites,selected,category,query,counted,progressByManga,localMinimum,adultOnly,finished,favTagFilter,sort,openDetail,action,busy,lang,t]);
 const historyGroups=useMemo(()=>{
  if(tab!=='history')return EMPTY_HISTORY_GROUPS;
  const q=query.trim().toLocaleLowerCase();
  const filtered:Array<{r:History;item:MangaSeed}>=[];
  for(const r of local.history){
   if(!r.manga)continue;
   const item=counted(r.manga);
   if(q&&!item.title.toLocaleLowerCase().includes(q))continue;
   const key=countKey(r.manga);
   const total=item.chaptersCount??r.chapters;
   if(localMinimum&&(total??-1)<localMinimum)continue;
   if(adultOnly&&!['ADULT','PORNOGRAPHIC'].includes(item.contentRating??''))continue;
   if(finished&&r.percent<0.99)continue;
   if(favStateFilter!=='all'&&(favStateFilter==='inFav'?!favKeySet.has(key):favKeySet.has(key)))continue;
   filtered.push({r,item});
  }
  const wrapped=filtered.map(entry=>({updated_at:entry.r.updated_at,entry}));
  return groupHistoryByDate(wrapped).map(g=>({
   title:t(g.key==='today'?'history.groupToday':g.key==='yesterday'?'history.groupYesterday':g.key==='thisWeek'?'history.groupThisWeek':'history.groupEarlier'),
   cards:g.items.map(({entry:{r,item}})=>{
    const rawSeed=seed(r.manga);
    return {
     key:r.manga_id,
     manga:item,
     progress:r.percent,
     subtitle:t('history.pageSubtitle',{source:r.manga.source,page:r.page+1}),
     open:()=>openDetail(rawSeed,{chapterId:r.chapter_id,page:r.page,scroll:r.scroll}),
     onRemove:()=>action(()=>api.removeHistoryItem(r.manga_id)),
     removeLabel:t('history.removeItem'),
     removing:busy,
    } satisfies Card;
   }),
  }));
 },[tab,local.history,query,counted,localMinimum,adultOnly,finished,favStateFilter,favKeySet,openDetail,action,busy,t]);
 const bookmarkCards=useMemo(()=>{
  if(tab!=='bookmarks')return EMPTY_CARDS;
  return local.bookmarks.filter(r=>r.manga&&match(r.manga.title,query)).map(r=>{
   const rawSeed=seed(r.manga);
   return {
    key:r.manga.id,
    manga:counted(r.manga),
    open:()=>openDetail(rawSeed),
    actions:r.bookmarks.map(b=><div className="toolbar" key={`${b.chapter_id}:${b.page_id}`}><button onClick={()=>openDetail(rawSeed,{chapterId:b.chapter_id,page:b.page,scroll:b.scroll,fromBookmark:true})}>{t('bookmarks.pageBtn',{page:b.page+1})}</button><button aria-label={t('bookmarks.removeAria',{page:b.page+1})} disabled={busy} onClick={()=>action(()=>api.removeBookmark(r.manga.id,b.chapter_id,b.page_id,b.page))}>{t('bookmarks.removeShort')}</button></div>),
   } satisfies Card;
  });
 },[tab,local.bookmarks,query,counted,openDetail,busy,action,t]);
 const states=useMemo(()=>tab==='sources'?new Map(local.sources.map(s=>[s.source,s])):EMPTY_SOURCE_STATE_MAP,[tab,local.sources]);
 const top=useMemo(()=>(tab==='sources'||tab==='statistics')?Object.entries(local.history.reduce<Record<string,number>>((out,r)=>{if(r.manga)out[r.manga.source]=(out[r.manga.source]??0)+1;return out;},{})).sort((a,b)=>b[1]-a[1]).slice(0,8):EMPTY_TOP_SOURCES,[tab,local.history]);
 const catalog=tab==='sources'?p.exploreIntent:undefined;
 return <>{(tab==='history'||tab==='favourites')&&<header className="view-topbar">{searchBar}</header>}{tab==='settings'&&<header className="view-topbar"><div className="topbar-head"><h1>{tabLabel(tab)}</h1><ThemeToggle settings={settings} update={p.update}/></div></header>}{error&&<p className="error" role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
 {tab==='favourites'&&<>
  <div className="m3-category-strip" role="tablist" aria-label={t('favourites.categoriesAria')}>
   <button type="button" role="tab" className="m3-category-tab" aria-selected={!selected} onClick={()=>{C('');Fm('');setCatToolsOpen(false);}}>{t('common.all')}</button>
   {categories.map(c=><button type="button" role="tab" className="m3-category-tab" key={c.category_id} aria-selected={category===c.category_id} onClick={()=>{C(c.category_id);Fm('');}}>{c.title}</button>)}
   <button type="button" className="m3-category-add icon-button" title={t('favourites.manageCategories')} aria-label={t('favourites.manageCategories')} aria-expanded={catToolsOpen} onClick={()=>setCatToolsOpen(v=>!v)}><Plus size={16} aria-hidden="true"/></button>
  </div>
  {(catToolsOpen||!!form)&&<div className="toolbar fav-cat-tools">
   <button type="button" onClick={()=>{Fm('new');T('');}}><Plus size={14} aria-hidden="true"/>{t('favourites.addCategory')}</button>
   {selected&&<><button type="button" onClick={()=>{Fm('rename');T(selected.title);}}><Pencil size={14} aria-hidden="true"/>{t('favourites.rename')}</button><button type="button" onClick={()=>Fm('delete')}><Trash2 size={14} aria-hidden="true"/>{t('favourites.delete')}</button></>}
   <select aria-label={t('favourites.sortAria')} value={sort} onChange={e=>O(e.target.value)}><option value="recent">{t('favourites.sortRecent')}</option><option value="name">{t('favourites.sortName')}</option><option value="source">{t('favourites.sortSource')}</option></select>
  </div>}
  {form==='delete'&&selected?<p>{t('favourites.deleteConfirm')} <button disabled={busy} onClick={()=>action(async()=>{await api.deleteCategory(category);Fm('');C('');})}>{t('favourites.confirmDelete')}</button> <button onClick={()=>Fm('')}>{t('common.cancel')}</button></p>:form&&<form className="toolbar" onSubmit={e=>{e.preventDefault();action(async()=>{if(form==='rename')await api.renameCategory(category,title);else C((await api.createCategory(title)).category_id);Fm('');});}}><input aria-label={t('favourites.categoryName')} value={title} onChange={e=>T(e.target.value)} maxLength={80}/><button disabled={busy||!title.trim()}>{t('common.save')}</button><button type="button" onClick={()=>Fm('')}>{t('common.cancel')}</button></form>}
  <div className="quick-filter-row" role="group" aria-label={t('favourites.quickFilterAria')}>
   <button type="button" className="quick-chip" aria-pressed={finished} onClick={()=>setFinished(v=>!v)}><Check size={14} aria-hidden="true"/>{t('filter.finished')}</button>
   <button type="button" className="quick-chip" aria-pressed={adultOnly} onClick={()=>setAdultOnly(v=>!v)}>18+</button>
   <button type="button" className="quick-chip" aria-pressed={localMinimum===50} onClick={()=>setLocalMinimum(n=>n===50?0:50)}>{t('library.minChaptersOption',{count:50})}</button>
   {favTopTags.map(t=><button type="button" key={t.key} className="quick-chip" aria-pressed={favTagFilter===t.key} onClick={()=>setFavTagFilter(prev=>prev===t.key?'':t.key)}>{t.title}</button>)}
  </div>
  {grid(favCards)}
 </>}
 {tab==='history'&&<>
  <div className="quick-filter-row" role="group" aria-label={t('history.quickFilterAria')}>
   <button type="button" className="quick-chip" aria-pressed={finished} onClick={()=>setFinished(v=>!v)}><Check size={14} aria-hidden="true"/>{t('filter.finished')}</button>
   <button type="button" className="quick-chip" aria-pressed={favStateFilter==='inFav'} onClick={()=>setFavStateFilter(v=>v==='inFav'?'all':'inFav')}><Heart size={14} aria-hidden="true"/>{t('filter.favourites')}</button>
   <button type="button" className="quick-chip" aria-pressed={favStateFilter==='notFav'} onClick={()=>setFavStateFilter(v=>v==='notFav'?'all':'notFav')}><HeartOff size={14} aria-hidden="true"/>{t('filter.unsaved')}</button>
   <button type="button" className="quick-chip" aria-pressed={adultOnly} onClick={()=>setAdultOnly(v=>!v)}>18+</button>
   <button type="button" className="quick-chip" aria-pressed={localMinimum===50} onClick={()=>setLocalMinimum(n=>n===50?0:50)}>{t('library.minChaptersOption',{count:50})}</button>
  </div>
  {historyGroups.map(g=><section key={g.title}><h2>{g.title}</h2>{grid(g.cards)}</section>)}{(activeFilters>0||!!query.trim())&&local.history.length>0&&!historyGroups.length&&<p className="muted">{t('history.noMatching')}</p>}{!local.history.length&&<p>{t('history.empty')}</p>}
 </>}
 {tab==='bookmarks'&&<>{grid(bookmarkCards)}</>}
 {tab==='explore'&&<DiscoverView visible={p.visible} sources={p.sources} enabledSources={p.enabledSources??EMPTY_STRINGS} localSuggestItems={localSuggestItems} libraryRows={discoverLibraryRows} dismissed={p.dismissed??EMPTY_DISMISSED} dismissedKeys={p.dismissedKeys??EMPTY_STRING_SET} mangaOverrides={p.mangaOverrides} chapterCounts={p.chapterCounts} settings={settings} update={p.update} onOpenDetail={p.openDetail} onOpenSource={p.openSource} onOpenTag={p.onOpenTag} onOpenSourcesTab={p.onOpenSourcesTab??NOOP} onGlobalSearch={p.onGlobalSearch} onOpenAdvancedSearch={p.onOpenAdvancedSearch} onDismissManga={p.onDismissManga??ASYNC_NOOP} onClearDismissed={p.onClearDismissed??ASYNC_NOOP}/>}
 {tab==='sources'&&<><div hidden={!!catalog}><SourcesPanel p={p} states={states} busy={busy} action={action} localSuggestItems={localSuggestItems} topSources={top}/></div>{catalog&&<Explore key={catalog.id} {...p} source={catalog.source} exploreIntent={catalog}/>}</>}
 {tab==='statistics'&&<><dl className="rows">{[[t('stats.libraryManga'),new Set(local.favourites.map(r=>r.manga_id)).size],[t('stats.historyManga'),local.history.length],[t('stats.bookmarks'),local.bookmarks.reduce((n,g)=>n+g.bookmarks.length,0)],[t('stats.enabledSources'),local.sources.filter(s=>s.enabled).length],[t('stats.eraseRules'),local.hidden.length]].map(([k,v])=><div key={String(k)}><dt>{k}</dt><dd>{v}</dd></div>)}</dl><h2>{t('stats.topSources')}</h2><dl className="rows">{top.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></>}
 {tab==='settings'&&<div className="settings-split"><nav className="settings-nav" aria-label={tabLabel('settings')}>{settingsGroups.map(([id,labelKey,Icon])=>{const label=t(labelKey);return <button type="button" data-settings-group={id} key={id} aria-label={label} title={label} aria-pressed={settingsGroup===id} onClick={()=>setSettingsGroup(id)}><Icon size={20} aria-hidden="true" focusable="false"/></button>;})}</nav><div className="settings-grid"><section hidden={settingsGroup!=='appearance'} className="section-panel settings-fields"><h2>{t('settings.appearance')}</h2>
   <SegmentedControl label={t('settings.theme')} value={settings.theme_mode} options={[{value:'dark',label:t('settings.themeDark')},{value:'light',label:t('settings.themeLight')}]} onChange={v=>p.update({theme_mode:v})}/>
   <div className="accent-field"><span className="segmented-label">{t('settings.accent')}</span><div className="accent-swatches" role="group" aria-label={t('settings.accent')}>{([['sky',t('accent.sky')],['coral',t('accent.coral')],['emerald',t('accent.emerald')],['lavender',t('accent.lavender')],['amber',t('accent.amber')]] as const).map(([id,label])=><button key={id} type="button" data-accent={id} title={label} aria-label={label} aria-pressed={settings.accent_preset===id} onClick={()=>p.update({accent_preset:id})}>{settings.accent_preset===id&&<Check size={16} aria-hidden="true"/>}</button>)}</div></div>
   <SegmentedControl label={t('settings.layout')} value={settings.view_mode} options={[{value:'grid',label:t('settings.grid')},{value:'list',label:t('settings.list')}]} onChange={v=>p.update({view_mode:v})}/>
   <SegmentedControl label={t('settings.columnsPerRow')} value={String(settings.grid_columns)} options={gridColumnOptions} onChange={v=>p.update({grid_columns:Number(v)})}/>
   <ToggleSwitch checked={settings.show_progress_badge} label={t('settings.showProgressBadge')} onChange={v=>p.update({show_progress_badge:v})}/>
   <ToggleSwitch checked={settings.show_chapters_badge} label={t('settings.showChaptersBadge')} onChange={v=>p.update({show_chapters_badge:v})}/>
   <ToggleSwitch checked={settings.show_nsfw_badge} label={t('settings.showNsfwBadge')} onChange={v=>p.update({show_nsfw_badge:v})}/>
   <ToggleSwitch checked={settings.blur_nsfw_covers} label={t('settings.blurNsfw')} onChange={v=>p.update({blur_nsfw_covers:v})}/>
   <ToggleSwitch checked={settings.remember_window_bounds} label={t('settings.rememberWindowBounds')} onChange={v=>p.update({remember_window_bounds:v})}/></section>
  <section hidden={settingsGroup!=='language'} className="section-panel settings-fields"><h2>{t('settings.language')}</h2>
   <div className="settings-lang-block">
    <h3>{t('settings.appLanguageTitle')}</h3>
    <p className="muted">{t('settings.appLanguageHint')}</p>
    <div className="onboarding-lang-grid" role="radiogroup" aria-label={t('settings.appLanguageTitle')}>
     {APP_LANGUAGES.map(item=><button key={item.code} type="button" className="onboarding-lang-card" role="radio" aria-checked={settings.app_language===item.code} onClick={()=>p.update({app_language:item.code})}>
      <LanguageFlag locale={item.code} className="onboarding-flag"/>
      <span><strong>{item.nativeName}</strong><small>{item.subtitle}</small></span>
      {settings.app_language===item.code&&<Check size={16} className="onboarding-check" aria-hidden="true"/>}
     </button>)}
    </div>
   </div>
   <div className="settings-lang-block">
    <h3>{t('settings.sourceLanguagesTitle')}</h3>
    <p className="muted">{t('settings.sourceLanguagesHint')}</p>
    <div className="onboarding-chip-wrap" role="group" aria-label={t('settings.sourceLanguagesTitle')}>
     <button type="button" className="quick-chip" aria-pressed={settings.source_languages.length===0} onClick={()=>p.update({source_languages:[]})}>{t('settings.allFiveLanguages')}</button>
     {sourceLanguageOptions(p.sources,settings.source_languages,lang).map(opt=><button key={opt.code} type="button" className="quick-chip onboarding-lang-chip" aria-pressed={settings.source_languages.includes(opt.code)} onClick={()=>{
      const has=settings.source_languages.includes(opt.code);
      const next=has?settings.source_languages.filter(c=>c!==opt.code):[...settings.source_languages,opt.code];
      p.update({source_languages:next});
     }}><LanguageFlag locale={opt.code}/><span>{opt.label}</span><small className="muted">({opt.total})</small></button>)}
    </div>
   </div>
   <div className="toolbar">
    {p.onOpenOnboarding&&<button type="button" className="primary" onClick={p.onOpenOnboarding}>{t('settings.reopenOnboarding')}</button>}
    {p.onOpenSourcesTab&&<button type="button" onClick={p.onOpenSourcesTab}>{t('settings.openSourcesDirectory')}</button>}
   </div>
  </section>
  <section hidden={settingsGroup!=='reader'} className="section-panel"><h2>{t('settings.reader')}</h2><h3>{t('settings.readerDisplay')}</h3><ReaderPreferences section="display" settings={settings} onChange={p.update}/><h3>{t('settings.readerReading')}</h3><ReaderPreferences section="reading" settings={settings} onChange={p.update}/></section>
  <section hidden={settingsGroup!=='shortcuts'} className="section-panel"><h2>{t('settings.shortcuts')}</h2><ShortcutEditor shortcuts={settings.reader_shortcuts} onChange={reader_shortcuts=>p.update({reader_shortcuts})}/></section>
  <section hidden={settingsGroup!=='sync'} className="section-panel settings-fields"><LanSyncSettingsPanel visible={p.visible&&tab==='settings'&&settingsGroup==='sync'} enabled={settings.lan_sync_enabled} onToggle={v=>p.update({lan_sync_enabled:v})} onReload={p.reload}/></section>
  <section hidden={settingsGroup!=='backup'} className="section-panel"><h2>{t('settings.backup')}</h2><p>{t('settings.backupHint')}</p><div className="toolbar"><button disabled={busy} onClick={()=>void run(async()=>{P(undefined);const path=await open({filters:[{name:t('backup.dialogName'),extensions:['zip']}]});if(typeof path==='string')P({path,data:await api.inspectBackup(path)});})}>{t('settings.pickBackup')}</button><button disabled={busy} onClick={()=>void run(async()=>{const path=await save({defaultPath:'kotatsu-desktop.bk.zip'});if(path){await api.exportBackup(path);N(t('backup.exportSuccess'));}})}>{t('settings.exportBackup')}</button></div>{preview&&<><dl className="rows">{Object.entries(preview.data.sections).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl><button className="primary" disabled={busy} onClick={()=>void run(async()=>{await api.importBackup(preview.path);P(undefined);await Promise.all([p.reload(),p.reloadSettings()]);try{const result=await api.syncErase();N(t('backup.importSuccess',{count:result.count}));}catch(e){E(t('backup.importSyncWarn',{error:String(e)}));}})}>{t('settings.importBackup')}</button></>}</section>
  <section hidden={settingsGroup!=='updates'} className="section-panel settings-fields">
   <h2>{t('settings.updates')}</h2>
   <p className="muted">{t('settings.updatesHint')}</p>
   <ToggleSwitch checked={settings.auto_check_updates} label={t('settings.autoCheckUpdates')} onChange={v=>p.update({auto_check_updates:v})}/>
   <dl className="rows">
    <div><dt>{t('settings.currentVersion')}</dt><dd>v{p.updateInfo?.currentVersion??'0.66.0'}</dd></div>
    <div><dt>{t('settings.buildMode')}</dt><dd>{p.updateInfo?.isPortable?t('settings.buildPortable'):t('settings.buildInstaller')}</dd></div>
    {p.updateCheckedAt&&<div><dt>{t('settings.lastChecked')}</dt><dd>{new Intl.DateTimeFormat(appLocaleTag(lang),{dateStyle:'short',timeStyle:'short'}).format(new Date(p.updateCheckedAt))}</dd></div>}
   </dl>
   <div className="toolbar">
    <button type="button" className="primary" aria-busy={Boolean(p.updateChecking)} disabled={Boolean(p.updateChecking)} onClick={()=>void p.onCheckUpdates?.()}>
     <RefreshCw size={16} className={p.updateChecking?'spin':undefined} aria-hidden="true"/>
     {p.updateChecking?t('update.checking'):t('update.checkNow')}
    </button>
   </div>
   {p.updateError&&<div className="update-status-card" data-status="error" role="alert">
    <span>{t('update.checkError',{error:p.updateError})}</span>
   </div>}
   {!p.updateError&&p.updateInfo?.hasUpdate&&<div className="update-status-card" data-status="available" role="status">
    <span>{t('update.availableStatus',{version:p.updateInfo.latestVersion,current:p.updateInfo.currentVersion})}</span>
    {p.onOpenUpdateModal&&<button type="button" className="primary" onClick={p.onOpenUpdateModal}>{t('update.viewAndUpdate')}</button>}
   </div>}
   {!p.updateError&&p.updateInfo&&!p.updateInfo.hasUpdate&&<div className="update-status-card" data-status="latest" role="status">
    <span>{t('update.upToDate',{version:p.updateInfo.currentVersion})}</span>
   </div>}
   {!!settings.skipped_update_version&&<div className="update-skip-row">
    <span className="muted">{t('update.skippedVersionLabel',{version:settings.skipped_update_version})}</span>
    {p.onClearSkippedUpdate&&<button type="button" onClick={p.onClearSkippedUpdate}>{t('update.clearSkip')}</button>}
   </div>}
  </section>
 
 </div></div>}
 </>;
},(prev,next)=>{
 if(!prev.visible&&!next.visible&&prev.tab===next.tab&&prev.exploreIntent===next.exploreIntent)return true;
 return (
  prev.visible===next.visible
  &&prev.tab===next.tab
  &&prev.local===next.local
  &&prev.sources===next.sources
  &&prev.settings===next.settings
  &&prev.chapterCounts===next.chapterCounts
  &&prev.mangaOverrides===next.mangaOverrides
  &&prev.sourceDomains===next.sourceDomains
  &&prev.sourceHealth===next.sourceHealth
  &&prev.exploreIntent===next.exploreIntent
  &&prev.dismissed===next.dismissed
  &&prev.dismissedKeys===next.dismissedKeys
  &&prev.enabledSources===next.enabledSources
  &&prev.onSourceDomainsChange===next.onSourceDomainsChange
  &&prev.rememberCounts===next.rememberCounts
  &&prev.onHealthUpdate===next.onHealthUpdate
  &&prev.onClearHealth===next.onClearHealth
  &&prev.onDismissManga===next.onDismissManga
  &&prev.onClearDismissed===next.onClearDismissed
  &&prev.onOpenSourcesTab===next.onOpenSourcesTab
  &&prev.onOpenOnboarding===next.onOpenOnboarding
  &&prev.openSource===next.openSource
  &&prev.onOpenTag===next.onOpenTag
  &&prev.onCloseSource===next.onCloseSource
  &&prev.onGlobalSearch===next.onGlobalSearch
  &&prev.onOpenAdvancedSearch===next.onOpenAdvancedSearch
  &&prev.update===next.update
  &&prev.openDetail===next.openDetail
  &&prev.reload===next.reload
  &&prev.reloadSettings===next.reloadSettings
  &&prev.updateInfo===next.updateInfo
  &&prev.updateChecking===next.updateChecking
  &&prev.updateError===next.updateError
  &&prev.updateCheckedAt===next.updateCheckedAt
  &&prev.onCheckUpdates===next.onCheckUpdates
  &&prev.onOpenUpdateModal===next.onOpenUpdateModal
  &&prev.onClearSkippedUpdate===next.onClearSkippedUpdate
 );
});
type DraftFilter=Omit<ListFilter,'offset'|'query'>;
const filterGroups=[['states','advSearch.status'],['contentRatings','advSearch.rating'],['contentTypes','advSearch.type'],['demographics','explore.demographic']] as const;
const hasCriteria=(f:DraftFilter)=>!!(f.year||f.yearFrom||f.yearTo||f.originalLocale||f.minChapters||f.tags?.length||f.tagsExclude?.length||f.author||filterGroups.some(([key])=>f[key]?.length));
const searchText=sourceSearchText;
function Explore(p:Props&{source:string;exploreIntent:ExploreIntent}){
 const {t,lang,filterLabel,langLabel}=useI18n();
 const [query,Q]=useState(''),[options,O]=useState<{source:string;data:FilterOptions}>(),[show,V]=useState(false),[filter,F]=useState<DraftFilter>({}),[active,AF]=useState<DraftFilter>({}),[items,I]=useState<MangaSeed[]>([]),[more,M]=useState(false),[busy,B]=useState(false),[error,E]=useState(''),[filterError,FE]=useState(''),[tagSearch,TS]=useState(''),[retryOptions,RO]=useState(0),[note,N]=useState('');
 const [minimum,SM]=useState(''),[sortCount,SC]=useState(false),[chapterDraft,setChapterDraft]=useState({minimum:'',sort:false}),[scanRequested,SQ]=useState(false),[scanPaused,SP]=useState(false),[scanEpoch,SE]=useState(0),[scanRunning,SR]=useState(false),[scanBlocked,SB]=useState(false),[scanFailure,SF]=useState(''),[failures,FS]=useState<ReadonlySet<string>>(new Set());
 const [domainOpen,setDomainOpen]=useState(false);
 const [catMenuOpen,setCatMenuOpen]=useState(false),catMenuRef=useRef<HTMLDivElement>(null),catMenuTrigger=useRef<HTMLButtonElement>(null);
 const closeCatalogMenu=()=>{setCatMenuOpen(false);catMenuTrigger.current?.focus();};
 useEffect(()=>{if(!p.visible)setCatMenuOpen(false);},[p.visible]);
 useBackHandler(p.visible&&catMenuOpen,100,()=>{closeCatalogMenu();});
 useBackHandler(p.visible&&(domainOpen||show),55,()=>{if(domainOpen)setDomainOpen(false);else V(false);});
 useBackHandler(p.visible,50,()=>{p.onCloseSource();});
 useEffect(()=>{
  if(!catMenuOpen||!p.visible)return;
  catMenuRef.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus();
  const outside=(e:PointerEvent)=>{if(e.target instanceof Node&&!catMenuRef.current?.contains(e.target))setCatMenuOpen(false);};
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.defaultPrevented){e.preventDefault();closeCatalogMenu();}};
  document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
 },[catMenuOpen,p.visible]);
 const scanGeneration=useRef(0),latestCounts=useRef(p.chapterCounts);
 latestCounts.current=p.chapterCounts;
 const opts=options?.source===p.source?options.data:undefined;
 const nativeCount=opts?.nativeChapterFilter===true;
 const threshold=!opts||nativeCount?0:parseMinChapters(minimum),scanEnabled=!!opts&&!nativeCount&&(threshold>0||sortCount);
 const nativeMinimum=active.minChapters;
 const counts=filterByChapterCount(items,p.chapterCounts,threshold,scanEnabled&&sortCount,failures);
 const restartScan=()=>{scanGeneration.current++;SQ(false);SP(false);SB(false);SF('');FS(new Set());SR(false);SE(n=>n+1);};
 const {source}=p,override=p.sourceDomains[source]?.domain;
 const knownSourceUrl=sourceOriginFromUrl(override?`https://${override}`:undefined)
  ??sourceOriginFromUrl(items.find(m=>m.source===source)?.publicUrl)
  ??sourceOriginFromUrl(p.local.history.find(h=>h.manga.source===source)?.manga.public_url)
  ??sourceOriginFromUrl(p.local.favourites.find(f=>f.manga.source===source)?.manga.public_url);
 const [verifyOrigin,setVerifyOrigin]=useState<{source:string;override?:string;url?:string}>();
 const hasVerifyError=isVerificationError(error)||(show&&isVerificationError(filterError));
 useEffect(()=>{
  if(!p.visible||!hasVerifyError||knownSourceUrl)return;
  let cancelled=false;
  // Source metadata comes from the local bridge; it does not fetch the website.
  void api.sourceDomain(source).then(meta=>{
   if(!cancelled&&meta.source===source)setVerifyOrigin({source,override,url:sourceOriginFromUrl(`https://${meta.domain}`)});
  },()=>{});
  return()=>{cancelled=true;};
 },[p.visible,hasVerifyError,knownSourceUrl,source,override]);
 const sourceUrl=knownSourceUrl??(verifyOrigin?.source===source&&verifyOrigin.override===override?verifyOrigin.url:undefined);
 const id=useRef(0),offset=useRef(0),pageIndexRef=useRef(0),dupStreakRef=useRef(0),distinctPagesRef=useRef(0),desiredPagesRef=useRef(1),appendRetryRef=useRef(0),retryTimerRef=useRef<number|undefined>(undefined),flight=useRef(false),pendingVerifyAppend=useRef(false),tail=useRef<HTMLDivElement>(null),resultsWrapRef=useRef<HTMLDivElement>(null),moreRef=useRef(false),errorRef=useRef(''),visibleRef=useRef(p.visible),scanBlockStateRef=useRef(false),applied=useRef<{source:string;filter:ListFilter}>({source:p.source,filter:{offset:0}}),results=useRef<MangaSeed[]>([]);
 moreRef.current=more;
 errorRef.current=error;
 visibleRef.current=p.visible;
 scanBlockStateRef.current=scanEnabled&&(scanBlocked||scanPaused);
 const syncPrefetch=()=>{
  const wrap=resultsWrapRef.current,pane=wrap?.closest<HTMLElement>('.pane');
  if(!visibleRef.current||!pane||!wrap||!moreRef.current||errorRef.current||scanBlockStateRef.current||distinctPagesRef.current<=0)return;
  const gridRect=wrap.getBoundingClientRect(),paneRect=pane.getBoundingClientRect();
  const nextTarget=computeInfinitePrefetchTarget({
   loadedPages:distinctPagesRef.current,
   scrollTop:pane.scrollTop,
   viewportHeight:pane.clientHeight,
   scrollHeight:pane.scrollHeight,
   gridTop:gridRect.top-paneRect.top+pane.scrollTop,
   gridHeight:wrap.offsetHeight,
  });
  desiredPagesRef.current=Math.max(desiredPagesRef.current,nextTarget);
  if(distinctPagesRef.current<desiredPagesRef.current&&!flight.current){
   if(scanEnabled)SQ(true);
   load(true);
  }
 };
 const load=(append=false,next?:{source:string;query:string;filter:DraftFilter})=>{
  if(append&&flight.current)return;
  if(retryTimerRef.current!==undefined){clearTimeout(retryTimerRef.current);retryTimerRef.current=undefined;}
  if(!append)pendingVerifyAppend.current=false;
  const req=++id.current,at=append?offset.current:0,nextPageIndex=append?pageIndexRef.current:0;flight.current=true;B(true);errorRef.current='';E('');
  let retryDup=false;
  if(!append&&next){restartScan();I([]);M(false);moreRef.current=false;offset.current=0;pageIndexRef.current=0;dupStreakRef.current=0;distinctPagesRef.current=0;desiredPagesRef.current=1;appendRetryRef.current=0;results.current=[];AF(next.filter);applied.current={source:next.source,filter:{...next.filter,offset:0,query:next.query.trim()||undefined}};}
  const request=applied.current,start=performance.now(),checkedAt=Date.now();
  const health=(status:SourceHealthUpdate['status'],count:number)=>p.onHealthUpdate([{source:request.source,status,count,latencyMs:Math.round(performance.now()-start)}],checkedAt);
  void api.list(request.source,{...request.filter,tolerant:true,offset:at,pageIndex:nextPageIndex}).then(list=>{
   if(req!==id.current)return;
   appendRetryRef.current=0;
   if(!append||list.length)health(list.length?'ok':'empty',list.length);
   pageIndexRef.current=nextPageIndex+1;
   offset.current=at+list.length;
   const result=appendUniqueById(results.current,list);results.current=result.items;I(result.items);
   if(list.length===0){
    dupStreakRef.current=0;moreRef.current=false;M(false);
   }else if(result.added===0){
    dupStreakRef.current+=1;
    const canMore=dupStreakRef.current<2&&offset.current<=50000;
    moreRef.current=canMore;M(canMore);
    if(append&&canMore)retryDup=true;
   }else{
    dupStreakRef.current=0;
    distinctPagesRef.current=append?distinctPagesRef.current+1:1;
    const canMore=offset.current<=50000;
    moreRef.current=canMore;M(canMore);
   }
  },err=>{
   if(req!==id.current)return;
   const text=String(err);
   if(!append){if(/HTTP (401|403)\b/.test(text))health('protected',0);else if(/HTTP 5\d\d\b/.test(text))health('error',0);}
   if(append&&!isVerificationError(text)&&!/HTTP (401|403|429)\b/.test(text)&&appendRetryRef.current<1){
    appendRetryRef.current+=1;
    retryTimerRef.current=window.setTimeout(()=>{retryTimerRef.current=undefined;if(req===id.current&&visibleRef.current)load(true);},450);
    return;
   }
   errorRef.current=text;E(text);
  }).finally(()=>{
   if(req===id.current){
    flight.current=false;B(false);
    if(pendingVerifyAppend.current&&results.current.length>0){pendingVerifyAppend.current=false;load(true);}
    else if(retryDup){load(true);}
    else{
     if(visibleRef.current&&moreRef.current&&!errorRef.current&&!scanBlockStateRef.current&&distinctPagesRef.current<desiredPagesRef.current){
      if(scanEnabled)SQ(true);
      load(true);
     }else{
      requestAnimationFrame(()=>syncPrefetch());
     }
    }
   }
  });
 };
 useEffect(()=>{
  const {tags=[],query:initial=''}=p.exploreIntent;
  const next=tags.length?{tags:tags.map(t=>t.key),tagTitles:Object.fromEntries(tags.map(t=>[t.key,t.title]))}:{};
  F(next);Q(initial);FE('');TS('');V(false);SM('');SC(false);setChapterDraft({minimum:'',sort:false});N('');
  load(false,{source:p.source,query:initial,filter:next});
 },[p.source,p.exploreIntent.id]);
 useEffect(()=>()=>{id.current++;flight.current=false;if(retryTimerRef.current!==undefined){clearTimeout(retryTimerRef.current);retryTimerRef.current=undefined;}},[]);
 useEffect(()=>{
  const node=tail.current,wrap=resultsWrapRef.current,pane=wrap?.closest<HTMLElement>('.pane');
  if(!p.visible||!pane||!wrap||!more||error||scanBlockStateRef.current)return;
  let raf=0;
  const schedule=()=>{if(!raf)raf=requestAnimationFrame(()=>{raf=0;syncPrefetch();});};
  syncPrefetch();
  pane.addEventListener('scroll',schedule,{passive:true});
  const ro=typeof ResizeObserver!=='undefined'?new ResizeObserver(schedule):undefined;
  ro?.observe(wrap);
  const observer=node?new IntersectionObserver(entries=>{if(node.getClientRects().length&&entries.some(entry=>entry.isIntersecting))schedule();},{root:pane,rootMargin:'0px 0px 1800px 0px'}):undefined;
  if(node&&observer)observer.observe(node);
  return()=>{if(raf)cancelAnimationFrame(raf);pane.removeEventListener('scroll',schedule);ro?.disconnect();observer?.disconnect();};
 },[p.visible,p.source,scanEnabled,scanBlocked,scanPaused,more,busy,error,items.length,counts.items.length,p.settings.grid_columns,p.settings.view_mode]);
 useEffect(()=>{
  if(!p.visible||!scanEnabled||!scanRequested||scanPaused||busy||!items.length)return;
  const candidates=items.filter(m=>knownCount(m,latestCounts.current)===undefined&&!failures.has(countKey(m)));
  if(!candidates.length)return;
  const gen=++scanGeneration.current,failed=new Set(failures);
  const active=()=>scanGeneration.current===gen;
  SR(true);
  void (async()=>{
   let failure='',blocked=false;
   try{
    for(let i=0;i<candidates.length&&active();i+=10){
     const batch=candidates.slice(i,i+10),byHandle=new Map(batch.flatMap(m=>m.mangaHandle?[[m.mangaHandle,m] as const]:[]));
     const results=byHandle.size?(await api.chapterCounts([...byHandle.keys()])).items:[];
     if(!active())return;
     const patch:Record<string,number>={},seen=new Set<string>();
     for(const item of results){
      const manga=byHandle.get(item.mangaHandle);if(!manga||manga.id!==item.id)continue;
      const key=countKey(manga);seen.add(key);
      if(item.status==='ok'&&item.chaptersCount!==undefined)patch[key]=item.chaptersCount;
      else {failed.add(key);if(item.status==='blocked'){blocked=true;failure=t('explore.scanBlockedErr');}else if(item.status==='timeout'&&!failure)failure=t('explore.scanTimeoutErr');}
     }
     for(const m of batch)if(!seen.has(countKey(m)))failed.add(countKey(m));
     if(Object.keys(patch).length)p.rememberCounts(patch);
     FS(new Set(failed));
     if(failure)break;
    }
   }catch{failure=t('explore.scanFailedErr');}
   finally{if(active()){if(failure){SB(blocked);SF(failure);SP(true);}SR(false);}}
  })();
  return()=>{scanGeneration.current++;SR(false);};
 },[p.visible,p.source,scanEnabled,scanRequested,threshold,sortCount,scanPaused,busy,items,scanEpoch]);
 useEffect(()=>{
  if(!show||opts)return;
  let live=true;FE('');
  void api.filters(p.source).then(data=>{if(live)O({source:p.source,data});},e=>{if(live)FE(String(e));});return()=>{live=false;};
 },[show,p.source,opts,retryOptions]);
 const validYears=(f:DraftFilter)=>[f.year,f.yearFrom,f.yearTo].every(year=>year===undefined||(Number.isInteger(year)&&year>=1900&&year<=2100))&&(f.yearFrom===undefined||f.yearTo===undefined||f.yearFrom<=f.yearTo);
 const setYear=(field:'year'|'yearFrom'|'yearTo',value:string)=>F(old=>({...old,[field]:value===''?undefined:Number(value)}));
 const apply=(next:DraftFilter,_prefer:'query'|'filter',value=query)=>{
  if(!validYears(next)){N(t('explore.invalidYears'));return;}
  N('');
  F(next);Q(value);load(false,{source:p.source,query:value,filter:next});
 };
 const verifyStateRef=useRef({show,filterError,error,hasItems:items.length>0});
 verifyStateRef.current={show,filterError,error,hasItems:items.length>0};
 useEffect(()=>{if(!p.visible)return;let cancelled=false;let unlisten:(()=>void)|undefined;void listen('verify-completed',()=>{if(cancelled)return;const st=verifyStateRef.current;if(st.show&&isVerificationError(st.filterError)){FE('');RO(n=>n+1);}if(st.hasItems&&isVerificationError(st.error)){E('');if(flight.current)pendingVerifyAppend.current=true;else load(true);}else if(isVerificationError(st.error)){const {offset:_,query:word,...f}=applied.current.filter;load(false,{source:p.source,query:word??'',filter:f});}}).then(fn=>{if(cancelled)fn();else unlisten=fn;});return()=>{cancelled=true;unlisten?.();};},[p.visible,p.source]);
 const openFilters=()=>{F(active);setChapterDraft({minimum,sort:sortCount});V(true);};
 const commitFilters=()=>{
  if(!validYears(filter))return;
  const min=nativeCount?0:parseMinChapters(chapterDraft.minimum),sort=!nativeCount&&chapterDraft.sort;
  SM(min?String(min):'');SC(sort);apply(filter,'filter');SQ(min>0||sort);V(false);
 };
 const clearFilters=()=>{SM('');SC(false);setChapterDraft({minimum:'',sort:false});apply({},'filter');};
 const toggle=(key:typeof filterGroups[number][0],v:string)=>F(old=>({...old,[key]:old[key]?.includes(v)?old[key].filter(x=>x!==v):[...old[key]??[],v]}));
 const toggleTag=(tag:TagItem,exclude=false)=>F(old=>{
  const field=exclude?'tagsExclude':'tags',on=old[field]?.includes(tag.key);
  const tags=(old.tags??[]).filter(k=>k!==tag.key),tagsExclude=(old.tagsExclude??[]).filter(k=>k!==tag.key);
  if(!on){if(exclude)tagsExclude.push(tag.key);else if(opts?.capabilities.multipleTags===false)tags.splice(0,tags.length,tag.key);else tags.push(tag.key);}
  if(tags.length+tagsExclude.length>40)return old;
  const tagTitles=Object.fromEntries([...tags,...tagsExclude].map(key=>[key,key===tag.key?tag.title:old.tagTitles?.[key]??opts?.tags.find(t=>t.key===key)?.title??key]));
  return {...old,tags,tagsExclude,tagTitles};
 });
 const chips=[
  ...(active.year?[{key:'year',label:t('explore.yearLabel',{year:active.year}),next:{...active,year:undefined}}]:[]),
  ...(active.yearFrom||active.yearTo?[{key:'year-range',label:t('explore.yearRangeLabel',{from:active.yearFrom??'…',to:active.yearTo??'…'}),next:{...active,yearFrom:undefined,yearTo:undefined}}]:[]),
  ...(active.originalLocale?[{key:'locale',label:t('explore.originalLocaleChip',{lang:languageLabel(active.originalLocale,lang)}),next:{...active,originalLocale:undefined}}]:[]),
  ...(active.order?[{key:'sort',label:filterLabel(active.order),next:{...active,order:undefined}}]:[]),...(['tags','tagsExclude',...filterGroups.map(g=>g[0])] as const).flatMap(key=>(active[key]??[]).map(value=>({key:`${key}:${value}`,label:(key==='tagsExclude'?t('explore.excludePrefix'):'')+(active.tagTitles?.[value]??opts?.tags.find(t=>t.key===value)?.title??filterLabel(value)),next:{...active,[key]:active[key]?.filter(v=>v!==value)}})))];
 const current=p.sources.find(s=>s.name===p.source);
 const exploreCards=useMemo(()=>counts.items.map(m=>({key:m.id,manga:withChapterCount(m,p.chapterCounts),open:()=>p.openDetail(m)})),[counts.items,p.chapterCounts,p.openDetail]);
 if(domainOpen)return <SourceDomainEditor source={p.source} title={current?.title??p.source} onClose={()=>{setDomainOpen(false);requestAnimationFrame(()=>catMenuTrigger.current?.focus());}} onSaved={domains=>{
  p.onSourceDomainsChange(domains);setDomainOpen(false);O(undefined);FE('');V(false);
  if(/HTTP (401|403|429)\b/.test(error)||isVerificationError(error)||(current&&isKnownProtected(current,p.sourceHealth)))return;
  const {offset:_,query:word,...activeFilter}=applied.current.filter;
  load(false,{source:p.source,query:word??'',filter:activeFilter});
 }}/>;
 return <><header className="view-topbar catalog-topbar"><div className="topbar-head"><BackTitle title={current?.title??p.source} label={t('explore.backToSources')} onBack={p.onCloseSource} className="catalog-back"/><ThemeToggle settings={p.settings} update={p.update}/></div>
   <form className="toolbar compact-search" onSubmit={e=>{e.preventDefault();apply(filter,'query');}}>
    <input type="search" aria-label={t('explore.searchAria')} placeholder={t('explore.searchPlaceholder')} value={query} onChange={e=>Q(e.target.value)} maxLength={250}/>
    <SearchSubmit disabled={opts?.capabilities.search===false} label={t('explore.searchBtn')}/>
    <button type="button" className="icon-button catalog-filter-trigger" aria-label={chips.length?t('explore.filtersCountAria',{count:chips.length}):t('explore.filtersTitle')} title={t('explore.filtersTitle')} aria-expanded={show} data-active-filters={chips.length} onClick={()=>show?V(false):openFilters()}><SlidersHorizontal size={16} aria-hidden="true"/></button>
    <div className="library-menu-wrap" ref={catMenuRef} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setCatMenuOpen(false);}}>
     <button ref={catMenuTrigger} type="button" className="icon-button library-menu-trigger" aria-label={t('explore.moreOptionsAria')} title={t('explore.moreOptionsAria')} aria-haspopup="dialog" aria-expanded={catMenuOpen} data-active-filters={Number(!!nativeMinimum||scanEnabled)} onClick={()=>setCatMenuOpen(v=>!v)}><MoreVertical aria-hidden="true"/></button>
     {catMenuOpen&&<div className="library-menu-popover" role="dialog" aria-label={t('explore.sourceOptionsAria')} onKeyDown={e=>{
      if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
      const buttons=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)'));
      const index=buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next=e.key==='Home'?0:e.key==='End'?buttons.length-1:(index+buttons.length+(e.key==='ArrowDown'?1:-1))%buttons.length;
      e.preventDefault();buttons[next]?.focus();
     }}>
      <SegmentedControl label={t('settings.layout')} value={p.settings.view_mode} options={[{value:'grid',label:t('settings.grid')},{value:'list',label:t('settings.list')}]} onChange={v=>p.update({view_mode:v})}/>
      {p.settings.view_mode==='grid'&&<SegmentedControl label={t('settings.columnsPerRow')} value={String(p.settings.grid_columns)} options={gridColumnOptions} onChange={v=>p.update({grid_columns:Number(v)})}/>}
      <button type="button" role="menuitem" onClick={()=>{closeCatalogMenu();setDomainOpen(true);}}><Globe size={15} aria-hidden="true"/>{t('explore.domainBtn')}</button>
      <button type="button" role="menuitem" onClick={()=>{openFilters();closeCatalogMenu();}}><SlidersHorizontal size={15} aria-hidden="true"/>{t('explore.filterMinChapters')}{nativeMinimum||threshold?` · ${nativeMinimum||threshold}+`:scanEnabled&&sortCount?` · ${filterLabel('CHAPTERS')}`:''}</button>
      <button type="button" role="menuitem" title={t('explore.randomTooltip')} disabled={busy||!counts.items.length} onClick={()=>{closeCatalogMenu();const item=counts.items[Math.floor(Math.random()*counts.items.length)];if(item)p.openDetail(item);}}><Shuffle size={15} aria-hidden="true"/>{t('sources.random')}</button>
     </div>}
    </div>
   </form></header>
  
   {(!!nativeMinimum||scanEnabled)&&<section className="chapter-filter" aria-label={t('explore.filterMinChapters')}>
    {!!nativeMinimum&&<p role="status" data-native-chapter-filter={nativeMinimum}>{t('explore.nativeMinChapters',{count:nativeMinimum})}</p>}
    {scanEnabled&&<div className="toolbar chapter-scan"><output aria-live="polite" data-chapter-scan={scanRunning?'running':scanPaused?'paused':'idle'}>{t('explore.scanProgress',{done:counts.checked+counts.unavailable,total:items.length,matched:counts.matched})}{counts.unavailable?t('explore.scanUnavailable',{count:counts.unavailable}):''}{scanFailure?` · ${scanFailure}`:''}{t('explore.scanPageScope')}</output>
     {scanRunning?<button type="button" onClick={()=>{scanGeneration.current++;SQ(false);SP(true);SR(false);}}>{t('explore.stopScan')}</button>:<button type="button" disabled={busy||scanBlocked||!counts.pending} onClick={()=>{SP(false);SF('');SQ(true);SE(n=>n+1);}}>{t('explore.scanLoaded')}</button>}</div>}</section>}
  {note&&<p role="status" className="muted">{note}</p>}
  {!!chips.length&&<div className="toolbar active-filter-chips" aria-label={t('explore.activeFiltersAria')}>{chips.map(c=><button key={c.key} type="button" className="active-chip" aria-label={t('explore.removeChipAria',{label:c.label})} onClick={()=>apply(c.next,'filter',applied.current.filter.query??'')}>{c.label}<X size={15} aria-hidden="true"/></button>)}<button type="button" onClick={clearFilters}>{t('explore.clearAllChips')}</button></div>}
  <div className={`explore-split${show?' has-filters':''}`}>
   {show&&<section className="section-panel explore-filters" aria-label={t('explore.filtersPanelAria')}>{filterError?<p role="alert">{filterError} {isVerificationError(filterError)&&<VerifyHandoffButton url={sourceUrl} source={p.source}/>} {!(/HTTP (401|403|429)\b/.test(filterError))&&<> <button onClick={()=>RO(n=>n+1)}>{t('common.retry')}</button></>}</p>:!opts?<p role="status">{t('explore.loadingFilters')}</p>:<>
   {opts.sortOrders.length>1&&<label className="filter-sort">{t('explore.sortLabel')} <select aria-label={t('explore.sortLabel')} value={filter.order??''} onChange={e=>F(prev=>({...prev,order:e.target.value||undefined}))}><option value="">{t('explore.sortDefault')}{opts.defaultSortOrder?` · ${filterLabel(opts.defaultSortOrder)}`:''}</option>{opts.sortOrders.map(v=><option value={v} key={v}>{filterLabel(v)}</option>)}</select></label>}
   {!!opts.tags.length&&<fieldset className="filter-group"><legend>{t('explore.genresLabel')}</legend><input type="search" aria-label={t('explore.genresLabel')} placeholder={t('explore.searchGenresPlaceholder')} value={tagSearch} onChange={e=>TS(e.target.value)}/>
   {opts.capabilities.multipleTags===false&&<p className="muted">{t('explore.singleTagOnly')}</p>}
   <div className="filter-pills filter-tags">{opts.tags.filter(t=>searchText(t.title).includes(searchText(tagSearch.trim()))).map(tg=>{const included=filter.tags?.includes(tg.key)??false,excluded=filter.tagsExclude?.includes(tg.key)??false;return <span className="filter-tag-pair" key={tg.key}><button type="button" className="filter-pill" data-filter-tag={tg.key} data-tag-state={included?'include':excluded?'exclude':'off'} aria-pressed={included} onClick={()=>toggleTag(tg)}>{included&&<Check aria-hidden="true"/>}{tg.title}</button><button type="button" className="filter-exclude" aria-pressed={excluded} aria-label={t('explore.excludeTagAria',{tag:tg.title})} title={t('explore.excludeTagAria',{tag:tg.title})} onClick={()=>toggleTag(tg,true)}><Minus size={14} aria-hidden="true"/></button></span>;})}</div></fieldset>}
   {filterGroups.map(([key,labelKey])=>{const choices=(opts[key]?.length?opts[key]:(key==='states'?['ONGOING','FINISHED','PAUSED','UPCOMING']:key==='contentTypes'?['MANGA','MANHWA','MANHUA','COMICS']:key==='contentRatings'?['SAFE','SUGGESTIVE','ADULT']:[]));if(!choices.length)return null;return <fieldset className="filter-group" key={key}><legend>{t(labelKey)}</legend><div className="filter-pills">{choices.map(v=>{const selected=filter[key]?.includes(v)??false;return <button className="filter-pill" type="button" key={v} aria-pressed={selected} onClick={()=>toggle(key,v)}>{selected&&<Check size={14} aria-hidden="true"/>}{filterLabel(v)}</button>;})}</div></fieldset>;})}
   <label className="filter-sort">{t('explore.authorLabel')} <input aria-label={t('explore.authorAria')} maxLength={200} value={filter.author??''} onChange={e=>F(prev=>({...prev,author:e.target.value||undefined}))}/></label>
   <div className="filter-year-range"><label>{t('explore.yearFrom')} <input type="number" inputMode="numeric" min={1900} max={2100} step={1} value={filter.yearFrom??''} onChange={e=>setYear('yearFrom',e.target.value)}/></label><label>{t('explore.yearTo')} <input type="number" inputMode="numeric" min={1900} max={2100} step={1} value={filter.yearTo??''} onChange={e=>setYear('yearTo',e.target.value)}/></label></div>
    {opts.capabilities.originalLocale&&!!opts.locales?.length&&<label className="filter-sort">{t('explore.originalLocale')} <select value={filter.originalLocale??''} onChange={e=>F(old=>({...old,originalLocale:e.target.value||undefined}))}><option value="">{t('common.all')}</option>{opts.locales.map(tag=><option key={tag} value={tag}>{tag==='zh-HK'?t('explore.zhHkLabel'):languageLabel(tag,lang)}</option>)}</select></label>}
    {!validYears(filter)&&<p role="status" className="muted">{t('explore.invalidYears')}</p>}
   <fieldset className="filter-group"><legend>{t('filter.minChapters')}</legend>
    {nativeCount?<div className="chapter-presets">{(opts.nativeChapterPresets??[]).map(n=>{const selected=filter.minChapters===n;return <button type="button" className="filter-pill" key={n} aria-pressed={selected} onClick={()=>F(old=>({...old,minChapters:old.minChapters===n?undefined:n}))}>{selected&&<Check size={14} aria-hidden="true"/>}{n}+</button>;})}</div>:<div className="chapter-local">
     <p className="muted">{t('explore.localChapterHint')}</p>
     <label className="filter-sort">{t('filter.minChapters')} <input type="number" aria-label={t('filter.minChapters')} min={0} max={100000} step={1} placeholder="0" value={chapterDraft.minimum} onChange={e=>setChapterDraft({...chapterDraft,minimum:e.target.value})}/></label>
     <div className="chapter-presets" aria-label={t('explore.presetsAria')}>{CHAPTER_PRESETS.filter(n=>n>0).map(n=>{const selected=parseMinChapters(chapterDraft.minimum)===n;return <button type="button" className="filter-pill" key={n} aria-pressed={selected} onClick={()=>setChapterDraft({...chapterDraft,minimum:selected?'':String(n)})}>{selected&&<Check aria-hidden="true"/>}{n}+</button>;})}</div>
     <ToggleSwitch checked={chapterDraft.sort} label={t('explore.sortMostChapters')} onChange={v=>setChapterDraft({...chapterDraft,sort:v})}/>
    </div>}
   </fieldset>
   <div className="toolbar filter-actions"><button type="button" className="primary" disabled={!validYears(filter)} onClick={commitFilters}>{t('common.apply')}</button><button type="button" onClick={clearFilters}>{t('advSearch.clearFilters')}</button></div></>}
   </section>}
  <div className="explore-results" ref={resultsWrapRef}>{busy&&!items.length&&<p role="status">{t('explore.loadingManga')}</p>}{error&&!items.length&&<p role="alert" className="error">{error} {isVerificationError(error)&&<VerifyHandoffButton url={sourceUrl} source={p.source}/>} {!(/HTTP (401|403|429)\b/.test(error))&&<button onClick={()=>{const {offset:_,query:word,...f}=applied.current.filter;load(false,{source:p.source,query:word??'',filter:f});}}>{t('common.retry')}</button>}</p>}{!busy&&!error&&!items.length&&<p>{t('explore.noResults')}</p>}
 <MangaGrid cards={exploreCards} mode={p.settings.view_mode} density={p.settings.grid_density} columns={p.settings.grid_columns} showChaptersBadge={p.settings.show_chapters_badge} showNsfwBadge={p.settings.show_nsfw_badge}/><div className="explore-tail" ref={tail}>{scanEnabled&&items.length>0&&!counts.items.length&&!busy&&!scanRunning&&<p>{t('explore.noVerifiedThreshold')}</p>}{items.length>0&&(error?<p role="alert">{/HTTP 403\b/.test(error)?t('explore.blockedNextPage'):error} {isVerificationError(error)&&<VerifyHandoffButton url={sourceUrl} source={p.source}/>} {(/HTTP (401|403|429)\b/.test(error))?<span>{t('explore.keptLoaded')}</span>:<button onClick={()=>load(true)}>{t('common.retry')}</button>}</p>:busy?<p role="status" className="explore-loading-more">{t('explore.loadingMore')}</p>:!more?<p>{t('explore.endOfResults')}</p>:null)}</div></div></div></>;
}

function SourceDomainEditor({source,title,onClose,onSaved}:{source:string;title:string;onClose:()=>void;onSaved:(domains:Record<string,SourceDomainOverride>)=>void}){
 const {t}=useI18n();
 const [info,setInfo]=useState<SourceDomainInfo>(),[input,setInput]=useState(''),[suffixInput,setSuffixInput]=useState(''),[error,setError]=useState(''),[saving,setSaving]=useState(false),[attempt,setAttempt]=useState(0);
 const back=useRef<HTMLButtonElement>(null);
 useEffect(()=>{let alive=true;back.current?.focus();void api.sourceDomain(source).then(value=>{if(alive){setInfo(value);setInput(value.domain);setSuffixInput(value.customSuffix??'');}},e=>{if(alive)setError(String(e));});return()=>{alive=false;};},[source,attempt]);
 const pasted=splitDomainAndSuffix(input);
 const valid=normalizeDomainInput(pasted.domain);
 const suffixValue=pasted.suffix??suffixInput;
 const suffix=normalizeSuffixInput(suffixValue)??null;
 const suffixOk=!suffixValue.trim()||!!suffix;
 const nextDomain=valid&&valid!==info?.defaultDomain?valid:null;
 const save=async(domain:string|null,suffix:string|null)=>{
  setSaving(true);setError('');
  try{onSaved(await api.setSourceDomain(source,domain,suffix));}catch(e){setError(String(e));setSaving(false);}
 };
 return <section className="source-domain-editor" aria-label={t('domain.aria')}>
   <div className="source-domain-heading"><div><h2>{t('domain.title')}</h2><p>{title}</p></div><button ref={back} type="button" className="icon-button" disabled={saving} aria-label={t('domain.closeAria')} title={t('common.close')} onClick={onClose}><X size={18}/></button></div>
   {error&&<p className="error" role="alert">{error} {!info&&<button type="button" onClick={()=>{setError('');setAttempt(n=>n+1);}}>{t('common.retry')}</button>}</p>}
   {!info&&!error&&<p role="status">{t('domain.loadingConfig')}</p>}
   {info&&<form className="source-domain-form" onSubmit={e=>{e.preventDefault();if(valid&&suffixOk)void save(nextDomain,suffix);}}>
    <dl><div><dt>{t('domain.current')}</dt><dd>{info.domain}{info.customSuffix??''}</dd></div><div><dt>{t('domain.default')}</dt><dd>{info.defaultDomain}</dd></div></dl>
    {info.presetDomains.length>0&&<label>{t('domain.presets')}<select value={info.presetDomains.includes(input)?input:''} disabled={saving} onChange={e=>{if(e.target.value)setInput(e.target.value);}}><option value="">{t('domain.manualEntry')}</option>{[...new Set(info.presetDomains)].map(domain=><option key={domain}>{domain}</option>)}</select></label>}
    <label>{t('domain.manualLabel')}<input value={input} maxLength={520} spellCheck={false} autoComplete="off" disabled={saving} onChange={e=>setInput(e.target.value)} onBlur={()=>{if(valid&&pasted.suffix!==undefined){setInput(valid);setSuffixInput(pasted.suffix);}}} aria-invalid={!!input&&!valid}/></label>
    <label>{t('domain.suffixLabel')}<input value={suffixInput} maxLength={256} placeholder={t('domain.suffixPlaceholder')} spellCheck={false} autoComplete="off" disabled={saving} onChange={e=>setSuffixInput(e.target.value)} aria-invalid={!suffixOk}/></label>
     <p className="muted">{t('domain.suffixHint')}</p>
     {!suffixOk&&<p role="status">{t('domain.suffixInvalid')}</p>}
    <div className="toolbar"><button className="primary" disabled={saving||!valid||!suffixOk||(nextDomain===info.customDomain&&suffix===info.customSuffix)}>{saving?t('common.saving'):t('common.save')}</button><button type="button" disabled={saving||!(info.customDomain||info.customSuffix)} onClick={()=>void save(null,null)}>{t('domain.resetDefault')}</button></div>
   </form>}
  </section>;
}
const sourceTypes=['Manga','Manhwa','Manhua','Hentai','Comics','OTHER'] as const;
function sourceType(source:Source):typeof sourceTypes[number]{
 switch(source.contentType){case 'MANGA':return 'Manga';case 'MANHWA':return 'Manhwa';case 'MANHUA':return 'Manhua';case 'COMICS':return 'Comics';case 'HENTAI':case 'DOUJINSHI':case 'ARTIST_CG':case 'GAME_CG':return 'Hentai';default:return 'OTHER';}
}
function SourcesPanel({p,states,busy,action,localSuggestItems,topSources}:{p:Props;states:Map<string,SourceState>;busy:boolean;action:(fn:()=>Promise<unknown>)=>void;localSuggestItems:MangaSeed[];topSources:[string,number][]}){
 const {t,lang,langLabel}=useI18n();
 const [query,setQuery]=useState(''),[suggestOpen,setSuggestOpen]=useState(false),[catalogQuery,setCatalogQuery]=useState(''),[catalog,setCatalog]=useState(false),[manage,setManage]=useState(false),[menu,setMenu]=useState(false),[subView,setSubView]=useState<'bookmarks'|'statistics'>();
 const [locale,setLocale]=useState(''),[kind,setKind]=useState(''),[status,setStatus]=useState('all'),[editor,setEditor]=useState<Source>(),[message,setMessage]=useState('');
 const [probe,setProbe]=useState<{done:number;total:number;active:boolean}>();
 const wrap=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null),searchInputRef=useRef<HTMLInputElement>(null),returnTo=useRef<HTMLElement|null>(null),generation=useRef(0);
 const shown=p.visible&&!p.exploreIntent;
 useEffect(()=>{if(!shown)setMenu(false);},[shown]);
 useBackHandler(shown&&(menu||suggestOpen),100,()=>{if(menu)setMenu(false);else setSuggestOpen(false);});
 useBackHandler(shown&&(!!editor||!!subView||catalog||manage),40,()=>{if(editor)closeEditor();else if(subView)setSubView(undefined);else if(catalog){setCatalog(false);setMessage('');}else setManage(false);});
 useEffect(()=>()=>{generation.current++;},[]);
 useEffect(()=>{
  if(!menu||!shown)return;
  const outside=(e:PointerEvent)=>{if(e.target instanceof Node&&!wrap.current?.contains(e.target))setMenu(false);};
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.defaultPrevented){e.preventDefault();setMenu(false);trigger.current?.focus();}};
  document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
 },[menu,shown]);
 const matches=(s:Source,value:string)=>searchText(`${s.title} ${s.name}`).includes(searchText(value).trim());
 const enabled=p.sources.filter(s=>states.get(s.name)?.enabled===true);
 const enabledRows=enabled.filter(s=>matches(s,query)).sort((a,b)=>Number(!!states.get(b.name)?.pinned)-Number(!!states.get(a.name)?.pinned)||a.title.localeCompare(b.title,lang));
 const scopedCatalog=filterSourcesByLanguages(p.sources,p.settings.source_languages);
 const locales=sourceLanguageOptions(p.sources,p.settings.source_languages,lang).filter(l=>l.total>0&&(!p.settings.source_languages.length||p.settings.source_languages.includes(l.code)));
 const catalogRows=filterSourcesByHealth(scopedCatalog,p.sourceHealth,{onlyWorking:status==='ok',hideUnreachable:p.settings.hide_unreachable_sources})
   .filter(s=>matches(s,catalogQuery)&&(!locale||sourceLanguage(s.locale)===locale)&&(!kind||sourceType(s)===kind)&&(status!=='enabled'||states.get(s.name)?.enabled)&&(status!=='new'||!p.sourceHealth[s.name]))
   .sort((a,b)=>a.title.localeCompare(b.title,lang));
 const go=(next:boolean,e:HTMLElement)=>{setCatalog(next);setMenu(false);setMessage('');const pane=e.closest('.pane');if(pane)pane.scrollTop=0;};
 const closeEditor=()=>{setEditor(undefined);requestAnimationFrame(()=>returnTo.current?.focus({preventScroll:true}));};
 const openEditor=(source:Source,e:HTMLElement)=>{returnTo.current=e;setEditor(source);setMessage('');};
 const probeBatch=async()=>{
  if(probe?.active)return;
  const targets=(catalog?catalogRows:enabledRows).filter(s=>!s.isBroken&&!isKnownProtected(s,p.sourceHealth)).sort((a,b)=>(p.sourceHealth[a.name]?.checkedAt??0)-(p.sourceHealth[b.name]?.checkedAt??0)).slice(0,20);
  if(!targets.length){setMessage(t('sources.noProbeTargets'));return;}
  setMessage('');const id=++generation.current,total=targets.length;let done=0;setProbe({done,total,active:true});
  try{for(let i=0;i<total&&id===generation.current;i+=5){
   const checkedAt=Date.now(),{results}=await api.probeSources(targets.slice(i,i+5).map(s=>s.name));
   if(id!==generation.current)return;
   done+=results.length;p.onHealthUpdate(results,checkedAt);setProbe({done,total,active:true});
  }}catch(e){if(id===generation.current)setMessage(String(e));}
  finally{if(id===generation.current)setProbe({done,total,active:false});}
 };
 const submitGlobal=(word:string)=>{
  const clean=word.trim();
  if(!clean)return;
  recordRecentQuery(clean);
  setSuggestOpen(false);
  p.onGlobalSearch(clean);
 };
 const openRandom=()=>{
  if(localSuggestItems.length){
   const pick=localSuggestItems[Math.floor(Math.random()*localSuggestItems.length)];
   if(pick){p.openDetail(pick);return;}
  }
  const pool=enabledRows.length?enabledRows:p.sources.filter(s=>!s.isBroken);
  const s=pool[Math.floor(Math.random()*pool.length)];
  if(s)p.openSource(s.name);
 };
 const rows=(items:Source[],directory:boolean)=><ul className="source-catalog-rows" aria-label={directory?t('sources.catalogAria'):t('sources.manageAria')}>{items.map(s=>{
  const state=states.get(s.name),checked=state?.enabled===true,health=p.sourceHealth[s.name],typeLabel=sourceType(s)==='OTHER'?t('explore.typeOther'):sourceType(s);
  return <li key={s.name} data-source={s.name} data-source-locale={sourceLanguage(s.locale)} data-health={health?.status??'unknown'}>
    <button type="button" className="source-catalog-open" title={s.title} onClick={()=>p.openSource(s.name)}><SourceFavicon source={s.name} title={s.title} size="md"/><span><strong>{s.title}</strong><small>{typeLabel} · {langLabel(sourceLanguage(s.locale))}</small></span></button>
    <div className="source-row-tools">
     {!directory&&<button type="button" className="icon-button" aria-pressed={!!state?.pinned} aria-label={t('sources.pinAria',{title:s.title})} title={state?.pinned?t('sources.unpinAction'):t('sources.pinAction')} disabled={busy} onClick={()=>action(()=>api.updateSourceState(s.name,undefined,!state?.pinned))}><Pin size={16}/></button>}
     <button type="button" className="icon-button" aria-label={t('sources.domainAria',{title:s.title})} title={[p.sourceDomains[s.name]?.domain,p.sourceDomains[s.name]?.suffix].filter(Boolean).join('')||t('domain.title')} data-custom-domain={p.sourceDomains[s.name]?.domain} data-custom-suffix={p.sourceDomains[s.name]?.suffix} onClick={e=>openEditor(s,e.currentTarget)}><Globe size={16}/></button>
     <button type="button" className="icon-button source-enable" aria-pressed={checked} aria-label={t('sources.toggleAria',{action:checked?t('sources.disableAction'):t('sources.enableAction'),title:s.title})} title={checked?t('sources.disableAction'):t('sources.enableAction')} disabled={busy} onClick={()=>action(()=>api.updateSourceState(s.name,!checked))}>{checked?<Check size={18}/>:<Plus size={18}/>}</button>
    </div>
   </li>;
 })}</ul>;
 if(subView==='bookmarks'){
  const bmGrid=p.local.bookmarks.filter(r=>r.manga);
  return <>
   <header className="view-topbar"><div className="topbar-head"><BackTitle title={t('tab.bookmarks')} label={t('sources.backToSources')} onBack={()=>setSubView(undefined)} className="source-directory-back"/><ThemeToggle settings={p.settings} update={p.update}/></div></header>
   {bmGrid.length?<MangaGrid cards={bmGrid.map(r=>({key:r.manga.id,manga:applyMangaOverride(withChapterCount(seed(r.manga),p.chapterCounts),p.mangaOverrides),open:()=>p.openDetail(seed(r.manga)),actions:r.bookmarks.map(b=><div className="toolbar" key={`${b.chapter_id}:${b.page_id}`}><button onClick={()=>p.openDetail(seed(r.manga),{chapterId:b.chapter_id,page:b.page,scroll:b.scroll,fromBookmark:true})}>{t('bookmarks.pageBtn',{page:b.page+1})}</button><button aria-label={t('bookmarks.removeAria',{page:b.page+1})} disabled={busy} onClick={()=>action(()=>api.removeBookmark(r.manga.id,b.chapter_id,b.page_id,b.page))}>{t('bookmarks.removeShort')}</button></div>)}))} mode={p.settings.view_mode} density={p.settings.grid_density} columns={p.settings.grid_columns} showProgressBadge={p.settings.show_progress_badge} showChaptersBadge={p.settings.show_chapters_badge} showNsfwBadge={p.settings.show_nsfw_badge}/>:<p className="muted">{t('bookmarks.empty')}</p>}
  </>;
 }
 if(subView==='statistics'){
  return <>
   <header className="view-topbar"><div className="topbar-head"><BackTitle title={t('tab.statistics')} label={t('sources.backToSources')} onBack={()=>setSubView(undefined)} className="source-directory-back"/><ThemeToggle settings={p.settings} update={p.update}/></div></header>
   <dl className="rows">{[[t('stats.libraryManga'),new Set(p.local.favourites.map(r=>r.manga_id)).size],[t('stats.historyManga'),p.local.history.length],[t('stats.bookmarks'),p.local.bookmarks.reduce((n,g)=>n+g.bookmarks.length,0)],[t('stats.enabledSources'),p.local.sources.filter(s=>s.enabled).length],[t('stats.eraseRules'),p.local.hidden.length]].map(([k,v])=><div key={String(k)}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
   <h2>{t('stats.topSources')}</h2>
   <dl className="rows">{topSources.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
  </>;
 }
 return <>
  <div hidden={!!editor}>
  {catalog?<header className="view-topbar source-directory-head"><div className="topbar-head"><BackTitle title={t('sources.catalogTitle')} label={t('common.back')} onBack={()=>{setCatalog(false);setMessage('');}} className="source-directory-back"/><ThemeToggle settings={p.settings} update={p.update}/></div>
   <input className="source-directory-search" type="search" aria-label={t('onboarding.searchSources')} placeholder={t('onboarding.searchSources')} value={catalogQuery} onChange={e=>setCatalogQuery(e.target.value)} maxLength={250}/>
   <div className="source-directory-filters" aria-label={t('sources.catalogTitle')} tabIndex={0}>
    <select aria-label={t('sources.languageAll')} value={locale} onChange={e=>setLocale(e.target.value)}><option value="">{t('sources.languageAll')}</option>{locales.map(l=><option key={l.code} value={l.code}>{l.label}</option>)}</select>
    <select aria-label={t('sources.allStatuses')} value={status} onChange={e=>setStatus(e.target.value)}><option value="all">{t('sources.allStatuses')}</option><option value="ok">{t('sources.statusOk')}</option><option value="enabled">{t('sources.statusEnabled')}</option><option value="new">{t('sources.statusNew')}</option></select>
    {sourceTypes.map(type=><button key={type} type="button" aria-pressed={kind===type} onClick={()=>setKind(kind===type?'':type)}>{type==='OTHER'?t('explore.typeOther'):type}</button>)}
   </div>
  </header>:<header className="view-topbar">
   <div className="search-suggest-wrap"><form className="m3-searchbar" onSubmit={e=>{e.preventDefault();submitGlobal(query);}}>
    <Search size={17} className="m3-searchbar-lead" aria-hidden="true"/>
    <input ref={searchInputRef} type="search" aria-label={t('sources.searchPlaceholder')} placeholder={t('sources.searchPlaceholder')} maxLength={250} value={query} onFocus={()=>setSuggestOpen(true)} onBlur={()=>setSuggestOpen(false)} onChange={e=>{setQuery(e.target.value);setSuggestOpen(true);}}/>
    {!!query&&<button type="button" className="icon-button" aria-label={t('common.clear')} onClick={()=>setQuery('')}><X size={16} aria-hidden="true"/></button>}
    <ThemeToggle settings={p.settings} update={p.update}/>
    <div className="library-menu-wrap" ref={wrap}><button type="button" ref={trigger} className="icon-button library-menu-trigger" aria-label={t('tab.sources')} aria-haspopup="dialog" aria-expanded={menu} onClick={()=>setMenu(v=>!v)}><MoreVertical/></button>
     {menu&&<div className="library-menu-popover" role="menu" aria-label={t('tab.sources')}><button type="button" role="menuitem" onClick={()=>{setManage(v=>!v);setMenu(false);trigger.current?.focus();}}>{manage?<LayoutGrid size={16} aria-hidden="true"/>:<List size={16} aria-hidden="true"/>}{manage?t('sources.gridView'):t('sources.manageEnabled')}</button><button type="button" role="menuitem" disabled={probe?.active} onClick={()=>{setMenu(false);void probeBatch();}}><RefreshCw size={16} aria-hidden="true"/>{t('sources.probeEnabled')}</button></div>}
    </div>
   </form><LiveSearchSuggestions open={shown&&suggestOpen} query={query} api={api} sources={p.sources} localItems={localSuggestItems} onOpenManga={m=>p.openDetail(m)} onOpenSource={s=>p.openSource(s.name)} onOpenTag={p.onOpenTag} onPickQuery={q=>{setQuery(q);submitGlobal(q);}} onSubmitGlobal={()=>submitGlobal(query)} onClose={()=>setSuggestOpen(false)}/></div>
   <div className="explore-actions-grid" aria-label={t('tab.sources')}>
    <button type="button" className="explore-action-btn" onClick={()=>setSubView('bookmarks')}><Bookmark size={17} aria-hidden="true"/><span>{t('tab.bookmarks')}</span></button>
    <button type="button" className="explore-action-btn" onClick={openRandom}><Shuffle size={17} aria-hidden="true"/><span>{t('sources.random')}</span></button>
    <button type="button" className="explore-action-btn" onClick={()=>setSubView('statistics')}><ChartColumn size={17} aria-hidden="true"/><span>{t('tab.statistics')}</span></button>
    <button type="button" className="explore-action-btn" onClick={()=>p.onOpenAdvancedSearch?.()}><SlidersHorizontal size={17} aria-hidden="true"/><span>{t('advSearch.title')}</span></button>
    <button type="button" className="explore-action-btn" onClick={()=>{if(query.trim())submitGlobal(query);else{searchInputRef.current?.focus();setSuggestOpen(true);}}}><Search size={17} aria-hidden="true"/><span>{t('sources.globalSearch')}</span></button>
   </div>
  </header>}
  <div className="source-directory-summary"><p className="source-directory-section-title">{catalog?`${catalogRows.length} / ${scopedCatalog.length}`:t('sources.title')}</p>{catalog?<button type="button" disabled={probe?.active} onClick={()=>void probeBatch()}>{t('sources.probeActive')}</button>:<button type="button" className="source-directory-link" onClick={e=>go(true,e.currentTarget)}>{t('sources.catalog')}</button>}</div>
  {probe&&<div className="toolbar"><output aria-live="polite">{probe.done} / {probe.total}{probe.active?'…':''}</output>{probe.active&&<button type="button" onClick={()=>{generation.current++;setProbe({...probe,active:false});}}>{t('common.cancel')}</button>}</div>}{message&&<p role="status" className="muted">{message}</p>}
  {catalog?(catalogRows.length?rows(catalogRows,true):<p className="muted">{t('sources.noMatch')}</p>):enabledRows.length?(manage?rows(enabledRows,false):
   <ul className="source-logo-grid" aria-label={t('sources.title')}>{enabledRows.map(s=><li key={s.name}><button type="button" title={s.title} className="source-tile" data-source={s.name} data-source-locale={sourceLanguage(s.locale)} data-health={p.sourceHealth[s.name]?.status??'unknown'} onClick={()=>p.openSource(s.name)}><SourceFavicon source={s.name} title={s.title} size="lg"/><span className="source-tile-title">{states.get(s.name)?.pinned&&<Pin size={11} aria-hidden="true"/>}<span>{s.title}</span></span></button></li>)}</ul>):<p className="muted">{enabled.length?t('sources.noMatch'):t('sources.noEnabled')}</p>}
  </div>
  {editor&&<SourceDomainEditor key={editor.name} source={editor.name} title={editor.title} onClose={closeEditor} onSaved={domains=>{p.onSourceDomainsChange(domains);setMessage(t('domain.appliedNotice'));closeEditor();}}/>}
 </>;
}

function LanSyncSettingsPanel({visible,enabled,onToggle,onReload}:{visible:boolean;enabled:boolean;onToggle:(v:boolean)=>void;onReload:()=>Promise<void>}){
 const {t}=useI18n();
 const [status,setStatus]=useState<import('../types').LanSyncStatus>(),[peerInput,setPeerInput]=useState(''),[busy,setBusy]=useState(false),[msg,setMsg]=useState(''),[err,setErr]=useState('');
 const refresh=async()=>{try{setStatus(await api.lanSyncStatus());}catch(e){setErr(String(e));}};
 useEffect(()=>{if(!visible)return;void refresh();const timer=window.setInterval(()=>{void refresh();},3500);return()=>window.clearInterval(timer);},[visible]);
 const runTask=async(fn:()=>Promise<void>)=>{setBusy(true);setErr('');setMsg('');try{await fn();}catch(e){setErr(String(e));}finally{setBusy(false);}};
 return <>
  <h2>{t('settings.lanSyncTitle')}</h2>
  <p className="muted">{t('lanSync.desc')}</p>
  <ToggleSwitch checked={enabled} label={t('settings.lanSyncToggle')} onChange={v=>onToggle(v)}/>
  {err&&<p className="error" role="alert">{err}</p>}
  {msg&&<p role="status">{msg}</p>}
  {status&&<dl className="rows">
   <div><dt>{t('lanSync.thisDevice')}</dt><dd>{status.local.alias}</dd></div>
   <div><dt>{t('lanSync.listenAddr')}</dt><dd>{status.localIps.length?status.localIps.map(ip=>`${ip}:${status.local.port}`).join(', '):`0.0.0.0:${status.local.port}`}</dd></div>
   <div><dt>{t('lanSync.localHistory')}</dt><dd>{t('lanSync.mangaCount',{count:status.local.historyCount})}</dd></div>
   <div><dt>{t('lanSync.lastSync')}</dt><dd>{status.lastSyncSummary||t('lanSync.neverSynced')}</dd></div>
  </dl>}
  <div className="toolbar">
   <button type="button" className="primary" disabled={busy||!enabled} onClick={()=>void runTask(async()=>{const res=await api.lanSyncNow();setStatus(await api.lanSyncStatus());setMsg(res.summary);if(res.applied>0)await onReload();})}>{busy?t('lanSync.syncing'):t('settings.lanSyncNow')}</button>
   <button type="button" disabled={busy} onClick={()=>void runTask(async()=>{setStatus(await api.lanSyncDiscover());setMsg(t('lanSync.multicastSent'));})}>{t('settings.lanSyncScan')}</button>
  </div>
  <form className="toolbar" onSubmit={e=>{e.preventDefault();const clean=peerInput.trim();if(!clean)return;void runTask(async()=>{const next=await api.lanSyncAddPeer(clean);setStatus(next);setPeerInput('');const res=await api.lanSyncNow(clean);setStatus(await api.lanSyncStatus());setMsg(res.summary);if(res.applied>0)await onReload();});}}>
   <input aria-label={t('lanSync.peerIpAria')} placeholder={t('lanSync.peerIpPlaceholder')} value={peerInput} onChange={e=>setPeerInput(e.target.value)} maxLength={128}/>
   <button type="submit" disabled={busy||!peerInput.trim()}>{t('lanSync.addAndSync')}</button>
  </form>
  <h3>{t('lanSync.discoveredHeading')}</h3>
  {status?.peers.length?<ul className="source-catalog-rows" aria-label={t('lanSync.listAria')}>{status.peers.map(peer=>{
   const addr=peer.ip?`${peer.ip}:${peer.port}`:peer.fingerprint;
   return <li key={peer.fingerprint+'@'+addr}>
    <div className="source-catalog-open"><span><strong>{peer.alias}</strong><small>{peer.deviceModel} · {addr} · {t('lanSync.mangaCount',{count:peer.historyCount})}</small></span></div>
    <div className="source-row-tools">
     <button type="button" disabled={busy||!enabled||!peer.ip} onClick={()=>void runTask(async()=>{const res=await api.lanSyncNow(`${peer.ip}:${peer.port}`);setStatus(await api.lanSyncStatus());setMsg(res.summary);if(res.applied>0)await onReload();})}>{t('lanSync.syncBtn')}</button>
     {peer.manual&&peer.ip&&<button type="button" disabled={busy} onClick={()=>void runTask(async()=>{setStatus(await api.lanSyncRemovePeer(`${peer.ip}:${peer.port}`));})}>{t('favourites.delete')}</button>}
    </div>
   </li>;
  })}</ul>:<p className="muted">{t('lanSync.emptyPeers')}</p>}
 </>;
}

export function ThemeToggle({settings,update}:Pick<Props,'settings'|'update'>){
 const {t}=useI18n();
 const dark=settings.theme_mode==='dark',label=dark?t('nav.lightTheme'):t('nav.darkTheme');
 return <button type="button" className="theme-toggle icon-button" title={label} aria-label={label} onClick={()=>update({theme_mode:dark?'light':'dark'})}>{dark?<Sun/>:<Moon/>}</button>;
}
function BackTitle({title,label,onBack,className}:{title:string;label:string;onBack:()=>void;className:string}){
 return <div className="topbar-back-group"><button type="button" className={`icon-button ${className}`} aria-label={label} title={label} onClick={onBack}><ArrowLeft aria-hidden="true"/></button><h1 title={title}>{title}</h1></div>;
}
function SearchSubmit({disabled,label}:{disabled:boolean;label?:string}){
 const {t}=useI18n();
 const ariaLabel=label??t('globalSearch.allSourcesSubmit');
 return <button type="submit" className="icon-button search-submit" aria-label={ariaLabel} title={ariaLabel} disabled={disabled}><Search size={16} aria-hidden="true"/></button>;
}
function isKnownProtected(source:Source,health:SourceHealthMap){
 return health[source.name]?.status==='protected';
}

type GlobalProps=Pick<Props,'sources'|'sourceHealth'|'chapterCounts'|'settings'|'update'|'visible'|'onHealthUpdate'>&{
 initialQuery:string;initialAdult?:boolean;initialOpenFilters?:boolean;states:SourceState[];localItems?:MangaSeed[];onOpenDetail:Props['openDetail'];onOpenSource:Props['openSource'];onOpenTag:Props['onOpenTag'];onBack:()=>void;
};
type GlobalAdvFilter={order?:string;genres:string[];genresExclude:string[];states:string[];contentTypes:string[];contentRatings:string[];minChapters?:number;author?:string;yearFrom?:number;yearTo?:number};
const EMPTY_GLOBAL_FILTER:GlobalAdvFilter={genres:[],genresExclude:[],states:[],contentTypes:[],contentRatings:[]};
const ADV_GENRES=['Action','Adventure','Comedy','Drama','Fantasy','Romance','Isekai','Reincarnation','Martial arts','Slice of life','School life','Mystery','Horror','Psychological','Supernatural','Sci-fi','Sports','Historical','Thriller','Harem','Ecchi','Mecha','Tragedy','Shounen','Shoujo','Seinen','Josei','Webtoon','One-shot','Villainess'] as const;
const ADV_SORTS=['POPULARITY','UPDATED','NEWEST','RATING','CHAPTERS'] as const;
const ADV_STATES=['ONGOING','FINISHED','PAUSED','UPCOMING'] as const;
const ADV_TYPES=['MANGA','MANHWA','MANHUA','COMICS','NOVEL','ONE_SHOT'] as const;
const ADV_RATINGS=['SAFE','SUGGESTIVE','ADULT'] as const;
const GLOBAL_BATCH_SIZE=30;
type SearchProgress={total:number;done:number;searched:number;matched:number;reachable:number;unsupported:number;unreachable:number;skipped:number;groups:GlobalSearchResult['groups']};
const adultSources=new Set(['HENTAI','DOUJINSHI','ARTIST_CG','GAME_CG']);
const globalPriorities=['TRUYENQQ','MANGAHERE','MANGAPILL','MANGAFREAK','MANGATOWN','TRUYENGG','OTRUYEN','MANGABALL_VI'];
const priority=(s:string)=>{const rank=globalPriorities.indexOf(s);return rank<0?globalPriorities.length:rank;};
const bestScore=(g:GlobalSearchResult['groups'][number])=>(g.items[0] as (MangaSeed&{matchScore?:number})|undefined)?.matchScore??0;
const hasAdvCriteria=(f:GlobalAdvFilter)=>Boolean(f.order||f.genres.length||f.genresExclude.length||f.states.length||f.contentTypes.length||f.contentRatings.length||f.minChapters||f.author?.trim()||f.yearFrom||f.yearTo);
// Concurrent search sweep across working sources of any language.
const globalSearchLimiter=createLimiter(6);
export function GlobalSearchView(p:GlobalProps){
 const {t,lang:uiLang,filterLabel,langLabel}=useI18n();
 const [allWorkingSources,setAllWorkingSources]=useState<Source[]>(()=>p.sources);
 useEffect(()=>{let alive=true;void api.allSources().then(list=>{if(alive&&list.length)setAllWorkingSources(list);},()=>{});return()=>{alive=false;};},[]);
 useEffect(()=>{setAllWorkingSources(prev=>prev.length>p.sources.length?prev:p.sources);},[p.sources]);
 const activeSources=allWorkingSources.length?allWorkingSources:p.sources;
 const locales=useMemo(()=>allLanguageOptions(activeSources,uiLang),[activeSources,uiLang]);
 const statesMap=new Map(p.states.map(state=>[state.source,state]));
 const enabledCount=activeSources.filter(s=>!s.isBroken&&statesMap.get(s.name)?.enabled).length;
 const hasEnabledAdult=activeSources.some(s=>statesMap.get(s.name)?.enabled&&adultSources.has(s.contentType));
 const defaultAdult=Boolean(p.initialAdult||hasEnabledAdult);
 const [query,Q]=useState(p.initialQuery),[suggestOpen,setSuggestOpen]=useState(false),[filterOpen,setFilterOpen]=useState(Boolean(p.initialOpenFilters)),[lang,L]=useState(''),[adult,AD]=useState(()=>defaultAdult),[working,W]=useState(false),[busy,B]=useState(false),[stopped,S]=useState(false),[error,E]=useState(''),[progress,P]=useState<SearchProgress>();
 const [enabledOnly,EO]=useState(()=>!p.initialOpenFilters&&enabledCount>0&&(!p.initialAdult||hasEnabledAdult)),[hideErrors,setHideErrors]=useState(true),[remainingPool,setRemainingPool]=useState<Source[]>([]);
 const [draftFilter,setDraftFilter]=useState<GlobalAdvFilter>(EMPTY_GLOBAL_FILTER),[activeFilter,setActiveFilter]=useState<GlobalAdvFilter>(EMPTY_GLOBAL_FILTER),[genreSearch,setGenreSearch]=useState('');
 const request=useRef(0),started=useRef(false),searchInput=useRef<HTMLInputElement>(null),latestHealth=useRef(p.sourceHealth);
 const filterPanelRef=useRef<HTMLDivElement>(null),filterTriggerRef=useRef<HTMLButtonElement>(null);
 const activeQuery=useRef(''),activeFilterRef=useRef<GlobalAdvFilter>(EMPTY_GLOBAL_FILTER),progressRef=useRef<SearchProgress|undefined>(undefined);
 latestHealth.current=p.sourceHealth;
 const pinned=(name:string)=>Number(!!statesMap.get(name)?.pinned);
 const enabled=(name:string)=>Number(!!statesMap.get(name)?.enabled);
 const sortCandidates=(list:Source[])=>list.sort((a,b)=>pinned(b.name)-pinned(a.name)||enabled(b.name)-enabled(a.name)||priority(a.name)-priority(b.name)||Number(CURATED_LANGUAGES.includes(sourceLanguage(b.locale)))-Number(CURATED_LANGUAGES.includes(sourceLanguage(a.locale)))||a.title.localeCompare(b.title,uiLang));
 const publish=(next:SearchProgress)=>{progressRef.current={...next};P(progressRef.current);};
 const stop=()=>{request.current++;B(false);S(true);};
 const validGlobalYears=(f:GlobalAdvFilter)=>[f.yearFrom,f.yearTo].every(y=>y===undefined||(Number.isInteger(y)&&y>=1900&&y<=2100))&&(f.yearFrom===undefined||f.yearTo===undefined||f.yearFrom<=f.yearTo);
 const sweepSources=async(list:Source[],clean:string,adv:GlobalAdvFilter,id:number,initial:SearchProgress)=>{
  const live=()=>id===request.current;
  const result={...initial};
  const hasViDiacritics=/[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i.test(clean);
  const reqPayload:Omit<ListFilter,'offset'>={
   tolerant:true,
   query:clean||undefined,
   order:adv.order,
   genres:adv.genres.length?adv.genres:undefined,
   genresExclude:adv.genresExclude.length?adv.genresExclude:undefined,
   states:adv.states.length?adv.states:undefined,
   contentTypes:adv.contentTypes.length?adv.contentTypes:undefined,
   contentRatings:adv.contentRatings.length?adv.contentRatings:undefined,
   minChapters:adv.minChapters,
   author:adv.author?.trim()||undefined,
   yearFrom:adv.yearFrom,
   yearTo:adv.yearTo,
  };
  try{
   await Promise.all(list.map(source=>globalSearchLimiter(async()=>{
    if(!live())return;
    if(!enabled(source.name)&&isKnownProtected(source,latestHealth.current)){result.done++;result.skipped++;publish(result);return;}
    const start=performance.now(),checkedAt=Date.now();
    const health=(status:SourceHealthUpdate['status'],count:number)=>{
     const entry={status,count,latencyMs:Math.round(performance.now()-start),checkedAt};
     if(status==='protected'&&(latestHealth.current[source.name]?.checkedAt??0)<=checkedAt){
      latestHealth.current={...latestHealth.current,[source.name]:entry};
     }
     p.onHealthUpdate([{source:source.name,...entry}],checkedAt);
    };
    let raw:MangaSeed[];
    try{raw=await api.list(source.name,{offset:0,...reqPayload});}
    catch(err){
     const msg=String(err);
     const unsupported=/search_unsupported|không hỗ trợ tìm theo tên/i.test(msg);
     if(/protected_source|HTTP (401|403)\b/i.test(msg))health('protected',0);
     else if(live()&&!unsupported&&!/HTTP 429\b/i.test(msg))health('error',0);
     if(!live())return;
     result.done++;
     if(unsupported)result.unsupported++;
     else{result.searched++;result.unreachable++;}
     publish(result);return;
    }
    if(!live())return;
    const unique=appendUniqueById<MangaSeed>([],raw).items.filter(m=>{
     if(!adv.minChapters)return true;
     const withCnt=withChapterCount(m,p.chapterCounts);
     return withCnt.chaptersCount===undefined||withCnt.chaptersCount>=adv.minChapters;
    });
    const scored=clean
     ?unique.map(m=>({...m,matchScore:scoreTitleMatch(clean,m.title,m.altTitles)})).sort((a,b)=>b.matchScore-a.matchScore)
     :unique.map(m=>({...m,matchScore:1}));
    const srcLang=sourceLanguage(source.locale);
    const foreignJunk=!!clean&&hasViDiacritics&&srcLang!=='vi'&&srcLang!=='multi'&&scored.every(m=>m.matchScore===0);
    const items=foreignJunk?[]:scored.slice(0,12);
    health(items.length?'ok':'empty',items.length);
    result.done++;result.searched++;result.reachable++;
    if(items.length){
     const group={source:source.name,title:source.title,locale:source.locale,items};
     result.groups=[...result.groups.filter(g=>g.source!==source.name),group].sort((a,b)=>((bestScore(b)>0?1:0)-(bestScore(a)>0?1:0))||bestScore(b)-bestScore(a)||pinned(b.source)-pinned(a.source)||priority(a.source)-priority(b.source)||b.items.length-a.items.length||a.title.localeCompare(b.title,uiLang));
     result.matched=result.groups.length;
    }
    publish(result);
   })));
  }catch{if(live())E(t('globalSearch.nextBatchFailed'));}
  finally{if(live())B(false);}
 };
 const poolStats=useMemo(()=>{
  const scope=activeSources.filter(s=>!s.isBroken&&(!lang||sourceLanguage(s.locale)===lang)&&(adult||!adultSources.has(s.contentType)));
  const available=scope.filter(s=>enabled(s.name)||!isKnownProtected(s,p.sourceHealth));
  return filterSourcesByHealth(available,p.sourceHealth,{onlyWorking:working,hideUnreachable:hideErrors}).length;
 },[activeSources,lang,adult,working,hideErrors,p.sourceHealth,p.states]);
 const run=(input:string,next?:{lang?:string;enabledOnly?:boolean;working?:boolean;adult?:boolean;hideErrors?:boolean;filter?:GlobalAdvFilter})=>{
  const clean=input.trim();
  const adv=next?.filter??draftFilter;
  if(!validGlobalYears(adv)){E(t('globalSearch.invalidYears'));return;}
  if((!clean&&!hasAdvCriteria(adv))||!activeSources.length)return;
  if(clean)recordRecentQuery(clean);
  const effLang=next?.lang!==undefined?next.lang:lang;
  const effEnabledOnly=next?.enabledOnly!==undefined?next.enabledOnly:enabledOnly;
  const effWorking=next?.working!==undefined?next.working:working;
  const effAdult=next?.adult!==undefined?next.adult:adult;
  const effHideErrors=next?.hideErrors!==undefined?next.hideErrors:hideErrors;
  const id=++request.current;
  const scope=activeSources.filter(s=>!s.isBroken&&(!effLang||sourceLanguage(s.locale)===effLang)&&(effAdult||!adultSources.has(s.contentType)));
  const available=scope.filter(s=>enabled(s.name)||!isKnownProtected(s,latestHealth.current));
  const candidates=sortCandidates(filterSourcesByHealth(available,latestHealth.current,{onlyWorking:effWorking,hideUnreachable:effHideErrors}));
  const limited=effEnabledOnly&&enabledCount>0;
  const targetPool=limited?candidates.filter(s=>enabled(s.name)):candidates;
  const primary=limited?targetPool:targetPool.slice(0,GLOBAL_BATCH_SIZE);
  const rest=limited?candidates.filter(s=>!enabled(s.name)):targetPool.slice(GLOBAL_BATCH_SIZE);
  activeQuery.current=clean;activeFilterRef.current=adv;setActiveFilter(adv);setRemainingPool(rest);
  const initial:SearchProgress={total:primary.length,done:0,searched:0,matched:0,reachable:0,unsupported:0,unreachable:0,skipped:scope.length-available.length,groups:[]};
  publish(initial);E('');S(false);B(!!primary.length);
  if(primary.length)void sweepSources(primary,clean,adv,id,initial);
 };
 const continueRemaining=()=>{
  const previous=progressRef.current;
  if(busy||stopped||!previous||!remainingPool.length)return;
  const id=++request.current;
  const batch=remainingPool.slice(0,GLOBAL_BATCH_SIZE);
  const nextRest=remainingPool.slice(GLOBAL_BATCH_SIZE);
  const initial={...previous,total:previous.total+batch.length};
  setRemainingPool(nextRest);publish(initial);E('');B(true);S(false);
  void sweepSources(batch,activeQuery.current,activeFilterRef.current,id,initial);
 };
 useEffect(()=>{
  if(!started.current&&p.sources.length){
   started.current=true;
   const initEnabled=!p.initialOpenFilters&&enabledCount>0&&(!p.initialAdult||hasEnabledAdult),initAdult=defaultAdult;
   EO(initEnabled);AD(initAdult);
   if(p.initialQuery.trim())run(p.initialQuery,{enabledOnly:initEnabled,adult:initAdult});
  }
 },[p.sources.length]);
 useEffect(()=>{searchInput.current?.focus({preventScroll:true});return()=>{request.current++;started.current=false;};},[]);
 useBackHandler(p.visible&&suggestOpen,100,()=>{setSuggestOpen(false);});
 useEffect(()=>{
  if(!p.visible)return;
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.defaultPrevented){if(filterOpen&&!p.initialOpenFilters)setFilterOpen(false);else p.onBack();}};
  window.addEventListener('keydown',escape);return()=>window.removeEventListener('keydown',escape);
 },[p.visible,p.onBack,filterOpen,p.initialOpenFilters]);
 const localMatches=useMemo(()=>{
  const q=(activeQuery.current||query).trim();
  if(!q||!p.localItems?.length)return [];
  return p.localItems
   .map(m=>({m,s:scoreTitleMatch(q,m.title,m.altTitles)}))
   .filter(x=>x.s>=0.35)
   .sort((a,b)=>b.s-a.s)
   .slice(0,12)
   .map(x=>x.m);
 },[query,activeQuery.current,p.localItems]);
 const toggleGenre=(g:string,exclude=false)=>setDraftFilter(old=>{
  const on=(exclude?old.genresExclude:old.genres).includes(g);
  const genres=old.genres.filter(x=>x!==g),genresExclude=old.genresExclude.filter(x=>x!==g);
  if(!on){if(exclude)genresExclude.push(g);else genres.push(g);}
  return {...old,genres,genresExclude};
 });
 const toggleListField=(key:'states'|'contentTypes'|'contentRatings',val:string)=>setDraftFilter(old=>({
  ...old,[key]:old[key].includes(val)?old[key].filter(x=>x!==val):[...old[key],val],
 }));
 const activeFilterCount=Number(!!lang)+Number(working)+Number(!enabledOnly)+Number(hideErrors)+draftFilter.genres.length+draftFilter.genresExclude.length+draftFilter.states.length+draftFilter.contentTypes.length+draftFilter.contentRatings.length+Number(!!draftFilter.order)+Number(!!draftFilter.minChapters)+Number(!!draftFilter.author?.trim())+Number(!!draftFilter.yearFrom||!!draftFilter.yearTo);
 const advChips=[
  ...(activeFilter.order?[{key:'order',label:filterLabel(activeFilter.order),next:{...activeFilter,order:undefined}}]:[]),
  ...activeFilter.genres.map(g=>({key:`g:${g}`,label:g,next:{...activeFilter,genres:activeFilter.genres.filter(x=>x!==g)}})),
  ...activeFilter.genresExclude.map(g=>({key:`gx:${g}`,label:`- ${g}`,next:{...activeFilter,genresExclude:activeFilter.genresExclude.filter(x=>x!==g)}})),
  ...(['states','contentTypes','contentRatings'] as const).flatMap(k=>activeFilter[k].map(v=>({key:`${k}:${v}`,label:filterLabel(v),next:{...activeFilter,[k]:activeFilter[k].filter(x=>x!==v)}}))),
  ...(activeFilter.minChapters?[{key:'minCh',label:`${activeFilter.minChapters}+`,next:{...activeFilter,minChapters:undefined}}]:[]),
  ...(activeFilter.author?[{key:'author',label:activeFilter.author,next:{...activeFilter,author:undefined}}]:[]),
  ...((activeFilter.yearFrom||activeFilter.yearTo)?[{key:'years',label:`${activeFilter.yearFrom??'…'}–${activeFilter.yearTo??'…'}`,next:{...activeFilter,yearFrom:undefined,yearTo:undefined}}]:[]),
 ];
 return <><header className="view-topbar global-topbar"><div className="topbar-head"><BackTitle title={t('advSearch.title')} label={t('common.back')} onBack={p.onBack} className="global-back"/><ThemeToggle settings={p.settings} update={p.update}/></div>
  <div className="search-suggest-wrap"><form className="toolbar compact-search global-search-form" onSubmit={e=>{e.preventDefault();setSuggestOpen(false);run(query);}}><input ref={searchInput} type="search" aria-label={t('common.searchPlaceholder')} placeholder={t('common.searchPlaceholder')} value={query} onBlur={()=>setSuggestOpen(false)} onChange={e=>{const nextVal=e.target.value;Q(nextVal);setSuggestOpen(nextVal.trim()!==activeQuery.current);}} maxLength={250}/>
   {busy?<button type="button" className="icon-button" aria-label={t('common.cancel')} title={t('common.cancel')} onClick={stop}><Square size={15} aria-hidden="true"/></button>:<SearchSubmit disabled={(!query.trim()&&!hasAdvCriteria(draftFilter))||!activeSources.length} label={t('advSearch.applySearch')}/>}
   <button ref={filterTriggerRef} type="button" className="icon-button catalog-filter-trigger" aria-label={t('advSearch.openFilters')} title={t('advSearch.openFilters')} aria-expanded={filterOpen} data-active-filters={activeFilterCount} onClick={()=>setFilterOpen(v=>!v)}><SlidersHorizontal size={16} aria-hidden="true"/></button>
  </form><LiveSearchSuggestions open={p.visible&&suggestOpen&&!!query.trim()} query={query} api={api} sources={activeSources} localItems={p.localItems} onOpenManga={m=>p.onOpenDetail(m)} onOpenSource={s=>p.onOpenSource(s.name)} onOpenTag={p.onOpenTag} onPickQuery={q=>{Q(q);run(q);}} onSubmitGlobal={()=>run(query)} onClose={()=>setSuggestOpen(false)}/></div></header>

  {filterOpen&&<section ref={filterPanelRef} className="section-panel explore-filters global-advanced-filters" aria-label={t('advSearch.openFilters')}>
   <div className="global-adv-scope">
    <label className="filter-sort"><span>{t('sources.languageAll')}</span>
     <select aria-label={t('sources.languageAll')} value={lang} onChange={e=>{const v=e.target.value;L(v);}}>
      <option value="">{t('advSearch.allLanguages')} ({activeSources.length})</option>
      {locales.map(l=><option key={l.code} value={l.code}>{l.label} ({l.total})</option>)}
     </select>
    </label>
    <span className="muted global-adv-pool">{t('advSearch.activePool',{count:poolStats})}</span>
   </div>
   <div className="global-adv-toggles">
    <ToggleSwitch checked={!enabledOnly} label={t('advSearch.allWorkingSources')} onChange={v=>EO(!v)}/>
    <ToggleSwitch checked={hideErrors} label={t('advSearch.hideErrors')} onChange={v=>setHideErrors(v)}/>
    <ToggleSwitch checked={working} label={t('sources.statusOk')} onChange={v=>W(v)}/>
    <ToggleSwitch checked={adult} label={t('advSearch.includeAdult')} onChange={v=>AD(v)}/>
   </div>
   <label className="filter-sort">{t('advSearch.sort')}
    <select aria-label={t('advSearch.sort')} value={draftFilter.order??''} onChange={e=>setDraftFilter(old=>({...old,order:e.target.value||undefined}))}>
     <option value="">{t('common.all')}</option>
     {ADV_SORTS.map(s=><option key={s} value={s}>{filterLabel(s)}</option>)}
    </select>
   </label>
   <fieldset className="filter-group"><legend>{t('advSearch.genres')}</legend>
    <input type="search" aria-label={t('advSearch.searchGenres')} placeholder={t('advSearch.searchGenres')} value={genreSearch} onChange={e=>setGenreSearch(e.target.value)}/>
    <div className="filter-pills filter-tags">
     {ADV_GENRES.filter(g=>searchText(g).includes(searchText(genreSearch.trim()))).map(g=>{
      const inc=draftFilter.genres.includes(g),exc=draftFilter.genresExclude.includes(g);
      return <span className="filter-tag-pair" key={g}><button type="button" className="filter-pill" data-tag-state={inc?'include':exc?'exclude':'off'} aria-pressed={inc} onClick={()=>toggleGenre(g)}>{inc&&<Check size={14} aria-hidden="true"/>}{g}</button><button type="button" className="filter-exclude" aria-pressed={exc} aria-label={`- ${g}`} title={`- ${g}`} onClick={()=>toggleGenre(g,true)}><Minus size={14} aria-hidden="true"/></button></span>;
     })}
    </div>
   </fieldset>
   <fieldset className="filter-group"><legend>{t('advSearch.status')}</legend><div className="filter-pills">{ADV_STATES.map(v=>{const sel=draftFilter.states.includes(v);return <button key={v} type="button" className="filter-pill" aria-pressed={sel} onClick={()=>toggleListField('states',v)}>{sel&&<Check size={14} aria-hidden="true"/>}{filterLabel(v)}</button>;})}</div></fieldset>
   <fieldset className="filter-group"><legend>{t('advSearch.type')}</legend><div className="filter-pills">{ADV_TYPES.map(v=>{const sel=draftFilter.contentTypes.includes(v);return <button key={v} type="button" className="filter-pill" aria-pressed={sel} onClick={()=>toggleListField('contentTypes',v)}>{sel&&<Check size={14} aria-hidden="true"/>}{filterLabel(v)}</button>;})}</div></fieldset>
   <fieldset className="filter-group"><legend>{t('advSearch.rating')}</legend><div className="filter-pills">{ADV_RATINGS.map(v=>{const sel=draftFilter.contentRatings.includes(v);return <button key={v} type="button" className="filter-pill" aria-pressed={sel} onClick={()=>toggleListField('contentRatings',v)}>{sel&&<Check size={14} aria-hidden="true"/>}{filterLabel(v)}</button>;})}</div></fieldset>
   <fieldset className="filter-group"><legend>{t('advSearch.minChapters')}</legend>
    <div className="chapter-presets">{CHAPTER_PRESETS.filter(n=>n>0).map(n=>{const sel=draftFilter.minChapters===n;return <button key={n} type="button" className="filter-pill" aria-pressed={sel} onClick={()=>setDraftFilter(old=>({...old,minChapters:sel?undefined:n}))}>{sel&&<Check size={14} aria-hidden="true"/>}{n}+</button>;})}</div>
    <label className="filter-sort">{t('advSearch.minChapters')}<input type="number" min={0} max={100000} step={1} placeholder="0" value={draftFilter.minChapters??''} onChange={e=>{const n=parseMinChapters(e.target.value);setDraftFilter(old=>({...old,minChapters:n||undefined}));}}/></label>
   </fieldset>
   <label className="filter-sort">{t('advSearch.author')}<input maxLength={200} value={draftFilter.author??''} onChange={e=>setDraftFilter(old=>({...old,author:e.target.value||undefined}))}/></label>
   <div className="filter-year-range">
    <label>{t('advSearch.yearFrom')}<input type="number" min={1900} max={2100} step={1} value={draftFilter.yearFrom??''} onChange={e=>setDraftFilter(old=>({...old,yearFrom:e.target.value===''?undefined:Number(e.target.value)}))}/></label>
    <label>{t('advSearch.yearTo')}<input type="number" min={1900} max={2100} step={1} value={draftFilter.yearTo??''} onChange={e=>setDraftFilter(old=>({...old,yearTo:e.target.value===''?undefined:Number(e.target.value)}))}/></label>
   </div>
   <p className="muted">{t('advSearch.filterHint')}</p>
   <div className="toolbar filter-actions">
    <button type="button" className="primary" disabled={(!query.trim()&&!hasAdvCriteria(draftFilter))||!validGlobalYears(draftFilter)} onClick={()=>{setFilterOpen(false);run(query,{filter:draftFilter});}}>{t('advSearch.applySearch')}</button>
    <button type="button" onClick={()=>{setDraftFilter(EMPTY_GLOBAL_FILTER);setGenreSearch('');L('');setActiveFilter(EMPTY_GLOBAL_FILTER);}}>{t('advSearch.clearFilters')}</button>
   </div>
  </section>}

  {!!advChips.length&&<div className="toolbar active-filter-chips" aria-label={t('advSearch.openFilters')}>{advChips.map(c=><button key={c.key} type="button" className="active-chip" onClick={()=>{setDraftFilter(c.next);run(query,{filter:c.next});}}>{c.label}<X size={14} aria-hidden="true"/></button>)}</div>}
  {error&&<p role="alert" className="error">{error}</p>}
  {progress?<><div className="global-status-wrap"><div className="global-progress-track" hidden={!busy}><div className="global-progress-fill" style={{width:`${progress.total?Math.round(progress.done/progress.total*100):0}%`}}/></div><div className="global-status-row"><p className="global-summary" data-state={busy?'running':stopped?'stopped':error?'error':'done'} data-done={progress.done} data-total={progress.total} role="status">{busy?`${progress.done}/${progress.total} · ${progress.matched}`:`${progress.matched} / ${progress.total}${lang?` · ${langLabel(lang)}`:` · ${t('advSearch.allLanguages')}`}`}</p>{!busy&&!stopped&&remainingPool.length>0&&<button type="button" className="global-expand-btn" onClick={continueRemaining}>+ {t('advSearch.expandMore',{count:Math.min(GLOBAL_BATCH_SIZE,remainingPool.length)})} ({remainingPool.length})</button>}</div></div>
   {localMatches.length>0&&<section className="global-group global-local-group"><header className="global-group-head"><div className="global-group-copy"><h2>{t('tab.history')} &amp; {t('tab.favourites')}</h2><small>{localMatches.length}</small></div></header><div className="global-shelf"><MangaGrid density="compact" showChaptersBadge={p.settings.show_chapters_badge} showNsfwBadge={p.settings.show_nsfw_badge} cards={localMatches.map(item=>({key:`${item.source}:${item.id}`,manga:withChapterCount(item,p.chapterCounts),open:()=>p.onOpenDetail(item)}))}/></div></section>}
   {!progress.groups.length&&!localMatches.length&&!busy&&!error&&<p className="muted">{stopped?t('globalSearch.stoppedEmpty'):progress.total?t('globalSearch.noResults'):t('globalSearch.noPoolSources')}</p>}
   {progress.groups.map(group=><section className="global-group" data-source={group.source} key={group.source}><header className="global-group-head"><button type="button" className="global-group-title" onClick={()=>p.onOpenSource(group.source)}><SourceFavicon source={group.source} title={group.title} size="md"/><span className="global-group-copy"><h2>{group.title}</h2><small>{langLabel(sourceLanguage(group.locale))} · {group.items.length}</small></span></button><button type="button" className="global-open-source" onClick={()=>p.onOpenSource(group.source)}>{t('common.all')}</button></header>
    <div className="global-shelf"><MangaGrid density="compact" showChaptersBadge={p.settings.show_chapters_badge} showNsfwBadge={p.settings.show_nsfw_badge} cards={group.items.map(item=>({key:item.id,manga:withChapterCount(item,p.chapterCounts),open:()=>p.onOpenDetail(item)}))}/></div></section>)}
  </>:<p role="status" className="muted">{t('advSearch.noQueryOrFilter')}</p>}
 </>;
}
