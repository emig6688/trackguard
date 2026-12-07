// Colores, íconos y agrupación de los estados de frío (Calidad y Dashboard).
import {
  CircleCheck,
  CircleDashed,
  CircleOff,
  History,
  OctagonAlert,
  TriangleAlert,
  WifiOff,
  type LucideIcon,
} from "lucide-react";
import type { NivelFrio } from "@/lib/estado-frio";

export const ROJO = "bg-destructive/10 text-destructive border-destructive/40";
export const AMARILLO = "bg-warning/15 text-warning-foreground border-warning/50 dark:text-warning";
export const VERDE = "bg-success/10 text-success border-success/40";
export const GRIS = "bg-muted text-muted-foreground border-border";

// Cada estado lleva ícono y texto además del color.
export const ESTILO_NIVEL: Record<NivelFrio, { icono: LucideIcon; clase: string }> = {
  PROBLEMA: { icono: OctagonAlert, clase: ROJO },
  SIN_SENAL: { icono: WifiOff, clase: ROJO },
  ATENCION: { icono: TriangleAlert, clase: AMARILLO },
  HUBO: { icono: History, clase: AMARILLO },
  SIN_DATOS: { icono: CircleDashed, clase: GRIS },
  OK: { icono: CircleCheck, clase: VERDE },
  INACTIVO: { icono: CircleOff, clase: GRIS },
};

export const GRUPOS: { titulo: string; niveles: NivelFrio[]; icono: LucideIcon; clase: string }[] = [
  { titulo: "Con problema ahora", niveles: ["PROBLEMA"], icono: OctagonAlert, clase: ROJO },
  { titulo: "Para revisar", niveles: ["SIN_SENAL", "ATENCION", "SIN_DATOS"], icono: TriangleAlert, clase: AMARILLO },
  { titulo: "Hubo inconvenientes (24 h)", niveles: ["HUBO"], icono: History, clase: AMARILLO },
  { titulo: "En orden", niveles: ["OK"], icono: CircleCheck, clase: VERDE },
];
