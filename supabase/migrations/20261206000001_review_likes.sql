-- supabase/migrations/20261206000001_review_likes.sql
-- "What did you like the most?" chips on the public review page (Happy / Good).
-- Written once per business by AI the first time someone taps a happy face, then reused.
-- Safe to run more than once.

alter table public.businesses add column if not exists review_likes text[];

notify pgrst, 'reload schema';
