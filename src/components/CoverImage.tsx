// src/components/CoverImage.tsx — TypeScript / React WebView2 / Windows
import {convertFileSrc,isTauri} from '@tauri-apps/api/core';
import {memo,useEffect,useRef,useState} from 'react';
import {api} from '../api';
import type {MangaSeed} from '../types';
import {CoverCache,createLimiter,loadCoverWithFallback} from '../utils';

const SCROLL_ROOT_SELECTOR='.pane, .detail-info-pane, .reader-stage, .modal';
const cache=new CoverCache({maxEntries:800,maxBytes:80*1024*1024,revoke:url=>{setTimeout(()=>{try{URL.revokeObjectURL(url);}catch{}},5000);}});
const limit=createLimiter(24);
const inflight=new Map<string,Promise<string|undefined>>();
const loadedProtocolCovers=new Set<string>();
const MAX_TRACKED_PROTOCOL_COVERS=2000;

let cachedProtocolBase:string|undefined;
function getCoverProtocolBase():string|undefined{
 if(typeof window==='undefined'||!isTauri())return undefined;
 if(cachedProtocolBase)return cachedProtocolBase;
 try{
  cachedProtocolBase=convertFileSrc('cover','kotatsu-cover');
 }catch{
  cachedProtocolBase='http://kotatsu-cover.localhost/cover';
 }
 return cachedProtocolBase;
}

function rememberProtocolCover(url:string){
 if(loadedProtocolCovers.has(url)){
  loadedProtocolCovers.delete(url);
  loadedProtocolCovers.add(url);
  return;
 }
 loadedProtocolCovers.add(url);
 while(loadedProtocolCovers.size>MAX_TRACKED_PROTOCOL_COVERS){
  const oldest=loadedProtocolCovers.values().next().value;
  if(oldest===undefined)break;
  loadedProtocolCovers.delete(oldest);
 }
}

type ObserverBucket={observer:IntersectionObserver;callbacks:WeakMap<Element,()=>void>};
const rootBuckets=new WeakMap<Element,ObserverBucket>();
let fallbackBucket:ObserverBucket|undefined;

function createObserverBucket(root:Element|null):ObserverBucket{
 const callbacks=new WeakMap<Element,()=>void>();
 const observer=new IntersectionObserver(entries=>{
  for(const entry of entries){
   if(!entry.isIntersecting)continue;
   const cb=callbacks.get(entry.target);
   if(cb){
    callbacks.delete(entry.target);
    observer.unobserve(entry.target);
    cb();
   }
  }
 },{root,rootMargin:'1400px 200px'});
 return {observer,callbacks};
}

function observeCover(el:Element,cb:()=>void):()=>void{
 const root=typeof el.closest==='function'?el.closest(SCROLL_ROOT_SELECTOR):null;
 let bucket:ObserverBucket|undefined;
 if(root){
  bucket=rootBuckets.get(root);
  if(!bucket){
   bucket=createObserverBucket(root);
   rootBuckets.set(root,bucket);
  }
 }else{
  bucket=fallbackBucket??(fallbackBucket=createObserverBucket(null));
 }
 bucket.callbacks.set(el,cb);
 bucket.observer.observe(el);
 return()=>{
  bucket.callbacks.delete(el);
  bucket.observer.unobserve(el);
 };
}

function isHttpUrl(value?:string):value is string{
 return !!value&&(value.startsWith('http://')||value.startsWith('https://'));
}

function buildProtocolUrl(base:string,source:string,primary?:string,secondary?:string,coverHandle?:string):string|undefined{
 if(isHttpUrl(primary)){
  const params=new URLSearchParams({source,url:primary});
  if(isHttpUrl(secondary))params.set('fallback',secondary);
  return `${base}?${params.toString()}`;
 }
 if(coverHandle){
  return `${base}?handle=${encodeURIComponent(coverHandle)}`;
 }
 return undefined;
}

function pickUrls(m:Pick<MangaSeed,'source'|'coverUrl'|'largeCoverUrl'|'coverHandle'>,preferLarge:boolean){
 const primary=preferLarge?(m.largeCoverUrl||m.coverUrl):(m.coverUrl||m.largeCoverUrl);
 const secondary=preferLarge?(m.coverUrl&&m.coverUrl!==primary?m.coverUrl:undefined):(m.largeCoverUrl&&m.largeCoverUrl!==primary?m.largeCoverUrl:undefined);
 const key=JSON.stringify([m.source,primary||m.coverHandle,secondary]);
 return {primary,secondary,key};
}

function loadBinary(m:MangaSeed,preferLarge=false){
 const {primary,secondary,key}=pickUrls(m,preferLarge);
 const hit=cache.get(key);
 if(hit)return Promise.resolve(hit);
 const pending=inflight.get(key);
 if(pending)return pending;
 const request=(target?:string,provided?:string)=>{
  if(target)return limit(()=>api.coverBinary({source:m.source,url:target}));
  if(provided)return limit(()=>api.coverBinary({imageHandle:provided}));
  return Promise.resolve(undefined);
 };
 const task=loadCoverWithFallback(()=>request(primary,m.coverHandle),secondary?()=>request(secondary):undefined)
  .then(item=>{if(item){cache.set(key,item);return item.url;}return undefined;},()=>undefined)
  .finally(()=>inflight.delete(key));
 inflight.set(key,task);
 return task;
}

export const CoverImage=memo(function CoverImage({manga,onLoaded,badge,preferLarge=false}:{manga:MangaSeed;onLoaded?:(dataUrl?:string)=>void;badge?:string;preferLarge?:boolean}){
 const ref=useRef<HTMLDivElement>(null);
 const imgRef=useRef<HTMLImageElement>(null);
 const startedAtRef=useRef(0);
 const onLoadedRef=useRef(onLoaded);
 onLoadedRef.current=onLoaded;
 const mangaRef=useRef(manga);
 mangaRef.current=manga;
 const {id,title,source,coverHandle,coverUrl,largeCoverUrl,contentRating}=manga;
 const mangaIdentity=`${source}:${id}`;
 const prevIdentityRef=useRef(mangaIdentity);
 const {primary,secondary,key:cacheKey}=pickUrls(manga,preferLarge);
 const protocolBase=getCoverProtocolBase();
 const protocolUrl=protocolBase?buildProtocolUrl(protocolBase,source,primary,secondary,coverHandle):undefined;
 const syncHit=protocolBase?(protocolUrl&&loadedProtocolCovers.has(protocolUrl)?protocolUrl:undefined):cache.get(cacheKey);
 const [state,setState]=useState<{key:string;url?:string;instant:boolean;loaded:boolean}>(()=>({
  key:cacheKey,
  url:syncHit,
  instant:!!syncHit,
  loaded:!!syncHit,
 }));
 const active=state.key===cacheKey;
 const url=active?state.url:syncHit;
 const instant=active?state.instant:!!syncHit;
 const loaded=active?state.loaded:!!syncHit;
 useEffect(()=>{
  const identityChanged=prevIdentityRef.current!==mangaIdentity;
  prevIdentityRef.current=mangaIdentity;
  if(syncHit){
   if(!active||state.url!==syncHit||!state.loaded){
    setState({key:cacheKey,url:syncHit,instant:true,loaded:true});
   }
   onLoadedRef.current?.(syncHit);
   return;
  }
  if(identityChanged){
   onLoadedRef.current?.(undefined);
  }
  if(protocolBase&&!protocolUrl){
   if(!active||state.url!==undefined||state.loaded){
    setState({key:cacheKey,url:undefined,instant:false,loaded:false});
   }
   onLoadedRef.current?.(undefined);
   return;
  }
  if(active&&state.url!==undefined){
   setState({key:cacheKey,url:undefined,instant:false,loaded:false});
  }
  const el=ref.current;if(!el)return;
  let alive=true;
  const start=()=>{
   if(!alive)return;
   startedAtRef.current=performance.now();
   if(protocolUrl){
    setState({key:cacheKey,url:protocolUrl,instant:false,loaded:false});
    return;
   }
   const cur=mangaRef.current;
   void loadBinary({id:cur.id,title:cur.title,source:cur.source,coverHandle:cur.coverHandle,coverUrl:cur.coverUrl,largeCoverUrl:cur.largeCoverUrl,url:'',publicUrl:''},preferLarge).then(value=>{
    if(alive)setState({key:cacheKey,url:value,instant:!!value&&(performance.now()-startedAtRef.current<22),loaded:false});
   });
  };
  if(typeof IntersectionObserver==='undefined'){
   start();
   return()=>{alive=false;};
  }
  const unobserve=observeCover(el,start);
  return()=>{alive=false;unobserve();};
 },[mangaIdentity,preferLarge,cacheKey,protocolBase,protocolUrl]);
 const coverState=url?(loaded?'ready':'loading'):'placeholder';
 const monogram=(!url||!loaded)?(title.trim().split(/\s+/).slice(0,2).map(w=>Array.from(w)[0]).join('').toLocaleUpperCase()||'K'):'';
 useEffect(()=>{
  const img=imgRef.current;
  if(!url||loaded||!img||!img.complete||img.naturalWidth<=0)return;
  if(protocolBase)rememberProtocolCover(url);
  const wasFast=startedAtRef.current>0&&(performance.now()-startedAtRef.current<22);
  setState(s=>s.key===cacheKey&&s.url===url?(s.loaded?s:{...s,instant:s.instant||wasFast,loaded:true}):{key:cacheKey,url,instant:wasFast,loaded:true});
  onLoadedRef.current?.(url);
 },[url,loaded,cacheKey,protocolBase]);
 return <div ref={ref} className="cover poster" data-cover-state={coverState} data-instant={instant?'true':undefined} data-nsfw={['ADULT','PORNOGRAPHIC'].includes(contentRating??'')?'true':undefined} aria-hidden="true">{(!url||!loaded)&&<><b>{monogram}</b><small>{source}</small></>}{url&&<img ref={imgRef} alt="" decoding="async" src={url} onLoad={()=>{if(protocolBase&&url)rememberProtocolCover(url);const wasFast=startedAtRef.current>0&&(performance.now()-startedAtRef.current<22);setState(s=>s.key===cacheKey&&s.url===url?(s.loaded?s:{...s,instant:s.instant||wasFast,loaded:true}):{key:cacheKey,url,instant:wasFast,loaded:true});onLoadedRef.current?.(url);}} onError={()=>{if(protocolBase&&url)loadedProtocolCovers.delete(url);setState({key:cacheKey,url:undefined,instant:false,loaded:false});onLoadedRef.current?.(undefined);}}/>}{badge&&<span className="cover-badge">{badge}</span>}</div>;
});
