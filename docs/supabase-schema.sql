-- ============================================================================
-- TeamList v3.0 — Esquema SQL para Supabase Realtime (ejecutar en SQL Editor)
-- ============================================================================

create table if not exists public.teamlist_rooms (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{16,40}$'),
  version integer not null default 1 check (version >= 1),
  updated_at timestamptz not null default now(),
  updated_by text not null default 'Alguien' check (char_length(updated_by) <= 40),
  state jsonb not null,
  activity jsonb not null default '[]'::jsonb
);

-- Activar Row Level Security (RLS)
alter table public.teamlist_rooms enable row level security;

-- Acceso solo por ID exacto de sala (128 bits aleatorios) — sin listar otras salas
-- Nota: en producción puedes endurecerlo añadiendo Auth anónima o un proxy.
drop policy if exists "teamlist_select_by_room" on public.teamlist_rooms;
create policy "teamlist_select_by_room"
  on public.teamlist_rooms
  for select
  to anon
  using (char_length(id) between 16 and 40);

drop policy if exists "teamlist_insert_room" on public.teamlist_rooms;
create policy "teamlist_insert_room"
  on public.teamlist_rooms
  for insert
  to anon
  with check (char_length(id) between 16 and 40 and pg_column_size(state) <= 102400);

drop policy if exists "teamlist_update_room" on public.teamlist_rooms;
create policy "teamlist_update_room"
  on public.teamlist_rooms
  for update
  to anon
  using (char_length(id) between 16 and 40)
  with check (char_length(id) between 16 and 40 and pg_column_size(state) <= 102400);

-- Habilitar cambios en tiempo real por WebSocket
alter publication supabase_realtime add table public.teamlist_rooms;

-- Limpieza manual opcional de salas con más de 30 días sin cambios:
-- delete from public.teamlist_rooms where updated_at < now() - interval '30 days';
