"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputFoto } from "@/components/input-foto";
import { Label } from "@/components/ui/label";
import { registrarGasto } from "@/app/_actions/gastos";

export function GastoForm({
  vehiculos,
  vehiculoActivo,
}: {
  vehiculos: { id: string; patente: string }[];
  vehiculoActivo: { id: string; patente: string } | null;
}) {
  const [state, formAction, pending] = useActionState(registrarGasto, undefined);
  const [tipo, setTipo] = useState("PEAJE");
  const esOtro = tipo === "OTRO";

  return (
    <form action={formAction} className="space-y-4">
      <h1 className="text-lg font-semibold">Cargar gasto</h1>

      <div className="space-y-2">
        <Label htmlFor="tipo">Tipo de gasto</Label>
        <select
          id="tipo"
          name="tipo"
          required
          value={tipo}
          onChange={(e) => setTipo(e.target.value)}
          className="w-full rounded-md border border-input bg-transparent p-2 text-sm"
        >
          <option value="PEAJE">Peaje</option>
          <option value="VIATICO">Viático</option>
          <option value="REPARACION_MENOR">Reparación menor</option>
          <option value="OTRO">Otro</option>
        </select>
      </div>

      <div className="space-y-2">
        <Label htmlFor="monto">Monto</Label>
        <Input id="monto" name="monto" type="number" step="0.01" inputMode="decimal" required />
      </div>

      <div className="space-y-2">
        <Label htmlFor="vehiculoId">Vehículo</Label>
        {vehiculoActivo ? (
          <>
            <input type="hidden" name="vehiculoId" value={vehiculoActivo.id} />
            <p className="rounded-md border bg-muted/40 p-2 text-sm font-medium">
              {vehiculoActivo.patente}{" "}
              <span className="font-normal text-muted-foreground">(el que usaste en tu checklist de hoy)</span>
            </p>
          </>
        ) : (
          <select
            id="vehiculoId"
            name="vehiculoId"
            required
            className="w-full rounded-md border border-input bg-transparent p-2 text-sm"
          >
            <option value="">Elegí un vehículo</option>
            {vehiculos.map((v) => (
              <option key={v.id} value={v.id}>
                {v.patente}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="descripcion">
          Observación{esOtro ? "" : " (opcional)"}
        </Label>
        <Input
          id="descripcion"
          name="descripcion"
          required={esOtro}
          placeholder={esOtro ? "Aclará de qué es el gasto" : undefined}
        />
        {esOtro && (
          <p className="text-xs text-muted-foreground">
            Para &quot;Otro&quot; es obligatorio aclarar de qué se trata.
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="archivoComprobante">Foto del comprobante (opcional)</Label>
        <InputFoto
          id="archivoComprobante"
          name="archivoComprobante"
          accept="image/*"
        />
      </div>

      {state?.error && <p className="text-sm text-destructive">{state.error}</p>}

      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Guardando..." : "Guardar gasto"}
      </Button>
    </form>
  );
}
