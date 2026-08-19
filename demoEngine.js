// -----------------------------------------------------------------------------
// MODO DEMO — motor 100% local, sin Supabase ni cámara real.
// -----------------------------------------------------------------------------
// Se usa únicamente para desarrollo/demostración (ver sección "Modo real" vs
// "Modo demo" en Ajustes). Genera mesas y un historial de sesiones con
// EXACTAMENTE la misma forma que las filas reales de `tables` /
// `table_sessions`, para poder reutilizar sin cambios el motor de analítica
// (`analyticsEngine.js`) que usa el modo real. Así no hay dos lógicas de
// cálculo distintas: solo dos formas distintas de producir los datos.
import { AI_CYCLE_NEXT } from "./statusConstants.js";

function uid(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

export class DemoEngine {
  constructor() {
    this.restaurant = {
      id: "demo-restaurant",
      name: "Mi restaurante (demo)",
      avg_ticket: 28,
      occupied_confirm_seconds: 2,
      free_confirm_seconds: 10,
      detection_threshold: 0.5,
      min_overlap_ratio: 0.15,
      app_mode: "demo",
    };

    const now = new Date();
    this.tables = [
      this._mkTable(1, "OCUPADA", now),
      this._mkTable(2, "OCUPADA", now),
      this._mkTable(3, "TERMINANDO", now),
      this._mkTable(4, "TERMINANDO", now),
      this._mkTable(5, "DISPONIBLE", now),
      this._mkTable(6, "LIMPIANDO", now),
    ];

    this.sessions = [];
    // Abre sesión inicial para las mesas que ya nacen ocupadas, para que el
    // historial sea coherente desde el primer render.
    this.tables.forEach((t) => {
      if (t.status === "OCUPADA" || t.status === "TERMINANDO") {
        this.sessions.push(this._mkSession(t, new Date(now.getTime() - randomInt(5, 40) * 60000)));
      }
    });

    this.running = false;
    this.intervalId = null;
    this.listeners = [];
  }

  _mkTable(number, status, now) {
    return {
      id: uid("demo-table"),
      number,
      status,
      status_changed_at: now.toISOString(),
      free_since: status === "DISPONIBLE" ? now.toISOString() : null,
      zone_x: 0.05 + ((number - 1) % 3) * 0.32,
      zone_y: 0.08 + Math.floor((number - 1) / 3) * 0.48,
      zone_w: 0.27,
      zone_h: 0.4,
    };
  }

  _mkSession(table, enteredAt) {
    return {
      id: uid("demo-session"),
      restaurant_id: "demo-restaurant",
      table_id: table.id,
      table_number: table.number,
      entered_at: enteredAt.toISOString(),
      left_at: null,
      duration_seconds: null,
      cleanup_seconds: null,
      source: "demo",
    };
  }

  onChange(fn) {
    this.listeners.push(fn);
  }

  _notify() {
    this.listeners.forEach((fn) => fn());
  }

  setTableStatus(table, newStatus, opts = {}) {
    const prevStatus = table.status;
    const now = new Date();
    table.status = newStatus;
    table.status_changed_at = now.toISOString();

    if (newStatus === "OCUPADA") {
      if (prevStatus !== "OCUPADA" && prevStatus !== "TERMINANDO") {
        this.sessions.push(this._mkSession(table, now));
      }
      table.free_since = null;
    } else if (newStatus === "LIBRE" && (prevStatus === "OCUPADA" || prevStatus === "TERMINANDO")) {
      const open = this._findOpenSession(table.id);
      if (open) {
        open.left_at = now.toISOString();
        open.duration_seconds = Math.round((now.getTime() - new Date(open.entered_at).getTime()) / 1000);
      }
      table.free_since = now.toISOString();
    } else if (newStatus === "DISPONIBLE" && prevStatus === "LIMPIANDO") {
      const lastClosed = this._findLastClosedWithoutCleanup(table.id);
      if (lastClosed) {
        lastClosed.cleanup_seconds = Math.round((now.getTime() - new Date(lastClosed.left_at).getTime()) / 1000);
      }
    } else if (newStatus === "DISPONIBLE" || newStatus === "LIBRE") {
      if (!table.free_since) table.free_since = now.toISOString();
    }

    this._notify();
  }

  _findOpenSession(tableId) {
    const list = this.sessions.filter((s) => s.table_id === tableId && !s.left_at);
    return list.sort((a, b) => new Date(b.entered_at) - new Date(a.entered_at))[0] || null;
  }

  _findLastClosedWithoutCleanup(tableId) {
    const list = this.sessions.filter((s) => s.table_id === tableId && s.left_at && s.cleanup_seconds == null);
    return list.sort((a, b) => new Date(b.left_at) - new Date(a.left_at))[0] || null;
  }

  // Interfaz común con RealEngine (para que app.js no necesite ramas por modo)
  async loadTables() {
    return this.tables;
  }

  async loadSessionsSince(sinceIso) {
    const since = new Date(sinceIso).getTime();
    return this.sessions.filter((s) => new Date(s.entered_at).getTime() >= since);
  }

  async addTable(number) {
    const nextNumber = number || (this.tables.length ? Math.max(...this.tables.map((t) => t.number)) + 1 : 1);
    const table = this._mkTable(nextNumber, "DISPONIBLE", new Date());
    this.tables.push(table);
    this._notify();
    return table;
  }

  removeTable(tableId) {
    this.tables = this.tables.filter((t) => t.id !== tableId);
    this._notify();
  }

  renumberTable(tableId, number) {
    const table = this.tables.find((t) => t.id === tableId);
    if (table) table.number = number;
    this._notify();
  }

  updateZone(tableId, zone) {
    const table = this.tables.find((t) => t.id === tableId);
    if (table) Object.assign(table, { zone_x: zone.x, zone_y: zone.y, zone_w: zone.w, zone_h: zone.h });
    this._notify();
  }

  async updateRestaurantSettings(patch) {
    Object.assign(this.restaurant, patch);
    this._notify();
    return this.restaurant;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.intervalId = setInterval(() => this._tick(), 3500);
    this._notify();
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    clearInterval(this.intervalId);
    this.intervalId = null;
    this._notify();
  }

  _tick() {
    const numToChange = randomInt(1, 2);
    const shuffled = [...this.tables].sort(() => Math.random() - 0.5);
    let changed = 0;

    for (const table of shuffled) {
      if (changed >= numToChange) break;
      const nextStatus = AI_CYCLE_NEXT[table.status];

      if (table.status === "DISPONIBLE") {
        if (Math.random() > 0.5) {
          this.setTableStatus(table, "OCUPADA");
          changed++;
        }
        continue;
      }

      this.setTableStatus(table, nextStatus);
      changed++;
    }
  }
}
