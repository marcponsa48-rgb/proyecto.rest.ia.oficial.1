// Plantilla de configuración pública del cliente.
//
// Este archivo NO contiene secretos: la "anon key" de Supabase está
// diseñada para ser pública (queda protegida por las políticas de Row
// Level Security definidas en supabase/schema.sql), pero aun así no se
// escribe a mano en el repositorio: en cada build, Netlify ejecuta
// `node build-config.js`, que lee las variables de entorno del panel de
// Netlify (SUPABASE_URL y SUPABASE_ANON_KEY) y genera `js/config.js`
// automáticamente a partir de esta plantilla.
//
// Para desarrollo local: copia este archivo como `js/config.js` y rellena
// los dos valores con los de tu propio proyecto Supabase (Settings -> API).
window.__TABLESENSE_CONFIG__ = {
  SUPABASE_URL: "__SUPABASE_URL__",
  SUPABASE_ANON_KEY: "__SUPABASE_ANON_KEY__",
};
