-- 0030_brain_tool_calls_index.sql  -  run by hand, as postgres, AFTER 0029.
--
-- The Brain and the Execution pages look up tool calls by their task (task_row_id) all the time, and without an index
-- every lookup reads the whole table. Only adds an index: no data and no column changes, the code works without it.
-- Writes to this one table wait while it is built (well under a second at 5,000 rows).
-- Undo: drop index if exists public.brain_tool_calls_task_row_id_idx;

set lock_timeout = '5s'; -- busy table: give up and run it again, never make the Brain wait

create index if not exists brain_tool_calls_task_row_id_idx on public.brain_tool_calls (task_row_id);

reset lock_timeout;
