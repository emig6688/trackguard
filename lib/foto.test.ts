import { describe, it, expect } from "vitest";
import { LIMITE_SUBIDA_BYTES, problemaDeArchivo } from "./foto";

const MB = 1024 * 1024;
const base = { tipo: "image/jpeg", tamanio: MB, totalFormulario: MB, obligatorio: false };

describe("problemaDeArchivo", () => {
  it("una foto chica o un PDF chico pasan", () => {
    expect(problemaDeArchivo(base)).toBeNull();
    expect(problemaDeArchivo({ ...base, tipo: "application/pdf" })).toBeNull();
  });

  it("el límite queda por debajo de los 4,5 MB que corta el servidor", () => {
    expect(LIMITE_SUBIDA_BYTES).toBeLessThan(4.5 * MB);
  });

  it("si pesa demasiado y la foto es opcional, sugiere guardar sin foto", () => {
    const mensaje = problemaDeArchivo({ ...base, tamanio: 6 * MB, totalFormulario: 6 * MB });
    expect(mensaje).toContain("6 MB");
    expect(mensaje).toContain("guardá sin foto");
  });

  it("si la foto es obligatoria no propone guardar sin ella", () => {
    const mensaje = problemaDeArchivo({ ...base, tamanio: 6 * MB, obligatorio: true });
    expect(mensaje).not.toContain("sin foto");
    expect(mensaje).toContain("sacar la foto de nuevo");
  });

  it("rechaza tipos no permitidos y la suma de varios archivos", () => {
    expect(problemaDeArchivo({ ...base, tipo: "video/mp4" })).toContain("no se puede subir");
    expect(problemaDeArchivo({ ...base, tamanio: 2 * MB, totalFormulario: 5 * MB })).toContain("Entre todos");
  });
});
