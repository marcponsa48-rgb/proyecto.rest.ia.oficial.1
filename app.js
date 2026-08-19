// =============================================================================
// TableSense AI — orquestador principal de la aplicación (Modo real + Demo)
// =============================================================================
import { SUPABASE_CONFIGURED } from "./supabaseClient.js";
import * as auth from "./auth.js";
import { RealEngine } from "./realEngine.js";
import { DemoEngine } from "./demoEngine.js";
import {
  loadDetectionModel,
  detectPersons,
  zoneToPixels,
  overlapRatio,
  ZoneOccupancyFilter,
} from "./detection.js";
import {
  STATUS,
  STATUS_LIST,
  formatTime,
  formatMinutes,
  minutesSince,
} from "./statusConstants.js";
import {
  computeDashboardStats,
  computePeriodAnalytics,
  computeProblems,
  computeOpportunities,
  MIN_SESSIONS_FOR_PROBLEMS,
} from "./analyticsEngine.js";

// ---------------------------------------------------------------------------
// 1) ESTADO GLOBAL DE LA APLICACIÓN
// ---------------------------------------------------------------------------
const app = {
  session: null,
  user: null,
  mode: "real", // "real" | "demo" — por defecto MODO REAL
  engine: null, // instancia de RealEngine o DemoEngine
  currentView: "dashboard",
  currentPeriod: "today",
  periodSessions: [],

  camera: { stream: null, active: false, devices: [] },
  detection: {
    active: false,
    intervalId: null,
    filters: new Map(), // tableId -> ZoneOccupancyFilter
  },

  zoneEditor: {
    selectedTableId: null,
    draft: new Map(), // tableId -> {x,y,w,h} sin guardar todavía
    dragState: null,
  },

  charts: { occupancy: null, perTable: null },
};

// ---------------------------------------------------------------------------
// 2) ARRANQUE
// ---------------------------------------------------------------------------
async function boot() {
  wireAuthForms();
  wireAppShellEvents();

  if (!SUPABASE_CONFIGURED) {
    document.getElementById("configMissingScreen").hidden = false;
    document.getElementById("continueDemoFromMissingConfigBtn").addEventListener("click", () => {
      document.getElementById("configMissingScreen").hidden = true;
      enterDemoMode();
    });
    return;
  }

  auth.onAuthStateChange(async (session) => {
    app.session = session;
    if (session) {
      await handleAuthenticated(session);
    } else if (app.mode !== "demo") {
      showAuthScreen();
    }
  });

  try {
    const session = await auth.getSession();
    if (session) {
      await handleAuthenticated(session);
    } else {
      showAuthScreen();
    }
  } catch (err) {
    showAuthScreen();
    setAuthMessage("No se pudo comprobar tu sesión: " + err.message, true);
  }

  // Enlace de recuperación de contraseña (Supabase redirige aquí con un token)
  if (window.location.search.includes("resetPassword") || window.location.hash.includes("type=recovery")) {
    showAuthForm("resetPassword");
  }
}

async function handleAuthenticated(session) {
  app.user = session.user;
  try {
    const restaurant = await auth.ensureRestaurant(session.user);
    app.mode = restaurant.app_mode || "real";
    app.engine = new RealEngine(restaurant);
    app.engine.onChange(() => renderAll());
    await app.engine.loadTables();
    hideAuthScreen();
    showAppShell();
    document.getElementById("accountEmailLabel").textContent = session.user.email;
    await refreshPeriodData();
    renderAll();
    populateSettingsForm();
    startPeriodicRefresh();
  } catch (err) {
    setAuthMessage("No se pudo cargar tu restaurante: " + err.message, true);
    showAuthScreen();
  }
}

function enterDemoMode() {
  app.mode = "demo";
  app.user = null;
  app.engine = new DemoEngine();
  app.engine.onChange(() => renderAll());
  hideAuthScreen();
  showAppShell();
  document.getElementById("accountEmailLabel").textContent = "Sin cuenta (modo demo)";
  refreshPeriodData().then(renderAll);
  populateSettingsForm();
  document.getElementById("demoControls").hidden = false;
}

// ---------------------------------------------------------------------------
// 3) PANTALLAS: AUTH / APP SHELL
// ---------------------------------------------------------------------------
function showAuthScreen() {
  document.getElementById("authScreen").hidden = false;
  document.getElementById("appShell").hidden = true;
}
function hideAuthScreen() {
  document.getElementById("authScreen").hidden = true;
}
function showAppShell() {
  document.getElementById("appShell").hidden = false;
}

function setAuthMessage(msg, isError) {
  const el = document.getElementById("authMessage");
  el.textContent = msg || "";
  el.classList.toggle("error", Boolean(isError));
}

function showAuthForm(name) {
  ["login", "signup", "forgot", "resetPassword"].forEach((f) => {
    const el = document.getElementById(f + "Form");
    if (el) el.hidden = f !== name;
  });
  document.querySelectorAll(".auth-tab").forEach((t) => t.classList.toggle("active", t.dataset.form === name));
  setAuthMessage("");
}

function wireAuthForms() {
  document.getElementById("authTabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".auth-tab");
    if (btn) showAuthForm(btn.dataset.form);
  });

  document.getElementById("forgotPasswordBtn").addEventListener("click", () => showAuthForm("forgot"));
  document.getElementById("backToLoginBtn").addEventListener("click", () => showAuthForm("login"));

  document.getElementById("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    setAuthMessage("Iniciando sesión...");
    try {
      await auth.signIn(fd.get("email"), fd.get("password"));
      setAuthMessage("");
    } catch (err) {
      setAuthMessage(translateAuthError(err), true);
    }
  });

  document.getElementById("signupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    setAuthMessage("Creando cuenta...");
    try {
      const result = await auth.signUp(fd.get("email"), fd.get("password"));
      if (result.session) {
        // Confirmación de email desactivada en el proyecto: sesión inmediata.
        const restaurant = await auth.ensureRestaurant(result.user);
        await auth.updateRestaurant(restaurant.id, { name: fd.get("restaurantName") || restaurant.name });
      } else {
        setAuthMessage("Cuenta creada. Revisa tu email para confirmar la cuenta antes de iniciar sesión.");
      }
    } catch (err) {
      setAuthMessage(translateAuthError(err), true);
    }
  });

  document.getElementById("forgotForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    setAuthMessage("Enviando email...");
    try {
      await auth.sendPasswordReset(fd.get("email"));
      setAuthMessage("Te hemos enviado un email con un enlace para restablecer tu contraseña.");
    } catch (err) {
      setAuthMessage(translateAuthError(err), true);
    }
  });

  document.getElementById("resetPasswordForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    setAuthMessage("Guardando nueva contraseña...");
    try {
      await auth.updatePassword(fd.get("password"));
      setAuthMessage("Contraseña actualizada. Ya puedes usar tu cuenta con normalidad.");
      showAuthForm("login");
    } catch (err) {
      setAuthMessage(translateAuthError(err), true);
    }
  });

  document.getElementById("continueDemoBtn").addEventListener("click", () => enterDemoMode());
}

function translateAuthError(err) {
  const msg = (err && err.message) || "Error desconocido";
  if (msg.includes("Invalid login credentials")) return "Email o contraseña incorrectos.";
  if (msg.includes("User already registered")) return "Ya existe una cuenta con ese email.";
  if (msg.includes("Password should be at least")) return "La contraseña debe tener al menos 6 caracteres.";
  return msg;
}

// ---------------------------------------------------------------------------
// 4) NAVEGACIÓN Y EVENTOS GENERALES DEL SHELL
// ---------------------------------------------------------------------------
const VIEW_TITLES = {
  dashboard: { title: "Dashboard", subtitle: "Estado en tiempo real de tu restaurante" },
  tables: { title: "Mesas", subtitle: "Configura y gestiona tus mesas" },
  analytics: { title: "Analítica", subtitle: "Basada en el historial real registrado" },
  opportunities: { title: "Oportunidades", subtitle: "¿Dónde estás perdiendo dinero?" },
  vision: { title: "Visión", subtitle: "Cámara, detección y zonas de mesa" },
  settings: { title: "Ajustes", subtitle: "Perfil, modo y privacidad" },
};

function switchView(view) {
  app.currentView = view;
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  document.getElementById("view-" + view).classList.add("active");
  document.querySelectorAll(".nav-item").forEach((btn) => btn.classList.toggle("active", btn.dataset.view === view));
  const meta = VIEW_TITLES[view];
  document.getElementById("viewTitle").textContent = meta.title;
  document.getElementById("viewSubtitle").textContent = meta.subtitle;

  if (view === "analytics") renderAnalyticsView();
  if (view === "vision") renderZoneEditorList();
}

function wireAppShellEvents() {
  document.getElementById("navMenu").addEventListener("click", (e) => {
    const btn = e.target.closest(".nav-item");
    if (btn) switchView(btn.dataset.view);
  });

  document.querySelectorAll("[data-goto-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.gotoView));
  });

  document.getElementById("logoutBtn").addEventListener("click", logout);
  document.getElementById("settingsLogoutBtn").addEventListener("click", logout);

  document.getElementById("periodToggle").addEventListener("click", async (e) => {
    const btn = e.target.closest(".period-btn");
    if (!btn) return;
    app.currentPeriod = btn.dataset.period;
    document.querySelectorAll(".period-btn").forEach((b) => b.classList.toggle("active", b === btn));
    await refreshPeriodData();
    renderAll();
  });

  document.getElementById("addTableBtn").addEventListener("click", async () => {
    try {
      await app.engine.addTable();
      renderAll();
    } catch (err) {
      alert("No se pudo crear la mesa: " + err.message);
    }
  });

  document.getElementById("modeSwitch").addEventListener("click", async (e) => {
    const btn = e.target.closest(".mode-switch-btn");
    if (!btn) return;
    await setMode(btn.dataset.mode);
  });

  document.getElementById("startDemoSimBtn").addEventListener("click", () => {
    if (app.mode === "demo") app.engine.start();
    syncDemoSimButtons();
  });
  document.getElementById("stopDemoSimBtn").addEventListener("click", () => {
    if (app.mode === "demo") app.engine.stop();
    syncDemoSimButtons();
  });

  document.getElementById("restaurantSettingsForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = document.getElementById("restaurantNameInput").value.trim();
    const ticketValue = document.getElementById("avgTicketInput").value;
    const patch = {
      name: name || "Mi restaurante",
      avg_ticket: ticketValue === "" ? null : Number(ticketValue),
    };
    const msgEl = document.getElementById("restaurantSettingsMessage");
    try {
      await app.engine.updateRestaurantSettings(patch);
      msgEl.textContent = "Guardado correctamente.";
      msgEl.classList.remove("error");
      renderAll();
    } catch (err) {
      msgEl.textContent = "Error al guardar: " + err.message;
      msgEl.classList.add("error");
    }
  });

  document.getElementById("saveDetectionSettingsBtn").addEventListener("click", async () => {
    const patch = {
      occupied_confirm_seconds: Number(document.getElementById("occupiedConfirmInput").value) || 2,
      free_confirm_seconds: Number(document.getElementById("freeConfirmInput").value) || 10,
      detection_threshold: Number(document.getElementById("confidenceInput").value) || 0.5,
      min_overlap_ratio: Number(document.getElementById("overlapInput").value) || 0.15,
    };
    try {
      await app.engine.updateRestaurantSettings(patch);
      applyDetectionSettingsToFilters();
      document.getElementById("detectionStatusText").textContent = "Parámetros de detección guardados.";
    } catch (err) {
      document.getElementById("detectionStatusText").textContent = "Error al guardar parámetros: " + err.message;
    }
  });

  wireCameraEvents();
  wireZoneEditorEvents();
}

async function logout() {
  stopCamera();
  if (app.mode === "demo" && app.engine) app.engine.stop();
  if (app.mode === "real" && SUPABASE_CONFIGURED) {
    try { await auth.signOut(); } catch (_e) { /* noop */ }
  }
  app.engine = null;
  app.user = null;
  app.session = null;
  document.getElementById("appShell").hidden = true;
  document.getElementById("demoControls").hidden = true;
  showAuthScreen();
  showAuthForm("login");
}

async function setMode(mode) {
  if (mode === app.mode) return;
  stopCamera();

  document.querySelectorAll(".mode-switch-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  document.getElementById("demoControls").hidden = mode !== "demo";
  document.getElementById("modeBadge").textContent = mode === "real" ? "MODO REAL" : "MODO DEMO";
  document.getElementById("modeBadge").classList.toggle("demo", mode === "demo");

  if (mode === "demo") {
    app.mode = "demo";
    app.engine = new DemoEngine();
    app.engine.onChange(() => renderAll());
  } else {
    if (!app.session) {
      alert("Necesitas iniciar sesión para usar el modo real.");
      document.querySelectorAll(".mode-switch-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === "demo"));
      return;
    }
    app.mode = "real";
    const restaurant = await auth.ensureRestaurant(app.user);
    await auth.updateRestaurant(restaurant.id, { app_mode: "real" });
    app.engine = new RealEngine(restaurant);
    app.engine.onChange(() => renderAll());
    await app.engine.loadTables();
  }

  if (app.mode === "real" && app.session) {
    await auth.updateRestaurant(app.engine.restaurant.id, { app_mode: "real" }).catch(() => {});
  }

  await refreshPeriodData();
  populateSettingsForm();
  renderAll();
}

function syncDemoSimButtons() {
  const running = app.mode === "demo" && app.engine.running;
  document.getElementById("startDemoSimBtn").disabled = running;
  document.getElementById("stopDemoSimBtn").disabled = !running;
}

// ---------------------------------------------------------------------------
// 5) CARGA DE DATOS POR PERIODO (hoy / 7 días / 30 días)
// ---------------------------------------------------------------------------
function periodStartIso(period) {
  const now = new Date();
  if (period === "today") {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return start.toISOString();
  }
  const days = period === "7d" ? 7 : 30;
  return new Date(now.getTime() - days * 86400000).toISOString();
}

async function refreshPeriodData() {
  if (!app.engine) return;
  try {
    app.periodSessions = await app.engine.loadSessionsSince(periodStartIso(app.currentPeriod));
  } catch (err) {
    console.error("Error cargando historial:", err);
    app.periodSessions = [];
  }
}

let refreshTimer = null;
function startPeriodicRefresh() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(async () => {
    if (!app.engine) return;
    await refreshPeriodData();
    renderAll();
  }, 20000);
}

// ---------------------------------------------------------------------------
// 6) RENDER — ORQUESTADOR GENERAL
// ---------------------------------------------------------------------------
function renderAll() {
  if (!app.engine) return;
  renderOnboardingBanner();
  renderProfileBar();
  renderTables();
  renderSummary();
  renderPredictions();
  renderKPIs();
  renderProblems();
  renderOpportunities();
  renderZonesOverlay();
  renderHistoryTable();
  updateLastUpdated();
  syncDemoSimButtons();
  if (app.currentView === "analytics") renderAnalyticsView();
  if (app.currentView === "vision") renderZoneEditorList();
}

function renderProfileBar() {
  const name = app.engine.restaurant.name || "Mi restaurante";
  document.getElementById("profileRestaurantName").textContent = name;
  document.getElementById("sidebarRestaurantName").textContent = name;
  const badge = document.getElementById("modeBadge");
  badge.textContent = app.mode === "real" ? "MODO REAL" : "MODO DEMO";
  badge.classList.toggle("demo", app.mode === "demo");
}

function renderOnboardingBanner() {
  const banner = document.getElementById("onboardingBanner");
  banner.hidden = app.engine.tables.length > 0;
}

function updateLastUpdated() {
  document.getElementById("lastUpdatedTime").textContent = formatTime(new Date());
}

// ---------------------------------------------------------------------------
// 7) MESAS
// ---------------------------------------------------------------------------
const tablesGrid = document.getElementById("tablesGrid");
const predictionsList = document.getElementById("predictionsList");

function renderTables() {
  tablesGrid.innerHTML = "";
  app.engine.tables.forEach((t) => tablesGrid.appendChild(renderTableCard(t)));
  document.getElementById("tableCountLabel").textContent = `${app.engine.tables.length} mesa${app.engine.tables.length === 1 ? "" : "s"} configurada${app.engine.tables.length === 1 ? "" : "s"}`;
}

function renderTableCard(table) {
  const info = STATUS[table.status];
  const isActive = table.status === "OCUPADA" || table.status === "TERMINANDO";

  const card = document.createElement("div");
  card.className = "table-card";
  card.style.setProperty("--card-accent", `var(${info.color})`);
  card.style.setProperty("--card-accent-bg", `var(${info.colorBg})`);
  card.dataset.tableId = table.id;

  const occupiedMin = isActive ? minutesSince(table.status_changed_at) : null;
  const freeMin = !isActive ? minutesSince(table.free_since) : null;

  card.innerHTML = `
    <div class="table-card-head">
      <span class="table-number">
        <input class="table-number-input" type="number" min="1" value="${table.number}" data-table-id="${table.id}">
      </span>
      <span class="table-badge" style="background:var(${info.colorBg}); color:var(${info.color});">${info.icon} ${info.label}</span>
    </div>
    <div class="table-meta">
      <div class="meta-item"><span class="meta-label">Tiempo ocupada</span><span class="meta-value">${occupiedMin != null ? occupiedMin + " min" : "—"}</span></div>
      <div class="meta-item"><span class="meta-label">Libre desde hace</span><span class="meta-value">${freeMin != null ? freeMin + " min" : "—"}</span></div>
    </div>
    <div class="table-updated">Actualizado: ${formatTime(table.status_changed_at)}</div>
    <div class="table-actions">
      ${STATUS_LIST.map((s) => `
        <button class="status-btn ${s.key === table.status ? "active-state" : ""}" data-table-id="${table.id}" data-status="${s.key}" ${s.key === table.status ? "disabled" : ""}>${s.icon} ${s.label}</button>
      `).join("")}
    </div>
    <button class="btn-remove-table" data-table-id="${table.id}" title="Eliminar mesa">🗑 Eliminar mesa</button>
  `;
  return card;
}

tablesGrid.addEventListener("click", async (e) => {
  const statusBtn = e.target.closest(".status-btn");
  if (statusBtn) {
    const table = app.engine.tables.find((t) => t.id === statusBtn.dataset.tableId);
    if (table && table.status !== statusBtn.dataset.status) {
      await app.engine.setTableStatus(table, statusBtn.dataset.status, "manual");
      renderAll();
    }
    return;
  }
  const removeBtn = e.target.closest(".btn-remove-table");
  if (removeBtn) {
    if (confirm("¿Eliminar esta mesa? Se perderá su configuración de zona (el historial ya registrado se conserva).")) {
      await app.engine.removeTable(removeBtn.dataset.tableId);
      renderAll();
    }
  }
});

tablesGrid.addEventListener("change", async (e) => {
  const input = e.target.closest(".table-number-input");
  if (!input) return;
  const table = app.engine.tables.find((t) => t.id === input.dataset.tableId);
  const newNumber = Number(input.value);
  if (table && newNumber && newNumber !== table.number) {
    try {
      await app.engine.renumberTable(table.id, newNumber);
    } catch (err) {
      alert("No se pudo cambiar el número de mesa (¿ya existe otra con ese número?): " + err.message);
    }
    renderAll();
  }
});

function renderPredictions() {
  const longOccupied = app.engine.tables.filter((t) => t.status === "OCUPADA" && minutesSince(t.status_changed_at) >= 60);
  if (longOccupied.length === 0) {
    predictionsList.innerHTML = `<div class="prediction-empty">Sin avisos por ahora.</div>`;
    return;
  }
  predictionsList.innerHTML = longOccupied.map((t) => `
    <div class="prediction-item">🔮 <b>Mesa ${t.number}</b> lleva ${minutesSince(t.status_changed_at)} min ocupada. Probablemente terminará próximamente.</div>
  `).join("");
}

// ---------------------------------------------------------------------------
// 8) DASHBOARD: RESUMEN + KPIs
// ---------------------------------------------------------------------------
function renderSummary() {
  const counts = { OCUPADA: 0, TERMINANDO: 0, LIBRE: 0, LIMPIANDO: 0, DISPONIBLE: 0 };
  app.engine.tables.forEach((t) => { counts[t.status] = (counts[t.status] || 0) + 1; });
  setText("countOcupada", counts.OCUPADA);
  setText("countTerminando", counts.TERMINANDO);
  setText("countLibre", counts.LIBRE);
  setText("countLimpiando", counts.LIMPIANDO);
  setText("countDisponible", counts.DISPONIBLE);
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function renderKPIs() {
  const stats = computeDashboardStats(app.engine.tables, app.periodSessions);
  const periodLabel = app.currentPeriod === "today" ? "de hoy" : app.currentPeriod === "7d" ? "de los últimos 7 días" : "de los últimos 30 días";
  document.getElementById("dashboardDataNote").textContent = `Datos reales ${periodLabel}` + (app.mode === "demo" ? " (modo demo)" : "");

  const kpis = [
    { label: "Ocupación actual", value: `${stats.occupancyPercent}%` },
    { label: "Mesas atendidas", value: `${stats.tablesServed}` },
    { label: "Tiempo medio de ocupación", value: stats.avgDurationMin != null ? `${stats.avgDurationMin} min` : "Sin datos" },
    { label: "Tiempo medio entre clientes", value: stats.avgGapMin != null ? `${stats.avgGapMin} min` : "Sin datos" },
    { label: "Rotación de mesas", value: stats.rotation != null ? `x${stats.rotation}` : "Sin datos" },
  ];

  document.getElementById("kpiGrid").innerHTML = kpis.map((k) => `
    <div class="kpi-card">
      <span class="kpi-label">${k.label}</span>
      <span class="kpi-value">${k.value}</span>
    </div>
  `).join("");
}

function renderProblems() {
  const problems = computeProblems(app.engine.tables, app.periodSessions);
  document.getElementById("problemsGrid").innerHTML = problems.map((p) => `
    <div class="problem-card" style="--severity-color: var(${severityVar(p.severity)}); --severity-bg: var(${severityVar(p.severity)}-light, var(--surface-alt));">
      <div class="problem-card-head"><span class="problem-tag">${p.icon} ${p.tag}</span></div>
      <p class="problem-title">${p.title}</p>
      <p class="problem-text">${p.text}</p>
    </div>
  `).join("");
}

function severityVar(severity) {
  if (severity === "danger") return "--danger";
  if (severity === "warning") return "--warning";
  if (severity === "success") return "--success";
  return "--text-muted";
}

// ---------------------------------------------------------------------------
// 9) OPORTUNIDADES
// ---------------------------------------------------------------------------
function renderOpportunities() {
  const result = computeOpportunities(app.engine.tables, app.periodSessions, app.engine.restaurant);
  const banner = document.getElementById("opportunitiesInsufficientData");
  const cardsEl = document.getElementById("opportunityCards");

  if (!result.hasEnoughData) {
    banner.hidden = false;
    banner.textContent = result.message;
    cardsEl.innerHTML = "";
    return;
  }
  banner.hidden = true;

  if (!result.opportunities.length) {
    cardsEl.innerHTML = `<div class="insufficient-data-banner">${result.message}</div>`;
    return;
  }

  cardsEl.innerHTML = result.opportunities.map((o) => `
    <div class="opportunity-card" style="--severity-color: var(${severityVar(o.severity)}); --severity-bg: var(${severityVar(o.severity)}-light, var(--surface-alt));">
      <div class="opportunity-card-head"><span class="problem-tag">${o.icon} ${o.tag}</span></div>
      <h4>${o.title}</h4>
      <div class="opportunity-row"><span class="row-label">Problema</span><span class="row-value">${o.problem}</span></div>
      <div class="opportunity-row"><span class="row-label">Impacto</span><span class="row-value">${o.impact}</span></div>
      <div class="opportunity-row"><span class="row-label">Recomendación</span><span class="row-value">${o.recommendation}</span></div>
      <div class="opportunity-potential">${o.potentialLabel}</div>
    </div>
  `).join("");
}

// ---------------------------------------------------------------------------
// 10) ANALÍTICA
// ---------------------------------------------------------------------------
function renderAnalyticsView() {
  const analytics = computePeriodAnalytics(app.engine.tables, app.periodSessions);
  const insufficientBanner = document.getElementById("analyticsInsufficientData");
  const content = document.getElementById("analyticsContent");

  if (!analytics.hasEnoughData) {
    insufficientBanner.hidden = false;
    content.style.display = "none";
    return;
  }
  insufficientBanner.hidden = true;
  content.style.display = "";

  document.getElementById("analyticsSummary").innerHTML = `
    <div class="kpi-card">
      <span class="kpi-label">Sesiones registradas</span>
      <span class="kpi-value">${analytics.totalSessions}</span>
    </div>
    <div class="kpi-card">
      <span class="kpi-label">Duración media</span>
      <span class="kpi-value">${analytics.avgDurationMin != null ? analytics.avgDurationMin + " min" : "Sin datos"}</span>
    </div>
    <div class="kpi-card">
      <span class="kpi-label">Tiempo medio entre clientes</span>
      <span class="kpi-value">${analytics.avgGapMin != null ? analytics.avgGapMin + " min" : "Sin datos"}</span>
    </div>
    <div class="kpi-card">
      <span class="kpi-label">Rotación</span>
      <span class="kpi-value">${analytics.rotation != null ? "x" + analytics.rotation : "Sin datos"}</span>
    </div>
    <div class="kpi-card">
      <span class="kpi-label">Hora punta</span>
      <span class="kpi-value">${analytics.peakHour != null ? String(analytics.peakHour).padStart(2, "0") + ":00" : "Sin datos"}</span>
    </div>
  `;

  renderCharts(analytics);
}

function renderCharts(analytics) {
  if (!window.Chart) return;
  const occCtx = document.getElementById("occupancyChart");
  const tableCtx = document.getElementById("perTableChart");

  const hourLabels = analytics.hourlyOccupancy.map((h) => String(h.hour).padStart(2, "0") + ":00");
  const hourData = analytics.hourlyOccupancy.map((h) => h.entries);

  if (app.charts.occupancy) app.charts.occupancy.destroy();
  app.charts.occupancy = new Chart(occCtx, {
    type: "line",
    data: { labels: hourLabels, datasets: [{ label: "Entradas", data: hourData, borderColor: "#4f6bff", backgroundColor: "rgba(79,107,255,0.12)", fill: true, tension: 0.3, pointRadius: 2 }] },
    options: { responsive: true, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } } } },
  });

  const tableLabels = analytics.perTablePerformance.map((t) => "Mesa " + t.tableNumber);
  const tableData = analytics.perTablePerformance.map((t) => t.sessionCount);

  if (app.charts.perTable) app.charts.perTable.destroy();
  app.charts.perTable = new Chart(tableCtx, {
    type: "bar",
    data: { labels: tableLabels, datasets: [{ label: "Sesiones", data: tableData, backgroundColor: "#94a3b8", borderRadius: 6 }] },
    options: { responsive: true, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } } } },
  });
}

// ---------------------------------------------------------------------------
// 11) HISTORIAL
// ---------------------------------------------------------------------------
function renderHistoryTable() {
  const body = document.getElementById("historyTableBody");
  const sessions = [...app.periodSessions].sort((a, b) => new Date(b.entered_at) - new Date(a.entered_at)).slice(0, 12);
  if (!sessions.length) {
    body.innerHTML = `<tr><td colspan="6" class="history-empty">Todavía no hay sesiones registradas.</td></tr>`;
    return;
  }
  body.innerHTML = sessions.map((s) => `
    <tr>
      <td><b>Mesa ${s.table_number}</b></td>
      <td>${formatTime(s.entered_at)}</td>
      <td>${s.left_at ? formatTime(s.left_at) : "—"}</td>
      <td>${formatMinutes(s.duration_seconds)}</td>
      <td>${s.cleanup_seconds != null ? Math.round(s.cleanup_seconds / 60) + " min" : "—"}</td>
      <td>${s.source}</td>
    </tr>
  `).join("");
}

// ---------------------------------------------------------------------------
// 12) CÁMARA
// ---------------------------------------------------------------------------
const cameraVideo = document.getElementById("cameraVideo");
const cameraViewport = document.getElementById("cameraViewport");
const cameraIndicator = document.getElementById("cameraIndicator");
const cameraError = document.getElementById("cameraError");
const startCameraBtn = document.getElementById("startCameraBtn");
const stopCameraBtn = document.getElementById("stopCameraBtn");
const cameraSelect = document.getElementById("cameraSelect");

function wireCameraEvents() {
  startCameraBtn.addEventListener("click", startCamera);
  stopCameraBtn.addEventListener("click", stopCamera);
  window.addEventListener("beforeunload", stopCamera);

  cameraSelect.addEventListener("change", async () => {
    if (app.camera.active) {
      await startCamera(); // reinicia con el nuevo deviceId
    }
  });
}

async function populateCameraDevices() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    app.camera.devices = devices.filter((d) => d.kind === "videoinput");
    cameraSelect.innerHTML = app.camera.devices.length
      ? app.camera.devices.map((d, i) => `<option value="${d.deviceId}">${d.label || "Cámara " + (i + 1)}</option>`).join("")
      : `<option value="">No se ha detectado ninguna cámara</option>`;
  } catch (_err) {
    cameraSelect.innerHTML = `<option value="">No se pudo listar las cámaras</option>`;
  }
}

async function startCamera() {
  cameraError.textContent = "";

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    cameraError.textContent = "Este navegador no permite acceder a la cámara. Prueba con Chrome, Safari o Edge actualizados, y asegúrate de usar HTTPS.";
    return;
  }

  if (app.camera.stream) {
    app.camera.stream.getTracks().forEach((t) => t.stop());
  }

  const deviceId = cameraSelect.value || undefined;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: "environment" },
      audio: false,
    });
    app.camera.stream = stream;
    app.camera.active = true;
    cameraVideo.srcObject = stream;
    cameraViewport.classList.add("is-active");
    cameraIndicator.classList.add("active");
    cameraIndicator.innerHTML = `<span class="camera-dot"></span> 🟢 Cámara activa`;
    startCameraBtn.disabled = true;
    stopCameraBtn.disabled = false;
    document.getElementById("detectionToggleBtn").disabled = false;
    document.getElementById("detectionStatusText").textContent = "Cámara activa. Puedes activar la detección cuando quieras.";

    await populateCameraDevices();
  } catch (err) {
    app.camera.active = false;
    cameraError.textContent = describeCameraError(err);
  }
}

function describeCameraError(err) {
  const name = err && err.name;
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "No has dado permiso para usar la cámara. Actívalo en los ajustes del navegador y vuelve a intentarlo.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No se ha encontrado ninguna cámara en este dispositivo.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "La cámara está siendo utilizada por otra aplicación. Ciérrala e inténtalo de nuevo.";
  }
  if (name === "SecurityError") {
    return "El navegador ha bloqueado el acceso a la cámara. Esta aplicación necesita servirse por HTTPS (Netlify ya lo hace automáticamente).";
  }
  return "No se pudo acceder a la cámara: " + (err && err.message ? err.message : "error desconocido");
}

function stopCamera() {
  stopDetection();
  if (app.camera.stream) app.camera.stream.getTracks().forEach((t) => t.stop());
  app.camera.stream = null;
  app.camera.active = false;
  cameraVideo.srcObject = null;
  cameraViewport.classList.remove("is-active");
  cameraIndicator.classList.remove("active");
  cameraIndicator.innerHTML = `<span class="camera-dot"></span> ⚪ Cámara desconectada`;
  startCameraBtn.disabled = false;
  stopCameraBtn.disabled = true;
  document.getElementById("detectionToggleBtn").disabled = true;
  document.getElementById("detectionStatusText").textContent = "Activa la cámara para poder detectar mesas.";
}

// ---------------------------------------------------------------------------
// 13) DETECCIÓN REAL DE PRESENCIA
// ---------------------------------------------------------------------------
const detectionToggleBtn = document.getElementById("detectionToggleBtn");
const detectionIndicator = document.getElementById("detectionIndicator");
const detectionStatusText = document.getElementById("detectionStatusText");
const detectionCanvas = document.getElementById("detectionCanvas");

detectionToggleBtn.addEventListener("click", () => {
  if (app.detection.active) stopDetection();
  else startDetection();
});

function ensureFilters() {
  const r = app.engine.restaurant;
  app.engine.tables.forEach((t) => {
    if (!app.detection.filters.has(t.id)) {
      app.detection.filters.set(t.id, new ZoneOccupancyFilter({
        occupiedConfirmSeconds: r.occupied_confirm_seconds,
        freeConfirmSeconds: r.free_confirm_seconds,
      }));
    }
  });
}

function applyDetectionSettingsToFilters() {
  const r = app.engine.restaurant;
  app.detection.filters.forEach((f) => f.updateSettings({
    occupiedConfirmSeconds: r.occupied_confirm_seconds,
    freeConfirmSeconds: r.free_confirm_seconds,
  }));
}

async function startDetection() {
  if (app.detection.active || !app.camera.active) return;
  const tablesWithZone = app.engine.tables.filter((t) => t.zone_w > 0 && t.zone_h > 0);
  if (tablesWithZone.length === 0) {
    detectionStatusText.textContent = 'No hay ninguna mesa con zona configurada todavía. Ve a "Zonas de detección" y dibuja al menos una.';
    return;
  }

  detectionToggleBtn.disabled = true;
  detectionStatusText.textContent = "Cargando el modelo de detección (puede tardar unos segundos la primera vez)...";
  try {
    await loadDetectionModel((msg) => { detectionStatusText.textContent = msg; });
  } catch (err) {
    detectionStatusText.textContent = err.message;
    detectionToggleBtn.disabled = false;
    return;
  }

  ensureFilters();
  app.detection.active = true;
  detectionToggleBtn.disabled = false;
  detectionToggleBtn.textContent = "⏹ Detener detección";
  detectionIndicator.classList.add("active");
  detectionIndicator.innerHTML = `<span class="camera-dot"></span> Detección activa`;
  detectionStatusText.textContent = "Detectando presencia en las mesas configuradas...";

  if (app.mode === "demo" && app.engine.running) app.engine.stop();

  app.detection.intervalId = setInterval(detectionTick, 700);
}

function stopDetection() {
  if (!app.detection.active) return;
  app.detection.active = false;
  clearInterval(app.detection.intervalId);
  app.detection.intervalId = null;
  detectionToggleBtn.textContent = "▶ Activar detección";
  detectionIndicator.classList.remove("active");
  detectionIndicator.innerHTML = `<span class="camera-dot"></span> Detección inactiva`;
  if (app.camera.active) detectionStatusText.textContent = "Detección detenida. Puedes reactivarla cuando quieras.";
}

async function detectionTick() {
  if (!app.camera.active || cameraVideo.readyState < 2) return;
  const r = app.engine.restaurant;
  let persons;
  try {
    persons = await detectPersons(cameraVideo, r.detection_threshold);
  } catch (err) {
    console.error("Error de detección:", err);
    return;
  }

  const vw = cameraVideo.videoWidth;
  const vh = cameraVideo.videoHeight;
  if (!vw || !vh) return;

  for (const table of app.engine.tables) {
    if (!table.zone_w || !table.zone_h) continue;
    const zonePx = zoneToPixels({ x: table.zone_x, y: table.zone_y, w: table.zone_w, h: table.zone_h }, vw, vh);

    let hasPresence = false;
    for (const p of persons) {
      if (overlapRatio(p, zonePx) >= r.min_overlap_ratio) { hasPresence = true; break; }
    }

    const filter = app.detection.filters.get(table.id);
    if (!filter) continue;
    const result = filter.feed(hasPresence);

    if (result.changed) {
      if (result.occupied && (table.status === "DISPONIBLE" || table.status === "LIBRE")) {
        await app.engine.setTableStatus(table, "OCUPADA", "detection");
        renderAll();
      } else if (!result.occupied && (table.status === "OCUPADA" || table.status === "TERMINANDO")) {
        await app.engine.setTableStatus(table, "LIBRE", "detection");
        renderAll();
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 14) ZONAS SOBRE EL VÍDEO (overlay de solo lectura, siempre visible)
// ---------------------------------------------------------------------------
function renderZonesOverlay() {
  const overlay = document.getElementById("zonesOverlay");
  if (!overlay || !app.engine) return;
  overlay.innerHTML = app.engine.tables.filter((t) => t.zone_w > 0).map((t) => {
    const info = STATUS[t.status];
    return `
      <div class="zone-box" style="left:${t.zone_x * 100}%; top:${t.zone_y * 100}%; width:${t.zone_w * 100}%; height:${t.zone_h * 100}%; border-color: var(${info.color}); position:absolute;">
        <span class="zone-box-label">Mesa ${t.number}<b>${info.icon} ${info.label.toUpperCase()}</b></span>
      </div>
    `;
  }).join("");
}

// ---------------------------------------------------------------------------
// 15) EDITOR DE ZONAS (arrastrar sobre el vídeo para definir cada mesa)
// ---------------------------------------------------------------------------
const zoneTableSelect = document.getElementById("zoneTableSelect");
const saveZonesBtn = document.getElementById("saveZonesBtn");
const zoneEditorList = document.getElementById("zoneEditorList");

function wireZoneEditorEvents() {
  zoneTableSelect.addEventListener("change", () => {
    app.zoneEditor.selectedTableId = zoneTableSelect.value || null;
  });

  saveZonesBtn.addEventListener("click", async () => {
    const entries = [...app.zoneEditor.draft.entries()];
    if (!entries.length) {
      detectionStatusText.textContent = "No hay cambios de zona sin guardar.";
      return;
    }
    try {
      for (const [tableId, zone] of entries) {
        await app.engine.updateZone(tableId, zone);
      }
      app.zoneEditor.draft.clear();
      renderAll();
      renderZoneEditorList();
      alert("Zonas guardadas correctamente.");
    } catch (err) {
      alert("No se pudieron guardar las zonas: " + err.message);
    }
  });

  const overlay = document.getElementById("zonesOverlay");
  const viewport = cameraViewport;
  let dragging = null;

  function pointerPos(e) {
    const rect = viewport.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return { x: clamp01((clientX - rect.left) / rect.width), y: clamp01((clientY - rect.top) / rect.height) };
  }

  function clamp01(v) { return Math.max(0, Math.min(1, v)); }

  function onDown(e) {
    if (!app.zoneEditor.selectedTableId) return;
    const pos = pointerPos(e);
    dragging = { startX: pos.x, startY: pos.y };
    e.preventDefault();
  }

  function onMove(e) {
    if (!dragging || !app.zoneEditor.selectedTableId) return;
    const pos = pointerPos(e);
    const x = Math.min(dragging.startX, pos.x);
    const y = Math.min(dragging.startY, pos.y);
    const w = Math.abs(pos.x - dragging.startX);
    const h = Math.abs(pos.y - dragging.startY);
    app.zoneEditor.draft.set(app.zoneEditor.selectedTableId, { x, y, w, h });
    renderDraftOverlay();
    e.preventDefault();
  }

  function onUp() {
    dragging = null;
  }

  viewport.addEventListener("mousedown", onDown);
  viewport.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  viewport.addEventListener("touchstart", onDown, { passive: false });
  viewport.addEventListener("touchmove", onMove, { passive: false });
  window.addEventListener("touchend", onUp);
}

function renderDraftOverlay() {
  const overlay = document.getElementById("zonesOverlay");
  if (!overlay) return;
  renderZonesOverlay();
  app.zoneEditor.draft.forEach((zone, tableId) => {
    const table = app.engine.tables.find((t) => t.id === tableId);
    const label = table ? "Mesa " + table.number : "";
    const box = document.createElement("div");
    box.className = "zone-box zone-box-draft";
    box.style.cssText = `position:absolute; left:${zone.x * 100}%; top:${zone.y * 100}%; width:${zone.w * 100}%; height:${zone.h * 100}%;`;
    box.innerHTML = `<span class="zone-box-label">${label}<b>Sin guardar</b></span>`;
    overlay.appendChild(box);
  });
}

function renderZoneEditorList() {
  if (!app.engine) return;
  zoneTableSelect.innerHTML = app.engine.tables.length
    ? app.engine.tables.map((t) => `<option value="${t.id}">Mesa ${t.number}</option>`).join("")
    : `<option value="">Crea primero una mesa en "Mesas"</option>`;

  if (!app.zoneEditor.selectedTableId && app.engine.tables.length) {
    app.zoneEditor.selectedTableId = app.engine.tables[0].id;
    zoneTableSelect.value = app.zoneEditor.selectedTableId;
  }

  zoneEditorList.innerHTML = app.engine.tables.map((t) => {
    const hasZone = t.zone_w > 0 && t.zone_h > 0;
    return `<div class="zone-list-item"><b>Mesa ${t.number}</b> — ${hasZone ? "zona configurada" : "sin zona configurada"}</div>`;
  }).join("");
}

// ---------------------------------------------------------------------------
// 16) AJUSTES
// ---------------------------------------------------------------------------
function populateSettingsForm() {
  const r = app.engine.restaurant;
  document.getElementById("restaurantNameInput").value = r.name || "";
  document.getElementById("avgTicketInput").value = r.avg_ticket != null ? r.avg_ticket : "";
  document.getElementById("occupiedConfirmInput").value = r.occupied_confirm_seconds;
  document.getElementById("freeConfirmInput").value = r.free_confirm_seconds;
  document.getElementById("confidenceInput").value = r.detection_threshold;
  document.getElementById("overlapInput").value = r.min_overlap_ratio;

  document.querySelectorAll(".mode-switch-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === app.mode));
  document.getElementById("demoControls").hidden = app.mode !== "demo";
}

// Cuando se entra en la vista de cámara, se listan los dispositivos
// disponibles (los labels solo se rellenan tras dar permiso una vez).
document.getElementById("navMenu").addEventListener("click", (e) => {
  if (e.target.closest('[data-view="vision"]')) populateCameraDevices();
});

// ---------------------------------------------------------------------------
// 15) ARRANQUE REAL
// ---------------------------------------------------------------------------
// Se llama al final del módulo (no al principio) a propósito: boot() dispara
// de forma síncrona wireAuthForms()/wireAppShellEvents(), que enlazan
// eventos sobre elementos `const ... = document.getElementById(...)`
// declarados más abajo en este mismo archivo. Si boot() se invocara antes de
// que esas declaraciones se evaluasen, saltaría un ReferenceError de "zona
// muerta temporal" (TDZ) de `const`. Llamarlo aquí garantiza que todo el
// módulo ya se ha evaluado de arriba a abajo antes de arrancar la app.
boot();
