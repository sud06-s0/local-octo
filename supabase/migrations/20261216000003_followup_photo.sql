-- supabase/migrations/20261216000003_followup_photo.sql
-- Photo follow-ups: one approved photo template (e.g. review_fol_of) used for the 1st and 2nd follow-up of every
-- business, each with its own photo (Messaging → Personalized Image → Follow-up 1 / Follow-up 2 photo).
-- Safe to run more than once.

alter table public.whatsapp_templates add column if not exists followup_photo boolean not null default false;

-- Client logins can also read the follow-up photo template (their Messaging page shows it)
drop policy if exists "wa templates: members read" on public.whatsapp_templates;
create policy "wa templates: members read" on public.whatsapp_templates
  for select to authenticated
  using (
    public.is_member(business_id)
    or public.is_agency()
    or is_default
    or followup_photo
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
