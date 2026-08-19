// -----------------------------------------------------------------------------
// Cliente de Supabase (autenticación + base de datos).
// -----------------------------------------------------------------------------
// La librería oficial se carga vía ESM desde un CDN (sin necesidad de
// bundler), pero de forma PEREZOSA (dynamic import) y solo cuando de verdad
// se necesita un cliente real. Esto es intencional: si el CDN no estuviera
// disponible (o el proyecto todavía no tiene Supabase configurado), un
// `import` estático fallido bloquearía la carga de TODO el módulo — y con
// ello, en cascada, la de app.js — impidiendo incluso mostrar el aviso de
// configuración o arrancar el Modo demo. Con import() perezoso, ese fallo
// queda contenido a la única llamada que de verdad requiere Supabase.
//
// La "anon key" es pública por diseño: la protección real de los datos la da
// Row Level Security (RLS), definido en supabase/schema.sql. Aquí nunca se usa
// ni se debe usar la "service_role key" (esa es privada y solo vale para
// backends de confianza, nunca para el navegador).

const cfg = window.__TABLESENSE_CONFIG__ || {};

export const SUPABASE_CONFIGURED = Boolean(
  cfg.SUPABASE_URL &&
  cfg.SUPABASE_ANON_KEY &&
  !cfg.SUPABASE_URL.includes("__SUPABASE_URL__") &&
  !cfg.SUPABASE_ANON_KEY.includes("__SUPABASE_ANON_KEY__")
);

let clientPromise = null;

// Devuelve (creando si hace falta) el cliente real de Supabase. Solo se debe
// llamar cuando SUPABASE_CONFIGURED es true; si el import del CDN falla (por
// ejemplo sin conexión al CDN), lanza un error claro que el código llamante
// puede capturar sin tumbar el resto de la app.
export async function getSupabase() {
  if (!SUPABASE_CONFIGURED) {
    throw new Error("Supabase no está configurado en este despliegue.");
  }
  if (!clientPromise) {
    clientPromise = import("https://esm.sh/@supabase/supabase-js@2.45.4")
      .then(({ createClient }) =>
        createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
          },
        })
      )
      .catch((err) => {
        // Si falla, permitimos reintentar en la próxima llamada en vez de
        // dejar la promesa fallida cacheada para siempre.
        clientPromise = null;
        throw err;
      });
  }
  return clientPromise;
}
