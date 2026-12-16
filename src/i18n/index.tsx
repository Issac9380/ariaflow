import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import type { Lang, Settings } from '../lib/types';
import { en } from './en';
import { zh } from './zh';

export type Vars = Record<string, string | number>;
export type Translate = (key: string, vars?: Vars) => string;

const tables: Record<Lang, Record<string, string>> = { zh, en };

// 仓库在 I18nProvider 之外（动作的提示）也要用文案，所以当前语言表放在模块级。
let active: Record<string, string> = zh;

export function translate(key: string, vars?: Vars): string {
  const template = active[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

/** auto：系统语言以 zh 开头用中文，其余用英文。 */
export function resolveLanguage(language: Settings['language']): Lang {
  if (language === 'zh' || language === 'en') return language;
  const system = typeof navigator === 'undefined' ? '' : navigator.language;
  return system.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

interface I18nContextValue {
  language: Lang;
  t: Translate;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({
  language,
  children,
}: {
  language: Settings['language'];
  children: ReactNode;
}) {
  const lang = resolveLanguage(language);
  active = tables[lang];

  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  }, [lang]);

  const value = useMemo<I18nContextValue>(() => ({ language: lang, t: translate }), [lang]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (!context) throw new Error('useI18n must be used inside I18nProvider');
  return context;
}
