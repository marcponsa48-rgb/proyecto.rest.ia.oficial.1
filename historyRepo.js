// -----------------------------------------------------------------------------
// Historial real de ocupación (tabla table_sessions). Nunca se guarda vídeo
// ni imágenes: solo identificadores y marcas de tiempo.
// -----------------------------------------------------------------------------
import { getSupabase } from "./supabaseClient.js";

export async function openSession(restaurantId, table, source) {
  const supabase = await getSupabase();
  const { data, error } = await supabase
    .from("table_sessions")
    .insert({
      restaurant_id: restaurantId,
      table_id: table.id,
      table_number: table.number,
      entered_at: new Date().toISOString(),
      source,
    })
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

// Cierra la sesión abierta más reciente de una mesa (left_at IS NULL).
export async function closeOpenSession(tableId) {
  const supabase = await getSupabase();
  const { data: openSessions, error: selectError } = await supabase
    .from("table_sessions")
    .select("*")
    .eq("table_id", tableId)
    .is("left_at", null)
    .order("entered_at", { ascending: false })
    .limit(1);
  if (selectError) throw selectError;
  if (!openSessions || openSessions.length === 0) return null;

  const session = openSessions[0];
  const leftAt = new Date();
  const durationSeconds = Math.round((leftAt.getTime() - new Date(session.entered_at).getTime()) / 1000);

  const { data, error } = await supabase
    .from("table_sessions")
    .update({ left_at: leftAt.toISOString(), duration_seconds: durationSeconds })
    .eq("id", session.id)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

// Registra cuánto ha tardado la mesa en volver a estar disponible desde que
// se marcó libre (se llama cuando la mesa pasa a DISPONIBLE).
export async function recordCleanup(tableId) {
  const supabase = await getSupabase();
  const { data: sessions, error: selectError } = await supabase
    .from("table_sessions")
    .select("*")
    .eq("table_id", tableId)
    .not("left_at", "is", null)
    .is("cleanup_seconds", null)
    .order("left_at", { ascending: false })
    .limit(1);
  if (selectError) throw selectError;
  if (!sessions || sessions.length === 0) return null;

  const session = sessions[0];
  const cleanupSeconds = Math.round((Date.now() - new Date(session.left_at).getTime()) / 1000);

  const { data, error } = await supabase
    .from("table_sessions")
    .update({ cleanup_seconds: cleanupSeconds })
    .eq("id", session.id)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

// Sesiones dentro de un rango de fechas (para Dashboard/Analítica).
export async function listSessionsSince(restaurantId, sinceIso) {
  const supabase = await getSupabase();
  const { data, error } = await supabase
    .from("table_sessions")
    .select("*")
    .eq("restaurant_id", restaurantId)
    .gte("entered_at", sinceIso)
    .order("entered_at", { ascending: false });
  if (error) throw error;
  return data;
}

export async function listRecentSessions(restaurantId, limit = 10) {
  const supabase = await getSupabase();
  const { data, error } = await supabase
    .from("table_sessions")
    .select("*")
    .eq("restaurant_id", restaurantId)
    .order("entered_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data;
}
