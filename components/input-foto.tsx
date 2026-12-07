"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { prepararFoto } from "@/lib/foto";

/** <Input type="file"> que achica la foto antes de enviarla y explica si no se puede. */
export function InputFoto({ onChange, ...props }: React.ComponentProps<typeof Input>) {
  const [preparando, setPreparando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function alElegir(e: React.ChangeEvent<HTMLInputElement>) {
    onChange?.(e);
    const input = e.currentTarget;
    setError(null);
    setPreparando(true);
    const resultado = await prepararFoto(input);
    setError(resultado.error ?? null);
    setPreparando(false);
  }

  return (
    <div className="min-w-0 flex-1 space-y-1">
      <Input {...props} type="file" onChange={alElegir} />
      {preparando && <p className="text-xs text-muted-foreground">Preparando la foto...</p>}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
