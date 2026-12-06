// src/utils.ts — TypeScript / React WebView2 / Windows
import type {TagItem} from './types';

export function dedupeTags(tags: readonly TagItem[]): TagItem[] {
  const seen = new Set<string>();
  return tags.filter(({key,title}) => {
    const name = title.normalize('NFKC').trim().toLowerCase();
    const identity = JSON.stringify([key,name]);
    if (!name || seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}
export function cleanDescription(raw?:string|null):string[] {
  if(!raw)return [];
  const plain=raw.replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'').replace(/<\/?(?:p|div|li|br)\b[^>]*>/gi,'\n').replace(/<\/?[a-z][^>]*>/gi,'');
  return plain.split(/\n+/).map(v=>v.replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g,(_,k:string)=>({'amp':'&','lt':'<','gt':'>','quot':'"','apos':"'",'nbsp':' ','#39':"'"}[k]??'')).trim()).filter(Boolean);
}
export function groupHistoryByDate<T extends {updated_at?:number}>(rows:T[],now=Date.now()) {
  const day=new Date(now);day.setHours(0,0,0,0);
  const yesterday=new Date(day);yesterday.setDate(day.getDate()-1);
  const week=new Date(day);week.setDate(day.getDate()-((day.getDay()+6)%7));
  const groups=[{title:'Hôm nay',items:[] as T[]},{title:'Hôm qua',items:[] as T[]},{title:'Tuần này',items:[] as T[]},{title:'Trước đó',items:[] as T[]}];
  for(const row of [...rows].sort((a,b)=>(b.updated_at??0)-(a.updated_at??0))){const t=row.updated_at??0;groups[t>=+day?0:t>=+yesterday?1:t>=+week?2:3].items.push(row);}
  return groups.filter(g=>g.items.length);
}
export function chunkArray<T>(items:T[],size:number){const chunks:T[][]=[];for(let i=0;i<items.length;i+=Math.max(1,size))chunks.push(items.slice(i,i+Math.max(1,size)));return chunks;}
export type CoverCacheInput = string | {url:string;byteLength:number;isBlobUrl?:boolean};
export class CoverCache {
  private entries=new Map<string,{url:string;cost:number;blob:boolean}>();
  private size=0;
  private readonly revoke?:(url:string)=>void;
  private readonly maxEntries:number;
  private readonly maxBytes:number;
  constructor(options?:{revoke?:(url:string)=>void;maxEntries?:number;maxBytes?:number}){
    this.revoke=options?.revoke;
    this.maxEntries=options?.maxEntries??240;
    this.maxBytes=options?.maxBytes??32*1024*1024;
  }
  get(key:string):string|undefined{
    const found=this.entries.get(key);
    if(found){this.entries.delete(key);this.entries.set(key,found);}
    return found?.url;
  }
  set(key:string,input:CoverCacheInput){
    const entry=typeof input==='string'?{url:input,cost:input.length*2,blob:input.startsWith('blob:')}:{url:input.url,cost:Math.max(1,input.byteLength),blob:!!input.isBlobUrl};
    if(entry.cost>this.maxBytes){if(entry.blob)this.revoke?.(entry.url);return;}
    const prev=this.entries.get(key);
    if(prev){
      this.size-=prev.cost;
      this.entries.delete(key);
      if(prev.blob&&prev.url!==entry.url)this.revoke?.(prev.url);
    }
    this.entries.set(key,entry);
    this.size+=entry.cost;
    while(this.entries.size>this.maxEntries||this.size>this.maxBytes){
      const first=this.entries.entries().next().value;
      if(!first)break;
      this.size-=first[1].cost;
      this.entries.delete(first[0]);
      if(first[1].blob)this.revoke?.(first[1].url);
    }
  }
}
export function normalizeDomainInput(value:string):string|undefined {
 if(/[^\x20-\x7e]/.test(value))return;
 const host=value.trim().toLowerCase().replace(/^https?:\/\//,'').replace(/\/+$/,'');
 const labels=host.split('.');
 if(host.length<=253&&labels.length>=2&&/[a-z]/.test(labels[labels.length-1])&&labels.every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))return host;
}

export function normalizeSuffixInput(value:string):string|undefined {
 const text=value.trim();
 const suffix=text.startsWith('?')?`/${text}`:text;
 if(suffix.startsWith('/')&&suffix.length<=256&&!/[^\x21-\x7e]/.test(suffix)&&!['..','\\','://','@','#','//'].some(part=>suffix.includes(part)))return suffix;
}

export function splitDomainAndSuffix(value:string):{domain:string;suffix?:string} {
 if(/[^\x20-\x7e]/.test(value))return {domain:value};
 const text=value.trim().replace(/^https?:\/\//i,'');
 const index=text.search(/[/?]/);
 if(index<0)return {domain:text};
 const suffix=text.slice(index);
 return {domain:text.slice(0,index),suffix:suffix==='/'?undefined:normalizeSuffixInput(suffix)??suffix};
}

export async function loadCoverWithFallback<T=string>(primary:()=>Promise<T|undefined>,fallback?:()=>Promise<T|undefined>):Promise<T|undefined>{
 try{return await primary();}catch(e){
  if(fallback&&(String(e)==='cover_missing'||String(e)==='cover_unsupported'))return await fallback();
  throw e;
 }
}

export function createLimiter(limit:number){let running=0;const queue:(()=>void)[]=[];return <T>(work:()=>Promise<T>)=>new Promise<T>((resolve,reject)=>{const start=()=>{running++;Promise.resolve().then(work).then(resolve,reject).finally(()=>{running--;queue.shift()?.();});};if(running<limit)start();else queue.push(start);});}

export function scoreTitleMatch(query:string,title:string,altTitles:readonly string[]=[]):number {
 const normalize=(value:string)=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[đĐ]/g,'d').toLowerCase().replace(/\s+/g,' ').trim();
 const clean=normalize(query);
 if(!clean)return 0;
 const tokens=clean.split(' ');
 const score=(value:string)=>{
  const candidate=normalize(value);
  if(!candidate)return 0;
  if(candidate===clean)return 1;
  if(candidate.startsWith(clean))return .85;
  if(candidate.includes(clean))return .7;
  const words=new Set(candidate.split(' '));
  return tokens.filter(token=>words.has(token)).length/tokens.length*.6;
 };
 return Math.max(score(title),...altTitles.slice(0,12).map(score));
}

export function appendUniqueById<T extends {id:string}>(prev:T[],batch:T[]):{items:T[];added:number}{
 const seen=new Set(prev.map(item=>item.id));
 const fresh=batch.filter(item=>{if(seen.has(item.id))return false;seen.add(item.id);return true;});
 return {items:[...prev,...fresh],added:fresh.length};
}
export function calcMangaProgress(chapterIndex:number,chapterCount:number,pageIndex:number,pageCount:number){
 return Math.max(0,Math.min(1,(chapterIndex+(pageIndex+1)/Math.max(1,pageCount))/Math.max(1,chapterCount)));
}

export function formatReadingTime(chaptersCount:number):string {
 if(!Number.isFinite(chaptersCount)||chaptersCount<=0)return '';
 const totalMinutes=Math.max(1,Math.round(chaptersCount*200/60));
 const hours=Math.floor(totalMinutes/60), minutes=totalMinutes%60;
 if(!hours)return `${minutes} phút`;
 return minutes?`${hours} giờ ${minutes} phút`:`${hours} giờ`;
}

export function sortAlternativesClient<T extends {matchScore:number;chaptersCount?:number;coverMatch?:boolean}>(
 items:readonly T[],
 sortOrder:'BEST_MATCH'|'MOST_CHAPTERS'|'CLOSEST_CHAPTER_COUNT',
 referenceChapters?:number,
):T[] {
 const copy=[...items];
 if(sortOrder==='MOST_CHAPTERS'){
  return copy.sort((a,b)=>(b.chaptersCount??-1)-(a.chaptersCount??-1)||Number(!!b.coverMatch)-Number(!!a.coverMatch)||b.matchScore-a.matchScore);
 }
 if(sortOrder==='CLOSEST_CHAPTER_COUNT'&&referenceChapters&&referenceChapters>0){
  return copy.sort((a,b)=>{
   const da=a.chaptersCount!==undefined?Math.abs(a.chaptersCount-referenceChapters):1e9;
   const db=b.chaptersCount!==undefined?Math.abs(b.chaptersCount-referenceChapters):1e9;
   return da-db||Number(!!b.coverMatch)-Number(!!a.coverMatch)||b.matchScore-a.matchScore;
  });
 }
 return copy.sort((a,b)=>{
  const sa=a.matchScore+(a.coverMatch?0.16:0)+((a.chaptersCount??0)>0?0.03:0);
  const sb=b.matchScore+(b.coverMatch?0.16:0)+((b.chaptersCount??0)>0?0.03:0);
  return sb-sa||(b.chaptersCount??-1)-(a.chaptersCount??-1);
 });
}

export function normalizeGridColumns(value:unknown,fallback=3):number {
 const parsed=typeof value==='number'?value:typeof value==='string'&&value.trim()?Number(value):NaN;
 if(!Number.isFinite(parsed))return fallback;
 return Math.max(2,Math.min(8,Math.round(parsed)));
}

export function applyMangaOverride<T extends {id:string;source:string;title:string;coverUrl?:string;largeCoverUrl?:string;coverHandle?:string;contentRating?:string}>(
 manga:T,
 overrides:Record<string,{title?:string;coverUrl?:string;contentRating?:string}>,
):T {
 const ov=overrides[`${manga.source}:${manga.id}`];
 if(!ov)return manga;
 const coverUrl=ov.coverUrl||manga.coverUrl;
 return {
  ...manga,
  title:ov.title||manga.title,
  coverUrl,
  largeCoverUrl:ov.coverUrl?ov.coverUrl:manga.largeCoverUrl,
  coverHandle:ov.coverUrl?undefined:manga.coverHandle,
  contentRating:ov.contentRating||manga.contentRating,
 };
}

export function computeInfinitePrefetchTarget(params:{
 loadedPages:number;
 scrollTop:number;
 viewportHeight:number;
 scrollHeight:number;
 gridTop:number;
 gridHeight:number;
}):number {
 const {loadedPages,scrollTop,viewportHeight,scrollHeight,gridTop,gridHeight}=params;
 if(loadedPages<=0||viewportHeight<=0)return 1;
 if(scrollHeight<=viewportHeight+200||gridHeight<=0)return Math.max(3,loadedPages+2);
 const estPageHeight=Math.max(320,gridHeight/loadedPages);
 const viewportBottomInGrid=Math.max(0,scrollTop+viewportHeight-gridTop);
 const progressInPages=viewportBottomInGrid/estPageHeight;
 let target=loadedPages;
 if(progressInPages>=1){
  const currentPage=Math.floor(progressInPages)+1;
  target=Math.max(target,currentPage+2);
 }else if(progressInPages>=0.45){
  target=Math.max(target,3);
 }
 const remainingPx=scrollHeight-(scrollTop+viewportHeight);
 if(remainingPx<viewportHeight*1.6){
  target=Math.max(target,loadedPages+2);
 }
 return Math.min(target,loadedPages+3);
}
