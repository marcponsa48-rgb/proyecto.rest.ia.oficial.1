// -----------------------------------------------------------------------------
// CRUD de mesas (configuración real, persistida en Supabase).
// -----------------------------------------------------------------------------
import { getSupabase } from "./supabaseClient.js";

export async function listTables(restaurantId) {
  const supabase = await getSupabase();
  const { data, error } = await supabase
    .from("tables")
    .select("*")
    .eq("restaurant_id", restaurantId)
    .order("number", { ascending: true });
  if (error) throw error;
  return data;
}

export async function createTable(restaurantId, number) {
  const supabase = await getSupabase();
  const { data, error } = await supabase
    .from("tables")
    .insert({
      restaurant_id: restaurantId,
      number,
      zone_x: 0.05,
      zone_y: 0.05,
      zone_w: 0.25,
      zone_h: 0.35,
      status: "DISPONIBLE",
      free_since: new Date().toISOString(),
    })
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function deleteTable(tableId) {
  const supabase = await getSupabase();
  const { error } = await supabase.from("tables").delete().eq("id", tableId);
  if (error) throw error;
}

export async function updateTableNumber(tableId, number) {
  const supabase = await getSupabase();
  const { data, error } = await supabase
    .from("tables")
    .update({ number })
    .eq("id", tableId)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function updateTableZone(tableId, zone) {
  const supabase = await getSupabase();
  const { data, error } = await supabase
    .from("tables")
    .update({ zone_x: zone.x, zone_y: zone.y, zone_w: zone.w, zone_h: zone.h })
    .eq("id", tableId)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function updateTableStatus(tableId, status, extra = {}) {
  const supabase = await getSupabase();
  const patch = { status, status_changed_at: new Date().toISOString(), ...extra };
  const { data, error } = await supabase
    .from("tables")
    .update(patch)
    .eq("id", tableId)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}
