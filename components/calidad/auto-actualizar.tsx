"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Vuelve a pedir los datos cada tanto mientras la pestaña está a la vista. */
export function AutoActualizar({ segundos = 60 }: { segundos?: number }) {
  const router = useRouter();
  useEffect(() => {
    const actualizar = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const intervalo = setInterval(actualizar, segundos * 1000);
    document.addEventListener("visibilitychange", actualizar);
    return () => {
      clearInterval(intervalo);
      document.removeEventListener("visibilitychange", actualizar);
    };
  }, [router, segundos]);
  return null;
}
