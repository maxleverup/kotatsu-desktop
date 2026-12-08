// src/components/DiscoveryShelf.tsx — React / WebView2 / Windows
import {memo,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {ArrowLeftRight,Search,X} from 'lucide-react';
import {api} from '../api';
import type {AlternativeSortOrder,Alternatives,Related,MangaSeed} from '../types';
import {sortAlternativesClient} from '../utils';
import {knownCount,type ChapterCounts} from '../chapterFilter';
import {CoverImage} from './CoverImage';
import {SourceFavicon} from './SourceFavicon';
import {useBackHandler} from '../backNavigation';
import {useI18n} from '../i18n';

export type DiscoveryKind='alternatives'|'related'|'replace';
export type DiscoveryTrigger={kind:DiscoveryKind;seq:number};
type Props={
  active?:boolean;
  manga:MangaSeed;
  sourceTitle?:string;
  sourceTitles?:ReadonlyMap<string,string>;
  handle?:string;
  detailLoaded?:boolean;
  chapterCounts?:ChapterCounts;
  referenceChapters?:number;
  locale?:string;
  sources:string[];
  dismissedKeys?:ReadonlySet<string>;
  showChaptersBadge?:boolean;
  triggerRequest?:DiscoveryTrigger;
  onOpen:(m:MangaSeed)=>void;
  onReplace?:(m:MangaSeed)=>Promise<void>;
};
type Result = {kind:'alternatives'|'replace';data:Alternatives}|{kind:'related';data:Related};

const RelatedCard=memo(function RelatedCard({m,chapterCounts,showChaptersBadge=true,onOpen}:{m:MangaSeed;chapterCounts?:ChapterCounts;showChaptersBadge?:boolean;onOpen:(m:MangaSeed)=>void}){
  const {t}=useI18n();
  const count=chapterCounts?knownCount(m,chapterCounts):m.chaptersCount;
  return <button type="button" className="detail-related-card" onClick={()=>onOpen(m)} title={`${m.title} (${m.source})`}>
    <div className="poster-wrap">
      <CoverImage manga={m} badge={['ADULT','PORNOGRAPHIC'].includes(m.contentRating??'')?'18+':undefined}/>
      {showChaptersBadge&&count!==undefined&&<span className="chapter-count-badge" data-chapter-count={count}>{count} {t('common.chaptersUnit')}</span>}
    </div>
    <strong className="detail-related-title">{m.title}</strong>
  </button>;
});

export const DiscoveryShelf=memo(function DiscoveryShelf({active=true,manga,sourceTitle,sourceTitles,handle,detailLoaded,chapterCounts,referenceChapters,locale,sources,dismissedKeys,showChaptersBadge=true,triggerRequest,onOpen,onReplace}:Props){
  const {t:tr}=useI18n();
  const [mode,M]=useState<DiscoveryKind>(),[title,Q]=useState(manga.title.slice(0,250)),[result,R]=useState<Result>(),[error,E]=useState(''),[busy,B]=useState(false),[replacing,setReplacing]=useState<string>('');
  const [confirmCandidate,setConfirmCandidate]=useState<MangaSeed>();
  const [sortOrder,setSortOrder]=useState<AlternativeSortOrder>('BEST_MATCH');
  const relatedPayload=useMemo(()=>({
    mangaHandle:handle,
    source:manga.source,
    url:manga.url||undefined,
    title:manga.title.slice(0,250),
    altTitles:manga.altTitles?.slice(0,8).map(t=>t.slice(0,250)),
    authors:manga.authors?.slice(0,8),
    tags:manga.tags?.slice(0,40),
    contentRating:manga.contentRating,
    locale,
    sources:sources.slice(0,45),
    excludeKeys:[...(dismissedKeys??[])].slice(0,120),
  }),[handle,manga.source,manga.url,manga.title,manga.altTitles,manga.authors,manga.tags,manga.contentRating,locale,sources,dismissedKeys]);
  const [inlineRelated,setInlineRelated]=useState<Related|undefined>(()=>handle?api.peekRelated(relatedPayload):undefined),[inlineLoading,setInlineLoading]=useState(false);
  const [inlineAttempted,setInlineAttempted]=useState(false);
  const request=useRef(0),inlineKey=useRef('');
  useEffect(()=>()=>{request.current++;},[]);
  useEffect(()=>{Q(manga.title.slice(0,250));},[manga.title]);
  useBackHandler(active&&!!confirmCandidate,74,()=>{if(!replacing)setConfirmCandidate(undefined);});
  useBackHandler(active&&!!mode&&!confirmCandidate,72,()=>{request.current++;B(false);E('');M(undefined);});
  useEffect(()=>{
    if(!active||!confirmCandidate)return;
    const onKey=(e:KeyboardEvent)=>{
      if(e.key==='Escape'&&!replacing){e.preventDefault();e.stopImmediatePropagation();setConfirmCandidate(undefined);}
    };
    window.addEventListener('keydown',onKey,true);
    return()=>window.removeEventListener('keydown',onKey,true);
  },[active,confirmCandidate,replacing]);

  const fetchRelated=useCallback(()=>api.related(relatedPayload),[relatedPayload]);
  const fetchRelatedRef=useRef(fetchRelated);fetchRelatedRef.current=fetchRelated;

  useEffect(()=>{
    if(!active||!detailLoaded||!handle)return;
    const key=`${manga.source}:${manga.id}:${handle}`;
    if(inlineKey.current===key)return;
    const cached=api.peekRelated(relatedPayload);
    if(cached&&cached.items.length>0){
      inlineKey.current=key;
      setInlineRelated(cached);
      setInlineLoading(false);
      setInlineAttempted(true);
      return;
    }
    let alive=true,rafId=0;
    const start=()=>{
      if(!alive||inlineKey.current===key)return;
      inlineKey.current=key;
      setInlineLoading(true);
      void fetchRelatedRef.current().then(data=>{
        if(alive)setInlineRelated(data);
      },()=>{/* Keep inline shelf quiet on protected/offline sources, matching Android. */}).finally(()=>{
        if(alive){setInlineLoading(false);setInlineAttempted(true);}
      });
    };
    rafId=requestAnimationFrame(start);
    return()=>{alive=false;if(rafId)cancelAnimationFrame(rafId);};
  },[active,detailLoaded,handle,manga.source,manga.id,relatedPayload]);

  const run=async(kind:DiscoveryKind)=>{
    if(kind!=='related'&&!title.trim())return;
    const id=++request.current;
    M(kind);B(true);E('');
    if(kind==='related'){
      const immediate=inlineRelated?.items.length?inlineRelated:api.peekRelated(relatedPayload);
      if(immediate?.items.length){
        R({kind:'related',data:immediate});setInlineRelated(immediate);B(false);return;
      }
    }
    R(undefined);
    try{
      const found:Result=kind==='related'
        ?{kind,data:await fetchRelated()}
        :{kind,data:await api.alternatives({
          title:title.trim(),
          altTitles:title.trim()===manga.title.trim()?manga.altTitles?.slice(0,8).map(t=>t.slice(0,250)):undefined,
          excludeSource:manga.source,
          sources:sources.slice(0,45),
          locale,
          sortOrder,
          referenceChapters,
          seedCoverUrl:manga.largeCoverUrl||manga.coverUrl,
        })};
      if(request.current===id){
        R(found);
        if(found.kind==='related')setInlineRelated(found.data);
      }
    }catch(e){if(request.current===id)E(String(e));}finally{if(request.current===id)B(false);}
  };

  useEffect(()=>{if(triggerRequest?.seq)void run(triggerRequest.kind);},[triggerRequest?.seq]);

  const close=()=>{request.current++;setConfirmCandidate(undefined);M(undefined);B(false);R(undefined);E('');};
  const inlineItems=useMemo(()=>(inlineRelated?.items??[]).filter(m=>!dismissedKeys?.has(`${m.source}:${m.id}`)),[inlineRelated,dismissedKeys]);
  const visibleItems=useMemo(()=>{
    if(!result)return [];
    if(result.kind==='related')return result.data.items.filter(m=>!dismissedKeys?.has(`${m.source}:${m.id}`));
    return sortAlternativesClient(result.data.items,sortOrder,referenceChapters);
  },[result,dismissedKeys,sortOrder,referenceChapters]);
  const heading=mode==='related'?tr('discovery.relatedTitle'):tr('migrate.title');
  const sourceLabelFor=(src:string)=>sourceTitles?.get(src)??src;
  const confirmMigration=(candidate:MangaSeed)=>{
    if(!onReplace||replacing)return;
    const key=`${candidate.source}:${candidate.id}`;
    setReplacing(key);E('');
    void onReplace(candidate).then(()=>{setConfirmCandidate(undefined);close();},e=>{setConfirmCandidate(undefined);E(String(e));}).finally(()=>setReplacing(''));
  };

  return <>
    {mode&&<section className="detail-discovery section-panel" aria-label={heading}>
      <div className="discovery-header"><h2>{heading}</h2><button type="button" className="icon-button" aria-label={tr('discovery.closeHeading',{heading})} title={tr('common.close')} onClick={close}><X aria-hidden="true"/></button></div>
      <div className="discovery-results">
        {mode!=='related'&&<>
          <form className="discovery-search" onSubmit={e=>{e.preventDefault();void run(mode);}}><input aria-label={tr('discovery.altSearchAria')} value={title} maxLength={250} onChange={e=>Q(e.target.value)}/><button type="submit" aria-label={tr('discovery.altSearchBtn')} disabled={busy||!title.trim()}><Search/></button></form>
          <div className="discovery-sorts" role="group" aria-label={tr('discovery.altSortAria')}>
            <button type="button" className="filter-pill" aria-pressed={sortOrder==='BEST_MATCH'} onClick={()=>setSortOrder('BEST_MATCH')}>{tr('discovery.sortBestMatch')}</button>
            <button type="button" className="filter-pill" aria-pressed={sortOrder==='MOST_CHAPTERS'} onClick={()=>setSortOrder('MOST_CHAPTERS')}>{tr('discovery.sortMostChapters')}</button>
            {!!referenceChapters&&referenceChapters>0&&<button type="button" className="filter-pill" aria-pressed={sortOrder==='CLOSEST_CHAPTER_COUNT'} onClick={()=>setSortOrder('CLOSEST_CHAPTER_COUNT')}>{tr('discovery.sortClosestChapters',{count:referenceChapters})}</button>}
          </div>
        </>}
        {busy&&<p role="status">{mode==='related'?tr('discovery.searchingRelated'):tr('discovery.searchingAlternatives')}</p>}
        {error&&<p role="alert">{error} <button type="button" onClick={()=>void run(mode)}>{tr('common.retry')}</button></p>}
        {result&&<><p className="discovery-caption" role="status">{result.kind==='related'?(result.data.strategy==='multi_source'?tr('discovery.captionMultiSource',{count:result.data.searchedSources??1}):result.data.strategy==='tags'?tr('discovery.captionTags'):tr('discovery.captionRelated')):(result.data.failedSources?tr('discovery.captionAlternativesFailed',{searched:result.data.searchedSources,failed:result.data.failedSources}):tr('discovery.captionAlternatives',{searched:result.data.searchedSources}))}</p>
        {!visibleItems.length?<p>{result.kind==='related'?tr('discovery.emptyRelated'):tr('discovery.emptyAlternatives')}</p>:<ul>{visibleItems.map(m=>{
          const key=`${m.source}:${m.id}`;
          const srcLabel=sourceLabelFor(m.source);
          const count=m.chaptersCount;
          const diff=count!==undefined&&referenceChapters!==undefined&&referenceChapters>0?count-referenceChapters:undefined;
          const extraParts:string[]=[];
          if('coverMatch' in m&&m.coverMatch)extraParts.push(tr('discovery.coverMatch'));
          if('matchReason' in m&&m.matchReason)extraParts.push(m.matchReason);
          else if('matchScore' in m&&typeof m.matchScore==='number')extraParts.push(m.matchScore>=.98?tr('discovery.titleExact'):tr('discovery.titleSimilar'));
          if(result.kind!=='related'&&onReplace){
            const noChapters=count===0;
            return <li key={key} className="discovery-replace-row">
              <button type="button" onClick={()=>onOpen(m)}>
                <CoverImage manga={m}/>
                <span>
                  <strong>{m.title}</strong>
                  <small className="discovery-meta-line">
                    <span className="discovery-source-chip"><SourceFavicon source={m.source} title={srcLabel} size="sm"/>{srcLabel}</span>
                    {count!==undefined&&<span> · {count} {tr('common.chaptersUnit')}</span>}
                    {diff!==undefined&&diff!==0&&<span className={`discovery-ch-diff ${diff>0?'is-more':'is-less'}`}>{diff>0?` ▲ +${diff}`:` ▼ ${diff}`}</span>}
                    {extraParts.length>0&&<span> · {extraParts.join(' · ')}</span>}
                  </small>
                </span>
              </button>
              <button type="button" className="primary" disabled={!!replacing||noChapters} title={noChapters?tr('migrate.noChapters'):tr('migrate.title')} onClick={()=>setConfirmCandidate(m)}>{replacing===key?tr('migrate.busy'):tr('migrate.action')}</button>
            </li>;
          }
          const matchLabel=[srcLabel,count!==undefined?`${count} ${tr('common.chaptersUnit')}`:'',...extraParts].filter(Boolean).join(' · ');
          return <li key={key}><button type="button" onClick={()=>onOpen(m)}><CoverImage manga={m}/><span><strong>{m.title}</strong><small>{matchLabel}</small></span></button></li>;
        })}</ul>}</>}
      </div>
    </section>}
    {confirmCandidate&&<div className="migrate-confirm-backdrop" onClick={()=>{if(!replacing)setConfirmCandidate(undefined);}}>
      <div className="migrate-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="migrate-dialog-title" onClick={e=>e.stopPropagation()}>
        <div className="migrate-confirm-head">
          <div className="reader-guide-icon" aria-hidden="true"><ArrowLeftRight size={20}/></div>
          <h2 id="migrate-dialog-title">{tr('migrate.title')}</h2>
        </div>
        <p className="migrate-confirm-body">{tr('migrate.confirmMessage',{oldTitle:manga.title,oldSource:sourceTitle??sourceLabelFor(manga.source),newTitle:confirmCandidate.title,newSource:sourceLabelFor(confirmCandidate.source)})}</p>
        <div className="migrate-confirm-actions">
          <button type="button" disabled={!!replacing} onClick={()=>setConfirmCandidate(undefined)}>{tr('common.cancel')}</button>
          <button type="button" className="primary" disabled={!!replacing} onClick={()=>confirmMigration(confirmCandidate)}>{replacing?tr('migrate.busy'):tr('migrate.action')}</button>
        </div>
      </div>
    </div>}
    {mode!=='related'&&(inlineLoading||inlineItems.length>0||(detailLoaded&&inlineAttempted))&&<section className="detail-related-shelf" aria-label={tr('discovery.relatedTitle')}>
      <div className="detail-related-head">
        <h2>{tr('discovery.relatedTitle')}</h2>
        {inlineItems.length>0?<button type="button" className="detail-link" onClick={()=>void run('related')}>{tr('discovery.viewAll')}</button>:!inlineLoading&&<button type="button" className="detail-link" onClick={()=>void run('related')}>{tr('discovery.loadRelated')}</button>}
      </div>
      {inlineLoading&&!inlineItems.length?<p className="muted" role="status">{tr('discovery.searchingRelatedShort')}</p>:inlineItems.length>0?<div className="detail-related-track">
        {inlineItems.slice(0,12).map(m=><RelatedCard key={`${m.source}:${m.id}`} m={m} chapterCounts={chapterCounts} showChaptersBadge={showChaptersBadge} onOpen={onOpen}/>)}
      </div>:null}
    </section>}
  </>;
});
