// src/sourceLanguages.ts — TypeScript / React WebView2 / Windows
import type {AppLanguage} from './i18nData.ts';

export const MULTI_LOCALE = 'multi';
const aliases: Record<string, string> = {iw:'he',in:'id',ji:'yi',jp:'ja',kr:'ko',cn:'zh',vn:'vi',us:'en',gb:'en'};
export const CURATED_LANGUAGES: readonly string[] = ['vi','en','ja','ko','zh'];
const displayNamesCache = new Map<AppLanguage, Intl.DisplayNames>();
function getDisplayNames(uiLang: AppLanguage){
  let cached = displayNamesCache.get(uiLang);
  if (!cached) {
    cached = new Intl.DisplayNames([uiLang], {type:'language',fallback:'none'});
    displayNamesCache.set(uiLang, cached);
  }
  return cached;
}

const SPECIAL_LABELS: Record<AppLanguage, { en: string; multi: string; unknown: string }> = {
  vi: { en: 'Tiếng Anh (Anh / Mỹ)', multi: 'Đa ngôn ngữ', unknown: 'Ngôn ngữ khác' },
  en: { en: 'English', multi: 'Multilingual', unknown: 'Other language' },
  ja: { en: '英語', multi: '多言語', unknown: 'その他の言語' },
  ko: { en: '영어', multi: '다국어', unknown: '기타 언어' },
  zh: { en: '英语', multi: '多语言', unknown: '其他语言' },
};

const primary = (value: string): string | undefined => {
  const code = value.trim().toLowerCase().replaceAll('_','-');
  if (code === MULTI_LOCALE) return code;
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(code)) return undefined;
  const first = code.split('-')[0];
  return Object.hasOwn(aliases, first) ? aliases[first] : first;
};
export const sourceLanguage = (locale?: string) => primary(locale ?? '') ?? MULTI_LOCALE;
export const languageLabel = (code: string, uiLang: AppLanguage = 'vi') => {
  const spec = SPECIAL_LABELS[uiLang] ?? SPECIAL_LABELS.vi;
  if (code === 'en') return spec.en;
  if (code === MULTI_LOCALE) return spec.multi;
  const name = getDisplayNames(uiLang).of(code) ?? `${spec.unknown} (${code})`;
  return name[0].toLocaleUpperCase(uiLang) + name.slice(1);
};
export function sanitizeSourceLanguages(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result = new Set<string>();
  for (const v of value) {
    const key = typeof v === 'string' ? primary(v) : undefined;
    if (key && CURATED_LANGUAGES.includes(key)) result.add(key);
  }
  return [...result];
}
export function filterSourcesByLanguages<T extends {locale?: string}>(rows: readonly T[], selection: readonly string[]): T[] {
  const allowed = new Set(selection);
  return rows.filter(row => {const code=sourceLanguage(row.locale);return CURATED_LANGUAGES.includes(code)&&(!allowed.size||allowed.has(code));});
}
export function sourceLanguageOptions(rows: readonly {locale?: string}[], selected: readonly string[] = [], uiLang: AppLanguage = 'vi') {
  const count = new Map([...CURATED_LANGUAGES,...sanitizeSourceLanguages(selected)].map(code => [code,0]));
  for (const row of rows) {
    const code = sourceLanguage(row.locale);
    if(count.has(code))count.set(code,(count.get(code) ?? 0)+1);
  }
  const rank = (code: string) => CURATED_LANGUAGES.indexOf(code);
  return [...count].map(([code,total])=>({code,total,label:languageLabel(code, uiLang)}))
    .sort((a,b)=>rank(a.code)-rank(b.code)||a.label.localeCompare(b.label,uiLang));
}
export function allLanguageOptions(rows: readonly {locale?: string}[], uiLang: AppLanguage = 'vi') {
  const count = new Map<string, number>();
  for (const row of rows) {
    const code = sourceLanguage(row.locale);
    count.set(code, (count.get(code) ?? 0) + 1);
  }
  const rank = (code: string) => {
    const idx = CURATED_LANGUAGES.indexOf(code);
    if (idx >= 0) return idx;
    return code === MULTI_LOCALE ? CURATED_LANGUAGES.length : CURATED_LANGUAGES.length + 1;
  };
  return [...count].map(([code, total]) => ({ code, total, label: languageLabel(code, uiLang) }))
    .sort((a, b) => rank(a.code) - rank(b.code) || b.total - a.total || a.label.localeCompare(b.label, uiLang));
}
export const sourceSearchText = (value: string) => value.normalize('NFD').replace(/\p{M}/gu,'').replace(/[đĐ]/g,'d').toLocaleLowerCase('vi');
