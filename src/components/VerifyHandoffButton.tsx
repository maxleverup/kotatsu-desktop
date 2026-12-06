// src/components/VerifyHandoffButton.tsx — TypeScript / React WebView2 / Windows
import {useState} from 'react';
import {ShieldCheck} from 'lucide-react';
import {api} from '../api';

export const isVerificationError=(message?:string)=>!!message&&/HTTP (401|403|503)\b|yêu cầu xác minh/i.test(message);

function webUrl(raw?:string):URL|undefined {
 if(!raw||raw.length>2048||!/^(https?):\/\//i.test(raw)||/[\s\p{Cc}\\"']/u.test(raw))return;
 try {
  const url=new URL(raw);
  const hostname=url.hostname.replace(/\.+$/,'');
  if((url.protocol==='http:'||url.protocol==='https:')&&!url.username&&!url.password&&hostname!=='localhost'&&!hostname.endsWith('.localhost'))return url;
 }catch{/* Invalid source URL. */}
}

export const sourceOriginFromUrl=(raw?:string)=>webUrl(raw)?.origin;

export function VerifyHandoffButton({url,source}:{url?:string;source?:string}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 if(!url||!webUrl(url))return null;
 const open=async()=>{
  setBusy(true);setError('');
  try {await api.openVerifyWindow(url,source);}
  catch {setError('Không mở được cửa sổ xác minh.');}
  finally {setBusy(false);}
 };
 return <span className="source-browser-handoff"><button type="button" disabled={busy} onClick={()=>void open()}><ShieldCheck aria-hidden="true"/>Mở cửa sổ xác minh</button>{error&&<span role="status">{error}</span>}</span>;
}
