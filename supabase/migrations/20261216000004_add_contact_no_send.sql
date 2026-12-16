-- supabase/migrations/20261216000004_add_contact_no_send.sql
-- Add Contact → "Don't send a message now": the contact is saved but nothing is scheduled
-- (it can still be sent from the Contacts menu later). Same add_contacts as before, plus item "noSend".
-- Safe to run more than once.

create or replace function public.add_contacts(p_business uuid, p_contacts jsonb, p_source text default 'manual', p_consent boolean default true)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  item jsonb;
  res text;
  v_phone text;
  v_email text;
  added int := 0; updated int := 0; cooldown int := 0; invalid int := 0;
begin
  if not public.is_member(p_business) then
    raise exception 'Not allowed';
  end if;
  for item in select * from jsonb_array_elements(coalesce(p_contacts, '[]'::jsonb)) loop
    res := public.upsert_contact(
      p_business,
      item ->> 'firstName', item ->> 'lastName', item ->> 'email', item ->> 'phone',
      coalesce((item ->> 'doNotContact')::boolean, false),
      p_source, p_consent,
      item ->> 'gender'
    );
    -- Saved without sending: clear the schedule in the same transaction, so dispatch never picks it up
    if res in ('added', 'updated') and coalesce((item ->> 'noSend')::boolean, false) then
      v_phone := public.normalize_phone(item ->> 'phone', (select b.country_code from public.businesses b where b.id = p_business));
      v_email := lower(trim(coalesce(item ->> 'email', '')));
      update public.contacts c set next_send_at = null
      where c.business_id = p_business
        and ((length(v_phone) >= 10 and c.phone = v_phone) or (v_email <> '' and lower(c.email) = v_email));
    end if;
    case res
      when 'added' then added := added + 1;
      when 'updated' then updated := updated + 1;
      when 'cooldown' then cooldown := cooldown + 1;
      else invalid := invalid + 1;
    end case;
  end loop;
  return jsonb_build_object('added', added, 'updated', updated, 'cooldown', cooldown, 'invalid', invalid);
end;
$$;

notify pgrst, 'reload schema';
