import './globals.css';
import { Taskbar } from '@/components/Taskbar';

export const metadata = {
  title: 'Caos Sorter · Inventario de cartas',
  description: 'Organización de cartas por binders',
};

export default function RootLayout({ children }) {
  return (
    <html lang="es">
      <body>{children}<Taskbar /></body>
    </html>
  );
}
