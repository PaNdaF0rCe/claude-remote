-- Claude Remote Controller - Database Schema
-- Run this in your Supabase SQL editor

create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz default now(),
  name text,
  working_directory text
);

create table if not exists tasks (
  id uuid primary key default gen_random_uuid(),
  session_id uuid references sessions(id) on delete cascade,
  prompt text not null,
  output text default '',
  status text default 'running',
  created_at timestamptz default now(),
  started_at timestamptz,
  completed_at timestamptz,
  execution_time_ms integer,
  tokens_used integer,
  exit_code integer
);

-- Enable Row Level Security
alter table sessions enable row level security;
alter table tasks enable row level security;

-- Allow all operations (since this is a personal tool with service key on backend)
create policy "Allow all sessions" on sessions for all using (true) with check (true);
create policy "Allow all tasks" on tasks for all using (true) with check (true);

-- Enable realtime for both tables
alter publication supabase_realtime add table sessions;
alter publication supabase_realtime add table tasks;

-- Index for faster queries
create index if not exists tasks_session_id_idx on tasks(session_id);
create index if not exists tasks_status_idx on tasks(status);
create index if not exists tasks_created_at_idx on tasks(created_at desc);
