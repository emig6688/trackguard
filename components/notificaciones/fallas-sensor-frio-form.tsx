"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { actualizarFallasSensorFrio } from "@/app/_actions/reglasNotificacion";

export function FallasSensorFrioForm({
  sinSenalInicial,
  sinTemperaturaInicial,
  avisarRecuperacionInicial,
}: {
  sinSenalInicial: number;
  sinTemperaturaInicial: number;
  avisarRecuperacionInicial: boolean;
}) {
  const [sinSenal, setSinSenal] = useState(String(sinSenalInicial));
  const [sinTemperatura, setSinTemperatura] = useState(String(sinTemperaturaInicial));
  const [recuperacion, setRecuperacion] = useState(avisarRecuperacionInicial);
  const [pending, startTransition] = useTransition();
  const [guardado, setGuardado] = useState(false);

  function guardar() {
    startTransition(async () => {
      await actualizarFallasSensorFrio(
        sinSenal === "" ? 60 : Number(sinSenal),
        sinTemperatura === "" ? 30 : Number(sinTemperatura),
        recuperacion
      );
      setGuardado(true);
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-4">
        <div className="w-52 space-y-1.5">
          <Label htmlFor="minutosSinSenalFrio">Sin señal tras (minutos)</Label>
          <Input
            id="minutosSinSenalFrio"
            type="number"
            min="15"
            max="1440"
            step="1"
            value={sinSenal}
            onChange={(e) => {
              setGuardado(false);
              setSinSenal(e.target.value);
            }}
          />
        </div>
        <div className="w-52 space-y-1.5">
          <Label htmlFor="minutosSinTemperaturaFrio">Sin temperatura tras (minutos)</Label>
          <Input
            id="minutosSinTemperaturaFrio"
            type="number"
            min="5"
            max="1440"
            step="1"
            value={sinTemperatura}
            onChange={(e) => {
              setGuardado(false);
              setSinTemperatura(e.target.value);
            }}
          />
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={recuperacion}
          onChange={(e) => {
            setGuardado(false);
            setRecuperacion(e.target.checked);
          }}
        />
        Avisar también cuando el problema se soluciona (sensor o temperatura)
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" disabled={pending} onClick={guardar}>
          {pending ? "Guardando..." : "Guardar"}
        </Button>
        {guardado && <span className="text-xs text-success">Guardado.</span>}
      </div>
      <p className="text-xs text-muted-foreground">
        &quot;Sin señal&quot; admite de 15 a 1440 minutos (con el camión detenido el equipo reporta cada 5).
        &quot;Sin temperatura&quot; admite de 5 a 1440.
      </p>
    </div>
  );
}
