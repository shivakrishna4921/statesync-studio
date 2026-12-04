import './globals.css';
import type { ReactNode } from 'react';
import ServiceWorkerRegistration from './ServiceWorkerRegistration.js';

export const metadata = { title: 'StateSync Studio', description: 'Local-first state restoration verification harness' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body><ServiceWorkerRegistration />{children}</body></html>;
}
