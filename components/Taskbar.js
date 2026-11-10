'use client';

// Barra de tareas decorativa al estilo XP: botón "inicio", botón de la app y bandeja
// con la fecha y el reloj de la hora local. Es puramente visual: no participa en la
// sesión ni en los permisos (por eso va con aria-hidden).
import { useEffect, useState } from 'react';

export function Taskbar() {
  // Se llena al montar para que la primera pintura del servidor y del cliente coincidan
  const [hora, setHora] = useState('…');
  const [fecha, setFecha] = useState('');

  useEffect(() => {
    function actualizar() {
      const d = new Date();
      setHora(d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' }));
      setFecha(d.toLocaleDateString('es'));
    }
    actualizar();
    const t = setInterval(actualizar, 5000); // basta para ver girar el minuto
    return () => clearInterval(t);
  }, []);

  return (
    <div className="taskbar" aria-hidden="true">
      <div className="taskbar-start">⊞ inicio</div>
      <div className="taskbar-app">Caos Sorter</div>
      <div className="taskbar-tray">
        <span className="taskbar-fecha">{fecha}</span>
        <span className="taskbar-hora">{hora}</span>
      </div>
    </div>
  );
}
