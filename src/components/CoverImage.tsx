// src/components/CoverImage.tsx — TypeScript / React WebView2 / Windows
import {useEffect,useRef,useState} from 'react';
import {api} from '../api';
import type {MangaSeed} from '../types';
import {CoverCache,createLimiter,loadCoverWithFallback} from '../utils';

const cache=new CoverCache({maxEntries:800,maxBytes:80*1024*1024,revoke:url=>{setTimeout(()=>{try{URL.revokeObjectURL(url);}catch{}},5000);}});
const limit=createLimiter(24);
const inflight=new Map<string,Promise<string|undefined>>();

function pickUrls(m:MangaSeed,preferLarge:boolean){
 const primary=preferLarge?(m.largeCoverUrl||m.coverUrl):(m.coverUrl||m.largeCoverUrl);
 const secondary=preferLarge?(m.coverUrl&&m.coverUrl!==primary?m.coverUrl:undefined):(m.largeCoverUrl&&m.largeCoverUrl!==primary?m.largeCoverUrl:undefined);
 const key=JSON.stringify([m.source,primary||m.coverHandle,secondary]);
 return {primary,secondary,key};
}

function load(m:MangaSeed,preferLarge=false){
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

export function CoverImage({manga,onLoaded,badge,preferLarge=false}:{manga:MangaSeed;onLoaded?:(dataUrl?:string)=>void;badge?:string;preferLarge?:boolean}){
 const ref=useRef<HTMLDivElement>(null);
 const {id,title,source,coverHandle,coverUrl,largeCoverUrl}=manga;
 const cacheKey=pickUrls(manga,preferLarge).key;
 const [state,setState]=useState<{key:string;url?:string;instant:boolean;loaded:boolean}>(()=>{
  const hit=cache.get(cacheKey);
  return {key:cacheKey,url:hit,instant:!!hit,loaded:!!hit};
 });
 const syncHit=state.key===cacheKey?undefined:cache.get(cacheKey);
 const url=state.key===cacheKey?state.url:syncHit;
 const instant=state.key===cacheKey?state.instant:!!syncHit;
 const loaded=state.key===cacheKey?state.loaded:!!syncHit;
 useEffect(()=>{
  const hit=cache.get(cacheKey);
  if(hit){setState({key:cacheKey,url:hit,instant:true,loaded:true});return;}
  const el=ref.current;if(!el)return;
  let alive=true;setState({key:cacheKey,url:undefined,instant:false,loaded:false});
  let io:IntersectionObserver|undefined;
  const start=()=>{
   io?.disconnect();
   const startedAt=performance.now();
   void load({id,title,source,coverHandle,coverUrl,largeCoverUrl,url:'',publicUrl:''},preferLarge).then(value=>{
    if(alive)setState({key:cacheKey,url:value,instant:!!value&&(performance.now()-startedAt<22),loaded:false});
   });
  };
  if(typeof IntersectionObserver==='undefined')start();
  else{
   let root:Element|null=null;
   for(let p=el.parentElement;p&&p!==document.body&&p!==document.documentElement;p=p.parentElement){
    const s=getComputedStyle(p);
    if(s.overflowY==='auto'||s.overflowY==='scroll'||s.overflowX==='auto'||s.overflowX==='scroll'){root=p;break;}
   }
   io=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting))start();},{root,rootMargin:'1400px 200px'});
   io.observe(el);
  }
  return()=>{alive=false;io?.disconnect();};
 },[id,title,source,coverHandle,coverUrl,largeCoverUrl,preferLarge,cacheKey]);
 const monogram=title.trim().split(/\s+/).slice(0,2).map(w=>Array.from(w)[0]).join('').toLocaleUpperCase();
 useEffect(()=>{onLoaded?.(undefined);},[id,source,coverHandle,coverUrl,largeCoverUrl,onLoaded]);
 const coverState=url?(loaded?'ready':'loading'):'placeholder';
 return <div ref={ref} className="cover poster" data-cover-state={coverState} data-instant={instant?'true':undefined} data-nsfw={['ADULT','PORNOGRAPHIC'].includes(manga.contentRating??'')?'true':undefined} aria-hidden="true">{(!url||!loaded)&&<><b>{monogram||'K'}</b><small>{source}</small></>}{url&&<img alt="" decoding="async" src={url} onLoad={()=>{setState(s=>s.key===cacheKey&&s.url===url?{...s,loaded:true}:s);onLoaded?.(url);}} onError={()=>{setState({key:cacheKey,url:undefined,instant:false,loaded:false});onLoaded?.(undefined);}}/>}{badge&&<span className="cover-badge">{badge}</span>}</div>;
}
