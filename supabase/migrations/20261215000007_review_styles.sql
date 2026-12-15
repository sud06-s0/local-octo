-- supabase/migrations/20261215000007_review_styles.sql
-- The writing style used last for a review draft (review page) and for a review reply, so the next one uses a
-- different style (Rules → Review & reply styles).
alter table public.businesses add column if not exists last_review_style text;
alter table public.businesses add column if not exists last_reply_style text;
