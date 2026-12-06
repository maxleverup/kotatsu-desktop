// src/readChapters.ts — TypeScript / chapter history / WebView2
import type {ChapterItem} from './types';

const KEY='kotatsu_read_chapters_v1',LIMIT=500;
const idPattern=/^-?\d{1,20}$/,keyPattern=/^[A-Z0-9_]{1,80}:-?\d{1,20}$/;
export type ReadChaptersMap=Record<string,string[]>;
export type ChapterReadStatus='current'|'read'|'unread';
export const mangaReadKey=(source:string,id:string)=>`${source}:${id}`;
export function sanitizeReadChapters(raw:unknown):ReadChaptersMap {
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return {};
 return Object.fromEntries(Object.entries(raw).filter(([k,v])=>keyPattern.test(k)&&Array.isArray(v)).slice(-LIMIT)
  .map(([k,v])=>[k,[...new Set((v as unknown[]).filter((id):id is string=>typeof id==='string'&&idPattern.test(id)))].slice(-LIMIT)]));
}
export function loadReadChapters(storage?:Pick<Storage,'getItem'>):ReadChaptersMap {
 try{return sanitizeReadChapters(JSON.parse((storage??globalThis.localStorage).getItem(KEY)??'{}'));}catch{return {};}
}
export function saveReadChapters(map:ReadChaptersMap,storage?:Pick<Storage,'setItem'>){
 try{(storage??globalThis.localStorage).setItem(KEY,JSON.stringify(map));}catch{/* reading remains available */}
}
export function markChapterRead(map:ReadChaptersMap,source:string,id:string,chapter:string):ReadChaptersMap {
 const key=mangaReadKey(source,id);
 if(!keyPattern.test(key)||!idPattern.test(chapter)||map[key]?.includes(chapter))return map;
 const {[key]:earlier,...other}=map;
 return Object.fromEntries([...Object.entries(other),[key,[...(earlier??[]),chapter].slice(-LIMIT)]].slice(-LIMIT));
}
export function getChapterStatusMap(chapters:ReadonlyArray<Pick<ChapterItem,'id'|'number'|'branch'>>,current:string|undefined,explicit:ReadonlySet<string>,history=current):Map<string,ChapterReadStatus>{
 const pivot=chapters.find(c=>c.id===history);
 const ordered=pivot?chapters.filter(c=>(c.branch??'')===(pivot.branch??'')).sort((a,b)=>(a.number??Infinity)-(b.number??Infinity)):[];
 const prior=new Set(ordered.slice(0,pivot?ordered.indexOf(pivot):0).map(c=>c.id));
 return new Map(chapters.map(c=>[c.id,c.id===current?'current':explicit.has(c.id)||prior.has(c.id)?'read':'unread']));
}
