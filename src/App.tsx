// src/App.tsx — React / WebView2 / Windows
import {memo,useCallback,useEffect,useLayoutEffect,useMemo,useReducer,useRef,useState} from 'react';
import {listen} from '@tauri-apps/api/event';
import {Library,History as HistoryIcon,Compass,Layers,Bookmark,ChartColumn,Settings,BookOpen,Menu,ArrowLeft} from 'lucide-react';
import {api,clearPrewarmedPageBinaries,isStaleBridgeHandleError,prewarmPageBinaries,type DismissedManga,type MangaOverride,type Source,type SourceDomainOverride} from './api';
import {GlobalSearchView,LibraryViews,type Local,type History,type Favourite,type Bookmarks,type SourceState,seed} from './components/LibraryViews';
import {clearFaviconFailures} from './components/SourceFavicon';
import {filterSourcesByLanguages,sanitizeSourceLanguages} from './sourceLanguages';
import {MangaDetailView} from './components/MangaDetailView';
import {ReaderView} from './components/ReaderView';
import {isVerificationError} from './components/VerifyHandoffButton';
import {initialNavigation,navigation} from './navigation';
import {tabs,type AppUpdateInfo,type NavTab,type ReaderSession,type ReaderSettings,type MangaDetail,type MangaSeed,type Resume} from './types';
import {countKey,loadCachedChapterCounts,saveCachedChapterCounts,type ChapterCounts} from './chapterFilter';
import {clearBlockedChapterSources,configureChapterCountQueue} from './chapterCountQueue';
import {installDragScroll} from './dragScroll';
import {installGlobalRightClickBack,useBackHandler} from './backNavigation';
import {recordRecentQuery} from './searchSuggestions';
import {loadReadChapters,saveReadChapters,markChapterRead,mangaReadKey} from './readChapters';
import {planMangaMigration} from './migrateManga';
import type {DetailSession,ExploreIntent,TagItem} from './types';
import {normalizeGridColumns} from './utils';
import './styles.css';
const icons={favourites:Library,history:HistoryIcon,explore:Compass,sources:Layers,bookmarks:Bookmark,statistics:ChartColumn,settings:Settings};
const visibleTabs:NavTab[]=['history','favourites','explore','sources','settings'];
import {defaultShortcuts,sanitizeShortcuts} from './shortcuts';
import {loadSourceHealth,saveSourceHealth,markSourceHealth,type SourceHealthMap,type SourceHealthUpdate} from './sourceHealth';
import {I18nProvider} from './i18n';
import {sanitizeAppLanguage,translate,type AppLanguage} from './i18nData';
import {OnboardingModal} from './components/OnboardingModal';
import {UpdateModal} from './components/UpdateModal';
const hasUnrepairedTags=(d?:MangaDetail)=>Boolean(d?.tags?.some(t=>!t.key));
const normalizeTagTitle=(v:string)=>v.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[\u0111\u0110]/g,'d').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const defaults:ReaderSettings={
 theme_mode:'dark',accent_preset:'sky',reader_mode:'WEBTOON',reader_fit:'contain',reader_zoom:100,reader_bg:'black',
 reader_max_width:0,reader_gaps:false,reader_gap_size:8,reader_scroll_step:520,reader_brightness:100,reader_contrast:100,
 reader_invert:false,reader_grayscale:false,reader_preload_pages:6,reader_concurrency:4,reader_tap_zones:true,
 chapters_reverse:false,reader_hud_pinned:false,reader_wipe_gesture:true,reader_infinite_scroll:true,
 grid_density:'medium',grid_columns:3,view_mode:'grid',show_progress_badge:true,show_chapters_badge:true,show_nsfw_badge:true,blur_nsfw_covers:false,remember_window_bounds:true,
 app_language:'vi',onboarding_completed:false,reader_guide_seen:false,
 source_languages:[],hide_unreachable_sources:false,hide_broken_sources:true,explore_global_default:false,track_history:true,
 lan_sync_enabled:true,
 auto_check_updates:true,skipped_update_version:'',
 reader_shortcuts:{...defaultShortcuts},
};
const choices={theme_mode:['dark','light'],accent_preset:['sky','coral','emerald','lavender','amber'],reader_mode:['WEBTOON','LTR','RTL','DOUBLE'],reader_fit:['width','contain','height','original'],reader_bg:['black','dark','gray','paper','white'],grid_density:['compact','medium','large'],view_mode:['grid','list']};
const bounds={reader_zoom:[100,400],reader_gap_size:[0,32],reader_scroll_step:[80,1600],reader_brightness:[50,160],reader_contrast:[50,160],reader_preload_pages:[0,10],reader_concurrency:[1,8],grid_columns:[2,8]} as const;
function normalizeSettings(raw:Record<string,unknown>):ReaderSettings {
 const next={...defaults,app_language:sanitizeAppLanguage(raw.app_language),source_languages:sanitizeSourceLanguages(raw.source_languages),reader_shortcuts:sanitizeShortcuts(raw.reader_shortcuts)};
 for(const key of Object.keys(choices) as (keyof typeof choices)[]){if(typeof raw[key]==='string'&&choices[key].includes(raw[key]))Object.assign(next,{[key]:raw[key]});}
 for(const key of Object.keys(defaults) as (keyof ReaderSettings)[]){if(typeof defaults[key]==='boolean'&&typeof raw[key]==='boolean')Object.assign(next,{[key]:raw[key]});}
 for(const key of Object.keys(bounds) as (keyof typeof bounds)[]){const n=raw[key],[min,max]=bounds[key];if(typeof n==='number'&&Number.isFinite(n))next[key]=Math.max(min,Math.min(max,Math.round(n)));}
 next.grid_columns=normalizeGridColumns(raw.grid_columns,defaults.grid_columns);
 const width=raw.reader_max_width;if(typeof width==='number'&&Number.isFinite(width))next.reader_max_width=width<=0?0:Math.max(600,Math.min(1400,Math.round(width)));
 if(typeof raw.skipped_update_version==='string')next.skipped_update_version=raw.skipped_update_version.trim();
 return next;
}
const empty:Local={history:[],favourites:[],bookmarks:[],categories:[],sources:[],hidden:[]};
const EMPTY_SOURCE_HEALTH:SourceHealthMap={};
const EMPTY_COUNTS:ChapterCounts={};
const EMPTY_STRINGS:string[]=[];
const EMPTY_READ_SET:ReadonlySet<string>=new Set();
const EMPTY_BOOKMARK_SET=new Set<string>();
type Notice={text:string;undo?:{label:string;run:()=>Promise<void>}};
type DetailPaneHostProps={
 view:DetailSession;
 hidden:boolean;
 active:boolean;
 previousTitle?:string;
 chapterCounts:ChapterCounts;
 sourceMeta?:Source;
 sourceTitleMap:ReadonlyMap<string,string>;
 readIds?:string[];
 dismissedKeys:ReadonlySet<string>;
 override?:MangaOverride;
 sources:string[];
 categories:Local['categories'];
 favouriteCategoryIds:string[];
 historyRow?:History;
 liveResume?:Resume;
 bookmarkGroup?:Bookmarks;
 bookmarkUsed:boolean;
 chaptersReverse:boolean;
 showNsfwBadge:boolean;
 showChaptersBadge:boolean;
 onSaveOverride:(source:string,id:string,title:string|null,coverUrl:string|null,contentRating:string|null)=>Promise<void>;
 onReplaceSource:(view:DetailSession,candidate:MangaSeed)=>Promise<void>;
 onNotInterested:(view:DetailSession)=>Promise<void>;
 onOpenSource:(source:string)=>void;
 onOpenTag:(source:string,tag:TagItem)=>void;
 onOpenAuthor:(source:string,author:string)=>void;
 onOpenCandidate:(seed:MangaSeed)=>void;
 onFindSimilar:(title:string,isAdultSeed:boolean)=>void;
 onToggleReverse:()=>void;
 onBack:()=>void;
 onRetry:()=>void;
 onRefresh:()=>void;
 onSetCategories:(view:DetailSession,ids:string[])=>Promise<void>;
 onCreateCategory:(title:string)=>Promise<void>;
 onRemoveHistory:(id:string)=>Promise<void>;
 onOpenReader:(view:DetailSession,manga:MangaDetail,chapterIndex:number,initialPage:number,initialScroll:number,bookmarkStart:boolean,incognito?:boolean)=>void;
};
const DetailPaneHost=memo(function DetailPaneHost(p:DetailPaneHostProps){
 const {view,sourceMeta,override,historyRow,liveResume,bookmarkGroup,readIds,onSaveOverride,onReplaceSource,onNotInterested,onFindSimilar,onSetCategories,onRemoveHistory,onOpenReader}=p;
 const readChapterIds=useMemo(()=>readIds?.length?new Set(readIds):EMPTY_READ_SET,[readIds]);
 const bookmarkedChapters=useMemo(()=>bookmarkGroup?.bookmarks.length?new Set(bookmarkGroup.bookmarks.map(b=>b.chapter_id)):EMPTY_BOOKMARK_SET,[bookmarkGroup]);
 const historyResume=useMemo(()=>liveResume??(historyRow?{chapterId:historyRow.chapter_id,page:historyRow.page,scroll:historyRow.scroll}:undefined),[liveResume,historyRow?.chapter_id,historyRow?.page,historyRow?.scroll]);
 const isAdultSeed=Boolean(sourceMeta?.contentType&&['HENTAI','DOUJINSHI','ARTIST_CG','GAME_CG'].includes(sourceMeta.contentType))||(override?.contentRating||view.detail?.contentRating||view.seed.contentRating)==='ADULT';
 const handleSaveOverride=useCallback((title:string|null,coverUrl:string|null,contentRating:string|null)=>onSaveOverride(view.seed.source,view.seed.id,title,coverUrl,contentRating),[onSaveOverride,view.seed.source,view.seed.id]);
 const handleReplaceSource=useCallback((candidate:MangaSeed)=>onReplaceSource(view,candidate),[onReplaceSource,view]);
 const handleNotInterested=useCallback(()=>onNotInterested(view),[onNotInterested,view]);
 const handleFindSimilar=useCallback((title:string)=>onFindSimilar(title,isAdultSeed),[onFindSimilar,isAdultSeed]);
 const handleSetCategories=useCallback((ids:string[])=>onSetCategories(view,ids),[onSetCategories,view]);
 const handleRemoveHistory=useMemo(()=>historyRow?()=>onRemoveHistory(view.seed.id):undefined,[historyRow,onRemoveHistory,view.seed.id]);
 const handleOpenReader=useCallback((manga:MangaDetail,chapterIndex:number,initialPage:number,initialScroll:number,bookmarkStart:boolean,incognito?:boolean)=>onOpenReader(view,manga,chapterIndex,initialPage,initialScroll,bookmarkStart,incognito),[onOpenReader,view]);
 return <div className="pane detail-pane" hidden={p.hidden}><MangaDetailView
  active={p.active}
  chapterCounts={p.chapterCounts}
  session={view}
  sourceTitle={sourceMeta?.title}
  sourceTitles={p.sourceTitleMap}
  readChapterIds={readChapterIds}
  dismissedKeys={p.dismissedKeys}
  override={override}
  onSaveOverride={handleSaveOverride}
  onReplaceSource={handleReplaceSource}
  onNotInterested={handleNotInterested}
  onOpenSource={p.onOpenSource}
  onOpenTag={p.onOpenTag}
  onOpenAuthor={p.onOpenAuthor}
  showNsfwBadge={p.showNsfwBadge}
  showChaptersBadge={p.showChaptersBadge}
  previousTitle={p.previousTitle}
  sources={p.sources}
  locale={sourceMeta?.locale}
  onOpenCandidate={p.onOpenCandidate}
  onFindSimilar={handleFindSimilar}
  categories={p.categories}
  favouriteCategoryIds={p.favouriteCategoryIds}
  historyResume={historyResume}
  historyPercent={historyRow?.percent}
  bookmarkUsed={p.bookmarkUsed}
  bookmarkedChapters={bookmarkedChapters}
  chaptersReverse={p.chaptersReverse}
  onToggleReverse={p.onToggleReverse}
  onBack={p.onBack}
  onRetry={p.onRetry}
  onRefresh={p.onRefresh}
  onSetCategories={handleSetCategories}
  onCreateCategory={p.onCreateCategory}
  onRemoveHistory={handleRemoveHistory}
  onOpenReader={handleOpenReader}/></div>;
});
export function App(){
 const [nav,D]=useReducer(navigation,initialNavigation),[local,L]=useState(empty),[settings,T]=useState(defaults),[sources,S]=useState<Source[]>([]),[reader,R]=useState<ReaderSession>(),[notice,N]=useState<Notice>(),[undoBusy,U]=useState(false);
 const [settingsLoaded,setSettingsLoaded]=useState(false),[onboardingManualOpen,setOnboardingManualOpen]=useState(false);
 const [updateInfo,setUpdateInfo]=useState<AppUpdateInfo|null>(null),[updateModalOpen,setUpdateModalOpen]=useState(false),[updateChecking,setUpdateChecking]=useState(false),[updateError,setUpdateError]=useState(''),[updateCheckedAt,setUpdateCheckedAt]=useState<number|null>(null);
 const updateInfoRef=useRef(updateInfo);updateInfoRef.current=updateInfo;
 const updateCheckingRef=useRef(updateChecking);updateCheckingRef.current=updateChecking;
 const readerRef=useRef(reader);readerRef.current=reader;
 const autoUpdateCheckedRef=useRef(false);
 const [sourceHealth,setSourceHealth]=useState(loadSourceHealth),[exploreIntent,setExploreIntent]=useState<ExploreIntent>();
 const [sourceDomains,setSourceDomains]=useState<Record<string,SourceDomainOverride>>({});
 const [mangaOverrides,setMangaOverrides]=useState<Record<string,MangaOverride>>({});
 const [dismissed,setDismissed]=useState<DismissedManga[]>([]);
 const dismissedKeys=useMemo(()=>new Set(dismissed.map(d=>d.key)),[dismissed]);
 const [globalSearch,setGlobalSearch]=useState<{id:number;query:string;parentDetailDepth:number;includeAdult:boolean;openFilters?:boolean}>();
 const searchPane=useRef<HTMLDivElement>(null),searchReturn=useRef<HTMLElement|null>(null),sourceReturn=useRef<HTMLElement|null>(null);
 const nextSearch=useRef(0),sourceScroll=useRef(0),searchScroll=useRef(0),searchOriginScroll=useRef(0),openedSource=useRef<number|undefined>(undefined);
 const [railOpen,setRailOpen]=useState(false),[railAnimating,setRailAnimating]=useState(false);
 const [discoveredCounts,setDiscoveredCounts]=useState<ChapterCounts>(()=>loadCachedChapterCounts());
 const shellRef=useRef<HTMLDivElement>(null),mainRef=useRef<HTMLElement>(null),railAnimTimer=useRef<number|undefined>(undefined);
 const [visitedTabs,setVisitedTabs]=useState<ReadonlySet<NavTab>>(()=>new Set([initialNavigation.activeTab]));
 const markTabVisited=useCallback((tab:NavTab)=>{
  setVisitedTabs(prev=>prev.has(tab)?prev:new Set([...prev,tab]));
 },[]);
 useEffect(()=>{markTabVisited(nav.activeTab);},[nav.activeTab,markTabVisited]);
 const rememberCounts=useCallback((patch:ChapterCounts)=>setDiscoveredCounts(previous=>{
  for(const k of Object.keys(patch)){if(previous[k]!==patch[k])return {...previous,...patch};}
  return previous;
 }),[]);
 useEffect(()=>saveCachedChapterCounts(discoveredCounts),[discoveredCounts]);
 useEffect(()=>configureChapterCountQueue({resolve:m=>api.resolve(m),chapterCounts:handles=>api.chapterCounts(handles),onCounts:rememberCounts}),[rememberCounts]);
 useEffect(()=>shellRef.current?installDragScroll(shellRef.current):undefined,[]);
 useEffect(()=>installGlobalRightClickBack(window),[]);
 useEffect(()=>{
  let prevW=window.innerWidth,prevH=window.innerHeight,prevPortrait=prevW<prevH;
  let settleTimer:number|undefined,rafId=0,curScale=1,curOpacity=1,lastTime=0;
  const reducedMotion=()=>typeof window.matchMedia==='function'&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clearMain=()=>{
   if(rafId){cancelAnimationFrame(rafId);rafId=0;}
   const m=mainRef.current;
   if(m){m.style.transform='';m.style.opacity='';m.style.willChange='';}
  };
  const stepGlide=(now:number)=>{
   const m=mainRef.current;
   if(!m){rafId=0;return;}
   const dt=Math.min(0.05,Math.max(0.001,(now-lastTime)/1000));
   lastTime=now;
   const alpha=1-Math.exp(-16*dt);
   curScale+=(1-curScale)*alpha;
   curOpacity+=(1-curOpacity)*alpha;
   if(Math.abs(1-curScale)<0.001&&Math.abs(1-curOpacity)<0.005){clearMain();return;}
   m.style.transform=`translate3d(0,0,0) scale(${curScale.toFixed(4)})`;
   m.style.opacity=curOpacity.toFixed(3);
   rafId=requestAnimationFrame(stepGlide);
  };
  const onResize=()=>{
   const nw=window.innerWidth,nh=window.innerHeight;
   if(!nw||!nh||(nw===prevW&&nh===prevH))return;
   const shell=shellRef.current;
   if(shell)shell.dataset.resizing='true';
   window.clearTimeout(settleTimer);
   settleTimer=window.setTimeout(()=>{if(shellRef.current)delete shellRef.current.dataset.resizing;},150);
   const isPortrait=nw<nh;
   const majorJump=isPortrait!==prevPortrait||Math.abs(nw-prevW)>=160||Math.abs(nh-prevH)>=160;
   const expanding=nw>prevW;
   prevW=nw;prevH=nh;prevPortrait=isPortrait;
   const m=mainRef.current;
   if(!majorJump||!m||m.closest('[hidden]')||reducedMotion())return;
   if(rafId)cancelAnimationFrame(rafId);
   curScale=expanding?0.96:1.04;
   curOpacity=0.88;
   lastTime=performance.now();
   m.style.willChange='transform, opacity';
   m.style.transform=`translate3d(0,0,0) scale(${curScale.toFixed(4)})`;
   m.style.opacity=curOpacity.toFixed(3);
   rafId=requestAnimationFrame(stepGlide);
  };
  window.addEventListener('resize',onResize);
  return()=>{
   window.removeEventListener('resize',onResize);
   window.clearTimeout(settleTimer);
   clearTimeout(railAnimTimer.current);
   clearMain();
   if(shellRef.current)delete shellRef.current.dataset.resizing;
  };
 },[]);
 const chapterCounts:ChapterCounts=useMemo(()=>({...Object.fromEntries(local.history.flatMap(r=>r.manga&&r.chapters&&r.chapters>0?[[countKey(r.manga),r.chapters]]:[])),...discoveredCounts}),[local.history,discoveredCounts]);
 const nextExplore=useRef(0),[readChapters,setReadChapters]=useState(loadReadChapters);
 const [resuming,setResuming]=useState(false),resumingRef=useRef(false);
 const [resumingTarget,setResumingTarget]=useState<{title:string;source:string}>();
 const DETAIL_CACHE_TTL_MS=5*60*1000;
 const detailCacheRef=useRef(new Map<string,{detail:MangaDetail;savedAt:number}>());
 const detailInFlightRef=useRef(new Map<string,Promise<MangaDetail>>());
 const prewarmedChapterRef=useRef(new Set<string>());
 const detailForceRef=useRef(false);
 const resumeTokenRef=useRef(0);
 useEffect(()=>saveReadChapters(readChapters),[readChapters]);
 const markCompleted=useCallback((m:MangaSeed,id:string)=>{if(settings.track_history)setReadChapters(prev=>markChapterRead(prev,m.source,m.id,id));},[settings.track_history]);
 useEffect(()=>saveSourceHealth(sourceHealth),[sourceHealth]);
 const recordHealth=useCallback((updates:ReadonlyArray<SourceHealthUpdate>,checkedAt?:number)=>setSourceHealth(map=>markSourceHealth(map,updates,checkedAt)),[]);
 const clearSourceHealth=useCallback(()=>setSourceHealth({}),[]);
 const panes=useRef<Partial<Record<NavTab,HTMLDivElement|null>>>({}),nextReader=useRef(0),writes=useRef<Promise<void>>(Promise.resolve()),localRequest=useRef(0),focus=useRef<HTMLElement|null>(null);
 const liveProgress=useRef(new Map<string,Resume>()),usedBookmarks=useRef(new Set<number>());
 const detail=nav.detail,detailDepth=(detail?1:0)+nav.parents.length;
 const globalSearchOnTop=!!globalSearch&&detailDepth===globalSearch.parentDetailDepth;
 const activeTabRef=useRef(nav.activeTab);activeTabRef.current=nav.activeTab;
 const scrollByTabRef=useRef(nav.scrollByTab);scrollByTabRef.current=nav.scrollByTab;
 const detailRef=useRef(detail);detailRef.current=detail;
 const globalSearchRef=useRef(globalSearch);globalSearchRef.current=globalSearch;
 const exploreIntentRef=useRef(exploreIntent);exploreIntentRef.current=exploreIntent;
 const nextRequestIdRef=useRef(nav.nextRequestId);nextRequestIdRef.current=nav.nextRequestId;
 const settingsRef=useRef(settings);settingsRef.current=settings;
 const localRef=useRef(local);localRef.current=local;
 const mangaOverridesRef=useRef(mangaOverrides);mangaOverridesRef.current=mangaOverrides;
 const readChaptersRef=useRef(readChapters);readChaptersRef.current=readChapters;
 const sourcePriority=useMemo(()=>{
  const languageSourceNames=new Set(filterSourcesByLanguages(sources,settings.source_languages).map(s=>s.name));
  return local.sources.filter(s=>(s.enabled||s.pinned)&&languageSourceNames.has(s.source)).sort((a,b)=>Number(b.pinned)-Number(a.pinned)).map(s=>s.source);
 },[sources,settings.source_languages,local.sources]);
 useEffect(()=>{document.documentElement.lang=settings.app_language;},[settings.app_language]);
 const ui=(k:Parameters<typeof translate>[1],vars?:Record<string,string|number>)=>translate(settings.app_language,k,vars);
 const sourceTitleMap=useMemo(()=>new Map(sources.map(s=>[s.name,s.title])),[sources]);
 const sourceTitleMapRef=useRef(sourceTitleMap);sourceTitleMapRef.current=sourceTitleMap;
 const sourceByName=useMemo(()=>new Map(sources.map(s=>[s.name,s])),[sources]);
 const showOnboarding=(onboardingManualOpen||(settingsLoaded&&sources.length>0&&!settings.onboarding_completed))&&!reader;
 const initialEnabledList=useMemo(()=>local.sources.filter(s=>s.enabled).map(s=>s.source),[local.sources]);
 const previewLanguage=(lang:AppLanguage)=>T(s=>({...s,app_language:lang}));
 const completeOnboarding=async(choice:{appLanguage:AppLanguage;sourceLanguages:string[];enabledSources:string[]})=>{
  update({app_language:choice.appLanguage,source_languages:choice.sourceLanguages,onboarding_completed:true});
  await api.setSourcesEnabled(choice.enabledSources);
  try{localStorage.removeItem('kotatsu.discoverCache.v1');}catch{}
  await reload();
  setOnboardingManualOpen(false);
 };
 const skipOnboarding=(lang:AppLanguage)=>{
  update({app_language:lang,onboarding_completed:true});
  setOnboardingManualOpen(false);
 };
 const report=useCallback((e:unknown)=>N({text:String(e)}),[]);
 const applyRawSettings=useCallback(async(raw:Record<string,unknown>)=>{
  const needFit=raw.reader_fit_v9_migrated!==true;
  const needPerf=raw.reader_perf_v10!==true;
  if(!needFit&&!needPerf){T(normalizeSettings(raw));return;}
  const patch:Record<string,unknown>={};
  if(needFit){
   patch.reader_fit_v9_migrated=true;
   if(raw.reader_fit==='original'||(typeof raw.reader_zoom==='number'&&Number.isFinite(raw.reader_zoom)&&raw.reader_zoom!==100)||(typeof raw.reader_max_width==='number'&&raw.reader_max_width>0)){
    patch.reader_fit='contain';patch.reader_zoom=100;patch.reader_max_width=0;
   }
  }
  if(needPerf){
   patch.reader_perf_v10=true;
   const oldConc=typeof raw.reader_concurrency==='number'&&Number.isFinite(raw.reader_concurrency)?raw.reader_concurrency:1;
   const oldPreload=typeof raw.reader_preload_pages==='number'&&Number.isFinite(raw.reader_preload_pages)?raw.reader_preload_pages:2;
   if(oldConc<=1)patch.reader_concurrency=4;
   if(oldPreload<=2)patch.reader_preload_pages=6;
  }
  T(normalizeSettings({...raw,...patch}));
  await api.updateSettings(patch as Partial<ReaderSettings>);
 },[]);
 const reload=useCallback(async(includeSettings=false)=>{
  const id=++localRequest.current;
  const snap=await api.librarySnapshot();
  if(id!==localRequest.current)return;
  L({
   history:snap.history as History[],
   favourites:snap.favourites as Favourite[],
   bookmarks:snap.bookmarks as Bookmarks[],
   categories:snap.categories,
   sources:snap.sources as SourceState[],
   hidden:snap.hidden,
  });
  setSourceDomains(snap.sourceDomains);
  setMangaOverrides(snap.overrides);
  setDismissed(snap.dismissed);
  if(includeSettings){
   const load=writes.current.then(()=>applyRawSettings(snap.settings));
   writes.current=load.catch(()=>{});
   await load;
   setSettingsLoaded(true);
  }
 },[applyRawSettings]);
 const reloadSettings=useCallback(async()=>{
  const load=writes.current.then(async()=>applyRawSettings(await api.getSettings()));
  writes.current=load.catch(()=>{});
  await load;
 },[applyRawSettings]);
 useEffect(()=>{
  void reload(true).catch(report);
  void api.sources().then(S).catch(report);
  void api.verifiedSources().then(list=>{
   if(list.length){
    const cleared=new Set(list);
    setSourceHealth(prev=>Object.fromEntries(Object.entries(prev).filter(([k,v])=>v.status!=='protected'||!cleared.has(k))));
    clearBlockedChapterSources();
    clearFaviconFailures();
   }
  }).catch(()=>{});
 },[reload,report]);
 const launchHandled=useRef(false);
 useEffect(()=>{
  if(launchHandled.current||!local.history.length&&!local.favourites.length&&!sources.length)return;
  launchHandled.current=true;
  void api.takeLaunchTarget().then(target=>{
   if(!target)return;
   const [src,id]=target;
   const fromHist=local.history.find(h=>h.manga?.source===src&&h.manga_id===id);
   if(fromHist){openDetail(seed(fromHist.manga),{chapterId:fromHist.chapter_id,page:fromHist.page,scroll:fromHist.scroll});return;}
   const fromFav=local.favourites.find(f=>f.manga?.source===src&&f.manga_id===id);
   if(fromFav){openDetail(seed(fromFav.manga));return;}
   const fromMark=local.bookmarks.find(b=>b.manga?.source===src&&b.manga?.id===id);
   if(fromMark)openDetail(seed(fromMark.manga));
  }).catch(()=>{});
 },[local.history,local.favourites,local.bookmarks,sources.length]);
 const update=useCallback((patch:Partial<ReaderSettings>)=>{T(s=>({...s,...patch}));writes.current=writes.current.then(()=>api.updateSettings(patch)).catch(report);if(patch.lan_sync_enabled!==undefined)void api.lanSyncSetEnabled(patch.lan_sync_enabled).catch(()=>{});},[report]);
 const checkForUpdates=useCallback(async()=>{
  if(updateCheckingRef.current)return;
  updateCheckingRef.current=true;
  setUpdateChecking(true);
  setUpdateError('');
  try{
   const res=await api.checkAppUpdate();
   setUpdateInfo(res);
   setUpdateCheckedAt(Date.now());
   if(res.hasUpdate){
    setUpdateModalOpen(true);
   }else{
    N({text:translate(settingsRef.current.app_language,'update.upToDateToast',{version:res.currentVersion})});
   }
  }catch(e){
   setUpdateError(String(e));
  }finally{
   updateCheckingRef.current=false;
   setUpdateChecking(false);
  }
 },[]);
 const openUpdateModal=useCallback(()=>{if(updateInfoRef.current)setUpdateModalOpen(true);},[]);
 const closeUpdateModal=useCallback(()=>setUpdateModalOpen(false),[]);
 const skipUpdateVersion=useCallback((version:string)=>{update({skipped_update_version:version});setUpdateModalOpen(false);},[update]);
 const clearSkippedUpdate=useCallback(()=>{update({skipped_update_version:''});if(updateInfoRef.current?.hasUpdate)setUpdateModalOpen(true);},[update]);
 const handlePortableSaved=useCallback((path:string)=>{N({text:translate(settingsRef.current.app_language,'update.portableDone',{path})});},[]);
 useEffect(()=>{
  if(!settingsLoaded||!settings.auto_check_updates||showOnboarding||autoUpdateCheckedRef.current)return;
  let live=true,idleId:number|undefined;
  const runAutoCheck=()=>{
   if(!live||autoUpdateCheckedRef.current)return;
   autoUpdateCheckedRef.current=true;
   void api.checkAppUpdate().then(res=>{
    if(!live)return;
    setUpdateInfo(res);
    setUpdateCheckedAt(Date.now());
    setUpdateError('');
    if(res.hasUpdate&&res.latestVersion!==settingsRef.current.skipped_update_version&&!readerRef.current){
     setUpdateModalOpen(true);
    }
   }).catch(()=>{});
  };
  const timer=window.setTimeout(()=>{
   if(!live)return;
   if(typeof window.requestIdleCallback==='function'){
    idleId=window.requestIdleCallback(runAutoCheck,{timeout:1500});
   }else{
    runAutoCheck();
   }
  },3500);
  return()=>{
   live=false;
   window.clearTimeout(timer);
   if(idleId!==undefined&&typeof window.cancelIdleCallback==='function')window.cancelIdleCallback(idleId);
  };
 },[settingsLoaded,settings.auto_check_updates,showOnboarding]);
 const select=useCallback((tab:NavTab)=>{markTabVisited(tab);focus.current=null;usedBookmarks.current.clear();setGlobalSearch(undefined);if(tab==='sources'&&activeTabRef.current==='sources')setExploreIntent(undefined);D({type:'SELECT_TAB',tab,scrollTop:panes.current[activeTabRef.current]?.scrollTop});},[markTabVisited]);
 const openExplore=useCallback((intent:Omit<ExploreIntent,'id'>)=>{
  markTabVisited('sources');
  const curTab=activeTabRef.current;
  if(curTab==='sources'&&!exploreIntentRef.current){sourceScroll.current=detailRef.current?scrollByTabRef.current.sources:panes.current.sources?.scrollTop??0;sourceReturn.current=globalSearchRef.current?searchReturn.current:document.activeElement as HTMLElement|null;}
  else if(curTab!=='sources'&&!exploreIntentRef.current){sourceScroll.current=scrollByTabRef.current.sources;sourceReturn.current=null;}
  focus.current=null;usedBookmarks.current.clear();setGlobalSearch(undefined);setExploreIntent({...intent,id:++nextExplore.current});
  D({type:'SELECT_TAB',tab:'sources',scrollTop:panes.current[curTab]?.scrollTop});
 },[markTabVisited]);
 const startGlobal=useCallback((query:string,parentDetailDepth=0,includeAdult=false,openFilters=false)=>{const clean=query.trim();if(!clean&&!openFilters)return;if(clean)recordRecentQuery(clean);searchReturn.current=document.activeElement as HTMLElement|null;searchOriginScroll.current=panes.current[activeTabRef.current]?.scrollTop??0;searchScroll.current=0;setGlobalSearch({id:++nextSearch.current,query:clean,parentDetailDepth,includeAdult,openFilters});},[]);
 const closeGlobal=useCallback(()=>setGlobalSearch(undefined),[]);
 const openDetail=useCallback((seed:MangaSeed,resume?:Resume)=>{
  usedBookmarks.current.clear();
  focus.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
  if(globalSearchRef.current)searchScroll.current=searchPane.current?.scrollTop??0;
  const key=`${seed.source}:${seed.id}`;
  const hit=!detailForceRef.current?detailCacheRef.current.get(key):undefined;
  const freshHit=hit&&Date.now()-hit.savedAt<DETAIL_CACHE_TTL_MS&&hit.detail.chapters.length>0?hit.detail:undefined;
  const reqId=nextRequestIdRef.current;
  nextRequestIdRef.current+=1;
  if(globalSearchRef.current&&detailRef.current){D({type:'PUSH_DETAIL',seed});}
  else{D({type:'OPEN_DETAIL',originTab:activeTabRef.current,seed,resume,originScrollTop:panes.current[activeTabRef.current]?.scrollTop??0});}
  if(freshHit){
   D({type:'DETAIL_RESOLVED',requestId:reqId,detail:freshHit});
   if(hasUnrepairedTags(freshHit)){
    void resolveDetailCached(seed,{fast:false}).then(repaired=>{
     if((repaired.tags??[]).some((t,i)=>t.key!==freshHit.tags?.[i]?.key))D({type:'DETAIL_RESOLVED',requestId:reqId,detail:repaired});
    }).catch(()=>{});
   }
  }
 },[DETAIL_CACHE_TTL_MS]);
 const openCandidate=useCallback((seed:MangaSeed)=>{
  const key=`${seed.source}:${seed.id}`;
  const hit=!detailForceRef.current?detailCacheRef.current.get(key):undefined;
  const freshHit=hit&&Date.now()-hit.savedAt<DETAIL_CACHE_TTL_MS&&hit.detail.chapters.length>0?hit.detail:undefined;
  const reqId=nextRequestIdRef.current;
  nextRequestIdRef.current+=1;
  D({type:'PUSH_DETAIL',seed});
  if(freshHit){
   D({type:'DETAIL_RESOLVED',requestId:reqId,detail:freshHit});
   if(hasUnrepairedTags(freshHit)){
    void resolveDetailCached(seed,{fast:false}).then(repaired=>{
     if((repaired.tags??[]).some((t,i)=>t.key!==freshHit.tags?.[i]?.key))D({type:'DETAIL_RESOLVED',requestId:reqId,detail:repaired});
    }).catch(()=>{});
   }
  }
 },[DETAIL_CACHE_TTL_MS]);
 const resolveDetailCached=useCallback(async(seedItem:MangaSeed,opts?:{fast?:boolean;force?:boolean}):Promise<MangaDetail>=>{
  const key=`${seedItem.source}:${seedItem.id}`;
  const inFlightKey=`${key}:${opts?.fast?1:0}`;
  if(!opts?.force){
   const hit=detailCacheRef.current.get(key);
   if(hit&&Date.now()-hit.savedAt<DETAIL_CACHE_TTL_MS&&hit.detail.chapters.length>0&&(opts?.fast||!hasUnrepairedTags(hit.detail)))return hit.detail;
   const existing=detailInFlightRef.current.get(inFlightKey);
   if(existing)return existing;
  }
  const task=(async()=>{
   let handle=seedItem.mangaHandle?{mangaHandle:seedItem.mangaHandle,coverHandle:seedItem.coverHandle}:await api.resolve(seedItem);
   let data:MangaDetail;
   try{
    data=await api.details(handle.mangaHandle,{fast:opts?.fast,force:opts?.force});
   }catch(err){
    if(!isStaleBridgeHandleError(err))throw err;
    handle=await api.resolve(seedItem);
    data=await api.details(handle.mangaHandle,{fast:opts?.fast,force:opts?.force});
   }
   const merged:MangaDetail={...data,mangaHandle:data.mangaHandle??handle.mangaHandle,coverHandle:data.coverHandle??handle.coverHandle};
   const prev=detailCacheRef.current.get(key);
   if(!prev||opts?.force||!hasUnrepairedTags(merged)||hasUnrepairedTags(prev.detail)){
    detailCacheRef.current.set(key,{detail:merged,savedAt:Date.now()});
   }
   if(merged.chaptersCount!==undefined)rememberCounts({[countKey(seedItem)]:merged.chaptersCount,[countKey(merged)]:merged.chaptersCount});
   return merged;
  })();
  detailInFlightRef.current.set(inFlightKey,task);
  try{return await task;}finally{if(detailInFlightRef.current.get(inFlightKey)===task)detailInFlightRef.current.delete(inFlightKey);}
 },[DETAIL_CACHE_TTL_MS,rememberCounts]);
 const prewarmResumeChapter=useCallback((data:MangaDetail,resumeChapterId?:string,resumePage?:number)=>{
  const all=(data.chapters??[]).map((c,i)=>({c,i}));
  const sorted=[...all].sort((a,b)=>(a.c.number??Infinity)-(b.c.number??Infinity)||a.i-b.i);
  const match=sorted.find(row=>row.c.id===resumeChapterId)??sorted[0];
  const ch=match?.c;
  if(!ch?.chapterHandle||prewarmedChapterRef.current.has(ch.chapterHandle))return;
  const handle=ch.chapterHandle;
  prewarmedChapterRef.current.add(handle);
  const startPage=ch.id===resumeChapterId?Math.max(0,Math.trunc(resumePage??0)):0;
  void api.pages(handle).then(list=>{
   if(!list.length)return;
   const from=Math.min(startPage,list.length-1);
   const slice=list.slice(from,from+4).map(item=>item.pageHandle);
   if(slice.length){
    void api.prefetch(slice,true).catch(()=>{});
    void prewarmPageBinaries(slice.slice(0,3),true).catch(()=>{});
   }
  }).catch(()=>{prewarmedChapterRef.current.delete(handle);});
 },[]);
 const close=useCallback(()=>D({type:'CLOSE_DETAIL'}),[]);
 const retry=useCallback(()=>{detailForceRef.current=true;const cur=detailRef.current;if(cur?.seed)detailCacheRef.current.delete(`${cur.seed.source}:${cur.seed.id}`);D({type:'DETAIL_RETRY'});},[]);
 const request=detail?.requestId;
 useEffect(()=>{if(!detail?.loading||request===undefined)return;let live=true;const {seed}=detail;const force=detailForceRef.current;detailForceRef.current=false;
  void(async()=>{try{const data=await resolveDetailCached(seed,{force});if(live){D({type:'DETAIL_RESOLVED',requestId:request,detail:data});if((data.coverUrl||data.largeCoverUrl)&&!seed.coverUrl){void api.updateSavedMangaCover(seed.source,seed.id,data.coverUrl,data.largeCoverUrl).then(changed=>{if(changed)void reload().catch(report);}).catch(()=>{});}}}catch(e){if(live)D({type:'DETAIL_FAILED',requestId:request,error:String(e)});}})();return()=>{live=false;};},[request,resolveDetailCached]);
 useLayoutEffect(()=>{if(detail&&!globalSearchOnTop)return;const el=globalSearchOnTop?searchPane.current:panes.current[nav.activeTab];if(el){el.scrollTop=globalSearchOnTop?searchScroll.current:nav.scrollByTab[nav.activeTab];if(focus.current&&el.contains(focus.current))focus.current.focus({preventScroll:true});focus.current=null;}},[detail,globalSearchOnTop,nav.activeTab,nav.scrollByTab,globalSearch]);
 useLayoutEffect(()=>{
  if(nav.activeTab!=='sources'||detail||globalSearch)return;
  const pane=panes.current.sources;if(!pane)return;
  if(exploreIntent&&openedSource.current!==exploreIntent.id){openedSource.current=exploreIntent.id;pane.scrollTop=0;pane.querySelector<HTMLElement>('.catalog-back')?.focus({preventScroll:true});}
  else if(!exploreIntent&&openedSource.current!==undefined){openedSource.current=undefined;pane.scrollTop=sourceScroll.current;sourceReturn.current?.focus({preventScroll:true});sourceReturn.current=null;}
 },[exploreIntent,nav.activeTab,detail,globalSearch]);
 const hadGlobal=useRef(false);
 useLayoutEffect(()=>{if(!globalSearch&&hadGlobal.current&&!detail){const pane=panes.current[nav.activeTab];if(pane?.contains(searchReturn.current)&&(nav.activeTab!=='sources'||!exploreIntent)){pane.scrollTop=searchOriginScroll.current;searchReturn.current?.focus({preventScroll:true});}searchReturn.current=null;}hadGlobal.current=!!globalSearch;},[globalSearch,detail,nav.activeTab,exploreIntent]);
 useEffect(()=>{if((!detail&&!globalSearchOnTop)||reader||resumingTarget)return;const key=(e:KeyboardEvent)=>{if(e.defaultPrevented)return;if(e.key==='Escape'){if(globalSearchOnTop)closeGlobal();else close();}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[detail,globalSearchOnTop,reader,resumingTarget]);
 useBackHandler(!reader&&!resumingTarget&&(globalSearchOnTop||!!detail),60,()=>{if(globalSearchOnTop)closeGlobal();else close();});
 useBackHandler(!reader&&!resumingTarget&&!detail&&!globalSearch&&nav.activeTab!=='history',10,()=>{select('history');});
 useEffect(()=>{
  const onF11=(e:KeyboardEvent)=>{
   if(e.key==='F11'||e.code==='F11'){
    e.preventDefault();
    e.stopImmediatePropagation();
    if(!e.repeat)void api.toggleWindowFullscreen().catch(()=>{});
   }
  };
  const onCtrlWheel=(e:WheelEvent)=>{if(e.ctrlKey||e.metaKey)e.preventDefault();};
  window.addEventListener('keydown',onF11,true);
  window.addEventListener('wheel',onCtrlWheel,{passive:false,capture:true});
  return()=>{window.removeEventListener('keydown',onF11,true);window.removeEventListener('wheel',onCtrlWheel,true);};
 },[]);
 const detailErrorRef=useRef(detail?.error);detailErrorRef.current=detail?.error;
 useEffect(()=>{
  let cancelled=false;let unlisten:(()=>void)|undefined;
  void listen<{clearedSources?:string[];hydrated?:boolean}>('verify-completed',ev=>{
   if(cancelled)return;
   const list=ev.payload?.clearedSources;
   if(list&&list.length){
    const cleared=new Set(list);
    setSourceHealth(prev=>Object.fromEntries(Object.entries(prev).filter(([k,v])=>v.status!=='protected'||!cleared.has(k))));
   }else{
    setSourceHealth(prev=>Object.fromEntries(Object.entries(prev).filter(([,v])=>v.status!=='protected')));
   }
   clearBlockedChapterSources();
   clearFaviconFailures();
   if(isVerificationError(detailErrorRef.current))retry();
  }).then(fn=>{if(cancelled)fn();else unlisten=fn;});
  return()=>{cancelled=true;unlisten?.();};
 },[]);
 useEffect(()=>{
  let cancelled=false;let unlisten:(()=>void)|undefined;
  void listen<{port?:number}>('bridge-restarted',()=>{
   if(cancelled)return;
   detailCacheRef.current.clear();
   prewarmedChapterRef.current.clear();
   api.invalidatePages();
   clearPrewarmedPageBinaries();
  }).then(fn=>{if(cancelled)fn();else unlisten=fn;});
  return()=>{cancelled=true;unlisten?.();};
 },[]);
 useEffect(()=>{
  let cancelled=false;let unlisten:(()=>void)|undefined;
  void listen<{applied?:number}>('lan-sync-updated',ev=>{
   if(cancelled)return;
   if((ev.payload?.applied??0)>0)void reload().catch(()=>{});
  }).then(fn=>{if(cancelled)fn();else unlisten=fn;});
  return()=>{cancelled=true;unlisten?.();};
 },[reload]);
 useEffect(()=>{
  if(!settings.lan_sync_enabled)return;
  let lastPoke=0;
  const poke=()=>{
   if(document.visibilityState==='hidden')return;
   const now=Date.now();
   if(now-lastPoke<6000)return;
   lastPoke=now;
   void api.lanSyncPoke().catch(()=>{});
  };
  window.addEventListener('focus',poke);
  document.addEventListener('visibilitychange',poke);
  return()=>{window.removeEventListener('focus',poke);document.removeEventListener('visibilitychange',poke);};
 },[settings.lan_sync_enabled]);
 useEffect(()=>{if(detail?.detail?.chaptersCount!==undefined){const count=detail.detail.chaptersCount;rememberCounts({[countKey(detail.seed)]:count,[countKey(detail.detail)]:count});}},[detail?.detail,detail?.seed,rememberCounts]);
 const marks=local.bookmarks.find(g=>g.manga.id===reader?.seed.id)?.bookmarks??[];
 const saveProgress=useCallback((manga:MangaSeed,chapterId:string,page:number,percent:number,count:number,scroll:number)=>{
  const key=`${manga.source}:${manga.id}`,resume={chapterId,page,scroll};
  liveProgress.current.set(key,resume);
  if(!settings.track_history)return;
  writes.current=writes.current.then(()=>api.saveHistoryProgress(manga,chapterId,page,percent,count,scroll)).then(()=>reload()).then(()=>{
   if(liveProgress.current.get(key)===resume)liveProgress.current.delete(key);
  }).catch(e=>report(translate(settingsRef.current.app_language,'toast.saveProgressErr',{error:String(e)})));
 },[reload,report,settings.track_history]);
 const cancelResume=useCallback(()=>{
  resumeTokenRef.current++;
  resumingRef.current=false;
  setResuming(false);
  setResumingTarget(undefined);
 },[]);
 useBackHandler(!!resumingTarget&&!reader,85,cancelResume);
 useEffect(()=>{
  if(reader||!local.history.length)return;
  const item=local.history.reduce<History|undefined>((best,row)=>row.manga&&(!best||row.updated_at>best.updated_at)?row:best,undefined);
  if(!item)return;
  const rawSeed=seed(item.manga);
  const ov=mangaOverrides[`${rawSeed.source}:${rawSeed.id}`];
  const baseSeed:MangaSeed={...rawSeed,title:ov?.title||rawSeed.title,coverUrl:ov?.coverUrl||rawSeed.coverUrl,largeCoverUrl:ov?.coverUrl?ov.coverUrl:rawSeed.largeCoverUrl,coverHandle:ov?.coverUrl?undefined:rawSeed.coverHandle,contentRating:ov?.contentRating||rawSeed.contentRating};
  const resume=liveProgress.current.get(`${baseSeed.source}:${baseSeed.id}`)??{chapterId:item.chapter_id,page:item.page,scroll:item.scroll??0};
  let live=true,idleId:number|undefined;
  const runPrewarm=()=>{
   if(!live)return;
   void resolveDetailCached(baseSeed,{fast:true}).then(data=>{
    if(live)prewarmResumeChapter(data,resume.chapterId,resume.page);
   }).catch(()=>{});
  };
  const timer=window.setTimeout(()=>{
   if(!live)return;
   if(typeof window.requestIdleCallback==='function'){
    idleId=window.requestIdleCallback(runPrewarm,{timeout:350});
   }else{
    runPrewarm();
   }
  },950);
  return()=>{
   live=false;
   window.clearTimeout(timer);
   if(idleId!==undefined&&typeof window.cancelIdleCallback==='function')window.cancelIdleCallback(idleId);
  };
 },[local.history,reader,mangaOverrides,resolveDetailCached,prewarmResumeChapter]);
 const buildResumeSession=(baseSeed:MangaSeed,data:MangaDetail,resume:Resume)=>{
  const all=(data.chapters??[]).map((c,i)=>({c,i}));
  const sorted=[...all].sort((a,b)=>(a.c.number??Infinity)-(b.c.number??Infinity)||a.i-b.i);
  const match=sorted.find(row=>row.c.id===resume.chapterId)??sorted[0];
  if(!match)throw new Error(translate(settingsRef.current.app_language,'toast.noChaptersErr'));
  const chapters=sorted.map(row=>row.c).filter(c=>(c.branch??'')===(match.c.branch??''));
  const chapterIndex=Math.max(0,chapters.indexOf(match.c));
  const keep=match.c.id===resume.chapterId;
  const mergedSeed:MangaSeed={...baseSeed,...data,id:baseSeed.id,mangaHandle:data.mangaHandle??baseSeed.mangaHandle,coverHandle:data.coverHandle??baseSeed.coverHandle};
  return {sessionId:++nextReader.current,manga:{...data,...mergedSeed,chapters},seed:mergedSeed,chapters,chapterIndex,initialPage:keep?resume.page??0:0,initialScroll:keep?resume.scroll??0:0,bookmarkStart:false};
 };
 const kickReaderPagePrewarm=(session:ReaderSession)=>{
  const ch=session.chapters[session.chapterIndex];
  if(!ch?.chapterHandle)return;
  void api.pages(ch.chapterHandle).then(list=>{
   if(!list.length)return;
   const from=Math.min(Math.max(0,Math.trunc(session.initialPage)),list.length-1);
   const slice=list.slice(from,from+3).map(x=>x.pageHandle);
   if(slice.length)void prewarmPageBinaries(slice,true).catch(()=>{});
  }).catch(()=>{});
 };
 const continueReading=()=>{
  if(resumingRef.current)return;
  const item=local.history.reduce<History|undefined>((best,row)=>row.manga&&(!best||row.updated_at>best.updated_at)?row:best,undefined);
  if(!item){select('sources');return;}
  const rawSeed=seed(item.manga);
  const ov=mangaOverrides[`${rawSeed.source}:${rawSeed.id}`];
  const baseSeed:MangaSeed={...rawSeed,title:ov?.title||rawSeed.title,coverUrl:ov?.coverUrl||rawSeed.coverUrl,largeCoverUrl:ov?.coverUrl?ov.coverUrl:rawSeed.largeCoverUrl,coverHandle:ov?.coverUrl?undefined:rawSeed.coverHandle,contentRating:ov?.contentRating||rawSeed.contentRating};
  const resume=liveProgress.current.get(`${baseSeed.source}:${baseSeed.id}`)??{chapterId:item.chapter_id,page:item.page,scroll:item.scroll??0};
  const hit=detailCacheRef.current.get(`${baseSeed.source}:${baseSeed.id}`);
  if(hit&&Date.now()-hit.savedAt<DETAIL_CACHE_TTL_MS&&hit.detail.chapters.length>0){
   try{
    const session=buildResumeSession(baseSeed,hit.detail,resume);
    kickReaderPagePrewarm(session);
    R(session);
    return;
   }catch{}
  }
  const token=++resumeTokenRef.current;
  resumingRef.current=true;setResuming(true);
  setResumingTarget({title:baseSeed.title,source:baseSeed.source});
  void(async()=>{
   try{
    const data=await resolveDetailCached(baseSeed,{fast:true});
    if(resumeTokenRef.current!==token)return;
    const session=buildResumeSession(baseSeed,data,resume);
    kickReaderPagePrewarm(session);
    setResumingTarget(undefined);
    R(session);
   }catch(err){
    if(resumeTokenRef.current!==token)return;
    setResumingTarget(undefined);
    N({text:translate(settingsRef.current.app_language,'toast.resumeOpenErr',{error:String(err)})});
    openDetail(baseSeed,resume);
   }finally{
    if(resumeTokenRef.current===token){resumingRef.current=false;setResuming(false);}
   }
  })();
 };
 const localSuggestItems=useMemo(()=>[...new Map([...local.history.filter(r=>r.manga).map(r=>seed(r.manga)),...local.favourites.filter(r=>r.manga).map(r=>seed(r.manga))].map(m=>[`${m.source}:${m.id}`,m])).values()],[local.history,local.favourites]);
 const dismissMangaFromDiscover=useCallback(async(m:MangaSeed)=>{
  const shownTitle=mangaOverrides[`${m.source}:${m.id}`]?.title||m.title;
  const next=await api.setDismissedManga(m.source,m.id,shownTitle,true);
  setDismissed(next);
  N({text:translate(settingsRef.current.app_language,'toast.dismissedManga',{title:shownTitle}),undo:{label:translate(settingsRef.current.app_language,'toast.undo'),run:async()=>{setDismissed(await api.setDismissedManga(m.source,m.id,shownTitle,false));}}});
 },[mangaOverrides]);
 const clearAllDismissed=useCallback(async()=>{
  const snapshot=[...dismissed];
  for(const row of snapshot){await api.setDismissedManga(row.source,row.mangaId,row.title,false);}
  setDismissed([]);
  N({text:translate(settingsRef.current.app_language,'toast.restoredDismissed')});
 },[dismissed]);
 const openSourcesTab=useCallback(()=>select('sources'),[select]);
 const openOnboardingModal=useCallback(()=>setOnboardingManualOpen(true),[]);
 const openSourceFromLib=useCallback((s:string)=>openExplore({source:s}),[openExplore]);
 const openTagFromLib=useCallback((source:string,tag:TagItem)=>{
  if(tag.key){openExplore({source,tags:[tag]});return;}
  void(async()=>{
   try{
    const opts=await api.filters(source);
    const want=normalizeTagTitle(tag.title),low=tag.title.trim().toLowerCase();
    const matched=(opts.tags??[]).find(t=>t.key&&((want&&normalizeTagTitle(t.title)===want)||t.title.trim().toLowerCase()===low));
    if(matched){openExplore({source,tags:[matched]});return;}
   }catch{}
   N({text:translate(settingsRef.current.app_language,'detail.tagsUnsupportedHint')});
  })();
 },[openExplore]);
 const openAuthorFromDetail=useCallback((source:string,query:string)=>openExplore({source,query}),[openExplore]);
 const closeSourceFromLib=useCallback(()=>setExploreIntent(undefined),[]);
 const openAdvancedSearchFromLib=useCallback(()=>startGlobal('',0,false,true),[startGlobal]);
 const toggleReverseFromDetail=useCallback(()=>update({chapters_reverse:!settingsRef.current.chapters_reverse}),[update]);
 const findSimilarFromDetail=useCallback((title:string,isAdultSeed:boolean)=>startGlobal(title,detailDepth,isAdultSeed),[startGlobal,detailDepth]);
 const saveOverrideFromDetail=useCallback(async(source:string,id:string,title:string|null,coverUrl:string|null,contentRating:string|null)=>{
  const next=await api.setMangaOverride(source,id,title,coverUrl,contentRating);
  setMangaOverrides(next);
 },[]);
 const replaceSourceFromDetail=useCallback(async(view:DetailSession,candidate:MangaSeed)=>{
  const oldKey=mangaReadKey(view.seed.source,view.seed.id),newKey=mangaReadKey(candidate.source,candidate.id);
  const oldDetail=view.detail?.chapters?.length?view.detail:await resolveDetailCached(view.seed,{fast:true}).catch(()=>undefined);
  const newDetail=await resolveDetailCached(candidate,{force:false});
  const curLocal=localRef.current;
  const histRow=curLocal.history.find(row=>row.manga_id===view.seed.id&&row.manga?.source===view.seed.source);
  const activeResume=liveProgress.current.get(oldKey)??(histRow?{chapterId:histRow.chapter_id,page:histRow.page,scroll:histRow.scroll}:undefined);
  const markGroup=curLocal.bookmarks.find(g=>g.manga.id===view.seed.id&&g.manga.source===view.seed.source);
  const plan=planMangaMigration({
   oldChapters:oldDetail?.chapters,
   newChapters:newDetail.chapters,
   history:histRow||activeResume?{
    chapterId:activeResume?.chapterId??histRow?.chapter_id,
    page:activeResume?.page??histRow?.page??0,
    scroll:activeResume?.scroll??histRow?.scroll??0,
    percent:histRow?.percent,
   }:undefined,
   bookmarks:markGroup?.bookmarks,
   oldReadChapterIds:readChaptersRef.current[oldKey],
  });
  const mergedTarget:MangaSeed={...candidate,...newDetail,id:candidate.id};
  await api.replaceMangaSource(view.seed.source,view.seed.id,mergedTarget,plan.dbMigration);
  liveProgress.current.delete(oldKey);
  detailCacheRef.current.delete(oldKey);
  detailCacheRef.current.set(newKey,{detail:newDetail,savedAt:Date.now()});
  setReadChapters(prev=>{
   const {[oldKey]:_removed,...rest}=prev;
   if(!plan.readChapterIds.length)return rest;
   return {...rest,[newKey]:[...new Set([...(rest[newKey]??[]),...plan.readChapterIds])]};
  });
  await reload();
  close();
  const reqId=nextRequestIdRef.current;
  nextRequestIdRef.current+=1;
  D({type:'OPEN_DETAIL',originTab:activeTabRef.current,seed:mergedTarget,originScrollTop:scrollByTabRef.current[activeTabRef.current]});
  D({type:'DETAIL_RESOLVED',requestId:reqId,detail:newDetail});
  const targetSourceName=sourceTitleMapRef.current.get(candidate.source)??candidate.source;
  N({text:plan.targetChapterLabel?ui('migrate.doneWithChapter',{source:targetSourceName,chapter:plan.targetChapterLabel}):ui('migrate.done',{source:targetSourceName})});
 },[resolveDetailCached,reload,close]);
 const notInterestedFromDetail=useCallback(async(view:DetailSession)=>{
  const shownTitle=mangaOverridesRef.current[`${view.seed.source}:${view.seed.id}`]?.title||view.detail?.title||view.seed.title;
  const next=await api.setDismissedManga(view.seed.source,view.seed.id,shownTitle,true);
  setDismissed(next);
  close();
  N({text:translate(settingsRef.current.app_language,'toast.dismissedManga',{title:shownTitle}),undo:{label:translate(settingsRef.current.app_language,'toast.undo'),run:async()=>{setDismissed(await api.setDismissedManga(view.seed.source,view.seed.id,shownTitle,false));}}});
 },[close]);
 const setCategoriesFromDetail=useCallback(async(view:DetailSession,ids:string[])=>{
  const merged={...view.seed,...(view.detail??{}),id:view.seed.id,coverUrl:view.detail?.coverUrl||view.seed.coverUrl,largeCoverUrl:view.detail?.largeCoverUrl||view.seed.largeCoverUrl};
  await api.setMangaCategories(merged,ids);
  await reload();
 },[reload]);
 const createCategoryFromDetail=useCallback(async(title:string)=>{
  await api.createCategory(title);
  await reload();
 },[reload]);
 const removeHistoryFromDetail=useCallback(async(mangaId:string)=>{
  await api.removeHistoryItem(mangaId);
  await reload();
  N({text:translate(settingsRef.current.app_language,'toast.removedHistory')});
 },[reload]);
 const openReaderFromDetail=useCallback((view:DetailSession,manga:MangaDetail,chapterIndex:number,initialPage:number,initialScroll:number,bookmarkStart:boolean,incognito?:boolean)=>{
  if(bookmarkStart)usedBookmarks.current.add(view.viewId);
  detailCacheRef.current.set(`${view.seed.source}:${view.seed.id}`,{detail:manga,savedAt:Date.now()});
  const session:ReaderSession={sessionId:++nextReader.current,manga,seed:{...view.seed,...manga,id:view.seed.id},chapters:manga.chapters,chapterIndex,initialPage,initialScroll,bookmarkStart,incognito};
  kickReaderPagePrewarm(session);
  R(session);
 },[]);
 const historyByKey=useMemo(()=>new Map(local.history.filter(row=>row.manga).map(row=>[`${row.manga.source}:${row.manga_id}`,row])),[local.history]);
 const bookmarksById=useMemo(()=>new Map(local.bookmarks.map(g=>[g.manga.id,g])),[local.bookmarks]);
 const favCatIdsByMangaId=useMemo(()=>{
  const map=new Map<string,string[]>();
  for(const f of local.favourites){
   const list=map.get(f.manga_id);
   if(list)list.push(f.category_id);
   else map.set(f.manga_id,[f.category_id]);
  }
  return map;
 },[local.favourites]);
 const detailViews=useMemo(()=>[...nav.parents,...(detail?[detail]:[])],[nav.parents,detail]);
 const extendedFab=nav.activeTab==='history'&&!detail&&!globalSearch&&local.history.length>0;
 return <I18nProvider lang={settings.app_language}><div ref={shellRef} className={`shell ${settings.theme_mode==='light'?'light':''}`} data-accent={settings.accent_preset} data-blur-nsfw={settings.blur_nsfw_covers?'true':'false'}>
  <div className="app-layout" data-rail-open={railOpen} data-rail-animating={railAnimating?'true':undefined} data-detail-open={!!detail&&!globalSearchOnTop} hidden={!!reader||!!resumingTarget}>
   <aside className="navigation-rail" aria-label="Kotatsu Desktop"><button type="button" className="rail-expand icon-button" aria-label={railOpen?ui('nav.collapseRail'):ui('nav.expandRail')} aria-expanded={railOpen} onClick={()=>{setRailAnimating(true);clearTimeout(railAnimTimer.current);railAnimTimer.current=window.setTimeout(()=>setRailAnimating(false),260);setRailOpen(v=>!v);}}><Menu/></button><button className={`rail-fab icon-button${extendedFab?' is-extended':''}`} title={ui('nav.continueReading')} aria-label={ui('nav.continueReading')} aria-busy={resuming} disabled={resuming} onClick={continueReading}><BookOpen/><span>{resuming?ui('nav.opening'):(railOpen?ui('nav.continueReading'):ui('nav.continueShort'))}</span></button><nav aria-label="Kotatsu Desktop">{visibleTabs.map(tab=>{const Icon=icons[tab];const label=ui(`tab.${tab}`);return <button className="rail-item" key={tab} title={label} aria-pressed={tab===nav.activeTab} onClick={()=>select(tab)}><span className="rail-indicator"><Icon/></span><span className="rail-label">{label}</span></button>;})}</nav></aside>
   <main ref={mainRef} className="shell-main-glide">{visibleTabs.map(tab=>{
    if(!visitedTabs.has(tab)&&tab!==nav.activeTab)return null;
    const visible=!detail&&!globalSearch&&tab===nav.activeTab;
    return <div key={tab} className="pane" ref={el=>{panes.current[tab]=el;}} hidden={!visible}><LibraryViews mangaOverrides={mangaOverrides} sourceDomains={sourceDomains} onSourceDomainsChange={setSourceDomains} chapterCounts={tab==='settings'?EMPTY_COUNTS:chapterCounts} rememberCounts={rememberCounts} visible={visible&&!reader&&!resumingTarget} tab={tab} local={local} sources={sources} dismissed={dismissed} dismissedKeys={dismissedKeys} enabledSources={sourcePriority} onDismissManga={dismissMangaFromDiscover} onClearDismissed={clearAllDismissed} onOpenSourcesTab={openSourcesTab} onOpenOnboarding={openOnboardingModal} openSource={openSourceFromLib} onOpenTag={openTagFromLib} onCloseSource={closeSourceFromLib} onGlobalSearch={startGlobal} onOpenAdvancedSearch={openAdvancedSearchFromLib} exploreIntent={tab==='sources'?exploreIntent:undefined} sourceHealth={tab==='sources'?sourceHealth:EMPTY_SOURCE_HEALTH} onHealthUpdate={recordHealth} onClearHealth={clearSourceHealth} settings={settings} update={update} openDetail={openDetail} reload={reload} reloadSettings={reloadSettings} updateInfo={tab==='settings'?updateInfo:null} updateChecking={tab==='settings'?updateChecking:false} updateError={tab==='settings'?updateError:''} updateCheckedAt={tab==='settings'?updateCheckedAt:null} onCheckUpdates={checkForUpdates} onOpenUpdateModal={openUpdateModal} onClearSkippedUpdate={clearSkippedUpdate}/></div>;
   })}
   {globalSearch&&<div className="pane global-search-pane" ref={searchPane} hidden={!globalSearchOnTop}><GlobalSearchView key={globalSearch.id} initialQuery={globalSearch.query} initialAdult={globalSearch.includeAdult} initialOpenFilters={globalSearch.openFilters} visible={globalSearchOnTop&&!reader&&!resumingTarget} sources={sources} states={local.sources} localItems={localSuggestItems} chapterCounts={chapterCounts} sourceHealth={sourceHealth} settings={settings} update={update} onHealthUpdate={recordHealth} onOpenDetail={openDetail} onOpenSource={openSourceFromLib} onOpenTag={openTagFromLib} onBack={closeGlobal}/></div>}
   {detailViews.map((view,i)=>{
    const key=`${view.seed.source}:${view.seed.id}`;
    const h=historyByKey.get(key);
    const liveResume=liveProgress.current.get(key);
    const group=bookmarksById.get(view.seed.id);
    const srcMeta=sourceByName.get(view.seed.source);
    const ov=mangaOverrides[key];
    return <DetailPaneHost
     key={view.viewId}
     view={view}
     hidden={view!==detail||globalSearchOnTop}
     active={view===detail&&!globalSearchOnTop&&!reader&&!resumingTarget}
     previousTitle={globalSearch&&i===globalSearch.parentDetailDepth?ui('sources.globalSearch'):nav.parents[i-1]?.seed.title}
     chapterCounts={chapterCounts}
     sourceMeta={srcMeta}
     sourceTitleMap={sourceTitleMap}
     readIds={readChapters[mangaReadKey(view.seed.source,view.seed.id)]}
     dismissedKeys={dismissedKeys}
     override={ov}
     sources={sourcePriority}
     categories={local.categories}
     favouriteCategoryIds={favCatIdsByMangaId.get(view.seed.id)??EMPTY_STRINGS}
     historyRow={h}
     liveResume={liveResume}
     bookmarkGroup={group}
     bookmarkUsed={usedBookmarks.current.has(view.viewId)}
     chaptersReverse={settings.chapters_reverse}
     showNsfwBadge={settings.show_nsfw_badge}
     showChaptersBadge={settings.show_chapters_badge}
     onSaveOverride={saveOverrideFromDetail}
     onReplaceSource={replaceSourceFromDetail}
     onNotInterested={notInterestedFromDetail}
     onOpenSource={openSourceFromLib}
     onOpenTag={openTagFromLib}
     onOpenAuthor={openAuthorFromDetail}
     onOpenCandidate={openCandidate}
     onFindSimilar={findSimilarFromDetail}
     onToggleReverse={toggleReverseFromDetail}
     onBack={close}
     onRetry={retry}
     onRefresh={retry}
     onSetCategories={setCategoriesFromDetail}
     onCreateCategory={createCategoryFromDetail}
     onRemoveHistory={removeHistoryFromDetail}
     onOpenReader={openReaderFromDetail}/>;
   })}</main>
  </div>
  {resumingTarget&&!reader&&<section className={`reader-boot-overlay reader-${settings.reader_bg}`} aria-label={resumingTarget.title}>
   <header className="reader-boot-bar">
    <button type="button" className="icon-button" aria-label={ui('common.back')} title={ui('common.back')} onClick={cancelResume}><ArrowLeft size={19} aria-hidden="true"/></button>
    <strong>{resumingTarget.title}</strong>
   </header>
   <div className="reader-boot-center" role="status">
    <span className="reader-boot-spinner" aria-hidden="true"/>
    <span>{ui('reader.openingChapter')}</span>
   </div>
  </section>}
  {reader&&<ReaderView key={reader.sessionId} session={reader} settings={settings} readChapterIds={new Set(readChapters[mangaReadKey(reader.seed.source,reader.seed.id)]??[])} onChapterCompleted={markCompleted} bookmarkedKeys={new Set(marks.map(b=>`${b.chapter_id}:${b.page}`))} onUpdateSettings={update} onToggleBookmark={async(c,i,id,percent,scroll)=>{const result=await api.toggleBookmark(reader.seed,c,i,id,scroll,percent);await reload();return result;}} onSaveProgress={saveProgress} onChangeChapter={(chapterIndex,initialPage)=>R({...reader,sessionId:++nextReader.current,chapterIndex,initialPage,initialScroll:0,bookmarkStart:false})} onClose={()=>R(undefined)} onNotify={(text,undo)=>{N({text,undo});if(undo)void reload().catch(report);}}/>}
  {notice&&<div role="status" className="toast toolbar"><span>{notice.text}</span>{notice.undo&&<button disabled={undoBusy} onClick={()=>{U(true);void notice.undo!.run().then(()=>reload()).then(()=>N({text:translate(settingsRef.current.app_language,'toast.undone')}),report).finally(()=>U(false));}}>{notice.undo.label}</button>}<button disabled={undoBusy} onClick={()=>N(undefined)}>{ui('common.close')}</button></div>}
  <OnboardingModal open={showOnboarding} isFirstRun={!settings.onboarding_completed&&!onboardingManualOpen} sources={sources} initialAppLang={settings.app_language} initialSourceLangs={settings.source_languages} initialEnabledSources={initialEnabledList} onPreviewLanguage={previewLanguage} onComplete={completeOnboarding} onSkip={skipOnboarding}/>
  <UpdateModal open={updateModalOpen} info={updateInfo} onClose={closeUpdateModal} onSkipVersion={skipUpdateVersion} onPortableSaved={handlePortableSaved}/>
 </div></I18nProvider>;
}
