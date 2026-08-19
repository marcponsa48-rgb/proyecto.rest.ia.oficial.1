// -----------------------------------------------------------------------------
// Autenticación real (Supabase Auth) + creación automática del restaurante.
// -----------------------------------------------------------------------------
import { getSupabase } from "./supabaseClient.js";

export async function signUp(email, password) {
  const supabase = await getSupabase();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: window.location.origin,
    },
  });
  if (error) throw error;
  return data;
}

export async function signIn(email, password) {
  const supabase = await getSupabase();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

export async function signOut() {
  const supabase = await getSupabase();
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

export async function sendPasswordReset(email) {
  const supabase = await getSupabase();
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: window.location.origin + "/?resetPassword=1",
  });
  if (error) throw error;
}

export async function updatePassword(newPassword) {
  const supabase = await getSupabase();
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

export async function getSession() {
  const supabase = await getSupabase();
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}

export async function onAuthStateChange(callback) {
  const supabase = await getSupabase();
  const { data } = supabase.auth.onAuthStateChange((_event, session) => callback(session));
  return data.subscription;
}

// Devuelve el restaurante del usuario autenticado. Si es la primera vez que
// inicia sesión (todavía no existe fila en `restaurants`), la crea con
// valores por defecto — así cada cuenta nueva queda lista para usarse sin
// pasos manuales en la base de datos.
export async function ensureRestaurant(user) {
  const supabase = await getSupabase();
  const { data: existing, error: selectError } = await supabase
    .from("restaurants")
    .select("*")
    .eq("owner_id", user.id)
    .maybeSingle();

  if (selectError) throw selectError;
  if (existing) return existing;

  const { data: created, error: insertError } = await supabase
    .from("restaurants")
    .insert({
      owner_id: user.id,
      name: "Mi restaurante",
      num_tables: 0,
    })
    .select("*")
    .single();

  if (insertError) throw insertError;
  return created;
}

export async function updateRestaurant(restaurantId, patch) {
  const supabase = await getSupabase();
  const { data, error } = await supabase
    .from("restaurants")
    .update(patch)
    .eq("id", restaurantId)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}
