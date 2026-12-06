// src/components/ShortcutEditor.tsx — React / shortcut recording / WebView2
import {useEffect,useRef,useState} from 'react';
import {RotateCcw,X} from 'lucide-react';
import {defaultShortcuts,eventToCombo,formatShortcut,shortcutActions,shortcutLabels,type ReaderShortcuts,type ShortcutAction} from '../shortcuts';

type Props={shortcuts:ReaderShortcuts;onChange:(shortcuts:ReaderShortcuts)=>void};
export function ShortcutEditor({shortcuts,onChange}:Props){
 const [active,A]=useState<ShortcutAction>(),[conflict,C]=useState<{action:ShortcutAction;previous:ShortcutAction;combo:string}>(),[notice,N]=useState('');
 const recorder=useRef<HTMLButtonElement>(null);
 useEffect(()=>{if(active)recorder.current?.focus();},[active]);
 return <div className="shortcut-editor" data-shortcut-recording={active?'true':undefined}>
  <button type="button" onClick={()=>{A(undefined);C(undefined);N('Đã khôi phục phím mặc định.');onChange({...defaultShortcuts});}}><RotateCcw size={16}/> Khôi phục mặc định</button>
  <p className="muted">chọn một tác vụ rồi nhấn tổ hợp phím. nhấn Esc để hủy ghi.</p>
  {shortcutActions.map(action=><div className="shortcut-row" key={action}>
   <span>{shortcutLabels[action]}</span>
   <button type="button" ref={active===action?recorder:undefined} aria-label={`Gán phím: ${shortcutLabels[action]}`} aria-pressed={active===action}
    onClick={()=>{A(action);C(undefined);N('');}} onKeyDown={e=>{
     if(active!==action)return;e.preventDefault();e.stopPropagation();
     if(e.code==='Escape'){A(undefined);return;}
     const combo=eventToCombo(e.nativeEvent);
     if(!combo){N('Phím này không dùng được. Hãy thử tổ hợp khác.');return;}
     const previous=shortcutActions.find(other=>other!==action&&shortcuts[other]===combo);
     A(undefined);N('');
     if(previous)C({action,previous,combo});else onChange({...shortcuts,[action]:combo});
    }} onBlur={()=>{if(active===action)A(undefined);}}>{active===action?'Nhấn phím…':<kbd>{formatShortcut(shortcuts[action])}</kbd>}</button>
   <button type="button" className="icon-button" aria-label={`Xóa phím: ${shortcutLabels[action]}`} title="Xóa phím" disabled={!shortcuts[action]}
    onClick={()=>{A(undefined);C(undefined);onChange({...shortcuts,[action]:''});}}><X size={16}/></button>
  </div>)}
  {conflict&&<div className="shortcut-conflict" role="status"><p><kbd>{formatShortcut(conflict.combo)}</kbd> đang dùng cho {shortcutLabels[conflict.previous].toLowerCase()}.</p>
   <button type="button" onClick={()=>{onChange({...shortcuts,[conflict.previous]:'',[conflict.action]:conflict.combo});C(undefined);}}>Chuyển phím</button>
   <button type="button" onClick={()=>C(undefined)}>Giữ nguyên</button></div>}
  <output aria-live="polite">{notice}</output>
 </div>;
}
