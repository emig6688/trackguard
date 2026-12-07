"use client";

import {
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type Punto = { t: number; promedio: number | null; minimo: number | null; maximo: number | null };

const TZ_ARGENTINA = "America/Argentina/Buenos_Aires";
const OFFSET_ARGENTINA_MS = -3 * 3600 * 1000; // sin horario de verano

function fueraDeRango(valor: number, minimo: number | null, maximo: number | null) {
  return (minimo != null && valor < minimo) || (maximo != null && valor > maximo);
}

function formatearEje(t: number, periodo: "24h" | "7d") {
  const fecha = new Date(t);
  return periodo === "24h"
    ? fecha.toLocaleTimeString("es-AR", {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZone: TZ_ARGENTINA,
      })
    : fecha.toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", timeZone: TZ_ARGENTINA });
}

function formatearCompleto(t: number) {
  return new Date(t).toLocaleString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: TZ_ARGENTINA,
  });
}

// Marcas del eje X alineadas a la hora argentina (cada 4 h en 24 h, cada día en 7 d).
function marcasDelEje(desde: number, hasta: number, periodo: "24h" | "7d") {
  const paso = periodo === "24h" ? 4 * 3600 * 1000 : 24 * 3600 * 1000;
  const primera = Math.ceil((desde - OFFSET_ARGENTINA_MS) / paso) * paso + OFFSET_ARGENTINA_MS;
  const marcas: number[] = [];
  for (let t = primera; t <= hasta; t += paso) marcas.push(t);
  return marcas;
}

function TooltipTemperatura({
  active,
  payload,
  minimo,
  maximo,
}: {
  active?: boolean;
  payload?: { payload: Punto }[];
  minimo: number | null;
  maximo: number | null;
}) {
  const punto = payload?.[0]?.payload;
  if (!active || !punto || punto.promedio == null) return null;
  const fuera = fueraDeRango(punto.promedio, minimo, maximo);
  return (
    <div className="rounded-md border bg-card px-3 py-2 text-sm shadow-md">
      <p className="font-medium">{formatearCompleto(punto.t)}</p>
      <p className="tabular-nums">
        {punto.promedio.toLocaleString("es-AR")}°C{" "}
        {fuera && <span className="font-medium text-destructive">· fuera de rango</span>}
      </p>
      {punto.minimo != null && punto.maximo != null && punto.minimo !== punto.maximo && (
        <p className="tabular-nums text-xs text-muted-foreground">
          mín {punto.minimo.toLocaleString("es-AR")}° · máx {punto.maximo.toLocaleString("es-AR")}°
        </p>
      )}
    </div>
  );
}

export function TemperaturaChart({
  puntos,
  minimo,
  maximo,
  periodo,
  desde,
  hasta,
  alto = 300,
}: {
  puntos: Punto[];
  minimo: number | null;
  maximo: number | null;
  periodo: "24h" | "7d";
  desde: number;
  hasta: number;
  alto?: number;
}) {
  return (
    <div role="img" aria-label="Gráfico de temperatura del furgón en el período elegido. Los mismos datos están en la tabla de abajo.">
      <ResponsiveContainer width="100%" height={alto}>
        <ComposedChart data={puntos} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={[desde, hasta]}
            ticks={marcasDelEje(desde, hasta, periodo)}
            tickFormatter={(t: number) => formatearEje(t, periodo)}
            tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
            axisLine={{ stroke: "var(--border)" }}
            tickLine={false}
          />
          <YAxis
            domain={[
              (dataMin: number) => Math.floor(Math.min(dataMin, minimo ?? dataMin) - 1),
              (dataMax: number) => Math.ceil(Math.max(dataMax, maximo ?? dataMax) + 1),
            ]}
            tickFormatter={(v: number) => `${v}°`}
            tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
            axisLine={false}
            tickLine={false}
            width={44}
          />
          {minimo != null && maximo != null && (
            <ReferenceArea y1={minimo} y2={maximo} fill="var(--success)" fillOpacity={0.1} stroke="none" />
          )}
          {minimo != null && (
            <ReferenceLine y={minimo} stroke="var(--success)" strokeOpacity={0.6} strokeDasharray="4 4" />
          )}
          {maximo != null && (
            <ReferenceLine y={maximo} stroke="var(--success)" strokeOpacity={0.6} strokeDasharray="4 4" />
          )}
          <Tooltip
            content={<TooltipTemperatura minimo={minimo} maximo={maximo} />}
            cursor={{ stroke: "var(--muted-foreground)" }}
          />
          <Line
            type="monotone"
            dataKey="promedio"
            stroke="var(--chart-2)"
            strokeWidth={2}
            connectNulls={false}
            isAnimationActive={false}
            dot={(props: { cx?: number; cy?: number; index?: number; payload?: Punto }) => {
              const { cx, cy, index, payload } = props;
              if (cx == null || cy == null || !payload || payload.promedio == null) return <g key={`d-${index}`} />;
              const fuera = fueraDeRango(payload.promedio, minimo, maximo);
              // Una lectura aislada (sin vecinas) no dibuja línea: sin punto
              // quedaría invisible.
              const aislada =
                index != null && puntos[index - 1]?.promedio == null && puntos[index + 1]?.promedio == null;
              if (!fuera && !aislada) return <g key={`d-${index}`} />;
              // Los puntos fuera de rango van marcados en rojo con un anillo del color
              // de la tarjeta, para que se distingan de la línea aun si se superponen.
              return (
                <circle
                  key={`d-${index}`}
                  cx={cx}
                  cy={cy}
                  // En el gráfico chico los puntos quedan casi encimados: con
                  // anillo, cada uno tapaba al anterior y no se veía el tramo.
                  r={alto < 200 ? 2.5 : 4}
                  fill={fuera ? "var(--destructive)" : "var(--chart-2)"}
                  stroke={alto < 200 ? "none" : "var(--card)"}
                  strokeWidth={2}
                />
              );
            }}
            activeDot={{ r: 5 }}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
