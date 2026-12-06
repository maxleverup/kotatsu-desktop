// src/components/LanguageFlag.tsx — React / 5-language flag icons / WebView2
import {Globe} from 'lucide-react';

export function LanguageFlag({locale,className='detail-flag'}:{locale?:string;className?:string}){
 const code=(locale??'').trim().toLowerCase().replace('_','-').split('-')[0];
 if(code==='vi'||code==='vn'){
  return <svg className={className} viewBox="0 0 18 12" aria-hidden="true"><rect width="18" height="12" rx="2" fill="#da251d"/><polygon points="9,2.2 9.95,5.1 13,5.1 10.55,6.9 11.5,9.8 9,8 6.5,9.8 7.45,6.9 5,5.1 8.05,5.1" fill="#ffff00"/></svg>;
 }
 if(code==='ja'||code==='jp'){
  return <svg className={className} viewBox="0 0 18 12" aria-hidden="true"><rect width="18" height="12" rx="2" fill="#f5f7fa"/><circle cx="9" cy="6" r="3.3" fill="#bc002d"/></svg>;
 }
 if(code==='ko'||code==='kr'){
  return <svg className={className} viewBox="0 0 18 12" aria-hidden="true"><rect width="18" height="12" rx="2" fill="#f5f7fa"/><circle cx="9" cy="6" r="3.2" fill="#cd2e3a"/><path d="M5.8,6a3.2,3.2 0 0,0 6.4,0a1.6,1.6 0 0,1 -3.2,0a1.6,1.6 0 0,0 -3.2,0Z" fill="#0047a0"/></svg>;
 }
 if(code==='zh'||code==='cn'){
  return <svg className={className} viewBox="0 0 18 12" aria-hidden="true"><rect width="18" height="12" rx="2" fill="#de2910"/><polygon points="4.2,2.2 4.8,4 6.7,4 5.15,5.1 5.75,6.9 4.2,5.8 2.65,6.9 3.25,5.1 1.7,4 3.6,4" fill="#ffde00"/></svg>;
 }
 if(code==='en'||code==='us'||code==='gb'){
  return <svg className={className} viewBox="0 0 18 12" aria-hidden="true"><rect width="18" height="12" rx="2" fill="#012169"/><path d="M0,0 L18,12 M18,0 L0,12" stroke="#fff" strokeWidth="2.2"/><path d="M9,0 V12 M0,6 H18" stroke="#fff" strokeWidth="3.4"/><path d="M9,0 V12 M0,6 H18" stroke="#c8102e" strokeWidth="2"/></svg>;
 }
 return <Globe className="detail-flag-icon" size={14} aria-hidden="true"/>;
}
