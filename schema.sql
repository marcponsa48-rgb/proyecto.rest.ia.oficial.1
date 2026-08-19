-- =============================================================================
-- TableSense AI — esquema de base de datos para Supabase (PostgreSQL)
-- =============================================================================
-- Cómo usarlo:
--   1. Crea un proyecto en https://supabase.com (ver README.md, sección Supabase).
--   2. Abre el "SQL Editor" del proyecto.
--   3. Pega este archivo completo y ejecútalo una sola vez.
--   4. Comprueba en "Table Editor" que se han creado: restaurants, tables,
--      table_sessions — y que "RLS" aparece como "Enabled" en las tres.
-- =============================================================================

-- Extensión necesaria para generar UUIDs (gen_random_uuid)
create extension if not exists "pgcrypto";

-- -----------------------------------------------------------------------------
-- 1) RESTAURANTS
-- -----------------------------------------------------------------------------
-- Un restaurante por usuario autenticado (owner_id = auth.uid()).
-- Guarda también los parámetros de negocio y de detección configurables
-- desde la aplicación (ticket medio, umbrales de confirmación, etc.).
create table if not exists public.restaurants (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references auth.users (id) on delete cascade,
  name text not null default 'Mi restaurante',
  num_tables int not null default 0,

  -- Parámetro económico configurable por el restaurante (sección Oportunidades)
  avg_ticket numeric(10, 2), -- € por cliente/mesa. NULL hasta que el propietario lo configure.

  -- Filtro de detección (persistencia temporal, configurable en Cámara/Ajustes)
  occupied_confirm_seconds int not null default 2,   -- confirmar OCUPADA tras N s de presencia sostenida
  free_confirm_seconds int not null default 10,       -- confirmar LIBRE tras N s sin presencia
  detection_threshold numeric(4, 3) not null default 0.500, -- confianza mínima del modelo (0-1)
  min_overlap_ratio numeric(4, 3) not null default 0.150,   -- solape mínimo persona/zona (0-1)

  -- Modo de la aplicación: 'real' (por defecto) o 'demo'
  app_mode text not null default 'real' check (app_mode in ('real', 'demo')),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.restaurants is 'Un registro por cuenta de restaurante (1:1 con auth.users).';

-- -----------------------------------------------------------------------------
-- 2) TABLES (mesas del restaurante)
-- -----------------------------------------------------------------------------
-- Cada mesa pertenece a un restaurante y define su zona de detección como
-- un rectángulo normalizado (0-1) sobre el fotograma de la cámara:
--   zone_x, zone_y = esquina superior izquierda ; zone_w, zone_h = ancho/alto
create table if not exists public.tables (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  number int not null,
  label text, -- nombre opcional, p.ej. "Terraza 1"

  zone_x numeric(5, 4) not null default 0.05,
  zone_y numeric(5, 4) not null default 0.05,
  zone_w numeric(5, 4) not null default 0.25,
  zone_h numeric(5, 4) not null default 0.35,

  status text not null default 'DISPONIBLE'
    check (status in ('OCUPADA', 'TERMINANDO', 'LIBRE', 'LIMPIANDO', 'DISPONIBLE')),
  status_changed_at timestamptz not null default now(),
  free_since timestamptz, -- desde cuándo está sin clientes (LIBRE/LIMPIANDO/DISPONIBLE)

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  unique (restaurant_id, number)
);

comment on table public.tables is 'Mesas configuradas por cada restaurante, con su zona de detección y estado actual.';

-- -----------------------------------------------------------------------------
-- 3) TABLE_SESSIONS (historial real de ocupación)
-- -----------------------------------------------------------------------------
-- Una fila por cada sesión de ocupación de una mesa. Nunca contiene
-- imágenes ni vídeo: solo identificadores y marcas de tiempo.
create table if not exists public.table_sessions (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  table_id uuid not null references public.tables (id) on delete cascade,
  table_number int not null, -- copia desnormalizada para consultas rápidas aunque se borre la mesa

  entered_at timestamptz not null,
  left_at timestamptz,
  duration_seconds int, -- se rellena al cerrar la sesión (left_at - entered_at)

  cleanup_seconds int, -- tiempo entre left_at y el momento en que la mesa vuelve a DISPONIBLE

  source text not null default 'detection' check (source in ('detection', 'manual', 'demo')),

  created_at timestamptz not null default now()
);

comment on table public.table_sessions is 'Historial real de ocupación por mesa. No almacena vídeo ni imágenes, solo timestamps.';

create index if not exists idx_table_sessions_restaurant on public.table_sessions (restaurant_id, entered_at desc);
create index if not exists idx_table_sessions_table on public.table_sessions (table_id, entered_at desc);

-- -----------------------------------------------------------------------------
-- 4) TRIGGERS: mantener updated_at al día
-- -----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_restaurants_updated_at on public.restaurants;
create trigger trg_restaurants_updated_at
  before update on public.restaurants
  for each row execute function public.set_updated_at();

drop trigger if exists trg_tables_updated_at on public.tables;
create trigger trg_tables_updated_at
  before update on public.tables
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 5) ROW LEVEL SECURITY (RLS)
-- -----------------------------------------------------------------------------
-- Un restaurante NUNCA puede ver ni modificar los datos de otro. Todas las
-- políticas se basan en `owner_id = auth.uid()` (restaurants) o en la
-- pertenencia de la fila a un restaurante cuyo owner_id sea el usuario actual.

alter table public.restaurants enable row level security;
alter table public.tables enable row level security;
alter table public.table_sessions enable row level security;

-- RESTAURANTS -----------------------------------------------------------------
drop policy if exists "restaurants_select_own" on public.restaurants;
create policy "restaurants_select_own"
  on public.restaurants for select
  using (owner_id = auth.uid());

drop policy if exists "restaurants_insert_own" on public.restaurants;
create policy "restaurants_insert_own"
  on public.restaurants for insert
  with check (owner_id = auth.uid());

drop policy if exists "restaurants_update_own" on public.restaurants;
create policy "restaurants_update_own"
  on public.restaurants for update
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "restaurants_delete_own" on public.restaurants;
create policy "restaurants_delete_own"
  on public.restaurants for delete
  using (owner_id = auth.uid());

-- TABLES ------------------------------------------------------------------------
drop policy if exists "tables_select_own" on public.tables;
create policy "tables_select_own"
  on public.tables for select
  using (
    restaurant_id in (select id from public.restaurants where owner_id = auth.uid())
  );

drop policy if exists "tables_insert_own" on public.tables;
create policy "tables_insert_own"
  on public.tables for insert
  with check (
    restaurant_id in (select id from public.restaurants where owner_id = auth.uid())
  );

drop policy if exists "tables_update_own" on public.tables;
create policy "tables_update_own"
  on public.tables for update
  using (
    restaurant_id in (select id from public.restaurants where owner_id = auth.uid())
  )
  with check (
    restaurant_id in (select id from public.restaurants where owner_id = auth.uid())
  );

drop policy if exists "tables_delete_own" on public.tables;
create policy "tables_delete_own"
  on public.tables for delete
  using (
    restaurant_id in (select id from public.restaurants where owner_id = auth.uid())
  );

-- TABLE_SESSIONS ------------------------------------------------------------------
drop policy if exists "sessions_select_own" on public.table_sessions;
create policy "sessions_select_own"
  on public.table_sessions for select
  using (
    restaurant_id in (select id from public.restaurants where owner_id = auth.uid())
  );

drop policy if exists "sessions_insert_own" on public.table_sessions;
create policy "sessions_insert_own"
  on public.table_sessions for insert
  with check (
    restaurant_id in (select id from public.restaurants where owner_id = auth.uid())
  );

drop policy if exists "sessions_update_own" on public.table_sessions;
create policy "sessions_update_own"
  on public.table_sessions for update
  using (
    restaurant_id in (select id from public.restaurants where owner_id = auth.uid())
  )
  with check (
    restaurant_id in (select id from public.restaurants where owner_id = auth.uid())
  );

drop policy if exists "sessions_delete_own" on public.table_sessions;
create policy "sessions_delete_own"
  on public.table_sessions for delete
  using (
    restaurant_id in (select id from public.restaurants where owner_id = auth.uid())
  );

-- =============================================================================
-- Fin del esquema. No es necesario ejecutar nada más: la aplicación crea
-- automáticamente el registro de `restaurants` la primera vez que un usuario
-- nuevo inicia sesión (ver js/auth.js -> ensureRestaurant()).
-- =============================================================================
