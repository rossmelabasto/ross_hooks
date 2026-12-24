import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import { BrandStylesheet } from '@/components/brand';
import { ClockProvider } from '@/components/clock';
import { readPreferences } from '@/lib/preferences';
import './globals.css';

const chakra = localFont({
  src: '../fonts/chakra-petch-latin-600-normal.woff2',
  weight: '600',
  variable: '--font-chakra',
});
const inter = localFont({
  src: '../fonts/inter-latin-wght-normal.woff2',
  weight: '100 900',
  variable: '--font-inter',
});
const jetbrains = localFont({
  src: '../fonts/jetbrains-mono-latin-wght-normal.woff2',
  weight: '100 800',
  variable: '--font-jetbrains',
});

export const metadata: Metadata = {
  title: { default: 'ross_hooks', template: '%s · ross_hooks' },
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { colorScheme: 'dark light' };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { theme, timeZone } = await readPreferences();
  return (
    <html
      lang="en"
      data-theme={theme === 'system' ? undefined : theme}
      className={`${chakra.variable} ${inter.variable} ${jetbrains.variable}`}
    >
      <body>
        <ClockProvider serverNow={Date.now()} timeZone={timeZone}>
          {children}
        </ClockProvider>
        <BrandStylesheet />
      </body>
    </html>
  );
}
