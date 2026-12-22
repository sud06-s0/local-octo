-- supabase/migrations/20261222000003_daily_new_limit.sql
-- Daily limit for new contacts: scheduling.dailyNewLimit (e.g. 5) = at most that many contacts get their
-- first automatic review request per day (business's time zone). The rest wait, oldest first, for the next days.
-- Follow-ups keep their schedule; sends from the Contacts menu are not limited.
-- Counted from messages: contacts that got a first message today (not failed), automatic or manual.

create or replace function public.claim_due_contacts(p_limit int default 100, p_per_business int default 20)
returns table (
  contact_id uuid,
  business_id uuid,
  first_name text,
  gender text,
  send_kind text,
  status text,
  email text,
  phone text,
  token text,
  code text,
  short_code text,
  requests_sent int,
  business_name text,
  review_link text,
  messaging jsonb,
  scheduling jsonb
)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  return query
  with quota as (
    -- room left this month on the most open turned-on channel (WhatsApp 500, SMS and Email 100; nothing saved yet = WhatsApp only)
    select b.id as business_id,
           greatest(
             case when coalesce((b.messaging -> 'channels' ->> 'whatsapp')::boolean, b.messaging -> 'channels' is null)
                  then 500 - public.channel_requests_this_month(b.id, 'whatsapp') else 0 end,
             case when coalesce((b.messaging -> 'channels' ->> 'sms')::boolean, false)
                  then 100 - public.channel_requests_this_month(b.id, 'sms') else 0 end,
             case when coalesce((b.messaging -> 'channels' ->> 'email')::boolean, false)
                  then 100 - public.channel_requests_this_month(b.id, 'email') else 0 end,
             0
           ) as remaining
    from public.businesses b
  ),
  daily as (
    -- Daily limit for new contacts (scheduling.dailyNewLimit; 0 / unset = no limit):
    -- how many more contacts may get their first automatic message today (business's own day)
    select b.id as business_id,
           case when coalesce((b.scheduling ->> 'dailyNewLimit')::int, 0) > 0
                then greatest((b.scheduling ->> 'dailyNewLimit')::int - (
                       select count(distinct m.contact_id)::int from public.messages m
                       where m.business_id = b.id and m.kind = 'initial' and m.status <> 'failed'
                         and m.created_at >= (date_trunc('day', now() at time zone b.timezone) at time zone b.timezone)
                     ), 0)
           end as left_today
    from public.businesses b
  ),
  firsts as (
    -- automatic first messages waiting, oldest first
    select c.id, row_number() over (partition by c.business_id order by c.next_send_at, c.created_at) as n
    from public.contacts c
    where c.requests_sent = 0 and c.send_kind = '' and c.next_send_at is not null and c.next_send_at <= now() and c.do_not_contact = false
  ),
  due as (
    select c.id, c.business_id, q.remaining,
           row_number() over (partition by c.business_id order by c.next_send_at) as rn
    from public.contacts c
    join public.businesses b on b.id = c.business_id
    join quota q on q.business_id = c.business_id
    join daily d on d.business_id = c.business_id
    left join firsts f on f.id = c.id
    where q.remaining > 0
      -- new contacts over today's limit wait for tomorrow; follow-ups and manual sends are not limited
      and (f.id is null or d.left_today is null or f.n <= d.left_today)
      and c.next_send_at is not null
      and c.next_send_at <= now()
      and c.do_not_contact = false
      and (c.status in ('pending', 'sent') or c.send_kind in ('initial', 'follow_up', 'second'))
      and coalesce((b.scheduling ->> 'active')::boolean, true)
      and b.review_link <> ''
      -- 9 AM–7 PM in the business's time zone, unless Sending hours = Anytime
      and (
        coalesce((b.scheduling ->> 'sendAnytime')::boolean, false)
        or (extract(hour from (now() at time zone b.timezone)) >= 9
            and extract(hour from (now() at time zone b.timezone)) < 19)
      )
  ),
  picked as (
    select c.id
    from public.contacts c
    join due on due.id = c.id
    where due.rn <= least(p_per_business, due.remaining)
    order by c.next_send_at
    limit p_limit
    for update of c skip locked
  ),
  locked as (
    -- push next_send_at forward so a slow run is never picked up twice
    update public.contacts c set next_send_at = now() + interval '15 minutes'
    from picked where c.id = picked.id
    returning c.*
  )
  select l.id, l.business_id, l.first_name, l.gender, l.send_kind, l.status::text, l.email, l.phone, l.token, l.code, b.short_code, l.requests_sent,
         b.name,  -- the business name on the Dashboard (the Messaging page's Business Name is only for tests/preview)
         b.review_link, b.messaging, b.scheduling
  from locked l
  join public.businesses b on b.id = l.business_id;
end;
$$;

revoke execute on function public.claim_due_contacts(int, int) from public, anon, authenticated;

notify pgrst, 'reload schema';
