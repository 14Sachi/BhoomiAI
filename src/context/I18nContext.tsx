import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { enMessages, type TranslationKey } from '../i18n/en.ts';
import { hiMessages } from '../i18n/hi.ts';
import { mrMessages } from '../i18n/mr.ts';

export type SupportedLocale = 'en' | 'hi' | 'mr';

export const LOCALE_STORAGE_KEY = 'bhoomi_locale';

const DICTIONARIES: Record<SupportedLocale, Record<TranslationKey, string>> = {
  en: enMessages,
  hi: hiMessages,
  mr: mrMessages,
};

export function interpolateTemplate(
  template: string,
  vars?: Record<string, string | number>,
): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_match, key: string) =>
    vars[key] !== undefined ? String(vars[key]) : `{${key}}`,
  );
}

interface I18nContextValue {
  locale: SupportedLocale;
  setLocale: (next: SupportedLocale) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: 'en',
  setLocale: () => {},
  t: (key, vars) => interpolateTemplate(enMessages[key], vars),
});

function readInitialLocale(): SupportedLocale {
  try {
    const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved === 'en' || saved === 'hi' || saved === 'mr') return saved;
  } catch {
    // ignore storage errors
  }
  return 'en';
}

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<SupportedLocale>(readInitialLocale);

  useEffect(() => {
    document.documentElement.lang = locale;
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // ignore storage errors
    }
  }, [locale]);

  const setLocale = useCallback((next: SupportedLocale) => {
    setLocaleState(next);
  }, []);

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>) => {
      const dict = DICTIONARIES[locale] ?? enMessages;
      const template = dict[key] ?? enMessages[key] ?? key;
      return interpolateTemplate(template, vars);
    },
    [locale],
  );

  return (
    <I18nContext.Provider value={{ locale, setLocale, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  return useContext(I18nContext);
}
