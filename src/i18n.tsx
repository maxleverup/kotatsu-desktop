// src/i18n.tsx — React / 5-language i18n context / WebView2
import {createContext,useContext,type ReactNode} from 'react';
import type {NavTab} from './types';
import {translate,translateFilterLabel,type AppLanguage,type TranslationKey} from './i18nData';
import {languageLabel} from './sourceLanguages';

type I18nCtx = {
 lang:AppLanguage;
 t:(key:TranslationKey,vars?:Record<string,string|number>)=>string;
 tabLabel:(tab:NavTab)=>string;
 filterLabel:(value:string)=>string;
 langLabel:(code:string)=>string;
};

const defaultCtx:I18nCtx={
 lang:'vi',
 t:(key,vars)=>translate('vi',key,vars),
 tabLabel:tab=>translate('vi',`tab.${tab}` as TranslationKey),
 filterLabel:value=>translateFilterLabel('vi',value),
 langLabel:code=>languageLabel(code,'vi'),
};

const I18nContext=createContext<I18nCtx>(defaultCtx);

export function I18nProvider({lang,children}:{lang:AppLanguage;children:ReactNode}){
 const value:I18nCtx={
  lang,
  t:(key,vars)=>translate(lang,key,vars),
  tabLabel:tab=>translate(lang,`tab.${tab}` as TranslationKey),
  filterLabel:value=>translateFilterLabel(lang,value),
  langLabel:code=>languageLabel(code,lang),
 };
 return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(){
 return useContext(I18nContext);
}
