-- supabase/migrations/20261217000001_offers.sql
-- Offer posts (1 a month, written by the agency): business_posts.kind 'offer' + the offer's title, dates, coupon,
-- link and terms. Published to Google as an OFFER post. Safe to run more than once.

alter table public.business_posts drop constraint if exists business_posts_kind_check;
alter table public.business_posts add constraint business_posts_kind_check check (kind in ('photo', 'review', 'offer'));
alter table public.business_posts add column if not exists offer jsonb;

notify pgrst, 'reload schema';
