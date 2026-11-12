import './globals.css';
import { Taskbar } from '@/components/Taskbar';

// App privada: no se indexa en buscadores (robots: false) y lleva los favicons del tema.
// favicon.ico y apple-touch-icon.png van como archivos convención en app/ (Next los sirve solo).
export const metadata = {
  title: 'Caos Sorter · Inventario de cartas',
  description: 'Organización de cartas por binders',
  icons: {
    icon: [
      { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      { url: '/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
    ],
    apple: '/apple-touch-icon.png',
  },
  manifest: '/site.webmanifest',
  robots: {
    index: false,
    follow: false,
  },
};

export default function RootLayout({ children }) {
  return (
    <html lang="es">
      <body>{children}<Taskbar /></body>
    </html>
  );
}
