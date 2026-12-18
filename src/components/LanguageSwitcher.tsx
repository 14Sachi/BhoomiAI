import React, { useId } from 'react';
import { Globe } from 'lucide-react';
import { useI18n, type SupportedLocale } from '../context/I18nContext.tsx';

export function LanguageSwitcher({
  variant = 'light',
}: {
  variant?: 'light' | 'dark';
}) {
  const { locale, setLocale, t } = useI18n();
  const selectId = useId();

  const isDark = variant === 'dark';

  return (
    <div className="inline-flex items-center gap-1.5">
      <Globe
        className={`w-3.5 h-3.5 shrink-0 ${isDark ? 'text-[#D3E6DD]' : 'text-[#4B5B6B]'}`}
        aria-hidden="true"
      />
      <label htmlFor={selectId} className="sr-only">
        {t('common.languageLabel')}
      </label>
      <select
        id={selectId}
        value={locale}
        onChange={(e) => setLocale(e.target.value as SupportedLocale)}
        aria-label={t('common.languageLabel')}
        className={`text-xs font-medium rounded-md border px-2 py-1 cursor-pointer transition-colors ${
          isDark
            ? 'bg-[#0F3F2D] border-[#2D6A52] text-white hover:bg-[#0C3526]'
            : 'bg-white border-[#CBD5E1] text-[#0F1D2B] hover:border-[#94A3B8]'
        }`}
      >
        <option value="en">English (EN)</option>
        <option value="hi">हिन्दी (HI)</option>
        <option value="mr">मराठी (MR)</option>
      </select>
    </div>
  );
}
