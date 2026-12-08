// src/components/SourcePicker.tsx — TypeScript / React WebView2 / Windows
import {useEffect,useId,useRef,useState} from 'react';
import {Check,ChevronDown,Pin,Search} from 'lucide-react';
import type {Source} from '../api';
import {sourceLanguage,sourceSearchText} from '../sourceLanguages';
import {useI18n} from '../i18n';

type Props = {visible:boolean;value:string;current?:Source;options:Source[];onChange:(name:string)=>void;status:(source:Source)=>string;pinned:(name:string)=>boolean;outsideLanguages:boolean};
export function SourcePicker({visible,value,current,options,onChange,status,pinned,outsideLanguages}:Props) {
  const {t,langLabel}=useI18n();
  const [open,setOpen]=useState(false),[query,setQuery]=useState(''),[active,setActive]=useState(0);
  const root=useRef<HTMLDivElement>(null),input=useRef<HTMLInputElement>(null),trigger=useRef<HTMLButtonElement>(null),list=useId();
  const term=sourceSearchText(query).trim();
  const results=options.filter(s=>sourceSearchText(`${s.title} ${s.name}`).includes(term));
  const rows=results.slice(0,150),index=Math.min(active,Math.max(0,rows.length-1));
  const close=(focus:boolean)=>{setOpen(false);if(focus)trigger.current?.focus();};
  const choose=(source:Source)=>{close(true);onChange(source.name);};
  useEffect(()=>{if(!visible)setOpen(false);},[visible]);
  useEffect(()=>{
    if(!open)return;
    input.current?.focus();
    const outside=(e:PointerEvent)=>{if(e.target instanceof Node&&!root.current?.contains(e.target))setOpen(false);};
    document.addEventListener('pointerdown',outside,true);
    return()=>document.removeEventListener('pointerdown',outside,true);
  },[open]);
  useEffect(()=>{if(open)document.getElementById(`${list}-${index}`)?.scrollIntoView({block:'nearest'});},[open,list,index]);
  return <div className="source-picker" ref={root} onBlur={e=>{if(e.relatedTarget instanceof Node&&!e.currentTarget.contains(e.relatedTarget))close(false);}}>
    <button type="button" ref={trigger} className="source-picker-trigger" aria-label={t('sourcePicker.aria')} aria-expanded={open} aria-haspopup="listbox" data-source-value={value}
      onClick={()=>{if(open)close(false);else{setQuery('');setActive(0);setOpen(true);}}}>
      <span><strong>{current?.title??(value||t('sourcePicker.choose'))}</strong><small>{outsideLanguages?t('sourcePicker.outsideLanguages'):current?langLabel(sourceLanguage(current.locale)):t('sourcePicker.aria')}</small></span><ChevronDown aria-hidden="true" size={17}/>
    </button>
    {open&&<div className="source-picker-popover"><div className="source-picker-search"><Search size={17} aria-hidden="true"/><input ref={input} role="combobox" aria-label={t('sourcePicker.searchAria')} aria-autocomplete="list" aria-expanded={true} aria-controls={list} aria-activedescendant={rows.length?`${list}-${index}`:undefined} placeholder={t('sourcePicker.searchAria')} value={query} onChange={e=>{setQuery(e.target.value);setActive(0);}}
      onKeyDown={e=>{
        if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);}
        if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();setActive(Math.max(0,Math.min(rows.length-1,index+(e.key==='ArrowDown'?1:-1))));}
        if(e.key==='Enter'&&!e.nativeEvent.isComposing&&rows[index]){e.preventDefault();choose(rows[index]);}
      }}/></div>
      <small className="source-picker-count" role="status">{t('sourcePicker.count',{count:results.length})}{results.length>rows.length?t('sourcePicker.narrowHint'):''}</small>
      <ul id={list} className="source-picker-list" role="listbox" aria-label={t('sourcePicker.listAria')}>{rows.map((source,i)=><li id={`${list}-${i}`} key={source.name} role="option" data-source-option={source.name} data-source-locale={sourceLanguage(source.locale)} data-active={i===index} aria-selected={source.name===value}
        onMouseDown={e=>e.preventDefault()} onClick={()=>choose(source)}>
        <span><strong>{source.title}</strong><small>{langLabel(sourceLanguage(source.locale))} · {status(source)}</small></span>
        <span className="source-picker-badges">{pinned(source.name)&&<Pin size={15} aria-label={t('sourcePicker.pinnedAria')}/>}{source.name===value&&<Check size={16} aria-hidden="true"/>}</span>
      </li>)}</ul>
      {!rows.length&&<p className="muted source-picker-empty">{t('sourcePicker.empty')}</p>}
    </div>}
  </div>;
}
