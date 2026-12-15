-- supabase/migrations/20261215000011_slug_logic_grants.sql
-- businesses uses column-level grants for signed-in users, so new columns need their own grant:
--   review_slug — read + change the review link name (Business details); RLS still limits it to members' businesses
--   logic       — read + change per-business Rules & Logic (the logic_agency_only trigger keeps changes agency-only)
grant select (review_slug), update (review_slug) on public.businesses to authenticated;
grant select (logic), update (logic) on public.businesses to authenticated;
