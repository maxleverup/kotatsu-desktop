// src/components/MangaGrid.tsx — React / WebView2 / Windows
import {memo,startTransition,useCallback,useEffect,useRef,useState,type CSSProperties,type ReactNode} from 'react';
import {Check,ThumbsDown,Trash2} from 'lucide-react';
import type {MangaSeed,ReaderSettings} from '../types';
import {useI18n} from '../i18n';
import {CoverImage} from './CoverImage';
export type Card={key:string;manga:MangaSeed;subtitle?:string;progress?:number;rank?:number;open:()=>void;actions?:ReactNode;onRemove?:()=>void;removeLabel?:string;removeIcon?:'trash'|'dismiss';removing?:boolean};
const INITIAL_CARDS=42;
const BATCH_CARDS=48;
function sameMangaVisual(a:MangaSeed,b:MangaSeed){
 return a===b||(a.id===b.id&&a.source===b.source&&a.title===b.title&&a.coverUrl===b.coverUrl&&a.largeCoverUrl===b.largeCoverUrl&&a.coverHandle===b.coverHandle&&a.contentRating===b.contentRating&&a.chaptersCount===b.chaptersCount);
}
function Progress({value}:{value:number}){
 const {t}=useI18n();
 const percentage=Math.min(100,Math.max(0,value*100));
 return <span className="progress-ring-badge" aria-label={t('library.progressReadAria',{percent:Math.round(percentage)})}><svg className="progress-arc" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" pathLength="100" strokeDasharray={`${percentage} 100`}/></svg>{percentage>=99?<Check size={16} aria-hidden="true"/>:`${Math.round(percentage)}%`}</span>;
}
type GridCardProps={itemKey:string;manga:MangaSeed;subtitle?:string;progress?:number;rank?:number;actions?:ReactNode;hasRemove:boolean;removeLabel?:string;removeIcon?:'trash'|'dismiss';removing?:boolean;mode:ReaderSettings['view_mode'];showProgressBadge:boolean;showChaptersBadge:boolean;showNsfwBadge:boolean;onOpen:(key:string)=>void;onRemove:(key:string)=>void};
const GridCard=memo(function GridCard({itemKey,manga,subtitle,progress,rank,actions,hasRemove,removeLabel,removeIcon,removing,mode,showProgressBadge,showChaptersBadge,showNsfwBadge,onOpen,onRemove}:GridCardProps){
 const {t}=useI18n();
 const showCount=showChaptersBadge&&manga.chaptersCount!==undefined;
 const fallbackRemove=removeIcon==='dismiss'?t('discover.dismissLabel'):t('library.removeFromList');
 return <article className="manga-card">
  <button type="button" className="book" onClick={()=>onOpen(itemKey)} aria-label={manga.title} title={manga.title}><div className="poster-wrap"><CoverImage manga={manga} badge={showNsfwBadge&&['ADULT','PORNOGRAPHIC'].includes(manga.contentRating??'')?'18+':undefined}/>{rank!==undefined&&<span className="discover-rank-badge">#{rank}</span>}{mode==='grid'&&showProgressBadge&&Number.isFinite(progress)&&<Progress value={progress!}/>}{mode==='grid'&&showCount&&<span className="chapter-count-badge" data-chapter-count={manga.chaptersCount}>{manga.chaptersCount} {t('common.chaptersUnit')}</span>}</div><div className="book-meta"><strong className="card-title">{manga.title}</strong>{mode==='list'&&<small>{subtitle||manga.source}{showCount&&<span data-chapter-count={manga.chaptersCount}> · {manga.chaptersCount} {t('common.chaptersUnit')}</span>}</small>}</div>{mode==='list'&&showProgressBadge&&Number.isFinite(progress)&&<Progress value={progress!}/>}</button>
  {hasRemove&&<button type="button" className="remove-card icon-button" data-variant={removeIcon==='dismiss'?'dismiss':'trash'} disabled={removing} aria-label={removeLabel||fallbackRemove} title={removeLabel||fallbackRemove} onClick={()=>onRemove(itemKey)}>{removeIcon==='dismiss'?<ThumbsDown size={14} aria-hidden="true"/>:<Trash2/>}</button>}
  {actions&&<div className="card-actions">{actions}</div>}
 </article>;
},(prev,next)=>(
 prev.itemKey===next.itemKey
 &&prev.mode===next.mode
 &&prev.showProgressBadge===next.showProgressBadge
 &&prev.showChaptersBadge===next.showChaptersBadge
 &&prev.showNsfwBadge===next.showNsfwBadge
 &&prev.subtitle===next.subtitle
 &&prev.progress===next.progress
 &&prev.rank===next.rank
 &&prev.hasRemove===next.hasRemove
 &&prev.removeLabel===next.removeLabel
 &&prev.removeIcon===next.removeIcon
 &&prev.removing===next.removing
 &&prev.actions===next.actions
 &&prev.onOpen===next.onOpen
 &&prev.onRemove===next.onRemove
 &&sameMangaVisual(prev.manga,next.manga)
));
export function MangaGrid({cards,mode='grid',density='medium',columns=3,showProgressBadge=true,showChaptersBadge=true,showNsfwBadge=true,className}:{cards:Card[];mode?:ReaderSettings['view_mode'];density?:ReaderSettings['grid_density'];columns?:number;showProgressBadge?:boolean;showChaptersBadge?:boolean;showNsfwBadge?:boolean;className?:string}){
 const {t}=useI18n();
 const cardMapRef=useRef(new Map<string,Card>());
 const nextMap=new Map<string,Card>();
 for(const c of cards)nextMap.set(c.key,c);
 cardMapRef.current=nextMap;
 const handleOpen=useCallback((key:string)=>{cardMapRef.current.get(key)?.open();},[]);
 const handleRemove=useCallback((key:string)=>{cardMapRef.current.get(key)?.onRemove?.();},[]);
 const [limit,setLimit]=useState(()=>cards.length<=INITIAL_CARDS?cards.length:INITIAL_CARDS);
 const prevMetaRef=useRef({length:cards.length,firstKey:cards[0]?.key});
 useEffect(()=>{
  const prev=prevMetaRef.current;
  const firstKey=cards[0]?.key;
  prevMetaRef.current={length:cards.length,firstKey};
  if(cards.length<=INITIAL_CARDS){
   setLimit(cards.length);
   return;
  }
  const majorReset=(prev.firstKey!==undefined&&firstKey!==prev.firstKey&&cards.length!==prev.length-1)||(prev.length>INITIAL_CARDS&&cards.length<prev.length*0.5);
  if(majorReset){
   setLimit(INITIAL_CARDS);
  }else{
   setLimit(cur=>cur<INITIAL_CARDS?INITIAL_CARDS:cur);
  }
 },[cards]);
 const effectiveLimit=cards.length<=INITIAL_CARDS?cards.length:Math.min(cards.length,limit);
 const hasMore=effectiveLimit<cards.length;
 const sentinelRef=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  if(!hasMore)return;
  const node=sentinelRef.current;
  if(!node)return;
  if(typeof IntersectionObserver==='undefined'){
   setLimit(cards.length);
   return;
  }
  const root=node.closest('.pane, .detail-info-pane, .global-shelf') as Element|null;
  const io=new IntersectionObserver(entries=>{
   if(entries.some(e=>e.isIntersecting)){
    startTransition(()=>{setLimit(cur=>Math.min(cards.length,cur+BATCH_CARDS));});
   }
  },{root,rootMargin:'650px 240px'});
  io.observe(node);
  return()=>io.disconnect();
 },[hasMore,effectiveLimit,cards.length]);
 const visibleCards=hasMore?cards.slice(0,effectiveLimit):cards;
 return <>
  <section aria-label={t('library.gridAria')} className={`manga-grid ${mode} ${density}${className?` ${className}`:''}`} data-columns={mode==='grid'?columns:undefined} style={mode==='grid'?({'--grid-cols':columns} as CSSProperties):undefined}>
   {visibleCards.map(c=><GridCard key={c.key} itemKey={c.key} manga={c.manga} subtitle={c.subtitle} progress={c.progress} rank={c.rank} actions={c.actions} hasRemove={!!c.onRemove} removeLabel={c.removeLabel} removeIcon={c.removeIcon} removing={c.removing} mode={mode} showProgressBadge={showProgressBadge} showChaptersBadge={showChaptersBadge} showNsfwBadge={showNsfwBadge} onOpen={handleOpen} onRemove={handleRemove}/>)}
  </section>
  {hasMore&&<div ref={sentinelRef} className="manga-grid-sentinel" aria-hidden="true" style={{height:1,marginTop:-1,pointerEvents:'none'}}/>}
 </>;
}
