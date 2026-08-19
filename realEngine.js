// -----------------------------------------------------------------------------
// MODO REAL — envuelve las llamadas a Supabase (tablesRepo/historyRepo) para
// ofrecer la misma forma de datos y de API que el modo demo, de modo que el
// resto de la aplicación (render, analítica) no necesite saber en qué modo
// está funcionando.
// -----------------------------------------------------------------------------
import * as tablesRepo from "./tablesRepo.js";
import * as historyRepo from "./historyRepo.js";
import { updateRestaurant as persistRestaurant } from "./auth.js";

export class RealEngine {
  constructor(restaurant) {
    this.restaurant = restaurant;
    this.tables = [];
    this.sessions = []; // cache de sesiones cargadas para el rango consultado
    this.listeners = [];
  }

  onChange(fn) {
    this.listeners.push(fn);
  }

  _notify() {
    this.listeners.forEach((fn) => fn());
  }

  async loadTables() {
    this.tables = await tablesRepo.listTables(this.restaurant.id);
    this._notify();
    return this.tables;
  }

  async loadSessionsSince(sinceIso) {
    this.sessions = await historyRepo.listSessionsSince(this.restaurant.id, sinceIso);
    this._notify();
    return this.sessions;
  }

  async addTable(number) {
    const table = await tablesRepo.createTable(this.restaurant.id, number);
    this.tables.push(table);
    await persistRestaurant(this.restaurant.id, { num_tables: this.tables.length });
    this.restaurant.num_tables = this.tables.length;
    this._notify();
    return table;
  }

  async removeTable(tableId) {
    await tablesRepo.deleteTable(tableId);
    this.tables = this.tables.filter((t) => t.id !== tableId);
    await persistRestaurant(this.restaurant.id, { num_tables: this.tables.length });
    this.restaurant.num_tables = this.tables.length;
    this._notify();
  }

  async renumberTable(tableId, number) {
    const updated = await tablesRepo.updateTableNumber(tableId, number);
    this._replaceTable(updated);
  }

  async updateZone(tableId, zone) {
    const updated = await tablesRepo.updateTableZone(tableId, zone);
    this._replaceTable(updated);
  }

  async updateRestaurantSettings(patch) {
    const updated = await persistRestaurant(this.restaurant.id, patch);
    this.restaurant = updated;
    this._notify();
    return updated;
  }

  _replaceTable(updated) {
    const idx = this.tables.findIndex((t) => t.id === updated.id);
    if (idx >= 0) this.tables[idx] = updated;
    this._notify();
  }

  // Cambia el estado de una mesa y mantiene el historial coherente,
  // exactamente igual desde un botón manual o desde la detección real.
  async setTableStatus(table, newStatus, source = "manual") {
    const prevStatus = table.status;
    const nowIso = new Date().toISOString();
    const patch = { status_changed_at: nowIso };

    if (newStatus === "OCUPADA") {
      if (prevStatus !== "OCUPADA" && prevStatus !== "TERMINANDO") {
        await historyRepo.openSession(this.restaurant.id, table, source);
      }
      patch.free_since = null;
    } else if (newStatus === "LIBRE" && (prevStatus === "OCUPADA" || prevStatus === "TERMINANDO")) {
      await historyRepo.closeOpenSession(table.id);
      patch.free_since = nowIso;
    } else if (newStatus === "DISPONIBLE" && prevStatus === "LIMPIANDO") {
      await historyRepo.recordCleanup(table.id);
    } else if ((newStatus === "DISPONIBLE" || newStatus === "LIBRE") && !table.free_since) {
      patch.free_since = nowIso;
    }

    const updated = await tablesRepo.updateTableStatus(table.id, newStatus, patch);
    this._replaceTable(updated);
    return updated;
  }
}
