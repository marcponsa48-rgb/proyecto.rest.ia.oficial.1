// Estados posibles de una mesa, compartidos por el modo real y el modo demo.
export const STATUS = {
  OCUPADA:    { key: "OCUPADA",    label: "Ocupada",    icon: "🟢", color: "--status-ocupada",    colorBg: "--status-ocupada-bg" },
  TERMINANDO: { key: "TERMINANDO", label: "Terminando", icon: "🟡", color: "--status-terminando", colorBg: "--status-terminando-bg" },
  LIBRE:      { key: "LIBRE",      label: "Libre",      icon: "🔴", color: "--status-libre",      colorBg: "--status-libre-bg" },
  LIMPIANDO:  { key: "LIMPIANDO",  label: "Limpiando",  icon: "🔵", color: "--status-limpiando",  colorBg: "--status-limpiando-bg" },
  DISPONIBLE: { key: "DISPONIBLE", label: "Disponible", icon: "⚪", color: "--status-disponible", colorBg: "--status-disponible-bg" },
};

export const STATUS_LIST = Object.values(STATUS);

// Ciclo que sigue el motor DEMO para cada mesa (OCUPADA -> TERMINANDO -> LIBRE
// -> LIMPIANDO -> DISPONIBLE -> OCUPADA...). El modo real NO usa este ciclo:
// solo automatiza OCUPADA <-> LIBRE a partir de la detección; el resto de
// transiciones las decide el personal (ver README, sección "Estados").
export const AI_CYCLE_NEXT = {
  OCUPADA: "TERMINANDO",
  TERMINANDO: "LIBRE",
  LIBRE: "LIMPIANDO",
  LIMPIANDO: "DISPONIBLE",
  DISPONIBLE: "OCUPADA",
};

export function formatTime(date) {
  return new Date(date).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
}

export function formatMinutes(totalSeconds) {
  if (totalSeconds == null) return "—";
  const min = Math.round(totalSeconds / 60);
  return `${min} min`;
}

export function minutesSince(dateIso) {
  if (!dateIso) return 0;
  return Math.max(0, Math.round((Date.now() - new Date(dateIso).getTime()) / 60000));
}
