// src/components/ShortcutEditor.tsx — React / shortcut recording / WebView2
import {useEffect,useRef,useState} from 'react';
import {RotateCcw,X} from 'lucide-react';
import {defaultShortcuts,eventToCombo,formatShortcut,shortcutActions,type ReaderShortcuts,type ShortcutAction} from '../shortcuts';
import {useI18n} from '../i18n';
import type {TranslationKey} from '../i18nData';

type Props={shortcuts:ReaderShortcuts;onChange:(shortcuts:ReaderShortcuts)=>void};
export function ShortcutEditor({shortcuts,onChange}:Props){
 const {t}=useI18n();
 const [active,A]=useState<ShortcutAction>(),[conflict,C]=useState<{action:ShortcutAction;previous:ShortcutAction;combo:string}>(),[notice,N]=useState('');
 const recorder=useRef<HTMLButtonElement>(null);
 useEffect(()=>{if(active)recorder.current?.focus();},[active]);
 const actionLabel=(a:ShortcutAction)=>t(`shortcuts.${a}` as TranslationKey);
 const unassigned=t('shortcuts.unassigned');
 return <div className="shortcut-editor" data-shortcut-recording={active?'true':undefined}>
  <button type="button" onClick={()=>{A(undefined);C(undefined);N(t('shortcuts.resetNotice'));onChange({...defaultShortcuts});}}><RotateCcw size={16}/> {t('shortcuts.resetDefaults')}</button>
  <p className="muted">{t('shortcuts.hint')}</p>
  {shortcutActions.map(action=>{const label=actionLabel(action);return <div className="shortcut-row" key={action}>
   <span>{label}</span>
   <button type="button" ref={active===action?recorder:undefined} aria-label={t('shortcuts.assignAria',{action:label})} aria-pressed={active===action}
    onClick={()=>{A(action);C(undefined);N('');}} onKeyDown={e=>{
     if(active!==action)return;e.preventDefault();e.stopPropagation();
     if(e.code==='Escape'){A(undefined);return;}
     const combo=eventToCombo(e.nativeEvent);
     if(!combo){N(t('shortcuts.invalidCombo'));return;}
     const previous=shortcutActions.find(other=>other!==action&&shortcuts[other]===combo);
     A(undefined);N('');
     if(previous)C({action,previous,combo});else onChange({...shortcuts,[action]:combo});
    }} onBlur={()=>{if(active===action)A(undefined);}}>{active===action?t('shortcuts.pressKey'):<kbd>{formatShortcut(shortcuts[action],unassigned)}</kbd>}</button>
   <button type="button" className="icon-button" aria-label={t('shortcuts.clearAria',{action:label})} title={t('shortcuts.clearTitle')} disabled={!shortcuts[action]}
    onClick={()=>{A(undefined);C(undefined);onChange({...shortcuts,[action]:''});}}><X size={16}/></button>
  </div>;})}
  {conflict&&<div className="shortcut-conflict" role="status"><p><kbd>{formatShortcut(conflict.combo,unassigned)}</kbd> {t('shortcuts.conflictUsedFor',{action:actionLabel(conflict.previous)})}</p>
   <button type="button" onClick={()=>{onChange({...shortcuts,[conflict.previous]:'',[conflict.action]:conflict.combo});C(undefined);}}>{t('shortcuts.reassign')}</button>
   <button type="button" onClick={()=>C(undefined)}>{t('shortcuts.keepExisting')}</button></div>}
  <output aria-live="polite">{notice}</output>
 </div>;
}
