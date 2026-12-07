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
  const count=chapterCounts?knownCount(m,chapterCounts):m.chaptersCount;
  return <button type="button" className="detail-related-card" onClick={()=>onOpen(m)} title={`${m.title} (${m.source})`}>
    <div className="poster-wrap">
      <CoverImage manga={m} badge={['ADULT','PORNOGRAPHIC'].includes(m.contentRating??'')?'18+':undefined}/>
      {showChaptersBadge&&count!==undefined&&<span className="chapter-count-badge" data-chapter-count={count}>{count} chương</span>}
    </div>
    <strong className="detail-related-title">{m.title}</strong>
  </button>;
});

export const DiscoveryShelf=memo(function DiscoveryShelf({active=true,manga,sourceTitle,sourceTitles,handle,detailLoaded,chapterCounts,referenceChapters,locale,sources,dismissedKeys,showChaptersBadge=true,triggerRequest,onOpen,onReplace}:Props){
  const {t:tr}=useI18n();
  const [mode,M]=useState<DiscoveryKind>(),[title,Q]=useState(manga.title.slice(0,250)),[result,R]=useState<Result>(),[error,E]=useState(''),[busy,B]=useState(false),[replacing,setReplacing]=useState<string>('');
  const [confirmCandidate,setConfirmCandidate]=useState<MangaSeed>();
  const [sortOrder,setSortOrder]=useState<AlternativeSortOrder>('BEST_MATCH');
  const [inlineRelated,setInlineRelated]=useState<Related>(),[inlineLoading,setInlineLoading]=useState(false);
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

  const fetchRelated=useCallback(()=>api.related({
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
  const fetchRelatedRef=useRef(fetchRelated);fetchRelatedRef.current=fetchRelated;

  useEffect(()=>{
    if(!active||!detailLoaded||!handle)return;
    const key=`${manga.source}:${manga.id}:${handle}`;
    if(inlineKey.current===key)return;
    let alive=true,rafId=0,timerId:number|undefined;
    const start=()=>{
      if(!alive||inlineKey.current===key)return;
      inlineKey.current=key;
      setInlineLoading(true);
      void fetchRelatedRef.current().then(data=>{
        if(alive)setInlineRelated(data);
      },()=>{/* Keep inline shelf quiet on protected/offline sources, matching Android. */}).finally(()=>{
        if(alive)setInlineLoading(false);
      });
    };
    rafId=requestAnimationFrame(()=>{
      if(!alive)return;
      timerId=window.setTimeout(start,120);
    });
    return()=>{alive=false;if(rafId)cancelAnimationFrame(rafId);if(timerId!==undefined)window.clearTimeout(timerId);};
  },[active,detailLoaded,handle,manga.source,manga.id]);

  const run=async(kind:DiscoveryKind)=>{
    if(kind!=='related'&&!title.trim())return;
    const id=++request.current;
    M(kind);B(true);E('');
    if(kind==='related'&&inlineRelated?.items.length){
      R({kind:'related',data:inlineRelated});B(false);return;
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
  const heading=mode==='related'?'Truyện tranh liên quan':tr('migrate.title');
  const sourceLabelFor=(src:string)=>sourceTitles?.get(src)??src;
  const confirmMigration=(candidate:MangaSeed)=>{
    if(!onReplace||replacing)return;
    const key=`${candidate.source}:${candidate.id}`;
    setReplacing(key);E('');
    void onReplace(candidate).then(()=>{setConfirmCandidate(undefined);close();},e=>{setConfirmCandidate(undefined);E(String(e));}).finally(()=>setReplacing(''));
  };

  return <>
    {mode&&<section className="detail-discovery section-panel" aria-label={heading}>
      <div className="discovery-header"><h2>{heading}</h2><button type="button" className="icon-button" aria-label={`Đóng ${heading}`} title="Đóng" onClick={close}><X aria-hidden="true"/></button></div>
      <div className="discovery-results">
        {mode!=='related'&&<>
          <form className="discovery-search" onSubmit={e=>{e.preventDefault();void run(mode);}}><input aria-label="Tên truyện cần tìm ở nguồn khác" value={title} maxLength={250} onChange={e=>Q(e.target.value)}/><button type="submit" aria-label="Tìm theo tên" disabled={busy||!title.trim()}><Search/></button></form>
          <div className="discovery-sorts" role="group" aria-label="Sắp xếp bản thay thế">
            <button type="button" className="filter-pill" aria-pressed={sortOrder==='BEST_MATCH'} onClick={()=>setSortOrder('BEST_MATCH')}>Khớp nhất</button>
            <button type="button" className="filter-pill" aria-pressed={sortOrder==='MOST_CHAPTERS'} onClick={()=>setSortOrder('MOST_CHAPTERS')}>Nhiều chương</button>
            {!!referenceChapters&&referenceChapters>0&&<button type="button" className="filter-pill" aria-pressed={sortOrder==='CLOSEST_CHAPTER_COUNT'} onClick={()=>setSortOrder('CLOSEST_CHAPTER_COUNT')}>Gần {referenceChapters} chương</button>}
          </div>
        </>}
        {busy&&<p role="status">{mode==='related'?'Đang tìm truyện tranh liên quan theo nguồn gốc, cộng đồng và thể loại…':'Đang tìm và đối chiếu bìa / số chương ở các nguồn khác…'}</p>}
        {error&&<p role="alert">{error} <button type="button" onClick={()=>void run(mode)}>Thử lại</button></p>}
        {result&&<><p className="discovery-caption" role="status">{result.kind==='related'?(result.data.strategy==='multi_source'?`Đã tìm trên ${result.data.searchedSources??1} nguồn cùng ngôn ngữ và xếp hạng theo thể loại chung.`:result.data.strategy==='tags'?'Gợi ý theo độ trùng thể loại trên nguồn.':'Gợi ý liên quan từ nguồn và thể loại chung.'):`Đã tìm ở ${result.data.searchedSources} nguồn${result.data.failedSources?` · ${result.data.failedSources} nguồn không phản hồi`:''}.`}</p>
        {!visibleItems.length?<p>{result.kind==='related'?'Chưa tìm thấy truyện tương đồng phù hợp.':'Không tìm thấy bản phù hợp. Thử tên khác hoặc tên gốc.'}</p>:<ul>{visibleItems.map(m=>{
          const key=`${m.source}:${m.id}`;
          const srcLabel=sourceLabelFor(m.source);
          const count=m.chaptersCount;
          const diff=count!==undefined&&referenceChapters!==undefined&&referenceChapters>0?count-referenceChapters:undefined;
          const extraParts:string[]=[];
          if('coverMatch' in m&&m.coverMatch)extraParts.push('Trùng bìa');
          if('matchReason' in m&&m.matchReason)extraParts.push(m.matchReason);
          else if('matchScore' in m&&typeof m.matchScore==='number')extraParts.push(m.matchScore>=.98?'Trùng tên':'Tên gần giống');
          if(result.kind!=='related'&&onReplace){
            const noChapters=count===0;
            return <li key={key} className="discovery-replace-row">
              <button type="button" onClick={()=>onOpen(m)}>
                <CoverImage manga={m}/>
                <span>
                  <strong>{m.title}</strong>
                  <small className="discovery-meta-line">
                    <span className="discovery-source-chip"><SourceFavicon source={m.source} title={srcLabel} size="sm"/>{srcLabel}</span>
                    {count!==undefined&&<span> · {count} chương</span>}
                    {diff!==undefined&&diff!==0&&<span className={`discovery-ch-diff ${diff>0?'is-more':'is-less'}`}>{diff>0?` ▲ +${diff}`:` ▼ ${diff}`}</span>}
                    {extraParts.length>0&&<span> · {extraParts.join(' · ')}</span>}
                  </small>
                </span>
              </button>
              <button type="button" className="primary" disabled={!!replacing||noChapters} title={noChapters?tr('migrate.noChapters'):tr('migrate.title')} onClick={()=>setConfirmCandidate(m)}>{replacing===key?tr('migrate.busy'):tr('migrate.action')}</button>
            </li>;
          }
          const matchLabel=[srcLabel,count!==undefined?`${count} chương`:'',...extraParts].filter(Boolean).join(' · ');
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
    {mode!=='related'&&(inlineLoading||inlineItems.length>0)&&<section className="detail-related-shelf" aria-label="Truyện tranh liên quan">
      <div className="detail-related-head">
        <h2>Truyện tranh liên quan</h2>
        {inlineItems.length>0&&<button type="button" className="detail-link" onClick={()=>void run('related')}>Xem tất cả</button>}
      </div>
      {inlineLoading&&!inlineItems.length?<p className="muted" role="status">Đang tìm truyện tranh liên quan…</p>:<div className="detail-related-track">
        {inlineItems.slice(0,12).map(m=><RelatedCard key={`${m.source}:${m.id}`} m={m} chapterCounts={chapterCounts} showChaptersBadge={showChaptersBadge} onOpen={onOpen}/>)}
      </div>}
    </section>}
  </>;
});
