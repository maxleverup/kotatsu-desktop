// src/components/ReaderView.tsx — React / WebView2 / Windows
import {VerifyHandoffButton,isVerificationError} from './VerifyHandoffButton';
import {listen} from '@tauri-apps/api/event';
import {memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type PointerEvent} from 'react';
import {api,clearPrewarmedPageBinaries,isStaleBridgeHandleError,takePrewarmedPageBinary,type PageItem} from '../api';
import type {ChapterItem,MangaSeed,PageImagePayload,ReaderSession,ReaderSettings,Region} from '../types';
import {EraseGestureDetector,mapClientRectToSourceRegion,mapSourceRegionToDisplayRect} from '../eraseGesture';
import {chapterName} from './MangaDetailView';
import {calcMangaProgress} from '../utils';
import {ArrowLeft,ArrowUpDown,Bookmark,Eraser,HelpCircle,List,Monitor,Scan,Search,Check,SkipBack,SkipForward,SlidersHorizontal,X,ZoomIn} from 'lucide-react';
import {calcWebtoonChapterProgress,calcWebtoonTargetScroll,eventToCombo,formatPercent3,formatShortcut,shortcutActions,type ShortcutAction} from '../shortcuts';
import {ReaderPreferences,fitOptions} from './SettingsView';
import {ShortcutEditor} from './ShortcutEditor';
import {getChapterStatusMap} from '../readChapters';
import {createPageScheduler} from '../pageScheduler';
import {useBackHandler} from '../backNavigation';
import {useI18n} from '../i18n';
import {appLocaleTag} from '../i18nData';
import {capturePageAnchor,clampReaderZoom,clampReaderZoomFloat,computeNextWheelZoomFloat,computeZoomCanvasTransform,findZoomAnchorPage} from '../readerZoom';
import {isBlankSolidImage} from '../blankPage';

type Props={session:ReaderSession;settings:ReaderSettings;bookmarkedKeys:Set<string>;readChapterIds:ReadonlySet<string>;onChapterCompleted:(manga:MangaSeed,id:string)=>void;onUpdateSettings:(p:Partial<ReaderSettings>)=>void;onToggleBookmark:(chapter:string,page:number,id:string,percent:number,scroll:number)=>Promise<boolean>;onSaveProgress:(manga:MangaSeed,chapter:string,page:number,percent:number,count:number,scroll:number)=>void;onChangeChapter:(chapter:number,page:number)=>void;onClose:()=>void;onNotify:(s:string,undo?:{label:string;run:()=>Promise<void>})=>void};
type Segment={chapterIndex:number;chapter:ChapterItem;pages:PageItem[];loading:boolean;error?:string};
type Cursor={segment:number;page:number};
type Position={chapterId:string;chapterIndex:number;page:number;pageCount:number;scroll:number;dirty:boolean};
type Anchor=Cursor&{offset:number;top?:number;readyAt?:number};
type ZoomGlide={rafId:number;commitTimer?:ReturnType<typeof setTimeout>;lastTime:number;committedZoom:number;currentZoom:number;targetZoom:number;curScreenX:number;curScreenY:number;lambda:number;viewportLeft:number;viewportTop:number;viewportW:number;viewportH:number;scrollLeft:number;scrollTop:number;contentLeft:number;contentTop:number;contentW:number;contentH:number;px:number;py:number;anchor:{element:HTMLElement;u:number;v:number}|null;immediatePersist:boolean;lastTx:number;lastTy:number;lastScale:number};
type ResizeGlide={rafId:number;lastTime:number;scale:number};
type PageLoader=ReturnType<typeof createPageScheduler<PageImagePayload>>['run'];
const releaseImage=(data?:PageImagePayload)=>{if(data?.isBlobUrl&&data.dataUrl)URL.revokeObjectURL(data.dataUrl);};
const sameCursor=(a:Cursor,b:Cursor)=>a.segment===b.segment&&a.page===b.page;
export function ReaderView(p:Props){
 const {t:tr,lang}=useI18n();
 const readerDateFmt=useMemo(()=>new Intl.DateTimeFormat(appLocaleTag(lang)),[lang]);
 const chTitle=useCallback((ch:ChapterItem)=>chapterName(ch,num=>tr('detail.chapterFallback',{num})),[tr]);
 const {session:s,settings:t}=p,web=t.reader_mode==='WEBTOON',double=t.reader_mode==='DOUBLE';
 const makeSegment=(chapterIndex:number):Segment=>({chapterIndex,chapter:s.chapters[chapterIndex],pages:[],loading:true});
 const initialHydrationRef=useRef<{sessionId:number;pages:PageItem[];startPage:number}|null|undefined>(undefined);
 if(initialHydrationRef.current===undefined){
  const initialChapter=s.chapters[s.chapterIndex];
  const cachedPages=initialChapter?.chapterHandle?api.peekPages(initialChapter.chapterHandle):undefined;
  if(cachedPages?.length){
   const startPage=Math.min(Math.max(0,Math.trunc(s.initialPage)),cachedPages.length-1);
   initialHydrationRef.current={sessionId:s.sessionId,pages:cachedPages,startPage};
  }else{
   initialHydrationRef.current=null;
  }
 }
 const initialHydration=initialHydrationRef.current?.sessionId===s.sessionId?initialHydrationRef.current:null;
 const [segments,setSegments]=useState<Segment[]>(()=>initialHydration?[{chapterIndex:s.chapterIndex,chapter:s.chapters[s.chapterIndex],pages:initialHydration.pages,loading:false}]:[makeSegment(s.chapterIndex)]);
 const [cursor,setCursor]=useState<Cursor>(()=>(initialHydration?{segment:0,page:initialHydration.startPage}:{segment:0,page:0}));
 const [revision,R]=useState(0),[hud,H]=useState(false),[sheet,S]=useState(''),[box,B]=useState(false),[busy,U]=useState(false);
 const [guideOpen,setGuideOpen]=useState(()=>!t.reader_guide_seen);
 const scroll=useRef<HTMLDivElement>(null),tail=useRef<HTMLDivElement>(null),alive=useRef(false),pending=useRef(new Set<number>());
 const readerRef=useRef<HTMLElement>(null),canvasRef=useRef<HTMLDivElement>(null),zoomPillRef=useRef<HTMLButtonElement>(null);
 const [liveZoom,setLiveZoom]=useState(()=>clampReaderZoom(t.reader_zoom));
 const liveZoomRef=useRef(liveZoom);
 const [zoomBadgeVisible,setZoomBadgeVisible]=useState(false);
 const zoomSaveTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),zoomBadgeTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const pendingZoom=useRef<number|undefined>(undefined);
 const onUpdateSettingsRef=useRef(p.onUpdateSettings);onUpdateSettingsRef.current=p.onUpdateSettings;
 const panState=useRef<{pointerId:number;startX:number;startY:number;scrollLeft:number;scrollTop:number;moved:boolean;onPageArt:boolean;button:number}|undefined>(undefined);
 const zoomLock=useRef<{element:HTMLElement;u:number;v:number;rawX:number;rawY:number;at:number}|undefined>(undefined);
 const glideRef=useRef<ZoomGlide|undefined>(undefined);
 const resizeGlideRef=useRef<ResizeGlide|undefined>(undefined);
 const stopResizeGlide=useCallback(()=>{
  const rg=resizeGlideRef.current;
  if(rg?.rafId)cancelAnimationFrame(rg.rafId);
  resizeGlideRef.current=undefined;
  const canvas=canvasRef.current;
  if(canvas&&!glideRef.current){
   canvas.style.transform='';
   canvas.style.transformOrigin='';
   canvas.style.willChange='';
  }
 },[]);
 const [scheduler]=useState(()=>createPageScheduler<PageImagePayload>());
 useLayoutEffect(()=>{scheduler.setCap(t.reader_concurrency);},[scheduler,t.reader_concurrency]);
 const [progress,setProgress]=useState(0),[draft,setDraft]=useState<number>();
 const [edition,E]=useState<'display'|'reading'|'shortcuts'>('display'),[chapterQuery,Q]=useState('');
 const scrubbing=useRef<{segment:number;ratio:number;pointerId:number}|undefined>(undefined);
 const currentRow=useRef<HTMLButtonElement>(null);
 const loaded=useRef(new Set<string>()),latest=useRef<Position|undefined>(undefined),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),settle=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const freshChapterHandlesRef=useRef(new Map<number,string>());
 const refreshingChaptersRef=useRef(new Map<number,Promise<{chapterHandle:string;pages:PageItem[]}>>());
 const anchor=useRef<Anchor|undefined>(initialHydration&&web&&(initialHydration.startPage||s.initialScroll>0)?{segment:0,page:initialHydration.startPage,offset:Math.max(0,s.initialScroll)}:undefined),downPoint=useRef<{x:number;y:number}|undefined>(undefined);
 const dimensionsCacheRef=useRef(new Map<string,{width:number;height:number}>());
 const onPageDimensions=useCallback((pageHandle:string,width:number,height:number)=>{dimensionsCacheRef.current.set(pageHandle,{width,height});},[]);
 const {chapter:c,chapterIndex,pages,error}=segments[cursor.segment]??segments[0];
 const index=cursor.page,hasPages=pages.length>0,last=segments.at(-1)!;
 const viewPos=useRef<{at:Cursor;fraction:number}|undefined>(undefined),resizing=useRef(false);
 const eligibleCompletion=useRef(false),completed=useRef(new Set<string>()),prefetched=useRef(new Set<string>()),blankHandles=useRef(new Set<string>());
 const queuePrefetch=(handles:string[])=>{
  const fresh:string[]=[];
  for(const h of handles){
   if(fresh.length>=12)break;
   if(h&&!loaded.current.has(h)&&!prefetched.current.has(h)){prefetched.current.add(h);fresh.push(h);}
  }
  if(fresh.length)void api.prefetch(fresh,true).catch(()=>{fresh.forEach(h=>prefetched.current.delete(h));});
 };
 const completeIfLast=(at:Cursor)=>{
  const seg=segments[at.segment],lastPage=seg?.pages.at(-1);
  if(s.incognito||!t.track_history||!eligibleCompletion.current||!seg||!lastPage||completed.current.has(seg.chapter.id))return;
  const nextStart=double?at.page+2:at.page+1;
  const trailingBlank=nextStart<seg.pages.length&&seg.pages.slice(nextStart).every(item=>blankHandles.current.has(item.pageHandle));
  if(!loaded.current.has(lastPage.pageHandle)&&!trailingBlank)return;
  if(at.page!==seg.pages.length-1&&!(double&&at.page===seg.pages.length-2)&&!trailingBlank)return;
  completed.current.add(seg.chapter.id);
  p.onChapterCompleted(s.seed,seg.chapter.id);
 };
 const onBlankPage=useCallback((page:PageItem,node:HTMLElement|null)=>{
  blankHandles.current.add(page.pageHandle);
  if(web&&node&&scroll.current&&!anchor.current){
   const rect=node.getBoundingClientRect(),top=scroll.current.getBoundingClientRect().top;
   if(rect.height>0&&rect.bottom<=top+1)scroll.current.scrollTop-=rect.height;
  }
 },[web]);
 const percent=hasPages?calcMangaProgress(chapterIndex,s.chapters.length,index,pages.length):0;
 const visible=hud||t.reader_hud_pinned||!!sheet||box||!!error;
 const pageNode=(at:Cursor)=>scroll.current?.querySelector<HTMLElement>(`[data-seg="${at.segment}"][data-page="${at.page}"]`);
 const flush=useCallback(()=>{
  clearTimeout(timer.current);
  const pos=latest.current;
  if(!pos?.dirty||s.incognito)return;
  pos.dirty=false;
  p.onSaveProgress(s.seed,pos.chapterId,pos.page,calcMangaProgress(pos.chapterIndex,s.chapters.length,pos.page,pos.pageCount),s.chapters.length,pos.scroll);
 },[p.onSaveProgress,s]);
 const flushRef=useRef(flush);flushRef.current=flush;
 const record=(at:Cursor,offset:number)=>{
  if(s.incognito)return;
  const seg=segments[at.segment],page=seg?.pages[at.page];
  if(!page||!loaded.current.size||!seg.pages.some(item=>loaded.current.has(item.pageHandle)))return;
  const old=latest.current;
  if(old?.chapterId===seg.chapter.id&&old.page===at.page&&old.scroll===offset)return;
  latest.current={chapterId:seg.chapter.id,chapterIndex:seg.chapterIndex,page:at.page,pageCount:seg.pages.length,scroll:offset,dirty:true};
  clearTimeout(timer.current);timer.current=setTimeout(flush,600);
 };
 const measure=():{at:Cursor;offset:number;fraction:number}|undefined=>{
  if(!web)return {at:cursor,offset:0,fraction:0};
  const el=scroll.current;if(!el)return;
  const top=el.getBoundingClientRect().top;
  for(const node of el.querySelectorAll<HTMLElement>('[data-seg][data-page]')){
   const rect=node.getBoundingClientRect();
   if(rect.height>0&&rect.bottom>top+1)return {at:{segment:Number(node.dataset.seg),page:Number(node.dataset.page)},offset:Math.max(0,Math.round(top-rect.top)),fraction:Math.min(1,Math.max(0,(top-rect.top)/rect.height))};
  }
 };
 const geometry=(segment:number)=>{
   const el=scroll.current,node=el?.querySelector<HTMLElement>(`[data-reader-segment="${segment}"]`);
   if(!el||!node)return;
   const bounds=node.getBoundingClientRect();
   return {el,top:bounds.top-el.getBoundingClientRect().top+el.scrollTop,height:bounds.height,viewport:el.clientHeight};
 };
 const follow=()=>{
   if(scrubbing.current)return;
  const pos=measure();if(!pos)return;
  if(web&&!resizing.current)viewPos.current={at:pos.at,fraction:pos.fraction};
   setCursor(old=>sameCursor(old,pos.at)?old:pos.at);record(pos.at,pos.offset);if(!resizing.current)completeIfLast(pos.at);
   const g=geometry(pos.at.segment);
   if(g)setProgress(calcWebtoonChapterProgress(g.el.scrollTop,g.top,g.height,g.viewport));
 };
 const followRef=useRef(follow);followRef.current=follow;
 // Decoding virtualized pages can resize their placeholders just after a seek.
 // Keep the chosen fraction during that reflow, not during a new user scroll.
 const seekObserver=useRef<ResizeObserver|null>(null),seekSettle=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const stopSeek=useCallback(()=>{seekObserver.current?.disconnect();seekObserver.current=null;clearTimeout(seekSettle.current);},[]);
 useEffect(()=>stopSeek,[stopSeek]);
 const stopRestore=()=>{resizing.current=false;anchor.current=undefined;clearTimeout(settle.current);stopSeek();};
 const seek=(ratio:number,segment:number)=>{
   resizing.current=false;
   eligibleCompletion.current=false;
  if(web){const g=geometry(segment);if(g)g.el.scrollTop=calcWebtoonTargetScroll(ratio,g.top,g.height,g.viewport);}
  else goto(Math.round(ratio*Math.max(0,pages.length-1)));
 };
 const finishSeek=(ratio:number,segment:number)=>{
  seek(ratio,segment);follow();
  if(!web)return;
  const el=scroll.current,node=el?.querySelector<HTMLElement>(`[data-reader-segment="${segment}"]`);
  if(!el||!node)return;
  stopSeek();
  const observer=new ResizeObserver(()=>{seek(ratio,segment);follow();});
  seekObserver.current=observer;observer.observe(node);
  seekSettle.current=setTimeout(stopSeek,1800);
 };
 const scrubberInput=useRef<HTMLInputElement>(null);
 const moveScrub=(e:PointerEvent<HTMLDivElement>)=>{
  const drag=scrubbing.current;if(!drag||drag.pointerId!==e.pointerId)return;
  e.stopPropagation();
  const bounds=e.currentTarget.getBoundingClientRect();if(bounds.width<=0)return;
  const ratio=Math.round(Math.min(1,Math.max(0,(e.clientX-bounds.left)/bounds.width))*100000)/100000;
  drag.ratio=ratio;setDraft(ratio);seek(ratio,drag.segment);
 };
 const endScrub=(pointerId:number)=>{
  const drag=scrubbing.current;if(!drag||drag.pointerId!==pointerId)return;
  scrubbing.current=undefined;
  if(web)finishSeek(drag.ratio,drag.segment);
  setDraft(undefined);
 };
 const restore=()=>{
  const target=anchor.current,el=scroll.current;if(!web||!target||!el)return;
  const node=pageNode(target),page=segments[target.segment]?.pages[target.page];if(!node||!page)return;
  const rect=node.getBoundingClientRect(),ready=loaded.current.has(page.pageHandle);
  const offset=ready?Math.min(target.offset,Math.max(0,rect.height-1)):target.offset;
  el.scrollTop+=rect.top-el.getBoundingClientRect().top+offset;
  target.top=el.scrollTop;
  clearTimeout(settle.current);
  if(ready){
   target.readyAt??=performance.now();
   const previousReady=segments[target.segment].pages.slice(Math.max(0,target.page-4),target.page+1).every(item=>loaded.current.has(item.pageHandle));
   const remaining=Math.max(0,2200-(performance.now()-target.readyAt));
   settle.current=setTimeout(()=>{if(anchor.current===target){stopRestore();follow();}},previousReady?Math.min(600,remaining):remaining);
  }
 };
 const reflowScrollOnly=useRef<()=>void>(()=>{});
 reflowScrollOnly.current=()=>{
  const el=scroll.current;if(!el||!web)return;
  if(anchor.current){restore();return;}
  if(scrubbing.current||seekObserver.current)return;
  const pos=viewPos.current,node=pos&&pageNode(pos.at);
  if(!pos||!node)return;
  const bounds=node.getBoundingClientRect();if(!bounds.height)return;
  resizing.current=true;
  el.scrollTop+=bounds.top-el.getBoundingClientRect().top+Math.round(pos.fraction*bounds.height);
 };
 useLayoutEffect(()=>{
  const el=scroll.current;if(!el)return;
  let w=el.clientWidth,h=el.clientHeight,settleTimer:number|undefined;
  const stageWidth=(cw:number,ch:number)=>cw>=ch?Math.min(cw,ch*520/900):cw;
  const stepResizeGlide=(now:number)=>{
   const rg=resizeGlideRef.current,canvas=canvasRef.current;
   if(!rg||!canvas||glideRef.current){resizeGlideRef.current=undefined;return;}
   const dt=Math.min(0.05,Math.max(0.001,(now-rg.lastTime)/1000));
   rg.lastTime=now;
   const alpha=1-Math.exp(-16*dt);
   rg.scale+=(1-rg.scale)*alpha;
   if(Math.abs(1-rg.scale)<0.0015){
    stopResizeGlide();
    resizing.current=false;
    followRef.current();
    return;
   }
   canvas.style.transform=`translate3d(0,0,0) scale(${rg.scale.toFixed(5)})`;
   rg.rafId=requestAnimationFrame(stepResizeGlide);
  };
  const observer=new ResizeObserver(()=>{
   if(glideRef.current)commitZoomGlideRef.current();
   const nw=el.clientWidth,nh=el.clientHeight;
   if(!nw||!nh||(nw===w&&nh===h))return;
   const prevW=w,prevH=h;
   w=nw;h=nh;
   reflowScrollOnly.current();
   window.clearTimeout(settleTimer);
   settleTimer=window.setTimeout(()=>{
    if(!resizeGlideRef.current){resizing.current=false;followRef.current();}
   },140);
   const canvas=canvasRef.current;
   const reducedMotion=typeof window.matchMedia==='function'&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
   const majorJump=Math.abs(nw-prevW)>64||(prevW<prevH)!==(nw<nh);
   if(!glideRef.current&&canvas&&majorJump&&!reducedMotion){
    const oldStageW=stageWidth(prevW,prevH),newStageW=stageWidth(nw,nh);
    let startScale=Math.min(1.5,Math.max(0.65,oldStageW/Math.max(1,newStageW)));
    if(Math.abs(startScale-1)<0.03)startScale=nw>prevW?0.94:1.06;
    if(resizeGlideRef.current?.rafId)cancelAnimationFrame(resizeGlideRef.current.rafId);
    const ox=canvas.clientWidth/2,oy=el.scrollTop+el.clientHeight/2;
    canvas.style.transformOrigin=`${ox.toFixed(1)}px ${oy.toFixed(1)}px`;
    canvas.style.willChange='transform';
    canvas.style.transform=`translate3d(0,0,0) scale(${startScale.toFixed(5)})`;
    resizeGlideRef.current={rafId:requestAnimationFrame(stepResizeGlide),lastTime:performance.now(),scale:startScale};
   }
  });
  observer.observe(el);
  return()=>{observer.disconnect();window.clearTimeout(settleTimer);stopResizeGlide();resizing.current=false;};
 },[stopResizeGlide]);
 const capture=()=>{if(!anchor.current){const pos=measure();if(pos)record(pos.at,pos.offset);}flush();};
 const refreshChapterHandles=useCallback((idx:number)=>{
  const existing=refreshingChaptersRef.current.get(idx);
  if(existing)return existing;
  const task=(async()=>{
   const target=s.chapters[idx];
   const resolved=await api.resolve(s.seed);
   const detail=await api.details(resolved.mangaHandle,{fast:true});
   const matched=detail.chapters.find(ch=>target?.id&&ch.id===target.id)
    ??(target?.number!==undefined?detail.chapters.find(ch=>ch.number===target.number):undefined)
    ??detail.chapters[idx];
   if(!matched?.chapterHandle)throw Error('stale_bridge_handle');
   const oldHandle=freshChapterHandlesRef.current.get(idx)??target?.chapterHandle;
   api.invalidatePages(oldHandle);
   api.invalidatePages(matched.chapterHandle);
   clearPrewarmedPageBinaries();
   freshChapterHandlesRef.current.set(idx,matched.chapterHandle);
   const freshPages=await api.pages(matched.chapterHandle);
   if(alive.current){
    setSegments(items=>items.map(item=>{
     if(item.chapterIndex!==idx)return item;
     for(const p0 of item.pages)prefetched.current.delete(p0.pageHandle);
     return {...item,chapter:{...item.chapter,chapterHandle:matched.chapterHandle},pages:freshPages,loading:false,error:undefined};
    }));
   }
   return {chapterHandle:matched.chapterHandle,pages:freshPages};
  })();
  refreshingChaptersRef.current.set(idx,task);
  return task.finally(()=>{if(refreshingChaptersRef.current.get(idx)===task)refreshingChaptersRef.current.delete(idx);});
 },[s.seed,s.chapters]);
 const recoverPageHandle=useCallback(async(idx:number,pageIndex:number,pageId:string)=>{
  const {pages:freshPages}=await refreshChapterHandles(idx);
  return (freshPages.find(item=>item.id===pageId)??freshPages[pageIndex])?.pageHandle;
 },[refreshChapterHandles]);
 const load=(seg:Segment,initial=false)=>{
  const n=seg.chapterIndex;if(pending.current.has(n))return;
  pending.current.add(n);
  setSegments(items=>items.some(x=>x.chapterIndex===n)?items.map(x=>x.chapterIndex===n?{...x,loading:true,error:undefined}:x):[...items,seg]);
  const chHandle=freshChapterHandlesRef.current.get(n)??seg.chapter.chapterHandle;
  const applyPages=(list:PageItem[])=>{
   if(!alive.current)return;
   if(!list.length)throw Error(tr('reader.noPagesError'));
   const startPage=initial?Math.min(Math.max(0,Math.trunc(s.initialPage)),list.length-1):0;
   queuePrefetch(list.slice(startPage,startPage+Math.max(6,t.reader_preload_pages+2)).map(x=>x.pageHandle));
   if(initial){setCursor({segment:0,page:startPage});if(web&&(startPage||s.initialScroll>0))anchor.current={segment:0,page:startPage,offset:Math.max(0,s.initialScroll)};}
   setSegments(items=>items.map(x=>x.chapterIndex===n?{...x,loading:false,pages:list,error:undefined}:x));
  };
  void api.pages(chHandle).then(applyPages,async e=>{
   if(!alive.current)return;
   if(isStaleBridgeHandleError(e)){
    try{
     const {pages:recovered}=await refreshChapterHandles(n);
     applyPages(recovered);
     return;
    }catch(e2){e=e2;}
   }
   if(alive.current)setSegments(items=>items.map(x=>x.chapterIndex===n?{...x,loading:false,error:String(e)}:x));
  }).finally(()=>pending.current.delete(n));
 };
 useEffect(()=>{
  prefetched.current.clear();blankHandles.current.clear();alive.current=true;
  const hydrated=initialHydrationRef.current;
  if(hydrated&&hydrated.sessionId===s.sessionId){
   initialHydrationRef.current=null;
   queuePrefetch(hydrated.pages.slice(hydrated.startPage,hydrated.startPage+Math.max(6,t.reader_preload_pages+2)).map(x=>x.pageHandle));
  }else{
   load(makeSegment(s.chapterIndex),true);
  }
  return()=>{alive.current=false;clearTimeout(settle.current);flushRef.current();};
 },[s]);
 useEffect(()=>{
  const seg=segments[cursor.segment];if(!seg||!seg.pages.length)return;
  const ahead=Math.max(6,t.reader_preload_pages+2);
  const batch=seg.pages.slice(cursor.page+1,cursor.page+1+ahead).map(x=>x.pageHandle);
  const nextSeg=segments[cursor.segment+1];
  if(nextSeg&&nextSeg.pages.length&&cursor.page+4>=seg.pages.length){
   batch.push(...nextSeg.pages.slice(0,4).map(x=>x.pageHandle));
  }
  queuePrefetch(batch);
 },[cursor.segment,cursor.page,segments,t.reader_preload_pages]);
 useLayoutEffect(()=>{restore();},[segments,web]);
 useEffect(()=>{
  const node=tail.current,root=scroll.current,n=last.chapterIndex+1;
  if(!web||!t.reader_infinite_scroll||!node||!root||last.loading||last.error||!last.pages.length||n>=s.chapters.length)return;
  const observer=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting))load(makeSegment(n));},{root,rootMargin:'0px 0px 900px 0px'});
  observer.observe(node);return()=>observer.disconnect();
 },[web,t.reader_infinite_scroll,last,s]);
 const onRendered=(at:Cursor,page:PageItem)=>{
  loaded.current.add(page.pageHandle);
  if(anchor.current){restore();return;}
   const drag=scrubbing.current;if(drag){seek(drag.ratio,drag.segment);return;}
   if(web){const g=geometry(cursor.segment);if(g)setProgress(calcWebtoonChapterProgress(g.el.scrollTop,g.top,g.height,g.viewport));}
  if(sameCursor(at,cursor)){const pos=measure();if(pos){if(web&&!resizing.current)viewPos.current={at:pos.at,fraction:pos.fraction};record(pos.at,pos.offset);}}
   completeIfLast(cursor);
 };
 const goto=(i:number)=>{
  if(!hasPages)return;
  stopRestore();const at={segment:cursor.segment,page:Math.max(0,Math.min(pages.length-1,i))};
  setCursor(at);
  if(web){const el=scroll.current,node=pageNode(at);if(el&&node){el.scrollTop+=node.getBoundingClientRect().top-el.getBoundingClientRect().top;follow();}}
  else{scroll.current?.scrollTo(0,0);record(at,0);completeIfLast(at);}
 };
 const dismissGuide=useCallback(()=>{setGuideOpen(false);if(!t.reader_guide_seen)onUpdateSettingsRef.current({reader_guide_seen:true});},[t.reader_guide_seen]);
 const back=()=>{if(sheet){S('');return;}capture();p.onClose();};
 useBackHandler(guideOpen,96,dismissGuide);
 useBackHandler(!!sheet||box,90,()=>{if(sheet)S('');else B(false);});
 useBackHandler(true,80,()=>{back();});
 const change=(n:number)=>{if(n<0||n>=s.chapters.length||n===chapterIndex)return;capture();p.onChangeChapter(n,0);};
 const turn=(d:number)=>{eligibleCompletion.current=true;goto(index+d*(double?2:1));};
 const tap=(x:number)=>{if(web||!t.reader_tap_zones||(x>=.3&&x<=.7))H(v=>!v);else turn((x<.3?-1:1)*(t.reader_mode==='RTL'?-1:1));};
 const bookmark=()=>{const page=pages[index];if(page&&!busy)void p.onToggleBookmark(c.id,index,page.id,percent,measure()?.offset??0).catch(e=>p.onNotify(String(e)));};
 const fullscreen=()=>void api.toggleWindowFullscreen().catch(e=>p.onNotify(String(e)));
 const openChapters=()=>{Q('');S(sheet==='chapters'?'':'chapters');};
 const openSettings=()=>{stopSeek();S(sheet==='settings'?'':'settings');};
 const fitIndex=fitOptions.findIndex(([mode])=>mode===t.reader_fit);
 const cycleFit=()=>readerUpdate({reader_fit:fitOptions[(fitIndex+1)%fitOptions.length][0],reader_zoom:100});
 const readerUpdate=(patch:Partial<ReaderSettings>)=>{
  if(glideRef.current&&(patch.reader_zoom!==undefined||patch.reader_mode)){
   cancelAnimationFrame(glideRef.current.rafId);clearTimeout(glideRef.current.commitTimer);glideRef.current=undefined;
   if(canvasRef.current){canvasRef.current.style.transform='';canvasRef.current.style.willChange='';}
  }
  if(patch.reader_zoom!==undefined){
   clearTimeout(zoomSaveTimer.current);zoomSaveTimer.current=undefined;pendingZoom.current=undefined;
   const next=clampReaderZoom(patch.reader_zoom);
   liveZoomRef.current=next;setLiveZoom(next);
   if(readerRef.current)readerRef.current.style.setProperty('--reader-zoom',String(next/100));
   patch={...patch,reader_zoom:next};
  }
  if(patch.reader_mode&&patch.reader_mode!==t.reader_mode){stopRestore();if(patch.reader_mode==='WEBTOON')anchor.current={...cursor,offset:0};else scroll.current?.scrollTo(0,0);}
  p.onUpdateSettings(patch);
 };
 const flushZoom=useCallback(()=>{
  clearTimeout(zoomSaveTimer.current);zoomSaveTimer.current=undefined;
  const z=pendingZoom.current;if(z===undefined)return;
  pendingZoom.current=undefined;
  onUpdateSettingsRef.current({reader_zoom:z});
 },[]);
 useEffect(()=>{
  const next=clampReaderZoom(t.reader_zoom);
  if(pendingZoom.current===undefined&&!glideRef.current){liveZoomRef.current=next;setLiveZoom(next);}
 },[t.reader_zoom]);
 useEffect(()=>()=>{
  clearTimeout(zoomBadgeTimer.current);
  stopResizeGlide();
  const g=glideRef.current;
  if(g){
   cancelAnimationFrame(g.rafId);clearTimeout(g.commitTimer);glideRef.current=undefined;
   pendingZoom.current=clampReaderZoom(g.targetZoom);
  }
  flushZoom();
 },[flushZoom,stopResizeGlide]);
 const commitZoomGlide=useCallback((immediatePersist?:boolean)=>{
  const g=glideRef.current;if(!g)return;
  if(g.rafId)cancelAnimationFrame(g.rafId);
  clearTimeout(g.commitTimer);
  glideRef.current=undefined;
  const persistNow=immediatePersist??g.immediatePersist;
  const el=scroll.current,root=readerRef.current,canvas=canvasRef.current;
  const finalZoom=clampReaderZoom(g.currentZoom);
  const finalScreenX=g.viewportLeft-g.scrollLeft+g.lastTx+g.px*g.lastScale;
  const finalScreenY=g.viewportTop-g.scrollTop+g.lastTy+g.py*g.lastScale;
  if(canvas){canvas.style.transform='';canvas.style.willChange='';}
  if(root)root.style.setProperty('--reader-zoom',String(finalZoom/100));
  if(el){
   el.classList.toggle('zoom-fit',finalZoom<=100);
   el.classList.toggle('is-zoomed',finalZoom>100);
   if(g.anchor?.element.isConnected){
    const afterRect=g.anchor.element.getBoundingClientRect();
    const dx=(afterRect.left+g.anchor.u*afterRect.width)-finalScreenX;
    const dy=(afterRect.top+g.anchor.v*afterRect.height)-finalScreenY;
    if(dx)el.scrollLeft+=dx;
    if(dy)el.scrollTop+=dy;
   }
   followRef.current();
  }
  liveZoomRef.current=finalZoom;
  setLiveZoom(finalZoom);
  setZoomBadgeVisible(true);
  if(zoomPillRef.current){
   zoomPillRef.current.textContent=`${finalZoom}%`;
   zoomPillRef.current.dataset.visible='true';
  }
  clearTimeout(zoomBadgeTimer.current);
  zoomBadgeTimer.current=setTimeout(()=>setZoomBadgeVisible(false),950);
  clearTimeout(zoomSaveTimer.current);
  if(persistNow){
   pendingZoom.current=undefined;
   onUpdateSettingsRef.current({reader_zoom:finalZoom});
  }else{
   pendingZoom.current=finalZoom;
   zoomSaveTimer.current=setTimeout(flushZoom,220);
  }
 },[flushZoom]);
 const commitZoomGlideRef=useRef(commitZoomGlide);commitZoomGlideRef.current=commitZoomGlide;
 const stepZoomGlide=useCallback((now:number)=>{
  const g=glideRef.current,canvas=canvasRef.current;
  if(!g||!canvas){if(g)glideRef.current=undefined;return;}
  const dt=Math.min(0.05,Math.max(0.001,(now-g.lastTime)/1000));
  g.lastTime=now;
  const alpha=1-Math.exp(-dt*g.lambda);
  const centerX=g.viewportLeft+g.viewportW/2;
  const centerY=g.viewportTop+g.viewportH/2;
  const endScale=g.targetZoom/g.committedZoom;
  const endState=computeZoomCanvasTransform({
   viewportLeft:g.viewportLeft,viewportTop:g.viewportTop,viewportW:g.viewportW,viewportH:g.viewportH,
   scrollLeft:g.scrollLeft,scrollTop:g.scrollTop,
   contentLeft:g.contentLeft,contentTop:g.contentTop,contentW:g.contentW,contentH:g.contentH,
   px:g.px,py:g.py,scale:endScale,goalScreenX:centerX,goalScreenY:centerY,
  });
  g.currentZoom=Math.exp(Math.log(g.currentZoom)+(Math.log(g.targetZoom)-Math.log(g.currentZoom))*alpha);
  g.curScreenX+=(endState.landedX-g.curScreenX)*alpha;
  g.curScreenY+=(endState.landedY-g.curScreenY)*alpha;
  const settled=Math.abs(g.targetZoom-g.currentZoom)<0.08&&Math.hypot(endState.landedX-g.curScreenX,endState.landedY-g.curScreenY)<0.45;
  if(settled){
   g.currentZoom=g.targetZoom;
   g.curScreenX=endState.landedX;
   g.curScreenY=endState.landedY;
   g.lastTx=endState.tx;
   g.lastTy=endState.ty;
   g.lastScale=endScale;
   g.rafId=0;
   canvas.style.transform=`translate3d(${endState.tx.toFixed(3)}px,${endState.ty.toFixed(3)}px,0) scale(${endScale.toFixed(6)})`;
   if(zoomPillRef.current){
    zoomPillRef.current.textContent=`${Math.round(g.targetZoom)}%`;
    zoomPillRef.current.dataset.visible='true';
   }
   clearTimeout(g.commitTimer);
   g.commitTimer=setTimeout(()=>commitZoomGlideRef.current(g.immediatePersist),g.immediatePersist?120:420);
   return;
  }
  const scale=g.currentZoom/g.committedZoom;
  const frame=computeZoomCanvasTransform({
   viewportLeft:g.viewportLeft,viewportTop:g.viewportTop,viewportW:g.viewportW,viewportH:g.viewportH,
   scrollLeft:g.scrollLeft,scrollTop:g.scrollTop,
   contentLeft:g.contentLeft,contentTop:g.contentTop,contentW:g.contentW,contentH:g.contentH,
   px:g.px,py:g.py,scale,goalScreenX:g.curScreenX,goalScreenY:g.curScreenY,
  });
  g.lastTx=frame.tx;
  g.lastTy=frame.ty;
  g.lastScale=scale;
  canvas.style.transform=`translate3d(${frame.tx.toFixed(3)}px,${frame.ty.toFixed(3)}px,0) scale(${scale.toFixed(6)})`;
  if(zoomPillRef.current){
   zoomPillRef.current.textContent=`${Math.round(g.currentZoom)}%`;
   zoomPillRef.current.dataset.visible='true';
  }
  g.rafId=requestAnimationFrame(stepZoomGlideRef.current);
 },[]);
 const stepZoomGlideRef=useRef(stepZoomGlide);stepZoomGlideRef.current=stepZoomGlide;
 const applyAnchoredZoom=useCallback((rawZoom:number,clientX?:number,clientY?:number,immediatePersist=false,wheelDeltaAbs?:number)=>{
  stopResizeGlide();
  const el=scroll.current,canvas=canvasRef.current;
  const next=clampReaderZoomFloat(rawZoom);
  const activeGlide=glideRef.current;
  const baseZoom=activeGlide?activeGlide.targetZoom:liveZoomRef.current;
  if(Math.abs(next-baseZoom)<0.005&&!immediatePersist){
   setZoomBadgeVisible(true);
   if(zoomPillRef.current)zoomPillRef.current.dataset.visible='true';
   clearTimeout(zoomBadgeTimer.current);
   zoomBadgeTimer.current=setTimeout(()=>setZoomBadgeVisible(false),950);
   return;
  }
  eligibleCompletion.current=true;
  stopRestore();
  if(!el||!canvas)return;
  const isWheel=clientX!==undefined&&clientY!==undefined;
  const isTouchpadMicro=wheelDeltaAbs!==undefined&&wheelDeltaAbs>0&&wheelDeltaAbs<25;
  const lambda=isTouchpadMicro?28:12.5;
  const now=performance.now();
  if(activeGlide){
   clearTimeout(activeGlide.commitTimer);activeGlide.commitTimer=undefined;
   activeGlide.targetZoom=next;
   activeGlide.lambda=lambda;
   activeGlide.immediatePersist=activeGlide.immediatePersist||immediatePersist;
   const aimX=isWheel?clientX:activeGlide.viewportLeft+activeGlide.viewportW/2;
   const aimY=isWheel?clientY:activeGlide.viewportTop+activeGlide.viewportH/2;
   const lock=zoomLock.current;
   const samePointLock=isWheel&&!!lock&&lock.element.isConnected&&now-lock.at<1200&&Math.hypot(aimX-lock.rawX,aimY-lock.rawY)<6;
   if(!samePointLock){
    activeGlide.px=(aimX-(activeGlide.viewportLeft-activeGlide.scrollLeft+activeGlide.lastTx))/activeGlide.lastScale;
    activeGlide.py=(aimY-(activeGlide.viewportTop-activeGlide.scrollTop+activeGlide.lastTy))/activeGlide.lastScale;
    activeGlide.curScreenX=aimX;
    activeGlide.curScreenY=aimY;
    const page=findZoomAnchorPage(el,aimX,aimY);
    activeGlide.anchor=page?capturePageAnchor(page,page.getBoundingClientRect(),aimX,aimY):null;
   }
   if(isWheel&&activeGlide.anchor){
    zoomLock.current={element:activeGlide.anchor.element,u:activeGlide.anchor.u,v:activeGlide.anchor.v,rawX:clientX,rawY:clientY,at:now};
   }else if(!isWheel){
    zoomLock.current=undefined;
   }
   if(activeGlide.rafId===0){
    activeGlide.lastTime=now;
    activeGlide.rafId=requestAnimationFrame(stepZoomGlideRef.current);
   }
   return;
  }
  const viewportRect=el.getBoundingClientRect();
  const canvasRect=canvas.getBoundingClientRect();
  const scrollLeft=el.scrollLeft,scrollTop=el.scrollTop;
  const centerX=viewportRect.left+viewportRect.width/2;
  const centerY=viewportRect.top+viewportRect.height/2;
  const aimX=isWheel?clientX:centerX;
  const aimY=isWheel?clientY:centerY;
  const lock=zoomLock.current;
  const useLock=isWheel&&!!lock&&lock.element.isConnected&&now-lock.at<1200&&Math.hypot(clientX-lock.rawX,clientY-lock.rawY)<6;
  let anchorObj:{element:HTMLElement;u:number;v:number}|null=null;
  let screenX=aimX,screenY=aimY;
  let anchorPage:HTMLElement|null=null;
  if(useLock&&lock){
   anchorPage=lock.element;
   anchorObj={element:lock.element,u:lock.u,v:lock.v};
   const r=lock.element.getBoundingClientRect();
   screenX=r.left+lock.u*r.width;
   screenY=r.top+lock.v*r.height;
  }else{
   if(!isWheel)zoomLock.current=undefined;
   anchorPage=findZoomAnchorPage(el,aimX,aimY);
   if(anchorPage){
    const cap=capturePageAnchor(anchorPage,anchorPage.getBoundingClientRect(),aimX,aimY);
    if(cap)anchorObj={element:cap.element,u:cap.u,v:cap.v};
   }
  }
  const pageRect=anchorPage?.getBoundingClientRect();
  let contentLeft=pageRect?pageRect.left-canvasRect.left:0;
  let contentW=pageRect?pageRect.width:canvas.scrollWidth;
  let contentTop=web?0:(pageRect?pageRect.top-canvasRect.top:0);
  let contentH=web?canvas.scrollHeight:(pageRect?pageRect.height:canvas.scrollHeight);
  if(!web&&double&&anchorPage){
   const segPages=Array.from(anchorPage.closest('.reader-segment')?.querySelectorAll<HTMLElement>('.reader-page')??[]);
   if(segPages.length>1){
    const rects=segPages.map(n=>n.getBoundingClientRect()).filter(r=>r.width>0&&r.height>0);
    if(rects.length){
     const l=Math.min(...rects.map(r=>r.left)),r=Math.max(...rects.map(x=>x.right));
     const topR=Math.min(...rects.map(x=>x.top)),botR=Math.max(...rects.map(x=>x.bottom));
     contentLeft=l-canvasRect.left;contentW=r-l;
     contentTop=topR-canvasRect.top;contentH=botR-topR;
    }
   }
  }
  const committedZoom=liveZoomRef.current;
  const px=screenX-canvasRect.left;
  const py=screenY-canvasRect.top;
  if(isWheel&&anchorObj){
   zoomLock.current={element:anchorObj.element,u:anchorObj.u,v:anchorObj.v,rawX:clientX,rawY:clientY,at:now};
  }
  canvas.style.willChange='transform';
  glideRef.current={
   rafId:requestAnimationFrame(stepZoomGlideRef.current),
   lastTime:now,
   committedZoom,
   currentZoom:committedZoom,
   targetZoom:next,
   curScreenX:screenX,
   curScreenY:screenY,
   lambda,
   viewportLeft:viewportRect.left,
   viewportTop:viewportRect.top,
   viewportW:viewportRect.width,
   viewportH:viewportRect.height,
   scrollLeft,
   scrollTop,
   contentLeft,
   contentTop,
   contentW,
   contentH,
   px,
   py,
   anchor:anchorObj,
   immediatePersist,
   lastTx:0,
   lastTy:0,
   lastScale:1,
  };
 },[double,web]);
 useEffect(()=>{
  const root=readerRef.current;if(!root)return;
  const onWheel=(e:WheelEvent)=>{
   if(!e.ctrlKey&&!e.metaKey)return;
   e.preventDefault();
   if((e.target as Element|null)?.closest('.reader-sheet'))return;
   const base=glideRef.current?glideRef.current.targetZoom:liveZoomRef.current;
   const next=computeNextWheelZoomFloat(base,e.deltaY,e.deltaMode);
   applyAnchoredZoom(next,e.clientX,e.clientY,false,Math.abs(e.deltaY));
  };
  root.addEventListener('wheel',onWheel,{passive:false});
  return()=>root.removeEventListener('wheel',onWheel);
 },[applyAnchoredZoom]);
 const segmentsRef=useRef(segments);segmentsRef.current=segments;
 useEffect(()=>{
  let cancelled=false;let unlisten:(()=>void)|undefined;
  void listen('verify-completed',()=>{
   if(cancelled)return;
   segmentsRef.current.forEach((seg,j)=>{if(seg.error)load(seg,j===0);});
   R(x=>x+1);
  }).then(fn=>{if(cancelled)fn();else unlisten=fn;});
  return()=>{cancelled=true;unlisten?.();};
 },[]);
 useLayoutEffect(()=>{if(sheet==='chapters')currentRow.current?.scrollIntoView({block:'nearest'});},[sheet,chapterIndex,t.chapters_reverse]);
 useEffect(()=>{
  const key=(e:KeyboardEvent)=>{
   if(e.defaultPrevented||document.querySelector('[data-shortcut-recording="true"]'))return;
   if(guideOpen&&e.code==='Escape'){e.preventDefault();e.stopImmediatePropagation();dismissGuide();return;}
   if(e.code!=='Escape'&&e.target instanceof Element&&e.target.closest('input,select,textarea,[contenteditable]'))return;
   if((e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&(e.code==='Digit0'||e.code==='Numpad0')){
    e.preventDefault();e.stopImmediatePropagation();
    applyAnchoredZoom(100,undefined,undefined,true);
    return;
   }
   const combo=eventToCombo(e);if(!combo)return;
   const action=shortcutActions.find(a=>t.reader_shortcuts[a]===combo);
   if(!action){if(e.code==='Escape'&&sheet){e.stopImmediatePropagation();S('');}return;}
   if(e.repeat&&!['scrollDown','scrollUp','nextPage','prevPage','zoomIn','zoomOut'].includes(action))return;
   e.preventDefault();e.stopImmediatePropagation();
   const direction=t.reader_mode==='RTL'&&["ArrowLeft","ArrowRight"].includes(combo)?-1:1;
   const actions:Record<ShortcutAction,()=>void>={
    nextChapter:()=>change(chapterIndex+1),prevChapter:()=>change(chapterIndex-1),nextPage:()=>turn(direction),prevPage:()=>turn(-direction),
    scrollDown:()=>web?(eligibleCompletion.current=true,stopRestore(),scroll.current?.scrollBy(0,t.reader_scroll_step)):turn(1),
    scrollUp:()=>web?(stopRestore(),scroll.current?.scrollBy(0,-t.reader_scroll_step)):turn(-1),
    toggleHud:()=>H(x=>!x),toggleChapters:openChapters,toggleSettings:openSettings,toggleBookmark:bookmark,toggleFullscreen:fullscreen,
    toggleErase:()=>B(x=>!x),zoomIn:()=>applyAnchoredZoom((glideRef.current?glideRef.current.targetZoom:liveZoomRef.current)+10),zoomOut:()=>applyAnchoredZoom((glideRef.current?glideRef.current.targetZoom:liveZoomRef.current)-10),
    fitToggle:cycleFit,back,
   };
   actions[action]();
  };
  window.addEventListener('keydown',key,true);return()=>window.removeEventListener('keydown',key,true);
 });
 const refresh=()=>R(x=>x+1);
 const erase=async(chapterIdx:number,pageIdx:number,page:PageItem,activeHandle:string,region:Region)=>{
  U(true);
  try{
   let handle=activeHandle;
   let remembered:{rule:Record<string,unknown>};
   try{
    remembered=await api.remember(handle,region,s.manga.title);
   }catch(err){
    if(!isStaleBridgeHandleError(err))throw err;
    const recovered=await recoverPageHandle(chapterIdx,pageIdx,page.id);
    if(!recovered)throw err;
    handle=recovered;
    remembered=await api.remember(handle,region,s.manga.title);
   }
   const id=await api.addHiddenImage(remembered.rule);
   const undo={label:tr('toast.undo'),run:async()=>{await api.deleteHiddenImage(id);await api.syncErase();refresh();}};
   try{await api.syncErase();refresh();p.onNotify(tr('reader.erasedToast'),undo);}catch(e){p.onNotify(tr('reader.savedSyncFailed',{error:String(e)}),undo);}
   B(false);
  }finally{U(false);}
 };
 const bases=segments.map((_,i)=>segments.slice(0,i).reduce((total,x)=>total+x.pages.length,0));
 const activeFlat=bases[cursor.segment]+index;
 const nearNext=web&&t.reader_infinite_scroll&&cursor.segment===segments.length-1&&index>=pages.length-3;
 useEffect(()=>{if(nearNext&&last.pages.length&&!last.loading&&!last.error&&last.chapterIndex+1<s.chapters.length)load(makeSegment(last.chapterIndex+1));},[nearNext,last,s]);
 const query=chapterQuery.normalize('NFKC').trim().toLocaleLowerCase(lang);
 const chapterRows=(t.chapters_reverse?s.chapters.map((ch,i)=>({ch,i})).reverse():s.chapters.map((ch,i)=>({ch,i})))
  .filter(({ch})=>[chTitle(ch),ch.number,ch.scanlator,ch.branch].join(' ').toLocaleLowerCase(lang).includes(query));
 const marked=new Set([...p.bookmarkedKeys].map(key=>key.split(':')[0]));
 const chapterStatuses=getChapterStatusMap(s.chapters,c.id,new Set([...p.readChapterIds,...completed.current]),t.track_history&&!s.incognito?c.id:'');
 const displayRatio=draft??(web?progress:pages.length>1?index/(pages.length-1):0);
 const hudButton=(label:string,Icon:typeof ArrowLeft,click:()=>void,action?:ShortcutAction,disabled=false,pressed?:boolean)=>{
  const combo=action?t.reader_shortcuts[action]:'';
  return <button type="button" className="icon-button" aria-label={label} title={combo?`${label} (${formatShortcut(combo,tr('shortcuts.unassigned'))})`:label} disabled={disabled} aria-pressed={pressed} onClick={click}><Icon size={19} aria-hidden="true"/></button>;
 };
 const canPan=liveZoom>100&&!box;
 const endPan=(e:PointerEvent<HTMLDivElement>,cancel=false)=>{
  const pan=panState.current;if(!pan||pan.pointerId!==e.pointerId)return;
  panState.current=undefined;
  delete e.currentTarget.dataset.panning;
  try{if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}catch{}
  if(!cancel&&!pan.moved&&pan.button===0&&pan.onPageArt){
   const b=e.currentTarget.getBoundingClientRect();
   tap((e.clientX-b.left)/b.width);
  }
 };
 const hasFilter=t.reader_brightness!==100||t.reader_contrast!==100||t.reader_invert||t.reader_grayscale;
 const fitMode=fitOptions[fitIndex]?.[0]??fitOptions[0][0];
 const fitLabel=tr(fitMode==='width'?'reader.fitWidth':fitMode==='height'?'reader.fitHeight':fitMode==='original'?'reader.fitOriginal':'reader.fitContain');
 const styles={'--reader-zoom':liveZoom/100,...(t.reader_max_width?{'--reader-limit':`${t.reader_max_width}px`}:{}),
  '--reader-gap':`${t.reader_gaps?t.reader_gap_size:0}px`,'--reader-filter':hasFilter?`brightness(${t.reader_brightness/100}) contrast(${t.reader_contrast/100}) invert(${+t.reader_invert}) grayscale(${+t.reader_grayscale})`:'none'} as React.CSSProperties;
 return <section ref={readerRef} className="reader" data-accent={t.accent_preset} style={styles} aria-label={tr('reader.ariaLabel')}>
  <div className={`reader-stage reader-${t.reader_bg}`}>
   <header className="reader-hud top toolbar" data-visible={visible?'true':'false'} inert={!visible||undefined} aria-hidden={!visible||undefined}>
    {hudButton(tr('common.back'),ArrowLeft,back,'back')}
    <strong className="reader-title" title={s.manga.title}>{s.incognito?tr('reader.incognitoPrefix'):''}{chTitle(c)} · {s.manga.title}</strong>
    {hudButton(tr('reader.eraseAction'),Eraser,()=>B(x=>!x),'toggleErase',false,box)}
    {hudButton(tr('reader.cycleFitTitle',{fit:fitLabel}),Scan,cycleFit,'fitToggle')}
    {hudButton(tr('tab.settings'),SlidersHorizontal,openSettings,'toggleSettings',false,sheet==='settings')}
   </header>
   <footer className="reader-hud bottom toolbar" data-visible={visible?'true':'false'} inert={!visible||undefined} aria-hidden={!visible||undefined}>
    {hudButton(tr('reader.prevChapter'),SkipBack,()=>change(chapterIndex-1),'prevChapter',!chapterIndex)}
    <div className="reader-scrubber-wrap"
     onPointerDown={e=>{
      if(!hasPages||e.button!==0||!e.isPrimary)return;
      e.preventDefault();e.stopPropagation();stopRestore();scrubberInput.current?.focus({preventScroll:true});
      try{e.currentTarget.setPointerCapture(e.pointerId);}catch{/* The pointer may have already been released. */}
      scrubbing.current={segment:cursor.segment,ratio:displayRatio,pointerId:e.pointerId};moveScrub(e);
     }}
     onPointerMove={moveScrub} onPointerUp={e=>{moveScrub(e);endScrub(e.pointerId);}} onPointerCancel={e=>endScrub(e.pointerId)} onLostPointerCapture={e=>endScrub(e.pointerId)} onClick={e=>e.stopPropagation()}>
     <input ref={scrubberInput} className="reader-scrubber" type="range" aria-label={tr('reader.scrubberAria')} aria-valuetext={formatPercent3(displayRatio)} min={0} max={100000} step={1}
      value={Math.round(displayRatio*100000)} disabled={!hasPages}
      onChange={e=>{if(scrubbing.current)return;stopRestore();finishSeek(e.target.valueAsNumber/100000,cursor.segment);}}/>
    </div>
    <span className="reader-percent" title={tr('reader.percentTitle')}>{formatPercent3(displayRatio)}</span>
    {hudButton(tr('reader.nextChapter'),SkipForward,()=>change(chapterIndex+1),'nextChapter',chapterIndex+1>=s.chapters.length)}
     {hudButton(tr('detail.chapters'),List,openChapters,'toggleChapters',false,sheet==='chapters')}
   </footer>
  <div ref={scroll} className={`reader-scroll ${web?'webtoon':'paged'} ${t.reader_gaps?'gaps':''} ${liveZoom<=100?'zoom-fit':'is-zoomed'}`}
   onWheel={e=>{if(!e.ctrlKey&&!e.metaKey){if(glideRef.current)commitZoomGlideRef.current();zoomLock.current=undefined;}eligibleCompletion.current=true;stopRestore();}} onTouchStart={()=>{eligibleCompletion.current=true;stopRestore();}}
   onPointerDown={e=>{
    if(glideRef.current)commitZoomGlideRef.current();
    zoomLock.current=undefined;
    stopRestore();
    downPoint.current={x:e.clientX,y:e.clientY};
    if((e.target as Element).closest('button,input,select,a,.erase-confirm'))return;
    if(e.button===1||(e.button===0&&liveZoomRef.current>100&&!box)){
     if(e.button===1)e.preventDefault();
     panState.current={pointerId:e.pointerId,startX:e.clientX,startY:e.clientY,scrollLeft:e.currentTarget.scrollLeft,scrollTop:e.currentTarget.scrollTop,moved:false,onPageArt:!!(e.target as Element).closest('.page-art'),button:e.button};
     try{e.currentTarget.setPointerCapture(e.pointerId);}catch{}
    }
   }}
   onPointerMove={e=>{
    const lock=zoomLock.current;
    if(lock&&Math.hypot(e.clientX-lock.rawX,e.clientY-lock.rawY)>=6){
     zoomLock.current=undefined;
    }
    const pan=panState.current;if(!pan||pan.pointerId!==e.pointerId)return;
    const dx=e.clientX-pan.startX,dy=e.clientY-pan.startY;
    if(!pan.moved&&Math.hypot(dx,dy)>=5){pan.moved=true;e.currentTarget.dataset.panning='true';eligibleCompletion.current=true;}
    if(pan.moved){e.currentTarget.scrollLeft=pan.scrollLeft-dx;e.currentTarget.scrollTop=pan.scrollTop-dy;}
   }}
   onPointerUp={e=>endPan(e)} onPointerCancel={e=>endPan(e,true)} onLostPointerCapture={e=>endPan(e,true)}
   onScroll={()=>{if(!web)return;const target=anchor.current,el=scroll.current;if(target&&el){if(target.top===undefined||Math.abs(el.scrollTop-target.top)<=4)return;stopRestore();}follow();}}
   onClick={e=>{const start=downPoint.current;downPoint.current=undefined;if(box||(e.target as Element).closest('.page-art,button,input,select,a,.erase-confirm,.chapter-divider')||start&&Math.hypot(e.clientX-start.x,e.clientY-start.y)>=8)return;const b=e.currentTarget.getBoundingClientRect();tap((e.clientX-b.left)/b.width);}}>
   <div ref={canvasRef} className="reader-zoom-canvas">
   {segments.map((seg,j)=>(web||j===cursor.segment)&&<div key={seg.chapterIndex} className="reader-segment" data-reader-segment={j}>
    {j>0&&web&&<div className="chapter-divider">{chTitle(seg.chapter)}</div>}
    {seg.loading?<p className="reader-end" role="status">{j===0?tr('reader.loadingFirstPage'):tr('reader.loadingNextChapter')}</p>:seg.error?<p className="reader-end" role="alert">{seg.error} <button onClick={()=>load(seg,j===0)}>{tr('common.retry')}</button>{isVerificationError(seg.error)&&<VerifyHandoffButton url={s.manga.publicUrl||s.seed.publicUrl} source={s.seed.source}/>}</p>:seg.pages.map((page,i)=>{
     if(!(web||i===index||(double&&i===index+1)))return null;
     const flat=bases[j]+i,delta=flat-activeFlat;
     const mountBefore=8,mountAfter=Math.max(12,t.reader_preload_pages+6);
     const shouldMount=!web||(delta>=-mountBefore&&delta<=mountAfter)||(j===cursor.segment&&i===index);
     if(!shouldMount){
      if(blankHandles.current.has(page.pageHandle)){
       return <div key={page.pageHandle} className="reader-page is-blank" data-seg={j} data-page={i} data-blank="true"/>;
      }
      const dims=dimensionsCacheRef.current.get(page.pageHandle);
      return <div key={page.pageHandle} className={`reader-page fit-${t.reader_fit}`} data-seg={j} data-page={i} data-active="false" style={dims?{'--image-ratio':dims.width/dims.height,'--intrinsic':`${dims.width}px`,'--image-aspect':`${dims.width}/${dims.height}`} as React.CSSProperties:undefined}><div className="page-placeholder"/></div>;
     }
     return <ReaderPage key={`${seg.chapterIndex}:${page.id}:${i}`} page={page} source={s.seed.source} sourcePageUrl={s.manga.publicUrl||s.seed.publicUrl} segment={j} index={i} active={delta>=-3&&(delta<=t.reader_preload_pages||double&&i===index+1)} priority={Math.abs(delta)+(flat<activeFlat?10:0)} loadPage={scheduler.run} revision={revision} settings={t} box={box} busy={busy} double={double} web={web} canPan={canPan} initialBlank={blankHandles.current.has(page.pageHandle)} cachedDimensions={dimensionsCacheRef.current.get(page.pageHandle)} onDimensions={onPageDimensions} onRecoverStaleHandle={()=>recoverPageHandle(seg.chapterIndex,i,page.id)} onLoad={()=>onRendered({segment:j,page:i},page)} onBlank={node=>onBlankPage(page,node)} onErase={(r,h)=>erase(seg.chapterIndex,i,page,h,r)} onTap={tap}/>;
    })}
   </div>)}
   {web&&last.pages.length>0&&last.chapterIndex+1===s.chapters.length&&<p className="reader-end">{tr('reader.endOfChapters')}</p>}
   {web&&<div className="reader-next-sentinel" ref={tail} aria-hidden="true"/>}
   </div>
  </div>
  <button ref={zoomPillRef} type="button" className="reader-zoom-pill" data-visible={zoomBadgeVisible||(hud&&liveZoom!==100)} aria-label={tr('reader.resetZoomAria')} title={tr('reader.resetZoomTitle')} onClick={()=>applyAnchoredZoom(100,undefined,undefined,true)}>{liveZoom}%</button>
  {sheet&&<section className="reader-sheet" aria-label={sheet==='settings'?tr('settings.reader'):tr('detail.chapters')}>
   <div className="toolbar reader-sheet-header"><h2>{sheet==='settings'?tr('settings.reader'):tr('detail.chapters')}</h2>{hudButton(tr('common.close'),X,()=>S(''))}</div>
   {sheet==='chapters'?<>
    <div className="toolbar chapter-search"><Search aria-hidden="true" size={17}/><input type="search" placeholder={tr('reader.searchChapter')} aria-label={tr('reader.searchChapter')} value={chapterQuery} onChange={e=>Q(e.target.value)}/>
     {hudButton(tr('reader.reverseOrder'),ArrowUpDown,()=>readerUpdate({chapters_reverse:!t.chapters_reverse}),undefined,false,t.chapters_reverse)}</div>
    <p className="muted chapter-count">{tr('reader.chaptersCountOf',{shown:chapterRows.length,total:s.chapters.length})}</p>
    <div className="chapter-list reader-chapter-list">{chapterRows.map(({ch,i})=>{const status=chapterStatuses.get(ch.id);return <button data-read-status={status} key={ch.chapterHandle} ref={i===chapterIndex?currentRow:undefined} aria-current={i===chapterIndex?'page':undefined} onClick={()=>i===chapterIndex?S(''):change(i)}>
      <span className="chapter-copy"><strong>{chTitle(ch)}</strong><small>{[ch.number!=null?`#${ch.number}`:'',ch.uploadDate?readerDateFmt.format(ch.uploadDate):'',ch.scanlator||ch.branch].filter(Boolean).join(' · ')}</small></span>
      <span className="chapter-badges">{marked.has(ch.id)&&<Bookmark size={16} aria-label={tr('reader.bookmarkedAria')}/>}{status==='read'&&<Check className="chapter-read-icon" aria-label={tr('reader.readAria')}/>}{status==='current'&&<span className="chapter-dot" aria-label={tr('reader.readingAria')}/>}</span></button>;})}</div>
   </>:<>
    <div className="reader-pref-tabs" aria-label={tr('reader.prefTabsAria')}>{([['display',tr('settings.readerDisplay')],['reading',tr('settings.readerReading')],['shortcuts',tr('settings.shortcuts')]] as const).map(([id,label])=><button key={id} aria-pressed={edition===id} onClick={()=>E(id)}>{label}</button>)}</div>
    <div className="reader-sheet-content">{edition==='shortcuts'?<ShortcutEditor shortcuts={t.reader_shortcuts} onChange={reader_shortcuts=>readerUpdate({reader_shortcuts})}/>:<><ReaderPreferences section={edition} settings={t} onChange={readerUpdate}/><button type="button" className="reader-guide-reopen-btn" onClick={()=>{S('');setGuideOpen(true);}}><HelpCircle size={16} aria-hidden="true"/>{tr('reader.openGuide')}</button></>}</div>
   </>}
  </section>}
  {guideOpen&&<div className="reader-guide-backdrop" onClick={dismissGuide}>
   <div className="reader-guide-card" role="dialog" aria-modal="true" aria-labelledby="reader-guide-title" onClick={e=>e.stopPropagation()}>
    <div className="reader-guide-head">
     <div>
      <h2 id="reader-guide-title">{tr('reader.guideTitle')}</h2>
      <p>{tr('reader.guideSubtitle')}</p>
     </div>
     {hudButton(tr('common.close'),X,dismissGuide)}
    </div>
    <div className="reader-guide-list">
     <div className="reader-guide-item">
      <div className="reader-guide-icon" aria-hidden="true"><Eraser size={20}/></div>
      <div className="reader-guide-copy">
       <strong>{tr('reader.guideWipeTitle')}</strong>
       <p>{tr('reader.guideWipeDesc')}</p>
      </div>
     </div>
     <div className="reader-guide-item">
      <div className="reader-guide-icon" aria-hidden="true"><ZoomIn size={20}/></div>
      <div className="reader-guide-copy">
       <strong>{tr('reader.guideZoomTitle')}</strong>
       <p>{tr('reader.guideZoomDesc')}</p>
       <div className="reader-guide-keys"><kbd className="reader-guide-kbd">Ctrl</kbd><span>+</span><kbd className="reader-guide-kbd">Wheel</kbd><kbd className="reader-guide-kbd">Ctrl + 0</kbd></div>
      </div>
     </div>
     <div className="reader-guide-item">
      <div className="reader-guide-icon" aria-hidden="true"><Monitor size={20}/></div>
      <div className="reader-guide-copy">
       <strong>{tr('reader.guideF11Title')}</strong>
       <p>{tr('reader.guideF11Desc')}</p>
       <div className="reader-guide-keys"><kbd className="reader-guide-kbd">F11</kbd></div>
      </div>
     </div>
    </div>
    <div className="reader-guide-foot">
     <button type="button" className="primary" onClick={dismissGuide}>{tr('reader.guideDismiss')}</button>
    </div>
   </div>
  </div>}
  </div>
 </section>;
}

const ReaderPage=memo(function ReaderPage({page,source,sourcePageUrl,segment,index,active,priority,loadPage,revision,settings,box,busy,double,web,canPan,initialBlank,cachedDimensions,onDimensions,onRecoverStaleHandle,onLoad,onBlank,onErase,onTap}:{page:PageItem;source?:string;sourcePageUrl?:string;segment:number;index:number;active:boolean;priority:number;loadPage:PageLoader;revision:number;settings:ReaderSettings;box:boolean;busy:boolean;double:boolean;web:boolean;canPan:boolean;initialBlank:boolean;cachedDimensions?:{width:number;height:number};onDimensions:(pageHandle:string,width:number,height:number)=>void;onRecoverStaleHandle:()=>Promise<string|undefined>;onLoad:()=>void;onBlank:(node:HTMLElement|null)=>void;onErase:(r:Region,pageHandle:string)=>Promise<void>;onTap:(x:number)=>void}){
 const {t:tr}=useI18n();
 const consumedPrewarmRef=useRef(false);
 const activeHandleRef=useRef(page.pageHandle);
 activeHandleRef.current=page.pageHandle;
 const loadedStateRef=useRef<{id:string;peek:boolean;revision:number;retry:number}|null>(null);
 const [data,D]=useState<PageImagePayload|undefined>(()=>{
  if(!active||initialBlank)return undefined;
  const hit=takePrewarmedPageBinary(page.pageHandle,true);
  if(hit)consumedPrewarmRef.current=true;
  return hit;
 });
 const [peek,P]=useState(false),[blank,setBlank]=useState(initialBlank),[failure,F]=useState(''),[retry,R]=useState(0),[selection,S]=useState<Region>(),[preview,V]=useState<Region>(),[trail,T]=useState('');
 const [dimensions,G]=useState<{width:number;height:number}|undefined>(()=>data?.width&&data.height&&data.status!=='hidden'?{width:data.width,height:data.height}:cachedDimensions);
 const img=useRef<HTMLImageElement>(null),det=useRef(new EraseGestureDetector()),pointer=useRef<number|null>(null),token=useRef(0);
 const priorityRef=useRef(priority);priorityRef.current=priority;
 const recoverRef=useRef(onRecoverStaleHandle);recoverRef.current=onRecoverStaleHandle;
 useBackHandler(!!selection,95,()=>{S(undefined);});
 useEffect(()=>{
  if(!active||(blank&&!peek)){consumedPrewarmRef.current=false;loadedStateRef.current=null;D(undefined);return;}
  if(consumedPrewarmRef.current){
   consumedPrewarmRef.current=false;
   if(!peek&&revision===0&&retry===0){
    loadedStateRef.current={id:page.id,peek,revision,retry};
    return;
   }
  }
  const prevLoaded=loadedStateRef.current;
  if(prevLoaded&&prevLoaded.id===page.id&&prevLoaded.peek===peek&&prevLoaded.revision===revision&&prevLoaded.retry===retry&&data){
   return;
  }
  const currentHandle=activeHandleRef.current;
  const prewarmed=takePrewarmedPageBinary(currentHandle,!peek);
  if(prewarmed){
   if(prewarmed.width&&prewarmed.height&&prewarmed.status!=='hidden'){
    G({width:prewarmed.width,height:prewarmed.height});
    onDimensions(currentHandle,prewarmed.width,prewarmed.height);
   }
   loadedStateRef.current={id:page.id,peek,revision,retry};
   F('');D(prewarmed);
   return;
  }
  let live=true;F('');
  const fetchWithRecovery=async()=>{
   let handle=activeHandleRef.current;
   try{
    return await api.pageBinary(handle,!peek);
   }catch(err){
    if(!live||!isStaleBridgeHandleError(err))throw err;
    const recovered=await recoverRef.current();
    if(!live||!recovered)throw err;
    activeHandleRef.current=recovered;
    handle=recovered;
    return await api.pageBinary(handle,!peek);
   }
  };
  void loadPage(priorityRef.current,fetchWithRecovery,()=>live).then(v=>{
   if(!live){releaseImage(v);return;}if(v){
    const loadedHandle=activeHandleRef.current;
    loadedStateRef.current={id:page.id,peek,revision,retry};
    if(v.width&&v.height&&v.status!=='hidden'){G({width:v.width,height:v.height});onDimensions(loadedHandle,v.width,v.height);}
    D(v);
   }
  },e=>{if(live){loadedStateRef.current=null;F(String(e));}});
  return()=>{live=false;token.current++;};
 },[loadPage,page.pageHandle,page.id,active,blank,revision,peek,retry,onDimensions]);
 useEffect(()=>()=>releaseImage(data),[data]);
 useLayoutEffect(()=>{if(active&&(data?.status==='hidden'||(blank&&!peek)))onLoad();},[active,blank,data,peek]);
 const rect=()=>img.current?.getBoundingClientRect();
 const map=(r:Region)=>{const b=rect();return b&&data?.width&&data.height&&data.sourceWidth&&data.sourceHeight?mapClientRectToSourceRegion(r,b,data.width,data.height,data.sourceWidth,data.sourceHeight,data.bands??[]):undefined;};
 const down=(e:PointerEvent<HTMLImageElement>)=>{if(selection||busy||e.button!==0||canPan)return;if(pointer.current!==null){det.current.onExtraPointer();return;}pointer.current=e.pointerId;try{e.currentTarget.setPointerCapture(e.pointerId);}catch{pointer.current=null;return;}det.current.onDown(e.clientX,e.clientY,e.timeStamp);};
 const move=(e:PointerEvent<HTMLImageElement>)=>{if(pointer.current!==e.pointerId)return;const phase=det.current.onMove(e.clientX,e.clientY,e.timeStamp),b=rect();if(!b)return;if(box)V(det.current.bounds);else if(settings.reader_wipe_gesture&&(phase==='ARMED'||phase==='RECOGNIZED'))T(det.current.trail.map(q=>`${q.x-b.left},${q.y-b.top}`).join(' '));};
 const finish=(e:PointerEvent<HTMLImageElement>,cancel=false)=>{if(pointer.current!==e.pointerId)return;pointer.current=null;V(undefined);T('');if(cancel)return;const g=det.current;g.onMove(e.clientX,e.clientY,e.timeStamp);const b=rect();if(!b)return;const r=g.bounds;if(!box&&(!settings.reader_wipe_gesture||g.phase!=='RECOGNIZED')){if(r.right-r.left<8&&r.bottom-r.top<8)onTap((e.clientX-b.left)/b.width);return;}
 const region=map(box?r:{left:r.left-10,right:r.right+10,top:r.top-12,bottom:r.bottom+12});if(!region||region.right<=region.left||region.bottom<=region.top)return;const req=++token.current;const runPropose=async()=>{
  try{return await api.propose(activeHandleRef.current,region,b.width/b.height);}catch(err){
   if(!isStaleBridgeHandleError(err))throw err;
   const recovered=await recoverRef.current();
   if(!recovered)throw err;
   activeHandleRef.current=recovered;
   return await api.propose(recovered,region,b.width/b.height);
  }
 };void runPropose().then(v=>{if(token.current===req)S(v.region);},e=>{if(token.current===req)F(String(e));});};
 const b=rect();const mapped=selection&&data?.width&&data.height?mapSourceRegionToDisplayRect(selection,{left:0,top:0,width:100,height:100},data.width,data.height,data.bands??[]):undefined;
 const overlay=mapped??(preview&&b?{left:preview.left-b.left,right:preview.right-b.left,top:preview.top-b.top,bottom:preview.bottom-b.top}:undefined);
 if(blank&&!peek){
  return web
   ?<div className="reader-page is-blank" data-seg={segment} data-page={index} data-active={active} data-blank="true"/>
   :<div className="reader-page" data-seg={segment} data-page={index} data-active={active} data-blank="true"><p className="reader-end">{tr('reader.blankPageNotice',{page:index+1})} <button onClick={()=>P(true)}>{tr('reader.viewOriginal')}</button></p></div>;
 }
 return <div className={`reader-page fit-${settings.reader_fit}${double?' double':''}`} data-seg={segment} data-page={index} data-active={active} style={dimensions?{'--image-ratio':dimensions.width/dimensions.height,'--intrinsic':`${dimensions.width}px`,'--image-aspect':`${dimensions.width}/${dimensions.height}`} as React.CSSProperties:undefined}>
  {data?.status==='hidden'?<button onClick={()=>P(true)}>{tr('reader.hiddenPageTemp',{page:index+1})}</button>:data?.dataUrl?<div className="page-art"><img ref={img} draggable={false} decoding="async" style={{touchAction:box?'none':'pan-y pinch-zoom'}} onPointerDown={down} onPointerMove={move} onPointerUp={finish} onPointerCancel={e=>finish(e,true)} onLostPointerCapture={e=>finish(e,true)} src={data.dataUrl} alt={tr('reader.pageAlt',{page:index+1})} onLoad={e=>{const {naturalWidth:width,naturalHeight:height}=e.currentTarget;if(!peek&&isBlankSolidImage(e.currentTarget)){onBlank(e.currentTarget.closest<HTMLElement>('.reader-page'));setBlank(true);D(undefined);onLoad();return;}if(width&&height){onDimensions(page.pageHandle,width,height);G(old=>old?.width===width&&old.height===height?old:{width,height});}onLoad();}} onError={()=>{D(undefined);F(tr('reader.decodeImageError'));}}/>{trail&&<svg className="wipe-trail"><polyline points={trail}/></svg>}{overlay&&<div className="erase-outline" style={mapped?{left:`${mapped.left}%`,top:`${mapped.top}%`,width:`${mapped.right-mapped.left}%`,height:`${mapped.bottom-mapped.top}%`}:{left:overlay.left,top:overlay.top,width:overlay.right-overlay.left,height:overlay.bottom-overlay.top}}>{selection&&(['left','top','right','bottom'] as const).map(edge=><button className={`erase-edge edge-${edge}`} key={edge} aria-label={tr('reader.adjustEdge',{edge})} onPointerDown={e=>{try{e.currentTarget.setPointerCapture(e.pointerId);}catch{/* Pointer already released. */}}} onPointerMove={e=>{if(!e.currentTarget.hasPointerCapture(e.pointerId))return;const r=map({left:e.clientX,right:e.clientX,top:e.clientY,bottom:e.clientY});if(!r)return;const opposite={left:'right',right:'left',top:'bottom',bottom:'top'} as const;const value=r[edge],other=selection[opposite[edge]];if((edge==='top'||edge==='left')?value<other:value>other)S({...selection,[edge]:value});}}/>)}</div>}</div>:<div className="page-placeholder">{active&&!failure?tr('reader.loadingPage',{page:index+1}):null}</div>}
  {failure&&<p role="alert">{failure} <button onClick={()=>{F('');R(v=>v+1);}}>{tr('common.retry')}</button>{isVerificationError(failure)&&<VerifyHandoffButton url={sourcePageUrl} source={source}/>}</p>}
  {peek&&<button onClick={()=>P(false)}>{tr('reader.reapplyErase')}</button>}
  {selection&&<div className="erase-confirm toolbar"><button className="primary" disabled={busy} onClick={()=>void onErase(selection,activeHandleRef.current).then(()=>S(undefined),e=>F(String(e)))}>{tr('reader.eraseRegionBtn')}</button><button disabled={busy} onClick={()=>S(undefined)}>{tr('common.cancel')}</button></div>}
 </div>;
});
