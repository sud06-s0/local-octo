-- supabase/migrations/20261216000005_resend_photo_all.sql
-- Old contacts' photo template (first message sent again) for ALL businesses, like the follow-up photo template.
-- Carries over the one already picked (e.g. review_secs_op). Safe to run more than once.

alter table public.whatsapp_templates add column if not exists resend_photo boolean not null default false;

update public.whatsapp_templates set resend_photo = true
where id = (
  select t.id from public.whatsapp_templates t
  join public.businesses b on b.messaging->>'waResendTemplateId' = t.id::text
  where t.status = 'approved'
  limit 1
)
and not exists (select 1 from public.whatsapp_templates where resend_photo);

-- Client logins can read it too (their Messaging preview shows it)
drop policy if exists "wa templates: members read" on public.whatsapp_templates;
create policy "wa templates: members read" on public.whatsapp_templates
  for select to authenticated
  using (
    public.is_member(business_id)
    or public.is_agency()
    or is_default
    or followup_photo
    or resend_photo
    or exists (
      select 1 from public.businesses b
      where public.is_member(b.id)
        and whatsapp_templates.id::text in (
          b.messaging->>'waTemplateId',
          b.messaging->>'waSecondTemplateId',
          b.messaging->>'waFollowUpTemplateId',
          b.messaging->>'waResendTemplateId'
        )
    )
  );

notify pgrst, 'reload schema';
