import { Document, Page, Text, View, StyleSheet, Svg, Line, Rect, Circle } from "@react-pdf/renderer";
import { formatearFechaHora } from "@/lib/fecha";
import { textoDuracion } from "@/lib/telemetria-frio";
import { estaFueraDeRango } from "@/lib/estado-frio";
import { ETIQUETA_INCIDENTE } from "@/components/calidad/etiquetas";
import type { DatosReporteTemperatura } from "@/lib/reporte-temperatura";

const ROJO = "#b91c1c";
const VERDE = "#15803d";
const ANCHO = 523;
const ALTO = 150;
const MARGEN = 28;

const styles = StyleSheet.create({
  page: { padding: 36, paddingBottom: 48, fontSize: 9, fontFamily: "Helvetica", color: "#1f2937" },
  h1: { fontSize: 18, fontWeight: 700, marginBottom: 2 },
  h2: { fontSize: 11, fontWeight: 700, marginTop: 14, marginBottom: 6 },
  subtitle: { fontSize: 10, color: "#6b7280" },
  resumen: { flexDirection: "row", gap: 8, marginTop: 12 },
  dato: { flex: 1, border: "0.5pt solid #d1d5db", borderRadius: 4, padding: 6 },
  datoTitulo: { fontSize: 7, color: "#6b7280", marginBottom: 2 },
  datoValor: { fontSize: 13, fontWeight: 700 },
  trHead: { flexDirection: "row", borderBottom: "1pt solid #1f2937", paddingBottom: 4, marginBottom: 2 },
  tr: { flexDirection: "row", borderBottom: "0.5pt solid #e5e7eb", paddingVertical: 2 },
  th: { flex: 1, fontWeight: 700, fontSize: 8 },
  td: { flex: 1, fontSize: 8 },
  nota: { fontSize: 8, color: "#6b7280", marginTop: 4 },
  footer: { position: "absolute", bottom: 20, left: 36, right: 36, fontSize: 8, color: "#9ca3af" },
});

const grados = (v: number | null) => (v == null ? "—" : `${v.toLocaleString("es-AR")} °C`);

function Grafico({ datos }: { datos: DatosReporteTemperatura }) {
  const { horas, rango, desde, hasta } = datos;
  const valores = horas.flatMap((h) => [h.minimo, h.maximo]);
  const piso = Math.floor(Math.min(...valores, rango.minimo ?? Infinity) - 1);
  const techo = Math.ceil(Math.max(...valores, rango.maximo ?? -Infinity) + 1);
  const x = (t: number) =>
    MARGEN + ((t - desde.getTime()) / Math.max(1, hasta.getTime() - desde.getTime())) * (ANCHO - MARGEN - 4);
  const y = (v: number) => ALTO - 4 - ((v - piso) / (techo - piso)) * (ALTO - 8);
  const arriba = rango.maximo ?? techo;
  const abajo = rango.minimo ?? piso;

  return (
    <Svg width={ANCHO} height={ALTO}>
      {(rango.minimo != null || rango.maximo != null) && (
        <Rect x={MARGEN} y={y(arriba)} width={ANCHO - MARGEN - 4} height={y(abajo) - y(arriba)} fill="#dcfce7" />
      )}
      {[techo, rango.maximo, rango.minimo, piso]
        .filter((v): v is number => v != null)
        .map((v, i) => (
          <Text key={i} x={0} y={y(v) + 3} style={{ fontSize: 7 }} fill="#6b7280">
            {`${v}°`}
          </Text>
        ))}
      <Line x1={MARGEN} y1={ALTO - 4} x2={ANCHO - 4} y2={ALTO - 4} stroke="#d1d5db" strokeWidth={0.5} />
      {horas.map((h, i) => {
        const centro = x(h.inicio.getTime());
        const anterior = horas[i - 1];
        const seguida = anterior && h.inicio.getTime() - anterior.inicio.getTime() <= 2 * 3600 * 1000;
        const fuera = estaFueraDeRango(h.minimo, rango) || estaFueraDeRango(h.maximo, rango);
        return [
          seguida ? (
            <Line
              key={`l${i}`}
              x1={x(anterior.inicio.getTime())}
              y1={y(anterior.promedio)}
              x2={centro}
              y2={y(h.promedio)}
              stroke="#1f2937"
              strokeWidth={0.8}
            />
          ) : (
            <Circle key={`p${i}`} cx={centro} cy={y(h.promedio)} r={0.9} fill="#1f2937" />
          ),
          fuera ? (
            <Circle
              key={`f${i}`}
              cx={centro}
              cy={y(estaFueraDeRango(h.maximo, rango) ? h.maximo : h.minimo)}
              r={1.6}
              fill={ROJO}
            />
          ) : null,
        ];
      })}
    </Svg>
  );
}

export function ReporteTemperaturaDocument({
  datos,
  generadoEn,
}: {
  datos: DatosReporteTemperatura;
  generadoEn: Date;
}) {
  const { rango, horas, incidentes } = datos;
  const hayRango = rango.minimo != null || rango.maximo != null;

  return (
    <Document title={`Temperatura ${datos.patente}`}>
      <Page size="A4" style={styles.page}>
        <Text style={styles.h1}>Informe de temperatura — {datos.patente}</Text>
        <Text style={styles.subtitle}>
          {datos.empresa} · Del {formatearFechaHora(datos.desde)} al {formatearFechaHora(datos.hasta)}
        </Text>
        <Text style={styles.subtitle}>
          Rango permitido: {hayRango ? `${grados(rango.minimo)} a ${grados(rango.maximo)}` : "sin definir"}
        </Text>

        <View style={styles.resumen}>
          {[
            ["Lecturas en rango", datos.porcentajeEnRango == null ? "—" : `${datos.porcentajeEnRango.toLocaleString("es-AR")} %`],
            ["Mínima", grados(datos.minima)],
            ["Promedio", grados(datos.promedio)],
            ["Máxima", grados(datos.maxima)],
            ["Horas sin datos", `${datos.horasSinDatos} de ${datos.horasTotales}`],
          ].map(([titulo, valor]) => (
            <View key={titulo} style={styles.dato}>
              <Text style={styles.datoTitulo}>{titulo}</Text>
              <Text style={styles.datoValor}>{valor}</Text>
            </View>
          ))}
        </View>

        <Text style={styles.h2}>Evolución</Text>
        {horas.length === 0 ? (
          <Text>No hay lecturas de temperatura en este período.</Text>
        ) : (
          <>
            <Grafico datos={datos} />
            <View style={{ flexDirection: "row", justifyContent: "space-between", paddingLeft: MARGEN }}>
              {[0, 0.5, 1].map((parte) => (
                <Text key={parte} style={{ fontSize: 7, color: "#6b7280" }}>
                  {formatearFechaHora(
                    new Date(datos.desde.getTime() + (datos.hasta.getTime() - datos.desde.getTime()) * parte)
                  )}
                </Text>
              ))}
            </View>
            <Text style={styles.nota}>
              Línea: promedio por hora. Franja verde: rango permitido. Puntos rojos: horas con alguna lectura fuera de
              rango. Los cortes son horas sin datos.
            </Text>
          </>
        )}

        <Text style={styles.h2}>Incidentes del período</Text>
        {incidentes.length === 0 ? (
          <Text style={{ color: VERDE }}>No se registraron alertas.</Text>
        ) : (
          <View>
            <View style={styles.trHead}>
              <Text style={[styles.th, { flex: 1.6 }]}>Incidente</Text>
              <Text style={styles.th}>Desde</Text>
              <Text style={styles.th}>Hasta</Text>
              <Text style={styles.th}>Duración</Text>
            </View>
            {incidentes.map((i, n) => (
              <View key={n} style={styles.tr} wrap={false}>
                <Text style={[styles.td, { flex: 1.6 }]}>{ETIQUETA_INCIDENTE[i.tipo] ?? i.tipo}</Text>
                <Text style={styles.td}>{formatearFechaHora(i.desde)}</Text>
                <Text style={styles.td}>{i.hasta ? formatearFechaHora(i.hasta) : "En curso"}</Text>
                <Text style={styles.td}>{textoDuracion(i.desde, i.hasta ?? datos.hasta)}</Text>
              </View>
            ))}
          </View>
        )}

        {horas.length > 0 && (
          <>
            <Text style={styles.h2}>Registro por hora</Text>
            <View style={styles.trHead}>
              <Text style={[styles.th, { flex: 1.6 }]}>Hora (desde)</Text>
              <Text style={styles.th}>Promedio</Text>
              <Text style={styles.th}>Mínima</Text>
              <Text style={styles.th}>Máxima</Text>
              <Text style={styles.th}>Estado</Text>
            </View>
            {horas.map((h) => {
              const fuera = estaFueraDeRango(h.minimo, rango) || estaFueraDeRango(h.maximo, rango);
              return (
                <View key={h.inicio.getTime()} style={styles.tr} wrap={false}>
                  <Text style={[styles.td, { flex: 1.6 }]}>{formatearFechaHora(h.inicio)}</Text>
                  <Text style={styles.td}>{grados(h.promedio)}</Text>
                  <Text style={styles.td}>{grados(h.minimo)}</Text>
                  <Text style={styles.td}>{grados(h.maximo)}</Text>
                  <Text style={[styles.td, fuera ? { color: ROJO, fontWeight: 700 } : {}]}>
                    {!hayRango ? "—" : fuera ? "Fuera de rango" : "En rango"}
                  </Text>
                </View>
              );
            })}
          </>
        )}

        <Text
          style={styles.footer}
          fixed
          render={({ pageNumber, totalPages }) =>
            `TruckGuard · Datos registrados automáticamente por el sensor del vehículo · Generado el ${formatearFechaHora(generadoEn)} · Página ${pageNumber} de ${totalPages}`
          }
        />
      </Page>
    </Document>
  );
}
