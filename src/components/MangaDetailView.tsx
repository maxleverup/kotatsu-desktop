// src/components/MangaDetailView.tsx — React / WebView2 / Windows
import {VerifyHandoffButton,isVerificationError} from './VerifyHandoffButton';
import {memo,useCallback,useEffect,useId,useLayoutEffect,useMemo,useRef,useState,type PointerEvent as ReactPointerEvent,type Ref} from 'react';
import {save} from '@tauri-apps/plugin-dialog';
import {ArrowLeft,ArrowLeftRight,ArrowUpDown,Bookmark,Check,ChevronDown,ExternalLink,Eye,EyeOff,Globe,Heart,HeartOff,Layers,LayoutGrid,Link2,List,MoreVertical,Pencil,Play,RefreshCw,Search,Share2,Star,Trash2} from 'lucide-react';
import {api,prewarmPageBinaries,type Category,type MangaOverride} from '../api';
import {type ChapterItem,type DetailSession,type MangaDetail,type MangaSeed,type Resume,type TagItem} from '../types';
import {cleanDescription,dedupeTags,formatReadingTime} from '../utils';
import {useI18n} from '../i18n';
import {appLocaleTag} from '../i18nData';
import {LanguageFlag} from './LanguageFlag';
import {CoverImage} from './CoverImage';
import {DiscoveryShelf,type DiscoveryKind,type DiscoveryTrigger} from './DiscoveryShelf';
import {SourceFavicon} from './SourceFavicon';
import {getChapterStatusMap} from '../readChapters';
import {useBackHandler} from '../backNavigation';

export const chapterName=(c:ChapterItem,fallback?:(num:string)=>string)=>c.title||(fallback?fallback(String(c.number??'—')):`Chương ${c.number??'—'}`);

type Props={
 active:boolean;
 chapterCounts?:import('../chapterFilter').ChapterCounts;
 sourceTitle?:string;
 sourceTitles?:ReadonlyMap<string,string>;
 readChapterIds:ReadonlySet<string>;
 dismissedKeys?:ReadonlySet<string>;
 override?:MangaOverride;
 onSaveOverride:(title:string|null,coverUrl:string|null,contentRating:string|null)=>Promise<void>;
 onReplaceSource:(candidate:MangaSeed)=>Promise<void>;
 onNotInterested:()=>Promise<void>;
 onOpenSource:(source:string)=>void;
 onOpenTag:(source:string,tag:TagItem)=>void;
 onOpenAuthor:(source:string,author:string)=>void;
 showNsfwBadge?:boolean;
 showChaptersBadge?:boolean;
 session:DetailSession;
 previousTitle?:string;
 sources:string[];
 locale?:string;
 onOpenCandidate:(m:MangaSeed)=>void;
 onFindSimilar?:(title:string)=>void;
 bookmarkUsed:boolean;
 categories:Category[];
 favouriteCategoryIds:string[];
 historyResume?:Resume;
 historyPercent?:number;
 bookmarkedChapters:Set<string>;
 chaptersReverse:boolean;
 onToggleReverse:()=>void;
 onBack:()=>void;
 onRetry:()=>void;
 onRefresh:()=>void;
 onSetCategories:(ids:string[])=>Promise<void>;
 onCreateCategory:(title:string)=>Promise<void>;
 onRemoveHistory?:()=>Promise<void>;
 onOpenReader:(detail:MangaDetail,chapterIndex:number,initialPage:number,initialScroll:number,bookmarkStart:boolean,incognito?:boolean)=>void;
};

const chapterDateFormatters=new Map<string,Intl.DateTimeFormat>();
const getChapterDateFormatter=(localeTag:string)=>{
 let fmt=chapterDateFormatters.get(localeTag);
 if(!fmt){fmt=new Intl.DateTimeFormat(localeTag,{day:'numeric',month:'short',year:'numeric'});chapterDateFormatters.set(localeTag,fmt);}
 return fmt;
};
const CHAPTER_WINDOW_THRESHOLD=100;
const CHAPTER_INITIAL_WINDOW=90;
const CHAPTER_WINDOW_STEP=80;
function computeChapterRange(total:number,anchor:number){
 if(total<=CHAPTER_WINDOW_THRESHOLD)return {start:0,end:total};
 if(anchor>=0){
  let start=Math.max(0,anchor-30);
  const end=Math.min(total,start+CHAPTER_INITIAL_WINDOW);
  if(end===total)start=Math.max(0,total-CHAPTER_INITIAL_WINDOW);
  return {start,end};
 }
 return {start:0,end:Math.min(total,CHAPTER_INITIAL_WINDOW)};
}
type ChapterRowProps={chapter:ChapterItem;status:'current'|'read'|'unread'|undefined;isCurrent:boolean;isBookmarked:boolean;onOpen:(c:ChapterItem)=>void;rowRef?:Ref<HTMLButtonElement>};
const ChapterRow=memo(function ChapterRow({chapter,status:st,isCurrent,isBookmarked,onOpen,rowRef}:ChapterRowProps){
 const {t:tr,lang}=useI18n();
 const formattedDate=chapter.uploadDate&&chapter.uploadDate<=8.64e15?getChapterDateFormatter(appLocaleTag(lang)).format(chapter.uploadDate):null;
 const sub=[chapter.number!=null?`#${chapter.number}`:null,formattedDate,chapter.branch,chapter.scanlator!==chapter.branch?chapter.scanlator:null].filter(Boolean).join(' · ');
 return <button ref={rowRef} data-read-status={st} className="chapter-row" aria-current={isCurrent?'true':undefined} onClick={()=>onOpen(chapter)}><span className="chapter-copy"><span>{chapterName(chapter,num=>tr('detail.chapterFallback',{num}))}</span><span className="chapter-sub">{sub}</span></span><span className="chapter-badges">{isBookmarked&&<Bookmark aria-label={tr('detail.hasBookmarkAria')}/>}{st==='read'&&<Check className="chapter-read-icon" aria-label={tr('reader.readAria')}/>}{st==='current'&&<Play className="chapter-read-icon" aria-label={tr('reader.readingAria')}/>}</span></button>;
});

export const MangaDetailView=memo(function MangaDetailView(p:Props){
 const {t:tr,lang,tabLabel,langLabel,filterLabel}=useI18n();
 const {session,override}=p,d=session.detail;
 const m=useMemo<MangaSeed>(()=>{
  const raw={...session.seed,...d,coverHandle:d?.coverHandle??session.seed.coverHandle,coverUrl:d?.coverUrl??session.seed.coverUrl};
  return {
   ...raw,
   title:override?.title||raw.title,
   coverUrl:override?.coverUrl||raw.coverUrl,
   largeCoverUrl:override?.coverUrl?override.coverUrl:raw.largeCoverUrl,
   coverHandle:override?.coverUrl?undefined:raw.coverHandle,
   contentRating:override?.contentRating||raw.contentRating,
  };
 },[session.seed,d,override]);
 const [readFilter,setReadFilter]=useState('all');
 const [query,Q]=useState(''),[branch,B]=useState<string|null>(null),[grid,G]=useState(false),[expanded,E]=useState(false),[manager,M]=useState(false),[title,T]=useState(''),[busy,S]=useState(false),[error,F]=useState(''),[note,N]=useState(''),[backdrop,setBackdrop]=useState<string>(),[search,showSearch]=useState(false),[menu,showMenu]=useState(false),[onlyBookmarked,setOnlyBookmarked]=useState(false),[scrolled,setScrolled]=useState(false);
 const [discoveryTrigger,setDiscoveryTrigger]=useState<DiscoveryTrigger>(),discovery=useRef<HTMLDivElement>(null),infoPaneRef=useRef<HTMLElement>(null);
 const [detailMenuOpen,setDetailMenuOpen]=useState(false),detailMenuRef=useRef<HTMLDivElement>(null),detailMenuBtn=useRef<HTMLButtonElement>(null);
 const [readMenuOpen,setReadMenuOpen]=useState(false),readMenuRef=useRef<HTMLDivElement>(null),readMenuBtn=useRef<HTMLButtonElement>(null);
 const [editOpen,setEditOpen]=useState(false),[editTitle,setEditTitle]=useState(''),[editCover,setEditCover]=useState(''),[editRating,setEditRating]=useState('');
 const [portrait,setPortrait]=useState(()=>typeof window!=='undefined'?window.matchMedia('(aspect-ratio < 1/1)').matches:true);
 const [drawer,setDrawer]=useState(false),sheet=useRef<HTMLElement>(null),handle=useRef<HTMLButtonElement>(null),dockHeaderRef=useRef<HTMLElement>(null),sheetId=useId();
 const swipe=useRef<{id:number;startY:number;lastY:number;lastT:number;vy:number;moved:boolean}|null>(null),suppressClick=useRef(false);
 const prewarmedRef=useRef(new Set<string>());
 const backdropTaskRef=useRef<{raf:number;timer:number|undefined}>({raf:0,timer:undefined});
 const handleCoverLoaded=useCallback((url?:string)=>{
  if(backdropTaskRef.current.raf){cancelAnimationFrame(backdropTaskRef.current.raf);backdropTaskRef.current.raf=0;}
  if(backdropTaskRef.current.timer!==undefined){window.clearTimeout(backdropTaskRef.current.timer);backdropTaskRef.current.timer=undefined;}
  if(!url){setBackdrop(undefined);return;}
  backdropTaskRef.current.raf=requestAnimationFrame(()=>{
   backdropTaskRef.current.raf=0;
   backdropTaskRef.current.timer=window.setTimeout(()=>{
    backdropTaskRef.current.timer=undefined;
    setBackdrop(url);
   },48);
  });
 },[]);
 useEffect(()=>()=>{
  if(backdropTaskRef.current.raf)cancelAnimationFrame(backdropTaskRef.current.raf);
  if(backdropTaskRef.current.timer!==undefined)window.clearTimeout(backdropTaskRef.current.timer);
 },[]);
 const modal=portrait&&drawer&&p.active;

 useEffect(()=>{
  const mq=window.matchMedia('(aspect-ratio < 1/1)');
  const sync=()=>{setPortrait(mq.matches);if(!mq.matches)setDrawer(false);};
  sync();
  mq.addEventListener('change',sync);
  return()=>mq.removeEventListener('change',sync);
 },[]);
 useEffect(()=>{if(!p.active){setDrawer(false);setDetailMenuOpen(false);setReadMenuOpen(false);}},[p.active]);
 useBackHandler(p.active&&(detailMenuOpen||readMenuOpen),100,()=>{setDetailMenuOpen(false);setReadMenuOpen(false);});
 useBackHandler(p.active&&(modal||editOpen||manager),75,()=>{if(modal)setDrawer(false);else if(editOpen)setEditOpen(false);else M(false);});
 useEffect(()=>{
  if(!detailMenuOpen||!p.active)return;
  detailMenuRef.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')?.focus();
  const outside=(e:globalThis.PointerEvent)=>{if(e.target instanceof Node&&!detailMenuRef.current?.contains(e.target))setDetailMenuOpen(false);};
  const escape=(e:KeyboardEvent)=>{
   if(e.key==='Escape'){
    e.preventDefault();e.stopImmediatePropagation();
    setDetailMenuOpen(false);detailMenuBtn.current?.focus();
   }
  };
  document.addEventListener('pointerdown',outside);
  window.addEventListener('keydown',escape,true);
  return()=>{document.removeEventListener('pointerdown',outside);window.removeEventListener('keydown',escape,true);};
 },[detailMenuOpen,p.active]);
 useEffect(()=>{
  if(!readMenuOpen||!p.active)return;
  readMenuRef.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')?.focus();
  const outside=(e:globalThis.PointerEvent)=>{if(e.target instanceof Node&&!readMenuRef.current?.contains(e.target))setReadMenuOpen(false);};
  const escape=(e:KeyboardEvent)=>{
   if(e.key==='Escape'){
    e.preventDefault();e.stopImmediatePropagation();
    setReadMenuOpen(false);readMenuBtn.current?.focus();
   }
  };
  document.addEventListener('pointerdown',outside);
  window.addEventListener('keydown',escape,true);
  return()=>{document.removeEventListener('pointerdown',outside);window.removeEventListener('keydown',escape,true);};
 },[readMenuOpen,p.active]);
 useEffect(()=>{
  if(!modal)return;
  handle.current?.focus();
  const key=(e:KeyboardEvent)=>{
   if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();setDrawer(false);handle.current?.focus();}
   if(e.key!=='Tab')return;
   const nodes=Array.from(sheet.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]')??[]);
   const left=nodes[0],right=nodes.at(-1);
   if(!left||!right)return;
   const current=document.activeElement;
   if(!sheet.current?.contains(current)||(e.shiftKey?current===left:current===right)){
    e.preventDefault();(e.shiftKey?right:left).focus();
   }
  };
  const keepFocus=(e:FocusEvent)=>{if(e.target instanceof Node&&!sheet.current?.contains(e.target))handle.current?.focus();};
  window.addEventListener('keydown',key,true);window.addEventListener('focusin',keepFocus);
  return()=>{window.removeEventListener('keydown',key,true);window.removeEventListener('focusin',keepFocus);};
 },[modal]);

 const clearSwipeDrag=()=>{
  const card=sheet.current;
  if(!card)return;
  card.removeAttribute('data-dragging');
  card.style.setProperty('--sheet-drag','0px');
 };
 const moveSwipe=(e:ReactPointerEvent<HTMLButtonElement>)=>{
  const st=swipe.current;
  if(!st||st.id!==e.pointerId)return;
  const now=performance.now();
  const dt=now-st.lastT;
  if(dt>0)st.vy=(e.clientY-st.lastY)/dt;
  st.lastY=e.clientY;
  st.lastT=now;
  const dy=e.clientY-st.startY;
  if(!st.moved&&Math.abs(dy)<=3)return;
  st.moved=true;
  const card=sheet.current;
  if(!card)return;
  card.setAttribute('data-dragging','true');
  const clamped=modal?(dy>=0?dy:dy*0.2):(dy<=0?dy:dy*0.2);
  card.style.setProperty('--sheet-drag',`${clamped}px`);
 };
 const finishSwipe=(e:ReactPointerEvent<HTMLButtonElement>,cancel=false)=>{
  const start=swipe.current;if(start?.id!==e.pointerId)return;swipe.current=null;
  clearSwipeDrag();
  if(!start.moved)return;
  suppressClick.current=true;
  if(cancel)return;
  const dy=e.clientY-start.startY;
  if(Math.abs(start.vy)>=0.35){setDrawer(start.vy<0);}
  else if(Math.abs(dy)>=28){setDrawer(dy<0);}
 };
 const bookmark=!p.bookmarkUsed&&session.resume?.fromBookmark?session.resume:undefined;
 const tags=useMemo(()=>dedupeTags(m.tags?.length?m.tags:session.seed.tags??[]),[m.tags,session.seed.tags]);
 const desc=useMemo(()=>cleanDescription(d?.description),[d?.description]);
 const resume=bookmark??p.historyResume??(session.resume?.fromBookmark?undefined:session.resume);
 const all=useMemo(()=>(d?.chapters??[]).map((c,i)=>({c,i})),[d?.chapters]);
 const branches=useMemo(()=>[...new Set(all.map(({c})=>c.branch??''))],[all]);
 const sorted=useMemo(()=>[...all].sort((a,b)=>(a.c.number??Infinity)-(b.c.number??Infinity)||a.i-b.i),[all]);
 const sortedChapters=useMemo(()=>sorted.map(({c})=>c),[sorted]);
 const historyIndex=useMemo(()=>sorted.findIndex(({c})=>c.id===p.historyResume?.chapterId),[sorted,p.historyResume?.chapterId]);
 const historyProgress=typeof p.historyPercent==='number'&&Number.isFinite(p.historyPercent)?Math.min(1,Math.max(0,p.historyPercent)):undefined;
 const match=useMemo(()=>sorted.find(row=>row.c.id===resume?.chapterId),[sorted,resume?.chapterId]);
 const first=useMemo(()=>match??sorted.find(({c})=>branch===null||(c.branch??'')===branch),[match,sorted,branch]);
 useEffect(()=>{
  const ch=first?.c;
  if(!p.active||!d||!ch?.chapterHandle||prewarmedRef.current.has(ch.chapterHandle))return;
  const handle=ch.chapterHandle;
  const startPage=ch.id===resume?.chapterId?Math.max(0,Math.trunc(resume.page??0)):0;
  let live=true;
  const timer=window.setTimeout(()=>{
   if(!live||prewarmedRef.current.has(handle))return;
   prewarmedRef.current.add(handle);
   void api.pages(handle).then(list=>{
    if(!live||!list.length)return;
    const from=Math.min(startPage,list.length-1);
    const slice=list.slice(from,from+4).map(item=>item.pageHandle);
    if(slice.length){
     void api.prefetch(slice,true).catch(()=>{});
     void prewarmPageBinaries(slice.slice(0,2),true).catch(()=>{});
    }
   }).catch(()=>{prewarmedRef.current.delete(handle);});
  },240);
  return()=>{live=false;window.clearTimeout(timer);};
 },[p.active,d,first?.c.chapterHandle,first?.c.id,resume?.chapterId,resume?.page]);
 useLayoutEffect(()=>{
  const card=sheet.current;
  if(!portrait||!card)return;
  const syncPeek=()=>{
   const peek=(handle.current?.offsetHeight??24)+(dockHeaderRef.current?.offsetHeight??50);
   if(peek>0)card.style.setProperty('--sheet-peek',`${peek}px`);
  };
  syncPeek();
  if(typeof ResizeObserver==='undefined')return;
  const ro=new ResizeObserver(syncPeek);
  if(handle.current)ro.observe(handle.current);
  if(dockHeaderRef.current)ro.observe(dockHeaderRef.current);
  return()=>ro.disconnect();
 },[portrait,modal,first,d]);
 const open=useCallback((chapter:ChapterItem,incognito=false)=>{if(!d)return;setDrawer(false);setReadMenuOpen(false);const chapters=sorted.map(row=>row.c).filter(c=>(c.branch??'')===(chapter.branch??''));const keep=!incognito&&chapter.id===resume?.chapterId;p.onOpenReader({...d,...m,chapters},chapters.indexOf(chapter),keep?resume?.page??0:0,keep?resume?.scroll??0:0,keep&&!!bookmark,incognito);},[d,sorted,resume,p.onOpenReader,m,bookmark]);
 const openChapterRef=useRef(open);openChapterRef.current=open;
 const handleOpenChapter=useCallback((chapter:ChapterItem)=>openChapterRef.current(chapter),[ ]);
 const statuses=useMemo(()=>getChapterStatusMap(sortedChapters,match?.c.id,p.readChapterIds,p.historyResume?.chapterId??(!bookmark?match?.c.id:undefined)),[sortedChapters,match?.c.id,p.readChapterIds,p.historyResume?.chapterId,bookmark]);
 const term=query.normalize('NFKC').trim().toLocaleLowerCase(lang);
 const found=useMemo(()=>{
  const list=sorted.filter(({c})=>{
   const st=statuses.get(c.id);
   return (branch===null||(c.branch??'')===branch)&&(!onlyBookmarked||p.bookmarkedChapters.has(c.id))&&
    (readFilter==='all'||(readFilter==='unread'?st==='unread':st==='read'))&&
    (!term||[chapterName(c,num=>tr('detail.chapterFallback',{num})),c.number,c.branch,c.scanlator].join(' ').normalize('NFKC').toLocaleLowerCase(lang).includes(term));
  });
  if(p.chaptersReverse)list.reverse();
  return list;
 },[sorted,statuses,branch,onlyBookmarked,p.bookmarkedChapters,readFilter,term,p.chaptersReverse,lang,tr]);
 const listKey=`${session.viewId}:${d?.mangaHandle??''}:${branch??''}:${readFilter}:${onlyBookmarked?1:0}:${p.chaptersReverse?1:0}:${term}:${found.length}`;
 const anchorIdx=useMemo(()=>match?found.findIndex(({c})=>c.id===match.c.id):-1,[found,match]);
 const [chapterWindow,setChapterWindow]=useState<{key:string;start:number;end:number}>(()=>({key:listKey,...computeChapterRange(found.length,anchorIdx)}));
 const activeRange=chapterWindow.key===listKey?chapterWindow:{key:listKey,...computeChapterRange(found.length,anchorIdx)};
 useEffect(()=>{
  setChapterWindow(prev=>prev.key===listKey?prev:{key:listKey,...computeChapterRange(found.length,anchorIdx)});
 },[listKey,found.length,anchorIdx]);
 const chaptersBodyRef=useRef<HTMLDivElement>(null),topSentinelRef=useRef<HTMLDivElement>(null),bottomSentinelRef=useRef<HTMLDivElement>(null),currentRowRef=useRef<HTMLButtonElement|null>(null),prependAdjustRef=useRef<{prevHeight:number;prevTop:number}|null>(null),centeredKeyRef=useRef('');
 useLayoutEffect(()=>{
  const body=chaptersBodyRef.current,adj=prependAdjustRef.current;
  if(body&&adj){
   body.scrollTop=adj.prevTop+(body.scrollHeight-adj.prevHeight);
   prependAdjustRef.current=null;
  }
 });
 useLayoutEffect(()=>{
  if(!d||activeRange.start<=0||anchorIdx<0||centeredKeyRef.current===listKey)return;
  const body=chaptersBodyRef.current,row=currentRowRef.current;
  if(!body||!row)return;
  centeredKeyRef.current=listKey;
  body.scrollTop=Math.max(0,row.offsetTop-body.clientHeight/2+row.offsetHeight/2);
 },[d,listKey,activeRange.start,anchorIdx]);
 useEffect(()=>{
  if(!p.active||!d||activeRange.start<=0)return;
  const body=chaptersBodyRef.current,node=topSentinelRef.current;
  if(!body||!node||typeof IntersectionObserver==='undefined')return;
  const io=new IntersectionObserver(entries=>{
   if(entries.some(e=>e.isIntersecting)){
    prependAdjustRef.current={prevHeight:body.scrollHeight,prevTop:body.scrollTop};
    setChapterWindow(prev=>{
     const base=prev.key===listKey?prev:{key:listKey,...computeChapterRange(found.length,anchorIdx)};
     return base.start<=0?base:{...base,start:Math.max(0,base.start-CHAPTER_WINDOW_STEP)};
    });
   }
  },{root:body,rootMargin:'320px 0px'});
  io.observe(node);
  return()=>io.disconnect();
 },[p.active,d,listKey,activeRange.start,found.length,anchorIdx]);
 useEffect(()=>{
  if(!p.active||!d||activeRange.end>=found.length)return;
  const body=chaptersBodyRef.current,node=bottomSentinelRef.current;
  if(!body||!node||typeof IntersectionObserver==='undefined')return;
  const io=new IntersectionObserver(entries=>{
   if(entries.some(e=>e.isIntersecting)){
    setChapterWindow(prev=>{
     const base=prev.key===listKey?prev:{key:listKey,...computeChapterRange(found.length,anchorIdx)};
     return base.end>=found.length?base:{...base,end:Math.min(found.length,base.end+CHAPTER_WINDOW_STEP)};
    });
   }
  },{root:body,rootMargin:'500px 0px'});
  io.observe(node);
  return()=>io.disconnect();
 },[p.active,d,listKey,activeRange.end,found.length,anchorIdx]);
 const visibleFound=useMemo(()=>found.slice(activeRange.start,activeRange.end),[found,activeRange.start,activeRange.end]);
 const authors=useMemo(()=>[...new Set(m.authors?.map(a=>a.trim()).filter(a=>a&&!/^đang cập nhật$/i.test(a)))],[m.authors]);
 const run=async(fn:()=>Promise<void>)=>{S(true);F('');N('');try{await fn();}catch(e){F(String(e));}finally{S(false);}};
 const removeFavourite=()=>void run(async()=>{await p.onSetCategories([]);M(false);N(tr('detail.removedFromFav'));});
 const back=tr('detail.backTo',{target:p.previousTitle??tabLabel(session.originTab)});

 const triggerDiscovery=(kind:DiscoveryKind)=>{
  setDetailMenuOpen(false);
  setDiscoveryTrigger(prev=>({kind,seq:(prev?.seq??0)+1}));
  requestAnimationFrame(()=>discovery.current?.scrollIntoView({behavior:'smooth',block:'nearest'}));
 };
 const openEdit=()=>{
  setDetailMenuOpen(false);
  setEditTitle(override?.title??session.seed.title);
  setEditCover(override?.coverUrl??'');
  setEditRating(override?.contentRating??'');
  setEditOpen(true);
 };
 const createShortcut=()=>void run(async()=>{
  setDetailMenuOpen(false);
  const safeName=(m.title.replace(/[<>:"/\\|?*\x00-\x1f]+/g,' ').trim().slice(0,80)||'Kotatsu Manga');
  const chosen=await save({
   defaultPath:`${safeName}.lnk`,
   filters:[{name:tr('detail.shortcutLnkFilter'),extensions:['lnk']},...(m.publicUrl?[{name:tr('detail.shortcutUrlFilter'),extensions:['url']}]:[])],
  });
  if(!chosen)return;
  await api.createShortcut(chosen,m.source,m.id,m.title,m.publicUrl||undefined);
  N(tr('detail.shortcutCreated'));
 });
 const shareLink=()=>void run(async()=>{
  if(!m.publicUrl)return;
  await navigator.clipboard.writeText(m.publicUrl);
  N(tr('detail.copiedLink'));
 });

 const sourceLabel=p.sourceTitle??m.source;
 const chapterTotal=d?all.length:m.chaptersCount;
 const ratingValue=m.rating!=null&&m.rating>=0?Math.max(0,Math.min(1,m.rating)):undefined;
 const filledStars=ratingValue!==undefined?Math.round(ratingValue*5):0;
 const longDesc=desc.length>4||desc.join(' ').length>420;
 const selectChapterTab=(nextGrid:boolean,nextBookmark:boolean)=>{
  G(nextGrid);setOnlyBookmarked(nextBookmark);
  if(portrait&&!modal)setDrawer(true);
 };

 return <article aria-label={tr('detail.aria')} className={`detail-split${portrait?' is-portrait':''}`} data-drawer={portrait?(modal?'open':'collapsed'):'landscape'}>
 <section ref={infoPaneRef} className="detail-info-pane" aria-label={tr('detail.infoPaneAria')} tabIndex={0} inert={modal} onScroll={e=>setScrolled(e.currentTarget.scrollTop>42)}>
 <div className="detail-backdrop" data-loaded={backdrop?'true':undefined} data-nsfw={['ADULT','PORNOGRAPHIC'].includes(m.contentRating??'')?'true':undefined} aria-hidden="true" style={backdrop?{backgroundImage:`url(${JSON.stringify(backdrop)})`}:undefined}/>
 <header className="detail-floating-topbar" data-scrolled={scrolled?'true':undefined}>
  <button type="button" className="icon-button detail-top-back" aria-label={back} title={back} onClick={p.onBack}><ArrowLeft aria-hidden="true"/></button>
  <div className="detail-tools">
   {m.publicUrl&&<button type="button" className="icon-button" aria-label={tr('detail.shareLink')} title={tr('detail.copyLink')} onClick={shareLink}><Share2 aria-hidden="true"/></button>}
   <button type="button" className="icon-button" aria-label={tr('common.refresh')} title={tr('common.refresh')} disabled={session.loading} onClick={p.onRefresh}><RefreshCw aria-hidden="true"/></button>
   <div className="library-menu-wrap detail-menu-wrap" ref={detailMenuRef}>
    <button ref={detailMenuBtn} type="button" className="icon-button" aria-label={tr('detail.optionsTitle')} title={tr('detail.optionsTitle')} aria-haspopup="menu" aria-expanded={detailMenuOpen} onClick={()=>setDetailMenuOpen(v=>!v)}><MoreVertical aria-hidden="true"/></button>
    {detailMenuOpen&&<div className="library-menu-popover detail-overflow-menu" role="menu" aria-label={tr('detail.optionsTitle')} onKeyDown={e=>{
     if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
     const items=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)'));
     const idx=items.indexOf(document.activeElement as HTMLButtonElement);
     const next=e.key==='Home'?0:e.key==='End'?items.length-1:(idx+items.length+(e.key==='ArrowDown'?1:-1))%items.length;
     e.preventDefault();items[next]?.focus();
    }}>
     <button type="button" role="menuitem" onClick={openEdit}><Pencil size={16} aria-hidden="true"/>{tr('detail.edit')}</button>
     <button type="button" role="menuitem" onClick={()=>{setDetailMenuOpen(false);if(p.onFindSimilar)p.onFindSimilar(m.title);else triggerDiscovery('related');}}><Layers size={16} aria-hidden="true"/>{tr('detail.findSimilar')}</button>
     <button type="button" role="menuitem" onClick={()=>triggerDiscovery('replace')}><ArrowLeftRight size={16} aria-hidden="true"/>{tr('migrate.title')}</button>
     <button type="button" role="menuitem" disabled={!m.publicUrl} onClick={()=>{setDetailMenuOpen(false);void run(()=>api.openWeb(m.publicUrl));}}><ExternalLink size={16} aria-hidden="true"/>{tr('detail.openInBrowser')}</button>
     <button type="button" role="menuitem" onClick={createShortcut}><Link2 size={16} aria-hidden="true"/>{tr('detail.createShortcut')}</button>
     {p.favouriteCategoryIds.length>0&&<button type="button" role="menuitem" disabled={busy} onClick={()=>{setDetailMenuOpen(false);removeFavourite();}}><HeartOff size={16} aria-hidden="true"/>{tr('detail.removeFavourite')}</button>}
     <button type="button" role="menuitem" onClick={()=>{setDetailMenuOpen(false);void run(p.onNotInterested);}}><EyeOff size={16} aria-hidden="true"/>{tr('detail.notInterested')}</button>
    </div>}
   </div>
  </div>
 </header>
 {error&&<p role="alert" className="error">{error}</p>}
 {note&&<p role="status" className="muted">{note}</p>}
 <div className="detail-hero">
  <CoverImage manga={m} preferLarge onLoaded={handleCoverLoaded} badge={p.showNsfwBadge!==false&&['ADULT','PORNOGRAPHIC'].includes(m.contentRating??'')?'18+':undefined}/>
  <div>
   <h1>{m.title}</h1>
   {!!m.altTitles?.length&&<p className="muted alt-title">{m.altTitles.join(' · ')}</p>}
   <div className="fav-actions">
    <button className="fav-pill" aria-expanded={manager} onClick={()=>M(!manager)}><Heart/>{p.favouriteCategoryIds.length?tr('detail.inFavourite'):tr('detail.addFavourite')}<ChevronDown/></button>
    {p.favouriteCategoryIds.length>0&&<button type="button" className="icon-button fav-remove-btn" disabled={busy} title={tr('detail.removeFavourite')} aria-label={tr('detail.removeFavourite')} onClick={removeFavourite}><Trash2 size={16} aria-hidden="true"/></button>}
   </div>
  </div>
 </div>
 {editOpen&&<section className="section-panel settings-fields detail-edit-panel" aria-label={tr('detail.editTitle')}>
  <h2>{tr('detail.editTitle')}</h2>
  <form className="settings-fields" onSubmit={e=>{
   e.preventDefault();
   void run(async()=>{
    const nextTitle=editTitle.trim()&&editTitle.trim()!==session.seed.title?editTitle.trim():null;
    await p.onSaveOverride(nextTitle,editCover.trim()||null,editRating||null);
    setEditOpen(false);
    N(tr('detail.localOverrideSaved'));
   });
  }}>
   <label>{tr('detail.displayName')}<input aria-label={tr('detail.displayName')} maxLength={300} value={editTitle} onChange={e=>setEditTitle(e.target.value)}/></label>
   <label>{tr('detail.customCoverUrl')}<input aria-label={tr('detail.customCoverUrl')} maxLength={2048} placeholder={tr('detail.defaultBySource')} value={editCover} onChange={e=>setEditCover(e.target.value)}/></label>
   <label>{tr('detail.contentRating')}<select aria-label={tr('detail.contentRating')} value={editRating} onChange={e=>setEditRating(e.target.value)}>
    <option value="">{tr('detail.defaultBySource')}</option>
    <option value="SAFE">{filterLabel('SAFE')}</option>
    <option value="SUGGESTIVE">{filterLabel('SUGGESTIVE')}</option>
    <option value="ADULT">18+</option>
   </select></label>
   <div className="toolbar">
    <button type="submit" className="primary" disabled={busy}>{tr('common.save')}</button>
    <button type="button" disabled={busy||!override} onClick={()=>void run(async()=>{await p.onSaveOverride(null,null,null);setEditOpen(false);N(tr('detail.localOverrideReset'));})}>{tr('detail.resetDefault')}</button>
    <button type="button" onClick={()=>setEditOpen(false)}>{tr('common.cancel')}</button>
   </div>
  </form>
 </section>}
 {manager&&<section className="section-panel" aria-label={tr('detail.categoriesAria')}><div className="toolbar">{p.categories.map(c=><label key={c.category_id}><input type="checkbox" disabled={busy} checked={p.favouriteCategoryIds.includes(c.category_id)} onChange={e=>{const ids=p.favouriteCategoryIds.filter(i=>i!==c.category_id);if(e.target.checked)ids.push(c.category_id);void run(()=>p.onSetCategories(ids));}}/> {c.title}</label>)}</div><form className="toolbar" onSubmit={e=>{e.preventDefault();void run(async()=>{await p.onCreateCategory(title);T('');});}}><input aria-label={tr('detail.newCategoryPlaceholder')} placeholder={tr('detail.newCategoryPlaceholder')} value={title} onChange={e=>T(e.target.value)} maxLength={80}/><button disabled={busy||!title.trim()}>{tr('detail.createCategory')}</button>{p.favouriteCategoryIds.length>0&&<button type="button" disabled={busy} onClick={removeFavourite}><HeartOff size={15} aria-hidden="true"/>{tr('detail.removeFavourite')}</button>}</form></section>}
 <dl className="detail-info-card">
  <dt>{tr('detail.sourceLabel')}</dt>
  <dd className="detail-source-chip"><SourceFavicon source={m.source} title={sourceLabel} size="sm"/><button type="button" className="detail-link detail-source-name" title={tr('detail.openSourceTitle',{source:sourceLabel})} data-source-link={m.source} onClick={()=>p.onOpenSource(m.source)}>{sourceLabel}</button></dd>
  <dt>{tr('detail.authorLabel')}</dt>
  <dd className="detail-authors">{authors.length?authors.map(a=><button key={a} type="button" className="detail-link" title={tr('detail.findByAuthorTitle',{author:a})} onClick={()=>p.onOpenAuthor(m.source,a)}>{a}</button>):<span className="detail-accent-muted">{tr('detail.updating')}</span>}</dd>
  {!!p.locale?.trim()&&<><dt>{tr('detail.translationLabel')}</dt><dd className="detail-translation"><LanguageFlag locale={p.locale}/><span>{langLabel(p.locale)}</span></dd></>}
  <dt>{tr('detail.ratingLabel')}</dt>
  <dd aria-label={ratingValue!==undefined?tr('detail.ratingPercentAria',{percent:Math.round(ratingValue*100)}):tr('detail.unrated')} title={ratingValue!==undefined?`${Math.round(ratingValue*100)}%`:tr('detail.unrated')}>
   <span className="detail-stars" aria-hidden="true">{[1,2,3,4,5].map(n=><Star key={n} size={15} className={n<=filledStars?'filled':undefined}/>)}</span>
  </dd>
  {m.state&&<><dt>{tr('detail.statusLabel')}</dt><dd>{filterLabel(m.state)}</dd></>}
  {chapterTotal!==undefined&&<><dt>{tr('detail.chaptersLabel')}</dt><dd>{historyIndex>=0&&sorted.length?tr('detail.chapterProgress',{current:historyIndex+1,total:sorted.length}):tr('detail.chaptersCountText',{count:chapterTotal})}{chapterTotal>0?` (${formatReadingTime(chapterTotal,{hour:tr('time.hourUnit'),minute:tr('time.minuteUnit')})})`:''}</dd></>}
  {historyProgress!==undefined&&<><dt>{tr('detail.progressLabel')}</dt><dd className="detail-reading-progress"><progress aria-label={tr('detail.overallProgressAria')} value={historyProgress} max={1}/><span className="detail-progress-pct">{Math.round(historyProgress*100)}%</span></dd></>}
 </dl>
 <section className="detail-desc" aria-label={tr('detail.description')}>
  <h2>{tr('detail.description')}</h2>
  {session.loading&&!desc.length?<p className="muted">{tr('common.loading')}</p>:desc.length?<>
   <div className={!expanded&&longDesc?'detail-desc-clamped':undefined}>{(expanded?desc:desc.slice(0,4)).map((text,i)=><p key={i}>{text}</p>)}</div>
   {longDesc&&<button type="button" className="detail-link detail-desc-more" onClick={()=>E(!expanded)}>{expanded?tr('detail.less'):tr('detail.more')}</button>}
  </>:<p className="muted">{tr('detail.noDescription')}</p>}
  {!!tags.length&&<div className="toolbar detail-tags" aria-label={tr('detail.genresAria')}>{tags.map(t=><button type="button" className="chip chip-action" data-tag-key={t.key} key={JSON.stringify([t.key,t.title])} disabled={!t.key} title={!t.key?tr('detail.tagsUnsupportedHint'):undefined} onClick={()=>p.onOpenTag(m.source,t)}>{t.title}</button>)}</div>}
 </section>
 <div ref={discovery}>
  <DiscoveryShelf active={p.active} manga={m} sourceTitle={sourceLabel} sourceTitles={p.sourceTitles} handle={d?.mangaHandle} detailLoaded={!!d} chapterCounts={p.chapterCounts} referenceChapters={chapterTotal} locale={p.locale} sources={p.sources} dismissedKeys={p.dismissedKeys} showChaptersBadge={p.showChaptersBadge} triggerRequest={discoveryTrigger} onOpen={p.onOpenCandidate} onReplace={p.onReplaceSource}/>
 </div>
 </section>
 {portrait&&<div className="detail-sheet-scrim" data-open={modal?'true':'false'} aria-hidden="true" onClick={()=>{if(modal){setDrawer(false);handle.current?.focus();}}}/>}
 <section ref={sheet} className="detail-chapters-card" aria-label={tr('detail.chapterListAria')} role={modal?'dialog':undefined} aria-modal={modal||undefined}>
 {portrait&&<button ref={handle} type="button" className="detail-sheet-handle" aria-label={tr('detail.chapterListAria')} title={d?tr('detail.chapterDrawerTitle',{count:all.length}):tr('detail.chapterListAria')} aria-expanded={modal} aria-controls={sheetId}
   onPointerDown={e=>{suppressClick.current=false;if(e.isPrimary&&e.button===0){const now=performance.now();swipe.current={id:e.pointerId,startY:e.clientY,lastY:e.clientY,lastT:now,vy:0,moved:false};try{e.currentTarget.setPointerCapture(e.pointerId);}catch{}}}}
   onPointerMove={moveSwipe}
   onPointerUp={e=>finishSwipe(e,false)}
   onPointerCancel={e=>finishSwipe(e,true)}
   onLostPointerCapture={()=>{swipe.current=null;clearSwipeDrag();}}
   onClick={e=>{if(e.detail!==0&&suppressClick.current){suppressClick.current=false;return;}setDrawer(v=>!v);}}>
   <span className="detail-drag-pill"/>
 </button>}
 <header ref={dockHeaderRef} className="chapters-header">
  <div className="chapter-tabs" role="toolbar" aria-label={tr('detail.chapterModeAria')}>
   <button type="button" className="icon-button" aria-label={tr('detail.chapterListMode')} title={tr('detail.chapterListAria')} aria-pressed={!grid&&!onlyBookmarked} onClick={()=>selectChapterTab(false,false)}><List aria-hidden="true"/></button>
   <button type="button" className="icon-button" aria-label={tr('detail.chapterGridMode')} title={tr('detail.chapterGridTitle')} aria-pressed={grid&&!onlyBookmarked} onClick={()=>selectChapterTab(true,false)}><LayoutGrid aria-hidden="true"/></button>
   <button type="button" className="icon-button" aria-label={tr('detail.bookmarkFilterAria')} title={tr('detail.bookmarkFilterTitle')} aria-pressed={onlyBookmarked} onClick={()=>selectChapterTab(grid,!onlyBookmarked)}><Bookmark aria-hidden="true"/></button>
  </div>
  <div className="chapters-header-end">
   <div className="library-menu-wrap read-menu-wrap" ref={readMenuRef}>
    <div className="split-cta">
     <button disabled={!first||!d} className="split-cta-main" onClick={()=>first&&open(first.c)}>{match?`${tr('detail.continue')} · ${match.c.number??match.i+1}`:tr('detail.read')}</button>
     <button ref={readMenuBtn} disabled={!first||!d} className="split-cta-menu" aria-label={tr('detail.readOptionsAria')} title={tr('detail.readOptionsAria')} aria-haspopup="menu" aria-expanded={readMenuOpen} onClick={()=>setReadMenuOpen(v=>!v)}><ChevronDown aria-hidden="true"/></button>
    </div>
    {readMenuOpen&&<div className="library-menu-popover detail-read-menu" role="menu" aria-label={tr('detail.readOptionsAria')} onKeyDown={e=>{
     if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
     const items=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)'));
     const idx=items.indexOf(document.activeElement as HTMLButtonElement);
     const next=e.key==='Home'?0:e.key==='End'?items.length-1:(idx+items.length+(e.key==='ArrowDown'?1:-1))%items.length;
     e.preventDefault();items[next]?.focus();
    }}>
     <button type="button" role="menuitem" disabled={!first||!d} onClick={()=>first&&open(first.c,true)}><Eye size={16} aria-hidden="true"/>{tr('detail.readIncognito')}</button>
     {p.historyResume&&p.onRemoveHistory&&<button type="button" role="menuitem" onClick={()=>{setReadMenuOpen(false);void run(p.onRemoveHistory!);}}><Trash2 size={16} aria-hidden="true"/>{tr('detail.removeFromHistory')}</button>}
     <button type="button" role="menuitem" onClick={()=>{setReadMenuOpen(false);if(portrait)setDrawer(true);showMenu(v=>!v);}}><ArrowUpDown size={16} aria-hidden="true"/>{tr('detail.branchAndFilter')}</button>
    </div>}
   </div>
   {(modal||!portrait)&&<div className="chapter-tools">
    <button type="button" className="icon-button" aria-label={tr('reader.searchChapter')} title={tr('reader.searchChapter')} aria-expanded={search} onClick={()=>{showSearch(!search);if(search)Q('');}}><Search aria-hidden="true"/></button>
    <button type="button" className="icon-button" aria-label={tr('detail.sortOptionsAria')} title={tr('detail.reverseSort')} aria-pressed={p.chaptersReverse} onClick={p.onToggleReverse}><ArrowUpDown aria-hidden="true"/></button>
   </div>}
  </div>
 </header>
 <div id={sheetId} className="detail-chapter-content" inert={portrait&&!modal?true:undefined} aria-hidden={portrait&&!modal?'true':undefined} data-collapsed={portrait&&!modal?'true':undefined}>
 {(menu||search)&&<div className="chapter-fields">{search&&<input autoFocus aria-label={tr('reader.searchChapter')} placeholder={tr('detail.searchChapterPlaceholder')} value={query} onChange={e=>Q(e.target.value)}/>}{menu&&<>{branches.length>1&&<select aria-label={tr('detail.branchAria')} value={branch===null?'all':`branch:${branch}`} onChange={e=>B(e.target.value==='all'?null:e.target.value.slice(7))}><option value="all">{tr('detail.allBranches')}</option>{branches.map(b=><option key={b} value={`branch:${b}`}>{b||tr('detail.defaultBranch')}</option>)}</select>}<select aria-label={tr('detail.readStatusAria')} value={readFilter} onChange={e=>setReadFilter(e.target.value)}><option value="all">{tr('detail.allReadStates')}</option><option value="unread">{tr('detail.unreadOnly')}</option><option value="read">{tr('detail.readOnly')}</option></select><button onClick={p.onToggleReverse}>{p.chaptersReverse?tr('detail.oldestFirst'):tr('detail.newestFirst')}</button></>}</div>}
 <div ref={chaptersBodyRef} className="chapters-body" tabIndex={0}><h2>{tr('detail.chaptersHeading')}{d?` (${found.length===all.length?all.length:`${found.length} / ${all.length}`})`:''}</h2>
 {session.loading&&<div role="status" className="chapter-loading"><span>{tr('detail.loadingChapters')}</span>{[0,1,2,3].map(i=><div key={i} aria-hidden="true" className="chapter-skeleton"/>)}</div>}
 {session.error&&<div className="error" role="alert">{session.error} <div className="toolbar"><button onClick={p.onRetry}>{tr('common.retry')}</button>{isVerificationError(session.error)&&<VerifyHandoffButton url={m.publicUrl||session.seed.publicUrl} source={m.source}/> }<button onClick={()=>triggerDiscovery('replace')}>{tr('migrate.title')}</button></div></div>}
 {d&&<>{activeRange.start>0&&<div ref={topSentinelRef} className="chapter-window-sentinel" aria-hidden="true"/>}<div className={grid?'chapter-grid':'chapter-list'}>{visibleFound.map(({c})=>{const isCur=c.id===match?.c.id;return <ChapterRow key={c.chapterHandle} chapter={c} status={statuses.get(c.id)} isCurrent={isCur} isBookmarked={p.bookmarkedChapters.has(c.id)} onOpen={handleOpenChapter} rowRef={isCur?currentRowRef:undefined}/>;})}</div>{activeRange.end<found.length&&<div ref={bottomSentinelRef} className="chapter-window-sentinel" aria-hidden="true"/>}{!found.length&&<p className="chapter-empty">{onlyBookmarked?tr('detail.emptyBookmarkedChapters'):tr('detail.emptyMatchingChapters')}</p>}</>}
 </div></div></section></article>;
},(prev,next)=>{
 if(!prev.active&&!next.active&&prev.session===next.session)return true;
 return (
  prev.active===next.active
  &&prev.session===next.session
  &&prev.override===next.override
  &&prev.readChapterIds===next.readChapterIds
  &&prev.bookmarkedChapters===next.bookmarkedChapters
  &&prev.favouriteCategoryIds===next.favouriteCategoryIds
  &&prev.categories===next.categories
  &&prev.historyResume===next.historyResume
  &&prev.historyPercent===next.historyPercent
  &&prev.chaptersReverse===next.chaptersReverse
  &&prev.bookmarkUsed===next.bookmarkUsed
  &&prev.sourceTitle===next.sourceTitle
  &&prev.sourceTitles===next.sourceTitles
  &&prev.sources===next.sources
  &&prev.locale===next.locale
  &&prev.previousTitle===next.previousTitle
  &&prev.dismissedKeys===next.dismissedKeys
  &&prev.chapterCounts===next.chapterCounts
  &&prev.showNsfwBadge===next.showNsfwBadge
  &&prev.showChaptersBadge===next.showChaptersBadge
  &&prev.onSaveOverride===next.onSaveOverride
  &&prev.onReplaceSource===next.onReplaceSource
  &&prev.onNotInterested===next.onNotInterested
  &&prev.onOpenSource===next.onOpenSource
  &&prev.onOpenTag===next.onOpenTag
  &&prev.onOpenAuthor===next.onOpenAuthor
  &&prev.onOpenCandidate===next.onOpenCandidate
  &&prev.onFindSimilar===next.onFindSimilar
  &&prev.onToggleReverse===next.onToggleReverse
  &&prev.onBack===next.onBack
  &&prev.onRetry===next.onRetry
  &&prev.onRefresh===next.onRefresh
  &&prev.onSetCategories===next.onSetCategories
  &&prev.onCreateCategory===next.onCreateCategory
  &&prev.onRemoveHistory===next.onRemoveHistory
  &&prev.onOpenReader===next.onOpenReader
 );
});
