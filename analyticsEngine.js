// -----------------------------------------------------------------------------
// Cálculos analíticos a partir de datos REALES (mesas + historial de sesiones).
// -----------------------------------------------------------------------------
// Regla de oro de este módulo: si no hay suficientes datos para calcular una
// métrica con sentido, se devuelve `null` (o un mensaje explícito) en lugar
// de inventar un número. La UI debe mostrar "Datos insuficientes para
// generar este análisis." en esos casos — nunca una cifra de relleno.

export const MIN_SESSIONS_FOR_AVERAGES = 3;
export const MIN_SESSIONS_FOR_PROBLEMS = 5;
export const MIN_SESSIONS_FOR_PEAK_HOUR = 5;

function closedSessions(sessions) {
  return sessions.filter((s) => s.duration_seconds != null);
}

function average(numbers) {
  if (!numbers.length) return null;
  return numbers.reduce((a, b) => a + b, 0) / numbers.length;
}

// ---- Dashboard: estado actual + métricas del periodo indicado ----
export function computeDashboardStats(tables, sessionsInPeriod) {
  const counts = { OCUPADA: 0, TERMINANDO: 0, LIBRE: 0, LIMPIANDO: 0, DISPONIBLE: 0 };
  tables.forEach((t) => { counts[t.status] = (counts[t.status] || 0) + 1; });

  const occupiedNow = counts.OCUPADA + counts.TERMINANDO;
  const occupancyPercent = tables.length ? Math.round((occupiedNow / tables.length) * 100) : 0;

  const closed = closedSessions(sessionsInPeriod);
  const avgDurationMin = closed.length >= MIN_SESSIONS_FOR_AVERAGES
    ? Math.round(average(closed.map((s) => s.duration_seconds)) / 60 * 10) / 10
    : null;

  const gapMinutes = computeGapsBetweenClients(sessionsInPeriod);
  const avgGapMin = gapMinutes.length >= MIN_SESSIONS_FOR_AVERAGES
    ? Math.round(average(gapMinutes) * 10) / 10
    : null;

  const tablesServed = sessionsInPeriod.length;
  const rotation = tables.length ? Math.round((tablesServed / tables.length) * 10) / 10 : null;

  return {
    counts,
    occupiedNow,
    occupancyPercent,
    tablesServed,
    avgDurationMin,
    avgGapMin,
    rotation,
  };
}

// Hueco (en minutos) entre la salida de una sesión y la entrada de la
// siguiente EN LA MISMA MESA — es el "tiempo medio entre clientes" real.
export function computeGapsBetweenClients(sessions) {
  const byTable = {};
  sessions.forEach((s) => {
    if (!byTable[s.table_id]) byTable[s.table_id] = [];
    byTable[s.table_id].push(s);
  });

  const gaps = [];
  Object.values(byTable).forEach((list) => {
    const sorted = [...list].sort((a, b) => new Date(a.entered_at) - new Date(b.entered_at));
    for (let i = 0; i < sorted.length - 1; i++) {
      if (!sorted[i].left_at) continue;
      const leftAt = new Date(sorted[i].left_at).getTime();
      const nextEnter = new Date(sorted[i + 1].entered_at).getTime();
      const gapMin = (nextEnter - leftAt) / 60000;
      if (gapMin >= 0) gaps.push(gapMin);
    }
  });
  return gaps;
}

// ---- Analítica por periodo (hoy / 7 días / 30 días) ----
export function computePeriodAnalytics(tables, sessions) {
  const closed = closedSessions(sessions);

  if (sessions.length < MIN_SESSIONS_FOR_AVERAGES) {
    return {
      hasEnoughData: false,
      message: "Datos insuficientes para generar este análisis.",
    };
  }

  const avgDurationMin = closed.length
    ? Math.round(average(closed.map((s) => s.duration_seconds)) / 60 * 10) / 10
    : null;

  const gapMinutes = computeGapsBetweenClients(sessions);
  const avgGapMin = gapMinutes.length ? Math.round(average(gapMinutes) * 10) / 10 : null;

  const rotation = tables.length ? Math.round((sessions.length / tables.length) * 10) / 10 : null;

  // Hora punta real: franja horaria (por hora del día) con más entradas registradas.
  const hourCounts = {};
  sessions.forEach((s) => {
    const h = new Date(s.entered_at).getHours();
    hourCounts[h] = (hourCounts[h] || 0) + 1;
  });
  let peakHour = null;
  let peakHourCount = 0;
  Object.entries(hourCounts).forEach(([h, count]) => {
    if (count > peakHourCount) {
      peakHourCount = count;
      peakHour = Number(h);
    }
  });

  // Ocupación media por franja horaria (para la gráfica), a partir de las
  // entradas reales registradas — no de un patrón inventado.
  const hourlyOccupancy = Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    entries: hourCounts[h] || 0,
  }));

  // Rendimiento por mesa: nº de sesiones y duración media, por mesa.
  const byTable = {};
  sessions.forEach((s) => {
    if (!byTable[s.table_number]) byTable[s.table_number] = [];
    byTable[s.table_number].push(s);
  });
  const perTablePerformance = Object.entries(byTable).map(([number, list]) => {
    const closedList = list.filter((s) => s.duration_seconds != null);
    return {
      tableNumber: Number(number),
      sessionCount: list.length,
      avgDurationMin: closedList.length
        ? Math.round(average(closedList.map((s) => s.duration_seconds)) / 60 * 10) / 10
        : null,
    };
  }).sort((a, b) => b.sessionCount - a.sessionCount);

  return {
    hasEnoughData: true,
    totalSessions: sessions.length,
    closedSessions: closed.length,
    avgDurationMin,
    avgGapMin,
    rotation,
    peakHour,
    peakHourCount,
    hourlyOccupancy,
    perTablePerformance,
  };
}

// ---- Problemas operativos detectados (solo con datos reales) ----
export function computeProblems(tables, sessions) {
  const problems = [];
  const closed = closedSessions(sessions);

  if (sessions.length < MIN_SESSIONS_FOR_PROBLEMS) {
    return [{
      severity: "neutral",
      icon: "ℹ️",
      tag: "Sin datos suficientes",
      title: "Todavía no hay histórico suficiente",
      text: "Datos insuficientes para generar este análisis. Necesitamos al menos " + MIN_SESSIONS_FOR_PROBLEMS + " sesiones registradas.",
    }];
  }

  // 1) Tiempo medio de transición entre clientes
  const gapMinutes = computeGapsBetweenClients(sessions);
  if (gapMinutes.length >= MIN_SESSIONS_FOR_AVERAGES) {
    const avgGap = average(gapMinutes);
    if (avgGap > 15) {
      problems.push({
        severity: "danger",
        icon: "🔴",
        tag: "Atención",
        title: "Tiempo de transición elevado",
        text: `El tiempo medio de transición entre clientes es de <b>${Math.round(avgGap)} min</b>, por encima de lo recomendable (idealmente por debajo de 15 min).`,
      });
    } else {
      problems.push({
        severity: "success",
        icon: "🟢",
        tag: "Buen rendimiento",
        title: "Transición entre clientes correcta",
        text: `El tiempo medio de transición entre clientes es de <b>${Math.round(avgGap)} min</b>, dentro de un rango saludable.`,
      });
    }
  }

  // 2) Mesa con duración media significativamente superior al resto
  const byTable = {};
  sessions.forEach((s) => {
    if (!byTable[s.table_number]) byTable[s.table_number] = [];
    byTable[s.table_number].push(s);
  });
  const tableAverages = Object.entries(byTable)
    .map(([number, list]) => {
      const closedList = list.filter((s) => s.duration_seconds != null);
      if (closedList.length < 2) return null;
      return { tableNumber: Number(number), avgMin: average(closedList.map((s) => s.duration_seconds)) / 60 };
    })
    .filter(Boolean);

  if (tableAverages.length >= 2) {
    const overallAvg = average(tableAverages.map((t) => t.avgMin));
    const worst = tableAverages.reduce((max, t) => (t.avgMin > max.avgMin ? t : max), tableAverages[0]);
    if (worst.avgMin > overallAvg * 1.25) {
      const pct = Math.round(((worst.avgMin - overallAvg) / overallAvg) * 100);
      problems.push({
        severity: "warning",
        icon: "🟡",
        tag: "Rotación baja",
        title: `La Mesa ${worst.tableNumber} tarda más de lo habitual`,
        text: `La <b>Mesa ${worst.tableNumber}</b> tiene una duración media un <b>${pct}%</b> superior a la del resto de mesas.`,
      });
    }
  }

  // 3) Franja horaria de mayor ocupación (si hay suficientes entradas)
  if (sessions.length >= MIN_SESSIONS_FOR_PEAK_HOUR) {
    const hourCounts = {};
    sessions.forEach((s) => {
      const h = new Date(s.entered_at).getHours();
      hourCounts[h] = (hourCounts[h] || 0) + 1;
    });
    const sortedHours = Object.entries(hourCounts).sort((a, b) => b[1] - a[1]);
    if (sortedHours.length) {
      const [peakHour] = sortedHours[0];
      const h = Number(peakHour);
      problems.push({
        severity: "success",
        icon: "🟢",
        tag: "Hora punta",
        title: "Franja de mayor ocupación identificada",
        text: `La ocupación alcanza el máximo entre las <b>${String(h).padStart(2, "0")}:00</b> y las <b>${String((h + 1) % 24).padStart(2, "0")}:00</b>.`,
      });
    }
  }

  if (problems.length === 0) {
    problems.push({
      severity: "neutral",
      icon: "ℹ️",
      tag: "Sin hallazgos",
      title: "Sin problemas destacables por ahora",
      text: "Con los datos disponibles no se ha detectado ningún patrón problemático todavía.",
    });
  }

  return problems;
}

// ---- Oportunidades económicas: solo con datos reales + parámetros del restaurante ----
export function computeOpportunities(tables, sessions, restaurant) {
  const avgTicket = restaurant.avg_ticket != null ? Number(restaurant.avg_ticket) : null;

  if (sessions.length < MIN_SESSIONS_FOR_PROBLEMS) {
    return {
      hasEnoughData: false,
      message: "Necesitamos más datos para calcular una estimación. Sigue usando la detección o registra mesas manualmente durante unos días.",
    };
  }

  if (avgTicket == null) {
    return {
      hasEnoughData: false,
      message: 'Configura el "ticket medio por cliente" en Ajustes del restaurante para poder calcular una estimación económica.',
    };
  }

  const gapMinutes = computeGapsBetweenClients(sessions);
  const closed = closedSessions(sessions);
  const opportunities = [];

  // Oportunidad 1: transición entre clientes
  if (gapMinutes.length >= MIN_SESSIONS_FOR_AVERAGES) {
    const avgGap = average(gapMinutes);
    const targetGap = 10; // minutos objetivo, razonable para hostelería
    if (avgGap > targetGap) {
      const minutesSaved = Math.round((avgGap - targetGap) * 10) / 10;
      // Estimación conservadora: minutos ahorrados por mesa y por día,
      // convertidos a "clientes adicionales" usando la duración media real.
      const avgDurationMin = closed.length ? average(closed.map((s) => s.duration_seconds)) / 60 : null;
      if (avgDurationMin) {
        const extraTurnsPerTablePerDay = minutesSaved / avgDurationMin;
        const extraRevenuePerDay = Math.round(extraTurnsPerTablePerDay * tables.length * avgTicket);
        opportunities.push({
          severity: "danger",
          icon: "🔴",
          tag: "Transición entre clientes",
          title: "Tiempo de transición por encima del objetivo",
          problem: `El tiempo medio de transición entre clientes es de <b>${Math.round(avgGap)} min</b> (objetivo: ${targetGap} min).`,
          impact: "Cada minuto de más entre clientes es una mesa que tarda más en volver a generar ingresos.",
          recommendation: "Revisa el protocolo de recogida y preparación de mesa para acelerar la transición.",
          potentialLabel: extraRevenuePerDay > 0
            ? `Hasta +${extraRevenuePerDay.toLocaleString("es-ES")} €/día si se reduce a ${targetGap} min`
            : "Sin impacto estimable con los datos actuales",
        });
      }
    }
  }

  // Oportunidad 2: mesa con menor rotación
  const byTable = {};
  sessions.forEach((s) => {
    if (!byTable[s.table_number]) byTable[s.table_number] = [];
    byTable[s.table_number].push(s);
  });
  const tableStats = Object.entries(byTable).map(([number, list]) => ({
    tableNumber: Number(number),
    sessionCount: list.length,
  }));
  if (tableStats.length >= 2) {
    const avgSessions = average(tableStats.map((t) => t.sessionCount));
    const worst = tableStats.reduce((min, t) => (t.sessionCount < min.sessionCount ? t : min), tableStats[0]);
    if (worst.sessionCount < avgSessions * 0.7) {
      const missedTurns = Math.round(avgSessions - worst.sessionCount);
      const extraRevenue = Math.round(missedTurns * avgTicket);
      opportunities.push({
        severity: "warning",
        icon: "🟡",
        tag: "Rotación por mesa",
        title: `La Mesa ${worst.tableNumber} rota menos que el resto`,
        problem: `La <b>Mesa ${worst.tableNumber}</b> ha registrado <b>${worst.sessionCount}</b> sesiones frente a una media de <b>${Math.round(avgSessions)}</b> en el resto de mesas.`,
        impact: "Esa mesa está generando menos turnos de los que podría en el mismo periodo.",
        recommendation: "Revisa su ubicación, visibilidad o si el personal la está usando con la misma frecuencia que las demás.",
        potentialLabel: extraRevenue > 0
          ? `Hasta +${extraRevenue.toLocaleString("es-ES")} € si igualara la media`
          : "Sin impacto estimable con los datos actuales",
      });
    }
  }

  // Oportunidad 3: ocupación media baja en general
  const occupancySamples = sessions.length;
  const totalPossibleSlots = tables.length * 12; // orientativo: 12 franjas evaluables/día en el periodo cargado
  if (totalPossibleSlots > 0) {
    const utilization = occupancySamples / totalPossibleSlots;
    if (utilization < 0.4) {
      opportunities.push({
        severity: "warning",
        icon: "🟡",
        tag: "Ocupación general",
        title: "Margen de ocupación disponible",
        problem: `Con los datos registrados, la ocupación general del periodo es moderada-baja.`,
        impact: "Hay franjas con mesas disponibles que podrían aprovecharse mejor con acciones comerciales.",
        recommendation: "Valora promociones en las franjas de menor ocupación detectadas en Analítica.",
        potentialLabel: "Estimación no disponible: depende de la acción comercial concreta que se aplique",
      });
    }
  }

  if (opportunities.length === 0) {
    return {
      hasEnoughData: true,
      opportunities: [],
      message: "No se han detectado oportunidades claras de mejora con los datos actuales. Buen trabajo.",
    };
  }

  return { hasEnoughData: true, opportunities };
}
