import type messages from '../../messages/en.json';
import type { Locale } from './locales';

// Makes unknown message keys a type error.
declare module 'next-intl' {
  interface AppConfig {
    Locale: Locale;
    Messages: typeof messages;
  }
}
