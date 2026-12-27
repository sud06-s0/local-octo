-- supabase/migrations/20261227000004_master_dashboard.sql
-- Master dashboard (/master): every client's Onboarding, Activation, Growth, Optimisation, Communication, Weekly system
-- check and Content Map. Only ONE login sees it: ops_owner (set below, shown at the end of this script).
--   ops_sections, ops_steps   the master list, the same for every client (order, on/off, demo video)
--   ops_progress              one client's stage of a step (per week / two weeks / month for repeating steps)
--   ops_clients               who to write to, citations, and what the last look at the Google profile found
--   ops_messages              emails and WhatsApp messages, sent or scheduled
-- Everything is read and written by the ops function only. Safe to run more than once (your changes stay).
create table if not exists public.ops_owner (
  one boolean primary key default true check (one),
  user_id uuid not null references auth.users (id) on delete cascade
);
create table if not exists public.ops_sections (
  key text primary key,
  title text not null,
  position int not null default 0,
  days int,                       -- to be finished this many days after the client was added
  enabled boolean not null default true
);
create table if not exists public.ops_steps (
  id uuid primary key default gen_random_uuid(),
  key text unique,                -- steps the system can check by itself; null = added by you
  section text not null references public.ops_sections (key) on delete cascade,
  grp text not null default '',
  title text not null,
  position int not null default 0,
  enabled boolean not null default true,
  repeat text not null default 'once' check (repeat in ('once', 'week', 'two_weeks', 'month', 'live')),
  video text not null default '',
  how text not null default '',
  deleted_at timestamptz,         -- deleted in the app (kept, so running this again doesn't bring it back)
  created_at timestamptz not null default now()
);
create table if not exists public.ops_progress (
  business_id uuid not null references public.businesses (id) on delete cascade,
  step_id uuid not null references public.ops_steps (id) on delete cascade,
  period text not null default '',
  stage text not null check (stage in ('todo', 'wip', 'stuck', 'done')),
  by text not null default 'you' check (by in ('you', 'auto')),
  note text not null default '',
  at timestamptz not null default now(),
  primary key (business_id, step_id, period)
);
create table if not exists public.ops_clients (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  contact_name text not null default '',
  email text not null default '',
  phone text not null default '',
  citations int,
  google jsonb,
  google_at timestamptz
);
create table if not exists public.ops_messages (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  step_id uuid references public.ops_steps (id) on delete set null,
  kind text not null check (kind in ('weekly', 'reviews', 'report', 'photos')),
  channel text not null check (channel in ('email', 'whatsapp')),
  recipient text not null default '',
  subject text not null default '',
  body text not null default '',  -- '' = written fresh from the numbers when it goes out
  repeat text not null default 'none' check (repeat in ('none', 'week', 'month')),
  status text not null default 'scheduled' check (status in ('scheduled', 'sending', 'sent', 'failed', 'skipped')),
  send_at timestamptz not null default now(),
  sent_at timestamptz,
  error text,
  created_at timestamptz not null default now()
);
create index if not exists ops_messages_due_idx on public.ops_messages (send_at) where status = 'scheduled';
create index if not exists ops_messages_business_idx on public.ops_messages (business_id, created_at desc);

alter table public.ops_owner enable row level security;
alter table public.ops_sections enable row level security;
alter table public.ops_steps enable row level security;
alter table public.ops_progress enable row level security;
alter table public.ops_clients enable row level security;
alter table public.ops_messages enable row level security;
revoke all on public.ops_owner, public.ops_sections, public.ops_steps, public.ops_progress, public.ops_clients, public.ops_messages from public, anon, authenticated;

-- The app asks only: is this login the one?
create or replace function public.is_ops_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.ops_owner o where o.user_id = auth.uid());
$$;
revoke all on function public.is_ops_owner() from public, anon;
grant execute on function public.is_ops_owner() to authenticated;

insert into public.ops_sections (key, title, position, days) values
  ('onboarding', 'Onboarding', 1, 1),
  ('activation', 'Activation', 2, 7),
  ('growth', 'Growth', 3, null),
  ('optimisation', 'Optimisation', 4, null),
  ('communication', 'Communication', 5, null),
  ('weekly', 'Weekly system check', 6, null),
  ('content_map', 'Content Map', 7, null)
on conflict (key) do nothing;

insert into public.ops_steps (key, section, grp, title, position, repeat) values
  ('onb_call', 'onboarding', '', 'Onboarding call', 1, 'once'),
  ('onb_keywords', 'onboarding', '', 'Keyword finalization', 2, 'once'),
  ('onb_description', 'onboarding', '', 'Business description', 3, 'once'),
  ('onb_categories', 'onboarding', '', 'Business categories', 4, 'once'),
  ('onb_services', 'onboarding', '', 'Services with descriptions', 5, 'once'),
  ('onb_attributes', 'onboarding', '', 'Attributes', 6, 'once'),
  ('onb_socials', 'onboarding', '', 'Social links', 7, 'once'),
  ('onb_replies', 'onboarding', '', 'Review replies', 8, 'once'),
  ('onb_audit', 'onboarding', '', 'Baseline audit', 9, 'once'),
  ('onb_website', 'onboarding', '', 'Website decision', 10, 'once'),
  ('act_website', 'activation', '', 'Setup website end to end', 1, 'once'),
  ('act_google', 'activation', '', 'Check on Google profile (very important)', 2, 'once'),
  ('act_map', 'activation', '', 'Fill Content Map', 3, 'once'),
  ('act_photos', 'activation', '', 'Upload pics', 4, 'once'),
  ('act_socials', 'activation', '', 'Access to socials', 5, 'once'),
  ('act_automation', 'activation', '', 'Activate automation', 6, 'once'),
  ('act_posts', 'activation', '', 'Approve posts for 1 week', 7, 'once'),
  ('act_reply', 'activation', '', 'Give a review and check the auto reply', 8, 'once'),
  ('act_mail', 'activation', '', 'Setup weekly work mail', 9, 'once'),
  ('act_tutorial', 'activation', '', 'Review system tutorial', 10, 'once'),
  ('act_train', 'activation', '', 'Train AI', 11, 'once'),
  ('gro_heatmap', 'growth', 'Monthly', 'Heatmap report', 1, 'month'),
  ('gro_offer', 'growth', 'Monthly', 'Offer', 2, 'month'),
  ('gro_map', 'growth', 'Every 2 weeks', 'Content Map filled up', 3, 'two_weeks'),
  ('gro_photos', 'growth', 'Every 2 weeks', 'Check photos queue', 4, 'two_weeks'),
  ('gro_pending', 'growth', 'Pending from client', 'Pending from client', 5, 'live'),
  ('opt_keywords', 'optimisation', '', 'Reviews with keywords', 1, 'live'),
  ('opt_post', 'optimisation', '', 'No post in a week', 2, 'live'),
  ('opt_video', 'optimisation', '', 'No video in 2 weeks', 3, 'live'),
  ('opt_review', 'optimisation', '', 'No review in 1 week', 4, 'live'),
  ('opt_website', 'optimisation', '', 'Website is connected to GMB profile', 5, 'live'),
  ('opt_instagram', 'optimisation', 'Socials not connected', 'Instagram', 6, 'live'),
  ('opt_facebook', 'optimisation', 'Socials not connected', 'Facebook', 7, 'live'),
  ('opt_linkedin', 'optimisation', 'Socials not connected', 'LinkedIn', 8, 'live'),
  ('opt_youtube', 'optimisation', 'Socials not connected', 'YouTube', 9, 'live'),
  ('opt_photos', 'optimisation', 'Profile health', 'No photos in 2 weeks', 10, 'live'),
  ('opt_unreplied', 'optimisation', 'Profile health', 'More than 5% reviews are not replied', 11, 'live'),
  ('opt_rating', 'optimisation', 'Profile health', 'Overall Google rating: more than 4.6', 12, 'live'),
  ('opt_citations', 'optimisation', 'Profile health', 'Citations: less than 5', 13, 'live'),
  ('opt_frequency', 'optimisation', 'Profile health', 'Recent review frequency: 5 per month', 14, 'live'),
  ('opt_images', 'optimisation', 'Profile health', 'Total images: more than 20', 15, 'live'),
  ('opt_tasks', 'optimisation', 'Profile health', 'Pending tasks: more than 2 days', 16, 'live'),
  ('opt_videos', 'optimisation', 'Profile health', 'Less than 3 videos on GBP', 17, 'live'),
  ('com_mail_weekly', 'communication', 'Email', 'Weekly work done', 1, 'week'),
  ('com_mail_reviews', 'communication', 'Email', 'Less reviews', 2, 'month'),
  ('com_mail_report', 'communication', 'Email', 'Monthly report', 3, 'month'),
  ('com_wa_reviews', 'communication', 'WhatsApp', 'Less reviews', 4, 'month'),
  ('com_wa_photos', 'communication', 'WhatsApp', 'Photos', 5, 'month'),
  ('com_call_reviews', 'communication', 'Call', 'Less reviews', 6, 'month'),
  ('com_call_photos', 'communication', 'Call', 'Photos', 7, 'month'),
  ('com_call_issues', 'communication', 'Call', 'Any issues?', 8, 'month'),
  ('wk_website', 'weekly', '', 'Website post', 1, 'week'),
  ('wk_blog', 'weekly', '', 'Blogs', 2, 'week'),
  ('wk_facebook', 'weekly', '', 'Facebook post', 3, 'week'),
  ('wk_instagram', 'weekly', '', 'Instagram post', 4, 'week'),
  ('wk_linkedin', 'weekly', '', 'LinkedIn post', 5, 'week'),
  ('wk_youtube', 'weekly', '', 'YouTube post', 6, 'week'),
  ('wk_gbp', 'weekly', '', 'GBP post', 7, 'week'),
  ('wk_calendar', 'weekly', '', 'Calendar matching', 8, 'week'),
  ('wk_video', 'weekly', '', 'Video post', 9, 'week'),
  ('map_services', 'content_map', '', 'Services in the map', 1, 'live'),
  ('map_filled', 'content_map', '', 'Facts, answers and proof filled in', 2, 'live'),
  ('map_confirmed', 'content_map', '', 'Map confirmed', 3, 'live')
on conflict (key) do nothing;

-- What the app already knows about every client, counted in the database (one row per business)
create or replace function public.ops_facts(p_week timestamptz, p_month timestamptz) returns table (business_id uuid, facts jsonb)
language sql stable security invoker set search_path = '' as $$
  select b.id, jsonb_build_object(
    'name', b.name, 'created_at', b.created_at, 'public_key', b.public_key, 'website', b.website,
    'logo', coalesce(nullif(b.post_settings ->> 'logoUrl', ''), b.video_settings ->> 'logoUrl', ''),
    'rating', b.google_rating, 'review_count', b.google_review_count,
    'keywords', coalesce(b.profile_settings -> 'keywords', '[]'::jsonb),
    'trained', coalesce(b.profile_settings -> 'training', '{}'::jsonb)::text,
    'setup_pending', coalesce(b.profile_settings ->> 'setupPending', '') = 'true',
    'website_mode', b.widget_settings ->> 'websiteMode',
    'auto', jsonb_build_object('Posts', b.post_settings -> 'auto', 'Photos', b.image_seo -> 'auto', 'Review replies', b.ai -> 'autoPostPositive', 'Videos', b.video_settings -> 'auto', 'FAQ', b.widget_settings -> 'autoFaq', 'Blog', b.widget_settings -> 'autoBlog'),
    'am', jsonb_build_object('paused', b.account_manager -> 'paused', 'alerts', b.account_manager -> 'alerts', 'report', b.account_manager -> 'report', 'sent', b.account_manager -> 'sent'),
    'reviews', (select jsonb_build_object('total', count(*), 'unreplied', count(*) filter (where r.reply_text is null or r.reply_source::text = 'draft'), 'last', max(r.review_created_at), 'last30', count(*) filter (where r.review_created_at > now() - interval '30 days')) from public.reviews r where r.business_id = b.id),
    'review_texts', (select coalesce(jsonb_agg(left(x.text, 300)), '[]'::jsonb) from (select r.text from public.reviews r where r.business_id = b.id and r.text <> '' and r.review_created_at > now() - interval '30 days' order by r.review_created_at desc limit 40) x),
    'posts', (select jsonb_build_object('last', max(p.published_at) filter (where p.status = 'published'), 'week', count(*) filter (where p.status = 'published' and p.published_at >= p_week), 'drafts', count(*) filter (where p.status = 'draft'), 'drafts_old', count(*) filter (where p.status = 'draft' and p.created_at < now() - interval '2 days'), 'next7', count(*) filter (where p.status = 'scheduled' and p.scheduled_for between now() and now() + interval '7 days'), 'overdue', count(*) filter (where p.status = 'scheduled' and p.scheduled_for < now() - interval '1 hour'), 'failed', count(*) filter (where p.status = 'failed' and p.updated_at >= p_week), 'offer', max(coalesce(p.published_at, p.scheduled_for)) filter (where p.kind = 'offer' and p.status in ('scheduled', 'published') and coalesce(p.published_at, p.scheduled_for) >= p_month)) from public.business_posts p where p.business_id = b.id),
    'social', (select jsonb_build_object('facebook', max(s.published_at) filter (where s.results -> 'facebook' ->> 'ok' = 'true'), 'instagram', max(s.published_at) filter (where s.results -> 'instagram' ->> 'ok' = 'true'), 'linkedin', max(s.published_at) filter (where s.results -> 'linkedin' ->> 'ok' = 'true'), 'failed', count(*) filter (where s.status in ('failed', 'partial') and s.created_at >= p_week)) from public.social_posts s where s.business_id = b.id),
    'videos', (select jsonb_build_object('last', max(v.updated_at) filter (where v.status = 'posted'), 'ready', count(*) filter (where v.status = 'ready'), 'ready_old', count(*) filter (where v.status = 'ready' and v.updated_at < now() - interval '2 days'), 'youtube', max(v.youtube ->> 'at') filter (where v.youtube ->> 'ok' = 'true')) from public.business_videos v where v.business_id = b.id),
    'photos', (select jsonb_build_object('total', count(*), 'added', count(*) filter (where p.source <> 'gbp'), 'unused', count(*) filter (where p.source <> 'gbp' and p.last_used_at is null and p.gbp_uploaded_at is null), 'last', greatest(max(p.created_at) filter (where p.source <> 'gbp'), max(p.gbp_uploaded_at))) from public.business_photos p where p.business_id = b.id),
    'blog', (select max(x.published_at) from public.blog_posts x where x.business_id = b.id and x.published_at <= now()),
    'faq', (select max(x.created_at) from public.faqs x where x.business_id = b.id),
    'map', (select jsonb_build_object('rows', count(*), 'confirmed', count(m.confirmed_at), 'open', count(*) filter (where not exists (select 1 from public.content_map_items i where i.row_id = m.id and i.kind = 'fact') or not exists (select 1 from public.content_map_items i where i.row_id = m.id and i.kind = 'question' and i.answer <> '') or not exists (select 1 from public.content_map_items i where i.row_id = m.id and i.kind = 'proof'))) from public.content_map_rows m where m.business_id = b.id),
    'site', (select jsonb_build_object('published', s.published, 'domain', s.domain, 'live', s.domain_status = 'active', 'synced', s.live_synced_at) from public.business_sites s where s.business_id = b.id),
    'widgets', (select count(*) from public.widget_connections w where w.business_id = b.id and (w.found_at > now() - interval '2 days' or w.loaded_at > now() - interval '3 days')),
    'audit', (select max(a.created_at) from public.business_audits a where a.business_id = b.id),
    'onboarding', (select jsonb_build_object('screen', o.screen, 'started', o.started_at, 'finished', o.finished_at, 'heatmaps', (select count(*) from jsonb_object_keys(case when jsonb_typeof(o.heatmap) = 'object' then o.heatmap else '{}'::jsonb end))) from public.onboardings o where o.business_id = b.id),
    'tasks_old', (select count(*) from public.onboarding_tasks t where t.business_id = b.id and t.done_at is null and t.due_on < current_date - 2),
    'google', exists (select 1 from public.google_connections g where g.business_id = b.id and g.location_name is not null),
    'connected', (select coalesce(jsonb_object_agg(c.platform, coalesce(c.ig_id, '')), '{}'::jsonb) from public.social_connections c where c.business_id = b.id and c.page_id is not null)
  )
  from public.businesses b;
$$;
revoke all on function public.ops_facts(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.ops_facts(timestamptz, timestamptz) to service_role;

-- Your login: the first platform admin, else the oldest agency login. The last line shows its email.
insert into public.ops_owner (user_id)
select p.id from public.profiles p
where p.is_platform_admin or p.account_type = 'agency'
order by p.is_platform_admin desc, p.created_at
limit 1
on conflict (one) do nothing;

notify pgrst, 'reload schema';

-- If this isn't your email, run this one line with yours:
--   update public.ops_owner set user_id = (select id from public.profiles where lower(email) = lower('you@example.com'));
select p.email as "Only this login sees the Master dashboard" from public.ops_owner o join public.profiles p on p.id = o.user_id;
