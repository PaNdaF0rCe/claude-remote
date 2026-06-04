const { createClient } = require('@supabase/supabase-js');
require('dotenv').config();

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

async function setup() {
  console.log('Setting up database...\n');

  const steps = [
    ['Create sessions table', `
      create table if not exists sessions (
        id uuid primary key default gen_random_uuid(),
        created_at timestamptz default now(),
        name text,
        working_directory text
      )
    `],
    ['Create tasks table', `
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
      )
    `],
    ['Enable RLS on sessions', `alter table sessions enable row level security`],
    ['Enable RLS on tasks', `alter table tasks enable row level security`],
    ['Policy: sessions', `
      do $$ begin
        if not exists (
          select 1 from pg_policies where tablename='sessions' and policyname='Allow all sessions'
        ) then
          create policy "Allow all sessions" on sessions for all using (true) with check (true);
        end if;
      end $$
    `],
    ['Policy: tasks', `
      do $$ begin
        if not exists (
          select 1 from pg_policies where tablename='tasks' and policyname='Allow all tasks'
        ) then
          create policy "Allow all tasks" on tasks for all using (true) with check (true);
        end if;
      end $$
    `],
    ['Index: session_id', `create index if not exists tasks_session_id_idx on tasks(session_id)`],
    ['Index: created_at', `create index if not exists tasks_created_at_idx on tasks(created_at desc)`],
    ['Enable realtime: sessions', `alter publication supabase_realtime add table sessions`],
    ['Enable realtime: tasks', `alter publication supabase_realtime add table tasks`],
  ];

  for (const [label, sql] of steps) {
    const { error } = await supabase.rpc('exec', { sql }).catch(() => ({ error: { message: 'rpc not available' } }));

    // Fallback: try raw query via pg REST
    if (error) {
      // Use the Supabase Postgres endpoint directly
      const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/`, {
        method: 'POST',
        headers: {
          'apikey': process.env.SUPABASE_SERVICE_KEY,
          'Authorization': `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=minimal'
        }
      });
    }

    process.stdout.write(`  ${label}... `);
    // Since direct SQL isn't available via REST, instruct user
    console.log('(see SQL Editor)');
  }

  console.log('\nNote: Supabase REST API does not allow arbitrary SQL.');
  console.log('Please run database/schema.sql in your Supabase SQL Editor:');
  console.log(`  https://supabase.com/dashboard/project/pydgoamallupmafahbtw/sql/new`);
  console.log('\nThe file is at: C:\\Users\\andre\\Documents\\claude-remote\\database\\schema.sql');
}

setup();
