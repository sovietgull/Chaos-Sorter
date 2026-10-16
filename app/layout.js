import './globals.css';

export const metadata = {
  title: 'Caos Sorter · Inventario de cartas',
  description: 'Organización de cartas por cajas',
};

export default function RootLayout({ children }) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
