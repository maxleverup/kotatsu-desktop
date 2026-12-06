// src/backNavigation.ts — TypeScript / React WebView2 / Windows
import {useEffect,useRef} from 'react';

export type BackHandler=()=>boolean|void;
type Entry={id:number;priority:number;handler:BackHandler};

let nextId=0;
const entries:Entry[]=[];

export function registerBackHandler(priority:number,handler:BackHandler):()=>void{
 const entry:Entry={id:++nextId,priority,handler};
 entries.push(entry);
 return()=>{
  const idx=entries.indexOf(entry);
  if(idx>=0)entries.splice(idx,1);
 };
}

export function useBackHandler(enabled:boolean,priority:number,handler:BackHandler):void{
 const ref=useRef(handler);
 ref.current=handler;
 useEffect(()=>{
  if(!enabled)return;
  return registerBackHandler(priority,()=>ref.current());
 },[enabled,priority]);
}

export function dispatchBackNavigation():boolean{
 const snapshot=[...entries].sort((a,b)=>(b.priority-a.priority)||(b.id-a.id));
 for(const entry of snapshot){
  if(entry.handler()!==false)return true;
 }
 return false;
}

const EDITABLE_NON_TEXT_TYPES=new Set(['checkbox','radio','range','button','submit','reset','color','file']);

export function isEditableContextTarget(target:EventTarget|null):boolean{
 const el=target as {tagName?:string;type?:string;readOnly?:boolean;isContentEditable?:boolean;closest?:(sel:string)=>unknown}|null;
 if(!el)return false;
 if(el.isContentEditable)return true;
 const editable=(typeof el.closest==='function'
  ?el.closest('input,textarea,[contenteditable="true"],[contenteditable=""]')
  :el) as {tagName?:string;type?:string;readOnly?:boolean;isContentEditable?:boolean;getAttribute?:(k:string)=>string|null}|null;
 if(!editable)return false;
 const tag=(editable.tagName??'').toUpperCase();
 if(tag==='TEXTAREA')return !editable.readOnly;
 if(tag==='INPUT'){
  const type=(editable.type??'text').toLowerCase();
  return !EDITABLE_NON_TEXT_TYPES.has(type)&&!editable.readOnly;
 }
 if(editable.isContentEditable)return true;
 const ce=editable.getAttribute?.('contenteditable');
 return ce===''||ce==='true';
}

export function installGlobalRightClickBack(win:Window):()=>void{
 const OVERLAY_SEL='.library-menu-popover, .search-suggest-popover, .source-picker-popover';
 let rightPress:{x:number;y:number;hadOpenOverlay:boolean}|null=null;

 const onPointerDown=(e:PointerEvent)=>{
  if(e.button!==2){rightPress=null;return;}
  const targetEl=e.target instanceof Element?e.target:null;
  const openOverlay=win.document.querySelector(OVERLAY_SEL);
  rightPress={
   x:e.clientX,
   y:e.clientY,
   hadOpenOverlay:!!openOverlay&&(!targetEl||!openOverlay.contains(targetEl)),
  };
 };

 const onContextMenu=(e:MouseEvent)=>{
  const press=rightPress;
  rightPress=null;
  if(e.defaultPrevented||isEditableContextTarget(e.target))return;
  e.preventDefault();
  if(win.document.querySelector('[data-shortcut-recording="true"]'))return;
  if(press&&Math.hypot(e.clientX-press.x,e.clientY-press.y)>=18)return;
  // If right pointerdown outside an open popover already dismissed it, consume contextmenu cleanly without double-popping.
  if(press?.hadOpenOverlay&&!win.document.querySelector(OVERLAY_SEL))return;
  dispatchBackNavigation();
 };

 win.addEventListener('pointerdown',onPointerDown,true);
 win.addEventListener('contextmenu',onContextMenu);
 return()=>{
  win.removeEventListener('pointerdown',onPointerDown,true);
  win.removeEventListener('contextmenu',onContextMenu);
 };
}
