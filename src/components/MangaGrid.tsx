// src/components/MangaGrid.tsx — React / WebView2 / Windows
import {memo,type CSSProperties,type ReactNode} from 'react';
import {Check,ThumbsDown,Trash2} from 'lucide-react';
import type {MangaSeed,ReaderSettings} from '../types';
import {CoverImage} from './CoverImage';
export type Card={key:string;manga:MangaSeed;subtitle?:string;progress?:number;rank?:number;open:()=>void;actions?:ReactNode;onRemove?:()=>void;removeLabel?:string;removeIcon?:'trash'|'dismiss';removing?:boolean};
function Progress({value}:{value:number}){
 const percentage=Math.min(100,Math.max(0,value*100));
 return <span className="progress-ring-badge" aria-label={`Đã đọc ${Math.round(percentage)}%`}><svg className="progress-arc" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" pathLength="100" strokeDasharray={`${percentage} 100`}/></svg>{percentage>=99?<Check size={16} aria-hidden="true"/>:`${Math.round(percentage)}%`}</span>;
}
const GridCard=memo(function GridCard({c,mode,showProgressBadge,showChaptersBadge,showNsfwBadge}:{c:Card;mode:ReaderSettings['view_mode'];showProgressBadge:boolean;showChaptersBadge:boolean;showNsfwBadge:boolean}){
 const showCount=showChaptersBadge&&c.manga.chaptersCount!==undefined;
 return <article className="manga-card">
  <button type="button" className="book" onClick={c.open} aria-label={c.manga.title} title={c.manga.title}><div className="poster-wrap"><CoverImage manga={c.manga} badge={showNsfwBadge&&['ADULT','PORNOGRAPHIC'].includes(c.manga.contentRating??'')?'18+':undefined}/>{c.rank!==undefined&&<span className="discover-rank-badge">#{c.rank}</span>}{mode==='grid'&&showProgressBadge&&Number.isFinite(c.progress)&&<Progress value={c.progress!}/>}{mode==='grid'&&showCount&&<span className="chapter-count-badge" data-chapter-count={c.manga.chaptersCount}>{c.manga.chaptersCount} chương</span>}</div><div className="book-meta"><strong className="card-title">{c.manga.title}</strong>{mode==='list'&&<small>{c.subtitle||c.manga.source}{showCount&&<span data-chapter-count={c.manga.chaptersCount}> · {c.manga.chaptersCount} chương</span>}</small>}</div>{mode==='list'&&showProgressBadge&&Number.isFinite(c.progress)&&<Progress value={c.progress!}/>}</button>
  {c.onRemove&&<button type="button" className="remove-card icon-button" data-variant={c.removeIcon==='dismiss'?'dismiss':'trash'} disabled={c.removing} aria-label={c.removeLabel||(c.removeIcon==='dismiss'?'Không quan tâm':'Bỏ khỏi danh sách')} title={c.removeLabel||(c.removeIcon==='dismiss'?'Không quan tâm':'Bỏ khỏi danh sách')} onClick={c.onRemove}>{c.removeIcon==='dismiss'?<ThumbsDown size={14} aria-hidden="true"/>:<Trash2/>}</button>}
  {c.actions&&<div className="card-actions">{c.actions}</div>}
 </article>;
});
export function MangaGrid({cards,mode='grid',density='medium',columns=3,showProgressBadge=true,showChaptersBadge=true,showNsfwBadge=true,className}:{cards:Card[];mode?:ReaderSettings['view_mode'];density?:ReaderSettings['grid_density'];columns?:number;showProgressBadge?:boolean;showChaptersBadge?:boolean;showNsfwBadge?:boolean;className?:string}){
 return <section aria-label="Truyện" className={`manga-grid ${mode} ${density}${className?` ${className}`:''}`} data-columns={mode==='grid'?columns:undefined} style={mode==='grid'?({'--grid-cols':columns} as CSSProperties):undefined}>{cards.map(c=><GridCard key={c.key} c={c} mode={mode} showProgressBadge={showProgressBadge} showChaptersBadge={showChaptersBadge} showNsfwBadge={showNsfwBadge}/>)}</section>;
}
