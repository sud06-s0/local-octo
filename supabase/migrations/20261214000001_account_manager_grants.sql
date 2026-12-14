-- supabase/migrations/20261214000001_account_manager_grants.sql
-- businesses uses column-level grants: logged-in users can only read / change the columns granted to them.
-- account_manager (Automation → Account Manager) and widget_seen (read by the Setup score) were added without
-- grants, so reading them gave "permission denied for table businesses". Row-level security still limits rows
-- to businesses the user is a member of. Safe to run more than once.
grant select (account_manager), update (account_manager) on public.businesses to authenticated;
grant select (widget_seen) on public.businesses to authenticated;

notify pgrst, 'reload schema';
