// Subida de fotos desde el navegador. Se usa en componentes de cliente: no
// importar nada de servidor.

// Vercel corta cualquier pedido de más de ~4,5 MB antes de que llegue a la app
// (comprobado en producción: FUNCTION_PAYLOAD_TOO_LARGE), sin importar lo que
// diga next.config. El margen es para el resto de los campos del formulario.
export const LIMITE_SUBIDA_BYTES = 4 * 1024 * 1024;

const TIPOS_PERMITIDOS = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "image/gif",
  "application/pdf",
]);

const MAX_LADO = 1600;
const NO_VALE_LA_PENA_REDUCIR = 400 * 1024;

const enMb = (bytes: number) => (bytes / 1024 / 1024).toLocaleString("es-AR", { maximumFractionDigits: 1 });

/** Mensaje para el usuario si el archivo no se va a poder subir; null si está bien. */
export function problemaDeArchivo({
  tipo,
  tamanio,
  totalFormulario,
  obligatorio,
}: {
  tipo: string;
  tamanio: number;
  totalFormulario: number;
  obligatorio: boolean;
}): string | null {
  const salida = obligatorio
    ? "Probá sacar la foto de nuevo o elegí otro archivo."
    : "Probá con otra foto, o guardá sin foto.";
  if (!TIPOS_PERMITIDOS.has(tipo)) return `Ese tipo de archivo no se puede subir (solo fotos o PDF). ${salida}`;
  if (tamanio > LIMITE_SUBIDA_BYTES) {
    return `El archivo pesa ${enMb(tamanio)} MB y el máximo es ${enMb(LIMITE_SUBIDA_BYTES)} MB. ${salida}`;
  }
  if (totalFormulario > LIMITE_SUBIDA_BYTES) {
    return `Entre todos los archivos se superan los ${enMb(LIMITE_SUBIDA_BYTES)} MB. Guardá primero sin este y cargalo en otro envío.`;
  }
  return null;
}

/** Reescala a 1600 px y recomprime en JPEG: sobra para leer un ticket o ver un daño. */
async function reducirImagen(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const escala = Math.min(1, MAX_LADO / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * escala);
  canvas.height = Math.round(bitmap.height * escala);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("sin contexto 2d");
  // Fondo blanco: un PNG transparente quedaría negro al pasar a JPEG.
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new Error("no se pudo comprimir la imagen");
  const nombre = file.name.replace(/\.[^.]*$/, "") || "foto";
  return new File([blob], `${nombre}.jpg`, { type: "image/jpeg" });
}

/**
 * Deja el <input type="file"> listo para enviar: achica la foto elegida y la
 * reemplaza en el mismo input, así el formulario se envía como siempre.
 * Mientras tanto el navegador no deja enviarlo. Si igual no se puede subir,
 * vacía el input y devuelve el motivo.
 */
export async function prepararFoto(input: HTMLInputElement): Promise<{ archivo?: File; error?: string }> {
  const original = input.files?.[0];
  if (!original) {
    input.setCustomValidity("");
    return {};
  }
  input.setCustomValidity("Esperá un momento: se está preparando la foto.");

  let archivo = original;
  const reducible = original.type.startsWith("image/") && original.type !== "image/gif";
  if (reducible && original.size > NO_VALE_LA_PENA_REDUCIR) {
    try {
      const reducida = await reducirImagen(original);
      if (reducida.size < original.size) archivo = reducida;
    } catch {
      // Formato que el navegador no sabe abrir (p. ej. HEIC en PC): va tal cual.
    }
  }
  // Eligió otro archivo mientras tanto: se ocupa esa otra llamada.
  if (input.files?.[0] !== original) return {};

  if (archivo !== original) {
    try {
      const transferencia = new DataTransfer();
      transferencia.items.add(archivo);
      input.files = transferencia.files;
    } catch {
      archivo = original;
    }
  }
  input.setCustomValidity("");

  const totalFormulario = Array.from(input.form?.querySelectorAll<HTMLInputElement>('input[type="file"]') ?? [])
    .flatMap((i) => Array.from(i.files ?? []))
    .reduce((suma, f) => suma + f.size, 0);
  const error = problemaDeArchivo({
    tipo: archivo.type,
    tamanio: archivo.size,
    totalFormulario,
    obligatorio: input.required,
  });
  if (error) {
    input.value = "";
    return { error };
  }
  return { archivo };
}
