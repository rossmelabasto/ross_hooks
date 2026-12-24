'use client';

import { useEffect, useState } from 'react';
import { BRAND_ORIGIN } from '@/lib/csp';

/** Loaded after the first paint: the page already has the same values and never waits for it. */
export function BrandStylesheet() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted && <link rel="stylesheet" href={`${BRAND_ORIGIN}/marca-auto.css`} />;
}
