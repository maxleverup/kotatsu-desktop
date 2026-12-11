// src/chapterFilter.ts — TypeScript / React WebView2 / Windows
import type {MangaSeed} from './types';

export const CHAPTER_PRESETS = [0,20,50,100,200,500];
export type ChapterCounts = Readonly<Record<string,number>>;
export const countKey = ({source,id}:Pick<MangaSeed,'source'|'id'>) => `${source}:${id}`;
export const parseMinChapters = (value:string|number) => {
 const n=Number(value);return Number.isNaN(n)?0:Math.max(0,Math.min(100000,Math.trunc(n)));
};
export const knownCount = (m:MangaSeed,counts:ChapterCounts) => counts[countKey(m)]??m.chaptersCount;
export const withChapterCount = (m:MangaSeed,counts:ChapterCounts):MangaSeed => ({...m,chaptersCount:knownCount(m,counts)});

const CHAPTER_CACHE_KEY = 'kotatsu.chapterCounts.v2';
const LEGACY_CHAPTER_CACHE_KEY = 'kotatsu.chapterCounts.v1';
const CHAPTER_CACHE_LIMIT = 2500;

function defaultStorage<K extends keyof Storage>(_method:K):Pick<Storage,K>|undefined{
 try{return typeof localStorage!=='undefined'?localStorage:undefined;}catch{return undefined;}
}

export function loadCachedChapterCounts(storage?:Pick<Storage,'getItem'>):Record<string,number>{
 try{
  const store=storage??defaultStorage('getItem');
  if(!storage&&typeof localStorage!=='undefined'){
   try{localStorage.removeItem(LEGACY_CHAPTER_CACHE_KEY);}catch{/* ignore storage removal errors */}
  }
  const raw=store?.getItem(CHAPTER_CACHE_KEY);
  if(!raw)return {};
  const parsed=JSON.parse(raw) as unknown;
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return {};
  const out:Record<string,number>={};
  let count=0;
  for(const [k,v] of Object.entries(parsed)){
   if(typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=100000&&k.includes(':')){
    out[k]=v;
    if(++count>=CHAPTER_CACHE_LIMIT)break;
   }
  }
  return out;
 }catch{return {};}
}

export function saveCachedChapterCounts(counts:ChapterCounts,storage?:Pick<Storage,'setItem'>){
 try{
  const store=storage??defaultStorage('setItem');
  if(!store)return;
  const entries=Object.entries(counts).filter(([k,v])=>k.includes(':')&&typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=100000);
  const bounded=entries.length>CHAPTER_CACHE_LIMIT?entries.slice(-CHAPTER_CACHE_LIMIT):entries;
  store.setItem(CHAPTER_CACHE_KEY,JSON.stringify(Object.fromEntries(bounded)));
 }catch{/* ignore quota or storage errors */}
}
export function filterByChapterCount<T extends MangaSeed>(rows:readonly T[],counts:ChapterCounts,minimum=0,sort=false,failures:ReadonlySet<string>=new Set()) {
 let checked=0,matched=0,excluded=0,pending=0,unavailable=0;
 const ranked=rows.flatMap(item=>{
  const count=knownCount(item,counts);
  if(count===undefined){if(failures.has(countKey(item)))unavailable++;else pending++;}
  else {checked++;if(count>=minimum)matched++;else excluded++;}
  return minimum>0&&(count===undefined||count<minimum)?[]:[{item,count}];
 });
 if(sort)ranked.sort((a,b)=>(b.count??-1)-(a.count??-1));
 return {items:ranked.map(row=>row.item),checked,matched,excluded,pending,unavailable};
}
